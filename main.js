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
  // ==== ENC-BEGIN (تشفير البيانات: AES-256-GCM + scrypt) ====
  const crypto = require('crypto');
  let encKey = null, encSalt = null, encFile = false;
  const isEnv = (t) => typeof t === 'string' && t.startsWith('{"acc_enc"');
  const encDerive = (pw, saltB64) => crypto.scryptSync(String(pw), Buffer.from(saltB64, 'base64'), 32, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  const encPackWith = (key, salt, text) => {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', key, iv);
    const ct = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
    return JSON.stringify({ acc_enc: 1, v: 1, salt, iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), ct: ct.toString('base64') });
  };
  const encOpen = (key, text) => {
    const o = JSON.parse(text);
    const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(o.iv, 'base64'));
    d.setAuthTag(Buffer.from(o.tag, 'base64'));
    return Buffer.concat([d.update(Buffer.from(o.ct, 'base64')), d.final()]).toString('utf8');
  };
  const encPack = (text) => encPackWith(encKey, encSalt, text);
  // ==== ENC-END ====
  try { encFile = isEnv(fs.readFileSync(dataFile, 'utf8').slice(0, 40)); } catch (e) {}
  const mirrorDirs = () => { const c = readCfg(), L = []; [c.mirrorDir, c.mirrorGd, c.mirrorOd].forEach((x) => { if (x && fs.existsSync(x) && L.indexOf(x) < 0) L.push(x); }); return L; };
  const mirrorDir = () => mirrorDirs()[0] || null;

  function prune(dir, keep) {
    try {
      const files = fs.readdirSync(dir).map(n => ({ n, t: fs.statSync(path.join(dir, n)).mtimeMs })).sort((a, b) => b.t - a.t);
      files.slice(keep).forEach(f => { try { fs.unlinkSync(path.join(dir, f.n)); } catch (e) {} });
    } catch (e) {}
  }

  function copyToMirror(name, buf) {
    mirrorDirs().forEach((m) => {
      try { fs.writeFileSync(path.join(m, name), buf); const c = readCfg(); if (!c.lastMirror || Date.now() - c.lastMirror > 60e3) { c.lastMirror = Date.now(); writeCfg(c); } } catch (e) { log('mirror failed: ' + e.message); }
    });
  }

  // حفظ ملف البيانات الرئيسي (ذرّي: كتابة مؤقتة ثم إعادة تسمية)
  function flush() {
    if (pending == null) return;
    if (encFile && !encKey) { pending = null; log('save blocked: data is locked'); return; }
    const json = pending; pending = null;
    const out = encKey ? encPack(json) : json;
    try {
      ensure();
      const tmp = dataFile + '.tmp';
      if (fs.existsSync(dataFile) && Date.now() - lastRot > 3600e3) {
        fs.copyFileSync(dataFile, path.join(dataDir, 'data.prev.json'));
        lastRot = Date.now();
      }
      fs.writeFileSync(tmp, out);
      fs.renameSync(tmp, dataFile);
      if (Date.now() - lastAuto > 10 * 60e3) {
        lastAuto = Date.now();
        const day = new Date(Date.now() - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
        const name = 'auto-' + day + '.json';
        fs.writeFileSync(path.join(backupDir, name), out);
        copyToMirror(name, out);
        prune(backupDir, 150);
      }
    } catch (e) { log('save failed: ' + e.message); }
  }

  ipcMain.on('data:load', (e) => { try { const t = fs.readFileSync(dataFile, 'utf8'); if (isEnv(t)) { e.returnValue = encKey ? encOpen(encKey, t) : '__LOCKED__'; } else e.returnValue = t; } catch (err) { e.returnValue = encFile ? '__LOCKED__' : null; } });
  ipcMain.on('data:save', (e, json) => { pending = json; clearTimeout(timer); timer = setTimeout(flush, 400); });
  ipcMain.handle('file:save', (e, name, bytes) => {
    ensure();
    const safe = path.basename(String(name));
    let buf = Buffer.from(bytes);
    if (encKey) {
      if (/\.json$/i.test(safe)) { const t = buf.toString('utf8'); if (!isEnv(t)) buf = Buffer.from(encPack(t)); }
      else if (/\.xlsx$/i.test(safe)) return false;
    }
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
  // ---- ربط Google Drive / OneDrive عن طريق فولدر التزامن اللي بيتثبت على الجهاز ----
  const cloudDetect = () => {
    const home = require('os').homedir(), L = [];
    const add = (kind, name, p) => { try { if (p && fs.existsSync(p) && fs.statSync(p).isDirectory() && !L.some((x) => x.path === p)) L.push({ kind, name, path: p }); } catch (e) {} };
    ['OneDrive', 'OneDriveConsumer', 'OneDriveCommercial'].forEach((k) => add('onedrive', 'OneDrive', process.env[k]));
    try { fs.readdirSync(home).forEach((n) => { if (/^OneDrive/i.test(n)) add('onedrive', n, path.join(home, n)); if (/^(Google Drive|My Drive)$/i.test(n)) add('gdrive', n, path.join(home, n)); }); } catch (e) {}
    if (process.platform === 'win32') { 'DEFGHIJKLMNOPQRSTUVWXYZ'.split('').forEach((l) => { ['My Drive', 'Google Drive'].forEach((n) => add('gdrive', 'Google Drive (' + l + ':)', l + ':\\' + n)); }); }
    return L;
  };
  const cloudKey = { gdrive: 'mirrorGd', onedrive: 'mirrorOd' };
  const cloudSet = (kind, base) => {
    const target = path.join(base, 'Accounting-Backups');
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(path.join(target, '.write-test'), String(Date.now()));
    try { fs.unlinkSync(path.join(target, '.write-test')); } catch (e) {}
    const c = readCfg(); c[cloudKey[kind]] = target; writeCfg(c);
    try { const df = fs.readFileSync(dataFile); copyToMirror('data-latest.json', df); } catch (e) {}
    return target;
  };
  ipcMain.handle('cloud:detect', () => cloudDetect());
  ipcMain.handle('cloud:use', (e, kind, p) => {
    if (!cloudKey[kind]) return { ok: false, err: 'نوع غير معروف' };
    if (!cloudDetect().some((x) => x.path === p)) return { ok: false, err: 'الفولدر ده مش من اللي اتلقى' };
    try { return { ok: true, path: cloudSet(kind, p) }; } catch (err) { return { ok: false, err: err.message }; }
  });
  ipcMain.handle('cloud:pick', async (e, kind) => {
    if (!cloudKey[kind]) return { ok: false, err: 'نوع غير معروف' };
    const r = await dialog.showOpenDialog(win, { title: kind === 'gdrive' ? 'اختار فولدر Google Drive على الجهاز' : 'اختار فولدر OneDrive على الجهاز', properties: ['openDirectory'] });
    if (r.canceled || !r.filePaths[0]) return { ok: false, err: '' };
    try { return { ok: true, path: cloudSet(kind, r.filePaths[0]) }; } catch (err) { return { ok: false, err: err.message }; }
  });
  ipcMain.handle('cloud:clear', (e, kind) => { if (!cloudKey[kind]) return false; const c = readCfg(); delete c[cloudKey[kind]]; writeCfg(c); return true; });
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
  ipcMain.handle('cfg:get', () => ({ dataFile, backupDir, mirrorDir: mirrorDir() || '', mirrors: { gd: readCfg().mirrorGd || '', od: readCfg().mirrorOd || '', other: readCfg().mirrorDir || '' }, lastMirror: readCfg().lastMirror || 0, enc: encFile ? (encKey ? 'on' : 'locked') : 'off', version: app.getVersion() }));
  // ---- تشفير البيانات ----
  const delay = (ms) => new Promise((r) => setTimeout(r, ms));
  const encNames = /^(auto-|backup-)[^\\/]*\.json$/i;
  const encFiles = () => {
    const L = [path.join(dataDir, 'data.prev.json')];
    [backupDir].concat(mirrorDirs()).forEach((d) => { if (!d) return; try { fs.readdirSync(d).forEach((n) => { if (encNames.test(n)) L.push(path.join(d, n)); }); } catch (e) {} });
    return L;
  };
  const encConvert = (toEnc) => {
    encFiles().forEach((fp) => {
      try {
        if (!fs.existsSync(fp)) return;
        const t = fs.readFileSync(fp, 'utf8');
        if (toEnc) { if (isEnv(t)) return; const o = JSON.parse(t); if (!o || !o.items) return; fs.writeFileSync(fp, encPack(t)); }
        else { if (!isEnv(t)) return; fs.writeFileSync(fp, encOpen(encKey, t)); }
      } catch (e) { log('enc convert failed ' + fp + ': ' + e.message); }
    });
  };
  ipcMain.on('enc:state', (e) => { e.returnValue = encFile ? (encKey ? 'on' : 'locked') : 'off'; });
  ipcMain.handle('enc:unlock', async (e, pw) => {
    try {
      const t = fs.readFileSync(dataFile, 'utf8');
      if (!isEnv(t)) return { ok: false, err: 'الملف مش مشفّر' };
      const salt = JSON.parse(t).salt, key = encDerive(pw, salt);
      encOpen(key, t);
      encKey = key; encSalt = salt; encFile = true; log('unlocked');
      return { ok: true };
    } catch (err) { await delay(700); return { ok: false, err: 'الباسورد غلط' }; }
  });
  ipcMain.handle('enc:enable', (e, pw, json) => {
    if (encFile) return { ok: false, err: 'التشفير مفعّل بالفعل' };
    pw = String(pw || '');
    if (pw.length < 8) return { ok: false, err: 'الباسورد 8 حروف على الأقل' };
    try {
      const salt = crypto.randomBytes(16).toString('base64'), key = encDerive(pw, salt);
      ensure();
      const tmp = dataFile + '.tmp';
      fs.writeFileSync(tmp, encPackWith(key, salt, json));
      fs.renameSync(tmp, dataFile);
      encKey = key; encSalt = salt; encFile = true; pending = null;
      encConvert(true);
      log('encryption enabled');
      return { ok: true };
    } catch (err) { log('enable failed: ' + err.message); return { ok: false, err: err.message }; }
  });
  ipcMain.handle('enc:disable', async (e, pw, json) => {
    if (!encFile || !encKey) return { ok: false, err: 'التشفير مش مفعّل' };
    try {
      const k = encDerive(pw, encSalt);
      if (!crypto.timingSafeEqual(k, encKey)) throw new Error('bad');
    } catch (err) { await delay(700); return { ok: false, err: 'الباسورد غلط' }; }
    try {
      const tmp = dataFile + '.tmp';
      fs.writeFileSync(tmp, json);
      fs.renameSync(tmp, dataFile);
      encConvert(false);
      encKey = null; encSalt = null; encFile = false; pending = null;
      log('encryption disabled');
      return { ok: true };
    } catch (err) { log('disable failed: ' + err.message); return { ok: false, err: err.message }; }
  });
  ipcMain.handle('enc:pack', (e, json) => (encKey ? encPack(json) : json));
  ipcMain.handle('enc:unpack', async (e, text, pw) => {
    try {
      const o = JSON.parse(text);
      if (!o || !o.acc_enc) return { ok: false, err: 'الملف مش مشفّر' };
      let k;
      if (pw == null || pw === '') { if (!encKey || o.salt !== encSalt) return { ok: false, err: 'محتاج باسورد' }; k = encKey; }
      else k = encDerive(pw, o.salt);
      return { ok: true, json: encOpen(k, text) };
    } catch (err) { await delay(700); return { ok: false, err: 'الباسورد غلط أو الملف تالف' }; }
  });
  // فحص النسخ الاحتياطية: بيفتح أحدث الملفات ويتأكد إنها سليمة ويعدّ محتوياتها
  ipcMain.handle('bk:check', () => {
    const cnt = (o) => ({ items: (o.items || []).length, sales: (o.sales || []).length, sup: (o.sup || []).length, cash: (o.cash || []).length, wd: (o.wd || []).length, u: (o.u || []).length });
    const out = [];
    const probe = (fp, label) => {
      try {
        const st = fs.statSync(fp);
        let t = fs.readFileSync(fp, 'utf8'), enc = false;
        if (isEnv(t)) { enc = true; if (!encKey) { out.push({ label, name: path.basename(fp), t: st.mtimeMs, size: st.size, ok: false, enc, err: 'مشفّر ومقفول' }); return; } t = encOpen(encKey, t); }
        const o = JSON.parse(t);
        const ok = !!(o && o.items && o.sales && o.set);
        out.push({ label, name: path.basename(fp), t: st.mtimeMs, size: st.size, ok, enc, c: ok ? cnt(o) : null, err: ok ? '' : 'مش شكل بيانات البرنامج' });
      } catch (err) { out.push({ label, name: path.basename(fp), t: 0, size: 0, ok: false, err: 'تالف: ' + err.message }); }
    };
    const newest = (d, n) => { try { return fs.readdirSync(d).filter((x) => encNames.test(x)).map((x) => ({ x, t: fs.statSync(path.join(d, x)).mtimeMs })).sort((a, b) => b.t - a.t).slice(0, n).map((f) => path.join(d, f.x)); } catch (e) { return []; } };
    probe(dataFile, 'الملف الرئيسي');
    if (fs.existsSync(path.join(dataDir, 'data.prev.json'))) probe(path.join(dataDir, 'data.prev.json'), 'نسخة الساعة اللي فاتت');
    newest(backupDir, 2).forEach((fp) => probe(fp, 'فولدر النسخ على الجهاز'));
    mirrorDirs().forEach((md) => newest(md, 2).forEach((fp) => probe(fp, 'النسخة المرآة (مكان تاني)')));
    return out;
  });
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
  // رقم الجهاز لتفعيل البرنامج: مشتق من معرّف ويندوز (MachineGuid) وبيفضل ثابت حتى بعد إعادة تثبيت البرنامج
  function deviceId() {
    let raw = '';
    try {
      if (process.platform === 'win32') {
        const out = require('child_process').execSync('reg query "HKLM\\SOFTWARE\\Microsoft\\Cryptography" /v MachineGuid', { encoding: 'utf8', windowsHide: true, timeout: 5000 });
        const m = out.match(/MachineGuid\s+REG_SZ\s+(\S+)/i);
        if (m) raw = m[1];
      }
    } catch (e) {}
    if (!raw) {
      const f = path.join(app.getPath('userData'), 'device.id');
      try { raw = fs.readFileSync(f, 'utf8').trim(); } catch (e) {}
      if (!raw) { raw = require('crypto').randomUUID(); try { fs.writeFileSync(f, raw); } catch (e) {} }
    }
    const h = require('crypto').createHash('sha256').update('ACCDEV|' + raw).digest('hex').toUpperCase().slice(0, 12);
    return h.match(/.{4}/g).join('-');
  }
  ipcMain.on('act:id', (e) => { e.returnValue = deviceId(); });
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
      webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, devTools: !app.isPackaged }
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
      if (!app.isPackaged && input.type === 'keyDown' && (input.key === 'F12' || (input.control && input.shift && String(input.key).toUpperCase() === 'I'))) wc.toggleDevTools();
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
