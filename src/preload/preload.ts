import { contextBridge, ipcRenderer } from 'electron';
import { AppConfig, GraphData, WoolAPI } from '../shared/types';

const api: WoolAPI = {
  windowMinimize: () => ipcRenderer.invoke('window:minimize'),
  windowToggleMaximize: () => ipcRenderer.invoke('window:toggle-maximize'),
  windowClose: () => ipcRenderer.invoke('window:close'),
  windowIsMaximized: () => ipcRenderer.invoke('window:is-maximized'),
  onWindowMaximizedChange: (cb) => {
    const handler = (_e: Electron.IpcRendererEvent, isMax: boolean) => cb(isMax);
    ipcRenderer.on('window:maximized-changed', handler);
    return () => ipcRenderer.removeListener('window:maximized-changed', handler);
  },

  getAppConfig: () => ipcRenderer.invoke('config:get'),
  saveAppConfig: (patch: Partial<AppConfig>) => ipcRenderer.invoke('config:save', patch),
  getPortableDataDir: () => ipcRenderer.invoke('app:data-dir'),
  openPathInExplorer: (targetPath: string) => ipcRenderer.invoke('app:open-path', targetPath),
  openExternalUrl: (url: string) => ipcRenderer.invoke('app:open-url', url),

  chooseFolder: (title?: string) => ipcRenderer.invoke('vault:choose-folder', title),
  createVault: (parentDir: string, name: string) => ipcRenderer.invoke('vault:create', parentDir, name),
  openVault: (vaultPath: string) => ipcRenderer.invoke('vault:open', vaultPath),
  openDemoVault: () => ipcRenderer.invoke('vault:open-demo'),
  removeRecentVault: (vaultPath: string) => ipcRenderer.invoke('vault:remove-recent', vaultPath),

  saveGraph: (vaultPath: string, graph: GraphData) => ipcRenderer.invoke('graph:save', vaultPath, graph),
  readNoteByFile: (vaultPath: string, file: string) => ipcRenderer.invoke('note:read-file', vaultPath, file),
  saveNote: (vaultPath: string, file: string, content: string) =>
    ipcRenderer.invoke('note:save', vaultPath, file, content),
  createNoteFile: (vaultPath: string, title: string, content?: string) =>
    ipcRenderer.invoke('note:create', vaultPath, title, content),
  renameNoteFile: (vaultPath: string, oldFile: string, newTitle: string) =>
    ipcRenderer.invoke('note:rename', vaultPath, oldFile, newTitle),
  deleteNoteFile: (vaultPath: string, file: string) => ipcRenderer.invoke('note:delete', vaultPath, file),
  restoreNoteFile: (vaultPath: string, file: string, content: string) =>
    ipcRenderer.invoke('note:restore', vaultPath, file, content),
};

contextBridge.exposeInMainWorld('woolAPI', api);
