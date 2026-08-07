# ต่อจิ๊กซอ → C++ (Electron Desktop App)

แอปนี้รันเป็นโปรแกรมเดสก์ท็อปจริง (ไม่ใช่หน้าเว็บในเบราว์เซอร์) การ "บันทึก" จะเขียนไฟล์ `.json`
ลงในเครื่องจริงๆ ที่โฟลเดอร์ `Documents/JigsawCppProjects` (หาเจอง่ายด้วย File Explorer / Finder ทั่วไป)
กดปุ่ม "📁 เปิดโฟลเดอร์ไฟล์บนเครื่อง" ในโปรแกรมเพื่อเปิดดูได้ทันที หรือดู path เต็มที่แสดงไว้ใต้ปุ่มนั้นในหน้าแอป

## วิธีติดตั้งและรัน

ต้องมี [Node.js](https://nodejs.org) ติดตั้งไว้ก่อน จากนั้นเปิด terminal ในโฟลเดอร์นี้แล้วรัน:

```bash
npm install
npm start
```

โปรแกรมจะเปิดเป็นหน้าต่างเดสก์ท็อป

## โครงสร้างไฟล์

- `main.js` — โปรเซสหลักของ Electron จัดการอ่าน/เขียนไฟล์โปรเจกต์ลงดิสก์จริง (ผ่าน Node `fs`)
  และเปิด dialog เลือกที่บันทึกไฟล์
- `preload.js` — เชื่อม `window.storage` และ `window.nativeFile` ให้หน้าเว็บ (renderer) เรียกใช้ได้อย่างปลอดภัย
- `index.html` — หน้าตาโปรแกรมและ logic ต่อจิ๊กซอทั้งหมด
- `package.json` — ข้อมูลแพ็กเกจสำหรับรันด้วย `npm start`

## ทำ .exe / ไฟล์ติดตั้ง (ถ้าต้องการแจกจ่าย)

ใช้ [electron-builder](https://www.electron.build/):

```bash
npm install --save-dev electron-builder
npx electron-builder
```
