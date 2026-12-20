import {
  DEFAULT_PHYSICS,
  KEY_ACTIONS,
  KeyActionId,
  LanguageCode,
  PhysicsConfig,
  ThemeMode,
} from '../../shared/types';
import { icons } from '../utils/icons';
import { I18nManager, LANGUAGES } from '../utils/i18n';
import { formatBinding, KeymapManager } from '../utils/keymap';

export type SettingsTab = 'general' | 'physics' | 'keymap' | 'about';

export interface SettingsCallbacks {
  getTheme: () => ThemeMode;
  setTheme: (theme: ThemeMode) => void;
  getShowToolbar: () => boolean;
  setShowToolbar: (show: boolean) => void;
  getPhysics: () => PhysicsConfig | null;
  updatePhysics: (patch: Partial<PhysicsConfig>) => void;
  resetPhysics: () => void;
  onLanguageChange: (lang: LanguageCode) => void;
  onToast: (msg: string) => void;
  onClose?: () => void;
}

export class SettingsModal {
  private backdrop: HTMLElement | null = null;
  private activeTab: SettingsTab = 'general';
  private i18n: I18nManager;
  private keymap: KeymapManager;
  private cb: SettingsCallbacks;
  private onKeyBound?: (e: KeyboardEvent) => void;

  constructor(i18n: I18nManager, keymap: KeymapManager, cb: SettingsCallbacks) {
    this.i18n = i18n;
    this.keymap = keymap;
    this.cb = cb;
  }

  isOpen(): boolean {
    return this.backdrop !== null;
  }

  open(tab: SettingsTab = 'general'): void {
    this.activeTab = tab;
    if (!this.backdrop) {
      const backdrop = document.createElement('div');
      backdrop.className = 'palette-backdrop settings-backdrop';
      backdrop.addEventListener('mousedown', (e) => {
        if (e.target === backdrop) this.close();
      });
      document.body.appendChild(backdrop);
      this.backdrop = backdrop;

      this.onKeyBound = (e: KeyboardEvent) => {
        if (e.key === 'Escape' && !document.querySelector('.key-capture-card')) {
          e.preventDefault();
          e.stopPropagation();
          this.close();
        }
      };
      window.addEventListener('keydown', this.onKeyBound, true);
    }
    this.render();
  }

  close(): void {
    if (this.onKeyBound) {
      window.removeEventListener('keydown', this.onKeyBound, true);
      this.onKeyBound = undefined;
    }
    if (this.backdrop) {
      this.backdrop.remove();
      this.backdrop = null;
    }
    this.cb.onClose?.();
  }

  private render(): void {
    if (!this.backdrop) return;
    const t = (k: string, v?: Record<string, string | number>) => this.i18n.t(k, v);
    const tabs: Array<{ id: SettingsTab; label: string; icon: string }> = [
      { id: 'general', label: t('settings.tabGeneral'), icon: icons.settings(14) },
      { id: 'physics', label: t('settings.tabPhysics'), icon: icons.sliders(14) },
      { id: 'keymap', label: t('settings.tabKeymap'), icon: icons.keyboard(14) },
      { id: 'about', label: t('settings.tabAbout'), icon: icons.sparkles(14) },
    ];

    this.backdrop.innerHTML = `
      <div class="settings-modal" role="dialog" aria-label="${t('settings.title')}">
        <aside class="settings-nav">
          <div class="settings-nav-title">${t('settings.title')}</div>
          ${tabs
            .map(
              (tb) => `
              <button class="settings-nav-item${tb.id === this.activeTab ? ' active' : ''}" data-tab="${tb.id}">
                <span style="display:flex;opacity:0.85">${tb.icon}</span>
                <span>${tb.label}</span>
              </button>`
            )
            .join('')}
        </aside>
        <div class="settings-content">
          <div class="settings-content-header">
            <h2>${tabs.find((tb) => tb.id === this.activeTab)?.label ?? ''}</h2>
            <button class="icon-btn js-settings-close" title="${t('title.close')}">${icons.close(15)}</button>
          </div>
          <div class="settings-content-body js-body">${this.renderTabBody()}</div>
        </div>
      </div>
    `;

    this.backdrop.querySelector('.js-settings-close')!.addEventListener('click', () => this.close());
    this.backdrop.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.activeTab = btn.dataset.tab as SettingsTab;
        this.render();
      });
    });

    this.wireTabEvents();
  }

  private renderTabBody(): string {
    const t = (k: string, v?: Record<string, string | number>) => this.i18n.t(k, v);

    if (this.activeTab === 'general') {
      const lang = this.i18n.getLang();
      const theme = this.cb.getTheme();
      const showToolbar = this.cb.getShowToolbar();
      return `
        <div class="setting-item">
          <div class="setting-info">
            <div class="setting-name">${t('settings.langLabel')}</div>
            <div class="setting-desc">${t('settings.langDesc')}</div>
          </div>
          <select class="setting-select js-lang-select">
            ${LANGUAGES.map((l) => `<option value="${l.code}"${l.code === lang ? ' selected' : ''}>${l.label}</option>`).join('')}
          </select>
        </div>
        <div class="setting-item">
          <div class="setting-info">
            <div class="setting-name">${t('settings.themeLabel')}</div>
            <div class="setting-desc">${t('settings.themeDesc')}</div>
          </div>
          <div class="setting-segmented">
            <button class="seg-btn${theme === 'dark' ? ' active' : ''}" data-theme="dark">${t('settings.themeDark')}</button>
            <button class="seg-btn${theme === 'light' ? ' active' : ''}" data-theme="light">${t('settings.themeLight')}</button>
          </div>
        </div>
        <div class="setting-item">
          <div class="setting-info">
            <div class="setting-name">${t('settings.toolbarLabel')}</div>
            <div class="setting-desc">${t('settings.toolbarDesc')}</div>
          </div>
          <input type="checkbox" class="setting-check js-toolbar-toggle"${showToolbar ? ' checked' : ''} />
        </div>
      `;
    }

    if (this.activeTab === 'physics') {
      const phys = this.cb.getPhysics();
      if (!phys) {
        return `<div class="settings-empty-note">${t('settings.noVaultPhysics')}</div>`;
      }
      const sliders: Array<{ key: keyof PhysicsConfig; label: string; min: number; max: number; step: number; val: number; fmt: string }> = [
        { key: 'repelStrength', label: t('settings.repel'), min: 1500, max: 12000, step: 200, val: phys.repelStrength, fmt: String(Math.round(phys.repelStrength)) },
        { key: 'linkDistance', label: t('settings.linkDist'), min: 50, max: 260, step: 5, val: phys.linkDistance, fmt: String(Math.round(phys.linkDistance)) },
        { key: 'centerStrength', label: t('settings.center'), min: 0.002, max: 0.04, step: 0.001, val: phys.centerStrength, fmt: phys.centerStrength.toFixed(3) },
        { key: 'grabStiffness', label: t('settings.damping'), min: 0.05, max: 0.32, step: 0.01, val: phys.grabStiffness, fmt: phys.grabStiffness.toFixed(2) },
      ];
      return `
        ${sliders
          .map(
            (s) => `
          <div class="setting-item setting-item-col">
            <div class="slider-label"><span>${s.label}</span><span data-sval="${s.key}">${s.fmt}</span></div>
            <input class="obsidian-slider" type="range" data-sparam="${s.key}" min="${s.min}" max="${s.max}" step="${s.step}" value="${s.val}" />
          </div>`
          )
          .join('')}
        <div class="setting-item">
          <div class="setting-info"><div class="setting-name">${t('settings.showArrows')}</div></div>
          <input type="checkbox" class="setting-check js-arrows-toggle"${phys.showArrows ? ' checked' : ''} />
        </div>
        <div class="setting-item">
          <div class="setting-info"><div class="setting-name">${t('settings.pausePhysics')}</div></div>
          <input type="checkbox" class="setting-check js-pause-toggle"${phys.paused ? ' checked' : ''} />
        </div>
        <div style="padding-top:12px">
          <button class="btn btn-secondary js-reset-physics">${t('settings.resetPhysics')}</button>
        </div>
      `;
    }

    if (this.activeTab === 'keymap') {
      const unset = t('keymap.unset');
      return `
        <p class="settings-lead">${t('settings.keymapHint')}</p>
        <div class="settings-keymap-grid">
          ${KEY_ACTIONS.map(
            (a) => `
            <div class="keymap-row">
              <span>${this.i18n.actionLabel(a.id)}</span>
              <button class="keymap-bind-btn" data-srebind="${a.id}">${formatBinding(this.keymap.get(a.id), unset)}</button>
            </div>`
          ).join('')}
        </div>
        <div style="padding-top:14px">
          <button class="btn btn-secondary js-reset-keymap">${t('settings.resetKeymap')}</button>
        </div>
      `;
    }

    return `
      <div class="settings-about">
        <div style="display:flex;align-items:center;gap:14px;margin-bottom:14px">
          ${icons.logo(48)}
          <div>
            <h3 style="margin:0;font-size:20px;color:var(--text-bright)">Wool</h3>
            <span style="font-size:12px;color:var(--text-faint)">${t('settings.versionLabel')} v1.4.0</span>
          </div>
        </div>
        <p class="settings-about-desc">${t('settings.aboutDesc')}</p>
        <button class="btn btn-secondary js-open-data">${icons.folder(14)} ${t('settings.openDataDir')}</button>
      </div>
    `;
  }

  private wireTabEvents(): void {
    if (!this.backdrop) return;
    if (this.activeTab === 'general') {
      this.backdrop.querySelector<HTMLSelectElement>('.js-lang-select')?.addEventListener('change', (e) => {
        const nextLang = (e.target as HTMLSelectElement).value as LanguageCode;
        this.cb.onLanguageChange(nextLang);
        this.render();
      });
      this.backdrop.querySelectorAll<HTMLButtonElement>('[data-theme]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.cb.setTheme(btn.dataset.theme as ThemeMode);
          this.render();
        });
      });
      this.backdrop.querySelector<HTMLInputElement>('.js-toolbar-toggle')?.addEventListener('change', (e) => {
        this.cb.setShowToolbar((e.target as HTMLInputElement).checked);
      });
    } else if (this.activeTab === 'physics') {
      this.backdrop.querySelectorAll<HTMLInputElement>('input[data-sparam]').forEach((input) => {
        input.addEventListener('input', () => {
          const key = input.dataset.sparam as keyof PhysicsConfig;
          const val = parseFloat(input.value);
          this.cb.updatePhysics({ [key]: val });
          const span = this.backdrop?.querySelector(`[data-sval="${key}"]`);
          if (span) {
            span.textContent =
              key === 'centerStrength' ? val.toFixed(3) : key === 'grabStiffness' ? val.toFixed(2) : String(Math.round(val));
          }
        });
      });
      this.backdrop.querySelector<HTMLInputElement>('.js-arrows-toggle')?.addEventListener('change', (e) => {
        this.cb.updatePhysics({ showArrows: (e.target as HTMLInputElement).checked });
      });
      this.backdrop.querySelector<HTMLInputElement>('.js-pause-toggle')?.addEventListener('change', (e) => {
        this.cb.updatePhysics({ paused: (e.target as HTMLInputElement).checked });
      });
      this.backdrop.querySelector('.js-reset-physics')?.addEventListener('click', () => {
        this.cb.resetPhysics();
        this.render();
      });
    } else if (this.activeTab === 'keymap') {
      this.backdrop.querySelectorAll<HTMLButtonElement>('[data-srebind]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const aid = btn.dataset.srebind as KeyActionId;
          this.keymap.startKeyCapture(aid, (msg) => {
            if (msg) this.cb.onToast(msg);
            this.render();
          });
        });
      });
      this.backdrop.querySelector('.js-reset-keymap')?.addEventListener('click', () => {
        this.keymap.resetAll();
        this.cb.onToast(this.i18n.t('toast.resetKeymap'));
        this.render();
      });
    } else {
      this.backdrop.querySelector('.js-open-data')?.addEventListener('click', async () => {
        const dir = await window.woolAPI.getPortableDataDir();
        await window.woolAPI.openPathInExplorer(dir);
      });
    }
    void DEFAULT_PHYSICS;
  }
}
