import { AppConfig } from '../../shared/types';
import { icons } from '../utils/icons';
import { I18nManager } from '../utils/i18n';

export interface LauncherCallbacks {
  onOpenVault: (vaultPath: string) => void;
  onCreateVault: (parentDir: string, name: string) => Promise<void>;
  onOpenDemoVault: () => void;
  onRemoveRecent: (vaultPath: string) => void;
  onOpenSettings: () => void;
}

export class Launcher {
  readonly el: HTMLElement;
  private config: AppConfig;
  private i18n: I18nManager;
  private cb: LauncherCallbacks;
  private mode: 'home' | 'create' = 'home';
  private draftName = '';
  private draftParentDir = '';
  private draftError = '';
  private cleanupI18n?: () => void;

  constructor(config: AppConfig, i18n: I18nManager, cb: LauncherCallbacks) {
    this.config = config;
    this.i18n = i18n;
    this.cb = cb;
    this.draftName = i18n.t('launcher.defaultVaultName');
    this.el = document.createElement('div');
    this.el.className = 'launcher';
    this.render();
    this.cleanupI18n = i18n.onChange(() => this.render());
  }

  updateConfig(config: AppConfig): void {
    this.config = config;
    this.render();
  }

  private escapeHtml(str: string): string {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  private render(): void {
    const t = (k: string, v?: Record<string, string | number>) => this.i18n.t(k, v);
    const recents = this.config.recentVaults;
    const recentHtml =
      recents.length === 0
        ? `<div class="recent-empty">${t('launcher.recentEmpty')}</div>`
        : recents
            .map(
              (v) => `
          <div class="recent-item" data-path="${this.escapeHtml(v.path)}" role="button" tabindex="0">
            <span style="color:var(--color-accent);display:flex">${icons.folder(16)}</span>
            <div class="recent-item-body">
              <div class="recent-item-name">${this.escapeHtml(v.name)}</div>
              <div class="recent-item-path" title="${this.escapeHtml(v.path)}">${this.escapeHtml(v.path)}${
                typeof v.noteCount === 'number' ? ` · ${t('launcher.notesCount', { n: v.noteCount })}` : ''
              }</div>
            </div>
            <button class="recent-item-remove" data-remove="${this.escapeHtml(v.path)}" title="${t('launcher.removeRecent')}">
              ${icons.close(12)}
            </button>
          </div>`
            )
            .join('');

    const rightHtml =
      this.mode === 'home'
        ? `
        <button class="icon-btn launcher-settings-btn js-open-settings" title="${t('title.settings')}">
          ${icons.settings(16)}
        </button>
        <div class="launcher-hero">
          <div class="launcher-logo">${icons.logo(74)}</div>
          <h1 class="launcher-title">Wool</h1>
          <p class="launcher-subtitle">${t('launcher.subtitle')}</p>
          <span class="launcher-badge">${t('launcher.badge')}</span>
        </div>
        <div class="launcher-actions">
          <div class="launcher-action-row">
            <div class="launcher-action-text">
              <h3>${t('launcher.createTitle')}</h3>
              <p>${t('launcher.createDesc')}</p>
            </div>
            <button class="btn btn-primary js-start-create">${t('launcher.createBtn')}</button>
          </div>
          <div class="launcher-action-row">
            <div class="launcher-action-text">
              <h3>${t('launcher.openTitle')}</h3>
              <p>${t('launcher.openDesc')}</p>
            </div>
            <button class="btn btn-secondary js-open-folder">${t('launcher.openBtn')}</button>
          </div>
          <div class="launcher-action-row">
            <div class="launcher-action-text">
              <h3>${t('launcher.demoTitle')}</h3>
              <p>${t('launcher.demoDesc')}</p>
            </div>
            <button class="btn btn-secondary js-open-demo">${t('launcher.demoBtn')}</button>
          </div>
        </div>`
        : `
        <button class="icon-btn launcher-settings-btn js-open-settings" title="${t('title.settings')}">
          ${icons.settings(16)}
        </button>
        <div class="create-vault-panel">
          <div style="display:flex;align-items:center;gap:10px;margin-bottom:4px">
            <span style="color:var(--color-accent);display:flex">${icons.folderPlus(22)}</span>
            <h2>${t('launcher.createHeading')}</h2>
          </div>
          <div class="form-field">
            <label>${t('launcher.vaultName')}</label>
            <input class="form-input js-vault-name" type="text" value="${this.escapeHtml(this.draftName)}" placeholder="${t('launcher.vaultNamePlaceholder')}" />
          </div>
          <div class="form-field">
            <label>${t('launcher.vaultLocation')}</label>
            <div class="path-picker">
              <input class="form-input js-vault-dir" type="text" value="${this.escapeHtml(this.draftParentDir)}" placeholder="${t('launcher.pickPlaceholder')}" readonly />
              <button class="btn btn-secondary js-pick-dir">${t('launcher.browse')}</button>
            </div>
          </div>
          <div class="form-error js-form-error">${this.escapeHtml(this.draftError)}</div>
          <div class="form-buttons">
            <button class="btn btn-ghost js-cancel-create">${t('launcher.back')}</button>
            <button class="btn btn-primary js-confirm-create">${t('launcher.confirmCreate')}</button>
          </div>
        </div>`;

    this.el.innerHTML = `
      <div class="launcher-card">
        <aside class="launcher-sidebar">
          <div class="launcher-sidebar-title">${t('launcher.recentTitle')}</div>
          <div class="recent-list">${recentHtml}</div>
          <div class="launcher-sidebar-footer">
            <span>${t('launcher.footerLeft')}</span>
            <span>${t('launcher.footerRight')}</span>
          </div>
        </aside>
        <section class="launcher-main">${rightHtml}</section>
      </div>
    `;

    this.el.querySelector('.js-open-settings')?.addEventListener('click', () => this.cb.onOpenSettings());

    this.el.querySelectorAll<HTMLElement>('.recent-item').forEach((item) => {
      item.addEventListener('click', (e) => {
        if ((e.target as HTMLElement).closest('.recent-item-remove')) return;
        const p = item.dataset.path;
        if (p) this.cb.onOpenVault(p);
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('.recent-item-remove').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const p = btn.dataset.remove;
        if (p) this.cb.onRemoveRecent(p);
      });
    });

    if (this.mode === 'home') {
      this.el.querySelector('.js-start-create')?.addEventListener('click', async () => {
        this.mode = 'create';
        this.draftError = '';
        this.draftName = this.i18n.t('launcher.defaultVaultName');
        if (!this.draftParentDir) {
          this.draftParentDir = await window.woolAPI.getPortableDataDir();
        }
        this.render();
      });

      this.el.querySelector('.js-open-folder')?.addEventListener('click', async () => {
        const picked = await window.woolAPI.chooseFolder(this.i18n.t('launcher.pickVaultTitle'));
        if (picked) this.cb.onOpenVault(picked);
      });

      this.el.querySelector('.js-open-demo')?.addEventListener('click', () => {
        this.cb.onOpenDemoVault();
      });
    } else {
      const nameInput = this.el.querySelector<HTMLInputElement>('.js-vault-name')!;
      const errEl = this.el.querySelector<HTMLElement>('.js-form-error')!;

      nameInput.addEventListener('input', () => {
        this.draftName = nameInput.value;
        this.draftError = '';
        errEl.textContent = '';
      });

      nameInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          this.el.querySelector<HTMLButtonElement>('.js-confirm-create')?.click();
        } else if (e.key === 'Escape') {
          this.mode = 'home';
          this.render();
        }
      });

      this.el.querySelector('.js-pick-dir')?.addEventListener('click', async () => {
        const picked = await window.woolAPI.chooseFolder(this.i18n.t('launcher.pickLocationTitle'));
        if (picked) {
          this.draftParentDir = picked;
          this.draftError = '';
          this.render();
        }
      });

      this.el.querySelector('.js-cancel-create')?.addEventListener('click', () => {
        this.mode = 'home';
        this.draftError = '';
        this.render();
      });

      this.el.querySelector('.js-confirm-create')?.addEventListener('click', async () => {
        const name = this.draftName.trim();
        if (!name) {
          this.draftError = this.i18n.t('launcher.errName');
          errEl.textContent = this.draftError;
          return;
        }
        if (!this.draftParentDir) {
          this.draftError = this.i18n.t('launcher.errDir');
          errEl.textContent = this.draftError;
          return;
        }
        try {
          await this.cb.onCreateVault(this.draftParentDir, name);
          this.mode = 'home';
        } catch (err) {
          this.draftError = err instanceof Error ? err.message : this.i18n.t('launcher.errCreate');
          errEl.textContent = this.draftError;
        }
      });

      requestAnimationFrame(() => nameInput.select());
    }
  }

  destroy(): void {
    this.cleanupI18n?.();
  }
}
