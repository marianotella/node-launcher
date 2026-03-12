const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('api', {
  getConfig:           ()         => ipcRenderer.invoke('get-config'),
  saveConfig:          (cfg)      => ipcRenderer.invoke('save-config', cfg),
  openDirectoryPicker: ()         => ipcRenderer.invoke('open-directory-picker'),
  scanProjects:        (dir, d)   => ipcRenderer.invoke('scan-projects', dir, d),
  runProjects:         (projects) => ipcRenderer.invoke('run-projects', projects),
  stopProject:         (pp)       => ipcRenderer.invoke('stop-project', pp),
  stopAll:             ()         => ipcRenderer.invoke('stop-all'),
  revealInFinder:      (pp)       => ipcRenderer.invoke('reveal-in-finder', pp),
  listBranches:        (pp)       => ipcRenderer.invoke('list-branches', pp),
  checkoutBranch:      (pp, b)    => ipcRenderer.invoke('checkout-branch', pp, b),
  openInTerminal:      (pp)       => ipcRenderer.invoke('open-in-terminal', pp),
  openExternal:        (url)      => ipcRenderer.invoke('open-external', url),
  killPort:            (port)     => ipcRenderer.invoke('kill-port', port),

  onProcessStarted: (cb) => ipcRenderer.on('process-started', (_e, d) => cb(d)),
  onProcessOutput:  (cb) => ipcRenderer.on('process-output',  (_e, d) => cb(d)),
  onProcessExit:    (cb) => ipcRenderer.on('process-exit',    (_e, d) => cb(d)),
  onProcessPort:    (cb) => ipcRenderer.on('process-port',    (_e, d) => cb(d)),
})
