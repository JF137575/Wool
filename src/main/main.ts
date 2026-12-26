import { app, BrowserWindow, dialog, ipcMain, session, shell } from 'electron';
import path from 'path';
import fs from 'fs';
import { VaultManager } from './vaultManager';
import { AppConfig, GraphData } from '../shared/types';

let mainWindow: BrowserWindow | null = null;
let vaultManager: VaultManager;

function resolvePortableDataDir(): string {
  if (app.isPackaged) {
    const exeDir = process.env.PORTABLE_EXECUTABLE_FILE
      ? path.dirname(process.env.PORTABLE_EXECUTABLE_FILE)
      : path.dirname(app.getPath('exe'));
    const portableDir = path.join(exeDir, 'wool-data');
    try {
      if (!fs.existsSync(portableDir)) {
        fs.mkdirSync(portableDir, { recursive: true });
      }
      const probe = path.join(portableDir, '.write_test');
      fs.writeFileSync(probe, 'ok', 'utf-8');
      fs.unlinkSync(probe);
      return portableDir;
    } catch {
      return path.join(app.getPath('userData'), 'wool-data');
    }
  }
  return path.join(app.getAppPath(), 'wool-data');
}

function createWindow(): void {
  const config = vaultManager.getConfig();
  const isLight = config.theme === 'light';

  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 880,
    minHeight: 560,
    frame: false,
    show: false,
    backgroundColor: isLight ? '#f6f6f8' : '#1e1e1e',
    title: 'Wool',
    icon: path.join(app.getAppPath(), 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });

  mainWindow.on('maximize', () => {
    mainWindow?.webContents.send('window:maximized-changed', true);
  });
  mainWindow.on('unmaximize', () => {
    mainWindow?.webContents.send('window:maximized-changed', false);
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    mainWindow.loadURL(devUrl);
  } else {
    const rendererIndex = path.join(__dirname, '..', '..', 'dist-renderer', 'index.html');
    mainWindow.loadFile(rendererIndex);
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function registerIPC(): void {
  ipcMain.handle('window:minimize', () => {
    mainWindow?.minimize();
  });
  ipcMain.handle('window:toggle-maximize', () => {
    if (!mainWindow) return false;
    if (mainWindow.isMaximized()) {
      mainWindow.unmaximize();
      return false;
    } else {
      mainWindow.maximize();
      return true;
    }
  });
  ipcMain.handle('window:close', () => {
    mainWindow?.close();
  });
  ipcMain.handle('window:is-maximized', () => {
    return mainWindow?.isMaximized() ?? false;
  });

  ipcMain.handle('config:get', () => vaultManager.getConfig());
  ipcMain.handle('config:save', (_e, patch: Partial<AppConfig>) => vaultManager.saveConfig(patch));
  ipcMain.handle('app:data-dir', () => vaultManager.getDataDir());
  ipcMain.handle('app:open-path', async (_e, targetPath: string) => {
    if (targetPath && fs.existsSync(targetPath)) {
      await shell.openPath(targetPath);
    }
  });
  ipcMain.handle('app:open-url', async (_e, url: string) => {
    if (/^https?:\/\//i.test(url)) {
      await shell.openExternal(url);
    }
  });

  ipcMain.handle('vault:choose-folder', async (_e, title?: string) => {
    const opts: Electron.OpenDialogOptions = {
      title: title || '选择文件夹',
      properties: ['openDirectory', 'createDirectory'],
    };
    const res = mainWindow ? await dialog.showOpenDialog(mainWindow, opts) : await dialog.showOpenDialog(opts);
    if (res.canceled || res.filePaths.length === 0) return null;
    return res.filePaths[0];
  });

  ipcMain.handle('vault:create', (_e, parentDir: string, name: string) => {
    if (!parentDir || !name.trim()) return null;
    return vaultManager.createVault(parentDir, name);
  });

  ipcMain.handle('vault:open', (_e, vaultPath: string) => {
    return vaultManager.openVault(vaultPath);
  });

  ipcMain.handle('vault:open-demo', () => {
    return vaultManager.openDemoVault();
  });

  ipcMain.handle('vault:remove-recent', (_e, vaultPath: string) => {
    return vaultManager.removeRecentVault(vaultPath);
  });

  ipcMain.handle('graph:save', (_e, vaultPath: string, graph: GraphData) => {
    return vaultManager.saveGraph(vaultPath, graph);
  });

  ipcMain.handle('note:read-file', (_e, vaultPath: string, file: string) => {
    return vaultManager.readNoteByFile(vaultPath, file);
  });

  ipcMain.handle('note:save', (_e, vaultPath: string, file: string, content: string) => {
    return vaultManager.saveNote(vaultPath, file, content);
  });

  ipcMain.handle('note:create', (_e, vaultPath: string, title: string, content?: string) => {
    return vaultManager.createNoteFile(vaultPath, title, content ?? '');
  });

  ipcMain.handle('note:rename', (_e, vaultPath: string, oldFile: string, newTitle: string) => {
    return vaultManager.renameNoteFile(vaultPath, oldFile, newTitle);
  });

  ipcMain.handle('note:delete', (_e, vaultPath: string, file: string) => {
    return vaultManager.deleteNoteFile(vaultPath, file);
  });

  ipcMain.handle('note:restore', (_e, vaultPath: string, file: string, content: string) => {
    return vaultManager.restoreNoteFile(vaultPath, file, content);
  });
}

// Pure offline app: disable all built-in Chromium background networking & telemetry
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-component-update');
app.commandLine.appendSwitch('disable-domain-reliability');
app.commandLine.appendSwitch('disable-sync');
app.commandLine.appendSwitch('disable-breakpad');
app.commandLine.appendSwitch('no-pings');
app.commandLine.appendSwitch(
  'disable-features',
  'AutofillServerCommunication,OptimizationHints,MediaRouter,CertificateTransparencyComponentUpdater'
);

app.whenReady().then(() => {
  const devUrl = process.env.VITE_DEV_SERVER_URL;
  const devOrigin = devUrl ? new URL(devUrl).origin : null;
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    const url = details.url;
    const isLocalAllowed =
      url.startsWith('file:') ||
      url.startsWith('data:') ||
      url.startsWith('blob:') ||
      url.startsWith('devtools:') ||
      url.startsWith('chrome-extension:') ||
      (devOrigin !== null && url.startsWith(devOrigin));
    callback({ cancel: !isLocalAllowed });
  });

  vaultManager = new VaultManager(resolvePortableDataDir());
  registerIPC();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
