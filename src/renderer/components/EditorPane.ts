import { EditorState, Compartment, StateEffect, StateField, RangeSetBuilder } from '@codemirror/state';
import { Decoration, DecorationSet, EditorView, keymap, placeholder, ViewUpdate } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { markdown } from '@codemirror/lang-markdown';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags } from '@lezer/highlight';
import { GraphNodeData } from '../../shared/types';
import { icons } from '../utils/icons';
import { I18nManager } from '../utils/i18n';
import { formatBinding, KeymapManager } from '../utils/keymap';
import { renderMarkdown } from './MarkdownRender';

const obsidianHighlight = HighlightStyle.define([
  { tag: tags.heading1, color: 'var(--text-bright)', fontWeight: '700', fontSize: '1.38em' },
  { tag: tags.heading2, color: 'var(--text-bright)', fontWeight: '700', fontSize: '1.2em' },
  { tag: tags.heading3, color: 'var(--text-bright)', fontWeight: '650', fontSize: '1.08em' },
  { tag: [tags.heading4, tags.heading5, tags.heading6], color: 'var(--text-bright)', fontWeight: '600' },
  { tag: tags.strong, color: 'var(--text-bright)', fontWeight: '700' },
  { tag: tags.emphasis, fontStyle: 'italic', color: 'var(--text-normal)' },
  { tag: tags.strikethrough, textDecoration: 'line-through', color: 'var(--text-faint)' },
  { tag: tags.link, color: 'var(--color-accent)', textDecoration: 'none' },
  { tag: tags.url, color: 'var(--color-accent)' },
  { tag: tags.monospace, fontFamily: 'var(--font-mono)', color: 'var(--color-accent)', fontSize: '0.9em' },
  { tag: tags.quote, color: 'var(--text-muted)', fontStyle: 'italic' },
  { tag: tags.processingInstruction, color: 'var(--text-faint)' },
  { tag: tags.meta, color: 'var(--text-faint)' },
  { tag: tags.contentSeparator, color: 'var(--border-strong)' },
  { tag: tags.list, color: 'var(--text-normal)' },
  { tag: tags.punctuation, color: 'var(--text-muted)' },
]);

interface SearchHighlightSpec {
  ranges: Array<{ from: number; to: number }>;
  activeIndex: number;
}

const setSearchHighlights = StateEffect.define<SearchHighlightSpec>();

const searchMatchMark = Decoration.mark({ class: 'cm-wool-match' });
const searchActiveMark = Decoration.mark({ class: 'cm-wool-match-active' });

const searchHighlightField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    for (const e of tr.effects) {
      if (e.is(setSearchHighlights)) {
        const builder = new RangeSetBuilder<Decoration>();
        const { ranges, activeIndex } = e.value;
        ranges.forEach((r, idx) => {
          if (r.to > r.from && r.to <= tr.state.doc.length) {
            builder.add(r.from, r.to, idx === activeIndex ? searchActiveMark : searchMatchMark);
          }
        });
        return builder.finish();
      }
    }
    return tr.docChanged ? deco.map(tr.changes) : deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  const cjk = (trimmed.match(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g) || []).length;
  const nonCjk = trimmed.replace(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g, ' ');
  const latinWords = nonCjk.split(/\s+/).filter((w) => /[A-Za-z0-9]/.test(w)).length;
  return cjk + latinWords;
}

export interface EditorCallbacks {
  onTitleLiveChange: (nodeId: string, newTitle: string) => void;
  onTitleCommit: (nodeId: string, newTitle: string) => void;
  onContentChange: (file: string, content: string) => void;
  onNavigateNode: (nodeId: string) => void;
  onCreateNote: () => void;
  onEscapeToGraph: () => void;
  onEnterNodeGroup: (nodeId: string) => void;
}

export class EditorPane {
  readonly el: HTMLElement;
  private cb: EditorCallbacks;
  private i18n: I18nManager;
  private keymap: KeymapManager;
  private headerEl: HTMLElement;
  private breadcrumbsEl: HTMLElement;
  private modeToggleBtn: HTMLButtonElement;
  private scrollEl: HTMLElement;
  private emptyEl: HTMLElement;
  private emptyTitleEl: HTMLElement;
  private emptyDescEl: HTMLElement;
  private emptyBtnEl: HTMLButtonElement;
  private innerEl: HTMLElement;
  private titleInput: HTMLInputElement;
  private childrenStrip: HTMLElement;
  private cmHost: HTMLElement;
  private previewEl: HTMLElement;
  private footerEl: HTMLElement;
  private wordCountEl: HTMLElement;
  private saveDot: HTMLElement;
  private saveText: HTMLElement;
  private groupBadgeEl: HTMLElement;
  private findBarEl: HTMLElement;
  private findInputEl: HTMLInputElement;
  private replaceInputEl: HTMLInputElement;
  private replaceRowEl: HTMLElement;
  private findCountEl: HTMLElement;
  private findCaseBtn: HTMLButtonElement;
  private findOpen = false;
  private findCaseSensitive = false;
  private findMatches: Array<{ from: number; to: number }> = [];
  private findActiveIdx = -1;

  private cmView: EditorView;
  private readOnlyComp = new Compartment();
  private currentNodeId: string | null = null;
  private currentFile: string | null = null;
  private currentContent = '';
  private previewMode = false;
  private suppressEditorEvent = false;
  private titleDirty = false;
  private lastCommittedTitle = '';
  private currentIsGroupIntro = false;
  private currentKind: GraphNodeData['kind'] = 'note';
  private currentSaveState: 'saving' | 'saved' = 'saved';
  private cleanupKeymap?: () => void;
  private cleanupI18n?: () => void;

  constructor(i18n: I18nManager, keymap: KeymapManager, cb: EditorCallbacks) {
    this.i18n = i18n;
    this.keymap = keymap;
    this.cb = cb;
    this.el = document.createElement('section');
    this.el.className = 'editor-pane';
    this.el.innerHTML = `
      <div class="editor-header">
        <div class="editor-breadcrumbs js-crumbs"></div>
        <div class="editor-header-tools">
          <span class="editor-group-badge js-group-badge" style="display:none"></span>
          <button class="pill-toggle js-mode-toggle">
            ${icons.eye(13)}
            <span class="js-mode-label">预览</span>
          </button>
        </div>
      </div>
      <div class="editor-find-bar js-find-bar" style="display:none">
        <div class="find-row">
          <span class="find-icon">${icons.search(13)}</span>
          <input class="find-input js-find-input" type="text" placeholder="查找文字…" spellcheck="false" />
          <span class="find-count js-find-count"></span>
          <button class="find-btn js-find-case" title="区分大小写">Aa</button>
          <button class="find-btn js-find-prev" title="上一个 (Shift+Enter)">${icons.chevronUp(13)}</button>
          <button class="find-btn js-find-next" title="下一个 (Enter)">${icons.chevronDown(13)}</button>
          <button class="find-btn js-find-toggle-replace" title="展开/收起替换">${icons.replace(12)}</button>
          <button class="find-btn js-find-close" title="关闭 (Esc)">${icons.close(12)}</button>
        </div>
        <div class="find-row find-replace-row js-replace-row" style="display:none">
          <span class="find-icon" style="opacity:0.55">${icons.replace(12)}</span>
          <input class="find-input js-replace-input" type="text" placeholder="替换为…" spellcheck="false" />
          <button class="find-action-btn js-replace-one">替换</button>
          <button class="find-action-btn js-replace-all">全部</button>
        </div>
      </div>
      <div class="editor-empty-state js-empty">
        <div class="editor-empty-icon">${icons.logo(52)}</div>
        <h3 class="js-empty-title">尚未选中节点</h3>
        <p class="js-empty-desc">在右侧关系谱图中单击任意节点即可在此写作；<br/>双击普通节点即可进入它的内部节点组。</p>
        <button class="btn btn-primary js-empty-new">${icons.plus(14)} 新建笔记</button>
      </div>
      <div class="editor-scroll js-scroll" style="display:none">
        <div class="editor-inner js-inner">
          <input class="editor-title-input js-title" type="text" placeholder="输入笔记标题…" spellcheck="false" />
          <div class="editor-children-strip js-children" style="display:none"></div>
          <div class="editor-cm-host js-cm"></div>
          <div class="md-preview js-preview" style="display:none"></div>
        </div>
      </div>
      <footer class="editor-footer js-footer">
        <span class="save-indicator">
          <span class="save-dot js-save-dot"></span>
          <span class="js-save-text">已自动保存</span>
        </span>
        <span class="js-words">0 字</span>
      </footer>
    `;

    this.headerEl = this.el.querySelector('.editor-header')!;
    this.breadcrumbsEl = this.el.querySelector('.js-crumbs')!;
    this.modeToggleBtn = this.el.querySelector('.js-mode-toggle')!;
    this.groupBadgeEl = this.el.querySelector('.js-group-badge')!;
    this.emptyEl = this.el.querySelector('.js-empty')!;
    this.emptyTitleEl = this.el.querySelector('.js-empty-title')!;
    this.emptyDescEl = this.el.querySelector('.js-empty-desc')!;
    this.emptyBtnEl = this.el.querySelector('.js-empty-new')!;
    this.scrollEl = this.el.querySelector('.js-scroll')!;
    this.innerEl = this.el.querySelector('.js-inner')!;
    this.titleInput = this.el.querySelector('.js-title')!;
    this.childrenStrip = this.el.querySelector('.js-children')!;
    this.cmHost = this.el.querySelector('.js-cm')!;
    this.previewEl = this.el.querySelector('.js-preview')!;
    this.footerEl = this.el.querySelector('.js-footer')!;
    this.wordCountEl = this.el.querySelector('.js-words')!;
    this.saveDot = this.el.querySelector('.js-save-dot')!;
    this.saveText = this.el.querySelector('.js-save-text')!;
    this.findBarEl = this.el.querySelector('.js-find-bar')!;
    this.findInputEl = this.el.querySelector('.js-find-input')!;
    this.replaceInputEl = this.el.querySelector('.js-replace-input')!;
    this.replaceRowEl = this.el.querySelector('.js-replace-row')!;
    this.findCountEl = this.el.querySelector('.js-find-count')!;
    this.findCaseBtn = this.el.querySelector('.js-find-case')!;

    // Wire in-note Find & Replace bar
    this.findInputEl.addEventListener('input', () => this.runFind(true));
    this.findInputEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.stepFind(e.shiftKey ? -1 : 1);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.closeFind();
      }
    });
    this.replaceInputEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.replaceCurrent();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.closeFind();
      }
    });
    this.findCaseBtn.addEventListener('click', () => {
      this.findCaseSensitive = !this.findCaseSensitive;
      this.findCaseBtn.classList.toggle('active', this.findCaseSensitive);
      this.runFind(true);
    });
    this.el.querySelector('.js-find-prev')!.addEventListener('click', () => this.stepFind(-1));
    this.el.querySelector('.js-find-next')!.addEventListener('click', () => this.stepFind(1));
    this.el.querySelector('.js-find-toggle-replace')!.addEventListener('click', () => {
      const open = this.replaceRowEl.style.display === 'none';
      this.replaceRowEl.style.display = open ? 'flex' : 'none';
      if (open) this.replaceInputEl.focus();
    });
    this.el.querySelector('.js-find-close')!.addEventListener('click', () => this.closeFind());
    this.el.querySelector('.js-replace-one')!.addEventListener('click', () => this.replaceCurrent());
    this.el.querySelector('.js-replace-all')!.addEventListener('click', () => this.replaceAll());

    this.refreshTexts();
    this.cleanupKeymap = this.keymap.onChange(() => this.refreshTexts());
    this.cleanupI18n = this.i18n.onChange(() => this.refreshTexts());

    this.cmView = new EditorView({
      state: this.createEditorState(''),
      parent: this.cmHost,
    });

    this.scrollEl.addEventListener('mousedown', (e) => {
      if (this.previewMode) return;
      if (e.target === this.scrollEl || e.target === this.innerEl) {
        e.preventDefault();
        this.cmView.focus();
      }
    });

    this.emptyBtnEl.addEventListener('click', () => {
      this.cb.onCreateNote();
      this.cb.onEscapeToGraph();
    });
    this.modeToggleBtn.addEventListener('mousedown', (e) => e.preventDefault());
    this.modeToggleBtn.addEventListener('click', () => this.togglePreview());
    this.modeToggleBtn.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      this.keymap.openRebindPopup(e.clientX, e.clientY, 'togglePreview', () => this.cb.onEscapeToGraph());
    });

    this.titleInput.addEventListener('input', () => {
      if (!this.currentNodeId) return;
      this.titleDirty = true;
      this.cb.onTitleLiveChange(this.currentNodeId, this.titleInput.value);
    });
    this.titleInput.addEventListener('blur', () => this.commitTitleIfDirty());
    this.titleInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.commitTitleIfDirty();
        if (this.previewMode) this.setPreviewMode(false);
        this.cmView.focus();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.commitTitleIfDirty();
        this.titleInput.blur();
        this.cb.onEscapeToGraph();
      }
    });

    this.previewEl.addEventListener('click', (e) => {
      const target = e.target as HTMLElement;
      const link = target.closest<HTMLAnchorElement>('a[data-external-link]');
      if (link) {
        e.preventDefault();
        const url = link.dataset.externalLink;
        if (url && url !== '#') window.woolAPI.openExternalUrl(url);
        return;
      }
      if (target instanceof HTMLInputElement && target.type === 'checkbox' && target.dataset.line) {
        const lineIdx = Number(target.dataset.line);
        const lines = this.currentContent.replace(/\r\n/g, '\n').split('\n');
        if (lineIdx >= 0 && lineIdx < lines.length) {
          lines[lineIdx] = target.checked
            ? lines[lineIdx].replace(/\[[ ]\]/, '[x]')
            : lines[lineIdx].replace(/\[[xX]\]/, '[ ]');
          const updated = lines.join('\n');
          this.currentContent = updated;
          this.updateDocInCodeMirror(updated);
          this.renderPreview();
          this.updateWordCount(updated);
          if (this.currentFile) this.cb.onContentChange(this.currentFile, updated);
        }
      }
    });

    this.headerEl.style.visibility = 'hidden';
    this.footerEl.style.visibility = 'hidden';
  }

  private refreshTexts(): void {
    const t = (k: string, v?: Record<string, string | number>) => this.i18n.t(k, v);
    const key = formatBinding(this.keymap.get('togglePreview'), t('keymap.unset'));
    this.modeToggleBtn.title = `${t('editor.previewTooltip')} (${key}) · ${t('title.rightClickRebind')}`;
    const lbl = this.modeToggleBtn.querySelector('.js-mode-label');
    if (lbl) lbl.textContent = this.previewMode ? t('editor.edit') : t('editor.preview');
    this.titleInput.placeholder = t('editor.titlePlaceholder');
    this.findInputEl.placeholder = t('editor.findPlaceholder');
    this.replaceInputEl.placeholder = t('editor.replacePlaceholder');
    this.findCaseBtn.title = t('editor.caseSensitive');
    this.el.querySelector('.js-find-prev')?.setAttribute('title', t('editor.prevMatch'));
    this.el.querySelector('.js-find-next')?.setAttribute('title', t('editor.nextMatch'));
    this.el.querySelector('.js-find-toggle-replace')?.setAttribute('title', t('editor.toggleReplace'));
    this.el.querySelector('.js-find-close')?.setAttribute('title', t('editor.close'));
    const rOne = this.el.querySelector('.js-replace-one');
    if (rOne) rOne.textContent = t('editor.replace');
    const rAll = this.el.querySelector('.js-replace-all');
    if (rAll) rAll.textContent = t('editor.replaceAll');
    this.emptyBtnEl.innerHTML = `${icons.plus(14)} ${t('editor.newNote')}`;
    this.saveText.textContent = this.currentSaveState === 'saving' ? t('editor.saving') : t('editor.saved');
    this.updateWordCount(this.currentContent);
    if (!this.currentNodeId) {
      this.emptyTitleEl.textContent = t('editor.emptyTitle');
      this.emptyDescEl.innerHTML = t('editor.emptyDesc');
    } else if (!this.currentFile) {
      this.emptyTitleEl.textContent = t('editor.relayTitle');
      this.emptyDescEl.innerHTML = t('editor.relayDesc');
    } else if (this.currentKind === 'world') {
      this.groupBadgeEl.textContent = this.currentIsGroupIntro ? t('editor.groupIntroBadge') : t('editor.worldBadge');
    }
    if (this.previewMode) this.renderPreview();
  }

  private wrapSelection(view: EditorView, prefix: string, suffix: string): boolean {
    const sel = view.state.selection.main;
    const text = view.state.sliceDoc(sel.from, sel.to);
    const replacement = `${prefix}${text}${suffix}`;
    view.dispatch({
      changes: { from: sel.from, to: sel.to, insert: replacement },
      selection: text.length
        ? { anchor: sel.from + prefix.length, head: sel.from + prefix.length + text.length }
        : { anchor: sel.from + prefix.length },
    });
    return true;
  }

  private createEditorState(doc: string): EditorState {
    return EditorState.create({
      doc,
      extensions: [
        history(),
        markdown(),
        syntaxHighlighting(obsidianHighlight),
        searchHighlightField,
        EditorView.lineWrapping,
        placeholder('开始写点什么… 支持 Markdown（# 标题、**加粗**、- [ ] 待办、`代码`）'),
        this.readOnlyComp.of(EditorState.readOnly.of(false)),
        keymap.of([
          { key: 'Mod-b', run: (v) => this.wrapSelection(v, '**', '**') },
          { key: 'Mod-i', run: (v) => this.wrapSelection(v, '*', '*') },
          { key: 'Mod-`', run: (v) => this.wrapSelection(v, '`', '`') },
          {
            key: 'Escape',
            run: (v) => {
              v.contentDOM.blur();
              this.cb.onEscapeToGraph();
              return true;
            },
          },
          indentWithTab,
          ...historyKeymap,
          ...defaultKeymap,
        ]),
        EditorView.updateListener.of((update: ViewUpdate) => {
          if (this.suppressEditorEvent) return;
          if (update.docChanged && this.currentFile) {
            const val = update.state.doc.toString();
            this.currentContent = val;
            this.updateWordCount(val);
            this.cb.onContentChange(this.currentFile, val);
          }
        }),
      ],
    });
  }

  private updateDocInCodeMirror(doc: string): void {
    this.suppressEditorEvent = true;
    this.cmView.setState(this.createEditorState(doc));
    this.suppressEditorEvent = false;
  }

  commitTitleIfDirty(): void {
    if (!this.currentNodeId || !this.titleDirty) return;
    this.titleDirty = false;
    const trimmed = this.titleInput.value.trim() || '未命名笔记';
    this.titleInput.value = trimmed;
    if (trimmed !== this.lastCommittedTitle) {
      this.lastCommittedTitle = trimmed;
      this.cb.onTitleCommit(this.currentNodeId, trimmed);
    }
  }

  getActiveNodeId(): string | null {
    return this.currentNodeId;
  }

  getActiveFile(): string | null {
    return this.currentFile;
  }

  getCurrentContent(): string {
    return this.currentContent;
  }

  showEmpty(): void {
    this.commitTitleIfDirty();
    this.currentNodeId = null;
    this.currentFile = null;
    this.currentContent = '';
    this.headerEl.style.visibility = 'hidden';
    this.scrollEl.style.display = 'none';
    this.emptyEl.style.display = 'flex';
    this.emptyTitleEl.textContent = this.i18n.t('editor.emptyTitle');
    this.emptyDescEl.innerHTML = this.i18n.t('editor.emptyDesc');
    this.emptyBtnEl.style.display = 'inline-flex';
    this.footerEl.style.visibility = 'hidden';
    this.closeFind(false);
  }

  showRelay(nodeId: string): void {
    this.commitTitleIfDirty();
    this.currentNodeId = nodeId;
    this.currentFile = null;
    this.currentKind = 'relay';
    this.currentContent = '';
    this.headerEl.style.visibility = 'hidden';
    this.scrollEl.style.display = 'none';
    this.emptyEl.style.display = 'flex';
    this.emptyTitleEl.textContent = this.i18n.t('editor.relayTitle');
    this.emptyDescEl.innerHTML = this.i18n.t('editor.relayDesc');
    this.emptyBtnEl.style.display = 'none';
    this.footerEl.style.visibility = 'hidden';
    this.closeFind(false);
  }

  loadNode(
    node: GraphNodeData,
    content: string,
    parentChain: GraphNodeData[],
    children: GraphNodeData[],
    isGroupIntro: boolean
  ): void {
    if (!node.file) {
      this.showRelay(node.id);
      return;
    }
    if (this.currentNodeId && this.currentNodeId !== node.id) {
      this.commitTitleIfDirty();
    }
    this.currentNodeId = node.id;
    this.currentFile = node.file;
    this.currentKind = node.kind;
    this.currentIsGroupIntro = isGroupIntro;
    this.currentContent = content;
    this.lastCommittedTitle = node.title;
    this.titleDirty = false;

    this.headerEl.style.visibility = 'visible';
    this.footerEl.style.visibility = 'visible';
    this.emptyEl.style.display = 'none';
    this.scrollEl.style.display = 'block';

    if (node.kind === 'world') {
      this.groupBadgeEl.style.display = 'inline-flex';
      this.groupBadgeEl.textContent = isGroupIntro ? this.i18n.t('editor.groupIntroBadge') : this.i18n.t('editor.worldBadge');
    } else {
      this.groupBadgeEl.style.display = 'none';
    }

    this.titleInput.value = node.title;
    this.updateDocInCodeMirror(content);
    this.updateWordCount(content);
    this.updateRelations(node, parentChain, children);
    if (this.previewMode) {
      this.renderPreview();
    }
    this.scrollEl.scrollTop = 0;
    if (this.findOpen) this.runFind(true);
  }

  syncFileAndTitleExternally(nodeId: string, newFile: string, newTitle: string): void {
    if (this.currentNodeId === nodeId) {
      this.currentFile = newFile;
      if (document.activeElement !== this.titleInput) {
        this.titleInput.value = newTitle;
        this.lastCommittedTitle = newTitle;
        this.titleDirty = false;
      }
    }
  }

  updateRelations(node: GraphNodeData, parentChain: GraphNodeData[], children: GraphNodeData[]): void {
    if (this.currentNodeId !== node.id || node.kind === 'relay') return;
    const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

    const trail = parentChain.slice(-3);
    const parts: string[] = [];
    if (parentChain.length > 3) {
      parts.push(`<span class="crumb-sep">…</span><span class="crumb-sep">${icons.chevronRight(12)}</span>`);
    }
    for (const p of trail) {
      const label = p.kind === 'relay' ? '中转' : p.title || '未命名';
      parts.push(
        `<button class="crumb-btn" data-nav="${p.id}" title="跳转到父级：${esc(label)}">
          <span class="crumb-dot" style="background:${p.color}"></span>
          <span>${esc(label)}</span>
        </button>
        <span class="crumb-sep">${icons.chevronRight(12)}</span>`
      );
    }
    parts.push(`<span class="crumb-current">${esc(node.title || '未命名笔记')}</span>`);
    this.breadcrumbsEl.innerHTML = parts.join('');
    this.breadcrumbsEl.querySelectorAll<HTMLButtonElement>('[data-nav]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.nav;
        if (id) {
          this.cb.onNavigateNode(id);
          this.cb.onEscapeToGraph();
        }
      });
    });

    if (children.length > 0) {
      this.childrenStrip.style.display = 'flex';
      this.childrenStrip.innerHTML =
        children
          .slice(0, 12)
          .map((c) => {
            const label = c.kind === 'relay' ? '◇ 中转' : c.title || '未命名';
            return `<button class="child-chip" data-nav="${c.id}" title="跳转到子节点">
              <span class="crumb-dot" style="background:${c.color}"></span>
              <span>${esc(label)}</span>
            </button>`;
          })
          .join('') +
        (children.length > 12 ? `<span class="child-chip" style="cursor:default">+${children.length - 12}</span>` : '');
      this.childrenStrip.querySelectorAll<HTMLButtonElement>('[data-nav]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.dataset.nav;
          if (id) {
            this.cb.onNavigateNode(id);
            this.cb.onEscapeToGraph();
          }
        });
      });
    } else {
      this.childrenStrip.style.display = 'none';
      this.childrenStrip.innerHTML = '';
    }
  }

  togglePreview(): void {
    this.setPreviewMode(!this.previewMode);
  }

  setPreviewMode(preview: boolean): void {
    this.previewMode = preview;
    if (preview) {
      this.modeToggleBtn.classList.add('active');
      this.modeToggleBtn.innerHTML = `${icons.edit(13)}<span class="js-mode-label">${this.i18n.t('editor.edit')}</span>`;
      this.cmHost.style.display = 'none';
      this.previewEl.style.display = 'block';
      this.renderPreview();
    } else {
      this.modeToggleBtn.classList.remove('active');
      this.modeToggleBtn.innerHTML = `${icons.eye(13)}<span class="js-mode-label">${this.i18n.t('editor.preview')}</span>`;
      this.previewEl.style.display = 'none';
      this.cmHost.style.display = 'block';
    }
    if (this.findOpen) this.runFind(false);
  }

  private renderPreview(): void {
    if (!this.currentContent.trim()) {
      const k = formatBinding(this.keymap.get('togglePreview'), this.i18n.t('keymap.unset'));
      this.previewEl.innerHTML = `<p style="color:var(--text-faint)">${this.i18n.t('editor.emptyPreview', { key: k })}</p>`;
      return;
    }
    this.previewEl.innerHTML = renderMarkdown(this.currentContent);
  }

  setSaveStatus(state: 'saving' | 'saved'): void {
    this.currentSaveState = state;
    if (state === 'saving') {
      this.saveDot.classList.add('saving');
      this.saveText.textContent = this.i18n.t('editor.saving');
    } else {
      this.saveDot.classList.remove('saving');
      this.saveText.textContent = this.i18n.t('editor.saved');
    }
  }

  private updateWordCount(text: string): void {
    this.wordCountEl.textContent = this.i18n.t('editor.words', { n: countWords(text) });
  }

  // ==================== IN-NOTE FIND & REPLACE (Ctrl+F in Editor!) ====================
  openFind(): void {
    if (!this.currentFile) return;
    this.findOpen = true;
    this.findBarEl.style.display = 'flex';
    // Pre-fill selected text from CodeMirror if concise
    if (!this.previewMode) {
      const sel = this.cmView.state.selection.main;
      if (sel.to > sel.from && sel.to - sel.from <= 80) {
        const picked = this.cmView.state.sliceDoc(sel.from, sel.to);
        if (!picked.includes('\n')) this.findInputEl.value = picked;
      }
    }
    requestAnimationFrame(() => {
      this.findInputEl.focus();
      this.findInputEl.select();
      this.runFind(true);
    });
  }

  closeFind(refocusEditor = true): void {
    if (!this.findOpen) return;
    this.findOpen = false;
    this.findBarEl.style.display = 'none';
    this.findMatches = [];
    this.findActiveIdx = -1;
    this.findCountEl.textContent = '';
    this.cmView.dispatch({ effects: setSearchHighlights.of({ ranges: [], activeIndex: -1 }) });
    if (this.previewMode) this.renderPreview();
    if (refocusEditor && this.currentFile && !this.previewMode) {
      this.cmView.focus();
    }
  }

  private runFind(resetToFirst: boolean): void {
    const query = this.findInputEl.value;
    this.findMatches = [];
    if (!query) {
      this.findActiveIdx = -1;
      this.findCountEl.textContent = '';
      this.cmView.dispatch({ effects: setSearchHighlights.of({ ranges: [], activeIndex: -1 }) });
      if (this.previewMode) this.renderPreview();
      return;
    }

    if (this.previewMode) {
      this.renderPreview();
      this.highlightPreviewMatches(query, resetToFirst);
      return;
    }

    const doc = this.cmView.state.doc.toString();
    const hay = this.findCaseSensitive ? doc : doc.toLowerCase();
    const needle = this.findCaseSensitive ? query : query.toLowerCase();
    let idx = 0;
    while (idx <= hay.length - needle.length) {
      const found = hay.indexOf(needle, idx);
      if (found === -1) break;
      this.findMatches.push({ from: found, to: found + query.length });
      idx = found + Math.max(1, query.length);
    }

    if (this.findMatches.length === 0) {
      this.findActiveIdx = -1;
      this.findCountEl.textContent = '0 / 0';
    } else {
      if (resetToFirst || this.findActiveIdx < 0 || this.findActiveIdx >= this.findMatches.length) {
        this.findActiveIdx = 0;
      }
      this.findCountEl.textContent = `${this.findActiveIdx + 1} / ${this.findMatches.length}`;
      this.scrollToActiveEditMatch();
    }
    this.cmView.dispatch({
      effects: setSearchHighlights.of({ ranges: this.findMatches, activeIndex: this.findActiveIdx }),
    });
  }

  private stepFind(delta: number): void {
    if (this.findMatches.length === 0) {
      this.runFind(true);
      return;
    }
    this.findActiveIdx = (this.findActiveIdx + delta + this.findMatches.length) % this.findMatches.length;
    this.findCountEl.textContent = `${this.findActiveIdx + 1} / ${this.findMatches.length}`;
    if (this.previewMode) {
      const marks = this.previewEl.querySelectorAll<HTMLElement>('mark.preview-find-match');
      marks.forEach((m, i) => m.classList.toggle('active', i === this.findActiveIdx));
      marks[this.findActiveIdx]?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    } else {
      this.cmView.dispatch({
        effects: setSearchHighlights.of({ ranges: this.findMatches, activeIndex: this.findActiveIdx }),
      });
      this.scrollToActiveEditMatch();
    }
  }

  private scrollToActiveEditMatch(): void {
    const m = this.findMatches[this.findActiveIdx];
    if (!m) return;
    this.cmView.dispatch({
      effects: EditorView.scrollIntoView(m.from, { y: 'center' }),
    });
  }

  private highlightPreviewMatches(query: string, resetToFirst: boolean): void {
    const needle = this.findCaseSensitive ? query : query.toLowerCase();
    const walker = document.createTreeWalker(this.previewEl, NodeFilter.SHOW_TEXT);
    const textNodes: Text[] = [];
    let cur = walker.nextNode();
    while (cur) {
      textNodes.push(cur as Text);
      cur = walker.nextNode();
    }
    const foundEls: HTMLElement[] = [];
    for (const tn of textNodes) {
      const raw = tn.nodeValue || '';
      const hay = this.findCaseSensitive ? raw : raw.toLowerCase();
      if (!hay.includes(needle)) continue;
      const frag = document.createDocumentFragment();
      let pos = 0;
      while (pos <= hay.length - needle.length) {
        const hit = hay.indexOf(needle, pos);
        if (hit === -1) break;
        if (hit > pos) frag.appendChild(document.createTextNode(raw.slice(pos, hit)));
        const mk = document.createElement('mark');
        mk.className = 'preview-find-match';
        mk.textContent = raw.slice(hit, hit + query.length);
        frag.appendChild(mk);
        foundEls.push(mk);
        pos = hit + Math.max(1, query.length);
      }
      if (pos < raw.length) frag.appendChild(document.createTextNode(raw.slice(pos)));
      tn.parentNode?.replaceChild(frag, tn);
    }
    this.findMatches = foundEls.map((_, i) => ({ from: i, to: i + 1 }));
    if (foundEls.length === 0) {
      this.findActiveIdx = -1;
      this.findCountEl.textContent = '0 / 0';
    } else {
      if (resetToFirst || this.findActiveIdx < 0 || this.findActiveIdx >= foundEls.length) this.findActiveIdx = 0;
      foundEls[this.findActiveIdx].classList.add('active');
      foundEls[this.findActiveIdx].scrollIntoView({ block: 'center', behavior: 'smooth' });
      this.findCountEl.textContent = `${this.findActiveIdx + 1} / ${foundEls.length}`;
    }
  }

  private replaceCurrent(): void {
    if (this.previewMode || !this.currentFile || this.findMatches.length === 0 || this.findActiveIdx < 0) return;
    const m = this.findMatches[this.findActiveIdx];
    const rep = this.replaceInputEl.value;
    this.cmView.dispatch({ changes: { from: m.from, to: m.to, insert: rep } });
    this.runFind(false);
  }

  private replaceAll(): void {
    if (this.previewMode || !this.currentFile || this.findMatches.length === 0) return;
    const rep = this.replaceInputEl.value;
    const changes = this.findMatches.map((m) => ({ from: m.from, to: m.to, insert: rep }));
    this.cmView.dispatch({ changes });
    this.runFind(true);
  }

  hasActiveNote(): boolean {
    return this.currentFile !== null;
  }

  containsElement(target: Element | null): boolean {
    return !!target && this.el.contains(target);
  }

  isFocused(): boolean {
    const active = document.activeElement;
    return (
      !!active &&
      this.el.contains(active) &&
      (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || (active as HTMLElement).isContentEditable)
    );
  }

  destroy(): void {
    this.cleanupKeymap?.();
    this.cleanupI18n?.();
    this.cmView.destroy();
  }
}
