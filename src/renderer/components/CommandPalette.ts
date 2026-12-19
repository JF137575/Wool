import { icons } from '../utils/icons';

export interface PaletteItem {
  id: string;
  label: string;
  meta: string;
  dotColor?: string;
  icon?: string;
  action: () => void;
}

export class CommandPalette {
  private backdrop: HTMLElement | null = null;
  private activeIdx = 0;
  private filtered: PaletteItem[] = [];

  open(
    searchItems: PaletteItem[],
    commands: PaletteItem[],
    onCreateByTitle: (title: string) => void,
    onClose?: () => void,
    strings?: { placeholder: string; empty: string; createQuery: (q: string) => string; createMeta: string }
  ): void {
    this.close();

    const backdrop = document.createElement('div');
    backdrop.className = 'palette-backdrop';
    backdrop.innerHTML = `
      <div class="palette-dialog" role="dialog" aria-label="Search">
        <div class="palette-input-row">
          ${icons.search(16)}
          <input class="palette-input" type="text" placeholder="${strings?.placeholder ?? '搜索全部层级内的笔记，或输入命令…'}" />
        </div>
        <div class="palette-results js-results"></div>
      </div>
    `;

    const input = backdrop.querySelector<HTMLInputElement>('.palette-input')!;
    const resultsEl = backdrop.querySelector<HTMLElement>('.js-results')!;

    const renderList = () => {
      const q = input.value.trim().toLowerCase();
      const matchedNodes = searchItems.filter(
        (it) => !q || it.label.toLowerCase().includes(q) || it.meta.toLowerCase().includes(q)
      );
      const matchedCmds = commands.filter(
        (it) => !q || it.label.toLowerCase().includes(q) || it.meta.toLowerCase().includes(q)
      );
      this.filtered = [...matchedNodes, ...matchedCmds];

      if (q && !searchItems.some((n) => n.label.toLowerCase() === q)) {
        this.filtered.push({
          id: 'create-query',
          label: strings ? strings.createQuery(input.value.trim()) : `在当前组创建「${input.value.trim()}」`,
          meta: strings?.createMeta ?? '新建',
          icon: icons.plus(14),
          action: () => onCreateByTitle(input.value.trim()),
        });
      }

      if (this.activeIdx >= this.filtered.length) this.activeIdx = 0;

      if (this.filtered.length === 0) {
        resultsEl.innerHTML = `<div class="palette-empty">${strings?.empty ?? '未找到匹配的笔记或命令'}</div>`;
        return;
      }

      const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      resultsEl.innerHTML = this.filtered
        .map(
          (it, idx) => `
          <button class="palette-item${idx === this.activeIdx ? ' active' : ''}" data-idx="${idx}">
            <span class="palette-item-left">
              ${
                it.dotColor
                  ? `<span class="crumb-dot" style="background:${it.dotColor}"></span>`
                  : `<span style="display:flex;color:var(--text-muted)">${it.icon ?? icons.sparkles(13)}</span>`
              }
              <span class="palette-item-title">${esc(it.label)}</span>
            </span>
            <span class="palette-item-meta">${esc(it.meta)}</span>
          </button>`
        )
        .join('');

      resultsEl.querySelectorAll<HTMLButtonElement>('.palette-item').forEach((btn) => {
        btn.addEventListener('click', () => {
          const idx = Number(btn.dataset.idx);
          const item = this.filtered[idx];
          this.close();
          item?.action();
          onClose?.();
        });
      });

      const activeEl = resultsEl.querySelector<HTMLElement>('.palette-item.active');
      activeEl?.scrollIntoView({ block: 'nearest' });
    };

    input.addEventListener('input', () => {
      this.activeIdx = 0;
      renderList();
    });

    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        this.close();
        onClose?.();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (this.filtered.length > 0) {
          this.activeIdx = (this.activeIdx + 1) % this.filtered.length;
          renderList();
        }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (this.filtered.length > 0) {
          this.activeIdx = (this.activeIdx - 1 + this.filtered.length) % this.filtered.length;
          renderList();
        }
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const item = this.filtered[this.activeIdx];
        this.close();
        item?.action();
        onClose?.();
      }
    });

    backdrop.addEventListener('mousedown', (e) => {
      if (e.target === backdrop) {
        this.close();
        onClose?.();
      }
    });

    document.body.appendChild(backdrop);
    this.backdrop = backdrop;
    renderList();
    requestAnimationFrame(() => input.focus());
  }

  isOpen(): boolean {
    return this.backdrop !== null;
  }

  close(): void {
    if (this.backdrop) {
      this.backdrop.remove();
      this.backdrop = null;
    }
  }
}
