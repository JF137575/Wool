import {
  CameraState,
  DEFAULT_PHYSICS,
  GraphData,
  GraphNodeData,
  GraphSpace,
  KeyActionId,
  NODE_COLORS,
  NodeShape,
  PhysicsConfig,
} from '../../shared/types';
import { icons } from '../utils/icons';
import { I18nManager } from '../utils/i18n';
import { formatBinding, KeymapManager } from '../utils/keymap';
import { ContextMenu, ContextMenuEntry } from './ContextMenu';

interface RuntimeNode extends GraphNodeData {
  vx: number;
  vy: number;
  gx: number;
  gy: number;
  animR: number;
  animW: number;
  animH: number;
  spawnGlow: number;
  returnTarget?: { x: number; y: number };
}

interface EdgePulse {
  fromId: string;
  toId: string;
  t: number;
}

interface SpaceSnapshot {
  nodes: Record<string, GraphNodeData>;
  selectedIds: string[];
  deletedFiles?: Array<{ file: string; content: string }>;
}

interface GraphClipboardEntry {
  node: GraphNodeData;
  fileContents: Record<string, string>;
}

interface KnifeHit {
  parentId: string;
  childId: string;
  x: number;
  y: number;
}

export interface SearchNodeEntry {
  nodeId: string;
  title: string;
  color: string;
  kindLabel: string;
  groupPath: string[];   // Parent group node IDs from root to containing space
  pathLabel: string;     // Human breadcrumb string like "世界中心 / 项目规划"
}

export interface GraphCallbacks {
  onSelectionChange: (selectedIds: string[], primaryId: string | null, isSubgroupWorld: boolean) => void;
  onCreateNoteFile: (title?: string) => Promise<{ file: string; title: string } | null>;
  onReadNoteContent: (file: string) => Promise<string>;
  onCreateNoteWithContent: (title: string, content: string) => Promise<{ file: string; title: string } | null>;
  onDeleteFiles: (files: string[]) => Promise<Array<{ file: string; content: string }>>;
  onRestoreFiles: (files: Array<{ file: string; content: string }>) => Promise<void>;
  onRenameCommit: (nodeId: string, newTitle: string) => void;
  onGraphDirty: () => void;
  onRelationsChanged: () => void;
  onToast: (message: string, actionLabel?: string, onAction?: () => void) => void;
  onShowToolbarChange: (show: boolean) => void;
  onOpenSettings: () => void;
  onRequestExitVault: () => void;
  shouldIgnoreShortcuts: () => boolean;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function deepClone<T>(obj: T): T {
  return JSON.parse(JSON.stringify(obj)) as T;
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  const num = parseInt(clean.length === 3 ? clean.replace(/(.)/g, '$1$1') : clean, 16);
  return `rgba(${(num >> 16) & 255}, ${(num >> 8) & 255}, ${num & 255}, ${alpha})`;
}

function mixWithWhite(hex: string, factor: number): string {
  const clean = hex.replace('#', '');
  const num = parseInt(clean.length === 3 ? clean.replace(/(.)/g, '$1$1') : clean, 16);
  const r = Math.round(((num >> 16) & 255) + (255 - ((num >> 16) & 255)) * factor);
  const g = Math.round(((num >> 8) & 255) + (255 - ((num >> 8) & 255)) * factor);
  const b = Math.round((num & 255) + (255 - (num & 255)) * factor);
  return `rgb(${r}, ${g}, ${b})`;
}

function mixWithBlack(hex: string, factor: number): string {
  const clean = hex.replace('#', '');
  const num = parseInt(clean.length === 3 ? clean.replace(/(.)/g, '$1$1') : clean, 16);
  return `rgb(${Math.round(((num >> 16) & 255) * (1 - factor))}, ${Math.round(((num >> 8) & 255) * (1 - factor))}, ${Math.round((num & 255) * (1 - factor))})`;
}

function getCssVar(name: string, fallback: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

function collectFilesFromSubtree(node: GraphNodeData, out: Set<string>): void {
  if (node.kind !== 'relay' && node.file) out.add(node.file);
  if (node.childGraph) {
    for (const child of Object.values(node.childGraph.nodes)) {
      if (child.kind === 'world') continue; // Mirrors owner node's file, already added!
      collectFilesFromSubtree(child, out);
    }
  }
}

function segmentIntersection(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number
): { x: number; y: number } | null {
  const rx = bx - ax;
  const ry = by - ay;
  const sx = dx - cx;
  const sy = dy - cy;
  const denom = rx * sy - ry * sx;
  if (Math.abs(denom) < 1e-8) return null;
  const t = ((cx - ax) * sy - (cy - ay) * sx) / denom;
  const u = ((cx - ax) * ry - (cy - ay) * rx) / denom;
  if (t >= 0 && t <= 1 && u >= 0 && u <= 1) {
    return { x: ax + t * rx, y: ay + t * ry };
  }
  return null;
}

export class GraphEngine {
  readonly el: HTMLElement;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private tooltipEl: HTMLElement;
  private modePillEl: HTMLElement;
  private groupBarEl: HTMLElement;
  private topBarEl: HTMLElement;
  private zoomBadgeEl: HTMLElement;
  private pauseBtnEl: HTMLButtonElement;
  private contextMenu = new ContextMenu();
  private i18n: I18nManager;
  private keymap: KeymapManager;
  private cb: GraphCallbacks;

  // Master nested graph tree + current active subgroup path
  private fullGraph: GraphData = {
    version: 2,
    physics: { ...DEFAULT_PHYSICS },
    root: { camera: { x: 0, y: 0, zoom: 1 }, nodes: {} },
  };
  private groupPath: string[] = []; // IDs of entered note nodes from root down

  // Active space runtime state
  private nodes = new Map<string, RuntimeNode>();
  private selectedIds = new Set<string>();
  private primarySelectedId: string | null = null;
  private hoveredNodeId: string | null = null;
  private hoveredEdge: { parentId: string; childId: string } | null = null;

  private physics: PhysicsConfig = { ...DEFAULT_PHYSICS };
  private camera: CameraState = { x: 0, y: 0, zoom: 1 };
  private targetCamera: CameraState = { x: 0, y: 0, zoom: 1 };

  private width = 600;
  private height = 600;
  private dpr = Math.min(window.devicePixelRatio || 1, 2);
  private rafId = 0;
  private lastTime = 0;
  private resizeObserver: ResizeObserver;
  private pulses: EdgePulse[] = [];
  private showToolbar = true;

  private themeColors = {
    bg: '#19191b',
    dot: 'rgba(255,255,255,0.045)',
    edge: 'rgba(255,255,255,0.16)',
    edgeMuted: 'rgba(255,255,255,0.06)',
    rectFill: '#26262b',
    rectStroke: 'rgba(255,255,255,0.16)',
    textBright: '#f2f2f5',
    textNormal: '#dadada',
    textMuted: '#9a9aa6',
    accent: '#8e75f5',
    danger: '#fb464c',
    axisX: '#e06c75',
    axisY: '#56b881',
    isDark: true,
  };

  // Pointer & Blender modal state
  private pointerScreen = { x: 0, y: 0 };
  private pointerWorld = { x: 0, y: 0 };
  private spacePressed = false;
  private isPanning = false;
  private panButton = -1;
  private panStart = { sx: 0, sy: 0, cx: 0, cy: 0 };
  private isZoomDragging = false;
  private zoomDragStart = { sy: 0, zoom: 1, anchorWorldX: 0, anchorWorldY: 0, anchorSX: 0, anchorSY: 0 };

  private wirePending: {
    nodeId: string;
    startSX: number;
    startSY: number;
    shiftKey: boolean;
    modeHint: 'grab' | 'wire';
    dragging: boolean;
    targetNodeId: string | null;
    isValidTarget: boolean;
  } | null = null;

  private boxSelect: {
    startSX: number;
    startSY: number;
    currSX: number;
    currSY: number;
    shiftKey: boolean;
    active: boolean;
  } | null = null;

  private grabState: {
    nodeIds: string[];
    startMouseWorld: { x: number; y: number };
    lastMouseWorld: { x: number; y: number };
    accumDx: number;
    accumDy: number;
    origins: Map<string, { x: number; y: number }>;
    axisLock: 'none' | 'x' | 'y';
    isDirectDrag?: boolean;   // True when started by pressing & dragging center of a large node (confirms on mouseup!)
    skipUndoOnConfirm?: boolean; // True right after Shift+D so a single Ctrl+Z undoes duplicate + placement
    shiftFineArmed: boolean;  // Prevents Shift+D's still-held Shift from sticking into fine-precision mode!
  } | null = null;

  private knifeState: {
    mode: 'cut' | 'reroute';
    points: Array<{ x: number; y: number }>;
    hits: KnifeHit[];
  } | null = null;
  private suppressContextMenuUntil = 0;
  private boxSelectModal = false;
  private clipboard: GraphClipboardEntry[] = [];
  private duplicating = false;
  private modifiers = { ctrl: false, shift: false, alt: false };

  // Blender 'S' scale mode for large spheres & rounded rectangles!
  private scaleState: {
    nodeIds: string[];
    centerWorld: { x: number; y: number };
    startDist: number;
    originScales: Map<string, number>;
    currentFactor: number;
    shiftSnapArmed: boolean;
  } | null = null;

  private rotateState: {
    mode: 'orbit' | 'self';
    pivot: { x: number; y: number };
    startMouseAngle: number;
    currentDelta: number;
    nodeIds: string[];
    origins: Map<string, { x: number; y: number; angle: number }>;
    shiftSnapArmed: boolean;
  } | null = null;

  private hoverZone: 'none' | 'center' | 'rim' = 'none';

  private renameInputEl: HTMLInputElement | null = null;

  // Per-space Undo/Redo stacks keyed by groupPath.join('/')
  private undoByPath = new Map<string, SpaceSnapshot[]>();
  private redoByPath = new Map<string, SpaceSnapshot[]>();
  private readonly MAX_UNDO = 60;

  private onKeyDownBound: (e: KeyboardEvent) => void;
  private onKeyUpBound: (e: KeyboardEvent) => void;
  private onWindowPointerMoveBound: (e: PointerEvent) => void;
  private onWindowPointerUpBound: (e: PointerEvent) => void;
  private cleanupKeymap?: () => void;
  private cleanupI18n?: () => void;

  constructor(showToolbar: boolean, i18n: I18nManager, keymap: KeymapManager, cb: GraphCallbacks) {
    this.showToolbar = showToolbar;
    this.i18n = i18n;
    this.keymap = keymap;
    this.cb = cb;
    this.el = document.createElement('section');
    this.el.className = 'graph-pane';
    this.el.innerHTML = `
      <canvas class="graph-canvas" tabindex="0"></canvas>
      <div class="graph-group-bar js-group-bar hidden"></div>
      <div class="graph-mode-pill js-mode-pill"></div>
      <div class="graph-top-bar js-top-bar${showToolbar ? '' : ' hidden'}">
        <button class="icon-btn js-new" data-action="newNote">${icons.plus(15)}</button>
        <button class="icon-btn js-new-relay" data-action="newRelay">${icons.relay(14)}</button>
        <span class="toolbar-sep"></span>
        <button class="icon-btn js-frame" data-action="frame">${icons.crosshair(14)}</button>
        <button class="icon-btn js-pause" data-action="togglePhysics">${icons.pause(13)}</button>
        <span class="toolbar-sep"></span>
        <button class="icon-btn js-settings-btn">${icons.settings(14)}</button>
      </div>
      <button class="graph-zoom-badge js-zoom">100%</button>
      <div class="graph-tooltip js-tooltip"></div>
    `;

    this.canvas = this.el.querySelector('.graph-canvas')!;
    this.ctx = this.canvas.getContext('2d')!;
    this.tooltipEl = this.el.querySelector('.js-tooltip')!;
    this.modePillEl = this.el.querySelector('.js-mode-pill')!;
    this.groupBarEl = this.el.querySelector('.js-group-bar')!;
    this.topBarEl = this.el.querySelector('.js-top-bar')!;
    this.zoomBadgeEl = this.el.querySelector('.js-zoom')!;
    this.pauseBtnEl = this.el.querySelector('.js-pause')!;

    this.refreshThemeColors();
    this.updatePauseBtn();
    this.updateToolbarTooltips();
    this.bindUIEvents();

    this.cleanupKeymap = this.keymap.onChange(() => this.updateToolbarTooltips());
    this.cleanupI18n = this.i18n.onChange(() => {
      this.updateToolbarTooltips();
      this.renderGroupBar();
      this.updateModePill();
    });

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(this.el);

    this.onKeyDownBound = (e) => this.handleKeyDown(e);
    this.onKeyUpBound = (e) => this.handleKeyUp(e);
    this.onWindowPointerMoveBound = (e) => this.handlePointerMove(e);
    this.onWindowPointerUpBound = (e) => this.handlePointerUp(e);

    window.addEventListener('keydown', this.onKeyDownBound);
    window.addEventListener('keyup', this.onKeyUpBound);
    window.addEventListener('pointermove', this.onWindowPointerMoveBound);
    window.addEventListener('pointerup', this.onWindowPointerUpBound);

    this.lastTime = performance.now();
    this.handleResize();
    this.loop(this.lastTime);
  }

  private getPathKey(): string {
    return this.groupPath.join('/');
  }

  private getUndoStack(): SpaceSnapshot[] {
    const k = this.getPathKey();
    let s = this.undoByPath.get(k);
    if (!s) {
      s = [];
      this.undoByPath.set(k, s);
    }
    return s;
  }

  private getRedoStack(): SpaceSnapshot[] {
    const k = this.getPathKey();
    let s = this.redoByPath.get(k);
    if (!s) {
      s = [];
      this.redoByPath.set(k, s);
    }
    return s;
  }

  refreshThemeColors(): void {
    const isDark = document.documentElement.dataset.theme !== 'light';
    this.themeColors = {
      bg: getCssVar('--bg-graph', isDark ? '#19191b' : '#f5f5f7'),
      dot: getCssVar('--graph-grid-dot', isDark ? 'rgba(255,255,255,0.045)' : 'rgba(0,0,0,0.065)'),
      edge: getCssVar('--edge-default', isDark ? 'rgba(255,255,255,0.16)' : 'rgba(0,0,0,0.16)'),
      edgeMuted: getCssVar('--edge-muted', isDark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.055)'),
      rectFill: getCssVar('--node-rect-fill', isDark ? '#26262b' : '#ffffff'),
      rectStroke: getCssVar('--node-rect-stroke', isDark ? 'rgba(255,255,255,0.16)' : 'rgba(0,0,0,0.14)'),
      textBright: getCssVar('--text-bright', isDark ? '#f2f2f5' : '#121216'),
      textNormal: getCssVar('--text-normal', isDark ? '#dadada' : '#222226'),
      textMuted: getCssVar('--text-muted', isDark ? '#9a9aa6' : '#5d5d69'),
      accent: getCssVar('--color-accent', '#8e75f5'),
      danger: getCssVar('--color-danger', '#fb464c'),
      axisX: getCssVar('--color-axis-x', '#e06c75'),
      axisY: getCssVar('--color-axis-y', '#56b881'),
      isDark,
    };
  }

  private updateToolbarTooltips(): void {
    const t = (k: string) => this.i18n.t(k);
    const unset = t('keymap.unset');
    const setTip = (sel: string, actionId: KeyActionId, label: string) => {
      const btn = this.el.querySelector<HTMLElement>(sel);
      if (!btn) return;
      const b = formatBinding(this.keymap.get(actionId), unset);
      btn.title = `${label} (${b}) · ${t('title.rightClickRebind')}`;
    };
    setTip('.js-new', 'newNote', t('graph.newNote'));
    setTip('.js-new-relay', 'newRelay', t('graph.newRelay'));
    setTip('.js-frame', 'frame', t('graph.frame'));
    setTip('.js-pause', 'togglePhysics', this.physics.paused ? t('graph.resume') : t('graph.pause'));
    const sBtn = this.el.querySelector<HTMLElement>('.js-settings-btn');
    if (sBtn) sBtn.title = t('graph.settings');
    this.zoomBadgeEl.title = t('graph.zoomReset');
  }

  getPhysics(): PhysicsConfig {
    return { ...this.physics };
  }

  updatePhysics(patch: Partial<PhysicsConfig>): void {
    this.physics = { ...this.physics, ...patch };
    this.updatePauseBtn();
    this.cb.onGraphDirty();
  }

  resetPhysics(): void {
    this.physics = { ...DEFAULT_PHYSICS, paused: this.physics.paused };
    this.updatePauseBtn();
    this.cb.onGraphDirty();
  }

  private bindUIEvents(): void {
    // Keep keyboard focus strictly inside graph canvas when clicking toolbar buttons!
    this.topBarEl.querySelectorAll<HTMLButtonElement>('button').forEach((btn) => {
      btn.addEventListener('mousedown', (e) => e.preventDefault());
      const actionId = btn.dataset.action as KeyActionId | undefined;
      if (actionId) {
        btn.addEventListener('contextmenu', (e) => {
          e.preventDefault();
          e.stopPropagation();
          this.keymap.openRebindPopup(e.clientX, e.clientY, actionId, (msg) => {
            if (msg) this.cb.onToast(msg);
            this.focusCanvas();
          });
        });
      }
    });

    this.zoomBadgeEl.addEventListener('mousedown', (e) => e.preventDefault());
    this.zoomBadgeEl.addEventListener('click', () => {
      this.targetCamera.zoom = 1;
      this.focusCanvas();
    });

    this.el.querySelector('.js-new')!.addEventListener('click', () => {
      this.spawnNoteNearActive();
      this.focusCanvas();
    });

    this.el.querySelector('.js-new-relay')!.addEventListener('click', () => {
      this.spawnRelayNearActive();
      this.focusCanvas();
    });

    this.el.querySelector('.js-frame')!.addEventListener('click', () => {
      this.frameSelectedOrAll();
      this.focusCanvas();
    });

    this.pauseBtnEl.addEventListener('click', () => {
      this.togglePhysicsPause();
      this.focusCanvas();
    });

    this.el.querySelector('.js-settings-btn')!.addEventListener('click', () => {
      this.cb.onOpenSettings();
    });

    this.canvas.addEventListener('pointerdown', (e) => this.handlePointerDown(e));
    this.canvas.addEventListener('wheel', (e) => this.handleWheel(e), { passive: false });
    this.canvas.addEventListener('contextmenu', (e) => this.handleContextMenu(e));
    this.canvas.addEventListener('dblclick', (e) => this.handleDoubleClick(e));
    this.canvas.addEventListener('auxclick', (e) => {
      if (e.button === 1) e.preventDefault();
    });
    this.canvas.addEventListener('pointerleave', () => {
      if (!this.wirePending?.dragging && !this.grabState && !this.scaleState) {
        this.hoveredNodeId = null;
        this.hoveredEdge = null;
        this.tooltipEl.classList.remove('visible');
      }
    });
  }

  private syncPhysicsUI(): void {
    this.updatePauseBtn();
  }

  private updatePauseBtn(): void {
    this.pauseBtnEl.classList.toggle('active', this.physics.paused);
    this.pauseBtnEl.innerHTML = this.physics.paused ? icons.play(13) : icons.pause(13);
    this.updateToolbarTooltips();
  }

  setShowToolbar(show: boolean): void {
    this.showToolbar = show;
    this.topBarEl.classList.toggle('hidden', !show);
  }

  toggleToolbar(): void {
    this.setShowToolbar(!this.showToolbar);
    this.cb.onShowToolbarChange(this.showToolbar);
    const key = formatBinding(this.keymap.get('toggleToolbar'), 'T');
    this.cb.onToast(this.i18n.t(this.showToolbar ? 'toast.toolbarShown' : 'toast.toolbarHidden', { key }));
  }

  togglePhysicsPause(): void {
    this.physics.paused = !this.physics.paused;
    this.updatePauseBtn();
    this.cb.onGraphDirty();
    this.cb.onToast(this.i18n.t(this.physics.paused ? 'toast.physicsPaused' : 'toast.physicsResumed'));
  }

  // ==================== RECURSIVE GRAPH SPACE MANAGEMENT ====================
  private getSpaceAtPath(pathIds: string[]): GraphSpace {
    let space = this.fullGraph.root;
    for (const id of pathIds) {
      const owner = space.nodes[id];
      if (!owner || owner.kind !== 'note') break;
      if (!owner.childGraph) {
        owner.childGraph = this.createSubgroupSpace(owner);
      } else {
        this.syncSubgroupWorldWithOwner(owner.childGraph, owner);
      }
      space = owner.childGraph;
    }
    return space;
  }

  private getOwnerNodeAtPath(pathIds: string[]): GraphNodeData | null {
    if (pathIds.length === 0) return null;
    let space = this.fullGraph.root;
    for (let i = 0; i < pathIds.length - 1; i++) {
      const n = space.nodes[pathIds[i]];
      if (!n?.childGraph) return null;
      space = n.childGraph;
    }
    return space.nodes[pathIds[pathIds.length - 1]] ?? null;
  }

  private createSubgroupSpace(owner: GraphNodeData): GraphSpace {
    const worldId = `world:${owner.id}`;
    return {
      camera: { x: 0, y: 0, zoom: 1 },
      nodes: {
        [worldId]: {
          id: worldId,
          kind: 'world',
          file: owner.file,
          title: owner.title,
          shape: 'large',
          sizeScale: 0.9,
          color: owner.color || '#8e75f5',
          parentId: null,
          pinned: true,
          x: 0,
          y: 0,
        },
      },
    };
  }

  private syncSubgroupWorldWithOwner(space: GraphSpace, owner: GraphNodeData): void {
    const world = Object.values(space.nodes).find((n) => n.kind === 'world');
    if (world) {
      world.file = owner.file;
      world.title = owner.title;
      world.color = owner.color;
    }
  }

  private persistActiveSpaceIntoFullGraph(): void {
    const space = this.getSpaceAtPath(this.groupPath);
    space.camera = {
      x: Math.round(this.camera.x * 100) / 100,
      y: Math.round(this.camera.y * 100) / 100,
      zoom: Math.round(this.camera.zoom * 1000) / 1000,
    };
    const nextNodes: Record<string, GraphNodeData> = {};
    for (const n of this.nodes.values()) {
      nextNodes[n.id] = {
        id: n.id,
        kind: n.kind,
        file: n.file,
        title: n.title,
        shape: n.shape,
        sizeScale: Math.round(n.sizeScale * 100) / 100,
        color: n.color,
        parentId: n.parentId,
        pinned: n.pinned,
        angle: n.angle ?? 0,
        x: Math.round(n.x * 100) / 100,
        y: Math.round(n.y * 100) / 100,
        ...(n.childGraph ? { childGraph: n.childGraph } : {}),
      };
    }
    space.nodes = nextNodes;

    // If inside a subgroup, keep owner node's metadata synced with subgroup World Center!
    const owner = this.getOwnerNodeAtPath(this.groupPath);
    if (owner) {
      const world = Object.values(nextNodes).find((n) => n.kind === 'world');
      if (world) {
        owner.title = world.title;
        owner.file = world.file;
        owner.color = world.color;
      }
    }
  }

  private hydrateActiveSpace(selectWorldCenter = false): void {
    this.cancelGrab(false);
    this.cancelRotate();
    this.cancelScale();
    this.knifeState = null;
    this.boxSelectModal = false;
    this.wirePending = null;
    this.boxSelect = null;
    this.closeRenameInput(false);
    this.pulses = [];
    this.nodes.clear();
    this.hoveredNodeId = null;
    this.hoveredEdge = null;
    this.tooltipEl.classList.remove('visible');

    const space = this.getSpaceAtPath(this.groupPath);
    this.camera = { ...space.camera };
    this.targetCamera = { ...space.camera };

    for (const raw of Object.values(space.nodes)) {
      const target = this.computeTargetDims(raw);
      this.nodes.set(raw.id, {
        ...raw,
        angle: raw.angle ?? 0,
        sizeScale: raw.sizeScale ?? (raw.shape === 'large' ? 0.85 : 1),
        vx: 0,
        vy: 0,
        gx: 0,
        gy: 0,
        animR: target.r,
        animW: target.w,
        animH: target.h,
        spawnGlow: 0,
      });
    }

    this.selectedIds.clear();
    this.primarySelectedId = null;

    if (selectWorldCenter) {
      const world = Array.from(this.nodes.values()).find((n) => n.kind === 'world');
      if (world) {
        this.selectedIds.add(world.id);
        this.primarySelectedId = world.id;
      }
    }

    this.renderGroupBar();
    this.updateModePill();
    this.cb.onSelectionChange(
      Array.from(this.selectedIds),
      this.primarySelectedId,
      this.groupPath.length > 0
    );
  }

  private renderGroupBar(): void {
    if (this.groupPath.length === 0) {
      this.groupBarEl.classList.add('hidden');
      this.modePillEl.classList.remove('offset-down');
      return;
    }
    this.groupBarEl.classList.remove('hidden');
    this.modePillEl.classList.add('offset-down');

    const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const rootWorld = Object.values(this.fullGraph.root.nodes).find((n) => n.kind === 'world');
    const items: Array<{ label: string; depth: number }> = [
      { label: rootWorld?.title || '世界中心', depth: 0 },
    ];
    let space = this.fullGraph.root;
    for (let i = 0; i < this.groupPath.length; i++) {
      const node = space.nodes[this.groupPath[i]];
      if (!node) break;
      items.push({ label: node.title || '未命名组', depth: i + 1 });
      if (!node.childGraph) break;
      space = node.childGraph;
    }

    this.groupBarEl.innerHTML =
      `<button class="group-back-btn js-group-back" title="返回上一级 (${formatBinding(this.keymap.get('exitGroup'))} / ${formatBinding(this.keymap.get('toggleGroup'))})">${icons.arrowLeft(14)}</button>` +
      items
        .map((it, idx) => {
          const isLast = idx === items.length - 1;
          const sep = idx > 0 ? `<span class="crumb-sep">${icons.chevronRight(11)}</span>` : '';
          return `${sep}<button class="group-crumb${isLast ? ' current' : ''}" data-depth="${it.depth}" title="${esc(it.label)}">${esc(it.label)}</button>`;
        })
        .join('');

    this.groupBarEl.querySelector('.js-group-back')!.addEventListener('mousedown', (e) => e.preventDefault());
    this.groupBarEl.querySelector('.js-group-back')!.addEventListener('click', () => {
      this.exitGroup();
      this.focusCanvas();
    });
    this.groupBarEl.querySelectorAll<HTMLButtonElement>('[data-depth]').forEach((btn) => {
      btn.addEventListener('mousedown', (e) => e.preventDefault());
      btn.addEventListener('click', () => {
        const depth = Number(btn.dataset.depth);
        if (depth < this.groupPath.length) {
          this.navigateToGroupPath(this.groupPath.slice(0, depth));
        }
        this.focusCanvas();
      });
    });
  }

  enterNodeGroup(nodeId: string): void {
    const n = this.nodes.get(nodeId);
    if (!n || n.kind !== 'note') return;
    this.persistActiveSpaceIntoFullGraph();
    this.groupPath = [...this.groupPath, nodeId];
    this.hydrateActiveSpace(true); // Select subgroup's World Center so its intro note shows on the left!
    this.cb.onGraphDirty();
    this.focusCanvas();
  }

  exitGroup(): void {
    if (this.groupPath.length === 0) return;
    this.persistActiveSpaceIntoFullGraph();
    const exitedNodeId = this.groupPath[this.groupPath.length - 1];
    this.groupPath = this.groupPath.slice(0, -1);
    this.hydrateActiveSpace(false);
    // Keep the group node we just stepped out of gently selected for spatial orientation
    if (this.nodes.has(exitedNodeId)) {
      this.selectedIds.clear();
      this.selectedIds.add(exitedNodeId);
      this.primarySelectedId = exitedNodeId;
      this.cb.onSelectionChange([exitedNodeId], exitedNodeId, this.groupPath.length > 0);
    }
    this.cb.onGraphDirty();
    this.focusCanvas();
  }

  navigateToGroupPath(pathIds: string[], selectNodeId?: string, shouldFrame = true): void {
    this.persistActiveSpaceIntoFullGraph();
    this.groupPath = [...pathIds];
    this.hydrateActiveSpace(false);
    if (selectNodeId && this.nodes.has(selectNodeId)) {
      this.selectNodeAndFrame(selectNodeId, shouldFrame);
    }
    this.cb.onGraphDirty();
    this.focusCanvas();
  }

  // ==================== DATA SYNC ====================
  loadGraph(data: GraphData): void {
    this.fullGraph = deepClone(data);
    this.physics = { ...DEFAULT_PHYSICS, ...data.physics };
    // Migrate legacy harsh center-pull default (0.011) so existing vaults stop crushing nodes into (0, 0)
    if (Math.abs((data.physics?.centerStrength ?? 0) - 0.011) < 1e-6) {
      this.physics.centerStrength = 0;
    }
    this.groupPath = [];
    this.undoByPath.clear();
    this.redoByPath.clear();
    this.syncPhysicsUI();
    this.hydrateActiveSpace(true); // Open focused on World Center intro!
  }

  exportGraph(): GraphData {
    this.persistActiveSpaceIntoFullGraph();
    this.fullGraph.physics = { ...this.physics };
    return deepClone(this.fullGraph);
  }

  getAllSearchableNodes(): SearchNodeEntry[] {
    this.persistActiveSpaceIntoFullGraph();
    const out: SearchNodeEntry[] = [];
    const walk = (space: GraphSpace, pathIds: string[], pathNames: string[]) => {
      for (const n of Object.values(space.nodes)) {
        if (n.kind === 'relay') continue;
        // Skip duplicate subgroup world center (already listed in parent space!)
        if (n.kind === 'world' && pathIds.length > 0) continue;
        const label = n.title || '未命名笔记';
        const kindLabel =
          n.kind === 'world'
            ? '世界中心'
            : pathNames.length === 0
              ? '根层级'
              : pathNames.join(' / ');
        out.push({
          nodeId: n.id,
          title: label,
          color: n.color,
          kindLabel,
          groupPath: [...pathIds],
          pathLabel: pathNames.join(' / '),
        });
        if (n.kind === 'note' && n.childGraph) {
          walk(n.childGraph, [...pathIds, n.id], [...pathNames, label]);
        }
      }
    };
    walk(this.fullGraph.root, [], []);
    return out;
  }

  getNode(id: string): GraphNodeData | undefined {
    const n = this.nodes.get(id);
    if (!n) return undefined;
    return {
      id: n.id,
      kind: n.kind,
      file: n.file,
      title: n.title,
      shape: n.shape,
      sizeScale: n.sizeScale,
      color: n.color,
      parentId: n.parentId,
      pinned: n.pinned,
      angle: n.angle ?? 0,
      x: n.x,
      y: n.y,
      ...(n.childGraph ? { childGraph: n.childGraph } : {}),
    };
  }

  getParentChain(nodeId: string): GraphNodeData[] {
    const chain: GraphNodeData[] = [];
    const seen = new Set<string>([nodeId]);
    let curr = this.nodes.get(nodeId);
    while (curr?.parentId && !seen.has(curr.parentId)) {
      const parent = this.nodes.get(curr.parentId);
      if (!parent) break;
      seen.add(parent.id);
      chain.unshift(this.getNode(parent.id)!);
      curr = parent;
    }
    return chain;
  }

  getChildren(nodeId: string): GraphNodeData[] {
    const out: GraphNodeData[] = [];
    for (const n of this.nodes.values()) {
      if (n.parentId === nodeId) out.push(this.getNode(n.id)!);
    }
    return out;
  }

  updateNodeTitleLive(nodeId: string, title: string): void {
    const n = this.nodes.get(nodeId);
    if (!n) return;
    n.title = title;
    if (n.kind === 'world' && this.groupPath.length > 0) {
      const owner = this.getOwnerNodeAtPath(this.groupPath);
      if (owner) owner.title = title;
      this.renderGroupBar();
    } else if (n.kind === 'note' && n.childGraph) {
      this.syncSubgroupWorldWithOwner(n.childGraph, n);
    }
    this.cb.onRelationsChanged();
  }

  updateNodeFileAndTitle(nodeId: string, file: string, title: string): void {
    const n = this.nodes.get(nodeId);
    if (!n) return;
    n.file = file;
    n.title = title;
    if (n.kind === 'world' && this.groupPath.length > 0) {
      const owner = this.getOwnerNodeAtPath(this.groupPath);
      if (owner) {
        owner.file = file;
        owner.title = title;
      }
      this.renderGroupBar();
    } else if (n.kind === 'note' && n.childGraph) {
      this.syncSubgroupWorldWithOwner(n.childGraph, n);
    }
    this.cb.onRelationsChanged();
    this.cb.onGraphDirty();
  }

  selectNodeAndFrame(nodeId: string, shouldFrame = true): void {
    if (!this.nodes.has(nodeId)) return;
    this.selectedIds.clear();
    this.selectedIds.add(nodeId);
    this.primarySelectedId = nodeId;
    this.cb.onSelectionChange([nodeId], nodeId, this.groupPath.length > 0);
    this.cb.onGraphDirty();
    if (shouldFrame) {
      const n = this.nodes.get(nodeId)!;
      this.targetCamera.x = n.x;
      this.targetCamera.y = n.y;
    }
    this.updateModePill();
  }

  focusCanvas(): void {
    this.canvas.focus({ preventScroll: true });
  }

  // ==================== UNDO / REDO ====================
  private captureSnapshot(deletedFiles?: Array<{ file: string; content: string }>): SpaceSnapshot {
    const nodesCopy: Record<string, GraphNodeData> = {};
    for (const n of this.nodes.values()) {
      nodesCopy[n.id] = deepClone({
        id: n.id,
        kind: n.kind,
        file: n.file,
        title: n.title,
        shape: n.shape,
        sizeScale: n.sizeScale,
        color: n.color,
        parentId: n.parentId,
        pinned: n.pinned,
        angle: n.angle ?? 0,
        x: n.x,
        y: n.y,
        ...(n.childGraph ? { childGraph: n.childGraph } : {}),
      });
    }
    return {
      nodes: nodesCopy,
      selectedIds: Array.from(this.selectedIds),
      deletedFiles,
    };
  }

  private pushUndo(snapshot?: SpaceSnapshot): void {
    const stack = this.getUndoStack();
    stack.push(snapshot ?? this.captureSnapshot());
    if (stack.length > this.MAX_UNDO) stack.shift();
    this.getRedoStack().length = 0;
  }

  private async applySnapshot(snap: SpaceSnapshot): Promise<void> {
    if (snap.deletedFiles && snap.deletedFiles.length > 0) {
      await this.cb.onRestoreFiles(snap.deletedFiles);
    }

    const nextMap = new Map<string, RuntimeNode>();
    for (const raw of Object.values(snap.nodes)) {
      const prev = this.nodes.get(raw.id);
      const dims = this.computeTargetDims(raw);
      nextMap.set(raw.id, {
        ...raw,
        vx: prev ? prev.vx * 0.2 : 0,
        vy: prev ? prev.vy * 0.2 : 0,
        gx: 0,
        gy: 0,
        animR: prev ? prev.animR : dims.r,
        animW: prev ? prev.animW : dims.w,
        animH: prev ? prev.animH : dims.h,
        spawnGlow: prev ? prev.spawnGlow : 0.55,
      });
    }
    this.nodes = nextMap;
    this.selectedIds = new Set(snap.selectedIds.filter((id) => this.nodes.has(id)));
    this.primarySelectedId = this.selectedIds.size > 0 ? Array.from(this.selectedIds)[this.selectedIds.size - 1] : null;
    this.cb.onSelectionChange(Array.from(this.selectedIds), this.primarySelectedId, this.groupPath.length > 0);
    this.cb.onRelationsChanged();
    this.cb.onGraphDirty();
    this.updateModePill();
    this.focusCanvas();
  }

  async undo(): Promise<void> {
    if (this.grabState) {
      this.cancelGrab(true);
      return;
    }
    if (this.rotateState) {
      this.cancelRotate();
      return;
    }
    if (this.scaleState) {
      this.cancelScale();
      return;
    }
    const snap = this.getUndoStack().pop();
    if (!snap) return;

    // Collect any files that exist now but did NOT exist in snap (to delete them on undo & save for redo)
    const currFiles = new Set<string>();
    const snapFiles = new Set<string>();
    for (const n of this.nodes.values()) collectFilesFromSubtree(n, currFiles);
    for (const n of Object.values(snap.nodes)) collectFilesFromSubtree(n, snapFiles);
    const filesToDelete = Array.from(currFiles).filter((f) => !snapFiles.has(f));
    const deletedInfo = filesToDelete.length > 0 ? await this.cb.onDeleteFiles(filesToDelete) : undefined;

    this.getRedoStack().push(this.captureSnapshot(deletedInfo));
    await this.applySnapshot(snap);
    this.cb.onToast('已撤销');
  }

  async redo(): Promise<void> {
    const snap = this.getRedoStack().pop();
    if (!snap) return;

    const currFiles = new Set<string>();
    const snapFiles = new Set<string>();
    for (const n of this.nodes.values()) collectFilesFromSubtree(n, currFiles);
    for (const n of Object.values(snap.nodes)) collectFilesFromSubtree(n, snapFiles);
    const filesToDelete = Array.from(currFiles).filter((f) => !snapFiles.has(f));
    const deletedInfo = filesToDelete.length > 0 ? await this.cb.onDeleteFiles(filesToDelete) : undefined;

    this.getUndoStack().push(this.captureSnapshot(deletedInfo));
    await this.applySnapshot(snap);
    this.cb.onToast('已重做');
  }

  // ==================== NODE CREATION (DEFAULT LARGE ORB, NO AUTO-SELECT!) ====================
  private spawnNoteNearActive(): void {
    const anchor = this.primarySelectedId ? this.nodes.get(this.primarySelectedId) : null;
    const angle = Math.random() * Math.PI * 2;
    const wx = anchor ? anchor.x + Math.cos(angle) * 140 : this.camera.x + (Math.random() - 0.5) * 90;
    const wy = anchor ? anchor.y + Math.sin(angle) * 140 : this.camera.y + (Math.random() - 0.5) * 90;
    this.createNoteAt(wx, wy, this.primarySelectedId, 'large');
  }

  private spawnRelayNearActive(): void {
    const anchor = this.primarySelectedId ? this.nodes.get(this.primarySelectedId) : null;
    const angle = Math.random() * Math.PI * 2;
    const wx = anchor ? anchor.x + Math.cos(angle) * 110 : this.camera.x + (Math.random() - 0.5) * 90;
    const wy = anchor ? anchor.y + Math.sin(angle) * 110 : this.camera.y + (Math.random() - 0.5) * 90;
    this.createRelayAt(wx, wy, this.primarySelectedId);
  }

  async createNoteAt(
    worldX: number,
    worldY: number,
    parentId: string | null,
    shape: NodeShape = 'large',
    customTitle?: string,
    selectAfter = false
  ): Promise<GraphNodeData | null> {
    this.pushUndo();
    const created = await this.cb.onCreateNoteFile(customTitle);
    if (!created) {
      this.getUndoStack().pop();
      return null;
    }
    const id = crypto.randomUUID();
    const parent = parentId ? this.nodes.get(parentId) : undefined;
    const node: GraphNodeData = {
      id,
      kind: 'note',
      file: created.file,
      title: created.title,
      shape,
      sizeScale: shape === 'large' ? 0.85 : 1,
      color: parent?.color || '#8e75f5',
      parentId,
      pinned: false,
      x: worldX,
      y: worldY,
    };
    const dims = this.computeTargetDims(node);
    const rn: RuntimeNode = {
      ...node,
      vx: (Math.random() - 0.5) * 0.4,
      vy: (Math.random() - 0.5) * 0.4,
      gx: 0,
      gy: 0,
      animR: dims.r * 0.35,
      animW: dims.w * 0.55,
      animH: dims.h * 0.55,
      spawnGlow: 1.0,
    };
    this.nodes.set(rn.id, rn);
    if (parentId) this.pulses.push({ fromId: parentId, toId: rn.id, t: 0 });

    // DO NOT auto-select new nodes by default! Keep existing selection & focus inside the graph!
    if (selectAfter) {
      this.selectedIds.clear();
      this.selectedIds.add(rn.id);
      this.primarySelectedId = rn.id;
      this.cb.onSelectionChange([rn.id], rn.id, this.groupPath.length > 0);
    }

    this.cb.onRelationsChanged();
    this.cb.onGraphDirty();
    this.focusCanvas();
    return node;
  }

  createRelayAt(worldX: number, worldY: number, parentId: string | null): GraphNodeData {
    this.pushUndo();
    const id = crypto.randomUUID();
    const node: GraphNodeData = {
      id,
      kind: 'relay',
      file: null,
      title: '',
      shape: 'small',
      sizeScale: 1,
      color: '#9a9aa6',
      parentId,
      pinned: false,
      x: worldX,
      y: worldY,
    };
    const rn: RuntimeNode = {
      ...node,
      vx: 0,
      vy: 0,
      gx: 0,
      gy: 0,
      animR: 8,
      animW: 16,
      animH: 16,
      spawnGlow: 1.0,
    };
    this.nodes.set(id, rn);
    if (parentId) this.pulses.push({ fromId: parentId, toId: id, t: 0 });
    this.cb.onRelationsChanged();
    this.cb.onGraphDirty();
    this.focusCanvas();
    return node;
  }

  insertRelayOnEdge(parentId: string, childId: string): void {
    const parent = this.nodes.get(parentId);
    const child = this.nodes.get(childId);
    if (!parent || !child || child.parentId !== parentId) return;
    this.pushUndo();
    const id = crypto.randomUUID();
    const midX = (parent.x + child.x) / 2;
    const midY = (parent.y + child.y) / 2;
    const rn: RuntimeNode = {
      id,
      kind: 'relay',
      file: null,
      title: '',
      shape: 'small',
      sizeScale: 1,
      color: '#9a9aa6',
      parentId,
      pinned: false,
      x: midX,
      y: midY,
      vx: 0,
      vy: 0,
      gx: 0,
      gy: 0,
      animR: 8,
      animW: 16,
      animH: 16,
      spawnGlow: 1.0,
    };
    this.nodes.set(id, rn);
    child.parentId = id;
    this.pulses.push({ fromId: parentId, toId: id, t: 0 });
    this.pulses.push({ fromId: id, toId: childId, t: 0 });
    this.cb.onRelationsChanged();
    this.cb.onGraphDirty();
    this.cb.onToast(this.i18n.t('toast.relayInserted'));
    this.focusCanvas();
  }

  togglePinSelected(explicitIds?: string[]): void {
    const ids = explicitIds ?? Array.from(this.selectedIds);
    if (ids.length === 0) return;
    this.pushUndo();
    const allPinned = ids.every((id) => this.nodes.get(id)?.pinned);
    const nextPinned = !allPinned;
    for (const id of ids) {
      const n = this.nodes.get(id);
      if (!n) continue;
      n.pinned = nextPinned;
      if (nextPinned) {
        n.vx = 0;
        n.vy = 0;
      }
      n.spawnGlow = 0.65;
    }
    this.cb.onGraphDirty();
    this.updateModePill();
    this.cb.onToast(this.i18n.t(nextPinned ? 'toast.pinned' : 'toast.unpinned'));
    this.focusCanvas();
  }

  setShapeSelected(shape: NodeShape, explicitIds?: string[]): void {
    const ids = (explicitIds ?? Array.from(this.selectedIds)).filter((id) => this.nodes.get(id)?.kind !== 'relay');
    if (ids.length === 0) return;
    const changed = ids.some((id) => this.nodes.get(id)?.shape !== shape);
    if (!changed) return;
    this.pushUndo();
    for (const id of ids) {
      const n = this.nodes.get(id);
      if (!n) continue;
      n.shape = shape;
      if (shape === 'large' && n.sizeScale === 1) n.sizeScale = 0.85;
      n.spawnGlow = 0.55;
    }
    this.cb.onGraphDirty();
    this.focusCanvas();
  }

  setColorSelected(color: string, explicitIds?: string[]): void {
    const ids = explicitIds ?? Array.from(this.selectedIds);
    if (ids.length === 0) return;
    this.pushUndo();
    for (const id of ids) {
      const n = this.nodes.get(id);
      if (!n) continue;
      n.color = color;
      if (n.kind === 'world' && this.groupPath.length > 0) {
        const owner = this.getOwnerNodeAtPath(this.groupPath);
        if (owner) owner.color = color;
      } else if (n.kind === 'note' && n.childGraph) {
        this.syncSubgroupWorldWithOwner(n.childGraph, n);
      }
      n.spawnGlow = 0.45;
    }
    this.cb.onRelationsChanged();
    this.cb.onGraphDirty();
    this.focusCanvas();
  }

  detachParent(nodeId: string): void {
    const n = this.nodes.get(nodeId);
    if (!n || !n.parentId) return;
    this.pushUndo();
    n.parentId = null;
    this.cb.onRelationsChanged();
    this.cb.onGraphDirty();
    this.cb.onToast(this.i18n.t('toast.detached'));
    this.focusCanvas();
  }

  setParent(childId: string, newParentId: string): boolean {
    const child = this.nodes.get(childId);
    const parent = this.nodes.get(newParentId);
    if (!child || !parent || childId === newParentId) return false;
    if (child.kind === 'world') {
      this.cb.onToast(this.i18n.t('toast.worldNoParent'));
      return false;
    }
    if (this.isDescendant(newParentId, childId)) return false;
    if (child.parentId === newParentId) return false;
    this.pushUndo();
    child.parentId = newParentId;
    this.pulses.push({ fromId: newParentId, toId: childId, t: 0 });
    parent.spawnGlow = 0.85;
    child.spawnGlow = 0.55;
    this.cb.onRelationsChanged();
    this.cb.onGraphDirty();
    const pName = parent.kind === 'relay' ? this.i18n.t('graph.relayName') : parent.title || this.i18n.t('graph.unnamed');
    this.cb.onToast(this.i18n.t('toast.parentSet', { name: pName }), this.i18n.t('toast.undoBtn'), () => this.undo());
    return true;
  }

  private isDescendant(candidateId: string, ancestorId: string): boolean {
    const seen = new Set<string>();
    let curr = this.nodes.get(candidateId);
    while (curr?.parentId && !seen.has(curr.parentId)) {
      if (curr.parentId === ancestorId) return true;
      seen.add(curr.parentId);
      curr = this.nodes.get(curr.parentId);
    }
    return false;
  }

  async deleteSelected(explicitIds?: string[]): Promise<void> {
    const rawIds = explicitIds ?? Array.from(this.selectedIds);
    if (rawIds.length === 0) return;
    this.cancelGrab(false);
    this.cancelRotate();
    this.cancelScale();

    const targets = rawIds
      .map((id) => this.nodes.get(id))
      .filter((n): n is RuntimeNode => !!n && n.kind !== 'world');

    const skippedWorld = rawIds.some((id) => this.nodes.get(id)?.kind === 'world');
    if (targets.length === 0) {
      if (skippedWorld) this.cb.onToast(this.i18n.t('toast.worldNoDelete'));
      this.focusCanvas();
      return;
    }

    const snapBefore = this.captureSnapshot();
    const filesToDelete = new Set<string>();
    for (const t of targets) collectFilesFromSubtree(t, filesToDelete);
    snapBefore.deletedFiles =
      filesToDelete.size > 0 ? await this.cb.onDeleteFiles(Array.from(filesToDelete)) : [];
    this.pushUndo(snapBefore);

    const targetSet = new Set(targets.map((n) => n.id));
    for (const n of this.nodes.values()) {
      if (n.parentId && targetSet.has(n.parentId)) {
        let p = this.nodes.get(n.parentId)?.parentId ?? null;
        while (p && targetSet.has(p)) {
          p = this.nodes.get(p)?.parentId ?? null;
        }
        n.parentId = p;
      }
    }

    for (const id of targetSet) {
      this.nodes.delete(id);
      this.selectedIds.delete(id);
    }

    if (this.primarySelectedId && targetSet.has(this.primarySelectedId)) {
      this.primarySelectedId = this.selectedIds.size > 0 ? Array.from(this.selectedIds)[0] : null;
    }

    this.cb.onSelectionChange(Array.from(this.selectedIds), this.primarySelectedId, this.groupPath.length > 0);
    this.cb.onRelationsChanged();
    this.cb.onGraphDirty();
    this.updateModePill();

    const msg = skippedWorld
      ? this.i18n.t('toast.deletedKeepWorld', { n: targets.length })
      : targets.length === 1
        ? targets[0].kind === 'relay'
          ? this.i18n.t('toast.deletedRelay')
          : this.i18n.t('toast.deletedOne', { name: targets[0].title || this.i18n.t('graph.unnamed') })
        : this.i18n.t('toast.deletedMulti', { n: targets.length });
    this.cb.onToast(msg, this.i18n.t('toast.undoBtn'), () => this.undo());
    this.focusCanvas();
  }

  frameSelectedOrAll(): void {
    const list =
      this.selectedIds.size > 0
        ? Array.from(this.selectedIds).map((id) => this.nodes.get(id)).filter((n): n is RuntimeNode => !!n)
        : Array.from(this.nodes.values());
    if (list.length === 0) {
      this.targetCamera = { x: 0, y: 0, zoom: 1 };
      return;
    }
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const n of list) {
      const hx = n.shape === 'rect' && n.kind !== 'relay' ? n.animW / 2 : n.animR;
      const hy = n.shape === 'rect' && n.kind !== 'relay' ? n.animH / 2 : n.animR;
      minX = Math.min(minX, n.x - hx);
      maxX = Math.max(maxX, n.x + hx);
      minY = Math.min(minY, n.y - hy);
      maxY = Math.max(maxY, n.y + hy);
    }
    this.targetCamera.x = (minX + maxX) / 2;
    this.targetCamera.y = (minY + maxY) / 2;
    const spanX = Math.max(180, maxX - minX + 140);
    const spanY = Math.max(160, maxY - minY + 140);
    const fitZoom = Math.min(this.width / spanX, this.height / spanY);
    this.targetCamera.zoom =
      list.length === 1 ? Math.max(0.95, Math.min(1.3, this.targetCamera.zoom)) : clamp(fitZoom, 0.25, 1.35);
  }

  // ==================== BLENDER 'SHIFT+D' DUPLICATE, COPY/PASTE, LINK, DISSOLVE, SELECT & RESET ====================
  private async snapshotNodeFiles(node: GraphNodeData, out: Record<string, string>): Promise<void> {
    if (node.kind !== 'relay' && node.file && !(node.file in out)) {
      out[node.file] = await this.cb.onReadNoteContent(node.file);
    }
    if (node.childGraph) {
      for (const child of Object.values(node.childGraph.nodes)) {
        if (child.kind === 'world') continue;
        await this.snapshotNodeFiles(child, out);
      }
    }
  }

  private async cloneChildGraphSpace(
    srcSpace: GraphSpace,
    newOwnerId: string,
    newOwnerFile: string | null,
    newOwnerTitle: string,
    newOwnerColor: string,
    fileContents: Record<string, string>
  ): Promise<GraphSpace> {
    const idMap = new Map<string, string>();
    const rawList = Object.values(srcSpace.nodes);
    for (const r of rawList) {
      idMap.set(r.id, r.kind === 'world' ? `world:${newOwnerId}` : crypto.randomUUID());
    }
    const nextNodes: Record<string, GraphNodeData> = {};
    for (const r of rawList) {
      const nextId = idMap.get(r.id)!;
      if (r.kind === 'world') {
        nextNodes[nextId] = {
          ...deepClone(r),
          id: nextId,
          file: newOwnerFile,
          title: newOwnerTitle,
          color: newOwnerColor,
          parentId: null,
          childGraph: undefined,
        };
        continue;
      }
      let nextFile: string | null = null;
      let nextTitle = r.title;
      if (r.kind !== 'relay') {
        const content = (r.file && fileContents[r.file]) ?? (r.file ? await this.cb.onReadNoteContent(r.file) : '');
        const created = await this.cb.onCreateNoteWithContent(r.title || this.i18n.t('graph.unnamed'), content);
        if (!created) continue;
        nextFile = created.file;
        nextTitle = created.title;
      }
      const nextChildGraph = r.childGraph
        ? await this.cloneChildGraphSpace(r.childGraph, nextId, nextFile, nextTitle, r.color, fileContents)
        : undefined;
      nextNodes[nextId] = {
        ...deepClone(r),
        id: nextId,
        file: nextFile,
        title: nextTitle,
        parentId: r.parentId ? idMap.get(r.parentId) ?? null : null,
        ...(nextChildGraph ? { childGraph: nextChildGraph } : {}),
      };
    }
    return {
      camera: { ...srcSpace.camera },
      nodes: nextNodes,
    };
  }

  private async instantiateClonedNodes(
    entries: Array<{ node: GraphNodeData; fileContents: Record<string, string> }>,
    offsetX: number,
    offsetY: number,
    keepExternalParent: boolean
  ): Promise<RuntimeNode[]> {
    const idMap = new Map<string, string>();
    const sourceSet = new Set(entries.map((e) => e.node.id));
    for (const e of entries) {
      idMap.set(e.node.id, crypto.randomUUID());
    }

    const createdRuntime: RuntimeNode[] = [];
    for (const { node, fileContents } of entries) {
      const nextId = idMap.get(node.id)!;
      let nextFile: string | null = null;
      let nextTitle = node.title;
      if (node.kind !== 'relay') {
        const content =
          (node.file && fileContents[node.file]) ?? (node.file ? await this.cb.onReadNoteContent(node.file) : '');
        const created = await this.cb.onCreateNoteWithContent(node.title || this.i18n.t('graph.unnamed'), content);
        if (!created) continue;
        nextFile = created.file;
        nextTitle = created.title;
      }

      const nextChildGraph = node.childGraph
        ? await this.cloneChildGraphSpace(node.childGraph, nextId, nextFile, nextTitle, node.color, fileContents)
        : undefined;

      let nextParentId: string | null = null;
      if (node.parentId) {
        if (sourceSet.has(node.parentId)) {
          nextParentId = idMap.get(node.parentId) ?? null;
        } else if (keepExternalParent && this.nodes.has(node.parentId)) {
          nextParentId = node.parentId;
        }
      }

      const clonedData: GraphNodeData = {
        ...deepClone(node),
        id: nextId,
        kind: node.kind === 'world' ? 'note' : node.kind,
        file: nextFile,
        title: nextTitle,
        parentId: nextParentId,
        x: node.x + offsetX,
        y: node.y + offsetY,
        ...(nextChildGraph ? { childGraph: nextChildGraph } : {}),
      };
      const dims = this.computeTargetDims(clonedData);
      const rn: RuntimeNode = {
        ...clonedData,
        vx: 0,
        vy: 0,
        gx: 0,
        gy: 0,
        animR: dims.r,
        animW: dims.w,
        animH: dims.h,
        spawnGlow: 0.9,
      };
      createdRuntime.push(rn);
    }
    return createdRuntime;
  }

  async duplicateSelected(explicitIds?: string[]): Promise<void> {
    if (this.duplicating) return;
    if (this.grabState) this.confirmGrab();
    if (this.rotateState) this.confirmRotate();
    if (this.scaleState) this.confirmScale();

    const targets = (explicitIds ?? Array.from(this.selectedIds))
      .map((id) => this.nodes.get(id))
      .filter((n): n is RuntimeNode => !!n && n.kind !== 'world');
    if (targets.length === 0) {
      if ((explicitIds ?? Array.from(this.selectedIds)).some((id) => this.nodes.get(id)?.kind === 'world')) {
        this.cb.onToast(this.i18n.t('toast.worldNoDelete'));
      }
      return;
    }

    this.duplicating = true;
    try {
      const snapBefore = this.captureSnapshot();
      const entries: Array<{ node: GraphNodeData; fileContents: Record<string, string> }> = [];
      for (const n of targets) {
        const raw = this.getNode(n.id)!;
        const fileContents: Record<string, string> = {};
        await this.snapshotNodeFiles(raw, fileContents);
        entries.push({ node: raw, fileContents });
      }

      const created = await this.instantiateClonedNodes(entries, 28, 28, true);
      if (created.length === 0) return;

      this.pushUndo(snapBefore);
      const newIds: string[] = [];
      for (const rn of created) {
        this.nodes.set(rn.id, rn);
        newIds.push(rn.id);
        if (rn.parentId) this.pulses.push({ fromId: rn.parentId, toId: rn.id, t: 0 });
      }
      this.selectedIds = new Set(newIds);
      this.primarySelectedId = newIds[newIds.length - 1];
      this.cb.onSelectionChange(newIds, this.primarySelectedId, this.groupPath.length > 0);
      this.cb.onRelationsChanged();
      this.cb.onGraphDirty();
      this.startGrab(newIds, false, true);
      this.cb.onToast(this.i18n.t('toast.duplicated', { n: newIds.length }));
    } finally {
      this.duplicating = false;
    }
  }

  async copySelectedNodes(explicitIds?: string[]): Promise<void> {
    const targets = (explicitIds ?? Array.from(this.selectedIds))
      .map((id) => this.nodes.get(id))
      .filter((n): n is RuntimeNode => !!n && n.kind !== 'world');
    if (targets.length === 0) return;

    const entries: GraphClipboardEntry[] = [];
    for (const n of targets) {
      const raw = this.getNode(n.id)!;
      const fileContents: Record<string, string> = {};
      await this.snapshotNodeFiles(raw, fileContents);
      entries.push({ node: deepClone(raw), fileContents });
    }
    this.clipboard = entries;
    this.cb.onToast(this.i18n.t('toast.copiedNodes', { n: entries.length }));
  }

  async pasteNodes(): Promise<void> {
    if (this.duplicating) return;
    if (this.clipboard.length === 0) {
      this.cb.onToast(this.i18n.t('toast.clipboardEmpty'));
      return;
    }
    this.duplicating = true;
    try {
      const snapBefore = this.captureSnapshot();
      let cx = 0;
      let cy = 0;
      for (const e of this.clipboard) {
        cx += e.node.x;
        cy += e.node.y;
      }
      cx /= this.clipboard.length;
      cy /= this.clipboard.length;
      const offsetX = this.pointerWorld.x - cx;
      const offsetY = this.pointerWorld.y - cy;

      const created = await this.instantiateClonedNodes(this.clipboard, offsetX, offsetY, false);
      if (created.length === 0) return;

      this.pushUndo(snapBefore);
      const newIds: string[] = [];
      for (const rn of created) {
        this.nodes.set(rn.id, rn);
        newIds.push(rn.id);
        if (rn.parentId) this.pulses.push({ fromId: rn.parentId, toId: rn.id, t: 0 });
      }
      this.selectedIds = new Set(newIds);
      this.primarySelectedId = newIds[newIds.length - 1];
      this.cb.onSelectionChange(newIds, this.primarySelectedId, this.groupPath.length > 0);
      this.cb.onRelationsChanged();
      this.cb.onGraphDirty();
      this.updateModePill();
      this.cb.onToast(this.i18n.t('toast.pastedNodes', { n: newIds.length }));
      this.focusCanvas();
    } finally {
      this.duplicating = false;
    }
  }

  async dissolveSelected(explicitIds?: string[]): Promise<void> {
    const rawIds = explicitIds ?? Array.from(this.selectedIds);
    const targets = rawIds
      .map((id) => this.nodes.get(id))
      .filter((n): n is RuntimeNode => !!n && n.kind !== 'world');
    if (targets.length === 0) {
      if (rawIds.some((id) => this.nodes.get(id)?.kind === 'world')) {
        this.cb.onToast(this.i18n.t('toast.worldNoDelete'));
      }
      return;
    }

    const snapBefore = this.captureSnapshot();
    const filesToDelete = new Set<string>();
    for (const t of targets) collectFilesFromSubtree(t, filesToDelete);
    snapBefore.deletedFiles =
      filesToDelete.size > 0 ? await this.cb.onDeleteFiles(Array.from(filesToDelete)) : [];
    this.pushUndo(snapBefore);

    const targetSet = new Set(targets.map((n) => n.id));
    for (const n of this.nodes.values()) {
      if (n.parentId && targetSet.has(n.parentId)) {
        let p = this.nodes.get(n.parentId)?.parentId ?? null;
        while (p && targetSet.has(p)) {
          p = this.nodes.get(p)?.parentId ?? null;
        }
        n.parentId = p;
        if (p) this.pulses.push({ fromId: p, toId: n.id, t: 0 });
      }
    }
    for (const id of targetSet) {
      this.nodes.delete(id);
      this.selectedIds.delete(id);
    }
    if (this.primarySelectedId && targetSet.has(this.primarySelectedId)) {
      this.primarySelectedId = this.selectedIds.size > 0 ? Array.from(this.selectedIds)[0] : null;
    }
    this.cb.onSelectionChange(Array.from(this.selectedIds), this.primarySelectedId, this.groupPath.length > 0);
    this.cb.onRelationsChanged();
    this.cb.onGraphDirty();
    this.updateModePill();
    this.cb.onToast(
      targets.length === 1
        ? this.i18n.t('toast.dissolvedOne', {
            name: targets[0].kind === 'relay' ? this.i18n.t('graph.relayName') : targets[0].title || this.i18n.t('graph.unnamed'),
          })
        : this.i18n.t('toast.dissolvedMulti', { n: targets.length }),
      this.i18n.t('toast.undoBtn'),
      () => this.undo()
    );
    this.focusCanvas();
  }

  makeLinkSelected(): void {
    const ids = Array.from(this.selectedIds).filter((id) => this.nodes.has(id));
    if (ids.length < 2) {
      this.cb.onToast(this.i18n.t('toast.linkNeedTwo'));
      return;
    }
    const worldId = ids.find((id) => this.nodes.get(id)?.kind === 'world');
    const parentId =
      worldId ?? (this.primarySelectedId && ids.includes(this.primarySelectedId) ? this.primarySelectedId : ids[0]);
    const parent = this.nodes.get(parentId);
    if (!parent) return;

    const toLink: RuntimeNode[] = [];
    for (const id of ids) {
      if (id === parentId) continue;
      const child = this.nodes.get(id);
      if (!child || child.kind === 'world') continue;
      if (child.parentId === parentId) continue;
      if (this.isDescendant(parentId, id)) continue;
      toLink.push(child);
    }

    if (toLink.length === 0) {
      this.cb.onToast(this.i18n.t('toast.linkNone'));
      return;
    }
    this.pushUndo();
    for (const child of toLink) {
      child.parentId = parentId;
      child.spawnGlow = 0.6;
      this.pulses.push({ fromId: parentId, toId: child.id, t: 0 });
    }
    parent.spawnGlow = 0.85;
    this.cb.onRelationsChanged();
    this.cb.onGraphDirty();
    const pName = parent.kind === 'relay' ? this.i18n.t('graph.relayName') : parent.title || this.i18n.t('graph.unnamed');
    this.cb.onToast(this.i18n.t('toast.linkedCount', { n: toLink.length, name: pName }), this.i18n.t('toast.undoBtn'), () => this.undo());
  }

  selectLinked(seedId?: string): void {
    const seeds = seedId
      ? [seedId]
      : this.hoveredNodeId
        ? [this.hoveredNodeId]
        : Array.from(this.selectedIds);
    if (seeds.length === 0) return;

    const visited = new Set<string>();
    const queue = seeds.filter((id) => this.nodes.has(id));
    for (const id of queue) visited.add(id);

    while (queue.length > 0) {
      const curId = queue.shift()!;
      const cur = this.nodes.get(curId);
      if (cur?.parentId && this.nodes.has(cur.parentId) && !visited.has(cur.parentId)) {
        visited.add(cur.parentId);
        queue.push(cur.parentId);
      }
      for (const n of this.nodes.values()) {
        if (n.parentId === curId && !visited.has(n.id)) {
          visited.add(n.id);
          queue.push(n.id);
        }
      }
    }

    this.selectedIds = visited;
    this.primarySelectedId = seeds[seeds.length - 1] ?? Array.from(visited)[0] ?? null;
    this.cb.onSelectionChange(Array.from(visited), this.primarySelectedId, this.groupPath.length > 0);
    this.updateModePill();
    this.cb.onToast(this.i18n.t('toast.selectLinked', { n: visited.size }));
  }

  invertSelection(): void {
    const next = new Set<string>();
    for (const id of this.nodes.keys()) {
      if (!this.selectedIds.has(id)) next.add(id);
    }
    this.selectedIds = next;
    this.primarySelectedId = next.size > 0 ? Array.from(next)[next.size - 1] : null;
    this.cb.onSelectionChange(Array.from(next), this.primarySelectedId, this.groupPath.length > 0);
    this.updateModePill();
    this.cb.onToast(this.i18n.t('toast.invertedSelect', { n: next.size }));
  }

  resetPosSelected(explicitIds?: string[]): void {
    const ids = (explicitIds ?? Array.from(this.selectedIds)).filter((id) => {
      const n = this.nodes.get(id);
      return !!n && n.kind !== 'world';
    });
    if (ids.length === 0) return;
    this.pushUndo();
    const radius = ids.length > 1 ? 65 : 0;
    ids.forEach((id, idx) => {
      const n = this.nodes.get(id)!;
      const ang = (idx / ids.length) * Math.PI * 2;
      n.x = Math.cos(ang) * radius;
      n.y = Math.sin(ang) * radius;
      n.vx = 0;
      n.vy = 0;
      n.spawnGlow = 0.5;
    });
    this.cb.onGraphDirty();
    this.cb.onToast(this.i18n.t('toast.resetPos'));
  }

  resetRotateSelected(explicitIds?: string[]): void {
    const ids = (explicitIds ?? Array.from(this.selectedIds)).filter((id) => {
      const n = this.nodes.get(id);
      return !!n && Math.abs(n.angle ?? 0) > 1e-4;
    });
    if (ids.length === 0) return;
    this.pushUndo();
    for (const id of ids) {
      const n = this.nodes.get(id)!;
      n.angle = 0;
      n.spawnGlow = 0.45;
    }
    this.cb.onGraphDirty();
    this.cb.onToast(this.i18n.t('toast.resetRotate'));
  }

  resetScaleSelected(explicitIds?: string[]): void {
    const ids = (explicitIds ?? Array.from(this.selectedIds)).filter((id) => {
      const n = this.nodes.get(id);
      return !!n && n.kind !== 'relay' && (n.shape === 'large' || n.shape === 'rect');
    });
    if (ids.length === 0) return;
    this.pushUndo();
    for (const id of ids) {
      const n = this.nodes.get(id)!;
      n.sizeScale = n.shape === 'large' ? 0.85 : 1;
      n.spawnGlow = 0.45;
    }
    this.cb.onGraphDirty();
    this.cb.onToast(this.i18n.t('toast.resetScale'));
  }

  startBoxSelectModal(): void {
    if (this.grabState) this.cancelGrab(true);
    if (this.rotateState) this.cancelRotate();
    if (this.scaleState) this.cancelScale();
    this.boxSelectModal = !this.boxSelectModal;
    this.canvas.style.cursor = this.boxSelectModal ? 'crosshair' : 'default';
    this.updateModePill();
  }

  openAddMenu(): void {
    const rect = this.canvas.getBoundingClientRect();
    const clientX = rect.left + clamp(this.pointerScreen.x || this.width / 2, 24, this.width - 24);
    const clientY = rect.top + clamp(this.pointerScreen.y || this.height / 2, 24, this.height - 24);
    const wx = this.pointerWorld.x;
    const wy = this.pointerWorld.y;
    const parentId = this.primarySelectedId;
    const entries: ContextMenuEntry[] = [
      { type: 'label', text: this.i18n.t('ctx.addMenu') },
      {
        type: 'item',
        label: this.i18n.t('ctx.addOrb'),
        icon: icons.shapeLarge(14),
        actionId: 'newNote',
        onClick: () => void this.createNoteAt(wx, wy, parentId, 'large'),
      },
      {
        type: 'item',
        label: this.i18n.t('ctx.addCard'),
        icon: icons.shapeRect(14),
        onClick: () => void this.createNoteAt(wx, wy, parentId, 'rect'),
      },
      {
        type: 'item',
        label: this.i18n.t('ctx.addDot'),
        icon: icons.shapeSmall(14),
        onClick: () => void this.createNoteAt(wx, wy, parentId, 'small'),
      },
      { type: 'separator' },
      {
        type: 'item',
        label: this.i18n.t('ctx.addRelay'),
        icon: icons.relay(14),
        actionId: 'newRelay',
        onClick: () => this.createRelayAt(wx, wy, parentId),
      },
    ];
    this.contextMenu.show(clientX, clientY, entries, this.keymap, (msg) => {
      if (msg) this.cb.onToast(msg);
      this.focusCanvas();
    }, this.i18n);
  }

  private updateKnifeHits(): void {
    if (!this.knifeState || this.knifeState.points.length < 2) return;
    const pts = this.knifeState.points;
    const hitByChild = new Map<string, KnifeHit>();

    for (const child of this.nodes.values()) {
      if (!child.parentId) continue;
      const parent = this.nodes.get(child.parentId);
      if (!parent) continue;
      const start = this.pointOnNodeBoundary(parent, child.x, child.y, 1);
      const end = this.pointOnNodeBoundary(child, parent.x, parent.y, 2);

      for (let i = 0; i < pts.length - 1; i++) {
        const ix = segmentIntersection(
          pts[i].x,
          pts[i].y,
          pts[i + 1].x,
          pts[i + 1].y,
          start.x,
          start.y,
          end.x,
          end.y
        );
        if (ix) {
          hitByChild.set(child.id, { parentId: parent.id, childId: child.id, x: ix.x, y: ix.y });
          break;
        }
      }
    }

    this.knifeState.hits = Array.from(hitByChild.values());
    this.updateModePill();
  }

  private finishKnife(): void {
    if (!this.knifeState) return;
    const { mode, hits } = this.knifeState;
    this.knifeState = null;
    this.suppressContextMenuUntil = performance.now() + 180;
    this.canvas.style.cursor = this.hoveredNodeId ? 'pointer' : 'default';

    if (hits.length === 0) {
      this.updateModePill();
      return;
    }

    this.pushUndo();
    if (mode === 'cut') {
      for (const h of hits) {
        const child = this.nodes.get(h.childId);
        if (child && child.parentId === h.parentId) {
          child.parentId = null;
          child.spawnGlow = 0.45;
        }
      }
      this.cb.onRelationsChanged();
      this.cb.onGraphDirty();
      this.cb.onToast(this.i18n.t('toast.cutLinks', { n: hits.length }), this.i18n.t('toast.undoBtn'), () => this.undo());
    } else {
      for (const h of hits) {
        const parent = this.nodes.get(h.parentId);
        const child = this.nodes.get(h.childId);
        if (!parent || !child || child.parentId !== h.parentId) continue;
        const id = crypto.randomUUID();
        const rn: RuntimeNode = {
          id,
          kind: 'relay',
          file: null,
          title: '',
          shape: 'small',
          sizeScale: 1,
          color: '#9a9aa6',
          parentId: parent.id,
          pinned: false,
          x: h.x,
          y: h.y,
          vx: 0,
          vy: 0,
          gx: 0,
          gy: 0,
          animR: 8,
          animW: 16,
          animH: 16,
          spawnGlow: 1.0,
        };
        this.nodes.set(id, rn);
        child.parentId = id;
        this.pulses.push({ fromId: parent.id, toId: id, t: 0 });
        this.pulses.push({ fromId: id, toId: child.id, t: 0 });
      }
      this.cb.onRelationsChanged();
      this.cb.onGraphDirty();
      this.cb.onToast(this.i18n.t('toast.reroutedLinks', { n: hits.length }), this.i18n.t('toast.undoBtn'), () => this.undo());
    }
    this.updateModePill();
    this.focusCanvas();
  }

  // ==================== BLENDER 'G' GRAB MODE ====================
  startGrab(explicitIds?: string[], isDirectDrag = false, skipUndoOnConfirm = false): void {
    const ids = explicitIds ?? Array.from(this.selectedIds);
    if (ids.length === 0) return;
    if (this.rotateState) this.cancelRotate();
    if (this.scaleState) this.cancelScale();
    if (this.grabState) {
      this.confirmGrab();
      return;
    }
    const origins = new Map<string, { x: number; y: number }>();
    const validIds: string[] = [];
    for (const id of ids) {
      const n = this.nodes.get(id);
      if (!n) continue;
      origins.set(id, { x: n.x, y: n.y });
      n.returnTarget = undefined;
      n.gx = 0;
      n.gy = 0;
      validIds.push(id);
    }
    if (validIds.length === 0) return;
    this.grabState = {
      nodeIds: validIds,
      startMouseWorld: { x: this.pointerWorld.x, y: this.pointerWorld.y },
      lastMouseWorld: { x: this.pointerWorld.x, y: this.pointerWorld.y },
      accumDx: 0,
      accumDy: 0,
      origins,
      axisLock: 'none',
      isDirectDrag,
      skipUndoOnConfirm,
      shiftFineArmed: !this.modifiers.shift,
    };
    this.hoveredNodeId = null;
    this.tooltipEl.classList.remove('visible');
    this.canvas.style.cursor = 'grabbing';
    this.updateModePill();
  }

  private confirmGrab(): void {
    if (!this.grabState) return;
    const moved = this.grabState.nodeIds.some((id) => {
      const n = this.nodes.get(id);
      const orig = this.grabState!.origins.get(id);
      return n && orig && Math.hypot(n.x - orig.x, n.y - orig.y) > 0.5;
    });
    if (moved && !this.grabState.skipUndoOnConfirm) {
      const snap = this.captureSnapshot();
      for (const [id, orig] of this.grabState.origins.entries()) {
        if (snap.nodes[id]) {
          snap.nodes[id].x = orig.x;
          snap.nodes[id].y = orig.y;
        }
      }
      this.pushUndo(snap);
      this.cb.onGraphDirty();
    } else if (moved) {
      this.cb.onGraphDirty();
    }
    for (const id of this.grabState.nodeIds) {
      const n = this.nodes.get(id);
      if (!n) continue;
      if (n.pinned) {
        n.vx = 0;
        n.vy = 0;
      } else {
        n.vx = clamp(n.gx * 0.45, -8, 8);
        n.vy = clamp(n.gy * 0.45, -8, 8);
      }
      n.gx = 0;
      n.gy = 0;
    }
    this.grabState = null;
    this.canvas.style.cursor = this.hoveredNodeId ? 'pointer' : 'default';
    this.updateModePill();
  }

  private cancelGrab(animateReturn = true): void {
    if (!this.grabState) return;
    for (const id of this.grabState.nodeIds) {
      const n = this.nodes.get(id);
      const orig = this.grabState.origins.get(id);
      if (!n || !orig) continue;
      if (animateReturn) n.returnTarget = { x: orig.x, y: orig.y };
      else {
        n.x = orig.x;
        n.y = orig.y;
        n.returnTarget = undefined;
      }
      n.gx = 0;
      n.gy = 0;
      n.vx = 0;
      n.vy = 0;
    }
    this.grabState = null;
    this.canvas.style.cursor = this.hoveredNodeId ? 'pointer' : 'default';
    this.updateModePill();
  }

  // ==================== BLENDER 'S' SCALE MODE (Large Sphere & Rounded Rect!) ====================
  // ==================== BLENDER 'R' ROTATE MODE ====================
  private collectSubtreeIds(rootId: string): string[] {
    const out: string[] = [];
    const queue = [rootId];
    const visited = new Set<string>([rootId]);
    while (queue.length > 0) {
      const cur = queue.shift()!;
      for (const n of this.nodes.values()) {
        if (n.parentId === cur && !visited.has(n.id)) {
          visited.add(n.id);
          out.push(n.id);
          queue.push(n.id);
        }
      }
    }
    return out;
  }

  startRotate(explicitIds?: string[]): void {
    const ids = explicitIds ?? Array.from(this.selectedIds);
    if (ids.length === 0) return;
    if (this.grabState) this.cancelGrab(false);
    if (this.scaleState) this.cancelScale();
    if (this.rotateState) {
      this.confirmRotate();
      return;
    }

    const origins = new Map<string, { x: number; y: number; angle: number }>();
    let mode: 'orbit' | 'self' = 'orbit';
    let pivot = { x: 0, y: 0 };
    let targetIds: string[] = [];

    if (ids.length >= 2) {
      targetIds = ids.filter((id) => this.nodes.has(id));
      let sx = 0, sy = 0;
      for (const id of targetIds) {
        const n = this.nodes.get(id)!;
        sx += n.x;
        sy += n.y;
        origins.set(id, { x: n.x, y: n.y, angle: n.angle ?? 0 });
      }
      pivot = { x: sx / targetIds.length, y: sy / targetIds.length };
    } else {
      const rootNode = this.nodes.get(ids[0]);
      if (!rootNode) return;
      const children = this.collectSubtreeIds(rootNode.id);
      if (children.length > 0) {
        mode = 'orbit';
        pivot = { x: rootNode.x, y: rootNode.y };
        targetIds = children;
        for (const cid of children) {
          const c = this.nodes.get(cid)!;
          origins.set(cid, { x: c.x, y: c.y, angle: c.angle ?? 0 });
        }
      } else {
        mode = 'self';
        pivot = { x: rootNode.x, y: rootNode.y };
        targetIds = [rootNode.id];
        origins.set(rootNode.id, { x: rootNode.x, y: rootNode.y, angle: rootNode.angle ?? 0 });
      }
    }

    if (targetIds.length === 0) return;
    const startMouseAngle = Math.atan2(this.pointerWorld.y - pivot.y, this.pointerWorld.x - pivot.x);
    this.rotateState = {
      mode,
      pivot,
      startMouseAngle,
      currentDelta: 0,
      nodeIds: targetIds,
      origins,
      shiftSnapArmed: !this.modifiers.shift,
    };
    this.hoveredNodeId = null;
    this.tooltipEl.classList.remove('visible');
    this.canvas.style.cursor = 'grabbing';
    this.updateModePill();
  }

  private confirmRotate(): void {
    if (!this.rotateState) return;
    if (Math.abs(this.rotateState.currentDelta) > 0.004) {
      const snap = this.captureSnapshot();
      for (const [id, orig] of this.rotateState.origins.entries()) {
        if (snap.nodes[id]) {
          snap.nodes[id].x = orig.x;
          snap.nodes[id].y = orig.y;
          snap.nodes[id].angle = orig.angle;
        }
      }
      this.pushUndo(snap);
      this.cb.onGraphDirty();
    }
    for (const id of this.rotateState.nodeIds) {
      const n = this.nodes.get(id);
      if (n) {
        n.vx = 0;
        n.vy = 0;
      }
    }
    this.rotateState = null;
    this.canvas.style.cursor = this.hoveredNodeId ? 'pointer' : 'default';
    this.updateModePill();
  }

  private cancelRotate(): void {
    if (!this.rotateState) return;
    for (const [id, orig] of this.rotateState.origins.entries()) {
      const n = this.nodes.get(id);
      if (!n) continue;
      n.x = orig.x;
      n.y = orig.y;
      n.angle = orig.angle;
      n.vx = 0;
      n.vy = 0;
    }
    this.rotateState = null;
    this.canvas.style.cursor = this.hoveredNodeId ? 'pointer' : 'default';
    this.updateModePill();
  }

  startScale(explicitIds?: string[]): void {
    const ids = (explicitIds ?? Array.from(this.selectedIds)).filter((id) => {
      const n = this.nodes.get(id);
      return !!n && n.kind !== 'relay' && (n.shape === 'large' || n.shape === 'rect');
    });
    if (ids.length === 0) {
      this.cb.onToast(this.i18n.t('toast.scaleOnly'));
      return;
    }
    if (this.grabState) this.cancelGrab(false);
    if (this.rotateState) this.cancelRotate();
    if (this.scaleState) {
      this.confirmScale();
      return;
    }
    let sx = 0, sy = 0;
    const originScales = new Map<string, number>();
    for (const id of ids) {
      const n = this.nodes.get(id)!;
      sx += n.x;
      sy += n.y;
      originScales.set(id, n.sizeScale);
    }
    const cx = sx / ids.length;
    const cy = sy / ids.length;
    const startDist = Math.max(24, Math.hypot(this.pointerWorld.x - cx, this.pointerWorld.y - cy));
    this.scaleState = {
      nodeIds: ids,
      centerWorld: { x: cx, y: cy },
      startDist,
      originScales,
      currentFactor: 1,
      shiftSnapArmed: !this.modifiers.shift,
    };
    this.hoveredNodeId = null;
    this.tooltipEl.classList.remove('visible');
    this.canvas.style.cursor = 'nwse-resize';
    this.updateModePill();
  }

  private confirmScale(): void {
    if (!this.scaleState) return;
    const snap = this.captureSnapshot();
    for (const [id, sc] of this.scaleState.originScales.entries()) {
      if (snap.nodes[id]) snap.nodes[id].sizeScale = sc;
    }
    this.pushUndo(snap);
    this.scaleState = null;
    this.canvas.style.cursor = this.hoveredNodeId ? 'pointer' : 'default';
    this.cb.onGraphDirty();
    this.updateModePill();
  }

  private cancelScale(): void {
    if (!this.scaleState) return;
    for (const [id, sc] of this.scaleState.originScales.entries()) {
      const n = this.nodes.get(id);
      if (n) n.sizeScale = sc;
    }
    this.scaleState = null;
    this.canvas.style.cursor = this.hoveredNodeId ? 'pointer' : 'default';
    this.updateModePill();
  }

  // ==================== INLINE RENAME (F2) ====================
  startRename(nodeId?: string): void {
    const id = nodeId ?? this.primarySelectedId;
    if (!id) return;
    const n = this.nodes.get(id);
    if (!n || n.kind === 'relay') return;
    this.closeRenameInput(false);

    const screen = this.worldToScreen(n.x, n.y);
    const input = document.createElement('input');
    input.className = 'node-rename-input';
    input.value = n.title;
    input.style.left = `${clamp(screen.x, 90, this.width - 90)}px`;
    input.style.top = `${clamp(screen.y, 34, this.height - 34)}px`;
    this.el.appendChild(input);
    this.renameInputEl = input;

    const originalTitle = n.title;
    input.addEventListener('input', () => {
      this.updateNodeTitleLive(id, input.value);
    });
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') {
        this.closeRenameInput(true, id, n.title);
      } else if (e.key === 'Escape') {
        this.closeRenameInput(false, id, originalTitle);
      }
    });
    input.addEventListener('blur', () => {
      if (this.renameInputEl === input) {
        this.closeRenameInput(true, id, input.value);
      }
    });

    requestAnimationFrame(() => {
      input.focus();
      input.select();
    });
  }

  private closeRenameInput(commit: boolean, nodeId?: string, titleValue?: string): void {
    const el = this.renameInputEl;
    if (!el) return;
    this.renameInputEl = null;
    el.remove();
    if (nodeId) {
      const n = this.nodes.get(nodeId);
      if (n) {
        if (commit) {
          const clean = (titleValue ?? n.title).trim() || '未命名笔记';
          n.title = clean;
          this.cb.onRenameCommit(nodeId, clean);
        } else if (titleValue !== undefined) {
          this.updateNodeTitleLive(nodeId, titleValue);
        }
      }
    }
    this.focusCanvas();
  }

  // ==================== COORDINATES & SHAPE METRICS ====================
  private handleResize(): void {
    const rect = this.el.getBoundingClientRect();
    this.width = Math.max(100, Math.floor(rect.width));
    this.height = Math.max(100, Math.floor(rect.height));
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.floor(this.width * this.dpr);
    this.canvas.height = Math.floor(this.height * this.dpr);
    this.canvas.style.width = `${this.width}px`;
    this.canvas.style.height = `${this.height}px`;
  }

  private worldToScreen(wx: number, wy: number): { x: number; y: number } {
    return {
      x: (wx - this.camera.x) * this.camera.zoom + this.width / 2,
      y: (wy - this.camera.y) * this.camera.zoom + this.height / 2,
    };
  }

  private screenToWorld(sx: number, sy: number): { x: number; y: number } {
    return {
      x: (sx - this.width / 2) / this.camera.zoom + this.camera.x,
      y: (sy - this.height / 2) / this.camera.zoom + this.camera.y,
    };
  }

  private computeTargetDims(n: Pick<GraphNodeData, 'kind' | 'shape' | 'title' | 'sizeScale'>): {
    r: number;
    w: number;
    h: number;
  } {
    if (n.kind === 'relay') {
      return { r: 8, w: 16, h: 16 };
    }
    if (n.shape === 'small') {
      return { r: 9.5, w: 19, h: 19 };
    }
    const sc = clamp(n.sizeScale ?? (n.shape === 'large' ? 0.85 : 1), 0.55, 1.8);
    if (n.shape === 'large') {
      const base = this.measureDisplayLen(n.title || '未命名') <= 6 ? 33 : 37;
      const r = Math.round(base * sc);
      return { r, w: r * 2, h: r * 2 };
    }
    const label = (n.title || '未命名').trim();
    const fontSize = Math.round(13 * (0.72 + sc * 0.28));
    this.ctx.font = `500 ${fontSize}px "Inter", "Segoe UI", "PingFang SC", "Microsoft YaHei UI", sans-serif`;
    const textW = this.ctx.measureText(label).width;
    const w = Math.round(clamp(textW + 42, 82 * sc, 260 * sc));
    const h = Math.round(clamp(36 * sc, 26, 62));
    return { r: Math.max(w, h) * 0.4, w, h };
  }

  private measureDisplayLen(text: string): number {
    let len = 0;
    for (const ch of text) {
      len += /[\u4e00-\u9fff\u3000-\u30ff\uff00-\uffef]/.test(ch) ? 1.55 : 1;
    }
    return len;
  }

  private nodeEffectiveRadius(n: RuntimeNode): number {
    if (n.kind === 'relay') return 10;
    if (n.shape === 'rect') return Math.hypot(n.animW * 0.44, n.animH * 0.44);
    return n.animR;
  }

  private toLocalNodeCoords(n: RuntimeNode, wx: number, wy: number): { lx: number; ly: number } {
    const dx = wx - n.x;
    const dy = wy - n.y;
    const ang = n.angle ?? 0;
    if (Math.abs(ang) < 1e-4) return { lx: dx, ly: dy };
    const ca = Math.cos(-ang);
    const sa = Math.sin(-ang);
    return { lx: dx * ca - dy * sa, ly: dx * sa + dy * ca };
  }

  private isInCenterDragZone(n: RuntimeNode, wx: number, wy: number): boolean {
    if (n.kind === 'relay' || n.shape === 'small') return false;
    const { lx, ly } = this.toLocalNodeCoords(n, wx, wy);
    if (n.shape === 'rect') {
      if (n.animW < 64) return false;
      return Math.abs(lx) <= n.animW * 0.28 && Math.abs(ly) <= n.animH * 0.34;
    }
    if (n.animR < 22) return false;
    return Math.hypot(lx, ly) <= n.animR * 0.56;
  }

  private isLargeDraggableNode(n: RuntimeNode): boolean {
    if (n.kind === 'relay' || n.shape === 'small') return false;
    return n.shape === 'rect' ? n.animW >= 64 : n.animR >= 22;
  }

  private hitTestNode(wx: number, wy: number): RuntimeNode | null {
    const list = Array.from(this.nodes.values());
    for (let i = list.length - 1; i >= 0; i--) {
      const n = list[i];
      if (n.kind !== 'relay' && n.shape === 'rect') {
        const { lx, ly } = this.toLocalNodeCoords(n, wx, wy);
        const hw = n.animW / 2 + 4 / this.camera.zoom;
        const hh = n.animH / 2 + 4 / this.camera.zoom;
        if (Math.abs(lx) <= hw && Math.abs(ly) <= hh) return n;
      } else {
        const pad = n.shape === 'small' || n.kind === 'relay' ? Math.max(7, 8 / this.camera.zoom) : 4 / this.camera.zoom;
        if (Math.hypot(wx - n.x, wy - n.y) <= n.animR + pad) return n;
      }
    }
    return null;
  }

  private hitTestEdge(wx: number, wy: number): { parentId: string; childId: string } | null {
    const threshold = Math.max(6, 8 / this.camera.zoom);
    for (const child of this.nodes.values()) {
      if (!child.parentId) continue;
      const parent = this.nodes.get(child.parentId);
      if (!parent) continue;
      const d = this.distPointToSegment(wx, wy, parent.x, parent.y, child.x, child.y);
      if (d <= threshold) return { parentId: parent.id, childId: child.id };
    }
    return null;
  }

  private distPointToSegment(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
    const vx = x2 - x1;
    const vy = y2 - y1;
    const l2 = vx * vx + vy * vy;
    if (l2 < 1e-4) return Math.hypot(px - x1, py - y1);
    const t = clamp(((px - x1) * vx + (py - y1) * vy) / l2, 0, 1);
    return Math.hypot(px - (x1 + t * vx), py - (y1 + t * vy));
  }

  private pointOnNodeBoundary(node: RuntimeNode, towardsX: number, towardsY: number, extraGap = 0): { x: number; y: number } {
    const dx = towardsX - node.x;
    const dy = towardsY - node.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-3) return { x: node.x, y: node.y };
    const ux = dx / len;
    const uy = dy / len;

    if (node.kind !== 'relay' && node.shape === 'rect') {
      const ang = node.angle ?? 0;
      const ca = Math.cos(-ang);
      const sa = Math.sin(-ang);
      const lux = ux * ca - uy * sa;
      const luy = ux * sa + uy * ca;
      const hw = node.animW / 2 + extraGap;
      const hh = node.animH / 2 + extraGap;
      const tx = Math.abs(lux) > 1e-5 ? hw / Math.abs(lux) : Infinity;
      const ty = Math.abs(luy) > 1e-5 ? hh / Math.abs(luy) : Infinity;
      const t = Math.min(tx, ty);
      return { x: node.x + ux * t, y: node.y + uy * t };
    }
    const r = node.animR + extraGap;
    return { x: node.x + ux * r, y: node.y + uy * r };
  }

  // ==================== INPUT HANDLERS ====================
  private updatePointerFromEvent(e: PointerEvent | MouseEvent | WheelEvent): void {
    const rect = this.canvas.getBoundingClientRect();
    this.pointerScreen.x = e.clientX - rect.left;
    this.pointerScreen.y = e.clientY - rect.top;
    this.pointerWorld = this.screenToWorld(this.pointerScreen.x, this.pointerScreen.y);
  }

  private handlePointerDown(e: PointerEvent): void {
    this.focusCanvas();
    this.updatePointerFromEvent(e);

    if (this.contextMenu.isOpen()) this.contextMenu.hide();

    if (this.grabState) {
      e.preventDefault();
      if (e.button === 0) this.confirmGrab();
      else if (e.button === 2) this.cancelGrab(true);
      return;
    }

    if (this.rotateState) {
      e.preventDefault();
      if (e.button === 0) this.confirmRotate();
      else if (e.button === 2) this.cancelRotate();
      return;
    }

    if (this.scaleState) {
      e.preventDefault();
      if (e.button === 0) this.confirmScale();
      else if (e.button === 2) this.cancelScale();
      return;
    }

    // Blender Ctrl+RMB drag = Knife Cut Links; Shift+RMB drag = Add Reroute on crossed links!
    if (e.button === 2 && (e.ctrlKey || e.shiftKey)) {
      e.preventDefault();
      this.suppressContextMenuUntil = Infinity;
      this.knifeState = {
        mode: e.ctrlKey ? 'cut' : 'reroute',
        points: [{ x: this.pointerWorld.x, y: this.pointerWorld.y }],
        hits: [],
      };
      this.hoveredNodeId = null;
      this.hoveredEdge = null;
      this.tooltipEl.classList.remove('visible');
      this.canvas.style.cursor = 'crosshair';
      this.updateModePill();
      return;
    }

    if (this.boxSelectModal) {
      if (e.button === 2) {
        e.preventDefault();
        this.suppressContextMenuUntil = performance.now() + 180;
        this.boxSelectModal = false;
        this.canvas.style.cursor = 'default';
        this.updateModePill();
        return;
      }
      if (e.button === 0) {
        e.preventDefault();
        this.boxSelect = {
          startSX: this.pointerScreen.x,
          startSY: this.pointerScreen.y,
          currSX: this.pointerScreen.x,
          currSY: this.pointerScreen.y,
          shiftKey: e.shiftKey,
          active: true,
        };
        return;
      }
    }

    if (e.button === 1 || (e.button === 0 && this.spacePressed)) {
      e.preventDefault();
      if (e.button === 1 && e.ctrlKey) {
        this.isZoomDragging = true;
        this.zoomDragStart = {
          sy: e.clientY,
          zoom: this.targetCamera.zoom,
          anchorWorldX: this.pointerWorld.x,
          anchorWorldY: this.pointerWorld.y,
          anchorSX: this.pointerScreen.x,
          anchorSY: this.pointerScreen.y,
        };
      } else {
        this.isPanning = true;
        this.panButton = e.button;
        this.panStart = {
          sx: e.clientX,
          sy: e.clientY,
          cx: this.camera.x,
          cy: this.camera.y,
        };
      }
      this.canvas.style.cursor = 'grabbing';
      return;
    }

    if (e.button !== 0) return;

    const hitNode = this.hitTestNode(this.pointerWorld.x, this.pointerWorld.y);
    if (hitNode) {
      const modeHint: 'grab' | 'wire' = this.isInCenterDragZone(hitNode, this.pointerWorld.x, this.pointerWorld.y)
        ? 'grab'
        : 'wire';
      this.wirePending = {
        nodeId: hitNode.id,
        startSX: e.clientX,
        startSY: e.clientY,
        shiftKey: e.shiftKey,
        modeHint,
        dragging: false,
        targetNodeId: null,
        isValidTarget: false,
      };
      return;
    }

    this.boxSelect = {
      startSX: this.pointerScreen.x,
      startSY: this.pointerScreen.y,
      currSX: this.pointerScreen.x,
      currSY: this.pointerScreen.y,
      shiftKey: e.shiftKey,
      active: false,
    };
  }

  private handlePointerMove(e: PointerEvent): void {
    this.modifiers = { ctrl: e.ctrlKey, shift: e.shiftKey, alt: e.altKey };
    this.updatePointerFromEvent(e);

    if (this.knifeState) {
      const last = this.knifeState.points[this.knifeState.points.length - 1];
      if (!last || Math.hypot(this.pointerWorld.x - last.x, this.pointerWorld.y - last.y) >= 3 / this.camera.zoom) {
        this.knifeState.points.push({ x: this.pointerWorld.x, y: this.pointerWorld.y });
        this.updateKnifeHits();
      }
      return;
    }

    if (this.isPanning) {
      const dx = (e.clientX - this.panStart.sx) / this.camera.zoom;
      const dy = (e.clientY - this.panStart.sy) / this.camera.zoom;
      this.camera.x = this.panStart.cx - dx;
      this.camera.y = this.panStart.cy - dy;
      this.targetCamera.x = this.camera.x;
      this.targetCamera.y = this.camera.y;
      return;
    }

    if (this.isZoomDragging) {
      const dy = e.clientY - this.zoomDragStart.sy;
      const nextZoom = clamp(this.zoomDragStart.zoom * Math.exp(-dy * 0.006), 0.16, 4.0);
      this.targetCamera.zoom = nextZoom;
      this.camera.zoom = nextZoom;
      return;
    }

    if (this.rotateState) {
      const curAngle = Math.atan2(
        this.pointerWorld.y - this.rotateState.pivot.y,
        this.pointerWorld.x - this.rotateState.pivot.x
      );
      let delta = curAngle - this.rotateState.startMouseAngle;
      while (delta > Math.PI) delta -= Math.PI * 2;
      while (delta < -Math.PI) delta += Math.PI * 2;
      if (e.shiftKey && this.rotateState.shiftSnapArmed) {
        const step = Math.PI / 12;
        delta = Math.round(delta / step) * step;
      }
      this.rotateState.currentDelta = delta;
      const cos = Math.cos(delta);
      const sin = Math.sin(delta);
      for (const id of this.rotateState.nodeIds) {
        const n = this.nodes.get(id);
        const orig = this.rotateState.origins.get(id);
        if (!n || !orig) continue;
        if (this.rotateState.mode === 'self') {
          n.angle = orig.angle + delta;
        } else {
          const rx = orig.x - this.rotateState.pivot.x;
          const ry = orig.y - this.rotateState.pivot.y;
          n.x = this.rotateState.pivot.x + rx * cos - ry * sin;
          n.y = this.rotateState.pivot.y + rx * sin + ry * cos;
          n.vx = 0;
          n.vy = 0;
        }
      }
      this.updateModePill();
      return;
    }

    if (this.scaleState) {
      const dist = Math.hypot(
        this.pointerWorld.x - this.scaleState.centerWorld.x,
        this.pointerWorld.y - this.scaleState.centerWorld.y
      );
      let factor = clamp(dist / this.scaleState.startDist, 0.4, 2.4);
      if (e.shiftKey && this.scaleState.shiftSnapArmed) {
        factor = clamp(Math.round(factor * 10) / 10, 0.4, 2.4);
      }
      this.scaleState.currentFactor = factor;
      for (const id of this.scaleState.nodeIds) {
        const n = this.nodes.get(id);
        const orig = this.scaleState.originScales.get(id);
        if (n && orig !== undefined) n.sizeScale = clamp(orig * factor, 0.55, 1.8);
      }
      this.updateModePill();
      return;
    }

    if (this.wirePending) {
      const dist = Math.hypot(e.clientX - this.wirePending.startSX, e.clientY - this.wirePending.startSY);
      if (dist >= 5 && !this.wirePending.dragging) {
        if (this.wirePending.modeHint === 'grab') {
          const draggedId = this.wirePending.nodeId;
          const startSX = this.wirePending.startSX;
          const startSY = this.wirePending.startSY;
          this.wirePending = null;
          if (!this.selectedIds.has(draggedId)) {
            this.selectedIds.clear();
            this.selectedIds.add(draggedId);
            this.primarySelectedId = draggedId;
            this.cb.onSelectionChange([draggedId], draggedId, this.groupPath.length > 0);
          }
          const rect = this.canvas.getBoundingClientRect();
          const prevW = this.pointerWorld;
          this.pointerWorld = this.screenToWorld(startSX - rect.left, startSY - rect.top);
          this.startGrab(Array.from(this.selectedIds), true);
          this.pointerWorld = prevW;
          return;
        }
        this.wirePending.dragging = true;
        this.canvas.style.cursor = 'crosshair';
      }
      if (this.wirePending.dragging) {
        const src = this.nodes.get(this.wirePending.nodeId);
        const hit = this.hitTestNode(this.pointerWorld.x, this.pointerWorld.y);
        if (hit && hit.id !== this.wirePending.nodeId) {
          this.wirePending.targetNodeId = hit.id;
          this.wirePending.isValidTarget = src?.kind !== 'world' && !this.isDescendant(hit.id, this.wirePending.nodeId);
        } else {
          this.wirePending.targetNodeId = null;
          this.wirePending.isValidTarget = false;
        }
        this.updateModePill();
        this.updateTooltip();
      }
      return;
    }

    if (this.boxSelect) {
      this.boxSelect.currSX = this.pointerScreen.x;
      this.boxSelect.currSY = this.pointerScreen.y;
      if (Math.hypot(this.boxSelect.currSX - this.boxSelect.startSX, this.boxSelect.currSY - this.boxSelect.startSY) >= 5) {
        this.boxSelect.active = true;
        this.hoveredNodeId = null;
        this.tooltipEl.classList.remove('visible');
      }
      return;
    }

    if (!this.grabState && !this.rotateState && !this.scaleState) {
      const hitNode = this.hitTestNode(this.pointerWorld.x, this.pointerWorld.y);
      this.hoveredNodeId = hitNode?.id ?? null;
      this.hoveredEdge = hitNode ? null : this.hitTestEdge(this.pointerWorld.x, this.pointerWorld.y);
      if (hitNode && this.isLargeDraggableNode(hitNode)) {
        this.hoverZone = this.isInCenterDragZone(hitNode, this.pointerWorld.x, this.pointerWorld.y) ? 'center' : 'rim';
      } else {
        this.hoverZone = 'none';
      }
      this.canvas.style.cursor = this.spacePressed
        ? 'grab'
        : hitNode
          ? this.hoverZone === 'center'
            ? 'grab'
            : this.hoverZone === 'rim'
              ? 'crosshair'
              : 'pointer'
          : 'default';
      this.updateTooltip();
    } else {
      this.hoverZone = 'none';
      this.tooltipEl.classList.remove('visible');
    }
  }

  private handlePointerUp(e: PointerEvent): void {
    if (this.knifeState && e.button === 2) {
      this.finishKnife();
      return;
    }
    if (this.grabState?.isDirectDrag && e.button === 0) {
      this.confirmGrab();
      return;
    }
    if (this.isPanning && (e.button === this.panButton || e.button === 1 || e.button === 0)) {
      this.isPanning = false;
      this.panButton = -1;
      this.canvas.style.cursor = this.spacePressed ? 'grab' : this.hoveredNodeId ? 'pointer' : 'default';
      this.cb.onGraphDirty();
      return;
    }

    if (this.isZoomDragging) {
      this.isZoomDragging = false;
      this.canvas.style.cursor = 'default';
      this.cb.onGraphDirty();
      return;
    }

    if (this.wirePending) {
      const pending = this.wirePending;
      this.wirePending = null;
      this.canvas.style.cursor = this.hoveredNodeId ? 'pointer' : 'default';

      if (pending.dragging) {
        if (pending.targetNodeId) {
          if (pending.isValidTarget) {
            this.setParent(pending.nodeId, pending.targetNodeId);
          } else {
            const src = this.nodes.get(pending.nodeId);
            this.cb.onToast(src?.kind === 'world' ? '世界中心不能作为子节点连接' : '无法形成循环父子关系');
          }
        }
      } else {
        if (pending.shiftKey) {
          if (this.selectedIds.has(pending.nodeId)) {
            this.selectedIds.delete(pending.nodeId);
            if (this.primarySelectedId === pending.nodeId) {
              this.primarySelectedId = this.selectedIds.size > 0 ? Array.from(this.selectedIds)[this.selectedIds.size - 1] : null;
            }
          } else {
            this.selectedIds.add(pending.nodeId);
            this.primarySelectedId = pending.nodeId;
          }
        } else {
          this.selectedIds.clear();
          this.selectedIds.add(pending.nodeId);
          this.primarySelectedId = pending.nodeId;
        }
        this.cb.onSelectionChange(Array.from(this.selectedIds), this.primarySelectedId, this.groupPath.length > 0);
        this.cb.onGraphDirty();
      }
      this.updateModePill();
      this.updateTooltip();
      return;
    }

    if (this.boxSelect) {
      const box = this.boxSelect;
      this.boxSelect = null;
      if (this.boxSelectModal) {
        this.boxSelectModal = false;
        this.canvas.style.cursor = this.hoveredNodeId ? 'pointer' : 'default';
      }
      if (box.active) {
        const minX = Math.min(box.startSX, box.currSX);
        const maxX = Math.max(box.startSX, box.currSX);
        const minY = Math.min(box.startSY, box.currSY);
        const maxY = Math.max(box.startSY, box.currSY);
        if (!box.shiftKey) this.selectedIds.clear();
        for (const n of this.nodes.values()) {
          const s = this.worldToScreen(n.x, n.y);
          if (s.x >= minX && s.x <= maxX && s.y >= minY && s.y <= maxY) {
            this.selectedIds.add(n.id);
            this.primarySelectedId = n.id;
          }
        }
        if (this.selectedIds.size === 0) this.primarySelectedId = null;
      } else if (!box.shiftKey) {
        this.selectedIds.clear();
        this.primarySelectedId = null;
      }
      this.cb.onSelectionChange(Array.from(this.selectedIds), this.primarySelectedId, this.groupPath.length > 0);
      this.cb.onGraphDirty();
      this.updateModePill();
    }
  }

  private handleWheel(e: WheelEvent): void {
    e.preventDefault();
    const factor = Math.exp(-e.deltaY * 0.00125);
    this.targetCamera.zoom = clamp(this.targetCamera.zoom * factor, 0.16, 4.0);
  }

  private handleDoubleClick(e: MouseEvent): void {
    if (this.grabState || this.scaleState) return;
    const rect = this.canvas.getBoundingClientRect();
    const wx = (e.clientX - rect.left - this.width / 2) / this.camera.zoom + this.camera.x;
    const wy = (e.clientY - rect.top - this.height / 2) / this.camera.zoom + this.camera.y;
    const hit = this.hitTestNode(wx, wy);
    if (hit) {
      if (hit.kind === 'note') {
        // Every regular note node IS a subgroup! Double-click enters it!
        this.enterNodeGroup(hit.id);
      } else if (hit.kind === 'world' && this.groupPath.length > 0) {
        // Double-click subgroup World Center exits back to parent!
        this.exitGroup();
      }
      return;
    }
    // Double-click empty canvas creates a large-orb note WITHOUT auto-selecting it!
    this.createNoteAt(wx, wy, null, 'large', undefined, false);
  }

  private handleContextMenu(e: MouseEvent): void {
    e.preventDefault();
    if (this.knifeState || performance.now() < this.suppressContextMenuUntil) {
      this.suppressContextMenuUntil = 0;
      return;
    }
    this.tooltipEl.classList.remove('visible');
    if (this.grabState) {
      this.cancelGrab(true);
      return;
    }
    if (this.rotateState) {
      this.cancelRotate();
      return;
    }
    if (this.scaleState) {
      this.cancelScale();
      return;
    }

    const rect = this.canvas.getBoundingClientRect();
    const world = this.screenToWorld(e.clientX - rect.left, e.clientY - rect.top);
    const afterRebind = (msg?: string) => {
      if (msg) this.cb.onToast(msg);
      this.focusCanvas();
    };

    const hitNode = this.hitTestNode(world.x, world.y);
    if (hitNode) {
      if (!this.selectedIds.has(hitNode.id)) {
        this.selectedIds.clear();
        this.selectedIds.add(hitNode.id);
        this.primarySelectedId = hitNode.id;
        this.cb.onSelectionChange([hitNode.id], hitNode.id, this.groupPath.length > 0);
        this.updateModePill();
      }

      const ids = Array.from(this.selectedIds);
      const multi = ids.length > 1;
      const allPinned = ids.every((id) => this.nodes.get(id)?.pinned);
      const hasWorld = ids.some((id) => this.nodes.get(id)?.kind === 'world');
      const isRelayOnly = ids.every((id) => this.nodes.get(id)?.kind === 'relay');
      const nonRelayIds = ids.filter((id) => this.nodes.get(id)?.kind !== 'relay');
      const resizableIds = ids.filter((id) => {
        const n = this.nodes.get(id);
        return n && n.kind !== 'relay' && (n.shape === 'large' || n.shape === 'rect');
      });

      const entries: ContextMenuEntry[] = [];

      if (!multi && hitNode.kind === 'note') {
        entries.push({
          type: 'item',
          label: '进入内部节点组',
          icon: icons.group(14),
          actionId: 'toggleGroup',
          onClick: () => this.enterNodeGroup(hitNode.id),
        });
      } else if (!multi && hitNode.kind === 'world' && this.groupPath.length > 0) {
        entries.push({
          type: 'item',
          label: '返回上一级节点组',
          icon: icons.arrowLeft(14),
          actionId: 'exitGroup',
          onClick: () => this.exitGroup(),
        });
      }

      entries.push(
        {
          type: 'item',
          label: multi ? this.i18n.t('ctx.grabMulti', { n: ids.length }) : this.i18n.t('ctx.grab'),
          icon: icons.move(14),
          actionId: 'grab',
          onClick: () => this.startGrab(ids),
        },
        {
          type: 'item',
          label: multi ? this.i18n.t('ctx.rotateMulti', { n: ids.length }) : this.i18n.t('ctx.rotate'),
          icon: icons.rotate(14),
          actionId: 'rotate',
          onClick: () => this.startRotate(ids),
        },
        {
          type: 'item',
          label: allPinned
            ? this.i18n.t(multi ? 'ctx.unpinMulti' : 'ctx.unpin')
            : this.i18n.t(multi ? 'ctx.pinMulti' : 'ctx.pin'),
          icon: icons.pin(14),
          actionId: 'pin',
          onClick: () => this.togglePinSelected(ids),
        }
      );

      if (!hasWorld || ids.some((id) => this.nodes.get(id)?.kind !== 'world')) {
        entries.push({
          type: 'item',
          label: multi ? this.i18n.t('ctx.duplicateMulti', { n: ids.filter((id) => this.nodes.get(id)?.kind !== 'world').length }) : this.i18n.t('ctx.duplicate'),
          icon: icons.copy(14),
          actionId: 'duplicate',
          onClick: () => void this.duplicateSelected(ids),
        });
      }
      if (multi) {
        entries.push({
          type: 'item',
          label: this.i18n.t('ctx.makeLink'),
          icon: icons.link(14),
          actionId: 'makeLink',
          onClick: () => this.makeLinkSelected(),
        });
      }

      if (!isRelayOnly) {
        const commonShape: NodeShape | null = nonRelayIds.every((id) => this.nodes.get(id)?.shape === hitNode.shape)
          ? hitNode.shape
          : null;
        entries.push(
          { type: 'separator' },
          { type: 'label', text: this.i18n.t('ctx.shapeLabel') },
          {
            type: 'shapes',
            current: commonShape,
            onSelect: (shape) => this.setShapeSelected(shape, nonRelayIds),
          }
        );

        if (resizableIds.length > 0) {
          const avgScale =
            resizableIds.reduce((sum, id) => sum + (this.nodes.get(id)?.sizeScale ?? 1), 0) /
            resizableIds.length;
          let sizeSnap: SpaceSnapshot | null = null;
          entries.push(
            { type: 'label', text: this.i18n.t('ctx.sizeLabel', { key: formatBinding(this.keymap.get('scale'), 'S') }) },
            {
              type: 'size',
              value: avgScale,
              onChange: (sc) => {
                if (!sizeSnap) sizeSnap = this.captureSnapshot();
                for (const id of resizableIds) {
                  const n = this.nodes.get(id);
                  if (n) n.sizeScale = sc;
                }
              },
              onCommit: () => {
                if (sizeSnap) {
                  this.pushUndo(sizeSnap);
                  sizeSnap = null;
                }
                this.cb.onGraphDirty();
              },
            }
          );
        }

        const commonColor = ids.every((id) => this.nodes.get(id)?.color === hitNode.color)
          ? hitNode.color
          : null;
        entries.push(
          { type: 'label', text: this.i18n.t('ctx.colorLabel') },
          {
            type: 'colors',
            current: commonColor,
            onSelect: (color) => this.setColorSelected(color, ids),
          }
        );
      }

      entries.push({ type: 'separator' });

      if (!multi) {
        entries.push(
          {
            type: 'item',
            label: this.i18n.t('ctx.addChild'),
            icon: icons.plus(14),
            onClick: () => {
              const ang = Math.random() * Math.PI * 2;
              this.createNoteAt(hitNode.x + Math.cos(ang) * 135, hitNode.y + Math.sin(ang) * 135, hitNode.id, 'large');
            },
          },
          {
            type: 'item',
            label: this.i18n.t('ctx.addRelayChild'),
            icon: icons.relay(14),
            onClick: () => {
              const ang = Math.random() * Math.PI * 2;
              this.createRelayAt(hitNode.x + Math.cos(ang) * 105, hitNode.y + Math.sin(ang) * 105, hitNode.id);
            },
          }
        );
        if (hitNode.parentId) {
          entries.push({
            type: 'item',
            label: this.i18n.t('ctx.detachParent'),
            icon: icons.unlink(14),
            onClick: () => this.detachParent(hitNode.id),
          });
        }
        if (hitNode.kind !== 'relay') {
          entries.push({
            type: 'item',
            label: this.i18n.t('ctx.rename'),
            icon: icons.edit(14),
            actionId: 'rename',
            onClick: () => this.startRename(hitNode.id),
          });
        }
      }

      entries.push({
        type: 'item',
        label: this.i18n.t('ctx.frame'),
        icon: icons.crosshair(14),
        actionId: 'frame',
        onClick: () => this.frameSelectedOrAll(),
      });

      entries.push({
        type: 'submenu',
        label: this.i18n.t('ctx.transformResetLabel'),
        icon: icons.reset(14),
        items: [
          {
            type: 'item',
            label: this.i18n.t('ctx.resetRotate'),
            icon: icons.reset(14),
            actionId: 'resetRotate',
            onClick: () => this.resetRotateSelected(ids),
          },
          ...(resizableIds.length > 0
            ? [
                {
                  type: 'item' as const,
                  label: this.i18n.t('ctx.resetScale'),
                  icon: icons.scale(14),
                  actionId: 'resetScale' as const,
                  onClick: () => this.resetScaleSelected(ids),
                },
              ]
            : []),
          ...(!multi && hitNode.kind === 'world'
            ? []
            : [
                {
                  type: 'item' as const,
                  label: this.i18n.t('ctx.resetPos'),
                  icon: icons.move(14),
                  actionId: 'resetPos' as const,
                  onClick: () => this.resetPosSelected(ids),
                },
              ]),
        ],
      });

      entries.push({ type: 'separator' });
      if (!multi && hitNode.kind === 'world') {
        entries.push({
          type: 'item',
          label: this.i18n.t('ctx.worldLocked'),
          icon: icons.world(14),
          disabled: true,
          onClick: () => {},
        });
      } else {
        entries.push({
          type: 'item',
          label: multi
            ? hasWorld
              ? this.i18n.t('ctx.deleteMultiKeepWorld')
              : this.i18n.t('ctx.deleteMulti', { n: ids.length })
            : hitNode.kind === 'relay'
              ? this.i18n.t('ctx.deleteRelay')
              : this.i18n.t('ctx.delete'),
          icon: icons.trash(14),
          actionId: 'delete',
          danger: true,
          onClick: () => this.deleteSelected(ids),
        });
      }

      this.contextMenu.show(e.clientX, e.clientY, entries, this.keymap, afterRebind, this.i18n);
      return;
    }

    const hitEdge = this.hitTestEdge(world.x, world.y);
    if (hitEdge) {
      const parent = this.nodes.get(hitEdge.parentId);
      const child = this.nodes.get(hitEdge.childId);
      this.contextMenu.show(
        e.clientX,
        e.clientY,
        [
          {
            type: 'item',
            label: this.i18n.t('ctx.insertRelay'),
            icon: icons.relay(14),
            onClick: () => this.insertRelayOnEdge(hitEdge.parentId, hitEdge.childId),
          },
          {
            type: 'item',
            label: this.i18n.t('ctx.detachEdge'),
            icon: icons.unlink(14),
            danger: true,
            onClick: () => this.detachParent(hitEdge.childId),
          },
          { type: 'separator' },
          {
            type: 'item',
            label: this.i18n.t('ctx.selectParent', {
              name: parent?.kind === 'relay' ? this.i18n.t('graph.relayName') : parent?.title || this.i18n.t('graph.unnamed'),
            }),
            onClick: () => this.selectNodeAndFrame(hitEdge.parentId, true),
          },
          {
            type: 'item',
            label: this.i18n.t('ctx.selectChild', {
              name: child?.kind === 'relay' ? this.i18n.t('graph.relayName') : child?.title || this.i18n.t('graph.unnamed'),
            }),
            onClick: () => this.selectNodeAndFrame(hitEdge.childId, true),
          },
        ],
        this.keymap,
        afterRebind,
        this.i18n
      );
      return;
    }

    const canvasMenu: ContextMenuEntry[] = [
      {
        type: 'submenu',
        label: this.i18n.t('ctx.addMenu'),
        icon: icons.plus(14),
        items: [
          {
            type: 'item',
            label: this.i18n.t('ctx.addOrb'),
            icon: icons.shapeLarge(14),
            actionId: 'newNote',
            onClick: () => void this.createNoteAt(world.x, world.y, null, 'large'),
          },
          {
            type: 'item',
            label: this.i18n.t('ctx.addCard'),
            icon: icons.shapeRect(14),
            onClick: () => void this.createNoteAt(world.x, world.y, null, 'rect'),
          },
          {
            type: 'item',
            label: this.i18n.t('ctx.addDot'),
            icon: icons.shapeSmall(14),
            onClick: () => void this.createNoteAt(world.x, world.y, null, 'small'),
          },
          { type: 'separator' },
          {
            type: 'item',
            label: this.i18n.t('ctx.addRelay'),
            icon: icons.relay(14),
            actionId: 'newRelay',
            onClick: () => this.createRelayAt(world.x, world.y, null),
          },
        ],
      },
      ...(this.clipboard.length > 0
        ? [
            {
              type: 'item' as const,
              label: this.i18n.t('ctx.pasteNodes', { n: this.clipboard.length }),
              icon: icons.clipboard(14),
              actionId: 'pasteNodes' as const,
              onClick: () => void this.pasteNodes(),
            },
          ]
        : []),
      { type: 'separator' },
    ];
    if (this.groupPath.length > 0) {
      canvasMenu.push({
        type: 'item',
        label: this.i18n.t('ctx.exitGroup'),
        icon: icons.arrowLeft(14),
        actionId: 'exitGroup',
        onClick: () => this.exitGroup(),
      });
    }
    canvasMenu.push(
      {
        type: 'item',
        label: this.i18n.t('ctx.fitAll'),
        icon: icons.expand(14),
        actionId: 'frame',
        onClick: () => {
          this.selectedIds.clear();
          this.primarySelectedId = null;
          this.frameSelectedOrAll();
        },
      },
      {
        type: 'item',
        label: this.i18n.t(this.physics.paused ? 'graph.resume' : 'graph.pause'),
        icon: this.physics.paused ? icons.play(13) : icons.pause(13),
        actionId: 'togglePhysics',
        onClick: () => this.togglePhysicsPause(),
      },
      {
        type: 'item',
        label: this.i18n.t(this.showToolbar ? 'ctx.toggleToolbarHide' : 'ctx.toggleToolbarShow'),
        actionId: 'toggleToolbar',
        onClick: () => this.toggleToolbar(),
      },
      { type: 'separator' },
      {
        type: 'item',
        label: this.i18n.t('ctx.exitVault'),
        icon: icons.vaultSwitch(14),
        onClick: () => this.cb.onRequestExitVault(),
      }
    );

    this.contextMenu.show(e.clientX, e.clientY, canvasMenu, this.keymap, afterRebind, this.i18n);
  }

  private handleKeyDown(e: KeyboardEvent): void {
    this.modifiers = { ctrl: e.ctrlKey, shift: e.shiftKey, alt: e.altKey };
    if (e.isComposing || this.renameInputEl) return;
    if (this.cb.shouldIgnoreShortcuts()) return;

    const lower = e.key.toLowerCase();

    if (this.knifeState) {
      if (lower === 'escape') {
        e.preventDefault();
        this.knifeState = null;
        this.suppressContextMenuUntil = performance.now() + 180;
        this.canvas.style.cursor = this.hoveredNodeId ? 'pointer' : 'default';
        this.updateModePill();
      }
      return;
    }

    if (this.boxSelectModal && lower === 'escape') {
      e.preventDefault();
      this.boxSelectModal = false;
      this.boxSelect = null;
      this.canvas.style.cursor = 'default';
      this.updateModePill();
      return;
    }

    // Active G grab modal controls
    if (this.grabState) {
      if (lower === 'escape') {
        e.preventDefault();
        this.cancelGrab(true);
      } else if (lower === 'enter' || this.keymap.matches('grab', e)) {
        e.preventDefault();
        this.confirmGrab();
      } else if (lower === 'x') {
        e.preventDefault();
        this.grabState.axisLock = this.grabState.axisLock === 'x' ? 'none' : 'x';
        this.updateModePill();
      } else if (lower === 'y') {
        e.preventDefault();
        this.grabState.axisLock = this.grabState.axisLock === 'y' ? 'none' : 'y';
        this.updateModePill();
      }
      return;
    }

    if (this.rotateState) {
      if (lower === 'escape') {
        e.preventDefault();
        this.cancelRotate();
      } else if (lower === 'enter' || this.keymap.matches('rotate', e)) {
        e.preventDefault();
        this.confirmRotate();
      }
      return;
    }

    // Active S scale modal controls
    if (this.scaleState) {
      if (lower === 'escape') {
        e.preventDefault();
        this.cancelScale();
      } else if (lower === 'enter' || this.keymap.matches('scale', e)) {
        e.preventDefault();
        this.confirmScale();
      }
      return;
    }

    // Undo / Redo (also honor standard Ctrl+Y even if redo is customized to Ctrl+Shift+Z!)
    if (this.keymap.matches('undo', e)) {
      e.preventDefault();
      this.undo();
      return;
    }
    if (this.keymap.matches('redo', e) || ((e.ctrlKey || e.metaKey) && lower === 'y')) {
      e.preventDefault();
      this.redo();
      return;
    }

    if (e.key === ' ') {
      if (!(e.target instanceof HTMLButtonElement)) {
        e.preventDefault();
        if (!this.spacePressed) {
          this.spacePressed = true;
          if (!this.isPanning) this.canvas.style.cursor = 'grab';
        }
      }
      return;
    }

    if (this.keymap.matches('toggleToolbar', e)) {
      e.preventDefault();
      this.toggleToolbar();
      return;
    }
    if (this.keymap.matches('toggleGroup', e)) {
      e.preventDefault();
      const prim = this.primarySelectedId ? this.nodes.get(this.primarySelectedId) : null;
      if (prim && prim.kind === 'note') {
        this.enterNodeGroup(prim.id);
      } else if (this.groupPath.length > 0) {
        this.exitGroup();
      }
      return;
    }
    if (this.keymap.matches('exitGroup', e)) {
      e.preventDefault();
      this.exitGroup();
      return;
    }
    if (this.keymap.matches('grab', e)) {
      if (this.selectedIds.size > 0) {
        e.preventDefault();
        this.startGrab();
      }
      return;
    }
    if (this.keymap.matches('rotate', e)) {
      if (this.selectedIds.size > 0) {
        e.preventDefault();
        this.startRotate();
      }
      return;
    }
    if (this.keymap.matches('scale', e)) {
      if (this.selectedIds.size > 0) {
        e.preventDefault();
        this.startScale();
      }
      return;
    }
    if (this.keymap.matches('pin', e)) {
      if (this.selectedIds.size > 0) {
        e.preventDefault();
        this.togglePinSelected();
      }
      return;
    }
    if (this.keymap.matches('duplicate', e)) {
      if (this.selectedIds.size > 0) {
        e.preventDefault();
        void this.duplicateSelected();
      }
      return;
    }
    if (this.keymap.matches('copyNodes', e)) {
      if (this.selectedIds.size > 0) {
        e.preventDefault();
        void this.copySelectedNodes();
      }
      return;
    }
    if (this.keymap.matches('pasteNodes', e)) {
      e.preventDefault();
      void this.pasteNodes();
      return;
    }
    if (this.keymap.matches('dissolve', e)) {
      if (this.selectedIds.size > 0) {
        e.preventDefault();
        void this.dissolveSelected();
      }
      return;
    }
    if (this.keymap.matches('addMenu', e)) {
      e.preventDefault();
      this.openAddMenu();
      return;
    }
    if (this.keymap.matches('makeLink', e)) {
      e.preventDefault();
      this.makeLinkSelected();
      return;
    }
    if (this.keymap.matches('selectLinked', e)) {
      e.preventDefault();
      this.selectLinked();
      return;
    }
    if (this.keymap.matches('invertSelect', e)) {
      e.preventDefault();
      this.invertSelection();
      return;
    }
    if (this.keymap.matches('boxSelectKey', e)) {
      e.preventDefault();
      this.startBoxSelectModal();
      return;
    }
    if (this.keymap.matches('resetPos', e)) {
      if (this.selectedIds.size > 0) {
        e.preventDefault();
        this.resetPosSelected();
      }
      return;
    }
    if (this.keymap.matches('resetRotate', e)) {
      if (this.selectedIds.size > 0) {
        e.preventDefault();
        this.resetRotateSelected();
      }
      return;
    }
    if (this.keymap.matches('resetScale', e)) {
      if (this.selectedIds.size > 0) {
        e.preventDefault();
        this.resetScaleSelected();
      }
      return;
    }
    if (this.keymap.matches('newNote', e)) {
      e.preventDefault();
      this.createNoteAt(this.pointerWorld.x, this.pointerWorld.y, this.primarySelectedId, 'large');
      return;
    }
    if (this.keymap.matches('newRelay', e)) {
      e.preventDefault();
      this.createRelayAt(this.pointerWorld.x, this.pointerWorld.y, this.primarySelectedId);
      return;
    }
    if (this.keymap.matches('delete', e) || lower === 'delete' || lower === 'backspace') {
      if (this.selectedIds.size > 0) {
        e.preventDefault();
        this.deleteSelected();
      }
      return;
    }
    if (this.keymap.matches('frame', e) || lower === 'home') {
      e.preventDefault();
      this.frameSelectedOrAll();
      return;
    }
    if (this.keymap.matches('shapeSmall', e)) {
      e.preventDefault();
      this.setShapeSelected('small');
      return;
    }
    if (this.keymap.matches('shapeLarge', e)) {
      e.preventDefault();
      this.setShapeSelected('large');
      return;
    }
    if (this.keymap.matches('shapeRect', e)) {
      e.preventDefault();
      this.setShapeSelected('rect');
      return;
    }
    if (this.keymap.matches('deselectAll', e)) {
      e.preventDefault();
      this.selectedIds.clear();
      this.primarySelectedId = null;
      this.cb.onSelectionChange([], null, this.groupPath.length > 0);
      this.updateModePill();
      return;
    }
    if (lower === 'escape') {
      e.preventDefault();
      // Anti-misclick smart Esc:
      // 1) If nodes selected -> deselect first with helpful hint
      // 2) If nothing selected & inside subgroup -> exit current subgroup ONLY
      // 3) If nothing selected & at root -> exit current vault back to Launcher
      if (this.selectedIds.size > 0) {
        this.selectedIds.clear();
        this.primarySelectedId = null;
        this.cb.onSelectionChange([], null, this.groupPath.length > 0);
        this.updateModePill();
        this.cb.onToast(this.i18n.t(this.groupPath.length > 0 ? 'toast.escExitGroup' : 'toast.escExitVault'));
      } else if (this.groupPath.length > 0) {
        this.exitGroup();
      } else {
        this.cb.onRequestExitVault();
      }
      return;
    }
    if (this.keymap.matches('selectAll', e)) {
      e.preventDefault();
      for (const id of this.nodes.keys()) this.selectedIds.add(id);
      this.primarySelectedId =
        this.primarySelectedId && this.selectedIds.has(this.primarySelectedId)
          ? this.primarySelectedId
          : Array.from(this.selectedIds)[0] ?? null;
      this.cb.onSelectionChange(Array.from(this.selectedIds), this.primarySelectedId, this.groupPath.length > 0);
      this.updateModePill();
      return;
    }
    if (this.keymap.matches('rename', e)) {
      if (this.primarySelectedId) {
        e.preventDefault();
        this.startRename(this.primarySelectedId);
      }
      return;
    }
    if (this.keymap.matches('togglePhysics', e)) {
      e.preventDefault();
      this.togglePhysicsPause();
    }
  }

  private handleKeyUp(e: KeyboardEvent): void {
    this.modifiers = { ctrl: e.ctrlKey, shift: e.shiftKey, alt: e.altKey };
    if (!e.shiftKey || e.key === 'Shift') {
      if (this.grabState) this.grabState.shiftFineArmed = true;
      if (this.rotateState) this.rotateState.shiftSnapArmed = true;
      if (this.scaleState) this.scaleState.shiftSnapArmed = true;
    }
    if (e.key === ' ') {
      this.spacePressed = false;
      if (!this.isPanning) this.canvas.style.cursor = this.hoveredNodeId ? 'pointer' : 'default';
    }
  }

  private updateModePill(): void {
    const t = (k: string, v?: Record<string, string | number>) => this.i18n.t(k, v);
    if (this.knifeState) {
      const n = this.knifeState.hits.length;
      const isCut = this.knifeState.mode === 'cut';
      const dotStyle = isCut ? 'background:var(--color-danger)' : '';
      const text = isCut
        ? n > 0
          ? t('pill.knifeCut', { n })
          : t('pill.knifeCutEmpty')
        : n > 0
          ? t('pill.knifeReroute', { n })
          : t('pill.knifeRerouteEmpty');
      this.modePillEl.innerHTML = `<span class="mode-dot" style="${dotStyle}"></span><span>${text}</span>`;
      this.modePillEl.classList.add('visible');
      return;
    }
    if (this.boxSelectModal) {
      this.modePillEl.innerHTML = `<span class="mode-dot"></span><span>${t('pill.boxSelectModal')}</span>`;
      this.modePillEl.classList.add('visible');
      return;
    }
    if (this.grabState) {
      const axis = this.grabState.axisLock;
      const dotCls = axis === 'x' ? 'axis-x' : axis === 'y' ? 'axis-y' : '';
      const axisText = axis === 'x' ? t('pill.axisX') : axis === 'y' ? t('pill.axisY') : '';
      const countText = this.grabState.nodeIds.length > 1 ? ` (${this.grabState.nodeIds.length})` : '';
      const hint = t(this.grabState.isDirectDrag ? 'pill.grabDirectHint' : 'pill.grabModalHint');
      this.modePillEl.innerHTML = `<span class="mode-dot ${dotCls}"></span><span>${t('pill.grab', { count: countText, axis: axisText, hint })}</span>`;
      this.modePillEl.classList.add('visible');
      return;
    }
    if (this.rotateState) {
      const deg = ((this.rotateState.currentDelta * 180) / Math.PI).toFixed(1);
      const sign = Number(deg) > 0 ? '+' : '';
      const scope = this.rotateState.mode === 'self' ? ` ${t('pill.rotateSelf')}` : ` (${this.rotateState.nodeIds.length})`;
      this.modePillEl.innerHTML = `<span class="mode-dot"></span><span>${t('pill.rotate', { scope, deg: `${sign}${deg}` })}</span>`;
      this.modePillEl.classList.add('visible');
      return;
    }
    if (this.scaleState) {
      const pct = Math.round(this.scaleState.currentFactor * 100);
      this.modePillEl.innerHTML = `<span class="mode-dot"></span><span>${t('pill.scale', { pct })}</span>`;
      this.modePillEl.classList.add('visible');
      return;
    }
    if (this.wirePending?.dragging) {
      const src = this.nodes.get(this.wirePending.nodeId);
      const target = this.wirePending.targetNodeId ? this.nodes.get(this.wirePending.targetNodeId) : null;
      const targetName = target ? (target.kind === 'relay' ? t('graph.relayName') : target.title || t('graph.unnamed')) : '';
      const text = target
        ? this.wirePending.isValidTarget
          ? t('pill.wireValid', { name: targetName })
          : src?.kind === 'world'
            ? t('pill.wireWorldErr')
            : t('pill.wireCycleErr')
        : t('pill.wireEmpty');
      const dotStyle = target && !this.wirePending.isValidTarget ? 'background:var(--color-danger)' : '';
      this.modePillEl.innerHTML = `<span class="mode-dot" style="${dotStyle}"></span><span>${text}</span>`;
      this.modePillEl.classList.add('visible');
      return;
    }
    if (this.selectedIds.size > 1) {
      this.modePillEl.innerHTML = `<span class="mode-dot"></span><span>${t('pill.multi', { n: this.selectedIds.size })}</span>`;
      this.modePillEl.classList.add('visible');
      return;
    }
    this.modePillEl.classList.remove('visible');
  }

  private updateTooltip(): void {
    const t = (k: string, v?: Record<string, string | number>) => this.i18n.t(k, v);
    if (this.wirePending?.dragging) {
      if (this.wirePending.targetNodeId) {
        const target = this.nodes.get(this.wirePending.targetNodeId);
        if (target) {
          const topOffset = target.kind !== 'relay' && target.shape === 'rect' ? target.animH / 2 + 10 : target.animR + 10;
          const s = this.worldToScreen(target.x, target.y - topOffset);
          const tName = target.kind === 'relay' ? t('graph.relayName') : target.title || t('graph.unnamed');
          this.tooltipEl.textContent = this.wirePending.isValidTarget ? t('pill.tipParent', { name: tName }) : t('pill.tipCantLink');
          this.tooltipEl.className = `graph-tooltip js-tooltip visible ${this.wirePending.isValidTarget ? 'accent' : 'danger'}`;
          this.tooltipEl.style.left = `${s.x}px`;
          this.tooltipEl.style.top = `${s.y}px`;
          return;
        }
      }
      this.tooltipEl.classList.remove('visible');
      return;
    }

    if (this.hoveredNodeId) {
      const n = this.nodes.get(this.hoveredNodeId);
      if (!n || n.kind === 'relay') {
        this.tooltipEl.classList.remove('visible');
        return;
      }
      const childGroupCount = this.getSubgroupCount(n);
      if (n.shape === 'small' || n.kind === 'world' || n.title.length > 10 || childGroupCount > 0) {
        const topOffset = n.shape === 'rect' ? n.animH / 2 + 10 : n.animR + 10;
        const s = this.worldToScreen(n.x, n.y - topOffset);
        const baseTitle = n.title || t('graph.unnamed');
        const suffix =
          n.kind === 'world'
            ? this.groupPath.length > 0
              ? t('graph.tipGroupIntro')
              : baseTitle === t('graph.worldCenter')
                ? ''
                : t('graph.tipWorld')
            : childGroupCount > 0
              ? t('graph.tipSubCount', { n: childGroupCount })
              : n.pinned
                ? t('graph.tipPinned')
                : '';
        this.tooltipEl.textContent = `${baseTitle}${suffix}`;
        this.tooltipEl.className = 'graph-tooltip js-tooltip visible';
        this.tooltipEl.style.left = `${clamp(s.x, 90, this.width - 90)}px`;
        this.tooltipEl.style.top = `${Math.max(36, s.y)}px`;
        return;
      }
    }
    this.tooltipEl.classList.remove('visible');
  }

  private getSubgroupCount(n: GraphNodeData): number {
    if (n.kind !== 'note' || !n.childGraph) return 0;
    return Object.values(n.childGraph.nodes).filter((c) => c.kind !== 'world').length;
  }

  // ==================== PHYSICS STEP ====================
  private stepPhysics(dt: number): void {
    const scale = dt * 60;
    const arr = Array.from(this.nodes.values());
    const grabbedSet = new Set(this.grabState?.nodeIds ?? []);
    const rotatingSet = new Set(this.rotateState?.nodeIds ?? []);

    const camLerp = 1 - Math.pow(0.001, dt);
    if (!this.isPanning && !this.isZoomDragging) {
      this.camera.x += (this.targetCamera.x - this.camera.x) * Math.min(1, camLerp * 0.65);
      this.camera.y += (this.targetCamera.y - this.camera.y) * Math.min(1, camLerp * 0.65);
      this.camera.zoom += (this.targetCamera.zoom - this.camera.zoom) * Math.min(1, camLerp * 0.72);
    }
    this.zoomBadgeEl.textContent = `${Math.round(this.camera.zoom * 100)}%`;

    const animK = 1 - Math.pow(0.0005, dt);
    for (const n of arr) {
      const target = this.computeTargetDims(n);
      n.animR += (target.r - n.animR) * animK;
      n.animW += (target.w - n.animW) * animK;
      n.animH += (target.h - n.animH) * animK;
      if (n.spawnGlow > 0.005) n.spawnGlow *= Math.pow(0.04, dt);
      else n.spawnGlow = 0;

      if (n.returnTarget) {
        const dx = n.returnTarget.x - n.x;
        const dy = n.returnTarget.y - n.y;
        n.x += dx * Math.min(1, dt * 16);
        n.y += dy * Math.min(1, dt * 16);
        if (Math.hypot(dx, dy) < 0.4) {
          n.x = n.returnTarget.x;
          n.y = n.returnTarget.y;
          n.returnTarget = undefined;
        }
      }
    }

    for (let i = this.pulses.length - 1; i >= 0; i--) {
      this.pulses[i].t += dt * 1.9;
      if (this.pulses[i].t >= 1) this.pulses.splice(i, 1);
    }

    if (this.grabState) {
      const stepDx = this.pointerWorld.x - this.grabState.lastMouseWorld.x;
      const stepDy = this.pointerWorld.y - this.grabState.lastMouseWorld.y;
      this.grabState.lastMouseWorld.x = this.pointerWorld.x;
      this.grabState.lastMouseWorld.y = this.pointerWorld.y;
      const fineScale = this.modifiers.shift && this.grabState.shiftFineArmed ? 0.25 : 1;
      this.grabState.accumDx += stepDx * fineScale;
      this.grabState.accumDy += stepDy * fineScale;
      let mdx = this.grabState.accumDx;
      let mdy = this.grabState.accumDy;
      if (this.grabState.axisLock === 'x') mdy = 0;
      if (this.grabState.axisLock === 'y') mdx = 0;

      const stiffness = this.physics.grabStiffness;
      const damping = Math.pow(this.physics.grabDamping, scale);
      for (const id of this.grabState.nodeIds) {
        const n = this.nodes.get(id);
        const orig = this.grabState.origins.get(id);
        if (!n || !orig) continue;
        let tx = orig.x + mdx;
        let ty = orig.y + mdy;
        if (this.modifiers.ctrl) {
          tx = Math.round(tx / 32) * 32;
          ty = Math.round(ty / 32) * 32;
        }
        n.gx = (n.gx + (tx - n.x) * stiffness * scale) * damping;
        n.gy = (n.gy + (ty - n.y) * stiffness * scale) * damping;
        n.x += n.gx * scale;
        n.y += n.gy * scale;
        n.vx = 0;
        n.vy = 0;
      }
    }

    if (!this.physics.paused) {
      const repel = this.physics.repelStrength;
      const centerK = this.physics.centerStrength;
      const linkGap = this.physics.linkDistance;
      const linkK = this.physics.linkStrength;
      const velDamp = Math.pow(this.physics.velocityDamping, scale);

      // Compute nodes connected (directly or transitively) to a pinned/world anchor.
      // Anchored clusters stay centered on their own anchor rather than being pulled to (0, 0).
      const anchoredIds = new Set<string>();
      if (centerK > 0) {
        const adj = new Map<string, string[]>();
        const queue: string[] = [];
        for (const n of arr) {
          if (n.pinned || n.kind === 'world' || grabbedSet.has(n.id)) {
            anchoredIds.add(n.id);
            queue.push(n.id);
          }
          if (n.parentId && this.nodes.has(n.parentId)) {
            let aList = adj.get(n.id);
            if (!aList) { aList = []; adj.set(n.id, aList); }
            aList.push(n.parentId);
            let pList = adj.get(n.parentId);
            if (!pList) { pList = []; adj.set(n.parentId, pList); }
            pList.push(n.id);
          }
        }
        while (queue.length > 0) {
          const cur = queue.shift()!;
          const neighbors = adj.get(cur);
          if (!neighbors) continue;
          for (const nb of neighbors) {
            if (!anchoredIds.has(nb)) {
              anchoredIds.add(nb);
              queue.push(nb);
            }
          }
        }
      }

      const maxRepelRange = Math.max(260, linkGap * 2.2);

      for (let i = 0; i < arr.length; i++) {
        const a = arr[i];
        const aFixed = a.pinned || grabbedSet.has(a.id) || rotatingSet.has(a.id) || !!a.returnTarget;
        const aBoost = a.kind === 'relay' ? 0.65 : a.shape === 'small' ? 1 : a.shape === 'large' ? 1.45 * a.sizeScale : 1.4 * a.sizeScale;
        const aEffR = this.nodeEffectiveRadius(a);
        for (let j = i + 1; j < arr.length; j++) {
          const b = arr[j];
          const bFixed = b.pinned || grabbedSet.has(b.id) || rotatingSet.has(b.id) || !!b.returnTarget;
          if (aFixed && bFixed) continue;

          let dx = b.x - a.x;
          let dy = b.y - a.y;
          let d2 = dx * dx + dy * dy;
          if (d2 < 0.01) {
            dx = (Math.random() - 0.5) * 2;
            dy = (Math.random() - 0.5) * 2;
            d2 = dx * dx + dy * dy;
          }
          const d = Math.sqrt(d2);
          const bEffR = this.nodeEffectiveRadius(b);
          const range = maxRepelRange + aEffR + bEffR;
          if (d >= range) continue;
          // Smoothly taper repulsion to zero at comfort range so free nodes come to a calm rest
          const falloff = 1 - d / range;
          const bBoost = b.kind === 'relay' ? 0.65 : b.shape === 'small' ? 1 : b.shape === 'large' ? 1.45 * b.sizeScale : 1.4 * b.sizeScale;
          const strength = ((repel * 0.5 * (aBoost + bBoost)) / (d2 + 950)) * falloff * falloff;
          const f = Math.min(strength, 5.5) * scale;
          const fx = (dx / d) * f;
          const fy = (dy / d) * f;

          if (!aFixed && !bFixed) {
            a.vx -= fx;
            a.vy -= fy;
            b.vx += fx;
            b.vy += fy;
          } else if (aFixed && !bFixed) {
            b.vx += fx * (grabbedSet.has(a.id) ? 1.9 : 1.4);
            b.vy += fy * (grabbedSet.has(a.id) ? 1.9 : 1.4);
          } else if (!aFixed && bFixed) {
            a.vx -= fx * (grabbedSet.has(b.id) ? 1.9 : 1.4);
            a.vy -= fy * (grabbedSet.has(b.id) ? 1.9 : 1.4);
          }
        }
      }

      for (const child of arr) {
        if (!child.parentId) continue;
        const parent = this.nodes.get(child.parentId);
        if (!parent) continue;
        const pFixed = parent.pinned || grabbedSet.has(parent.id) || rotatingSet.has(parent.id) || !!parent.returnTarget;
        const cFixed = child.pinned || grabbedSet.has(child.id) || rotatingSet.has(child.id) || !!child.returnTarget;
        if (pFixed && cFixed) continue;

        const dx = child.x - parent.x;
        const dy = child.y - parent.y;
        const d = Math.hypot(dx, dy) || 0.001;
        const gapMul = parent.kind === 'relay' || child.kind === 'relay' ? 0.72 : 1;
        const rest = linkGap * gapMul + this.nodeEffectiveRadius(parent) + this.nodeEffectiveRadius(child) * 0.8;
        const force = (d - rest) * linkK * 0.5 * scale;
        const fx = (dx / d) * force;
        const fy = (dy / d) * force;

        if (!pFixed && !cFixed) {
          parent.vx += fx;
          parent.vy += fy;
          child.vx -= fx;
          child.vy -= fy;
        } else if (pFixed && !cFixed) {
          child.vx -= fx * 1.5;
          child.vy -= fy * 1.5;
        } else if (!pFixed && cFixed) {
          parent.vx += fx * 1.5;
          parent.vy += fy * 1.5;
        }
      }

      for (const n of arr) {
        const fixed = n.pinned || grabbedSet.has(n.id) || rotatingSet.has(n.id) || !!n.returnTarget;
        if (fixed) {
          n.vx = 0;
          n.vy = 0;
          continue;
        }
        if (centerK > 0 && !anchoredIds.has(n.id)) {
          const cDist = Math.hypot(n.x, n.y);
          if (cDist > 1) {
            const cForce = Math.min(cDist * centerK, 0.35) * scale;
            n.vx -= (n.x / cDist) * cForce;
            n.vy -= (n.y / cDist) * cForce;
          }
        }
        n.vx *= velDamp;
        n.vy *= velDamp;
        const speed = Math.hypot(n.vx, n.vy);
        if (speed < 0.025) {
          n.vx = 0;
          n.vy = 0;
        } else if (speed > 26) {
          const cap = 26 / speed;
          n.vx *= cap;
          n.vy *= cap;
        }
        n.x += n.vx * scale;
        n.y += n.vy * scale;
      }

      for (let i = 0; i < arr.length; i++) {
        const a = arr[i];
        const aFixed = a.pinned || grabbedSet.has(a.id) || rotatingSet.has(a.id) || !!a.returnTarget;
        for (let j = i + 1; j < arr.length; j++) {
          const b = arr[j];
          const bFixed = b.pinned || grabbedSet.has(b.id) || rotatingSet.has(b.id) || !!b.returnTarget;
          if (aFixed && bFixed) continue;
          this.resolveCollision(a, b, aFixed, bFixed);
        }
      }
    } else if (this.grabState) {
      for (const gid of this.grabState.nodeIds) {
        const g = this.nodes.get(gid);
        if (!g) continue;
        for (const other of arr) {
          if (other.id === g.id || other.pinned || grabbedSet.has(other.id)) continue;
          this.resolveCollision(g, other, true, false);
        }
      }
    }
  }

  private resolveCollision(a: RuntimeNode, b: RuntimeNode, aFixed: boolean, bFixed: boolean): void {
    const pad = a.kind === 'relay' || b.kind === 'relay' ? 10 : 14;
    const aIsRect = a.kind !== 'relay' && a.shape === 'rect';
    const bIsRect = b.kind !== 'relay' && b.shape === 'rect';
    const ahw = aIsRect ? a.animW / 2 : a.animR;
    const ahh = aIsRect ? a.animH / 2 : a.animR;
    const bhw = bIsRect ? b.animW / 2 : b.animR;
    const bhh = bIsRect ? b.animH / 2 : b.animR;

    const dx = b.x - a.x;
    const dy = b.y - a.y;
    let overlap = 0;
    let nx = 0;
    let ny = 0;

    if (!aIsRect && !bIsRect) {
      const dist = Math.hypot(dx, dy) || 0.001;
      const minDist = a.animR + b.animR + pad;
      if (dist >= minDist) return;
      overlap = minDist - dist;
      nx = dx / dist;
      ny = dy / dist;
    } else {
      const px = ahw + bhw + pad - Math.abs(dx);
      const py = ahh + bhh + pad - Math.abs(dy);
      if (px <= 0 || py <= 0) return;
      if (px < py) {
        overlap = px;
        nx = dx < 0 ? -1 : 1;
      } else {
        overlap = py;
        ny = dy < 0 ? -1 : 1;
      }
    }

    const push = overlap * 0.42;
    if (!aFixed && !bFixed) {
      a.x -= nx * push * 0.5;
      a.y -= ny * push * 0.5;
      b.x += nx * push * 0.5;
      b.y += ny * push * 0.5;
    } else if (aFixed && !bFixed) {
      b.x += nx * push * 1.15;
      b.y += ny * push * 1.15;
      b.vx += nx * 0.35;
      b.vy += ny * 0.35;
    } else if (!aFixed && bFixed) {
      a.x -= nx * push * 1.15;
      a.y -= ny * push * 1.15;
      a.vx -= nx * 0.35;
      a.vy -= ny * 0.35;
    }
  }

  // ==================== RENDERING ====================
  private loop(now: number): void {
    const dt = Math.min(0.033, Math.max(0.001, (now - this.lastTime) / 1000));
    this.lastTime = now;
    this.stepPhysics(dt);
    this.render();
    this.rafId = requestAnimationFrame((t) => this.loop(t));
  }

  private render(): void {
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    ctx.fillStyle = this.themeColors.bg;
    ctx.fillRect(0, 0, this.width, this.height);
    this.drawDotGrid(ctx);

    ctx.save();
    ctx.translate(this.width / 2, this.height / 2);
    ctx.scale(this.camera.zoom, this.camera.zoom);
    ctx.translate(-this.camera.x, -this.camera.y);

    // Axis guide during G grab
    if (this.grabState && this.grabState.axisLock !== 'none') {
      const firstOrig = this.grabState.origins.get(this.grabState.nodeIds[0]);
      if (firstOrig) {
        ctx.save();
        ctx.lineWidth = 1.5 / this.camera.zoom;
        ctx.setLineDash([7 / this.camera.zoom, 5 / this.camera.zoom]);
        const span = 12000;
        if (this.grabState.axisLock === 'x') {
          ctx.strokeStyle = hexToRgba(this.themeColors.axisX, 0.72);
          ctx.beginPath();
          ctx.moveTo(firstOrig.x - span, firstOrig.y);
          ctx.lineTo(firstOrig.x + span, firstOrig.y);
          ctx.stroke();
        } else {
          ctx.strokeStyle = hexToRgba(this.themeColors.axisY, 0.72);
          ctx.beginPath();
          ctx.moveTo(firstOrig.x, firstOrig.y - span);
          ctx.lineTo(firstOrig.x, firstOrig.y + span);
          ctx.stroke();
        }
        ctx.restore();
      }
    }

    if (this.rotateState) {
      const { pivot, startMouseAngle, currentDelta } = this.rotateState;
      ctx.save();
      ctx.strokeStyle = hexToRgba(this.themeColors.accent, 0.58);
      ctx.lineWidth = 1.4 / this.camera.zoom;
      ctx.setLineDash([4 / this.camera.zoom, 4 / this.camera.zoom]);
      ctx.beginPath();
      ctx.moveTo(pivot.x, pivot.y);
      ctx.lineTo(this.pointerWorld.x, this.pointerWorld.y);
      ctx.stroke();

      ctx.setLineDash([]);
      const arcR = Math.min(60, Math.max(26, Math.hypot(this.pointerWorld.x - pivot.x, this.pointerWorld.y - pivot.y) * 0.45));
      ctx.beginPath();
      ctx.arc(pivot.x, pivot.y, arcR, startMouseAngle, startMouseAngle + currentDelta, currentDelta < 0);
      ctx.strokeStyle = hexToRgba(this.themeColors.accent, 0.72);
      ctx.stroke();
      ctx.restore();
    }

    // Scale guide line during S scale mode
    if (this.scaleState) {
      ctx.save();
      ctx.strokeStyle = hexToRgba(this.themeColors.accent, 0.55);
      ctx.lineWidth = 1.4 / this.camera.zoom;
      ctx.setLineDash([4 / this.camera.zoom, 4 / this.camera.zoom]);
      ctx.beginPath();
      ctx.moveTo(this.scaleState.centerWorld.x, this.scaleState.centerWorld.y);
      ctx.lineTo(this.pointerWorld.x, this.pointerWorld.y);
      ctx.stroke();
      ctx.restore();
    }

    const focusId = this.hoveredNodeId ?? this.primarySelectedId;
    const neighborIds = new Set<string>();
    if (focusId) {
      neighborIds.add(focusId);
      const fn = this.nodes.get(focusId);
      if (fn?.parentId) neighborIds.add(fn.parentId);
      for (const n of this.nodes.values()) {
        if (n.parentId === focusId) neighborIds.add(n.id);
      }
    }
    const dimOthers = !!focusId && !this.wirePending?.dragging && !this.grabState && !this.rotateState && !this.scaleState && this.selectedIds.size <= 1;

    this.drawEdges(ctx, focusId, dimOthers);

    for (const p of this.pulses) {
      const a = this.nodes.get(p.fromId);
      const b = this.nodes.get(p.toId);
      if (!a || !b) continue;
      const start = this.pointOnNodeBoundary(a, b.x, b.y);
      const end = this.pointOnNodeBoundary(b, a.x, a.y);
      ctx.beginPath();
      ctx.arc(start.x + (end.x - start.x) * p.t, start.y + (end.y - start.y) * p.t, 4.5 / Math.sqrt(this.camera.zoom), 0, Math.PI * 2);
      ctx.fillStyle = hexToRgba(this.themeColors.accent, 1 - p.t);
      ctx.fill();
    }

    if (this.grabState) {
      let mdx = this.grabState.accumDx;
      let mdy = this.grabState.accumDy;
      if (this.grabState.axisLock === 'x') mdy = 0;
      if (this.grabState.axisLock === 'y') mdx = 0;
      ctx.save();
      ctx.strokeStyle = hexToRgba(this.themeColors.accent, 0.55);
      ctx.lineWidth = 1.4 / this.camera.zoom;
      ctx.setLineDash([4 / this.camera.zoom, 4 / this.camera.zoom]);
      for (const id of this.grabState.nodeIds) {
        const n = this.nodes.get(id);
        const orig = this.grabState.origins.get(id);
        if (!n || !orig) continue;
        let tx = orig.x + mdx;
        let ty = orig.y + mdy;
        if (this.modifiers.ctrl) {
          tx = Math.round(tx / 32) * 32;
          ty = Math.round(ty / 32) * 32;
        }
        if (Math.hypot(tx - n.x, ty - n.y) > 2) {
          ctx.beginPath();
          ctx.moveTo(n.x, n.y);
          ctx.lineTo(tx, ty);
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(tx, ty, 3 / this.camera.zoom, 0, Math.PI * 2);
          ctx.fillStyle = hexToRgba(this.themeColors.accent, 0.72);
          ctx.fill();
        }
      }
      ctx.restore();
    }

    const orderedNodes = Array.from(this.nodes.values()).sort((a, b) => {
      const sa = (this.selectedIds.has(a.id) ? 2 : 0) + (a.id === this.hoveredNodeId ? 4 : 0);
      const sb = (this.selectedIds.has(b.id) ? 2 : 0) + (b.id === this.hoveredNodeId ? 4 : 0);
      return sa - sb;
    });

    for (const n of orderedNodes) {
      const isDimmed = dimOthers && !neighborIds.has(n.id);
      const isWireTarget = this.wirePending?.dragging && this.wirePending.targetNodeId === n.id;
      this.drawNode(ctx, n, isDimmed, !!isWireTarget, this.wirePending?.isValidTarget ?? false);
    }

    if (this.wirePending?.dragging) {
      const src = this.nodes.get(this.wirePending.nodeId);
      if (src) {
        const target = this.wirePending.targetNodeId ? this.nodes.get(this.wirePending.targetNodeId) : null;
        const end = target
          ? this.pointOnNodeBoundary(target, src.x, src.y, 4)
          : { x: this.pointerWorld.x, y: this.pointerWorld.y };
        const start = this.pointOnNodeBoundary(src, end.x, end.y);
        const wireColor = target
          ? this.wirePending.isValidTarget
            ? this.themeColors.accent
            : this.themeColors.danger
          : this.themeColors.accent;
        ctx.save();
        ctx.strokeStyle = wireColor;
        ctx.lineWidth = 2.4 / Math.sqrt(this.camera.zoom);
        ctx.shadowColor = wireColor;
        ctx.shadowBlur = 12;
        const dx = end.x - start.x;
        const dy = end.y - start.y;
        const bend = Math.min(80, Math.hypot(dx, dy) * 0.28);
        const c1x = start.x + dx * 0.35;
        const c1y = start.y + dy * 0.1 - bend * 0.2;
        const c2x = end.x - dx * 0.35;
        const c2y = end.y - dy * 0.1 + bend * 0.2;
        ctx.beginPath();
        ctx.moveTo(start.x, start.y);
        ctx.bezierCurveTo(c1x, c1y, c2x, c2y, end.x, end.y);
        ctx.stroke();
        const ang = Math.atan2(end.y - c2y, end.x - c2x);
        const ah = 9 / Math.sqrt(this.camera.zoom);
        ctx.fillStyle = wireColor;
        ctx.beginPath();
        ctx.moveTo(end.x, end.y);
        ctx.lineTo(end.x - Math.cos(ang - 0.45) * ah, end.y - Math.sin(ang - 0.45) * ah);
        ctx.lineTo(end.x - Math.cos(ang + 0.45) * ah, end.y - Math.sin(ang + 0.45) * ah);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }
    }

    if (this.knifeState) {
      const { mode, points, hits } = this.knifeState;
      const knifeColor = mode === 'cut' ? this.themeColors.danger : this.themeColors.accent;
      ctx.save();
      for (const h of hits) {
        const m = 6.5 / Math.sqrt(this.camera.zoom);
        if (mode === 'cut') {
          ctx.strokeStyle = this.themeColors.danger;
          ctx.lineWidth = 2.4 / Math.sqrt(this.camera.zoom);
          ctx.beginPath();
          ctx.moveTo(h.x - m, h.y - m);
          ctx.lineTo(h.x + m, h.y + m);
          ctx.moveTo(h.x + m, h.y - m);
          ctx.lineTo(h.x - m, h.y + m);
          ctx.stroke();
        } else {
          ctx.fillStyle = this.themeColors.bg;
          ctx.strokeStyle = this.themeColors.accent;
          ctx.lineWidth = 2.0 / Math.sqrt(this.camera.zoom);
          ctx.beginPath();
          ctx.moveTo(h.x, h.y - m);
          ctx.lineTo(h.x + m, h.y);
          ctx.lineTo(h.x, h.y + m);
          ctx.lineTo(h.x - m, h.y);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
        }
      }
      if (points.length >= 2) {
        ctx.strokeStyle = knifeColor;
        ctx.lineWidth = 2.0 / Math.sqrt(this.camera.zoom);
        ctx.setLineDash([6 / this.camera.zoom, 4 / this.camera.zoom]);
        ctx.shadowColor = knifeColor;
        ctx.shadowBlur = 8;
        ctx.beginPath();
        ctx.moveTo(points[0].x, points[0].y);
        for (let i = 1; i < points.length; i++) {
          ctx.lineTo(points[i].x, points[i].y);
        }
        ctx.stroke();
      }
      ctx.restore();
    }

    ctx.restore();

    if (this.boxSelect?.active) {
      const x = Math.min(this.boxSelect.startSX, this.boxSelect.currSX);
      const y = Math.min(this.boxSelect.startSY, this.boxSelect.currSY);
      const w = Math.abs(this.boxSelect.currSX - this.boxSelect.startSX);
      const h = Math.abs(this.boxSelect.currSY - this.boxSelect.startSY);
      ctx.save();
      ctx.fillStyle = hexToRgba(this.themeColors.accent, 0.12);
      ctx.strokeStyle = hexToRgba(this.themeColors.accent, 0.7);
      ctx.lineWidth = 1.25;
      ctx.fillRect(x, y, w, h);
      ctx.strokeRect(x, y, w, h);
      ctx.restore();
    }
  }

  private drawDotGrid(ctx: CanvasRenderingContext2D): void {
    let step = 32 * this.camera.zoom;
    while (step < 18) step *= 2;
    while (step > 64) step /= 2;
    const ox = (this.width / 2 - this.camera.x * this.camera.zoom) % step;
    const oy = (this.height / 2 - this.camera.y * this.camera.zoom) % step;
    ctx.fillStyle = this.themeColors.dot;
    const r = this.camera.zoom > 0.7 ? 1.15 : 0.9;
    for (let x = ox; x < this.width; x += step) {
      for (let y = oy; y < this.height; y += step) {
        ctx.fillRect(x - r * 0.5, y - r * 0.5, r, r);
      }
    }
  }

  private drawEdges(ctx: CanvasRenderingContext2D, focusId: string | null, dimOthers: boolean): void {
    for (const child of this.nodes.values()) {
      if (!child.parentId) continue;
      const parent = this.nodes.get(child.parentId);
      if (!parent) continue;

      const isFocus = focusId === parent.id || focusId === child.id;
      const isHovered = this.hoveredEdge?.parentId === parent.id && this.hoveredEdge?.childId === child.id;
      const isKnifeHit = this.knifeState?.hits.some((h) => h.childId === child.id && h.parentId === parent.id) ?? false;

      const start = this.pointOnNodeBoundary(parent, child.x, child.y, 1);
      const end = this.pointOnNodeBoundary(child, parent.x, parent.y, 2);

      ctx.save();
      if (isKnifeHit) {
        const hitColor = this.knifeState?.mode === 'cut' ? this.themeColors.danger : this.themeColors.accent;
        ctx.strokeStyle = hitColor;
        ctx.lineWidth = 2.8 / Math.sqrt(this.camera.zoom);
        ctx.shadowColor = hitColor;
        ctx.shadowBlur = 10;
      } else if (isHovered || isFocus) {
        ctx.strokeStyle = hexToRgba(
          isHovered ? this.themeColors.accent : parent.color || this.themeColors.accent,
          isHovered ? 0.95 : 0.72
        );
        ctx.lineWidth = (isHovered ? 2.4 : 1.7) / Math.sqrt(this.camera.zoom);
      } else {
        ctx.strokeStyle = dimOthers ? this.themeColors.edgeMuted : this.themeColors.edge;
        ctx.lineWidth = 1.25 / Math.sqrt(this.camera.zoom);
      }
      ctx.beginPath();
      ctx.moveTo(start.x, start.y);
      ctx.lineTo(end.x, end.y);
      ctx.stroke();

      if (this.physics.showArrows && Math.hypot(end.x - start.x, end.y - start.y) > 22) {
        const ang = Math.atan2(end.y - start.y, end.x - start.x);
        const arrowLen = 7 / Math.sqrt(this.camera.zoom);
        ctx.fillStyle = ctx.strokeStyle;
        ctx.beginPath();
        ctx.moveTo(end.x, end.y);
        ctx.lineTo(end.x - Math.cos(ang - 0.42) * arrowLen, end.y - Math.sin(ang - 0.42) * arrowLen);
        ctx.lineTo(end.x - Math.cos(ang + 0.42) * arrowLen, end.y - Math.sin(ang + 0.42) * arrowLen);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
    }
  }

  private drawNode(
    ctx: CanvasRenderingContext2D,
    n: RuntimeNode,
    isDimmed: boolean,
    isWireTarget: boolean,
    isValidWireTarget: boolean
  ): void {
    const isSelected = this.selectedIds.has(n.id);
    const isHovered = this.hoveredNodeId === n.id;
    const isGrabbed = this.grabState?.nodeIds.includes(n.id) ?? false;
    const accent = n.color || this.themeColors.accent;
    const subCount = this.getSubgroupCount(n);

    ctx.save();
    ctx.globalAlpha = isDimmed ? (this.themeColors.isDark ? 0.32 : 0.44) : 1;

    // 1. RELAY TRANSIT NODE (Minimal hollow diamond reroute junction!)
    if (n.kind === 'relay') {
      const r = 7.5;
      if (isWireTarget) {
        ctx.beginPath();
        ctx.arc(n.x, n.y, r + 6, 0, Math.PI * 2);
        ctx.strokeStyle = isValidWireTarget ? this.themeColors.accent : this.themeColors.danger;
        ctx.lineWidth = 2.2 / Math.sqrt(this.camera.zoom);
        ctx.stroke();
      }
      if (isSelected || isHovered || isGrabbed || n.spawnGlow > 0.02) {
        ctx.beginPath();
        ctx.arc(n.x, n.y, r + 5 + n.spawnGlow * 6, 0, Math.PI * 2);
        ctx.fillStyle = hexToRgba(accent, 0.18 + n.spawnGlow * 0.18);
        ctx.fill();
      }
      if (n.pinned) {
        ctx.save();
        ctx.beginPath();
        ctx.arc(n.x, n.y, r + 4.5, 0, Math.PI * 2);
        ctx.strokeStyle = hexToRgba(accent, 0.65);
        ctx.lineWidth = 1.2 / Math.sqrt(this.camera.zoom);
        ctx.setLineDash([3, 3]);
        ctx.stroke();
        ctx.restore();
      }
      ctx.save();
      ctx.translate(n.x, n.y);
      if (n.angle) ctx.rotate(n.angle);
      ctx.translate(-n.x, -n.y);
      ctx.beginPath();
      ctx.moveTo(n.x, n.y - r);
      ctx.lineTo(n.x + r, n.y);
      ctx.lineTo(n.x, n.y + r);
      ctx.lineTo(n.x - r, n.y);
      ctx.closePath();
      ctx.fillStyle = this.themeColors.bg;
      ctx.fill();
      ctx.lineWidth = (isSelected || isHovered || isGrabbed ? 2.2 : 1.7) / Math.sqrt(this.camera.zoom);
      ctx.strokeStyle = isSelected || isGrabbed ? this.themeColors.accent : isHovered ? this.themeColors.textBright : accent;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(n.x, n.y, 1.9, 0, Math.PI * 2);
      ctx.fillStyle = isSelected || isHovered ? this.themeColors.accent : accent;
      ctx.fill();
      ctx.restore();
      ctx.restore();
      return;
    }

    // 2. ROUNDED RECTANGLE CARD
    if (n.shape === 'rect') {
      const w = n.animW;
      const h = n.animH;
      const x = n.x - w / 2;
      const y = n.y - h / 2;
      const rx = clamp(h * 0.32, 8, 16);

      if (n.angle) {
        ctx.translate(n.x, n.y);
        ctx.rotate(n.angle);
        ctx.translate(-n.x, -n.y);
      }

      ctx.shadowColor = this.themeColors.isDark
        ? isSelected || isGrabbed
          ? hexToRgba(accent, 0.38)
          : 'rgba(0,0,0,0.42)'
        : isSelected
          ? hexToRgba(accent, 0.25)
          : 'rgba(0,0,0,0.1)';
      ctx.shadowBlur = isSelected || isGrabbed ? 18 : 10;
      ctx.shadowOffsetY = 2;

      if (isWireTarget) {
        this.roundRectPath(ctx, x - 5, y - 5, w + 10, h + 10, rx + 4);
        ctx.strokeStyle = isValidWireTarget ? this.themeColors.accent : this.themeColors.danger;
        ctx.lineWidth = 2.4 / Math.sqrt(this.camera.zoom);
        ctx.stroke();
      }

      if (n.pinned || n.kind === 'world') {
        ctx.save();
        ctx.shadowColor = 'transparent';
        this.roundRectPath(ctx, x - 4.5, y - 4.5, w + 9, h + 9, rx + 3.5);
        ctx.strokeStyle = hexToRgba(accent, n.kind === 'world' ? 0.72 : 0.58);
        ctx.lineWidth = 1.25 / Math.sqrt(this.camera.zoom);
        if (n.pinned) ctx.setLineDash([4, 3]);
        ctx.stroke();
        ctx.restore();
      }

      this.roundRectPath(ctx, x, y, w, h, rx);
      ctx.fillStyle = this.themeColors.rectFill;
      ctx.fill();

      ctx.shadowColor = 'transparent';
      this.roundRectPath(ctx, x, y, w, h, rx);
      ctx.fillStyle = hexToRgba(accent, this.themeColors.isDark ? (isSelected ? 0.2 : 0.08) : isSelected ? 0.14 : 0.06);
      ctx.fill();

      ctx.lineWidth = (isSelected || isHovered || isGrabbed ? 1.8 : 1.15) / Math.sqrt(this.camera.zoom);
      ctx.strokeStyle = isSelected || isGrabbed ? accent : isHovered ? hexToRgba(accent, 0.72) : this.themeColors.rectStroke;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(x + 12, n.y, clamp(3.1 * (0.75 + n.sizeScale * 0.25), 2.4, 4.4), 0, Math.PI * 2);
      ctx.fillStyle = accent;
      ctx.fill();

      const fontSize = Math.round(13 * (0.72 + clamp(n.sizeScale, 0.55, 1.8) * 0.28));
      ctx.fillStyle = isSelected || isHovered ? this.themeColors.textBright : this.themeColors.textNormal;
      ctx.font = `500 ${fontSize}px "Inter", "Segoe UI", "PingFang SC", "Microsoft YaHei UI", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const label = this.truncateText(ctx, n.title || '未命名笔记', w - 26);
      ctx.fillText(label, n.x + 5, n.y + 0.5);

      if (subCount > 0) this.drawGroupCountBadge(ctx, x + w - 2, y + 2, subCount, accent);
      else if (n.pinned && n.kind !== 'world') this.drawPinBadge(ctx, x + w - 4, y + 4, accent);
      ctx.restore();
      return;
    }

    // 3. SMALL / LARGE / WORLD SPHERE
    const r = n.animR;

    // World center subtle majestic double halo!
    if (n.kind === 'world') {
      ctx.save();
      ctx.beginPath();
      ctx.arc(n.x, n.y, r + 11, 0, Math.PI * 2);
      ctx.strokeStyle = hexToRgba(accent, 0.22);
      ctx.lineWidth = 1.2 / Math.sqrt(this.camera.zoom);
      ctx.stroke();
      ctx.restore();
    }

    if (isSelected || isHovered || isGrabbed || n.spawnGlow > 0.02) {
      ctx.save();
      const glowR = r + (isSelected || isGrabbed ? 6.5 : 4.5) + n.spawnGlow * 8;
      ctx.beginPath();
      ctx.arc(n.x, n.y, glowR, 0, Math.PI * 2);
      ctx.fillStyle = hexToRgba(accent, isSelected || isGrabbed ? 0.22 : 0.13 + n.spawnGlow * 0.18);
      ctx.fill();
      ctx.restore();
    }

    if (isWireTarget) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(n.x, n.y, r + 6, 0, Math.PI * 2);
      ctx.strokeStyle = isValidWireTarget ? this.themeColors.accent : this.themeColors.danger;
      ctx.lineWidth = 2.6 / Math.sqrt(this.camera.zoom);
      ctx.stroke();
      ctx.restore();
    }

    if (n.pinned) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(n.x, n.y, r + (n.shape === 'small' ? 5 : 5.6), 0, Math.PI * 2);
      ctx.strokeStyle = hexToRgba(accent, 0.7);
      ctx.lineWidth = 1.3 / Math.sqrt(this.camera.zoom);
      ctx.setLineDash([3.5, 3]);
      ctx.stroke();
      ctx.restore();
    }

    const grad = ctx.createRadialGradient(n.x - r * 0.3, n.y - r * 0.32, r * 0.08, n.x, n.y, r);
    if (n.shape === 'large') {
      if (this.themeColors.isDark) {
        grad.addColorStop(0, mixWithWhite(accent, n.kind === 'world' ? 0.26 : 0.18));
        grad.addColorStop(0.65, hexToRgba(accent, 0.9));
        grad.addColorStop(1, mixWithBlack(accent, 0.36));
      } else {
        grad.addColorStop(0, mixWithWhite(accent, 0.32));
        grad.addColorStop(0.75, accent);
        grad.addColorStop(1, mixWithBlack(accent, 0.15));
      }
    } else {
      grad.addColorStop(0, mixWithWhite(accent, 0.32));
      grad.addColorStop(1, accent);
    }

    ctx.beginPath();
    ctx.arc(n.x, n.y, r, 0, Math.PI * 2);
    ctx.fillStyle = grad;
    ctx.fill();

    ctx.lineWidth = (isSelected || isGrabbed ? 2.1 : n.shape === 'large' ? 1.25 : 0.8) / Math.sqrt(this.camera.zoom);
    ctx.strokeStyle =
      isSelected || isGrabbed
        ? this.themeColors.isDark
          ? 'rgba(255,255,255,0.9)'
          : '#ffffff'
        : n.shape === 'large'
          ? 'rgba(255,255,255,0.28)'
          : 'rgba(255,255,255,0.18)';
    ctx.stroke();

    if ((isSelected || isGrabbed) && !this.themeColors.isDark) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(n.x, n.y, r + 2.4 / Math.sqrt(this.camera.zoom), 0, Math.PI * 2);
      ctx.strokeStyle = accent;
      ctx.lineWidth = 1.6 / Math.sqrt(this.camera.zoom);
      ctx.stroke();
      ctx.restore();
    }

    // Large sphere displays note name cleanly scaled to radius! Small sphere NEVER displays name.
    if (n.shape === 'large') {
      const fontSize = Math.round(clamp(r * 0.36, 9.5, 16));
      ctx.fillStyle = '#ffffff';
      ctx.font = `600 ${fontSize}px "Inter", "Segoe UI", "PingFang SC", "Microsoft YaHei UI", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.shadowColor = 'rgba(0,0,0,0.34)';
      ctx.shadowBlur = 4;
      const lines = this.wrapTextLines(ctx, n.title || '未命名', r * 1.6, r < 25 ? 2 : 3);
      const lh = fontSize + 3.5;
      const startY = n.y - ((lines.length - 1) * lh) / 2;
      lines.forEach((line, i) => ctx.fillText(line, n.x, startY + i * lh));
      ctx.shadowColor = 'transparent';
    }

    if (subCount > 0) {
      const ang = -Math.PI / 4;
      this.drawGroupCountBadge(ctx, n.x + Math.cos(ang) * (r + 3), n.y + Math.sin(ang) * (r + 3), subCount, accent);
    } else if (n.pinned && n.kind !== 'world') {
      const ang = -Math.PI / 4;
      const d = r + (n.shape === 'small' ? 5 : 5.6);
      this.drawPinBadge(ctx, n.x + Math.cos(ang) * d, n.y + Math.sin(ang) * d, accent);
    }

    ctx.restore();
  }

  private drawPinBadge(ctx: CanvasRenderingContext2D, x: number, y: number, color: string): void {
    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y, 3.4, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = this.themeColors.bg;
    ctx.stroke();
    ctx.restore();
  }

  private drawGroupCountBadge(ctx: CanvasRenderingContext2D, x: number, y: number, count: number, color: string): void {
    const label = count > 99 ? '99+' : String(count);
    ctx.save();
    ctx.font = '700 9.5px "JetBrains Mono", Consolas, monospace';
    const tw = ctx.measureText(label).width;
    const bw = Math.max(15, tw + 7);
    const bh = 15;
    this.roundRectPath(ctx, x - bw / 2, y - bh / 2, bw, bh, 999);
    ctx.fillStyle = this.themeColors.bg;
    ctx.fill();
    ctx.lineWidth = 1.3;
    ctx.strokeStyle = color;
    ctx.stroke();
    ctx.fillStyle = this.themeColors.textBright;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, x, y + 0.5);
    ctx.restore();
  }

  private roundRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
    const rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.arcTo(x + w, y, x + w, y + h, rr);
    ctx.arcTo(x + w, y + h, x, y + h, rr);
    ctx.arcTo(x, y + h, x, y, rr);
    ctx.arcTo(x, y, x + w, y, rr);
    ctx.closePath();
  }

  private truncateText(ctx: CanvasRenderingContext2D, text: string, maxW: number): string {
    if (ctx.measureText(text).width <= maxW) return text;
    let out = text;
    while (out.length > 1 && ctx.measureText(`${out}…`).width > maxW) out = out.slice(0, -1);
    return `${out}…`;
  }

  private wrapTextLines(ctx: CanvasRenderingContext2D, text: string, maxW: number, maxLines: number): string[] {
    const lines: string[] = [];
    let current = '';
    for (const ch of text) {
      const test = current + ch;
      if (ctx.measureText(test).width > maxW && current.length > 0) {
        lines.push(current);
        current = ch;
        if (lines.length === maxLines - 1) break;
      } else {
        current = test;
      }
    }
    if (lines.length === maxLines - 1) {
      lines.push(this.truncateText(ctx, text.slice(lines.join('').length), maxW));
    } else if (current) {
      lines.push(current);
    }
    return lines.length > 0 ? lines : ['未命名'];
  }

  destroy(): void {
    cancelAnimationFrame(this.rafId);
    this.resizeObserver.disconnect();
    this.contextMenu.hide();
    this.keymap.closePopups();
    this.closeRenameInput(false);
    this.cleanupKeymap?.();
    this.cleanupI18n?.();
    window.removeEventListener('keydown', this.onKeyDownBound);
    window.removeEventListener('keyup', this.onKeyUpBound);
    window.removeEventListener('pointermove', this.onWindowPointerMoveBound);
    window.removeEventListener('pointerup', this.onWindowPointerUpBound);
  }
}

export { NODE_COLORS };
