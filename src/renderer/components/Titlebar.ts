import { ThemeMode } from '../../shared/types';
import { icons } from '../utils/icons';
import { I18nManager } from '../utils/i18n';
import { formatBinding, KeymapManager } from '../utils/keymap';

export interface TitlebarCallbacks {
  onSwitchVault: () => void;
  onToggleTheme: () => void;
  onOpenCommandPalette: () => void;
  onAfterAction: () => void;
}

export class Titlebar {
  readonly el: HTMLElement;
  private vaultNameEl: HTMLElement;
  private vaultBtn: HTMLButtonElement;
  private noteTitleEl: HTMLElement;
  private themeBtn: HTMLButtonElement;
  private searchBtn: HTMLButtonElement;
  private minBtn: HTMLButtonElement;
  private maxBtn: HTMLButtonElement;
  private closeBtn: HTMLButtonElement;
  private isMaximized = false;
  private theme: ThemeMode;
  private keymap: KeymapManager;
  private i18n: I18nManager;
  private cleanupMaxListener?: () => void;
  private cleanupKeymap?: () => void;
  private cleanupI18n?: () => void;

  constructor(initialTheme: ThemeMode, i18n: I18nManager, keymap: KeymapManager, cb: TitlebarCallbacks) {
    this.theme = initialTheme;
    this.i18n = i18n;
    this.keymap = keymap;
    this.el = document.createElement('header');
    this.el.className = 'titlebar';
    this.el.innerHTML = `
      <div class="titlebar-left">
        <div class="titlebar-brand">
          ${icons.logo(20)}
          <span>Wool</span>
        </div>
        <button class="titlebar-vault-btn" style="display:none">
          ${icons.vaultSwitch(14)}
          <span class="js-vault-name"></span>
        </button>
      </div>
      <div class="titlebar-center js-note-title"></div>
      <div class="titlebar-right">
        <div class="titlebar-actions">
          <button class="icon-btn js-search" style="display:none">${icons.search(14)}</button>
          <button class="icon-btn js-theme">${initialTheme === 'dark' ? icons.sun(14) : icons.moon(14)}</button>
        </div>
        <div class="window-controls">
          <button class="win-btn js-min">${icons.minimize()}</button>
          <button class="win-btn js-max">${icons.maximize()}</button>
          <button class="win-btn close js-close">${icons.close()}</button>
        </div>
      </div>
    `;

    this.vaultBtn = this.el.querySelector('.titlebar-vault-btn')!;
    this.vaultNameEl = this.el.querySelector('.js-vault-name')!;
    this.noteTitleEl = this.el.querySelector('.js-note-title')!;
    this.themeBtn = this.el.querySelector('.js-theme')!;
    this.searchBtn = this.el.querySelector('.js-search')!;
    this.minBtn = this.el.querySelector('.js-min')!;
    this.maxBtn = this.el.querySelector('.js-max')!;
    this.closeBtn = this.el.querySelector('.js-close')!;

    this.refreshTexts();
    this.cleanupKeymap = keymap.onChange(() => this.refreshTexts());
    this.cleanupI18n = i18n.onChange(() => this.refreshTexts());

    this.searchBtn.addEventListener('mousedown', (e) => e.preventDefault());
    this.themeBtn.addEventListener('mousedown', (e) => e.preventDefault());
    this.searchBtn.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      this.keymap.openRebindPopup(e.clientX, e.clientY, 'search', () => cb.onAfterAction());
    });

    this.vaultBtn.addEventListener('click', cb.onSwitchVault);
    this.themeBtn.addEventListener('click', () => {
      cb.onToggleTheme();
      cb.onAfterAction();
    });
    this.searchBtn.addEventListener('click', cb.onOpenCommandPalette);

    this.minBtn.addEventListener('click', () => window.woolAPI.windowMinimize());
    this.maxBtn.addEventListener('click', async () => {
      const isMax = await window.woolAPI.windowToggleMaximize();
      this.updateMaxIcon(isMax);
    });
    this.closeBtn.addEventListener('click', () => window.woolAPI.windowClose());

    window.woolAPI.windowIsMaximized().then((isMax) => this.updateMaxIcon(isMax));
    this.cleanupMaxListener = window.woolAPI.onWindowMaximizedChange((isMax) => this.updateMaxIcon(isMax));
  }

  private refreshTexts(): void {
    this.vaultBtn.title = this.i18n.t('title.switchVault');
    this.searchBtn.title = `${this.i18n.t('title.search')} (${formatBinding(this.keymap.get('search'), this.i18n.t('keymap.unset'))}) · ${this.i18n.t('title.rightClickRebind')}`;
    this.themeBtn.title = this.theme === 'dark' ? this.i18n.t('title.toLight') : this.i18n.t('title.toDark');
    this.minBtn.title = this.i18n.t('title.minimize');
    this.maxBtn.title = this.isMaximized ? this.i18n.t('title.restore') : this.i18n.t('title.maximize');
    this.closeBtn.title = this.i18n.t('title.close');
  }

  private updateMaxIcon(isMax: boolean): void {
    this.isMaximized = isMax;
    this.maxBtn.innerHTML = isMax ? icons.restore() : icons.maximize();
    this.maxBtn.title = isMax ? this.i18n.t('title.restore') : this.i18n.t('title.maximize');
  }

  setTheme(theme: ThemeMode): void {
    this.theme = theme;
    this.themeBtn.innerHTML = theme === 'dark' ? icons.sun(14) : icons.moon(14);
    this.refreshTexts();
  }

  setVault(vaultName: string | null): void {
    if (vaultName) {
      this.vaultBtn.style.display = 'flex';
      this.searchBtn.style.display = 'inline-flex';
      this.vaultNameEl.textContent = vaultName;
    } else {
      this.vaultBtn.style.display = 'none';
      this.searchBtn.style.display = 'none';
      this.noteTitleEl.textContent = '';
    }
  }

  setActiveNoteTitle(title: string | null): void {
    this.noteTitleEl.textContent = title ?? '';
  }

  destroy(): void {
    this.cleanupMaxListener?.();
    this.cleanupKeymap?.();
    this.cleanupI18n?.();
  }
}
