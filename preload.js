const { contextBridge, ipcRenderer } = require('electron');

// เลียนแบบ API เดิม (get/set/delete/list) แต่ backend จริงคือไฟล์บนเครื่อง ผ่าน main process
contextBridge.exposeInMainWorld('storage', {
  get: (key) => ipcRenderer.invoke('storage:get', key),
  set: (key, value) => ipcRenderer.invoke('storage:set', key, value),
  delete: (key) => ipcRenderer.invoke('storage:delete', key),
  list: (prefix) => ipcRenderer.invoke('storage:list', prefix),
});

contextBridge.exposeInMainWorld('nativeFile', {
  saveCpp: (content, suggestedName) => ipcRenderer.invoke('file:saveCpp', content, suggestedName),
  saveIno: (content, suggestedName) => ipcRenderer.invoke('file:saveIno', content, suggestedName),
  saveInoDirect: (content, filePath) => ipcRenderer.invoke('file:saveInoDirect', content, filePath),
  selectSketchFolder: () => ipcRenderer.invoke('file:selectSketchFolder'),
  openProjectJson: () => ipcRenderer.invoke('file:openProjectJson'),
  downloadProjectJson: (content, suggestedName) => ipcRenderer.invoke('file:downloadProjectJson', content, suggestedName),
  openStoreFolder: () => ipcRenderer.invoke('file:openStoreFolder'),
  getStoreDir: () => ipcRenderer.invoke('file:getStoreDir'),
});

// API สำหรับคอมไพล์/อัปโหลดโค้ดไปยังบอร์ด Arduino จริง
// รองรับการติดตั้ง arduino-cli อัตโนมัติจาก GitHub Releases และติดตั้งไลบรารี Friend Robot อัตโนมัติ
contextBridge.exposeInMainWorld('arduinoAPI', {
  checkCli: () => ipcRenderer.invoke('arduino:checkCli'),
  installCli: () => ipcRenderer.invoke('arduino:installCli'),
  installFriendRobot: () => ipcRenderer.invoke('arduino:installFriendRobot'),
  listBoards: () => ipcRenderer.invoke('arduino:listBoards'),
  upload: (opts) => ipcRenderer.invoke('arduino:upload', opts),
  onLog: (cb) => ipcRenderer.on('arduino:log', (event, line) => cb(line)),
  onInstallLog: (cb) => ipcRenderer.on('arduino:installLog', (event, line) => cb(line)),
});

contextBridge.exposeInMainWorld('nativeWindow', {
  toggleFullScreen: () => ipcRenderer.invoke('window:toggleFullScreen'),
  isFullScreen: () => ipcRenderer.invoke('window:isFullScreen'),
  onFullScreenChanged: (cb) => ipcRenderer.on('window:fullScreenChanged', (event, isFull) => cb(isFull)),
});
