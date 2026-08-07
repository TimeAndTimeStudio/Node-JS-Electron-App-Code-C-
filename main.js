const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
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
  const safe = key.replace(/[^a-zA-Z0-9_\-:.]/g, '_');
  return path.join(getStoreDir(), safe + '.json');
}

// ---- storage:* คือ backend จริงที่เขียน/อ่านไฟล์ .json ลงดิสก์ ----
ipcMain.handle('storage:set', (event, key, value) => {
  try {
    const file = keyToFile(key);
    fs.writeFileSync(file, JSON.stringify({ key, value }), 'utf-8');
    // ตรวจสอบว่าเขียนไฟล์สำเร็จจริง ไม่ใช่แค่ไม่ throw
    if (!fs.existsSync(file)) throw new Error('เขียนไฟล์แล้วแต่ไม่พบไฟล์: ' + file);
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
    const files = fs.readdirSync(dir).filter(f => f.endsWith('.json'));
    const keys = [];
    for (const f of files) {
      try {
        const data = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf-8'));
        if (data && data.key && (!prefix || data.key.startsWith(prefix))) keys.push(data.key);
      } catch (e) { /* ข้ามไฟล์เสีย */ }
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

function createWindow() {
  const win = new BrowserWindow({
    width: 1440,
    height: 920,
    backgroundColor: '#14161b',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });
  win.loadFile('index.html');
}

app.whenReady().then(createWindow);

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
