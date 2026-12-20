import './styles/tokens.css';
import './styles/main.css';

import { AppConfig, LanguageCode, LoadedVault, ThemeMode } from '../shared/types';
import { Titlebar } from './components/Titlebar';
import { Launcher } from './components/Launcher';
import { EditorPane } from './components/EditorPane';
import { GraphEngine } from './components/GraphEngine';
import { CommandPalette, PaletteItem } from './components/CommandPalette';
import { SettingsModal } from './components/SettingsModal';
import { I18nManager } from './utils/i18n';
import { KeymapManager, formatBinding } from './utils/keymap';
import { icons } from './utils/icons';

class WoolApp {
  private root: HTMLElement;
  private shellEl: HTMLElement;
  private titlebar!: Titlebar;
  private launcher!: Launcher;
  private workspaceEl: HTMLElement | null = null;
  private editorPane: EditorPane | null = null;
  private graphEngine: GraphEngine | null = null;
  private commandPalette = new CommandPalette();
  private settingsModal!: SettingsModal;
  private toastContainer: HTMLElement;
  private i18n!: I18nManager;
  private keymap!: KeymapManager;

  private config!: AppConfig;
  private vault: LoadedVault | null = null;
  private graphSaveTimer: number | null = null;
  private noteSaveTimers = new Map<string, number>();
  private noteDirtyContent = new Map<string, string>();
  private selectionSeq = 0;

  constructor(root: HTMLElement) {
    this.root = root;
    this.shellEl = document.createElement('div');
    this.shellEl.className = 'app-shell';
    this.root.appendChild(this.shellEl);

    this.toastContainer = document.createElement('div');
    this.toastContainer.className = 'toast-container';
    document.body.appendChild(this.toastContainer);

    this.init();
  }

  private async init(): Promise<void> {
    this.config = await window.woolAPI.getAppConfig();
    this.applyTheme(this.config.theme);

    this.i18n = new I18nManager(this.config.language);
    this.keymap = new KeymapManager(this.config.keymap, this.i18n, async (next) => {
      this.config = await window.woolAPI.saveAppConfig({ keymap: next });
    });

    this.settingsModal = new SettingsModal(this.i18n, this.keymap, {
      getTheme: () => this.config.theme,
      setTheme: async (theme) => {
        this.config = await window.woolAPI.saveAppConfig({ theme });
        this.applyTheme(theme);
        this.titlebar.setTheme(theme);
      },
      getShowToolbar: () => this.config.showToolbar,
      setShowToolbar: async (show) => {
        this.config = await window.woolAPI.saveAppConfig({ showToolbar: show });
        this.graphEngine?.setShowToolbar(show);
      },
      getPhysics: () => this.graphEngine?.getPhysics() ?? null,
      updatePhysics: (patch) => this.graphEngine?.updatePhysics(patch),
      resetPhysics: () => this.graphEngine?.resetPhysics(),
      onLanguageChange: async (lang: LanguageCode) => {
        this.i18n.setLang(lang);
        document.documentElement.lang = lang;
        this.config = await window.woolAPI.saveAppConfig({ language: lang });
      },
      onToast: (msg) => this.showToast(msg),
      onClose: () => this.graphEngine?.focusCanvas(),
    });

    document.documentElement.lang = this.config.language;

    this.titlebar = new Titlebar(this.config.theme, this.i18n, this.keymap, {
      onSwitchVault: () => this.showLauncher(),
      onToggleTheme: () => this.toggleTheme(),
      onOpenCommandPalette: () => this.openCommandPalette(),
      onAfterAction: () => this.graphEngine?.focusCanvas(),
    });
    this.shellEl.appendChild(this.titlebar.el);

    this.launcher = new Launcher(this.config, this.i18n, {
      onOpenVault: (p) => this.openVault(p),
      onCreateVault: (dir, name) => this.createVault(dir, name),
      onOpenDemoVault: () => this.openDemoVault(),
      onRemoveRecent: async (p) => {
        this.config = await window.woolAPI.removeRecentVault(p);
        this.launcher.updateConfig(this.config);
      },
      onOpenSettings: () => this.settingsModal.open('general'),
    });
    this.shellEl.appendChild(this.launcher.el);

    window.addEventListener(
      'keydown',
      (e) => {
        if (!this.vault || e.isComposing || this.settingsModal.isOpen()) return;
        const lower = e.key.toLowerCase();
        const isCtrlKOrP = (e.ctrlKey || e.metaKey) && (lower === 'k' || lower === 'p');
        const isCtrlF = (e.ctrlKey || e.metaKey) && lower === 'f';

        if (
          isCtrlF &&
          this.editorPane &&
          (this.editorPane.isFocused() ||
            this.editorPane.containsElement(document.activeElement) ||
            this.editorPane.containsElement(e.target as Element))
        ) {
          if (this.editorPane.hasActiveNote()) {
            e.preventDefault();
            e.stopPropagation();
            this.editorPane.openFind();
            return;
          }
        }

        const isGlobalSearch = this.keymap.matches('search', e) || isCtrlKOrP || isCtrlF;
        if (isGlobalSearch) {
          e.preventDefault();
          e.stopPropagation();
          if (this.commandPalette.isOpen()) {
            this.commandPalette.close();
            this.graphEngine?.focusCanvas();
          } else {
            this.openCommandPalette();
          }
        } else if (this.keymap.matches('togglePreview', e)) {
          e.preventDefault();
          this.editorPane?.togglePreview();
        } else if ((e.ctrlKey || e.metaKey) && lower === 's') {
          e.preventDefault();
          this.flushAllSaves();
          this.showToast(this.i18n.t('toast.savedAll'));
        }
      },
      true
    );

    window.addEventListener('beforeunload', () => {
      this.flushAllSaves();
    });
  }

  private applyTheme(theme: ThemeMode): void {
    document.documentElement.dataset.theme = theme;
    this.graphEngine?.refreshThemeColors();
  }

  private async toggleTheme(): Promise<void> {
    const next: ThemeMode = this.config.theme === 'dark' ? 'light' : 'dark';
    this.config = await window.woolAPI.saveAppConfig({ theme: next });
    this.applyTheme(next);
    this.titlebar.setTheme(next);
  }

  private async showLauncher(): Promise<void> {
    await this.flushAllSaves();
    this.destroyWorkspace();
    this.vault = null;
    this.titlebar.setVault(null);
    this.config = await window.woolAPI.getAppConfig();
    this.launcher.updateConfig(this.config);
    this.launcher.el.style.display = 'flex';
  }

  private async openVault(vaultPath: string): Promise<void> {
    try {
      const loaded = await window.woolAPI.openVault(vaultPath);
      this.enterWorkspace(loaded);
    } catch (err) {
      this.showToast(`${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private async createVault(parentDir: string, name: string): Promise<void> {
    const loaded = await window.woolAPI.createVault(parentDir, name);
    if (loaded) this.enterWorkspace(loaded);
  }

  private async openDemoVault(): Promise<void> {
    try {
      const loaded = await window.woolAPI.openDemoVault();
      this.enterWorkspace(loaded);
    } catch (err) {
      this.showToast(`${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private destroyWorkspace(): void {
    this.editorPane?.destroy();
    this.graphEngine?.destroy();
    this.workspaceEl?.remove();
    this.editorPane = null;
    this.graphEngine = null;
    this.workspaceEl = null;
  }

  private enterWorkspace(loaded: LoadedVault): void {
    this.destroyWorkspace();
    this.vault = loaded;
    this.launcher.el.style.display = 'none';
    this.titlebar.setVault(loaded.name);

    const workspace = document.createElement('main');
    workspace.className = 'workspace';

    const editorPane = new EditorPane(this.i18n, this.keymap, {
      onTitleLiveChange: (nodeId, newTitle) => {
        this.graphEngine?.updateNodeTitleLive(nodeId, newTitle);
        this.titlebar.setActiveNoteTitle(newTitle || this.i18n.t('graph.unnamed'));
      },
      onTitleCommit: async (nodeId, newTitle) => {
        await this.commitRename(nodeId, newTitle);
      },
      onContentChange: (file, content) => {
        this.scheduleNoteSave(file, content);
      },
      onNavigateNode: (nodeId) => {
        this.graphEngine?.selectNodeAndFrame(nodeId, true);
      },
      onCreateNote: () => {
        this.graphEngine?.createNoteAt(
          (Math.random() - 0.5) * 140,
          (Math.random() - 0.5) * 140,
          null,
          'large',
          undefined,
          false
        );
      },
      onEscapeToGraph: () => {
        this.graphEngine?.focusCanvas();
      },
      onEnterNodeGroup: (nodeId) => {
        this.graphEngine?.enterNodeGroup(nodeId);
      },
    });
    editorPane.el.style.flex = `0 0 ${(this.config.splitRatio * 100).toFixed(2)}%`;

    const divider = document.createElement('div');
    divider.className = 'split-divider';
    divider.title = this.i18n.t('graph.splitHint');
    this.wireSplitDivider(workspace, editorPane.el, divider);

    const graphEngine = new GraphEngine(this.config.showToolbar, this.i18n, this.keymap, {
      onSelectionChange: (_ids, primaryId, isSubgroupWorld) => {
        this.handleSelectionChange(primaryId, isSubgroupWorld);
      },
      onCreateNoteFile: async (title) => {
        if (!this.vault) return null;
        return window.woolAPI.createNoteFile(this.vault.path, title?.trim() || this.i18n.t('graph.unnamed'), '');
      },
      onReadNoteContent: async (file) => {
        if (!this.vault) return '';
        const dirty = this.noteDirtyContent.get(file);
        if (dirty !== undefined) return dirty;
        const res = await window.woolAPI.readNoteByFile(this.vault.path, file);
        return res?.content ?? '';
      },
      onCreateNoteWithContent: async (title, content) => {
        if (!this.vault) return null;
        return window.woolAPI.createNoteFile(
          this.vault.path,
          title?.trim() || this.i18n.t('graph.unnamed'),
          content
        );
      },
      onDeleteFiles: (files) => this.deleteFiles(files),
      onRestoreFiles: (files) => this.restoreFiles(files),
      onRenameCommit: (nodeId, newTitle) => this.commitRename(nodeId, newTitle),
      onGraphDirty: () => this.scheduleGraphSave(),
      onRelationsChanged: () => this.refreshEditorRelations(),
      onToast: (msg, label, action) => this.showToast(msg, label, action),
      onShowToolbarChange: async (show) => {
        this.config = await window.woolAPI.saveAppConfig({ showToolbar: show });
      },
      onOpenSettings: () => this.settingsModal.open('general'),
      onRequestExitVault: () => this.showLauncher(),
      shouldIgnoreShortcuts: () => {
        if (this.commandPalette.isOpen()) return true;
        if (this.settingsModal.isOpen()) return true;
        if (document.querySelector('.key-capture-card')) return true;
        const active = document.activeElement as HTMLElement | null;
        if (!active) return false;
        if (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable) return true;
        return this.editorPane?.isFocused() ?? false;
      },
    });

    workspace.appendChild(editorPane.el);
    workspace.appendChild(divider);
    workspace.appendChild(graphEngine.el);
    this.shellEl.appendChild(workspace);

    this.workspaceEl = workspace;
    this.editorPane = editorPane;
    this.graphEngine = graphEngine;

    graphEngine.loadGraph(loaded.graph);
    graphEngine.focusCanvas();
  }

  private wireSplitDivider(workspace: HTMLElement, leftPane: HTMLElement, divider: HTMLElement): void {
    divider.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      divider.classList.add('dragging');
      document.body.style.cursor = 'col-resize';

      const onMove = (ev: PointerEvent) => {
        const rect = workspace.getBoundingClientRect();
        const ratio = Math.max(0.22, Math.min(0.76, (ev.clientX - rect.left) / rect.width));
        leftPane.style.flex = `0 0 ${(ratio * 100).toFixed(2)}%`;
        this.config.splitRatio = ratio;
      };
      const onUp = () => {
        divider.classList.remove('dragging');
        document.body.style.cursor = '';
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.woolAPI.saveAppConfig({ splitRatio: this.config.splitRatio });
        this.graphEngine?.focusCanvas();
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    });
  }

  private async handleSelectionChange(primaryId: string | null, isSubgroup: boolean): Promise<void> {
    if (!this.vault || !this.editorPane || !this.graphEngine) return;
    const mySeq = ++this.selectionSeq;

    if (!primaryId) {
      this.editorPane.showEmpty();
      this.titlebar.setActiveNoteTitle(null);
      return;
    }

    const node = this.graphEngine.getNode(primaryId);
    if (!node) {
      this.editorPane.showEmpty();
      this.titlebar.setActiveNoteTitle(null);
      return;
    }

    if (node.kind === 'relay' || !node.file) {
      this.editorPane.showRelay(node.id);
      this.titlebar.setActiveNoteTitle(this.i18n.t('graph.relayName'));
      return;
    }

    let content = this.noteDirtyContent.get(node.file);
    if (content === undefined) {
      const res = await window.woolAPI.readNoteByFile(this.vault.path, node.file);
      content = res?.content ?? '';
    }

    if (mySeq !== this.selectionSeq || !this.graphEngine || !this.editorPane) return;
    const freshNode = this.graphEngine.getNode(primaryId);
    if (!freshNode || freshNode.kind === 'relay') return;

    this.editorPane.loadNode(
      freshNode,
      content,
      this.graphEngine.getParentChain(primaryId),
      this.graphEngine.getChildren(primaryId),
      isSubgroup && freshNode.kind === 'world'
    );
    this.titlebar.setActiveNoteTitle(freshNode.title || this.i18n.t('graph.unnamed'));
  }

  private refreshEditorRelations(): void {
    if (!this.editorPane || !this.graphEngine) return;
    const id = this.editorPane.getActiveNodeId();
    if (!id) return;
    const node = this.graphEngine.getNode(id);
    if (!node || node.kind === 'relay' || !node.file) return;
    this.editorPane.updateRelations(
      node,
      this.graphEngine.getParentChain(id),
      this.graphEngine.getChildren(id)
    );
    this.editorPane.syncFileAndTitleExternally(id, node.file, node.title);
    this.titlebar.setActiveNoteTitle(node.title || this.i18n.t('graph.unnamed'));
  }

  private async commitRename(nodeId: string, newTitle: string): Promise<void> {
    if (!this.vault || !this.graphEngine) return;
    const node = this.graphEngine.getNode(nodeId);
    if (!node || node.kind === 'relay' || !node.file) return;
    const oldFile = node.file;
    const clean = newTitle.trim() || this.i18n.t('graph.unnamed');
    if (this.noteDirtyContent.has(oldFile)) {
      await this.flushNoteSave(oldFile);
    }
    const res = await window.woolAPI.renameNoteFile(this.vault.path, oldFile, clean);
    if (res.ok) {
      this.graphEngine.updateNodeFileAndTitle(nodeId, res.file, res.title);
      this.editorPane?.syncFileAndTitleExternally(nodeId, res.file, res.title);
      this.titlebar.setActiveNoteTitle(res.title);
    } else {
      this.showToast(res.error || 'Rename failed');
    }
  }

  private async deleteFiles(files: string[]): Promise<Array<{ file: string; content: string }>> {
    if (!this.vault) return [];
    const backups: Array<{ file: string; content: string }> = [];
    for (const file of files) {
      const pending = this.noteSaveTimers.get(file);
      if (pending !== undefined) {
        window.clearTimeout(pending);
        this.noteSaveTimers.delete(file);
      }
      let content = this.noteDirtyContent.get(file);
      if (content === undefined) {
        const res = await window.woolAPI.readNoteByFile(this.vault.path, file);
        content = res?.content ?? '';
      }
      this.noteDirtyContent.delete(file);
      backups.push({ file, content });
      await window.woolAPI.deleteNoteFile(this.vault.path, file);
    }
    return backups;
  }

  private async restoreFiles(files: Array<{ file: string; content: string }>): Promise<void> {
    if (!this.vault) return;
    for (const f of files) {
      await window.woolAPI.restoreNoteFile(this.vault.path, f.file, f.content);
    }
  }

  private scheduleNoteSave(file: string, content: string): void {
    this.noteDirtyContent.set(file, content);
    this.editorPane?.setSaveStatus('saving');
    const prev = this.noteSaveTimers.get(file);
    if (prev !== undefined) window.clearTimeout(prev);

    const timer = window.setTimeout(async () => {
      this.noteSaveTimers.delete(file);
      await this.flushNoteSave(file);
    }, 320);
    this.noteSaveTimers.set(file, timer);
  }

  private async flushNoteSave(file: string): Promise<void> {
    if (!this.vault) return;
    const content = this.noteDirtyContent.get(file);
    if (content === undefined) return;
    await window.woolAPI.saveNote(this.vault.path, file, content);
    this.noteDirtyContent.delete(file);
    if (this.noteDirtyContent.size === 0) {
      this.editorPane?.setSaveStatus('saved');
    }
  }

  private scheduleGraphSave(): void {
    if (this.graphSaveTimer !== null) window.clearTimeout(this.graphSaveTimer);
    this.graphSaveTimer = window.setTimeout(async () => {
      this.graphSaveTimer = null;
      if (this.vault && this.graphEngine) {
        await window.woolAPI.saveGraph(this.vault.path, this.graphEngine.exportGraph());
      }
    }, 360);
  }

  private async flushAllSaves(): Promise<void> {
    this.editorPane?.commitTitleIfDirty();
    for (const [file, timer] of this.noteSaveTimers.entries()) {
      window.clearTimeout(timer);
      this.noteSaveTimers.delete(file);
      await this.flushNoteSave(file);
    }
    if (this.graphSaveTimer !== null) {
      window.clearTimeout(this.graphSaveTimer);
      this.graphSaveTimer = null;
    }
    if (this.vault && this.graphEngine) {
      await window.woolAPI.saveGraph(this.vault.path, this.graphEngine.exportGraph());
    }
  }

  private openCommandPalette(): void {
    if (!this.vault || !this.graphEngine) return;
    const t = (k: string, v?: Record<string, string | number>) => this.i18n.t(k, v);
    const unset = t('keymap.unset');
    const entries = this.graphEngine.getAllSearchableNodes();
    const searchItems: PaletteItem[] = entries.map((en) => ({
      id: `jump:${en.groupPath.join('/')}:${en.nodeId}`,
      label: en.title,
      meta: en.kindLabel === '根层级' ? t('palette.rootLevel') : en.kindLabel === '世界中心' ? t('graph.worldCenter') : en.kindLabel,
      dotColor: en.color,
      action: () => this.graphEngine?.navigateToGroupPath(en.groupPath, en.nodeId, true),
    }));

    const commands: PaletteItem[] = [
      {
        id: 'cmd:duplicate',
        label: t('act.duplicate'),
        meta: formatBinding(this.keymap.get('duplicate'), unset),
        icon: icons.copy(14),
        action: () => void this.graphEngine?.duplicateSelected(),
      },
      {
        id: 'cmd:select-linked',
        label: t('act.selectLinked'),
        meta: formatBinding(this.keymap.get('selectLinked'), unset),
        icon: icons.gitBranch(14),
        action: () => this.graphEngine?.selectLinked(),
      },
      {
        id: 'cmd:invert-select',
        label: t('act.invertSelect'),
        meta: formatBinding(this.keymap.get('invertSelect'), unset),
        action: () => this.graphEngine?.invertSelection(),
      },
      {
        id: 'cmd:settings',
        label: t('palette.cmdSettings'),
        meta: t('palette.metaSettings'),
        icon: icons.settings(14),
        action: () => this.settingsModal.open('general'),
      },
      {
        id: 'cmd:frame-all',
        label: t('palette.cmdFit'),
        meta: formatBinding(this.keymap.get('frame'), unset),
        icon: icons.expand(14),
        action: () => this.graphEngine?.frameSelectedOrAll(),
      },
      {
        id: 'cmd:toggle-toolbar',
        label: t(this.config.showToolbar ? 'ctx.toggleToolbarHide' : 'ctx.toggleToolbarShow'),
        meta: formatBinding(this.keymap.get('toggleToolbar'), unset),
        action: () => this.graphEngine?.toggleToolbar(),
      },
      {
        id: 'cmd:toggle-preview',
        label: t('palette.cmdPreview'),
        meta: formatBinding(this.keymap.get('togglePreview'), unset),
        icon: icons.eye(14),
        action: () => this.editorPane?.togglePreview(),
      },
      {
        id: 'cmd:toggle-physics',
        label: t('palette.cmdPhysics'),
        meta: formatBinding(this.keymap.get('togglePhysics'), unset),
        icon: icons.pause(13),
        action: () => this.graphEngine?.togglePhysicsPause(),
      },
      {
        id: 'cmd:toggle-theme',
        label: t(this.config.theme === 'dark' ? 'palette.cmdToLight' : 'palette.cmdToDark'),
        meta: t('palette.metaAppearance'),
        icon: this.config.theme === 'dark' ? icons.sun(14) : icons.moon(14),
        action: () => this.toggleTheme(),
      },
      {
        id: 'cmd:open-folder',
        label: t('palette.cmdOpenFolder'),
        meta: t('palette.metaVault'),
        icon: icons.folder(14),
        action: () => {
          if (this.vault) window.woolAPI.openPathInExplorer(this.vault.path);
        },
      },
      {
        id: 'cmd:switch-vault',
        label: t('palette.cmdSwitchVault'),
        meta: t('palette.metaVault'),
        icon: icons.vaultSwitch(14),
        action: () => this.showLauncher(),
      },
    ];

    this.commandPalette.open(
      searchItems,
      commands,
      async (title) => {
        await this.graphEngine?.createNoteAt(
          (Math.random() - 0.5) * 140,
          (Math.random() - 0.5) * 140,
          null,
          'large',
          title,
          false
        );
      },
      () => this.graphEngine?.focusCanvas(),
      {
        placeholder: t('palette.placeholder'),
        empty: t('palette.empty'),
        createQuery: (q) => t('palette.createQuery', { name: q }),
        createMeta: t('palette.createMeta'),
      }
    );
  }

  private showToast(message: string, actionLabel?: string, onAction?: () => void): void {
    const el = document.createElement('div');
    el.className = 'toast';
    const text = document.createElement('span');
    text.textContent = message;
    el.appendChild(text);

    let timer = 0;
    const dismiss = () => {
      window.clearTimeout(timer);
      el.remove();
    };

    if (actionLabel && onAction) {
      const btn = document.createElement('button');
      btn.className = 'toast-action';
      btn.textContent = actionLabel;
      btn.addEventListener('click', () => {
        dismiss();
        onAction();
        this.graphEngine?.focusCanvas();
      });
      el.appendChild(btn);
    }

    this.toastContainer.appendChild(el);
    while (this.toastContainer.children.length > 3) {
      this.toastContainer.firstElementChild?.remove();
    }
    timer = window.setTimeout(dismiss, actionLabel ? 4600 : 2400);
  }
}

const mount = document.getElementById('app');
if (mount) {
  new WoolApp(mount);
}
