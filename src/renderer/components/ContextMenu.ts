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
    };

export class ContextMenu {
  private el: HTMLElement | null = null;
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

    const menu = document.createElement('div');
    menu.className = 'context-menu';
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
      if (this.el && !this.el.contains(e.target as Node)) {
        this.hide();
      }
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

  isOpen(): boolean {
    return this.el !== null;
  }

  hide(): void {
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
