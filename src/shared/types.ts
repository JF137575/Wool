export type NodeKind = 'world' | 'note' | 'relay';
export type NodeShape = 'small' | 'large' | 'rect';
export type ThemeMode = 'dark' | 'light';
export type LanguageCode = 'zh-CN' | 'zh-TW' | 'en' | 'ja';

export interface PhysicsConfig {
  repelStrength: number;    // Node-to-node repulsive force (Obsidian-like)
  linkDistance: number;     // Target rest gap between parent and child
  linkStrength: number;     // Spring stiffness along parent-child link
  centerStrength: number;   // Gentle gravity pulling islands toward origin
  grabStiffness: number;    // G-mode damped spring stiffness (lower = more lag/weight)
  grabDamping: number;      // G-mode velocity damping (smooth inertia)
  velocityDamping: number;  // Global physics damping
  showArrows: boolean;      // Show directional Parent -> Child arrowheads
  paused: boolean;          // Pause physics simulation
}

export interface CameraState {
  x: number;
  y: number;
  zoom: number;
}

export interface GraphSpace {
  camera: CameraState;
  nodes: Record<string, GraphNodeData>;
}

export interface GraphNodeData {
  id: string;
  kind: NodeKind;           // 'world' = indestructible center, 'note' = note + subgroup, 'relay' = pure reroute junction
  file: string | null;      // null for 'relay'
  title: string;            // empty for 'relay'
  shape: NodeShape;         // visual shape for 'note' / 'world'
  sizeScale: number;        // 0.55 ~ 1.8 for 'large' & 'rect'
  color: string;            // Accent hex color
  parentId: string | null;  // Single parent node ID (null = root)
  pinned: boolean;          // J-key lock: resists forces from other nodes
  angle?: number;           // Optional rotation angle in radians (for R-key rotate on cards/relays)
  x: number;
  y: number;
  childGraph?: GraphSpace;  // Nested subgroup graph inside any 'note' node
}

export interface GraphData {
  version: 2;
  physics: PhysicsConfig;
  root: GraphSpace;
}

export type KeyActionId =
  | 'grab'
  | 'rotate'
  | 'scale'
  | 'pin'
  | 'duplicate'
  | 'copyNodes'
  | 'pasteNodes'
  | 'dissolve'
  | 'addMenu'
  | 'newNote'
  | 'newRelay'
  | 'makeLink'
  | 'selectLinked'
  | 'invertSelect'
  | 'boxSelectKey'
  | 'resetPos'
  | 'resetRotate'
  | 'resetScale'
  | 'delete'
  | 'rename'
  | 'toggleGroup'
  | 'exitGroup'
  | 'frame'
  | 'shapeSmall'
  | 'shapeLarge'
  | 'shapeRect'
  | 'selectAll'
  | 'deselectAll'
  | 'togglePhysics'
  | 'toggleToolbar'
  | 'search'
  | 'togglePreview'
  | 'undo'
  | 'redo';

export type KeymapConfig = Record<KeyActionId, string>;

export interface KeyActionMeta {
  id: KeyActionId;
  label: string;
  defaultBinding: string;
}

export const KEY_ACTIONS: KeyActionMeta[] = [
  { id: 'grab', label: '阻尼拖动节点', defaultBinding: 'G' },
  { id: 'rotate', label: '旋转节点 / 子树', defaultBinding: 'R' },
  { id: 'scale', label: '缩放节点大小', defaultBinding: 'S' },
  { id: 'pin', label: '定住 / 解除定住', defaultBinding: 'J' },
  { id: 'duplicate', label: '复制选中节点并拖动', defaultBinding: 'Shift+D' },
  { id: 'copyNodes', label: '复制节点到剪贴板', defaultBinding: 'Ctrl+C' },
  { id: 'pasteNodes', label: '粘贴节点', defaultBinding: 'Ctrl+V' },
  { id: 'dissolve', label: '熔接删除（保留连线）', defaultBinding: 'Ctrl+X' },
  { id: 'addMenu', label: '添加节点菜单', defaultBinding: 'Shift+A' },
  { id: 'newNote', label: '新建笔记节点', defaultBinding: 'N' },
  { id: 'newRelay', label: '新建中转节点', defaultBinding: 'Shift+R' },
  { id: 'makeLink', label: '连接选中节点至活动节点', defaultBinding: 'F' },
  { id: 'selectLinked', label: '选中连通节点', defaultBinding: 'L' },
  { id: 'invertSelect', label: '反选节点', defaultBinding: 'Ctrl+I' },
  { id: 'boxSelectKey', label: '框选模式', defaultBinding: 'B' },
  { id: 'resetPos', label: '重置节点位置', defaultBinding: 'Alt+G' },
  { id: 'resetRotate', label: '重置节点旋转', defaultBinding: 'Alt+R' },
  { id: 'resetScale', label: '重置节点缩放', defaultBinding: 'Alt+S' },
  { id: 'toggleGroup', label: '进入 / 退出节点组', defaultBinding: 'Tab' },
  { id: 'exitGroup', label: '返回上一级组', defaultBinding: 'Alt+ArrowUp' },
  { id: 'rename', label: '重命名节点', defaultBinding: 'F2' },
  { id: 'delete', label: '删除选中节点', defaultBinding: 'X' },
  { id: 'frame', label: '聚焦 / 适应全部', defaultBinding: '.' },
  { id: 'shapeSmall', label: '形状：小球', defaultBinding: '1' },
  { id: 'shapeLarge', label: '形状：大球', defaultBinding: '2' },
  { id: 'shapeRect', label: '形状：圆角矩形', defaultBinding: '3' },
  { id: 'selectAll', label: '全选节点', defaultBinding: 'A' },
  { id: 'deselectAll', label: '取消全选', defaultBinding: 'Alt+A' },
  { id: 'togglePhysics', label: '暂停 / 继续物理', defaultBinding: 'P' },
  { id: 'toggleToolbar', label: '隐藏 / 显示工具栏', defaultBinding: 'T' },
  { id: 'search', label: '快速搜索与跳转', defaultBinding: 'Ctrl+F' },
  { id: 'togglePreview', label: '切换编辑 / 预览', defaultBinding: 'Ctrl+E' },
  { id: 'undo', label: '撤销', defaultBinding: 'Ctrl+Z' },
  { id: 'redo', label: '重做', defaultBinding: 'Ctrl+Shift+Z' },
];

export const DEFAULT_KEYMAP: KeymapConfig = KEY_ACTIONS.reduce((acc, item) => {
  acc[item.id] = item.defaultBinding;
  return acc;
}, {} as KeymapConfig);

export interface VaultEntry {
  path: string;
  name: string;
  lastOpened: number;
  noteCount?: number;
}

export interface AppConfig {
  theme: ThemeMode;
  language: LanguageCode;
  splitRatio: number;
  showToolbar: boolean;     // Toggled by T key (Blender tool-shelf vibe)
  keymap: KeymapConfig;     // User-customizable shortcuts!
  recentVaults: VaultEntry[];
  lastVaultPath: string | null;
}

export interface LoadedVault {
  path: string;
  name: string;
  graph: GraphData;
}

export interface NoteContentResult {
  file: string;
  content: string;
  mtimeMs: number;
}

export interface RenameResult {
  ok: boolean;
  file: string;
  title: string;
  error?: string;
}

export const DEFAULT_PHYSICS: PhysicsConfig = {
  repelStrength: 5200,
  linkDistance: 120,
  linkStrength: 0.085,
  centerStrength: 0.011,
  grabStiffness: 0.13,
  grabDamping: 0.68,
  velocityDamping: 0.85,
  showArrows: true,
  paused: false,
};

export const NODE_COLORS = [
  { name: '薰衣草紫 (默认)', value: '#8e75f5' },
  { name: '云朵紫', value: '#b8a6ff' },
  { name: '海蓝', value: '#4ea1ff' },
  { name: '翡翠', value: '#3ecf8e' },
  { name: '琥珀', value: '#f0a642' },
  { name: '珊瑚', value: '#f26d7d' },
  { name: '青雾', value: '#45c4b0' },
  { name: '中性灰', value: '#8e8ea0' },
] as const;

export interface WoolAPI {
  // Window controls
  windowMinimize: () => Promise<void>;
  windowToggleMaximize: () => Promise<boolean>;
  windowClose: () => Promise<void>;
  windowIsMaximized: () => Promise<boolean>;
  onWindowMaximizedChange: (cb: (isMax: boolean) => void) => () => void;

  // Config & app
  getAppConfig: () => Promise<AppConfig>;
  saveAppConfig: (patch: Partial<AppConfig>) => Promise<AppConfig>;
  getPortableDataDir: () => Promise<string>;
  openPathInExplorer: (targetPath: string) => Promise<void>;
  openExternalUrl: (url: string) => Promise<void>;

  // Vault lifecycle
  chooseFolder: (title?: string) => Promise<string | null>;
  createVault: (parentDir: string, name: string) => Promise<LoadedVault | null>;
  openVault: (vaultPath: string) => Promise<LoadedVault>;
  openDemoVault: () => Promise<LoadedVault>;
  removeRecentVault: (vaultPath: string) => Promise<AppConfig>;

  // Graph & notes (file-based for nested subgroups!)
  saveGraph: (vaultPath: string, graph: GraphData) => Promise<boolean>;
  readNoteByFile: (vaultPath: string, file: string) => Promise<NoteContentResult | null>;
  saveNote: (vaultPath: string, file: string, content: string) => Promise<boolean>;
  createNoteFile: (vaultPath: string, title: string, content?: string) => Promise<{ file: string; title: string }>;
  renameNoteFile: (vaultPath: string, oldFile: string, newTitle: string) => Promise<RenameResult>;
  deleteNoteFile: (vaultPath: string, file: string) => Promise<boolean>;
  restoreNoteFile: (vaultPath: string, file: string, content: string) => Promise<boolean>;
}

declare global {
  interface Window {
    woolAPI: WoolAPI;
  }
}
