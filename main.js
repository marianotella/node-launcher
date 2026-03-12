const { app, BrowserWindow, ipcMain, dialog, shell, Menu } = require('electron')
const path = require('path')
const fs = require('fs')
const { exec, execSync, spawn } = require('child_process')
const os = require('os')

// ─── Running processes: projectPath → { child, name } ────────────────────────
const runningProcesses = new Map()
const IS_MAC   = process.platform === 'darwin'
const IS_LINUX = process.platform === 'linux'

// ─── Process killing ──────────────────────────────────────────────────────────
// pnpm/npm spawn their own child processes (pnpm → node → workers) that may
// create new process groups, so killing only the shell's group isn't enough.
// We use pgrep -P to walk the full descendant tree and SIGKILL every node.

function getDescendantPids(pid) {
  const pids = []
  const queue = [pid]
  while (queue.length) {
    const p = queue.shift()
    try {
      const out = execSync(`pgrep -P ${p} 2>/dev/null || true`, { encoding: 'utf8' }).trim()
      const children = out.split('\n').map(Number).filter(Boolean)
      pids.push(...children)
      queue.push(...children)
    } catch (_) {}
  }
  return pids
}

function killTree(pid) {
  const descendants = getDescendantPids(pid)
  // Kill deepest children first, then the root
  for (const p of [...descendants].reverse()) {
    try { process.kill(p, 'SIGKILL') } catch (_) {}
  }
  try { process.kill(-pid, 'SIGKILL') } catch (_) {}  // process group
  try { process.kill(pid,  'SIGKILL') } catch (_) {}  // process itself
}

// For individual stop: SIGTERM first (allows graceful DB connection close, etc.),
// then hard kill after a short grace period.
function killGracefully(child, graceMs = 1500) {
  try { process.kill(-child.pid, 'SIGTERM') } catch (_) {}
  try { child.kill('SIGTERM') } catch (_) {}
  const timer = setTimeout(() => killTree(child.pid), graceMs)
  child.once('exit', () => clearTimeout(timer))
}

// Kill all tracked processes and clear the map.
function killAll() {
  for (const [, { child }] of runningProcesses) killTree(child.pid)
  runningProcesses.clear()
}

// ─── Quit handling ────────────────────────────────────────────────────────────
// On macOS, window-all-closed doesn't quit the app — before-quit does.
let quitting = false
app.on('before-quit', (e) => {
  if (runningProcesses.size === 0 || quitting) return
  e.preventDefault()
  quitting = true
  killAll()
  // Small delay to let SIGKILL flush before the OS reclaims file descriptors
  setTimeout(() => app.quit(), 300)
})

// User's login shell (respects zsh, bash, fish, etc.)
const USER_SHELL = process.env.SHELL || (IS_MAC ? '/bin/zsh' : '/bin/bash')

// Find an available terminal emulator on Linux
function findLinuxTerminal() {
  const candidates = ['gnome-terminal', 'konsole', 'xfce4-terminal', 'tilix', 'kitty', 'alacritty', 'xterm']
  for (const t of candidates) {
    try { execSync(`which ${t}`, { stdio: 'ignore' }); return t } catch {}
  }
  return null
}

// ─── Config ───────────────────────────────────────────────────────────────────
const configPath = path.join(app.getPath('userData'), 'config.json')

function getConfig() {
  try {
    if (fs.existsSync(configPath)) return JSON.parse(fs.readFileSync(configPath, 'utf8'))
  } catch (e) {}
  return { rootDir: path.join(os.homedir(), 'Projects'), depth: 1 }
}

function saveConfig(config) {
  fs.writeFileSync(configPath, JSON.stringify({ ...getConfig(), ...config }, null, 2))
}

// ─── Git branch ───────────────────────────────────────────────────────────────
function getGitBranch(projectPath) {
  try {
    const branch = execSync('git rev-parse --abbrev-ref HEAD', {
      cwd: projectPath, encoding: 'utf8', timeout: 2000,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
    return branch === 'HEAD' ? null : branch
  } catch (e) {
    return null
  }
}

// ─── Port detection ───────────────────────────────────────────────────────────
function detectPort(projectPath) {
  // 1. .env files (highest priority — explicit config)
  const envFiles = ['.env.development.local', '.env.local', '.env.development', '.env']
  for (const f of envFiles) {
    try {
      const content = fs.readFileSync(path.join(projectPath, f), 'utf8')
      const m = content.match(/^PORT\s*=\s*(\d+)/m)
      if (m) return parseInt(m[1])
    } catch {}
  }

  // 2. package.json scripts — look for --port, -p, PORT= flags
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(projectPath, 'package.json'), 'utf8'))
    for (const s of Object.values(pkg.scripts || {})) {
      let m = s.match(/--port[= ](\d+)/)
      if (m) return parseInt(m[1])
      m = s.match(/(?<!\w)-p\s+(\d+)/)
      if (m) return parseInt(m[1])
      m = s.match(/\bPORT=(\d+)/)
      if (m) return parseInt(m[1])
    }
  } catch {}

  // 3. Vite config
  for (const f of ['vite.config.js', 'vite.config.ts', 'vite.config.mjs']) {
    try {
      const content = fs.readFileSync(path.join(projectPath, f), 'utf8')
      const m = content.match(/\bport\s*:\s*(\d+)/)
      if (m) return parseInt(m[1])
    } catch {}
  }

  // 4. Nest.js / Express common config files
  for (const f of ['src/main.ts', 'src/main.js', 'src/index.ts', 'src/index.js', 'index.js', 'index.ts', 'server.js', 'server.ts', 'app.js', 'app.ts']) {
    try {
      const content = fs.readFileSync(path.join(projectPath, f), 'utf8')
      const m = content.match(/\.listen\(\s*(\d{4,5})/) || content.match(/port[:\s=]+(\d{4,5})/)
      if (m) return parseInt(m[1])
    } catch {}
  }

  return null
}

// ─── Port in use ──────────────────────────────────────────────────────────────
function isPortInUse(port) {
  if (!port) return false
  try {
    const out = execSync(`lsof -ti :${port}`, {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 1000,
    }).trim()
    return out.length > 0
  } catch {
    return false // lsof exits 1 when nothing found
  }
}

// ─── Package manager ──────────────────────────────────────────────────────────
function detectPackageManager(projectPath) {
  if (fs.existsSync(path.join(projectPath, 'pnpm-lock.yaml'))) return 'pnpm'
  if (fs.existsSync(path.join(projectPath, 'yarn.lock')))       return 'yarn'
  if (fs.existsSync(path.join(projectPath, 'bun.lockb')))       return 'bun'
  return 'npm'
}

// ─── Window ───────────────────────────────────────────────────────────────────
let mainWin = null

function createWindow() {
  mainWin = new BrowserWindow({
    width: 960,
    height: 740,
    minWidth: 640,
    minHeight: 560,
    ...(IS_MAC ? {
      titleBarStyle: 'hiddenInset',
      trafficLightPosition: { x: 16, y: 18 },
      vibrancy: 'sidebar',
    } : {
      titleBarStyle: 'hidden',  // frameless-ish on Linux/Win
      autoHideMenuBar: true,
    }),
    backgroundColor: '#0d1117',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  mainWin.loadFile(path.join(__dirname, 'renderer', 'index.html'))
  mainWin.webContents.on('before-input-event', (_e, input) => {
    if (input.meta && input.alt && input.key === 'i') mainWin.webContents.toggleDevTools()
  })
}

app.whenReady().then(() => {
  createWindow()
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: app.name, submenu: [{ role: 'about' }, { type: 'separator' }, { role: 'quit' }] },
    { label: 'View', submenu: [
      { role: 'reload' },
      { label: 'Toggle DevTools', accelerator: 'CmdOrCtrl+Alt+I', click: () => mainWin?.webContents.toggleDevTools() },
    ]},
  ]))
})

app.on('window-all-closed', () => {
  // On macOS the app stays alive until Cmd+Q (handled by before-quit above).
  // On Linux/Windows, closing the window quits — kill everything first.
  if (!IS_MAC) {
    killAll()
    app.quit()
  }
})

app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow() })

// ─── IPC ──────────────────────────────────────────────────────────────────────
ipcMain.handle('get-config', () => getConfig())
ipcMain.handle('save-config', (_e, cfg) => { saveConfig(cfg); return true })

ipcMain.handle('open-directory-picker', async () => {
  const r = await dialog.showOpenDialog({ properties: ['openDirectory'], message: 'Carpeta raíz de proyectos' })
  return r.canceled ? null : r.filePaths[0]
})

const RUN_SCRIPTS = ['dev', 'start:dev', 'start', 'serve', 'develop', 'preview']

ipcMain.handle('scan-projects', async (_e, rootDir, depth = 1) => {
  const projects = []
  function scanDir(dir, d) {
    if (d > depth) return
    let entries
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name === 'node_modules') continue
      const pp = path.join(dir, entry.name)
      const pkgPath = path.join(pp, 'package.json')
      if (fs.existsSync(pkgPath)) {
        try {
          const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
          const scripts = pkg.scripts || {}
          const runScripts = RUN_SCRIPTS.filter(s => scripts[s] !== undefined)
          if (runScripts.length > 0) {
            projects.push({
              name: pkg.name || entry.name,
              folderName: entry.name,
              path: pp,
              description: pkg.description || '',
              version: pkg.version || '',
              scripts: runScripts,
              defaultScript: runScripts[0],
              packageManager: detectPackageManager(pp),
              gitBranch: getGitBranch(pp),
              ...(() => { const p = detectPort(pp); return { port: p, portInUse: isPortInUse(p) } })(),
              hasNodeModules: fs.existsSync(path.join(pp, 'node_modules')),
            })
            continue
          }
        } catch {}
      }
      if (d < depth) scanDir(pp, d + 1)
    }
  }
  scanDir(rootDir, 1)
  return projects.sort((a, b) => a.name.localeCompare(b.name))
})

ipcMain.handle('run-projects', async (_e, projects) => {
  const results = []
  for (const project of projects) {
    const script = project.selectedScript || project.defaultScript || 'dev'
    const pm = project.packageManager || 'pnpm'
    const pp = project.path

    // Kill existing process for this project before restarting
    const existing = runningProcesses.get(pp)
    if (existing) {
      killTree(existing.child.pid)
      runningProcesses.delete(pp)
    }

    try {
      // Source nvm / volta / asdf so the correct Node version is available
      // nvm is a shell function — it must be sourced explicitly even with -lc
      const nvmSource = [
        '[ -s "$HOME/.nvm/nvm.sh" ] && source "$HOME/.nvm/nvm.sh"',
        '[ -s "$NVM_DIR/nvm.sh" ] && source "$NVM_DIR/nvm.sh"',
        '[ -s "/opt/homebrew/opt/nvm/nvm.sh" ] && source "/opt/homebrew/opt/nvm/nvm.sh"',
        'command -v volta >/dev/null 2>&1 && export VOLTA_HOME="$HOME/.volta" && export PATH="$VOLTA_HOME/bin:$PATH"',
      ].join('; ')

      const hasNvmrc = fs.existsSync(path.join(pp, '.nvmrc')) || fs.existsSync(path.join(pp, '.node-version'))
      const nvmUse   = hasNvmrc ? 'nvm use 2>/dev/null || true && ' : ''
      const cmd      = `${nvmSource} 2>/dev/null; cd ${JSON.stringify(pp)} && ${nvmUse}${pm} run ${script}`

      const child = spawn(USER_SHELL, ['-lc', cmd], {
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })

      runningProcesses.set(pp, { child, name: project.name })
      mainWin.webContents.send('process-started', { projectPath: pp, name: project.name, script, pm })

      // Detect the actual port from process output (works for Next.js, Vite, NestJS, etc.)
      // Only fires once per run — the first port found wins.
      let portDetected = false
      function tryDetectPort(text) {
        if (portDetected) return
        // Matches: http://localhost:3001  |  http://0.0.0.0:3001  |  on port 3001  |  listening on :3001
        const m = text.match(/https?:\/\/(?:localhost|0\.0\.0\.0|127\.0\.0\.1):(\d{2,5})/)
          || text.match(/\blistening\b.*?:(\d{2,5})/i)
          || text.match(/\bstarted\b.*?:(\d{2,5})/i)
          || text.match(/\bon port[:\s]+(\d{2,5})/i)
        if (m) {
          portDetected = true
          mainWin?.webContents.send('process-port', { projectPath: pp, port: parseInt(m[1]) })
        }
      }

      child.stdout.on('data', (data) => {
        const text = data.toString()
        tryDetectPort(text)
        mainWin?.webContents.send('process-output', { projectPath: pp, data: text, stream: 'stdout' })
      })
      child.stderr.on('data', (data) => {
        const text = data.toString()
        tryDetectPort(text)
        mainWin?.webContents.send('process-output', { projectPath: pp, data: text, stream: 'stderr' })
      })
      child.on('exit', (code) => {
        runningProcesses.delete(pp)
        mainWin?.webContents.send('process-exit', { projectPath: pp, code })
      })
      child.on('error', (err) => {
        mainWin?.webContents.send('process-output', { projectPath: pp, data: `\x1b[31mError: ${err.message}\n`, stream: 'stderr' })
        mainWin?.webContents.send('process-exit', { projectPath: pp, code: 1 })
        runningProcesses.delete(pp)
      })

      results.push({ name: project.name, success: true })
    } catch (e) {
      results.push({ name: project.name, success: false, error: e.message })
    }
  }
  return results
})

ipcMain.handle('stop-project', (_e, pp) => {
  const entry = runningProcesses.get(pp)
  if (entry) {
    killGracefully(entry.child)
    runningProcesses.delete(pp)
  }
  return true
})

ipcMain.handle('stop-all', () => {
  killAll()
  return true
})

ipcMain.handle('reveal-in-finder', (_e, pp) => shell.showItemInFolder(pp))
ipcMain.handle('open-external',    (_e, url) => shell.openExternal(url))

ipcMain.handle('kill-port', async (_e, port) => {
  try {
    // lsof -ti :PORT returns one PID per line; works on macOS and Linux
    const out = execSync(`lsof -ti :${port}`, {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
    if (!out) return { killed: 0 }
    const pids = out.split('\n').map(s => parseInt(s.trim())).filter(Boolean)
    for (const pid of pids) {
      try { process.kill(pid, 'SIGKILL') } catch (_) {}
    }
    return { killed: pids.length, pids }
  } catch {
    // lsof exits with code 1 when nothing is listening on that port
    return { killed: 0 }
  }
})

ipcMain.handle('list-branches', (_e, pp) => {
  try {
    // Use plain `git branch` — avoids %(format) shell-parsing issues
    const raw = execSync('git branch', {
      cwd: pp, encoding: 'utf8', timeout: 3000,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    const lines    = raw.trim().split('\n').filter(Boolean)
    const current  = (lines.find(l => l.startsWith('*')) || '').replace(/^\*\s+/, '').trim()
    const branches = lines.map(l => l.replace(/^\*?\s+/, '').trim()).filter(Boolean)
    return { branches, current }
  } catch {
    return null
  }
})

ipcMain.handle('checkout-branch', async (_e, pp, branch) => {
  return new Promise((resolve) => {
    exec(`git checkout ${JSON.stringify(branch)}`, { cwd: pp }, (err) => {
      if (err) resolve({ success: false, error: err.message })
      else resolve({ success: true, branch })
    })
  })
})

ipcMain.handle('open-in-terminal', async (_e, pp) => {
  if (IS_MAC) {
    const safe = pp.replace(/'/g, "'\\''")
    const as  = `tell application "Terminal"\n  do script "cd '${safe}'"\n  activate\nend tell`
    const tmp = path.join(os.tmpdir(), `nl_term_${Date.now()}.applescript`)
    fs.writeFileSync(tmp, as)
    exec(`osascript "${tmp}"`, () => { try { fs.unlinkSync(tmp) } catch (_) {} })
  } else if (IS_LINUX) {
    const term = findLinuxTerminal()
    if (!term) return
    // Each terminal has its own way to pass a command; we cd and drop into shell
    const cmd = `cd ${JSON.stringify(pp)}`
    const args = {
      'gnome-terminal': ['--', USER_SHELL, '-c', `${cmd}; exec ${USER_SHELL}`],
      'konsole':        ['-e', USER_SHELL, '-c', `${cmd}; exec ${USER_SHELL}`],
      'xfce4-terminal': ['--command', `${USER_SHELL} -c "${cmd}; exec ${USER_SHELL}"`],
      'tilix':          ['-e', `${USER_SHELL} -c "${cmd}; exec ${USER_SHELL}"`],
      'kitty':          ['--', USER_SHELL, '-c', `${cmd}; exec ${USER_SHELL}`],
      'alacritty':      ['-e', USER_SHELL, '-c', `${cmd}; exec ${USER_SHELL}`],
      'xterm':          ['-e', USER_SHELL, '-c', `${cmd}; exec ${USER_SHELL}`],
    }[term] || ['--', USER_SHELL]
    spawn(term, args, { detached: true, stdio: 'ignore' }).unref()
  }
})
