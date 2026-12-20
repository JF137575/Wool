import { KeyActionId, NODE_COLORS, NodeShape } from '../../shared/types';
import { icons } from '../utils/icons';
import { I18nManager } from '../utils/i18n';
import { formatBinding, KeymapManager } from '../utils/keymap';

export type ContextMenuEntry =
  | {
      type: 'item';
      label: string;
      icon?: string;
      shortcut?: string;
      actionId?: KeyActionId;   // Right-click this item to rebind its shortcut (Blender style!)
      danger?: boolean;
      disabled?: boolean;
      onClick: () => void;
    }
  | { type: 'separator' }
  | { type: 'label'; text: string }
  | {
      type: 'shapes';
      current: NodeShape | null;
      onSelect: (shape: NodeShape) => void;
      onRebind?: (e: MouseEvent, shape: NodeShape) => void;
    }
  | {
      type: 'size';
      value: number;
      onChange: (scale: number) => void;
      onCommit: () => void;
    }
  | {
      type: 'colors';
      current: string | null;
      onSelect: (color: string) => void;
    }
  | {
      type: 'submenu';
      label: string;
      icon?: string;
      items: ContextMenuEntry[];
    };

export class ContextMenu {
  private el: HTMLElement | null = null;
  private submenuEl: HTMLElement | null = null;
  private activeSubTrigger: HTMLElement | null = null;
  private submenuCloseTimer: number | null = null;
  private onOutsidePointer?: (e: PointerEvent) => void;
  private onKey?: (e: KeyboardEvent) => void;

  show(
    clientX: number,
    clientY: number,
    entries: ContextMenuEntry[],
    keymap?: KeymapManager,
    onRebindDone?: (msg?: string) => void,
    i18n?: I18nManager
  ): void {
    this.hide();

    const menu = this.buildMenu(entries, keymap, onRebindDone, i18n, false);
    document.body.appendChild(menu);
    this.el = menu;

    const rect = menu.getBoundingClientRect();
    let x = clientX;
    let y = clientY;
    if (x + rect.width > window.innerWidth - 8) x = window.innerWidth - rect.width - 8;
    if (y + rect.height > window.innerHeight - 8) y = window.innerHeight - rect.height - 8;
    menu.style.left = `${Math.max(8, x)}px`;
    menu.style.top = `${Math.max(8, y)}px`;

    this.onOutsidePointer = (e: PointerEvent) => {
      const target = e.target as Node;
      if (this.el?.contains(target) || this.submenuEl?.contains(target)) return;
      this.hide();
    };
    this.onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        this.hide();
      }
    };
    setTimeout(() => {
      if (this.onOutsidePointer) window.addEventListener('pointerdown', this.onOutsidePointer, true);
      if (this.onKey) window.addEventListener('keydown', this.onKey, true);
    }, 0);
  }

  private cancelSubmenuClose(): void {
    if (this.submenuCloseTimer !== null) {
      window.clearTimeout(this.submenuCloseTimer);
      this.submenuCloseTimer = null;
    }
  }

  private scheduleSubmenuClose(): void {
    this.cancelSubmenuClose();
    this.submenuCloseTimer = window.setTimeout(() => this.closeSubmenu(), 140);
  }

  private closeSubmenu(): void {
    this.cancelSubmenuClose();
    if (this.activeSubTrigger) {
      this.activeSubTrigger.classList.remove('submenu-open');
      this.activeSubTrigger = null;
    }
    if (this.submenuEl) {
      this.submenuEl.remove();
      this.submenuEl = null;
    }
  }

  private openSubmenu(
    trigger: HTMLElement,
    items: ContextMenuEntry[],
    keymap?: KeymapManager,
    onRebindDone?: (msg?: string) => void,
    i18n?: I18nManager
  ): void {
    this.cancelSubmenuClose();
    if (this.activeSubTrigger === trigger && this.submenuEl) return;
    this.closeSubmenu();

    const sub = this.buildMenu(items, keymap, onRebindDone, i18n, true);
    sub.addEventListener('pointerenter', () => this.cancelSubmenuClose());
    sub.addEventListener('pointerleave', () => this.scheduleSubmenuClose());
    document.body.appendChild(sub);
    this.submenuEl = sub;
    this.activeSubTrigger = trigger;
    trigger.classList.add('submenu-open');

    const tRect = trigger.getBoundingClientRect();
    const sRect = sub.getBoundingClientRect();
    let x = tRect.right + 4;
    if (x + sRect.width > window.innerWidth - 8) {
      x = tRect.left - sRect.width - 4;
    }
    let y = tRect.top - 5;
    if (y + sRect.height > window.innerHeight - 8) {
      y = window.innerHeight - sRect.height - 8;
    }
    sub.style.left = `${Math.max(8, x)}px`;
    sub.style.top = `${Math.max(8, y)}px`;
  }

  private buildMenu(
    entries: ContextMenuEntry[],
    keymap?: KeymapManager,
    onRebindDone?: (msg?: string) => void,
    i18n?: I18nManager,
    isSubmenu = false
  ): HTMLElement {
    const menu = document.createElement('div');
    menu.className = isSubmenu ? 'context-menu context-submenu' : 'context-menu';
    menu.addEventListener('contextmenu', (e) => e.preventDefault());

    for (const entry of entries) {
      if (entry.type === 'separator') {
        const sep = document.createElement('div');
        sep.className = 'ctx-sep';
        menu.appendChild(sep);
      } else if (entry.type === 'label') {
        const lbl = document.createElement('div');
        lbl.className = 'ctx-section-label';
        lbl.textContent = entry.text;
        menu.appendChild(lbl);
      } else if (entry.type === 'submenu') {
        const btn = document.createElement('button');
        btn.className = 'ctx-item';
        btn.innerHTML = `
          <span class="ctx-item-left">
            ${entry.icon ? `<span style="display:flex;opacity:0.85">${entry.icon}</span>` : ''}
            <span>${entry.label}</span>
          </span>
          <span class="ctx-submenu-arrow" style="display:flex;opacity:0.65">${icons.chevronRight(12)}</span>
        `;
        btn.addEventListener('pointerenter', () => {
          this.openSubmenu(btn, entry.items, keymap, onRebindDone, i18n);
        });
        btn.addEventListener('pointerleave', () => {
          this.scheduleSubmenuClose();
        });
        btn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          this.openSubmenu(btn, entry.items, keymap, onRebindDone, i18n);
        });
        menu.appendChild(btn);
      } else if (entry.type === 'shapes') {
        const row = document.createElement('div');
        row.className = 'ctx-shape-row';
        const shapes: Array<{ id: NodeShape; label: string; actionId: KeyActionId; icon: string }> = [
          { id: 'small', label: i18n ? i18n.t('ctx.shapeSmall') : '小球', actionId: 'shapeSmall', icon: icons.shapeSmall(16) },
          { id: 'large', label: i18n ? i18n.t('ctx.shapeLarge') : '大球', actionId: 'shapeLarge', icon: icons.shapeLarge(16) },
          { id: 'rect', label: i18n ? i18n.t('ctx.shapeRect') : '圆角矩形', actionId: 'shapeRect', icon: icons.shapeRect(16) },
        ];
        for (const s of shapes) {
          const btn = document.createElement('button');
          const keyHint = keymap ? formatBinding(keymap.get(s.actionId), i18n?.t('keymap.unset')) : '';
          btn.className = `ctx-shape-btn${entry.current === s.id ? ' active' : ''}`;
          btn.title = keyHint ? `${s.label} (${keyHint})` : s.label;
          btn.innerHTML = `${s.icon}<span>${s.label}</span>`;
          btn.addEventListener('click', () => {
            entry.onSelect(s.id);
            this.hide();
          });
          if (keymap) {
            btn.addEventListener('contextmenu', (ev) => {
              ev.preventDefault();
              ev.stopPropagation();
              this.hide();
              keymap.openRebindPopup(ev.clientX, ev.clientY, s.actionId, onRebindDone);
            });
          }
          row.appendChild(btn);
        }
        if (!isSubmenu) row.addEventListener('pointerenter', () => this.scheduleSubmenuClose());
        menu.appendChild(row);
      } else if (entry.type === 'size') {
        const wrap = document.createElement('div');
        wrap.className = 'ctx-size-wrap';
        const sliderRow = document.createElement('div');
        sliderRow.className = 'ctx-size-slider-row';
        const slider = document.createElement('input');
        slider.type = 'range';
        slider.className = 'obsidian-slider';
        slider.min = '0.55';
        slider.max = '1.8';
        slider.step = '0.05';
        slider.value = String(entry.value);
        const valSpan = document.createElement('span');
        valSpan.className = 'ctx-size-val';
        valSpan.textContent = `${Math.round(entry.value * 100)}%`;
        slider.addEventListener('input', () => {
          const v = parseFloat(slider.value);
          valSpan.textContent = `${Math.round(v * 100)}%`;
          entry.onChange(v);
        });
        slider.addEventListener('change', () => entry.onCommit());
        sliderRow.appendChild(slider);
        sliderRow.appendChild(valSpan);

        const presets = document.createElement('div');
        presets.className = 'ctx-size-presets';
        [
          { label: i18n ? i18n.t('ctx.sizeS') : '小', val: 0.72 },
          { label: i18n ? i18n.t('ctx.sizeM') : '中', val: 0.95 },
          { label: i18n ? i18n.t('ctx.sizeL') : '大', val: 1.3 },
        ].forEach((p) => {
          const b = document.createElement('button');
          b.className = `ctx-size-preset${Math.abs(entry.value - p.val) < 0.08 ? ' active' : ''}`;
          b.textContent = p.label;
          b.addEventListener('click', () => {
            slider.value = String(p.val);
            valSpan.textContent = `${Math.round(p.val * 100)}%`;
            entry.onChange(p.val);
            entry.onCommit();
          });
          presets.appendChild(b);
        });
        wrap.appendChild(sliderRow);
        wrap.appendChild(presets);
        if (!isSubmenu) wrap.addEventListener('pointerenter', () => this.scheduleSubmenuClose());
        menu.appendChild(wrap);
      } else if (entry.type === 'colors') {
        const row = document.createElement('div');
        row.className = 'ctx-color-row';
        for (const c of NODE_COLORS) {
          const dot = document.createElement('button');
          dot.className = `ctx-color-dot${entry.current?.toLowerCase() === c.value.toLowerCase() ? ' active' : ''}`;
          dot.style.background = c.value;
          dot.title = c.name;
          dot.addEventListener('click', () => {
            entry.onSelect(c.value);
            this.hide();
          });
          row.appendChild(dot);
        }
        if (!isSubmenu) row.addEventListener('pointerenter', () => this.scheduleSubmenuClose());
        menu.appendChild(row);
      } else if (entry.type === 'item') {
        const btn = document.createElement('button');
        btn.className = `ctx-item${entry.danger ? ' danger' : ''}${entry.disabled ? ' disabled' : ''}`;
        if (entry.disabled) btn.disabled = true;
        const shortcutText =
          entry.actionId && keymap
            ? formatBinding(keymap.get(entry.actionId), i18n?.t('keymap.unset'))
            : entry.shortcut ?? '';
        if (entry.actionId && keymap) {
          btn.title = i18n ? i18n.t('title.rightClickRebind') : '右键可修改此操作的快捷键';
        }
        btn.innerHTML = `
          <span class="ctx-item-left">
            ${entry.icon ? `<span style="display:flex;opacity:0.85">${entry.icon}</span>` : ''}
            <span>${entry.label}</span>
          </span>
          ${shortcutText ? `<span class="ctx-item-shortcut">${shortcutText}</span>` : ''}
        `;
        if (!isSubmenu) btn.addEventListener('pointerenter', () => this.scheduleSubmenuClose());
        btn.addEventListener('click', () => {
          if (entry.disabled) return;
          this.hide();
          entry.onClick();
        });
        if (entry.actionId && keymap) {
          const aid = entry.actionId;
          btn.addEventListener('contextmenu', (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            this.hide();
            keymap.openRebindPopup(ev.clientX, ev.clientY, aid, onRebindDone);
          });
        }
        menu.appendChild(btn);
      }
    }

    return menu;
  }

  isOpen(): boolean {
    return this.el !== null;
  }

  hide(): void {
    this.closeSubmenu();
    if (this.onOutsidePointer) {
      window.removeEventListener('pointerdown', this.onOutsidePointer, true);
      this.onOutsidePointer = undefined;
    }
    if (this.onKey) {
      window.removeEventListener('keydown', this.onKey, true);
      this.onKey = undefined;
    }
    if (this.el) {
      this.el.remove();
      this.el = null;
    }
  }
}
