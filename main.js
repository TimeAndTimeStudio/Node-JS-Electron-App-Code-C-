const { app, BrowserWindow, ipcMain, dialog, shell, Menu } = require('electron');
const path = require('path');
const fs = require('fs');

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
  const dir = path.join(base, 'JigsawCppProjects');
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
  Menu.setApplicationMenu(null); // ปิดเมนูบาร์ File/Edit/View... มุมบนของโปรแกรม
  createWindow();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
