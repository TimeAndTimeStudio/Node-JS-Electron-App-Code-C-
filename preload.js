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
  openStoreFolder: () => ipcRenderer.invoke('file:openStoreFolder'),
  getStoreDir: () => ipcRenderer.invoke('file:getStoreDir'),
});

contextBridge.exposeInMainWorld('nativeWindow', {
  toggleFullScreen: () => ipcRenderer.invoke('window:toggleFullScreen'),
  isFullScreen: () => ipcRenderer.invoke('window:isFullScreen'),
  onFullScreenChanged: (cb) => ipcRenderer.on('window:fullScreenChanged', (event, isFull) => cb(isFull)),
});
