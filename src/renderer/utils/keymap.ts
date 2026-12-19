import {
  DEFAULT_KEYMAP,
  KEY_ACTIONS,
  KeyActionId,
  KeymapConfig,
} from '../../shared/types';
import { I18nManager } from './i18n';

function normalizeKeyName(raw: string): string {
  if (raw === ' ') return 'Space';
  if (raw === 'Escape') return 'Esc';
  if (raw.length === 1) return raw.toUpperCase();
  return raw;
}

export function eventToBinding(e: KeyboardEvent): string | null {
  const key = e.key;
  if (['Control', 'Shift', 'Alt', 'Meta'].includes(key)) return null;
  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey && !isShiftedSymbol(key)) parts.push('Shift');
  parts.push(normalizeKeyName(key));
  return parts.join('+');
}

function isShiftedSymbol(key: string): boolean {
  return ['!', '@', '#', '$', '%', '^', '&', '*', '(', ')', '_', '+', '{', '}', '|', ':', '"', '<', '>', '?', '~'].includes(key);
}

export function formatBinding(binding: string, unsetLabel = '未设置'): string {
  if (!binding) return unsetLabel;
  return binding
    .replace(/ArrowUp/g, '↑')
    .replace(/ArrowDown/g, '↓')
    .replace(/ArrowLeft/g, '←')
    .replace(/ArrowRight/g, '→')
    .replace(/Delete/g, 'Del')
    .replace(/Backspace/g, 'Bksp');
}

export class KeymapManager {
  private map: KeymapConfig;
  private i18n: I18nManager;
  private onSave: (next: KeymapConfig) => void;
  private listeners = new Set<() => void>();
  private captureBackdrop: HTMLElement | null = null;
  private popupEl: HTMLElement | null = null;

  constructor(
    initial: Partial<KeymapConfig> | undefined,
    i18n: I18nManager,
    onSave: (next: KeymapConfig) => void
  ) {
    this.map = { ...DEFAULT_KEYMAP, ...(initial || {}) };
    this.i18n = i18n;
    this.onSave = onSave;
  }

  get(actionId: KeyActionId): string {
    return this.map[actionId] ?? '';
  }

  getDefault(actionId: KeyActionId): string {
    return DEFAULT_KEYMAP[actionId] ?? '';
  }

  getLabel(actionId: KeyActionId): string {
    return this.i18n.actionLabel(actionId);
  }

  set(actionId: KeyActionId, binding: string): void {
    this.map = { ...this.map, [actionId]: binding };
    this.onSave({ ...this.map });
    this.emit();
  }

  resetOne(actionId: KeyActionId): void {
    this.set(actionId, DEFAULT_KEYMAP[actionId] ?? '');
  }

  resetAll(): void {
    this.map = { ...DEFAULT_KEYMAP };
    this.onSave({ ...this.map });
    this.emit();
  }

  matches(actionId: KeyActionId, e: KeyboardEvent): boolean {
    const bound = this.map[actionId];
    if (!bound) return false;
    const pressed = eventToBinding(e);
    if (!pressed) return false;
    return pressed.toLowerCase() === bound.toLowerCase();
  }

  findConflict(actionId: KeyActionId, binding: string): KeyActionId | null {
    if (!binding) return null;
    const lower = binding.toLowerCase();
    for (const item of KEY_ACTIONS) {
      if (item.id === actionId) continue;
      if ((this.map[item.id] || '').toLowerCase() === lower) return item.id;
    }
    return null;
  }

  onChange(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private emit(): void {
    for (const cb of this.listeners) cb();
  }

  openRebindPopup(
    clientX: number,
    clientY: number,
    actionId: KeyActionId,
    onDone?: (msg?: string) => void
  ): void {
    this.closePopups();
    const label = this.getLabel(actionId);
    const current = this.get(actionId);
    const def = this.getDefault(actionId);
    const unset = this.i18n.t('keymap.unset');

    const menu = document.createElement('div');
    menu.className = 'context-menu keybind-popup';
    menu.addEventListener('contextmenu', (e) => e.preventDefault());

    menu.innerHTML = `
      <div class="ctx-section-label">${this.i18n.t('keymap.title', { label })}</div>
      <button class="ctx-item js-assign">
        <span class="ctx-item-left"><span>${this.i18n.t('keymap.assign')}</span></span>
        <span class="ctx-item-shortcut">${formatBinding(current, unset)}</span>
      </button>
      ${current ? `<button class="ctx-item js-clear"><span class="ctx-item-left"><span>${this.i18n.t('keymap.clear')}</span></span></button>` : ''}
      ${current !== def ? `<button class="ctx-item js-reset"><span class="ctx-item-left"><span>${this.i18n.t('keymap.reset')}</span></span><span class="ctx-item-shortcut">${formatBinding(def, unset)}</span></button>` : ''}
    `;

    document.body.appendChild(menu);
    this.popupEl = menu;

    const r = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(clientX, window.innerWidth - r.width - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(clientY, window.innerHeight - r.height - 8))}px`;

    const onOutside = (e: PointerEvent) => {
      if (!menu.contains(e.target as Node)) {
        this.closePopups();
        window.removeEventListener('pointerdown', onOutside, true);
        onDone?.();
      }
    };
    setTimeout(() => window.addEventListener('pointerdown', onOutside, true), 0);

    menu.querySelector('.js-assign')!.addEventListener('click', () => {
      window.removeEventListener('pointerdown', onOutside, true);
      this.closePopups();
      this.startKeyCapture(actionId, onDone);
    });
    menu.querySelector('.js-clear')?.addEventListener('click', () => {
      window.removeEventListener('pointerdown', onOutside, true);
      this.closePopups();
      this.set(actionId, '');
      onDone?.(this.i18n.t('keymap.cleared', { label }));
    });
    menu.querySelector('.js-reset')?.addEventListener('click', () => {
      window.removeEventListener('pointerdown', onOutside, true);
      this.closePopups();
      this.resetOne(actionId);
      onDone?.(this.i18n.t('keymap.resetDone', { label, key: formatBinding(def, unset) }));
    });
  }

  startKeyCapture(actionId: KeyActionId, onDone?: (msg?: string) => void): void {
    this.closePopups();
    const label = this.getLabel(actionId);
    const unset = this.i18n.t('keymap.unset');

    const backdrop = document.createElement('div');
    backdrop.className = 'palette-backdrop';
    backdrop.innerHTML = `
      <div class="key-capture-card">
        <div class="key-capture-title">${this.i18n.t('keymap.captureTitle', { label })}</div>
        <div class="key-capture-prompt js-prompt">${this.i18n.t('keymap.capturePrompt')}</div>
        <div class="key-capture-conflict js-conflict" style="display:none"></div>
        <div class="key-capture-actions js-actions">
          <span style="font-size:11.5px;color:var(--text-faint)">${this.i18n.t('keymap.captureHint')}</span>
        </div>
      </div>
    `;

    const promptEl = backdrop.querySelector<HTMLElement>('.js-prompt')!;
    const conflictEl = backdrop.querySelector<HTMLElement>('.js-conflict')!;
    const actionsEl = backdrop.querySelector<HTMLElement>('.js-actions')!;

    let pendingBinding: string | null = null;
    let pendingConflict: KeyActionId | null = null;

    const cleanup = (msg?: string) => {
      window.removeEventListener('keydown', onKey, true);
      this.closePopups();
      onDone?.(msg);
    };

    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') {
        cleanup();
        return;
      }
      if (pendingBinding && e.key === 'Enter') {
        if (pendingConflict) this.set(pendingConflict, '');
        this.set(actionId, pendingBinding);
        cleanup(this.i18n.t('keymap.setDone', { label, key: formatBinding(pendingBinding, unset) }));
        return;
      }
      if (e.key === 'Backspace' && !e.ctrlKey && !e.altKey && !e.shiftKey) {
        this.set(actionId, '');
        cleanup(this.i18n.t('keymap.cleared', { label }));
        return;
      }
      const binding = eventToBinding(e);
      if (!binding) return;

      const conflict = this.findConflict(actionId, binding);
      if (conflict) {
        pendingBinding = binding;
        pendingConflict = conflict;
        promptEl.textContent = formatBinding(binding, unset);
        conflictEl.style.display = 'block';
        conflictEl.textContent = this.i18n.t('keymap.conflict', { other: this.getLabel(conflict) });
        actionsEl.innerHTML = `
          <button class="btn btn-ghost js-cancel">${this.i18n.t('keymap.cancel')}</button>
          <button class="btn btn-primary js-override">${this.i18n.t('keymap.override')}</button>
        `;
        actionsEl.querySelector('.js-cancel')?.addEventListener('click', () => cleanup());
        actionsEl.querySelector('.js-override')?.addEventListener('click', () => {
          this.set(conflict, '');
          this.set(actionId, binding);
          cleanup(this.i18n.t('keymap.setDone', { label, key: formatBinding(binding, unset) }));
        });
        return;
      }

      this.set(actionId, binding);
      cleanup(this.i18n.t('keymap.setDone', { label, key: formatBinding(binding, unset) }));
    };

    backdrop.addEventListener('mousedown', (e) => {
      if (e.target === backdrop) cleanup();
    });

    window.addEventListener('keydown', onKey, true);
    document.body.appendChild(backdrop);
    this.captureBackdrop = backdrop;
  }

  closePopups(): void {
    if (this.popupEl) {
      this.popupEl.remove();
      this.popupEl = null;
    }
    if (this.captureBackdrop) {
      this.captureBackdrop.remove();
      this.captureBackdrop = null;
    }
  }
}
