const { app, BrowserWindow, ipcMain, dialog, shell, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const https = require('https');
const { spawn, execFile } = require('child_process');

app.setName('Robot By TAT');

// ---- แก้ปัญหา "Unable to move the cache: Access is denied" บน Windows ----
// สาเหตุหลักมักเกิดจากเปิดแอปพร้อมกันหลายอินสแตนซ์ ทำให้แย่งกันล็อกโฟลเดอร์ cache เดียวกัน
// จึงบังคับให้เปิดได้ครั้งละ 1 อินสแตนซ์ (ถ้าเปิดซ้ำจะสลับไปโฟกัสหน้าต่างเดิมแทน)
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const win = BrowserWindow.getAllWindows()[0];
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
}

// ลดโอกาสเกิด error จาก GPU shader disk cache บนเครื่องที่ไดรฟ์ระบบมีปัญหาสิทธิ์/พื้นที่เขียนไฟล์
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');

// โฟลเดอร์เก็บไฟล์โปรเจกต์ทั้งหมด (ไฟล์จริงบนเครื่อง ไม่ใช่ localStorage)
// ใช้โฟลเดอร์ Documents แทน userData/AppData เพราะ AppData ถูกซ่อนลึกมาก
// ผู้ใช้หาไม่เจอเองว่าไฟล์ไปอยู่ที่ไหน ทำให้เข้าใจผิดว่า "ไม่ได้เซฟ"
function getStoreDir() {
  let base;
  try {
    base = app.getPath('documents');
  } catch (e) {
    base = app.getPath('userData'); // เผื่อบางเครื่องไม่มี Documents (เช่นบาง Linux)
  }
  const dir = path.join(base, 'Robot By TAT');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function keyToFile(key) {
  // ห้ามมี ':' เพราะ Windows ใช้ ':' เฉพาะ drive letter เท่านั้น (เช่น C:)
  // ถ้าปล่อยผ่านจะทำให้ fs.renameSync พังด้วย EINVAL บน Windows
  const safe = key.replace(/[^a-zA-Z0-9_\-.]/g, '_');
  return path.join(getStoreDir(), safe + '.json');
}

// ---- storage:* คือ backend จริงที่เขียน/อ่านไฟล์ .json ลงดิสก์ ----
// เขียนแบบ atomic: เขียนลงไฟล์ temp ก่อนแล้วค่อย rename ทับไฟล์จริง
// ป้องกันไฟล์เหลือขนาด 0 ไบต์ กรณีโปรแกรมถูกปิด/ค้างระหว่างเขียนพอดี
ipcMain.handle('storage:set', (event, key, value) => {
  try {
    if (value === undefined || value === null) {
      console.error('storage:set failed: value ว่างเปล่า (undefined/null)');
      return null;
    }
    const content = JSON.stringify({ key, value });
    if (!content || content.length === 0) {
      console.error('storage:set failed: เนื้อหาที่จะเขียนว่างเปล่า');
      return null;
    }
    const file = keyToFile(key);
    const tmpFile = file + '.tmp' + process.pid + '_' + Date.now();
    fs.writeFileSync(tmpFile, content, 'utf-8');
    const written = fs.readFileSync(tmpFile, 'utf-8');
    if (written.length !== content.length) {
      fs.unlinkSync(tmpFile);
      throw new Error('เขียนไฟล์ temp ไม่ครบ (' + written.length + '/' + content.length + ' ตัวอักษร)');
    }
    fs.renameSync(tmpFile, file); // atomic บนระบบไฟล์เดียวกัน
    return { key, value };
  } catch (err) {
    console.error('storage:set failed', err);
    return null;
  }
});

ipcMain.handle('storage:get', (event, key) => {
  try {
    const f = keyToFile(key);
    if (!fs.existsSync(f)) return null;
    return JSON.parse(fs.readFileSync(f, 'utf-8'));
  } catch (err) {
    console.error('storage:get failed', err);
    return null;
  }
});

ipcMain.handle('storage:delete', (event, key) => {
  try {
    const f = keyToFile(key);
    if (fs.existsSync(f)) fs.unlinkSync(f);
    return { key, deleted: true };
  } catch (err) {
    console.error('storage:delete failed', err);
    return null;
  }
});

ipcMain.handle('storage:list', (event, prefix) => {
  try {
    const dir = getStoreDir();
    const allFiles = fs.readdirSync(dir);
    // ล้าง .tmp ค้างจากการ rename ที่เคยพังไว้ก่อนหน้า (เช่นบั๊ก ':' บน Windows)
    allFiles.filter(f => f.includes('.tmp')).forEach(f => {
      try { fs.unlinkSync(path.join(dir, f)); console.warn('ลบไฟล์ temp ค้าง:', f); } catch (e) {}
    });
    const files = allFiles.filter(f => f.endsWith('.json') && !f.includes('.tmp'));
    const keys = [];
    for (const f of files) {
      const full = path.join(dir, f);
      try {
        const raw = fs.readFileSync(full, 'utf-8');
        if (!raw || raw.length === 0) {
          // ไฟล์เสีย/ว่างเปล่าจากบั๊กเก่า ลบทิ้งเพื่อไม่ให้ค้างอยู่ในระบบ
          console.warn('พบไฟล์ว่างเปล่า ลบทิ้ง:', full);
          fs.unlinkSync(full);
          continue;
        }
        const data = JSON.parse(raw);
        if (data && data.key && (!prefix || data.key.startsWith(prefix))) keys.push(data.key);
      } catch (e) {
        console.warn('พบไฟล์เสีย ข้ามไป:', full, e.message);
      }
    }
    return { keys };
  } catch (err) {
    console.error('storage:list failed', err);
    return { keys: [] };
  }
});

// ---- เปิด dialog ให้ผู้ใช้เลือกที่บันทึกไฟล์ .cpp ลงเครื่องโดยตรง ----
ipcMain.handle('file:saveCpp', async (event, content, suggestedName) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const res = await dialog.showSaveDialog(win, {
    title: 'บันทึกไฟล์ C++',
    defaultPath: suggestedName || 'program.cpp',
    filters: [{ name: 'C++ Source', extensions: ['cpp'] }]
  });
  if (res.canceled || !res.filePath) return null;
  fs.writeFileSync(res.filePath, content, 'utf-8');
  return res.filePath;
});

// ---- บันทึกไฟล์ .ino ตรงไปยัง path ที่จำไว้แล้ว (ไม่เปิด dialog) ใช้ตอน auto-export หลังกดบันทึกโปรเจกต์ ----
ipcMain.handle('file:saveInoDirect', async (event, content, filePath) => {
  if (!filePath) return { error: 'ไม่มี path ที่จำไว้' };
  try {
    fs.writeFileSync(filePath, content, 'utf-8');
    return { filePath };
  } catch (err) {
    console.error('file:saveInoDirect failed', err);
    return { error: err.message };
  }
});

// ---- เปิด dialog ให้ผู้ใช้เลือกที่บันทึกไฟล์ .ino (Arduino sketch) ลงเครื่องโดยตรง ----
// บันทึกไฟล์ตรงตามตำแหน่ง/ชื่อที่ผู้ใช้เลือกเท่านั้น ไม่สร้างโฟลเดอร์ sketch ให้อัตโนมัติ
ipcMain.handle('file:saveIno', async (event, content, suggestedName) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const res = await dialog.showSaveDialog(win, {
    title: 'บันทึกไฟล์ Arduino (.ino)',
    defaultPath: suggestedName || 'sketch.ino',
    filters: [{ name: 'Arduino Sketch', extensions: ['ino'] }]
  });
  if (res.canceled || !res.filePath) return null;
  try {
    let filePath = res.filePath;
    if (!filePath.toLowerCase().endsWith('.ino')) filePath += '.ino';
    fs.writeFileSync(filePath, content, 'utf-8');
    return { filePath, sketchDir: path.dirname(filePath) };
  } catch (err) {
    console.error('file:saveIno failed', err);
    return { error: err.message };
  }
});

// ---- Arduino CLI ----
// รองรับ 2 โหมด: ใช้ arduino-cli ที่ติดตั้งไว้แล้วใน PATH ของเครื่อง
// หรือดาวน์โหลด/ติดตั้งอัตโนมัติจาก GitHub Releases ของ arduino/arduino-cli มาเก็บไว้ในโฟลเดอร์ของแอปเอง
// อ้างอิง: https://github.com/arduino/arduino-cli/releases

// URL รายการ Additional Boards Manager สำหรับ Friend Robot รุ่น AVR (Nano / Pro / Hifi)
// จำกัดให้ดาวน์โหลด/ติดตั้งเฉพาะแพ็กเกจ AVR เท่านั้น (ไม่ดึง ESP32/RP2040 อีกต่อไป)
const FRIEND_ROBOT_BOARD_URLS = [
  'https://raw.githubusercontent.com/friend-anupong/FRIENDROBOT_LIBRARY/main/package_FriendRobot_AVR_index.json'
].join(',');

function binDir() {
  return path.join(app.getPath('userData'), 'arduino-cli-bin');
}
function binName() {
  return process.platform === 'win32' ? 'arduino-cli.exe' : 'arduino-cli';
}
// หาไบนารีที่แอปดาวน์โหลดมาเองก่อน ถ้าไม่มีค่อย fallback ไปใช้ตัวที่อยู่ใน PATH ของระบบ
function getBundledCliPath() {
  const p = path.join(binDir(), binName());
  return fs.existsSync(p) ? p : null;
}
// ใช้เฉพาะ arduino-cli ที่แอปดาวน์โหลด/ติดตั้งไว้เองในโฟลเดอร์ของแอปเท่านั้น
// ไม่ fallback ไปเรียกตัวที่อาจติดตั้งอยู่ในเครื่อง/PATH ของระบบ เพื่อกันปัญหาเวอร์ชันไม่ตรงกัน
function getCliCommand() {
  return getBundledCliPath();
}

function runCli(args) {
  return new Promise((resolve) => {
    const cmd = getCliCommand();
    if (!cmd) {
      resolve({ error: { code: 'ENOENT', message: 'ยังไม่ได้ติดตั้ง arduino-cli ในแอป' }, stdout: '', stderr: '' });
      return;
    }
    execFile(cmd, args, { maxBuffer: 20 * 1024 * 1024 }, (error, stdout, stderr) => {
      resolve({ error, stdout: stdout || '', stderr: stderr || '' });
    });
  });
}

// เช็คแค่ว่าแอปติดตั้ง arduino-cli ไว้ในโฟลเดอร์ของแอปเองแล้วหรือยัง (ไม่รันคำสั่งไปเช็คในเครื่อง/PATH ของระบบ)
ipcMain.handle('arduino:checkCli', async () => {
  const bundled = getBundledCliPath();
  if (!bundled) {
    return {
      installed: false,
      error: 'ยังไม่ได้ติดตั้ง arduino-cli กดปุ่ม "ติดตั้ง arduino-cli อัตโนมัติ" เพื่อดาวน์โหลดให้อัตโนมัติ'
    };
  }
  const { error, stdout } = await runCli(['version']);
  if (error) {
    return { installed: false, error: 'พบไฟล์ arduino-cli แต่รันไม่ได้: ' + error.message };
  }
  return { installed: true, version: stdout.trim(), path: bundled };
});

// ---- ดาวน์โหลด/ติดตั้ง arduino-cli อัตโนมัติจาก GitHub Releases ----
function getPlatformAssetKey() {
  const plat = process.platform;
  const arch = process.arch;
  if (plat === 'win32') {
    return { osPart: 'Windows', archPart: arch === 'arm64' ? 'ARM64' : (arch === 'ia32' ? '32bit' : '64bit'), ext: '.zip' };
  }
  if (plat === 'darwin') {
    return { osPart: 'macOS', archPart: arch === 'arm64' ? 'ARM64' : '64bit', ext: '.tar.gz' };
  }
  let archPart = '64bit';
  if (arch === 'arm64') archPart = 'ARM64';
  else if (arch === 'arm') archPart = 'ARMv7';
  else if (arch === 'ia32') archPart = '32bit';
  return { osPart: 'Linux', archPart, ext: '.tar.gz' };
}

function httpsGetJson(url, redirects) {
  redirects = redirects || 0;
  return new Promise((resolve, reject) => {
    if (redirects > 5) { reject(new Error('เจอ redirect มากเกินไป')); return; }
    https.get(url, { headers: { 'User-Agent': 'jigsaw-cpp-builder', 'Accept': 'application/vnd.github+json' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        resolve(httpsGetJson(res.headers.location, redirects + 1));
        return;
      }
      if (res.statusCode !== 200) { reject(new Error('GitHub API ตอบกลับสถานะ ' + res.statusCode)); return; }
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        try { resolve(JSON.parse(data)); } catch (e) { reject(e); }
      });
    }).on('error', reject);
  });
}

function downloadFile(url, destPath, onProgress, redirects) {
  redirects = redirects || 0;
  return new Promise((resolve, reject) => {
    if (redirects > 5) { reject(new Error('เจอ redirect มากเกินไป')); return; }
    https.get(url, { headers: { 'User-Agent': 'jigsaw-cpp-builder' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        downloadFile(res.headers.location, destPath, onProgress, redirects + 1).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) { reject(new Error('ดาวน์โหลดล้มเหลว สถานะ ' + res.statusCode)); return; }
      const total = parseInt(res.headers['content-length'] || '0', 10);
      let received = 0;
      const file = fs.createWriteStream(destPath);
      res.on('data', chunk => {
        received += chunk.length;
        if (onProgress && total) onProgress(received, total);
      });
      res.pipe(file);
      file.on('finish', () => file.close(() => resolve()));
      file.on('error', reject);
    }).on('error', reject);
  });
}

// ค้นหาไฟล์ arduino-cli ที่แตกออกมา (อาจอยู่ในโฟลเดอร์ย่อย ขึ้นกับรูปแบบไฟล์ archive)
function findExtractedBinary(dir) {
  const wanted = binName().toLowerCase();
  const stack = [dir];
  while (stack.length) {
    const cur = stack.pop();
    let entries;
    try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch (e) { continue; }
    for (const ent of entries) {
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) stack.push(full);
      else if (ent.name.toLowerCase() === wanted) return full;
    }
  }
  return null;
}

async function installCliInternal(send) {
  try {
    if (getBundledCliPath()) {
      send('พบ arduino-cli ที่ติดตั้งไว้แล้วในแอป');
      return { success: true, path: getBundledCliPath() };
    }
    send('> กำลังตรวจสอบเวอร์ชันล่าสุดของ arduino-cli จาก GitHub Releases (ไม่รวม pre-release)...');
    const releases = await httpsGetJson('https://api.github.com/repos/arduino/arduino-cli/releases?per_page=15');
    const release = (Array.isArray(releases) ? releases : []).find(r => !r.prerelease && !r.draft);
    if (!release) {
      const msg = 'ไม่พบ release เวอร์ชันปกติ (non pre-release) ของ arduino-cli';
      send(msg);
      return { success: false, error: msg };
    }
    const { osPart, archPart, ext } = getPlatformAssetKey();
    const asset = (release.assets || []).find(a => a.name.includes(osPart) && a.name.includes(archPart) && a.name.endsWith(ext));
    if (!asset) {
      const msg = `ไม่พบไฟล์ติดตั้งที่ตรงกับเครื่องนี้ (${osPart} ${archPart}) ในหน้า Releases`;
      send(msg);
      return { success: false, error: msg };
    }
    send(`> พบไฟล์ ${asset.name} (เวอร์ชัน ${release.tag_name})`);
    const dir = binDir();
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const archivePath = path.join(dir, asset.name);
    send('> กำลังดาวน์โหลด...');
    let lastPct = -1;
    await downloadFile(asset.browser_download_url, archivePath, (rec, total) => {
      const pct = Math.round(rec / total * 100);
      if (pct !== lastPct) { lastPct = pct; send('> ดาวน์โหลด ' + pct + '%'); }
    });
    send('> แตกไฟล์ (ต้องมีคำสั่ง tar ในระบบ)...');
    await new Promise((resolve, reject) => {
      const proc = spawn('tar', ['-xf', archivePath, '-C', dir]);
      proc.on('error', reject);
      proc.on('close', code => code === 0 ? resolve() : reject(new Error('แตกไฟล์ไม่สำเร็จ (exit code ' + code + ')')));
    });
    try { fs.unlinkSync(archivePath); } catch (e) {}
    let binPath = path.join(dir, binName());
    if (!fs.existsSync(binPath)) binPath = findExtractedBinary(dir);
    if (!binPath || !fs.existsSync(binPath)) throw new Error('แตกไฟล์แล้วแต่ไม่พบไบนารี arduino-cli');
    // ถ้าไบนารีอยู่ในโฟลเดอร์ย่อย ให้ย้ายมาไว้ตำแหน่งมาตรฐาน
    const targetPath = path.join(dir, binName());
    if (binPath !== targetPath) fs.renameSync(binPath, targetPath);
    if (process.platform !== 'win32') fs.chmodSync(targetPath, 0o755);
    send('> ติดตั้ง arduino-cli สำเร็จ (' + targetPath + ')');
    return { success: true, path: targetPath };
  } catch (err) {
    send('เกิดข้อผิดพลาดระหว่างติดตั้ง: ' + err.message);
    return { success: false, error: err.message };
  }
}

ipcMain.handle('arduino:installCli', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const send = (line) => { try { win.webContents.send('arduino:installLog', String(line)); } catch (e) {} };
  return installCliInternal(send);
});

// ---- ติดตั้งไลบรารี/บอร์ด Friend Robot อัตโนมัติ (เฉพาะ AVR เท่านั้น) ----
// เทียบเท่าขั้นตอนใน Arduino IDE: File > Preferences > Additional Boards Manager URLs
// แล้วไปที่ Tools > Board > Boards Manager ค้นหา "friend robot" แล้วกด Install
ipcMain.handle('arduino:installFriendRobot', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const send = (line) => { try { win.webContents.send('arduino:installLog', String(line)); } catch (e) {} };
  try {
    send('> เพิ่ม Additional Boards Manager URLs และอัปเดตดัชนีบอร์ด (เฉพาะ AVR)...');
    const upd = await runCli(['core', 'update-index', '--additional-urls', FRIEND_ROBOT_BOARD_URLS]);
    if (upd.stdout) send(upd.stdout.trim());
    if (upd.error) {
      const msg = upd.stderr || upd.error.message;
      send('อัปเดตดัชนีล้มเหลว: ' + msg);
      return { success: false, error: msg };
    }

    send('> ค้นหาแพ็กเกจบอร์ด "Friend Robot"...');
    const searchRes = await runCli(['core', 'search', 'friend', '--additional-urls', FRIEND_ROBOT_BOARD_URLS, '--format', 'json']);
    if (searchRes.error) {
      const msg = searchRes.stderr || searchRes.error.message;
      send('ค้นหาล้มเหลว: ' + msg);
      return { success: false, error: msg };
    }
    let platforms = [];
    try {
      const parsed = JSON.parse(searchRes.stdout || '{}');
      platforms = parsed.platforms || (Array.isArray(parsed) ? parsed : []);
    } catch (e) {
      send('อ่านผลการค้นหาไม่สำเร็จ: ' + e.message);
      return { success: false, error: e.message };
    }
    const targets = platforms.filter(p => /friend/i.test(p.id || '') || /friend/i.test((p.name || p.releases && '') || ''));
    if (targets.length === 0) {
      const msg = 'ไม่พบแพ็กเกจ Friend Robot (AVR) จาก Boards Manager URL ที่กำหนด — ตรวจสอบการเชื่อมต่ออินเทอร์เน็ตหรือ URL อีกครั้ง';
      send(msg);
      return { success: false, error: msg };
    }
    send('> พบ ' + targets.length + ' แพ็กเกจ: ' + targets.map(t => t.id).join(', '));

    const installedIds = [];
    for (const t of targets) {
      send('> กำลังติดตั้ง ' + t.id + ' ...');
      const ok = await new Promise((resolve) => {
        const proc = spawn(getCliCommand(), ['core', 'install', t.id, '--additional-urls', FRIEND_ROBOT_BOARD_URLS]);
        proc.stdout.on('data', d => send(d.toString()));
        proc.stderr.on('data', d => send(d.toString()));
        proc.on('error', err => { send('เกิดข้อผิดพลาด: ' + err.message); resolve(false); });
        proc.on('close', code => {
          send(code === 0 ? ('> ติดตั้ง ' + t.id + ' สำเร็จ') : ('> ติดตั้ง ' + t.id + ' ไม่สำเร็จ (exit code ' + code + ')'));
          resolve(code === 0);
        });
      });
      if (ok) installedIds.push(t.id);
    }

    // หมายเหตุ: ไม่ต้องติดตั้งไลบรารี Servo แยกต่างหาก เพราะไลบรารีนี้ถูกบันเดิลมากับ
    // แพ็กเกจ Friend Robot (AVR) core อยู่แล้ว (libraries/Servo) การติดตั้งซ้ำจะทำให้ได้ไลบรารี
    // สองชุดที่อาจคนละเวอร์ชันกัน เสี่ยง conflict ตอนคอมไพล์

    // ดึงรายชื่อบอร์ดทั้งหมดที่มีในแพ็กเกจ Friend Robot ที่เพิ่งติดตั้ง เพื่อโชว์ในหน้าแอป
    send('> กำลังดึงรายชื่อบอร์ดของ Friend Robot ...');
    let boards = [];
    const listRes = await runCli(['board', 'listall', '--additional-urls', FRIEND_ROBOT_BOARD_URLS, '--format', 'json']);
    if (!listRes.error) {
      try {
        const parsed = JSON.parse(listRes.stdout || '{}');
        const allBoards = parsed.boards || (Array.isArray(parsed) ? parsed : []);
        boards = allBoards
          .filter(b => installedIds.some(id => (b.fqbn || '').startsWith(id + ':')))
          .map(b => ({ fqbn: b.fqbn, name: b.name }));
        if (boards.length) {
          send('> พบบอร์ด Friend Robot ทั้งหมด ' + boards.length + ' รุ่น:');
          boards.forEach(b => send('   • ' + b.name + '  (' + b.fqbn + ')'));
        } else {
          send('> ไม่พบรายชื่อบอร์ดจาก board listall (อาจต้องเลือก FQBN ด้วยตนเอง)');
        }
      } catch (e) {
        send('อ่านรายชื่อบอร์ดไม่สำเร็จ: ' + e.message);
      }
    } else {
      send('ดึงรายชื่อบอร์ดไม่สำเร็จ: ' + (listRes.stderr || (listRes.error && listRes.error.message)));
    }

    const success = installedIds.length === targets.length;
    send(success ? '> ติดตั้งไลบรารี Friend Robot ครบทุกแพ็กเกจแล้ว' : ('> ติดตั้งสำเร็จบางส่วน: ' + installedIds.join(', ')));
    return { success, installed: installedIds, total: targets.map(t => t.id), boards };
  } catch (err) {
    send('เกิดข้อผิดพลาด: ' + err.message);
    return { success: false, error: err.message };
  }
});

// ดึงรายการบอร์ด/พอร์ตที่เสียบอยู่ตอนนี้ (arduino-cli board list)
ipcMain.handle('arduino:listBoards', async () => {
  const { error, stdout, stderr } = await runCli(['board', 'list', '--format', 'json']);
  if (error) {
    return {
      error: error.code === 'ENOENT'
        ? 'ไม่พบ arduino-cli กดปุ่ม "ติดตั้ง arduino-cli อัตโนมัติ" ก่อน'
        : (stderr || error.message)
    };
  }
  try {
    const data = JSON.parse(stdout || '[]');
    const ports = data.detected_ports || (Array.isArray(data) ? data : []);
    // ไม่เช็คชื่อ/รุ่นบอร์ดจาก matching_boards แล้ว แสดงแค่พอร์ตที่เจอ
    const boards = ports
      .map(p => ({
        port: (p.port && p.port.address) || p.address || '',
        protocol: (p.port && p.port.protocol) || p.protocol || ''
      }))
      .filter(b => b.port);
    return { boards };
  } catch (e) {
    return { error: 'อ่านผลลัพธ์จาก arduino-cli ไม่สำเร็จ: ' + e.message };
  }
});

// ---- เปิด dialog ให้ผู้ใช้เลือกที่บันทึกไฟล์โปรเจกต์ .json (รูปแบบดิบเดียวกับที่เก็บในโฟลเดอร์ Robot By TAT) ----
ipcMain.handle('file:downloadProjectJson', async (event, content, suggestedName) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const res = await dialog.showSaveDialog(win, {
    title: 'ดาวน์โหลดไฟล์โปรเจกต์ (.json)',
    defaultPath: suggestedName || 'project.json',
    filters: [{ name: 'Project JSON', extensions: ['json'] }]
  });
  if (res.canceled || !res.filePath) return null;
  try {
    let filePath = res.filePath;
    if (!filePath.toLowerCase().endsWith('.json')) filePath += '.json';
    fs.writeFileSync(filePath, content, 'utf-8');
    return { filePath };
  } catch (err) {
    return { error: err.message };
  }
});

// ---- เปิด dialog ให้ผู้ใช้เลือกไฟล์ .json ของโปรเจกต์ (ไฟล์ดิบจากโฟลเดอร์ Robot By TAT) เพื่อ "เพิ่ม" เป็นโปรเจกต์ใหม่ ----
ipcMain.handle('file:openProjectJson', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const res = await dialog.showOpenDialog(win, {
    title: 'เลือกไฟล์โปรเจกต์ (.json)',
    properties: ['openFile'],
    filters: [{ name: 'Project JSON', extensions: ['json'] }]
  });
  if (res.canceled || !res.filePaths || !res.filePaths[0]) return null;
  try {
    const content = fs.readFileSync(res.filePaths[0], 'utf-8');
    const data = JSON.parse(content);
    return { data, filePath: res.filePaths[0] };
  } catch (err) {
    return { error: 'อ่านไฟล์ .json ไม่สำเร็จ: ' + err.message };
  }
});

// ---- เปิด dialog ให้ผู้ใช้เลือก "โฟลเดอร์โปรเจกต์" (sketch folder) ที่มีอยู่แล้วบนเครื่อง ----
// ใช้ตอนอัปโหลด: ผู้ใช้เลือกโฟลเดอร์ที่มีไฟล์ .ino อยู่ข้างในโดยตรง (ไม่ใช่โค้ดจากแคนวาส)
ipcMain.handle('file:selectSketchFolder', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const res = await dialog.showOpenDialog(win, {
    title: 'เลือกโฟลเดอร์โปรเจกต์ Arduino (ต้องมีไฟล์ .ino อยู่ข้างใน)',
    properties: ['openDirectory']
  });
  if (res.canceled || !res.filePaths || !res.filePaths[0]) return null;
  const dir = res.filePaths[0];
  try {
    const inoFile = fs.readdirSync(dir).find(f => f.toLowerCase().endsWith('.ino'));
    if (!inoFile) {
      return { error: 'ไม่พบไฟล์ .ino ในโฟลเดอร์นี้ — โฟลเดอร์ Arduino sketch ต้องมีไฟล์ .ino ชื่อเดียวกับโฟลเดอร์อยู่ข้างใน' };
    }
    return { sketchDir: dir, inoFile: path.join(dir, inoFile) };
  } catch (err) {
    return { error: err.message };
  }
});

// คอมไพล์ + อัปโหลดไปยังบอร์ด Arduino ที่เลือก
// ถ้าผู้ใช้เลือกโฟลเดอร์โปรเจกต์เอง (sketchDir) จะใช้ไฟล์ .ino ในโฟลเดอร์นั้นตรงๆ
// ถ้าไม่ได้เลือก จะ fallback ไปใช้โค้ดที่ประกอบอยู่บนแคนวาสตอนนั้น แล้วเขียนเป็น sketch ชั่วคราวแทน
// ส่ง log แบบสดๆ กลับไปที่ renderer ผ่าน event 'arduino:log'
ipcMain.handle('arduino:upload', async (event, opts) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const send = (line) => { try { win.webContents.send('arduino:log', String(line)); } catch (e) {} };
  const { name, fqbn, port, sketchDir: chosenSketchDir } = opts || {};
  if (!chosenSketchDir) return { success: false, error: 'กรุณาเลือกโฟลเดอร์โปรเจกต์ที่มีไฟล์ .ino ก่อน' };
  if (!fqbn) return { success: false, error: 'กรุณาเลือก/กรอกบอร์ด (FQBN) ก่อน' };
  if (!port) return { success: false, error: 'กรุณาเลือกพอร์ตก่อน' };
  if (!getCliCommand()) return { success: false, error: 'ยังไม่ได้ติดตั้ง arduino-cli กรุณากดปุ่ม "ติดตั้ง arduino-cli อัตโนมัติ" ก่อน' };
  try {
    if (!fs.existsSync(chosenSketchDir)) {
      send('ไม่พบโฟลเดอร์ที่เลือก: ' + chosenSketchDir);
      return { success: false, error: 'ไม่พบโฟลเดอร์ที่เลือก' };
    }
    const sketchDir = chosenSketchDir;
    send(`> ใช้โปรเจกต์จากโฟลเดอร์ที่เลือก: ${sketchDir}`);

    send(`> คอมไพล์และอัปโหลดไปยังบอร์ด ${fqbn} ที่พอร์ต ${port} ...`);

    const success = await new Promise((resolve) => {
      let proc;
      try {
        proc = spawn(getCliCommand(), ['compile', '--upload', '-b', fqbn, '-p', port, sketchDir, '--additional-urls', FRIEND_ROBOT_BOARD_URLS]);
      } catch (e) {
        send('เกิดข้อผิดพลาด: ' + e.message);
        resolve(false);
        return;
      }
      proc.stdout.on('data', d => send(d.toString()));
      proc.stderr.on('data', d => send(d.toString()));
      proc.on('error', (err) => {
        if (err.code === 'ENOENT') {
          send('ไม่พบ arduino-cli ในเครื่อง กดปุ่ม "ติดตั้ง arduino-cli อัตโนมัติ" ก่อน');
        } else {
          send('เกิดข้อผิดพลาด: ' + err.message);
        }
        resolve(false);
      });
      proc.on('close', (exitCode) => {
        send(exitCode === 0 ? '> อัปโหลดสำเร็จ' : `> อัปโหลดไม่สำเร็จ (exit code ${exitCode})`);
        resolve(exitCode === 0);
      });
    });

    return { success, sketchDir };
  } catch (err) {
    send('เกิดข้อผิดพลาด: ' + err.message);
    return { success: false, error: err.message };
  }
});

// เปิดโฟลเดอร์ที่เก็บโปรเจกต์ทั้งหมด (ให้ผู้ใช้เห็นไฟล์จริงบนเครื่อง)
ipcMain.handle('file:openStoreFolder', async () => {
  const dir = getStoreDir();
  const errMsg = await shell.openPath(dir); // string ว่าง = สำเร็จ, ไม่ว่าง = ข้อความ error
  return { path: dir, error: errMsg || null };
});

// ส่ง path ของโฟลเดอร์เก็บไฟล์ให้ renderer แสดงผลตรงๆ ในหน้าแอป
ipcMain.handle('file:getStoreDir', () => {
  return { path: getStoreDir() };
});

// ---- สลับโหมดเต็มจอ (เมนูบาร์ปิดอยู่ จึงไม่มี F11 ของ Electron เอง ต้องทำเอง) ----
ipcMain.handle('window:toggleFullScreen', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const next = !win.isFullScreen();
  win.setFullScreen(next);
  return next;
});
ipcMain.handle('window:isFullScreen', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  return win.isFullScreen();
});

function createWindow() {
  const win = new BrowserWindow({
    width: 1440,
    height: 920,
    backgroundColor: '#14161b',
    fullscreenable: true,
    title: 'Robot By TAT',
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });
  win.loadFile('index.html');

  // F11 สลับเต็มจอ, Esc ออกจากเต็มจอ (ทำเองเพราะปิด application menu ไว้)
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    if (input.key === 'F11') {
      win.setFullScreen(!win.isFullScreen());
    } else if (input.key === 'Escape' && win.isFullScreen()) {
      win.setFullScreen(false);
    }
  });

  // แจ้ง renderer ทุกครั้งที่สถานะเต็มจอเปลี่ยน (เช่นผู้ใช้กด F11 หรือปุ่มเต็มจอของ OS เอง)
  win.on('enter-full-screen', () => win.webContents.send('window:fullScreenChanged', true));
  win.on('leave-full-screen', () => win.webContents.send('window:fullScreenChanged', false));
}

app.whenReady().then(() => {
  if (!gotSingleInstanceLock) return;
  Menu.setApplicationMenu(null); // ปิดเมนูบาร์ File/Edit/View... มุมบนของโปรแกรม
  createWindow();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
