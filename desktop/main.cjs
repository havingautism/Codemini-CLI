'use strict';

const { app, BrowserWindow, Menu, Tray, dialog, nativeImage, nativeTheme, shell } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  resolveAppRoot,
  resolveServerEntry,
  resolveWebIndex,
  buildServerArgs,
  readProjectArg,
  buildLoginUrl,
  isLocalAppUrl,
  findFreePort,
} = require('./runtime-plan.cjs');

const READY_TIMEOUT_MS = 60_000;
let serverProcess = null;
let mainWindow = null;
let tray = null;
let shuttingDown = false;

function appRoot() {
  return resolveAppRoot({
    isPackaged: app.isPackaged,
    appPath: app.getAppPath(),
    moduleDir: __dirname,
  });
}

function logPath() {
  const dir = app.getPath('userData');
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, 'desktop.log');
}

function writeLog(line) {
  try {
    fs.appendFileSync(logPath(), `${new Date().toISOString()} ${line}\n`);
  } catch {
    // Logging must not block startup.
  }
}

function waitForReady(child) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.off('message', onMessage);
      child.off('exit', onExit);
      child.off('error', onError);
      fn(value);
    };
    const timer = setTimeout(() => {
      finish(reject, new Error('Codemini Web UI did not become ready in time.'));
    }, READY_TIMEOUT_MS);
    const onMessage = (message) => {
      if (message && message.type === 'web:ready' && typeof message.tokenPath === 'string') {
        finish(resolve, message.tokenPath);
      }
    };
    const onExit = (code) => {
      finish(reject, new Error(`Web UI exited before login was ready (${code}).`));
    };
    const onError = (error) => finish(reject, error);
    child.on('message', onMessage);
    child.once('exit', onExit);
    child.once('error', onError);
  });
}

function stopServer() {
  const child = serverProcess;
  serverProcess = null;
  shuttingDown = true;
  if (!child || child.exitCode !== null || child.killed) return;
  child.kill();
}

function attachServerLogs(child) {
  const append = (chunk) => {
    const text = chunk.toString();
    try {
      fs.appendFileSync(logPath(), text);
    } catch {
      // Ignore log write failures.
    }
  };
  child.stdout?.on('data', append);
  child.stderr?.on('data', append);
  child.on('exit', (code) => {
    writeLog(`web server exit ${code}`);
    if (shuttingDown || code === 0 || code === null) return;
    if (mainWindow && !mainWindow.isDestroyed()) {
      dialog.showErrorBox('Codemini', `The local Web UI stopped unexpectedly (exit ${code}).`);
    }
  });
}

async function startServer() {
  const root = appRoot();
  const entry = resolveServerEntry(root);
  const index = resolveWebIndex(root);
  if (!fs.existsSync(entry) || !fs.existsSync(index)) {
    throw new Error('Built Web UI is missing. Run npm run build:web before starting the desktop app.');
  }
  const port = await findFreePort();
  const project = readProjectArg(process.argv);
  const child = spawn(process.execPath, [entry, ...buildServerArgs({ port, project })], {
    cwd: os.homedir(),
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    windowsHide: true,
  });
  serverProcess = child;
  attachServerLogs(child);
  const tokenPath = await waitForReady(child);
  const token = fs.readFileSync(tokenPath, 'utf8').trim();
  writeLog(`web server ready on 127.0.0.1:${port}`);
  return buildLoginUrl(`http://127.0.0.1:${port}`, token);
}

function windowControlsOverlay(dark) {
  return { height: 32, color: '#00000000', symbolColor: dark ? '#ededed' : '#252525' };
}

function createWindow(url) {
  const customTitleBar = process.platform === 'win32';
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 960,
    minHeight: 640,
    show: false,
    title: 'Codemini',
    backgroundColor: '#fafafa',
    autoHideMenuBar: true,
    ...(customTitleBar ? {
      titleBarStyle: 'hidden',
      titleBarOverlay: windowControlsOverlay(nativeTheme.shouldUseDarkColors),
    } : {}),
    icon: path.join(appRoot(), 'codemini-web', 'codemini_logo.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  if (customTitleBar) {
    const window = mainWindow;
    const origin = new URL(url).origin;
    window.webContents.ipc.on('desktop:titlebar-theme', (event, theme) => {
      const frame = event.senderFrame;
      if (!frame || frame !== window.webContents.mainFrame || frame.origin !== origin) return;
      if (theme === 'dark' || theme === 'light') {
        window.setTitleBarOverlay(windowControlsOverlay(theme === 'dark'));
      }
    });
  }
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('close', (event) => {
    if (shuttingDown || !tray) return;
    event.preventDefault();
    mainWindow.hide();
  });
  mainWindow.once('closed', () => { mainWindow = null; });
  mainWindow.on('session-end', stopServer);
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (!isLocalAppUrl(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (isLocalAppUrl(url)) return;
    event.preventDefault();
    shell.openExternal(url);
  });
  mainWindow.loadURL(url);
}

function showMainWindow() {
  if (shuttingDown || !mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function createTray() {
  if (process.platform !== 'win32' && process.platform !== 'darwin') return;
  try {
    const webRoot = path.join(appRoot(), 'codemini-web');
    const icon = process.platform === 'win32'
      ? nativeImage.createFromPath(path.join(webRoot, 'dist', 'favicon.ico'))
      : nativeImage.createFromPath(path.join(webRoot, 'codemini_logo.png')).resize({ width: 18 });
    if (icon.isEmpty()) throw new Error('Tray icon is missing.');
    const chinese = app.getLocale().startsWith('zh');
    const menu = Menu.buildFromTemplate([
      { label: chinese ? '打开 Codemini' : 'Open Codemini', click: showMainWindow },
      { type: 'separator' },
      { label: chinese ? '退出 Codemini' : 'Quit Codemini', click: () => app.quit() },
    ]);
    tray = new Tray(icon);
    tray.setToolTip('Codemini');
    tray.setContextMenu(menu);
    if (process.platform === 'win32') tray.on('click', showMainWindow);
  } catch (error) {
    tray?.destroy();
    tray = null;
    writeLog(`tray unavailable: ${error.message}`);
  }
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  if (process.platform === 'win32') app.setAppUserModelId('dev.codemini.desktop');
  app.on('second-instance', showMainWindow);
  app.on('activate', showMainWindow);
  app.whenReady().then(async () => {
    try {
      const loginUrl = await startServer();
      if (shuttingDown) return;
      createWindow(loginUrl);
      createTray();
    } catch (error) {
      writeLog(error && error.stack ? error.stack : String(error));
      dialog.showErrorBox('Codemini', error && error.message ? error.message : String(error));
      app.quit();
    }
  });
  app.on('before-quit', () => { shuttingDown = true; });
  app.on('will-quit', () => {
    tray?.destroy();
    tray = null;
    stopServer();
  });
  app.on('window-all-closed', () => app.quit());
}
