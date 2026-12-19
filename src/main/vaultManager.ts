import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import {
  AppConfig,
  DEFAULT_KEYMAP,
  DEFAULT_PHYSICS,
  GraphData,
  GraphNodeData,
  GraphSpace,
  LoadedVault,
  NoteContentResult,
  RenameResult,
  VaultEntry,
} from '../shared/types';

const META_DIR = '.wool';
const LEGACY_META_DIR = '.onyx';
const GRAPH_FILE = 'graph.json';
const DEMO_FOLDER_NAME = '示例仓库';

function ensureDir(dirPath: string): void {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

function atomicWriteFile(filePath: string, content: string): void {
  ensureDir(path.dirname(filePath));
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, content, 'utf-8');
  try {
    fs.renameSync(tmpPath, filePath);
  } catch {
    fs.copyFileSync(tmpPath, filePath);
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
  }
}

export function sanitizeFileName(raw: string): string {
  const trimmed = raw
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/[. ]+$/g, '')
    .trim();
  const base = trimmed.length > 0 ? trimmed.slice(0, 80) : '未命名笔记';
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(base)) {
    return `${base}_note`;
  }
  return base;
}

function uniqueMdFilename(
  vaultPath: string,
  desiredTitle: string,
  excludeFile?: string
): { file: string; title: string } {
  const cleanTitle = desiredTitle.trim() || '未命名笔记';
  const base = sanitizeFileName(cleanTitle);
  let candidate = `${base}.md`;
  let counter = 2;
  while (
    candidate.toLowerCase() !== (excludeFile || '').toLowerCase() &&
    fs.existsSync(path.join(vaultPath, candidate))
  ) {
    candidate = `${base} ${counter}.md`;
    counter++;
  }
  return { file: candidate, title: cleanTitle };
}

function defaultConfig(): AppConfig {
  return {
    theme: 'dark',
    language: 'zh-CN',
    splitRatio: 0.44,
    showToolbar: true,
    keymap: { ...DEFAULT_KEYMAP },
    recentVaults: [],
    lastVaultPath: null,
  };
}

function createWorldCenterNode(
  file: string,
  title: string,
  color = '#8e75f5'
): GraphNodeData {
  return {
    id: crypto.randomUUID(),
    kind: 'world',
    file,
    title,
    shape: 'large',
    sizeScale: 0.9,
    color,
    parentId: null,
    pinned: true,
    x: 0,
    y: 0,
  };
}

function normalizeSpace(
  space: Partial<GraphSpace> | undefined,
  diskSet: Map<string, string>,
  trackedFiles: Set<string>,
  ownerNode?: GraphNodeData
): GraphSpace {
  const nodes: Record<string, GraphNodeData> = {};
  const rawNodes = space?.nodes && typeof space.nodes === 'object' ? space.nodes : {};

  for (const [id, raw] of Object.entries(rawNodes)) {
    if (!raw || typeof raw !== 'object') continue;
    const kind = raw.kind === 'world' || raw.kind === 'relay' ? raw.kind : 'note';
    if (kind === 'relay') {
      nodes[id] = {
        id,
        kind: 'relay',
        file: null,
        title: '',
        shape: 'small',
        sizeScale: 1,
        color: typeof raw.color === 'string' ? raw.color : '#8e8ea0',
        parentId: typeof raw.parentId === 'string' ? raw.parentId : null,
        pinned: !!raw.pinned,
        angle: typeof raw.angle === 'number' ? raw.angle : 0,
        x: typeof raw.x === 'number' ? raw.x : 0,
        y: typeof raw.y === 'number' ? raw.y : 0,
      };
      continue;
    }

    if (kind === 'world' && ownerNode) {
      // Subgroup world center mirrors its parent group node's file & title!
      nodes[id] = {
        id,
        kind: 'world',
        file: ownerNode.file,
        title: ownerNode.title,
        shape: raw.shape === 'rect' || raw.shape === 'small' ? raw.shape : 'large',
        sizeScale: typeof raw.sizeScale === 'number' ? Math.max(0.55, Math.min(1.8, raw.sizeScale)) : 0.9,
        color: ownerNode.color || '#8e75f5',
        parentId: null,
        pinned: raw.pinned !== undefined ? !!raw.pinned : true,
        angle: typeof raw.angle === 'number' ? raw.angle : 0,
        x: typeof raw.x === 'number' ? raw.x : 0,
        y: typeof raw.y === 'number' ? raw.y : 0,
      };
      continue;
    }

    if (!raw.file || !diskSet.has(raw.file.toLowerCase())) {
      continue;
    }
    const exactFile = diskSet.get(raw.file.toLowerCase())!;
    trackedFiles.add(exactFile.toLowerCase());

    const nodeObj: GraphNodeData = {
      id,
      kind,
      file: exactFile,
      title: typeof raw.title === 'string' ? raw.title : exactFile.replace(/\.md$/i, ''),
      shape: raw.shape === 'large' || raw.shape === 'rect' ? raw.shape : 'small',
      sizeScale:
        typeof raw.sizeScale === 'number'
          ? Math.max(0.55, Math.min(1.8, raw.sizeScale))
          : raw.shape === 'large'
            ? 0.85
            : 1,
      color: typeof raw.color === 'string' ? raw.color : '#8e75f5',
      parentId: kind === 'world' ? null : typeof raw.parentId === 'string' ? raw.parentId : null,
      pinned: kind === 'world' ? (raw.pinned !== undefined ? !!raw.pinned : true) : !!raw.pinned,
      angle: typeof raw.angle === 'number' ? raw.angle : 0,
      x: typeof raw.x === 'number' ? raw.x : 0,
      y: typeof raw.y === 'number' ? raw.y : 0,
    };

    if (kind === 'note' && raw.childGraph && typeof raw.childGraph === 'object') {
      nodeObj.childGraph = normalizeSpace(raw.childGraph, diskSet, trackedFiles, nodeObj);
    }
    nodes[id] = nodeObj;
  }

  // Clean dangling parentId refs
  for (const n of Object.values(nodes)) {
    if (n.parentId && (!nodes[n.parentId] || n.parentId === n.id)) {
      n.parentId = null;
    }
  }

  // Guarantee exactly one world center inside this space!
  const worlds = Object.values(nodes).filter((n) => n.kind === 'world');
  if (worlds.length > 1) {
    for (let i = 1; i < worlds.length; i++) {
      worlds[i].kind = 'note';
    }
  }

  const cam = space?.camera;
  return {
    camera:
      cam && typeof cam.x === 'number' && typeof cam.y === 'number'
        ? {
            x: cam.x,
            y: cam.y,
            zoom: typeof cam.zoom === 'number' ? Math.max(0.16, Math.min(4.0, cam.zoom)) : 1,
          }
        : { x: 0, y: 0, zoom: 1 },
    nodes,
  };
}

export class VaultManager {
  private readonly dataDir: string;
  private readonly configPath: string;
  private config: AppConfig;

  constructor(dataDir: string) {
    this.dataDir = dataDir;
    ensureDir(this.dataDir);
    this.configPath = path.join(this.dataDir, 'config.json');
    this.config = this.loadConfig();
  }

  getDataDir(): string {
    return this.dataDir;
  }

  private loadConfig(): AppConfig {
    try {
      if (!fs.existsSync(this.configPath)) {
        return defaultConfig();
      }
      const raw = JSON.parse(fs.readFileSync(this.configPath, 'utf-8')) as Partial<AppConfig>;
      const base = defaultConfig();
      const rawKeymap: Partial<AppConfig['keymap']> =
        raw.keymap && typeof raw.keymap === 'object' ? { ...raw.keymap } : {};
      // Seamless migration from v1.1 where R was newRelay -> now R is Rotate & Shift+R is newRelay
      if (!('rotate' in rawKeymap) && rawKeymap.newRelay === 'R') {
        rawKeymap.newRelay = 'Shift+R';
      }
      const validLang = raw.language === 'zh-TW' || raw.language === 'en' || raw.language === 'ja' ? raw.language : 'zh-CN';
      return {
        theme: raw.theme === 'light' ? 'light' : 'dark',
        language: validLang,
        splitRatio:
          typeof raw.splitRatio === 'number'
            ? Math.max(0.22, Math.min(0.76, raw.splitRatio))
            : base.splitRatio,
        showToolbar: typeof raw.showToolbar === 'boolean' ? raw.showToolbar : true,
        keymap: { ...DEFAULT_KEYMAP, ...rawKeymap },
        recentVaults: Array.isArray(raw.recentVaults)
          ? raw.recentVaults.filter((v) => v && typeof v.path === 'string' && fs.existsSync(v.path))
          : [],
        lastVaultPath:
          typeof raw.lastVaultPath === 'string' && fs.existsSync(raw.lastVaultPath)
            ? raw.lastVaultPath
            : null,
      };
    } catch {
      return defaultConfig();
    }
  }

  getConfig(): AppConfig {
    this.config.recentVaults = this.config.recentVaults
      .filter((v) => fs.existsSync(v.path))
      .map((v) => ({
        ...v,
        noteCount: this.countMarkdownFiles(v.path),
      }))
      .sort((a, b) => b.lastOpened - a.lastOpened);
    return {
      ...this.config,
      keymap: { ...this.config.keymap },
      recentVaults: [...this.config.recentVaults],
    };
  }

  private countMarkdownFiles(vaultPath: string): number {
    try {
      return fs.readdirSync(vaultPath).filter((f) => f.toLowerCase().endsWith('.md')).length;
    } catch {
      return 0;
    }
  }

  saveConfig(patch: Partial<AppConfig>): AppConfig {
    this.config = {
      ...this.config,
      ...patch,
      splitRatio:
        typeof patch.splitRatio === 'number'
          ? Math.max(0.22, Math.min(0.76, patch.splitRatio))
          : this.config.splitRatio,
      keymap: patch.keymap
        ? { ...this.config.keymap, ...patch.keymap }
        : { ...this.config.keymap },
    };
    atomicWriteFile(this.configPath, JSON.stringify(this.config, null, 2));
    return this.getConfig();
  }

  removeRecentVault(vaultPath: string): AppConfig {
    const norm = path.resolve(vaultPath).toLowerCase();
    this.config.recentVaults = this.config.recentVaults.filter(
      (v) => path.resolve(v.path).toLowerCase() !== norm
    );
    if (this.config.lastVaultPath && path.resolve(this.config.lastVaultPath).toLowerCase() === norm) {
      this.config.lastVaultPath = null;
    }
    atomicWriteFile(this.configPath, JSON.stringify(this.config, null, 2));
    return this.getConfig();
  }

  private touchRecentVault(vaultPath: string): void {
    const abs = path.resolve(vaultPath);
    const norm = abs.toLowerCase();
    const name = path.basename(abs) || abs;
    const entry: VaultEntry = {
      path: abs,
      name,
      lastOpened: Date.now(),
      noteCount: this.countMarkdownFiles(abs),
    };
    this.config.recentVaults = [
      entry,
      ...this.config.recentVaults.filter((v) => path.resolve(v.path).toLowerCase() !== norm),
    ].slice(0, 12);
    this.config.lastVaultPath = abs;
    atomicWriteFile(this.configPath, JSON.stringify(this.config, null, 2));
  }

  private resolveSafePath(vaultPath: string, relFile: string): string {
    const vaultAbs = path.resolve(vaultPath);
    const target = path.resolve(vaultAbs, relFile);
    if (!target.startsWith(vaultAbs + path.sep) && target !== vaultAbs) {
      throw new Error('Invalid file path outside vault');
    }
    return target;
  }

  private graphPath(vaultPath: string): string {
    return path.join(vaultPath, META_DIR, GRAPH_FILE);
  }

  private legacyGraphPath(vaultPath: string): string {
    return path.join(vaultPath, LEGACY_META_DIR, GRAPH_FILE);
  }

  /** New vault starts with ONLY ONE indestructible World Center node! */
  createVault(parentDir: string, name: string): LoadedVault {
    const safeName = sanitizeFileName(name);
    const vaultPath = path.join(parentDir, safeName);
    ensureDir(vaultPath);
    ensureDir(path.join(vaultPath, META_DIR));

    const existingMd = fs.readdirSync(vaultPath).filter((f) => f.toLowerCase().endsWith('.md'));
    if (existingMd.length === 0) {
      const { file } = uniqueMdFilename(vaultPath, '世界中心');
      atomicWriteFile(
        path.join(vaultPath, file),
        `# 世界中心\n\n这里是你的 **Wool** 知识世界起点，无法删除、默认固定。\n\n- 按 \`N\` 或双击空白处新建笔记节点（不会自动跳转选中）\n- 按住任意节点拖拽即可连线（连向谁，谁就是父级）\n- 双击任意普通节点（或按 \`Tab\`）即可**进入它的内部节点组**；在组内点击世界中心，编辑的就是该组自身的介绍笔记！\n- 按 \`R\` 创建**中转节点**，用来梳理复杂连线路径\n- 按 \`G\` 阻尼拖动、\`S\` 缩放节点大小、\`J\` 定住、\`Ctrl+F\` 全局搜索\n- 右键任意按钮或菜单项，可以像 Blender 一样自定义快捷键！\n`
      );
      const world = createWorldCenterNode(file, '世界中心', '#8e75f5');
      const graph: GraphData = {
        version: 2,
        physics: { ...DEFAULT_PHYSICS },
        root: {
          camera: { x: 0, y: 0, zoom: 1 },
          nodes: { [world.id]: world },
        },
      };
      this.saveGraph(vaultPath, graph);
    }

    return this.openVault(vaultPath);
  }

  openDemoVault(): LoadedVault {
    const demoPath = path.join(this.dataDir, DEMO_FOLDER_NAME);
    if (!fs.existsSync(this.graphPath(demoPath))) {
      this.seedDemoVault(demoPath);
    }
    return this.openVault(demoPath);
  }

  private seedDemoVault(demoPath: string): void {
    ensureDir(demoPath);
    ensureDir(path.join(demoPath, META_DIR));

    const mkFile = (title: string, content: string): string => {
      const { file } = uniqueMdFilename(demoPath, title);
      atomicWriteFile(path.join(demoPath, file), content);
      return file;
    };

    const worldFile = mkFile(
      '世界中心',
      `# 世界中心\n\n欢迎来到 **Wool**！\n\n- **世界中心** 默认固定且**绝对无法删除**\n- 每一个普通笔记节点本身都是一个 **节点组**——试试双击「**项目规划**」或选中它按 \`Tab\` 进入内部节点组！\n- 灰色小菱形是 **中转节点**，不存任何笔记信息，只用于优雅梳理连线\n- 按 \`S\`（或右键菜单滑块）可以自由调整大球和圆角矩形的大小\n- 按 \`T\` 隐藏/显示右上角工具栏；\`Ctrl+F\` 搜索全部层级内的节点\n- **右键任何工具按钮或菜单项**，都可以像 Blender 一样直接改快捷键！\n`
    );
    const groupFile = mkFile(
      '项目规划',
      `# 项目规划（节点组介绍）\n\n双击进入这个节点组后，点击里面的**世界中心**节点，看到的就是这篇介绍笔记！\n\n这样每个组本身既是外部世界的一个节点，又是内部世界的核心说明。\n`
    );
    const guideFile = mkFile(
      '操作速查',
      `# 操作速查\n\n| 功能 | 默认快捷键 / 手势 |\n| --- | --- |\n| 阻尼拖动节点 | \`G\`（大球/圆角矩形直接拖中心也可拖动！） |\n| 旋转节点 / 子树 | \`R\`（多选绕中心，单选有子级旋转整棵树，叶子节点旋转自身角度） |\n| 调整节点大小 | \`S\`（大球 / 圆角矩形） |\n| 定住 / 解除定住 | \`J\` |\n| 进入 / 退出节点组 | \`双击节点\` 或 \`Tab\` |\n| 新建笔记 / 中转 | \`N\` / \`Shift+R\` |\n| 切换形状 | \`1\` 小球 / \`2\` 大球 / \`3\` 圆角矩形 |\n| 隐藏 / 显示工具栏 | \`T\` |\n| 智能搜索 | 谱图内 \`Ctrl+F\` 全局搜索；文字区内 \`Ctrl+F\` 页内查找替换 |\n| 删除 / 撤销 | \`X\` / \`Ctrl+Z\` |\n\n> 滚轮缩放始终以视野中心为锚点。右键任意按钮或右键菜单项即可修改它的快捷键！\n`
    );
    const ideaFile = mkFile(
      '中转后的灵感',
      `这个小球是通过一个**中转节点（菱形）**连接到世界中心的。\n\n中转节点没有任何文本内容，也不生成 \`.md\` 文件，只负责帮连线拐弯或汇聚。\n`
    );

    // Subgroup files inside 「项目规划」
    const sub1File = mkFile('需求梳理', `# 需求梳理\n\n这是「项目规划」节点组内部的子节点。\n\n按 \`Tab\` 或点击左上角面包屑即可回到世界中心。\n`);
    const sub2File = mkFile('视觉风格', `# 视觉风格\n\n毛茸茸的薰衣草紫羊毛图标 + Obsidian 深邃炭灰界面。\n`);
    const sub3File = mkFile('下一步', `还可以继续双击任何一个子节点，进入更深一层的节点组！\n`);

    const worldNode = createWorldCenterNode(worldFile, '世界中心', '#8e75f5');
    const groupId = crypto.randomUUID();
    const guideId = crypto.randomUUID();
    const relayId = crypto.randomUUID();
    const ideaId = crypto.randomUUID();

    const subWorldId = crypto.randomUUID();
    const sub1Id = crypto.randomUUID();
    const sub2Id = crypto.randomUUID();
    const sub3Id = crypto.randomUUID();

    const graph: GraphData = {
      version: 2,
      physics: { ...DEFAULT_PHYSICS },
      root: {
        camera: { x: 0, y: 0, zoom: 1 },
        nodes: {
          [worldNode.id]: worldNode,
          [groupId]: {
            id: groupId,
            kind: 'note',
            file: groupFile,
            title: '项目规划',
            shape: 'rect',
            sizeScale: 1,
            color: '#4ea1ff',
            parentId: worldNode.id,
            pinned: false,
            x: -175,
            y: -75,
            childGraph: {
              camera: { x: 0, y: 0, zoom: 1 },
              nodes: {
                [subWorldId]: {
                  id: subWorldId,
                  kind: 'world',
                  file: groupFile,
                  title: '项目规划',
                  shape: 'large',
                  sizeScale: 0.9,
                  color: '#4ea1ff',
                  parentId: null,
                  pinned: true,
                  x: 0,
                  y: 0,
                },
                [sub1Id]: {
                  id: sub1Id,
                  kind: 'note',
                  file: sub1File,
                  title: '需求梳理',
                  shape: 'rect',
                  sizeScale: 0.95,
                  color: '#3ecf8e',
                  parentId: subWorldId,
                  pinned: false,
                  x: -155,
                  y: 95,
                },
                [sub2Id]: {
                  id: sub2Id,
                  kind: 'note',
                  file: sub2File,
                  title: '视觉风格',
                  shape: 'large',
                  sizeScale: 0.8,
                  color: '#b8a6ff',
                  parentId: subWorldId,
                  pinned: false,
                  x: 155,
                  y: 80,
                },
                [sub3Id]: {
                  id: sub3Id,
                  kind: 'note',
                  file: sub3File,
                  title: '下一步',
                  shape: 'small',
                  sizeScale: 1,
                  color: '#f0a642',
                  parentId: sub1Id,
                  pinned: false,
                  x: -245,
                  y: 190,
                },
              },
            },
          },
          [guideId]: {
            id: guideId,
            kind: 'note',
            file: guideFile,
            title: '操作速查',
            shape: 'rect',
            sizeScale: 1,
            color: '#3ecf8e',
            parentId: worldNode.id,
            pinned: false,
            x: 185,
            y: -60,
          },
          [relayId]: {
            id: relayId,
            kind: 'relay',
            file: null,
            title: '',
            shape: 'small',
            sizeScale: 1,
            color: '#8e8ea0',
            parentId: worldNode.id,
            pinned: false,
            x: 15,
            y: 120,
          },
          [ideaId]: {
            id: ideaId,
            kind: 'note',
            file: ideaFile,
            title: '中转后的灵感',
            shape: 'small',
            sizeScale: 1,
            color: '#f0a642',
            parentId: relayId,
            pinned: false,
            x: 130,
            y: 195,
          },
        },
      },
    };
    this.saveGraph(demoPath, graph);
  }

  openVault(vaultPath: string): LoadedVault {
    const abs = path.resolve(vaultPath);
    if (!fs.existsSync(abs)) {
      throw new Error(`仓库文件夹不存在: ${abs}`);
    }
    ensureDir(path.join(abs, META_DIR));

    const diskFiles = fs.readdirSync(abs).filter((f) => {
      if (!f.toLowerCase().endsWith('.md')) return false;
      try {
        return fs.statSync(path.join(abs, f)).isFile();
      } catch {
        return false;
      }
    });
    const diskSet = new Map<string, string>();
    for (const f of diskFiles) {
      diskSet.set(f.toLowerCase(), f);
    }

    const trackedFiles = new Set<string>();
    let graph: GraphData = {
      version: 2,
      physics: { ...DEFAULT_PHYSICS },
      root: { camera: { x: 0, y: 0, zoom: 1 }, nodes: {} },
    };

    const gPath = fs.existsSync(this.graphPath(abs))
      ? this.graphPath(abs)
      : fs.existsSync(this.legacyGraphPath(abs))
        ? this.legacyGraphPath(abs)
        : null;

    if (gPath) {
      try {
        const parsed = JSON.parse(fs.readFileSync(gPath, 'utf-8')) as Record<string, unknown>;
        const physics = {
          ...DEFAULT_PHYSICS,
          ...((parsed.physics && typeof parsed.physics === 'object' ? parsed.physics : {}) as Partial<typeof DEFAULT_PHYSICS>),
        };
        if (parsed.version === 2 && parsed.root && typeof parsed.root === 'object') {
          graph = {
            version: 2,
            physics,
            root: normalizeSpace(parsed.root as Partial<GraphSpace>, diskSet, trackedFiles),
          };
        } else {
          // Graceful migration from v1 (.onyx/graph.json flat format)
          const legacyNodes = parsed.nodes && typeof parsed.nodes === 'object' ? (parsed.nodes as Record<string, Partial<GraphNodeData>>) : {};
          const legacyCam = parsed.camera as Partial<GraphSpace['camera']> | undefined;
          graph = {
            version: 2,
            physics,
            root: normalizeSpace({ camera: legacyCam as GraphSpace['camera'], nodes: legacyNodes as Record<string, GraphNodeData> }, diskSet, trackedFiles),
          };
        }
      } catch {
        graph = {
          version: 2,
          physics: { ...DEFAULT_PHYSICS },
          root: { camera: { x: 0, y: 0, zoom: 1 }, nodes: {} },
        };
      }
    }

    // Ensure root ALWAYS has a World Center node!
    const existingWorld = Object.values(graph.root.nodes).find((n) => n.kind === 'world');
    if (!existingWorld) {
      // Promote an existing note near center? Safer to create a dedicated 世界中心.md so nothing gets locked unexpectedly
      const { file } = uniqueMdFilename(abs, '世界中心');
      atomicWriteFile(path.join(abs, file), `# 世界中心\n\n这里是你的 Wool 知识世界起点。\n`);
      const world = createWorldCenterNode(file, '世界中心', '#8e75f5');
      graph.root.nodes[world.id] = world;
      diskSet.set(file.toLowerCase(), file);
      trackedFiles.add(file.toLowerCase());
    }

    // Import newly dropped .md files in vault root
    let addedIndex = 0;
    for (const f of diskFiles) {
      if (trackedFiles.has(f.toLowerCase())) continue;
      const id = crypto.randomUUID();
      const angle = addedIndex * 2.3999632;
      const radius = 140 + addedIndex * 26;
      graph.root.nodes[id] = {
        id,
        kind: 'note',
        file: f,
        title: f.replace(/\.md$/i, ''),
        shape: 'small',
        sizeScale: 1,
        color: '#8e75f5',
        parentId: null,
        pinned: false,
        x: Math.cos(angle) * radius,
        y: Math.sin(angle) * radius,
      };
      addedIndex++;
    }

    this.saveGraph(abs, graph);
    this.touchRecentVault(abs);

    return {
      path: abs,
      name: path.basename(abs) || abs,
      graph,
    };
  }

  saveGraph(vaultPath: string, graph: GraphData): boolean {
    atomicWriteFile(this.graphPath(vaultPath), JSON.stringify(graph, null, 2));
    return true;
  }

  readNoteByFile(vaultPath: string, file: string): NoteContentResult | null {
    try {
      const filePath = this.resolveSafePath(vaultPath, file);
      if (!fs.existsSync(filePath)) {
        atomicWriteFile(filePath, '');
      }
      const stat = fs.statSync(filePath);
      const content = fs.readFileSync(filePath, 'utf-8');
      return {
        file,
        content,
        mtimeMs: stat.mtimeMs,
      };
    } catch {
      return null;
    }
  }

  saveNote(vaultPath: string, file: string, content: string): boolean {
    const filePath = this.resolveSafePath(vaultPath, file);
    atomicWriteFile(filePath, content);
    return true;
  }

  createNoteFile(vaultPath: string, desiredTitle: string, content = ''): { file: string; title: string } {
    const { file, title } = uniqueMdFilename(vaultPath, desiredTitle);
    const filePath = this.resolveSafePath(vaultPath, file);
    atomicWriteFile(filePath, content);
    return { file, title };
  }

  renameNoteFile(vaultPath: string, oldFile: string, newTitle: string): RenameResult {
    try {
      const oldPath = this.resolveSafePath(vaultPath, oldFile);
      const { file: newFile, title: cleanTitle } = uniqueMdFilename(vaultPath, newTitle, oldFile);
      const newPath = this.resolveSafePath(vaultPath, newFile);
      if (oldPath !== newPath) {
        if (fs.existsSync(oldPath)) {
          if (oldPath.toLowerCase() === newPath.toLowerCase()) {
            const tmp = `${oldPath}.renaming_${Date.now()}`;
            fs.renameSync(oldPath, tmp);
            fs.renameSync(tmp, newPath);
          } else {
            fs.renameSync(oldPath, newPath);
          }
        } else {
          atomicWriteFile(newPath, '');
        }
      }
      return { ok: true, file: newFile, title: cleanTitle };
    } catch (err) {
      return {
        ok: false,
        file: oldFile,
        title: newTitle,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  deleteNoteFile(vaultPath: string, file: string): boolean {
    try {
      const filePath = this.resolveSafePath(vaultPath, file);
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
      return true;
    } catch {
      return false;
    }
  }

  restoreNoteFile(vaultPath: string, file: string, content: string): boolean {
    try {
      const filePath = this.resolveSafePath(vaultPath, file);
      atomicWriteFile(filePath, content);
      return true;
    } catch {
      return false;
    }
  }
}
