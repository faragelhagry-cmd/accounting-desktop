const { contextBridge, ipcRenderer } = require('electron');

// الجسر بين البرنامج (الصفحة) وإمكانيات الكمبيوتر: ملفات البيانات والنسخ الاحتياطية
contextBridge.exposeInMainWorld('appBridge', {
  version: '1.0.0',
  loadData: () => ipcRenderer.sendSync('data:load'),
  saveData: (json) => ipcRenderer.send('data:save', json),
  saveBackup: (name, bytes) => ipcRenderer.invoke('file:save', name, bytes),
  pickMirror: () => ipcRenderer.invoke('dir:pick'),
  pickDataDir: () => ipcRenderer.invoke('dir:pickData'),
  getInfo: () => ipcRenderer.invoke('cfg:get'),
  openFolder: () => ipcRenderer.invoke('folder:open'),
  selfHtml: () => ipcRenderer.invoke('app:self'),
  printPage: (opts) => ipcRenderer.invoke('page:print', opts),
  quit: () => ipcRenderer.send('app:quit')
});
