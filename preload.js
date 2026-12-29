const { contextBridge, ipcRenderer } = require('electron');

// الجسر بين البرنامج (الصفحة) وإمكانيات الكمبيوتر: ملفات البيانات والنسخ الاحتياطية
contextBridge.exposeInMainWorld('appBridge', {
  version: '1.0.0',
  loadData: () => ipcRenderer.sendSync('data:load'),
  saveData: (json) => ipcRenderer.send('data:save', json),
  saveBackup: (name, bytes, keep) => ipcRenderer.invoke('file:save', name, bytes, keep),
  pickMirror: () => ipcRenderer.invoke('dir:pick'),
  cloudDetect: () => ipcRenderer.invoke('cloud:detect'),
  cloudUse: (kind, p) => ipcRenderer.invoke('cloud:use', kind, p),
  cloudPick: (kind) => ipcRenderer.invoke('cloud:pick', kind),
  cloudClear: (kind) => ipcRenderer.invoke('cloud:clear', kind),
  pickDataDir: () => ipcRenderer.invoke('dir:pickData'),
  getInfo: () => ipcRenderer.invoke('cfg:get'),
  deviceId: () => ipcRenderer.sendSync('act:id'),
  encState: () => ipcRenderer.sendSync('enc:state'),
  encUnlock: (pw) => ipcRenderer.invoke('enc:unlock', pw),
  encEnable: (pw, json) => ipcRenderer.invoke('enc:enable', pw, json),
  encDisable: (pw, json) => ipcRenderer.invoke('enc:disable', pw, json),
  encPack: (json) => ipcRenderer.invoke('enc:pack', json),
  encUnpack: (text, pw) => ipcRenderer.invoke('enc:unpack', text, pw),
  bkCheck: () => ipcRenderer.invoke('bk:check'),
  openFolder: () => ipcRenderer.invoke('folder:open'),
  selfHtml: () => ipcRenderer.invoke('app:self'),
  printPage: (opts) => ipcRenderer.invoke('page:print', opts),
  quit: () => ipcRenderer.send('app:quit')
});
