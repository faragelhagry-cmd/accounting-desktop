const { app, BrowserWindow, ipcMain, dialog, shell, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const { autoUpdater } = require('electron-updater');

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  // شاشة بيضاء على بعض أجهزة ويندوز (كروت شاشة قديمة أو أجهزة افتراضية): نقفل تسريع الجرافيكس
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch('disable-gpu');

  const prefFile = path.join(app.getPath('userData'), 'datadir-pref.json');
  function resolveDataDir() {
    try {
      const p = JSON.parse(fs.readFileSync(prefFile, 'utf8')).dir;
      if (p && fs.existsSync(p)) return p;
    } catch (e) {}
    return path.join(app.getPath('documents'), 'Accounting');
  }
  const dataDir = resolveDataDir();
  const dataFile = path.join(dataDir, 'data.json');
  const backupDir = path.join(dataDir, 'Backups');
  const cfgFile = path.join(dataDir, 'config.json');
  const logFile = path.join(dataDir, 'log.txt');
  const APP_TITLE = 'نظام محاسبة معرض الشباسي';
  let win = null, forceQuit = false;
  let pending = null, timer = null, lastRot = 0, lastAuto = 0;

  const ensure = () => { fs.mkdirSync(backupDir, { recursive: true }); };
  function log(msg) {
    try { fs.mkdirSync(dataDir, { recursive: true }); fs.appendFileSync(logFile, '[' + new Date().toISOString() + '] ' + msg + '\n'); } catch (e) {}
  }
  const readCfg = () => { try { return JSON.parse(fs.readFileSync(cfgFile, 'utf8')); } catch (e) { return {}; } };
  const writeCfg = (c) => { ensure(); fs.writeFileSync(cfgFile, JSON.stringify(c, null, 2)); };
  const mirrorDir = () => { const m = readCfg().mirrorDir; return m && fs.existsSync(m) ? m : null; };

  function prune(dir, keep) {
    try {
      const files = fs.readdirSync(dir).map(n => ({ n, t: fs.statSync(path.join(dir, n)).mtimeMs })).sort((a, b) => b.t - a.t);
      files.slice(keep).forEach(f => { try { fs.unlinkSync(path.join(dir, f.n)); } catch (e) {} });
    } catch (e) {}
  }

  function copyToMirror(name, buf) {
    const m = mirrorDir();
    if (!m) return;
    try { fs.writeFileSync(path.join(m, name), buf); } catch (e) { log('mirror failed: ' + e.message); }
  }

  // حفظ ملف البيانات الرئيسي (ذرّي: كتابة مؤقتة ثم إعادة تسمية)
  function flush() {
    if (pending == null) return;
    const json = pending; pending = null;
    try {
      ensure();
      const tmp = dataFile + '.tmp';
      if (fs.existsSync(dataFile) && Date.now() - lastRot > 3600e3) {
        fs.copyFileSync(dataFile, path.join(dataDir, 'data.prev.json'));
        lastRot = Date.now();
      }
      fs.writeFileSync(tmp, json);
      fs.renameSync(tmp, dataFile);
      if (Date.now() - lastAuto > 10 * 60e3) {
        lastAuto = Date.now();
        const day = new Date(Date.now() - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
        const name = 'auto-' + day + '.json';
        fs.writeFileSync(path.join(backupDir, name), json);
        copyToMirror(name, json);
        prune(backupDir, 150);
      }
    } catch (e) { log('save failed: ' + e.message); }
  }

  ipcMain.on('data:load', (e) => { try { e.returnValue = fs.readFileSync(dataFile, 'utf8'); } catch (err) { e.returnValue = null; } });
  ipcMain.on('data:save', (e, json) => { pending = json; clearTimeout(timer); timer = setTimeout(flush, 400); });
  ipcMain.handle('file:save', (e, name, bytes) => {
    ensure();
    const safe = path.basename(String(name));
    const buf = Buffer.from(bytes);
    fs.writeFileSync(path.join(backupDir, safe), buf);
    copyToMirror(safe, buf);
    prune(backupDir, 150);
    return true;
  });
  ipcMain.handle('dir:pick', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'اختار فولدر Google Drive للنسخ الاحتياطي', properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled || !r.filePaths[0]) return null;
    const c = readCfg(); c.mirrorDir = r.filePaths[0]; writeCfg(c);
    return c.mirrorDir;
  });
  ipcMain.handle('dir:pickData', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'اختار فولدر جديد لحفظ بيانات البرنامج', properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled || !r.filePaths[0]) return null;
    const newDir = r.filePaths[0];
    if (path.resolve(newDir) === path.resolve(dataDir)) return { ok: false, err: 'ده نفس الفولدر الحالي بالظبط' };
    try {
      fs.mkdirSync(newDir, { recursive: true });
      ['data.json', 'data.prev.json', 'config.json', 'log.txt'].forEach((f) => {
        const src = path.join(dataDir, f);
        if (fs.existsSync(src)) fs.copyFileSync(src, path.join(newDir, f));
      });
      const srcB = path.join(dataDir, 'Backups'), dstB = path.join(newDir, 'Backups');
      if (fs.existsSync(srcB)) {
        fs.mkdirSync(dstB, { recursive: true });
        fs.readdirSync(srcB).forEach((f) => { try { fs.copyFileSync(path.join(srcB, f), path.join(dstB, f)); } catch (e) {} });
      }
      fs.mkdirSync(path.dirname(prefFile), { recursive: true });
      fs.writeFileSync(prefFile, JSON.stringify({ dir: newDir }));
      log('data dir changed to ' + newDir);
      setTimeout(() => { app.relaunch(); app.exit(0); }, 400);
      return { ok: true, dir: newDir };
    } catch (e) {
      log('pickData failed: ' + e.message);
      return { ok: false, err: e.message };
    }
  });
  ipcMain.handle('cfg:get', () => ({ dataFile, backupDir, mirrorDir: readCfg().mirrorDir || '', version: app.getVersion() }));
  // طباعة عبر نافذة الطباعة الأصلية لنظام التشغيل (بدون هيدر/فوتر المتصفح، وبهوامش ثابتة)
  ipcMain.handle('page:print', (e, opts) => new Promise((resolve) => {
    const wc = win.webContents;
    wc.print({
      silent: false,
      printBackground: true,
      margins: { marginType: 'none' },
      pageSize: 'A4',
      ...(opts || {})
    }, (success, errorType) => {
      if (!success && errorType) log('print failed: ' + errorType);
      resolve({ success, errorType });
    });
  }));
  ipcMain.handle('folder:open', () => { ensure(); return shell.openPath(dataDir); });
  ipcMain.handle('app:self', () => {
    const p = indexPath();
    if (!p) throw new Error('index.html not found');
    let html = fs.readFileSync(p, 'utf8');
    if (!html.includes('/*__SNAP__*/')) {
      const jsPath = path.join(path.dirname(p), 'app.js');
      if (fs.existsSync(jsPath)) {
        const js = fs.readFileSync(jsPath, 'utf8');
        if (js.includes('/*__SNAP__*/')) html = html.replace('<script src="app.js"></script>', '<script>' + js + '</script>');
      }
    }
    return html;
  });
  ipcMain.on('app:quit', () => { forceQuit = true; flush(); app.quit(); });

  // صفحة البرنامج: الأولوية للـ index.html جنب main.js، وبعدين الأماكن القديمة
  function indexPath() {
    for (const c of ['index.html', path.join('app', 'index.html'), path.join('www', 'index.html')]) {
      const p = path.join(__dirname, c);
      try { if (fs.existsSync(p)) return p; } catch (e) {}
    }
    return null;
  }
  function listDir() { try { return fs.readdirSync(__dirname).join(', '); } catch (e) { return '(مش قادر أقرا الفولدر)'; } }

  const errPage = (t) => 'data:text/html;charset=utf-8,' + encodeURIComponent(
    '<meta charset="utf-8"><body dir="rtl" style="font-family:Tahoma,Arial;padding:40px;background:#fff;color:#222"><h2>البرنامج ما قدرش يفتح الصفحة الرئيسية</h2><p>' + t +
    '</p><p>تفاصيل المشكلة متسجّلة في الملف:<br><b dir="ltr">' + logFile + '</b></p><p>ابعت الملف ده لمطوّر البرنامج.</p>');

  function createWindow() {
    Menu.setApplicationMenu(null);
    log('starting v' + app.getVersion() + ' electron ' + process.versions.electron + ' chrome ' + process.versions.chrome);
    const iconPath = path.join(__dirname, 'icon.ico');
    win = new BrowserWindow({
      width: 1366, height: 820, show: true, backgroundColor: '#eef2f1', autoHideMenuBar: true, title: APP_TITLE,
      icon: fs.existsSync(iconPath) ? iconPath : undefined,
      webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false }
    });
    win.maximize();
    const wc = win.webContents;

    wc.on('did-finish-load', () => log('page loaded'));
    wc.on('did-fail-load', (e, code, desc, url, isMain) => {
      log('did-fail-load ' + code + ' ' + desc + ' ' + url);
      if (isMain && code !== -3) win.loadURL(errPage(desc + ' (' + code + ')'));
    });
    wc.on('render-process-gone', (e, d) => { log('render-process-gone ' + JSON.stringify(d)); try { win.reload(); } catch (x) {} });
    wc.on('preload-error', (e, p, err) => log('preload-error ' + p + ' ' + (err && err.message)));
    wc.on('unresponsive', () => log('unresponsive'));
    wc.on('console-message', (e, level, message, line, source) => {
      const lv = (typeof level === 'object' && level) ? level.level : level;
      if (lv === 'error' || lv >= 2) log('console-error ' + message + ' (' + source + ':' + line + ')');
    });
    // F12 أو Ctrl+Shift+I يفتحوا أدوات المطوّر (للتشخيص)
    wc.on('before-input-event', (e, input) => {
      if (input.type === 'keyDown' && (input.key === 'F12' || (input.control && input.shift && String(input.key).toUpperCase() === 'I'))) wc.toggleDevTools();
    });

    // الروابط الخارجية (واتساب، اتصال...) تتفتح في المتصفح العادي
    wc.setWindowOpenHandler(({ url }) => {
      if (/^(https?:|tel:|mailto:)/i.test(url)) shell.openExternal(url);
      return { action: 'deny' };
    });
    wc.on('will-navigate', (e, url) => { if (!url.startsWith('file:') && !url.startsWith('data:')) { e.preventDefault(); if (/^https?:/i.test(url)) shell.openExternal(url); } });
    wc.on('will-prevent-unload', (e) => e.preventDefault());

    const idx = indexPath();
    if (!idx) {
      const files = listDir();
      log('index.html NOT FOUND in ' + __dirname + ' | files: ' + files);
      win.loadURL(errPage('ملف صفحة البرنامج (index.html) مش موجود جوه التثبيت.<br>الملفات الموجودة: <span dir="ltr">' + files + '</span><br>الحل: ارفع ملف index.html جنب main.js في GitHub وابنِ النسخة من جديد.'));
      return;
    }
    log('loading ' + idx);
    win.loadFile(idx).catch((err) => log('loadFile failed: ' + err.message));

    // لو الصفحة فضلت فاضية بعد 12 ثانية: نسجّل المشكلة ونبلّغ المستخدم
    setTimeout(async () => {
      try {
        const n = await wc.executeJavaScript("(document.getElementById('app')||{innerHTML:''}).innerHTML.length");
        if (!n) {
          log('blank page after 12s');
          const r = await dialog.showMessageBox(win, { type: 'warning', title: APP_TITLE, message: 'الشاشة لسه فاضية', detail: 'تفاصيل المشكلة اتسجّلت في:\n' + logFile + '\nجرّب تقفل البرنامج وتفتحه تاني، ولو فضل كده ابعت الملف ده للمطوّر.', buttons: ['فتح فولدر السجل', 'إغلاق'] });
          if (r.response === 0) shell.openPath(dataDir);
        }
      } catch (x) { log('watchdog: ' + x.message); }
    }, 12000);

    // الإغلاق: البرنامج بيطلب حفظ الملف اليومي وإرسال التقرير قبل ما يقفل
    win.on('close', async (e) => {
      if (forceQuit) return;
      e.preventDefault();
      let loggedIn = false;
      try { loggedIn = await wc.executeJavaScript("typeof U!='undefined'&&!!U"); } catch (x) {}
      if (!loggedIn) { forceQuit = true; flush(); win.close(); return; }
      try { await wc.executeJavaScript("window.dispatchEvent(new Event('app-close-request'))"); } catch (x) { forceQuit = true; flush(); win.close(); }
    });
  }

  // تحديث تلقائي: بيدوّر على نسخة أحدث على GitHub، ينزّلها في الخلفية، ويسأل المستخدم قبل التفعيل
  function setupAutoUpdate() {
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.on('error', (err) => log('autoUpdate error: ' + (err && err.message || err)));
    autoUpdater.on('update-downloaded', async (info) => {
      log('update downloaded: ' + info.version);
      try {
        const r = await dialog.showMessageBox(win, {
          type: 'info', title: APP_TITLE,
          message: 'في تحديث جديد للبرنامج (نسخة ' + info.version + ')',
          detail: 'اتحمّل خلال الخلفية وجاهز للتركيب. تحب تحدّث دلوقتي (هيقفل البرنامج ويفتح تاني بالنسخة الجديدة)، ولا لما تقفله بنفسك؟',
          buttons: ['تحديث دلوقتي', 'بعدين'], defaultId: 0, cancelId: 1
        });
        if (r.response === 0) { forceQuit = true; flush(); autoUpdater.quitAndInstall(); }
      } catch (e) { log('update prompt failed: ' + e.message); }
    });
    autoUpdater.checkForUpdatesAndNotify().catch((e) => log('checkForUpdates failed: ' + (e && e.message || e)));
  }

  process.on('uncaughtException', (err) => log('uncaughtException ' + (err && err.stack || err)));
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.on('before-quit', () => { flush(); });
  app.on('window-all-closed', () => { flush(); app.quit(); });
  app.whenReady().then(createWindow).then(() => { setTimeout(setupAutoUpdate, 5000); });
}
