import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { buildLoginUrl as webLoginUrl } from '../codemini-web/lib/web-security.js';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const plan = require('../desktop/runtime-plan.cjs');
const builder = require('../desktop/electron-builder.config.cjs');
const pkg = require('../package.json');

test('desktop login url matches the web UI login hash', () => {
  const origin = 'http://127.0.0.1:3210';
  const token = 'a'.repeat(64);
  assert.equal(plan.buildLoginUrl(origin, token), webLoginUrl(origin, token));
  assert.match(plan.buildLoginUrl(origin, token), /^http:\/\/127\.0\.0\.1:3210\/login#token=/);
});

test('desktop server stays on loopback and does not open a browser', () => {
  assert.deepEqual(plan.buildServerArgs({ port: 3210 }), ['--port', '3210', '--host', '127.0.0.1', '--no-open']);
  assert.deepEqual(
    plan.buildServerArgs({ port: 4000, project: '  C:\\work\\app  ' }),
    ['--port', '4000', '--host', '127.0.0.1', '--no-open', '--project', 'C:\\work\\app'],
  );
  assert.equal(plan.readProjectArg(['Codemini.exe', '--project', 'D:\\repo']), 'D:\\repo');
  assert.equal(plan.readProjectArg(['Codemini.exe', '--project']), '');
});

test('desktop navigation stays on the local web UI', () => {
  assert.equal(plan.isLocalAppUrl('http://127.0.0.1:3210/'), true);
  assert.equal(plan.isLocalAppUrl('http://localhost:3210/login'), true);
  assert.equal(plan.isLocalAppUrl('https://127.0.0.1:3210/'), false);
  assert.equal(plan.isLocalAppUrl('http://example.com/'), false);
  assert.equal(plan.isLocalAppUrl('not a url'), false);
});

test('packaged and dev app roots point at the server entry', () => {
  assert.equal(plan.resolveAppRoot({ isPackaged: true, appPath: '/app.asar', moduleDir: '/app.asar/desktop' }), '/app.asar');
  assert.equal(
    plan.resolveServerEntry(plan.resolveAppRoot({ isPackaged: false, appPath: '', moduleDir: path.join(root, 'desktop') })),
    path.join(root, 'codemini-web', 'server.js'),
  );
  assert.equal(plan.resolveWebIndex(root), path.join(root, 'codemini-web', 'dist', 'index.html'));
});

test('findFreePort returns a loopback port', async () => {
  const port = await plan.findFreePort();
  assert.equal(typeof port, 'number');
  assert.ok(port > 0 && port < 65536);
});

test('closing or reopening the desktop window preserves the server until quitting', async () => {
  const app = new EventEmitter();
  const child = new EventEmitter();
  let stopped = 0;
  let window;
  let tray;
  let startup;
  const closeWindow = () => {
    let prevented = false;
    window.emit('close', { preventDefault() { prevented = true; } });
    if (!prevented) window.emit('closed');
    return prevented;
  };
  Object.assign(app, {
    requestSingleInstanceLock: () => true,
    setAppUserModelId() {},
    getAppPath: () => root,
    getPath: () => root,
    getLocale: () => 'en-US',
    whenReady: () => ({ then(callback) { startup = callback(); } }),
    quit() {
      app.emit('before-quit');
      if (!closeWindow()) app.emit('will-quit');
    },
  });
  Object.assign(child, { exitCode: null, kill() { stopped += 1; this.killed = true; } });
  const electron = {
    app,
    BrowserWindow: class extends EventEmitter {
      constructor(options) {
        super();
        window = this;
        this.options = options;
        this.webContents = { setWindowOpenHandler() {}, on() {}, ipc: new EventEmitter() };
      }
      loadURL(url) {
        this.webContents.mainFrame = { origin: new URL(url).origin };
      }
      setTitleBarOverlay(overlay) { this.overlay = overlay; }
      show() { this.visible = true; }
      hide() { this.visible = false; }
      focus() { this.focused = true; }
      isMinimized() { return this.minimized; }
      restore() { this.minimized = false; }
      isDestroyed() { return false; }
    },
    dialog: { showErrorBox(_title, message) { assert.fail(message); } },
    nativeImage: { createFromPath: () => ({ isEmpty: () => false }) },
    nativeTheme: { shouldUseDarkColors: false },
    Menu: { buildFromTemplate: (items) => items },
    Tray: class extends EventEmitter {
      constructor() { super(); tray = this; }
      setToolTip() {}
      setContextMenu(menu) { this.menu = menu; }
      destroy() { this.destroyed = true; }
    },
  };
  const modules = {
    electron,
    'node:child_process': {
      spawn() {
        setImmediate(() => child.emit('message', { type: 'web:ready', tokenPath: 'token' }));
        return child;
      },
    },
    'node:fs': { existsSync: () => true, readFileSync: () => 'test-token', mkdirSync() {}, appendFileSync() {} },
    './runtime-plan.cjs': { ...plan, findFreePort: async () => 3210 },
  };
  runInNewContext(fs.readFileSync(path.join(root, 'desktop', 'main.cjs'), 'utf8'), {
    require: (name) => modules[name] || require(name),
    process: { ...process, platform: 'win32' },
    __dirname: path.join(root, 'desktop'),
    setTimeout,
    clearTimeout,
    URL,
  });
  await startup;
  assert.equal(window.options.titleBarStyle, 'hidden');
  assert.equal(window.options.titleBarOverlay.height, 32);
  assert.equal(window.options.titleBarOverlay.color, '#00000000');
  const frame = window.webContents.mainFrame;
  window.webContents.ipc.emit('desktop:titlebar-theme', { senderFrame: { ...frame } }, 'dark');
  assert.equal(window.overlay, undefined);
  window.webContents.ipc.emit('desktop:titlebar-theme', { senderFrame: frame }, 'dark');
  assert.equal(window.overlay.symbolColor, '#ededed');
  window.emit('ready-to-show');
  assert.equal(closeWindow(), true);
  assert.equal(window.visible, false);
  assert.equal(stopped, 0);

  tray.emit('click');
  assert.equal(window.visible, true);
  assert.equal(window.focused, true);
  closeWindow();
  window.minimized = true;
  app.emit('second-instance');
  assert.equal(window.visible, true);
  assert.equal(window.minimized, false);

  closeWindow();
  tray.menu.find((item) => item.label === 'Open Codemini').click();
  assert.equal(window.visible, true);
  assert.equal(stopped, 0);
  tray.menu.find((item) => item.label === 'Quit Codemini').click();
  assert.equal(tray.destroyed, true);
  assert.equal(stopped, 1);
});

test('electron-builder config ships unsigned win and mac artifacts', () => {
  assert.equal(builder.forceCodeSigning, false);
  assert.equal(builder.appId, 'dev.codemini.desktop');
  assert.deepEqual(builder.mac.target, ['dmg']);
  assert.deepEqual(builder.win.target, ['nsis']);
  assert.equal(builder.mac.artifactName, 'Codemini-${version}-mac-${arch}.${ext}');
  assert.equal(builder.win.artifactName, 'Codemini-Setup-${version}-win-${arch}.${ext}');
  assert.equal(builder.nsis.artifactName, 'Codemini-Setup-${version}-win-${arch}.${ext}');
  assert.equal(builder.mac.sign, undefined);
  assert.equal(builder.publish, null);
  assert.equal(builder.directories.output, 'desktop-dist');
  assert.ok(builder.files.includes('codemini-web/dist/**/*'));
  assert.ok(builder.files.includes('codemini-web/server.js'));
  assert.equal(pkg.main, 'desktop/main.cjs');
  assert.match(pkg.devDependencies.electron, /^\d+\.\d+\.\d+$/);
  assert.equal(pkg.devDependencies.electron, require('../package-lock.json').packages['node_modules/electron'].version);
  assert.equal(pkg.devDependencies['electron-builder'], '26.18.0');
  assert.equal(pkg.scripts['desktop:dist:win'], 'electron-builder --config desktop/electron-builder.config.cjs --win nsis --x64 --publish never');
  assert.equal(pkg.scripts['desktop:dist:win:arm64'], 'electron-builder --config desktop/electron-builder.config.cjs --win nsis --arm64 --publish never');
  assert.equal(pkg.scripts['desktop:dist:mac'], 'electron-builder --config desktop/electron-builder.config.cjs --mac dmg --arm64 --publish never');
  assert.equal(pkg.scripts['desktop:dist:mac:x64'], 'electron-builder --config desktop/electron-builder.config.cjs --mac dmg --x64 --publish never');
});

test('release tag check follows package.json', () => {
  const script = path.join(root, 'scripts', 'check-release-tag.js');
  assert.equal(pkg.version, '0.15.0');
  const match = spawnSync(process.execPath, [script, 'v0.15.0'], { encoding: 'utf8' });
  assert.equal(match.status, 0, match.stderr);
  const mismatch = spawnSync(process.execPath, [script, 'v0.0.0-not-a-release'], { encoding: 'utf8' });
  assert.notEqual(mismatch.status, 0);
  assert.match(mismatch.stderr, /does not match/);
});

test('release workflows stay manual for npm and attach desktop artifacts', () => {
  const desktop = fs.readFileSync(path.join(root, '.github/workflows/desktop-release.yml'), 'utf8');
  const publish = fs.readFileSync(path.join(root, '.github/workflows/npm-publish.yml'), 'utf8');
  assert.match(desktop, /windows-latest/);
  assert.match(desktop, /windows-11-arm/);
  assert.match(desktop, /macos-latest/);
  assert.match(desktop, /macos-15-intel/);
  assert.match(desktop, /desktop:dist:win:arm64/);
  assert.match(desktop, /desktop:dist:mac:x64/);
  assert.doesNotMatch(desktop, /portable/);
  assert.match(desktop, /CSC_IDENTITY_AUTO_DISCOVERY: "false"/);
  assert.match(desktop, /--publish never/);
  assert.match(desktop, /softprops\/action-gh-release@v2/);
  assert.match(desktop, /prerelease: \$\{\{ contains\(github\.ref_name, '-'\) \}\}/);
  assert.match(desktop, /check-release-tag\.js/);
  assert.equal(builder.publish, null);
  assert.match(publish, /workflow_dispatch:/);
  assert.match(publish, /dist_tag:/);
  assert.match(publish, /latest/);
  assert.match(publish, /beta/);
  assert.match(publish, /npm publish --access public --tag "\$DIST_TAG"/);
  assert.match(publish, /dist-tag latest/);
  assert.match(publish, /secrets\.NPM_TOKEN/);
  assert.doesNotMatch(publish, /push:\s*\n\s*tags:/);
  assert.equal(fs.existsSync(path.join(root, 'design-qa.md')), false);
  assert.equal(fs.existsSync(path.join(root, 'codemini-memory-2.1-design.md')), false);
});
