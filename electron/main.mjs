import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
let apiProcess = null;
let mainWindow = null;
const approvedPdfPaths = new Set();

function getStorePath() {
  return path.join(app.getPath('userData'), 'vyparcraft-store.json');
}

function readStore() {
  try {
    return JSON.parse(fs.readFileSync(getStorePath(), 'utf8'));
  } catch {
    return {};
  }
}

function writeStore(data) {
  fs.writeFileSync(getStorePath(), JSON.stringify(data, null, 2), 'utf8');
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1366,
    height: 860,
    title: 'VyparCraft',
    webPreferences: {
      preload: path.join(__dirname, 'preload.mjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://wa.me/')) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    const allowedDev = process.env.VITE_DEV_SERVER_URL;
    if (allowedDev && targetUrl.startsWith(allowedDev)) return;
    if (targetUrl.startsWith('file://')) return;
    event.preventDefault();
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    mainWindow.loadURL(devUrl);
  } else {
    mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }
}

ipcMain.handle('vyparcraft:save-pdf', async (_event, defaultName) => {
  if (!mainWindow) return { ok: false, error: 'No active window' };
  const pdfBuffer = await mainWindow.webContents.printToPDF({ printBackground: true, pageSize: 'A4' });
  const safeBase = String(defaultName || 'tax-invoice').replace(/[^a-zA-Z0-9._-]/g, '_');
  const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
    defaultPath: `${safeBase}.pdf`,
    filters: [{ name: 'PDF Document', extensions: ['pdf'] }],
  });
  if (canceled || !filePath) return { ok: false, canceled: true };
  fs.writeFileSync(filePath, pdfBuffer);
  approvedPdfPaths.add(path.resolve(filePath));
  return { ok: true, filePath };
});

ipcMain.handle('vyparcraft:open-path', async (_event, targetPath) => {
  if (!targetPath) return 'Path required';
  const resolved = path.resolve(String(targetPath));
  if (!approvedPdfPaths.has(resolved)) {
    return 'Refused: path was not generated in this session';
  }
  return shell.openPath(resolved);
});

ipcMain.handle('vyparcraft:print', async () => {
  if (!mainWindow) return false;
  mainWindow.webContents.print({ silent: false, printBackground: true });
  return true;
});

ipcMain.handle('vyparcraft:auto-launch', async (_event, enabled) => {
  app.setLoginItemSettings({ openAtLogin: Boolean(enabled) });
  const store = readStore();
  store.autoLaunch = Boolean(enabled);
  writeStore(store);
  return store.autoLaunch;
});

ipcMain.handle('vyparcraft:store-get', async (_event, key) => {
  const store = readStore();
  return key ? store[key] : store;
});

ipcMain.handle('vyparcraft:store-set', async (_event, key, value) => {
  const store = readStore();
  store[String(key)] = value;
  writeStore(store);
  return true;
});

app.whenReady().then(() => {
  if (process.env.VYPARCRAFT_API_EXTERNAL !== '1') {
    apiProcess = spawn('node', ['--experimental-strip-types', path.join(__dirname, '..', 'server', 'index.ts')], {
      stdio: 'inherit',
    });
    apiProcess.on('error', (err) => {
      console.error('Failed to spawn API server:', err.message);
    });
  }
  createWindow();
});

app.on('window-all-closed', () => {
  if (apiProcess) apiProcess.kill();
  if (process.platform !== 'darwin') app.quit();
});
