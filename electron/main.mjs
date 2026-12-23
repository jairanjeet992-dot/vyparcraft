import { app, BrowserWindow, dialog, ipcMain, shell, utilityProcess } from 'electron';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
let apiProcess = null;
let mainWindow = null;
let appUrl = null;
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

function findFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function waitForServer(url, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/api/states`);
      if (res.ok) return true;
    } catch {
      // server not up yet
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}

// Start the bundled API server inside Electron's own Node runtime
// (utility process). The user's PC needs no Node.js and no npm.
// Data lives in the per-user app-data folder, safe across updates.
async function startApiServer() {
  const port = await findFreePort();
  const userData = app.getPath('userData');
  fs.mkdirSync(userData, { recursive: true });
  const serverBundle = path.join(__dirname, '..', 'dist-server', 'index.cjs');
  const staticDir = path.join(__dirname, '..', 'dist');
  apiProcess = utilityProcess.fork(serverBundle, [], {
    serviceName: 'VyparCraft API',
    stdio: 'inherit',
    env: {
      ...process.env,
      VYPARCRAFT_PORT: String(port),
      VYPARCRAFT_DESKTOP: '1',
      VYPARCRAFT_DB_PATH: path.join(userData, 'vyparcraft.db'),
      VYPARCRAFT_STATIC_DIR: staticDir,
      VYPARCRAFT_OCR_CACHE_DIR: path.join(userData, 'ocr-cache'),
    },
  });
  apiProcess.on('exit', (code) => {
    console.error('VyparCraft API process exited with code', code);
  });
  appUrl = `http://127.0.0.1:${port}`;
  const ok = await waitForServer(appUrl);
  if (!ok) throw new Error('VyparCraft server did not start in time');
  return appUrl;
}

function createWindow(url) {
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

  mainWindow.webContents.setWindowOpenHandler(({ url: target }) => {
    if (target.startsWith('https://wa.me/')) {
      void shell.openExternal(target);
    }
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    if (appUrl && targetUrl.startsWith(appUrl)) return;
    const allowedDev = process.env.VITE_DEV_SERVER_URL;
    if (allowedDev && targetUrl.startsWith(allowedDev)) return;
    event.preventDefault();
  });

  mainWindow.loadURL(url);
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

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    try {
      const devUrl = process.env.VITE_DEV_SERVER_URL;
      if (devUrl && process.env.VYPARCRAFT_API_EXTERNAL === '1') {
        createWindow(devUrl);
        return;
      }
      const url = await startApiServer();
      createWindow(devUrl || url);
    } catch (err) {
      dialog.showErrorBox('VyparCraft start nahi hua', String(err?.message || err));
      app.quit();
    }
  });
}

app.on('window-all-closed', () => {
  if (apiProcess) apiProcess.kill();
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  if (apiProcess) apiProcess.kill();
});
