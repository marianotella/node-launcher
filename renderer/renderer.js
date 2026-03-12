// ── State ─────────────────────────────────────────────────────────────────────
let allProjects     = []
let filteredProjects = []
let selectedIds     = new Set()
let projectScripts  = {}         // { path: selectedScript }
let runningSet      = new Set()  // paths of running projects
let config          = {}

// Log state
let logPanelOpen    = false
let activeLogTab    = null       // projectPath currently shown
const logBuffers    = {}         // { path: [{html, cls}] }

// ── DOM ───────────────────────────────────────────────────────────────────────
const dirPathLabel  = document.getElementById('dir-path-label')
const dirDisplay    = document.getElementById('dir-display')
const scanBtn       = document.getElementById('scan-btn')
const scanIcon      = document.getElementById('scan-icon')
const searchInput   = document.getElementById('search-input')
const selectAllBtn  = document.getElementById('select-all-btn')
const selectedCount = document.getElementById('selected-count')
const totalCount    = document.getElementById('total-count')
const emptyState    = document.getElementById('empty-state')
const projectsGrid  = document.getElementById('projects-grid')
const runBtn        = document.getElementById('run-btn')
const logPanel      = document.getElementById('log-panel')
const logToggleBtn  = document.getElementById('log-toggle-btn')
const logTabs       = document.getElementById('log-tabs')
const logBodies     = document.getElementById('log-bodies')
const logCopyBtn    = document.getElementById('log-copy-btn')
const logClearBtn   = document.getElementById('log-clear-btn')
const stopAllBtn    = document.getElementById('stop-all-btn')
const runningBadge  = document.getElementById('running-badge')
const runningNum    = document.getElementById('running-num')

// ── ANSI → HTML ───────────────────────────────────────────────────────────────
const ANSI_COLORS = {
  30:'#6b7280', 31:'#f87171', 32:'#4ade80', 33:'#fbbf24',
  34:'#60a5fa', 35:'#c084fc', 36:'#22d3ee', 37:'#d1d5db',
  90:'#4b5563', 91:'#f87171', 92:'#4ade80', 93:'#fbbf24',
  94:'#60a5fa', 95:'#c084fc', 96:'#22d3ee', 97:'#ffffff',
}

function ansiToHtml(raw) {
  const escHtml = s => s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
  let out = '', spanOpen = false, lastIdx = 0
  const re = /\x1B\[([0-9;]*)m/g
  let m
  while ((m = re.exec(raw)) !== null) {
    out += escHtml(raw.slice(lastIdx, m.index))
    lastIdx = m.index + m[0].length
    const codes = m[1] === '' ? [0] : m[1].split(';').map(Number)
    if (codes.includes(0)) {
      if (spanOpen) { out += '</span>'; spanOpen = false }
    } else {
      const color = codes.map(c => ANSI_COLORS[c]).find(Boolean)
      const bold  = codes.includes(1)
      if (color || bold) {
        if (spanOpen) out += '</span>'
        const style = [color?`color:${color}`:'', bold?'font-weight:600':''].filter(Boolean).join(';')
        out += `<span style="${style}">`
        spanOpen = true
      }
    }
  }
  out += escHtml(raw.slice(lastIdx))
  if (spanOpen) out += '</span>'
  return out.replace(/\x1B\[[^a-zA-Z]*[a-zA-Z]/g, '')
}

// ── Init ──────────────────────────────────────────────────────────────────────
async function init() {
  config = await window.api.getConfig()
  dirPathLabel.textContent = shortenPath(config.rootDir || '')
  dirPathLabel.title = config.rootDir || ''
  if (config.rootDir) await scanProjects()

  window.api.onProcessStarted(onProcessStarted)
  window.api.onProcessOutput(onProcessOutput)
  window.api.onProcessExit(onProcessExit)
  window.api.onProcessPort(({ projectPath, port }) => {
    const project = allProjects.find(p => p.path === projectPath)
    if (project && project.port !== port) {
      project.port = port
      refreshCard(projectPath)
    }
  })
}

// ── Scan ──────────────────────────────────────────────────────────────────────
async function scanProjects() {
  if (!config.rootDir) { toast('Seleccioná una carpeta primero', 'info'); return }
  scanBtn.classList.add('loading')
  scanIcon.classList.add('spinning')
  try {
    const projects = await window.api.scanProjects(config.rootDir, config.depth || 1)
    allProjects = projects
    const existing = new Set(projects.map(p => p.path))
    for (const id of [...selectedIds]) if (!existing.has(id)) selectedIds.delete(id)
    applyFilter()
    toast(projects.length
      ? `${projects.length} proyecto${projects.length > 1 ? 's' : ''} encontrado${projects.length > 1 ? 's' : ''}`
      : 'No se encontraron proyectos Node.js', projects.length ? 'success' : 'info')
  } catch (e) {
    toast('Error al escanear la carpeta', 'error')
  } finally {
    scanBtn.classList.remove('loading')
    scanIcon.classList.remove('spinning')
  }
}

// ── Filter / Render ───────────────────────────────────────────────────────────
function applyFilter() {
  const q = searchInput.value.trim().toLowerCase()
  filteredProjects = q
    ? allProjects.filter(p => p.name.toLowerCase().includes(q) || p.folderName.toLowerCase().includes(q) || (p.description||'').toLowerCase().includes(q))
    : [...allProjects]
  renderProjects()
}

function renderProjects() {
  totalCount.textContent = allProjects.length
  updateSelectedCount()
  if (!filteredProjects.length) {
    emptyState.style.display = 'flex'
    projectsGrid.style.display = 'none'
    emptyState.querySelector('h3').textContent = allProjects.length ? 'Sin resultados' : 'No hay proyectos todavía'
    emptyState.querySelector('p').textContent  = allProjects.length ? 'Ningún proyecto coincide.' : 'Configurá la carpeta raíz y presioná Escanear.'
    return
  }
  emptyState.style.display = 'none'
  projectsGrid.style.display = 'grid'
  projectsGrid.innerHTML = ''
  filteredProjects.forEach(p => projectsGrid.appendChild(createCard(p)))
}

// ── Card ──────────────────────────────────────────────────────────────────────
function createCard(project) {
  const isSelected   = selectedIds.has(project.path)
  const isRunning    = runningSet.has(project.path)
  const activeScript = projectScripts[project.path] || project.defaultScript
  const pmLabel = { pnpm:'⚡pnpm', yarn:'🧶yarn', bun:'🍞bun', npm:'📦npm' }[project.packageManager||'npm']

  const card = document.createElement('div')
  card.className = `project-card fade-in${isSelected?' selected':''}${isRunning?' running not-selectable':''}`
  card.dataset.path = project.path

  card.innerHTML = `
    <div class="card-header">
      <div class="card-checkbox"></div>
      <div class="card-info">
        <div class="card-name-row">
          <span class="card-name" title="${esc(project.path)}">${esc(project.name)}</span>
          ${isRunning ? '<span class="running-pill"><span class="pulse-dot"></span>running</span>' : ''}
        </div>
        ${project.description ? `<div class="card-desc">${esc(project.description)}</div>` : ''}
        <div class="card-meta">
          <span class="pm-badge">${pmLabel}</span>
          ${project.gitBranch ? `<span class="git-badge" data-action="branch" data-tooltip="Cambiar rama git">⎇ ${esc(project.gitBranch)}</span>` : ''}
          ${project.port ? `
            <span class="port-badge-wrap${project.portInUse ? ' port-killable' : ''}">
              <span class="port-badge" data-action="open-port" data-port="${project.port}" data-tooltip="Abrir en el navegador">:${project.port}</span>
              ${project.portInUse ? `<button class="port-kill-btn" data-action="kill-port" data-port="${project.port}" data-tooltip="Matar proceso en :${project.port}">⊗</button>` : ''}
            </span>` : ''}
          ${project.version   ? `<span class="card-version">v${esc(project.version)}</span>` : ''}
        </div>
      </div>
    </div>
    <div class="card-footer">
      ${isRunning
        ? `<button class="stop-service-btn" data-action="stop" data-tooltip="Parar servicio">⏹ Stop</button>`
        : `<div class="script-selector">
            ${project.scripts.map(s => `<span class="script-tag${s===activeScript?' active':''}" data-script="${esc(s)}">${esc(s)}</span>`).join('')}
           </div>`
      }
      <div class="card-actions">
        ${!project.hasNodeModules ? '<span class="no-modules-badge" data-tooltip="node_modules no encontrado">⚠ deps</span>' : ''}
        ${isRunning ? `<button class="card-action-btn" data-action="logs" data-tooltip="Ver logs">≡</button>` : ''}
        <button class="card-action-btn" data-action="terminal" data-tooltip="Abrir en terminal">⌨</button>
        <button class="card-action-btn" data-action="finder"   data-tooltip="Mostrar en Finder">⊞</button>
      </div>
    </div>
  `

  card.addEventListener('click', (e) => {
    if (e.target.closest('[data-action]') || e.target.closest('[data-script]')) return
    if (runningSet.has(project.path)) return   // can't select a running project
    toggleSelect(project.path)
  })

  card.querySelectorAll('.script-tag').forEach(tag => {
    tag.addEventListener('click', (e) => {
      e.stopPropagation()
      projectScripts[project.path] = tag.dataset.script
      card.querySelectorAll('.script-tag').forEach(t => t.classList.toggle('active', t.dataset.script === tag.dataset.script))
    })
  })

  card.querySelectorAll('[data-action]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation()
      const a = btn.dataset.action
      if (a === 'finder')    window.api.revealInFinder(project.path)
      if (a === 'terminal')  window.api.openInTerminal(project.path)
      if (a === 'stop')      window.api.stopProject(project.path)
      if (a === 'logs')      { setActiveLogTab(project.path); openLogPanel() }
      if (a === 'branch')    showBranchPicker(project.path, btn)
      if (a === 'open-port') window.api.openExternal(`http://localhost:${btn.dataset.port}`)
      if (a === 'kill-port') {
        const port = btn.dataset.port
        btn.textContent = '…'
        btn.disabled = true
        window.api.killPort(parseInt(port)).then(res => {
          if (res.killed > 0) {
            toast(`Puerto :${port} liberado`, 'success')
            // Remove kill button — port is now free
            project.portInUse = false
            refreshCard(project.path)
          } else {
            toast(`Nada corriendo en :${port}`, 'info')
            btn.textContent = '⊗'
            btn.disabled = false
          }
        })
      }
    })
  })

  return card
}

function refreshCard(pp) {
  const el = projectsGrid.querySelector(`[data-path="${CSS.escape(pp)}"]`)
  const project = allProjects.find(p => p.path === pp)
  if (el && project) el.replaceWith(createCard(project))
}

// ── Selection ─────────────────────────────────────────────────────────────────
function toggleSelect(pp) {
  selectedIds.has(pp) ? selectedIds.delete(pp) : selectedIds.add(pp)
  const card = projectsGrid.querySelector(`[data-path="${CSS.escape(pp)}"]`)
  if (card) card.classList.toggle('selected', selectedIds.has(pp))
  updateSelectedCount()
}

function updateSelectedCount() {
  const n = selectedIds.size
  selectedCount.textContent = `${n} seleccionado${n !== 1 ? 's' : ''}`
  runBtn.disabled = n === 0
  const allVis = filteredProjects.length > 0 && filteredProjects.every(p => selectedIds.has(p.path))
  selectAllBtn.textContent = allVis ? 'Deseleccionar todos' : 'Seleccionar todos'
}

// ── Run ───────────────────────────────────────────────────────────────────────
async function runSelected() {
  const toRun = allProjects
    .filter(p => selectedIds.has(p.path) && !runningSet.has(p.path))
    .map(p => ({ ...p, selectedScript: projectScripts[p.path] || p.defaultScript }))
  if (!toRun.length) return
  runBtn.disabled = true
  runBtn.innerHTML = '<span class="run-icon spinning">⟳</span> Iniciando...'
  try {
    const results = await window.api.runProjects(toRun)
    const errors = results.filter(r => !r.success)
    if (errors.length) toast(`${errors.length} error${errors.length>1?'es':''} al iniciar`, 'error')
  } catch (e) {
    toast('Error al lanzar los servicios', 'error')
  } finally {
    runBtn.disabled = selectedIds.size === 0
    runBtn.innerHTML = '<span class="run-icon">▶</span> Run Dev'
  }
}

// ── Process events ────────────────────────────────────────────────────────────
function onProcessStarted({ projectPath, name }) {
  runningSet.add(projectPath)
  // Auto-deselect — running projects can't be re-run
  if (selectedIds.has(projectPath)) {
    selectedIds.delete(projectPath)
    updateSelectedCount()
  }
  logBuffers[projectPath] = [{ html: `<span style="color:#4ade80;font-weight:600">▶ ${esc(name)} started</span>` }]
  createLogTab(projectPath, name)
  setActiveLogTab(projectPath)
  openLogPanel()
  refreshCard(projectPath)
  updateRunningBadge()
}

function onProcessOutput({ projectPath, data, stream }) {
  if (!logBuffers[projectPath]) logBuffers[projectPath] = []
  data.split('\n').forEach((line, i, arr) => {
    if (i === arr.length - 1 && line === '') return
    logBuffers[projectPath].push({ html: ansiToHtml(line), cls: stream === 'stderr' ? 'line-stderr' : '' })
    if (logBuffers[projectPath].length > 2000) logBuffers[projectPath].shift()
  })
  if (activeLogTab === projectPath) flushLogLines(projectPath)
}

function onProcessExit({ projectPath, code }) {
  runningSet.delete(projectPath)
  if (logBuffers[projectPath]) {
    const color = code === 0 ? '#4ade80' : '#f87171'
    logBuffers[projectPath].push({ html: `<span style="color:${color}">■ Process exited (code ${code ?? '?'})</span>` })
  }
  if (activeLogTab === projectPath) flushLogLines(projectPath)
  refreshCard(projectPath)
  updateRunningBadge()
  const tab = logTabs.querySelector(`[data-path="${CSS.escape(projectPath)}"]`)
  if (tab) tab.classList.remove('active-proc')
}

// ── Log Panel ─────────────────────────────────────────────────────────────────
const LOG_MIN_H  = 80
const LOG_MAX_H  = () => window.innerHeight - 120  // leave room for toolbar + bottombar

function openLogPanel() {
  if (logPanelOpen) return
  logPanelOpen = true
  logPanel.classList.remove('log-collapsed')
  logToggleBtn.textContent = '▼ LOGS'
}

function toggleLogPanel() {
  logPanelOpen = !logPanelOpen
  logPanel.classList.toggle('log-collapsed', !logPanelOpen)
  logToggleBtn.textContent = logPanelOpen ? '▼ LOGS' : '▲ LOGS'
}

// ── Resize handle ─────────────────────────────────────────────────────────────
const logResizeHandle = document.getElementById('log-resize-handle')

logResizeHandle.addEventListener('mousedown', (e) => {
  if (!logPanelOpen) return
  e.preventDefault()

  const startY      = e.clientY
  const startHeight = logPanel.offsetHeight

  logPanel.classList.add('resizing')

  function onMove(e) {
    // Dragging up (negative delta) → panel grows
    const delta     = startY - e.clientY
    const newHeight = Math.min(LOG_MAX_H(), Math.max(LOG_MIN_H, startHeight + delta))
    logPanel.style.height = newHeight + 'px'
  }

  function onUp() {
    logPanel.classList.remove('resizing')
    document.removeEventListener('mousemove', onMove)
    document.removeEventListener('mouseup',   onUp)
  }

  document.addEventListener('mousemove', onMove)
  document.addEventListener('mouseup',   onUp)
})

function createLogTab(pp, name) {
  if (logTabs.querySelector(`[data-path="${CSS.escape(pp)}"]`)) return

  const tab = document.createElement('button')
  tab.className = 'log-tab active-proc'
  tab.dataset.path = pp
  tab.innerHTML = `<span class="tab-dot"></span><span class="tab-name">${esc(name)}</span><span class="tab-close" title="Cerrar">×</span>`
  tab.addEventListener('click', (e) => {
    if (e.target.classList.contains('tab-close')) { closeLogTab(pp); return }
    setActiveLogTab(pp)
  })
  logTabs.appendChild(tab)

  const body = document.createElement('div')
  body.className = 'log-body'
  body.dataset.path = pp
  body.innerHTML = '<div class="log-lines"></div>'
  logBodies.appendChild(body)
}

function closeLogTab(pp) {
  // Stop process if still running
  if (runningSet.has(pp)) window.api.stopProject(pp)

  delete logBuffers[pp]

  const tab  = logTabs.querySelector(`[data-path="${CSS.escape(pp)}"]`)
  const body = logBodies.querySelector(`.log-body[data-path="${CSS.escape(pp)}"]`)
  tab?.remove()
  body?.remove()

  if (activeLogTab === pp) {
    const nextTab = logTabs.querySelector('.log-tab')
    if (nextTab) setActiveLogTab(nextTab.dataset.path)
    else { activeLogTab = null; logPanelOpen = false; logPanel.classList.add('log-collapsed'); logToggleBtn.textContent = '▲ LOGS' }
  }
}

function setActiveLogTab(pp) {
  activeLogTab = pp
  logTabs.querySelectorAll('.log-tab').forEach(t => t.classList.toggle('active', t.dataset.path === pp))
  logBodies.querySelectorAll('.log-body').forEach(b => b.classList.toggle('active', b.dataset.path === pp))
  flushLogLines(pp)
}

function flushLogLines(pp) {
  const body = logBodies.querySelector(`.log-body[data-path="${CSS.escape(pp)}"]`)
  if (!body) return
  const linesEl = body.querySelector('.log-lines')
  const wasAtBottom = body.scrollTop + body.clientHeight >= body.scrollHeight - 60
  linesEl.innerHTML = (logBuffers[pp] || []).map(l => `<div class="log-line${l.cls?' '+l.cls:''}">${l.html}</div>`).join('')
  if (wasAtBottom) body.scrollTop = body.scrollHeight
}

function updateRunningBadge() {
  const n = runningSet.size
  runningBadge.classList.toggle('hidden', n === 0)
  runningNum.textContent = n
}

// ── Branch Picker ─────────────────────────────────────────────────────────────
let activePicker = null

async function showBranchPicker(pp, anchorEl) {
  closeBranchPicker()

  const result = await window.api.listBranches(pp)
  if (!result) { toast('No es un repositorio git', 'error'); return }

  const { branches, current } = result

  const picker = document.createElement('div')
  picker.className = 'branch-picker'
  picker.innerHTML = `
    <div class="bp-header">Cambiar rama</div>
    <input class="bp-search" placeholder="Buscar rama..." autocomplete="off" spellcheck="false" />
    <div class="bp-list">
      ${branches.map(b => `
        <div class="bp-item${b === current ? ' current' : ''}" data-branch="${esc(b)}">
          ${b === current ? '<span class="bp-check">✓</span>' : '<span class="bp-check"></span>'}
          <span class="bp-name">${esc(b)}</span>
        </div>
      `).join('')}
    </div>
  `

  // Position near anchor
  // Append hidden first so we can measure offsetWidth
  picker.style.visibility = 'hidden'
  document.body.appendChild(picker)
  activePicker = picker

  // Position after paint so offsetWidth is accurate
  requestAnimationFrame(() => {
    const rect = anchorEl.getBoundingClientRect()
    const w    = picker.offsetWidth
    const h    = picker.offsetHeight
    let top  = rect.bottom + 6
    let left = rect.left
    // Flip up if not enough room below
    if (top + h > window.innerHeight - 8) top = rect.top - h - 6
    // Keep within right edge
    if (left + w > window.innerWidth - 8) left = window.innerWidth - w - 8
    picker.style.top  = `${Math.max(8, top)}px`
    picker.style.left = `${Math.max(8, left)}px`
    picker.style.visibility = ''
  })

  // Search filter
  const searchEl = picker.querySelector('.bp-search')
  searchEl.focus()
  searchEl.addEventListener('input', () => {
    const q = searchEl.value.toLowerCase()
    picker.querySelectorAll('.bp-item').forEach(item => {
      item.style.display = item.dataset.branch.toLowerCase().includes(q) ? '' : 'none'
    })
  })

  // Branch click
  picker.querySelectorAll('.bp-item').forEach(item => {
    item.addEventListener('click', async () => {
      const branch = item.dataset.branch
      if (branch === current) { closeBranchPicker(); return }
      item.textContent = '...'
      const res = await window.api.checkoutBranch(pp, branch)
      closeBranchPicker()
      if (res.success) {
        // Update project data and card
        const p = allProjects.find(x => x.path === pp)
        if (p) { p.gitBranch = branch; refreshCard(pp) }
        toast(`Rama cambiada a ${branch}`, 'success')
      } else {
        toast(`Error: ${res.error}`, 'error')
      }
    })
  })

  // Close on outside click
  setTimeout(() => {
    document.addEventListener('click', closeBranchPicker, { once: true })
  }, 0)
}

function closeBranchPicker() {
  activePicker?.remove()
  activePicker = null
}

// ── Events ────────────────────────────────────────────────────────────────────
dirDisplay.addEventListener('click', async () => {
  const chosen = await window.api.openDirectoryPicker()
  if (!chosen) return
  config.rootDir = chosen
  await window.api.saveConfig({ rootDir: chosen })
  dirPathLabel.textContent = shortenPath(chosen)
  dirPathLabel.title = chosen
  allProjects = []; selectedIds.clear(); projectScripts = {}
  renderProjects()
  await scanProjects()
})

scanBtn.addEventListener('click', scanProjects)
searchInput.addEventListener('input', applyFilter)
searchInput.addEventListener('keydown', e => { if (e.key === 'Escape') { searchInput.value = ''; applyFilter() } })
selectAllBtn.addEventListener('click', () => {
  const allVis = filteredProjects.every(p => selectedIds.has(p.path))
  filteredProjects.forEach(p => allVis ? selectedIds.delete(p.path) : selectedIds.add(p.path))
  renderProjects()
})
runBtn.addEventListener('click', runSelected)
logToggleBtn.addEventListener('click', toggleLogPanel)
logCopyBtn.addEventListener('click', async () => {
  if (!activeLogTab || !logBuffers[activeLogTab]?.length) return
  // Strip HTML tags to get plain text
  const text = logBuffers[activeLogTab]
    .map(l => {
      const tmp = document.createElement('div')
      tmp.innerHTML = l.html
      return tmp.textContent
    })
    .join('\n')
  await navigator.clipboard.writeText(text)
  // Brief visual feedback on the button
  logCopyBtn.textContent = '✓ Copiado'
  setTimeout(() => { logCopyBtn.textContent = 'Copiar' }, 1500)
})

logClearBtn.addEventListener('click', () => {
  if (!activeLogTab) return
  logBuffers[activeLogTab] = []
  flushLogLines(activeLogTab)
})
stopAllBtn.addEventListener('click', async () => {
  await window.api.stopAll()
  toast('Todos los servicios parados', 'info')
})

// ── Helpers ───────────────────────────────────────────────────────────────────
function esc(s) {
  return String(s??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;')
}
function shortenPath(p) {
  if (!p) return '–'
  const h = p.replace(/^\/Users\/[^/]+/, '~')
  return h.length > 45 ? '…' + h.slice(-42) : h
}
function toast(msg, type = 'info', dur = 3000) {
  const el = document.createElement('div')
  el.className = `toast ${type}`
  el.textContent = msg
  document.getElementById('toast-container').appendChild(el)
  setTimeout(() => { el.style.transition='opacity .3s'; el.style.opacity='0'; setTimeout(()=>el.remove(),300) }, dur)
}

init()
