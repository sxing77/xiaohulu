/**
 * 本地文件能力 —— 借 Everything 的索引做毫秒级全盘搜索。
 *
 * 三种用法：
 *   1. 搜（find）    「找一下报告文件」→ 按名字/路径/扩展名/时间搜
 *   2. 开（open）    「打开那个文件」→ 用默认程序打开
 *   3. 定位（reveal）「在资源管理器里显示」→ 打开所在文件夹并选中
 *
 * 降级纪律：
 *   Everything 没装/没运行时，**如实说明并给出可操作的建议**，
 *   而不是假装搜了、更不是自己遍历磁盘卡死几十秒。
 */

import type { Capability, CapabilityInvocation, CapabilityResult, Evidence } from '../kernel/contract.js';
import { CapabilityPermission } from '../kernel/contract.js';
import {
  searchFiles,
  everythingRunning,
  indexCount,
  findEs,
  type FileHit,
  type SearchOptions,
} from '../kernel/local-search.js';

/** 从话里抠出"打开/定位"意图。 */
function detectAction(u: string): 'open' | 'reveal' | null {
  if (/(在)?(文件夹|资源管理器|目录)里?(显示|打开|定位)|打开(所在)?(文件夹|目录)|reveal/i.test(u)) {
    return 'reveal';
  }
  if (/(打开|启动|运行|open)/i.test(u)) return 'open';
  return null;
}

/** 扩展名中英映射 —— 用户说"图片"要能转成 ext:jpg;png;... */
const EXT_ALIAS: Record<string, string[]> = {
  图片: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'svg', 'ico', 'heic'],
  照片: ['jpg', 'jpeg', 'png', 'heic', 'raw'],
  截图: ['png', 'jpg', 'jpeg'],
  视频: ['mp4', 'mkv', 'avi', 'mov', 'wmv', 'flv', 'webm', 'm4v'],
  电影: ['mp4', 'mkv', 'avi', 'mov'],
  音频: ['mp3', 'flac', 'wav', 'm4a', 'aac', 'ogg'],
  音乐: ['mp3', 'flac', 'wav', 'm4a'],
  文档: ['doc', 'docx', 'pdf', 'txt', 'md', 'rtf', 'odt'],
  表格: ['xls', 'xlsx', 'csv', 'ods'],
  幻灯: ['ppt', 'pptx', 'odp'],
  PDF: ['pdf'],
  pdf: ['pdf'],
  代码: ['ts', 'js', 'py', 'java', 'go', 'rs', 'c', 'cpp', 'cs', 'rb', 'php', 'vue', 'jsx', 'tsx'],
  压缩包: ['zip', 'rar', '7z', 'tar', 'gz'],
  安装包: ['exe', 'msi'],
};

/**
 * 已知的真实扩展名白名单。
 *
 * ⚠ 踩过的坑：原来用 `\b([a-z0-9]{1,8})\s*(文件|格式)` 抓扩展名，
 * 于是「xiaohulu 的 agent 文件」被抓成 ext=agent —— 搜不到任何东西。
 * 任何英文词 + "文件" 都像扩展名，这个模式根本不可靠。
 *
 * 改成白名单：只承认**真实存在的**扩展名。
 */
const KNOWN_EXT = new Set([
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'json', 'md', 'txt', 'log', 'yml', 'yaml', 'toml', 'ini', 'env',
  'py', 'java', 'go', 'rs', 'c', 'cpp', 'h', 'hpp', 'cs', 'rb', 'php', 'swift', 'kt', 'scala', 'lua', 'sh', 'ps1', 'bat', 'cmd',
  'html', 'htm', 'css', 'scss', 'less', 'vue', 'svelte',
  'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'csv', 'rtf', 'odt', 'ods',
  'jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'svg', 'ico', 'heic', 'tiff', 'raw', 'psd',
  'mp4', 'mkv', 'avi', 'mov', 'wmv', 'flv', 'webm', 'm4v', 'rmvb', 'mpg', 'mpeg',
  'mp3', 'flac', 'wav', 'm4a', 'aac', 'ogg', 'wma',
  'zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz', 'iso',
  'exe', 'msi', 'dll', 'apk', 'dmg', 'deb', 'rpm',
  'db', 'sqlite', 'sql', 'bak', 'tmp', 'cache', 'lock', 'map',
  'ttf', 'otf', 'woff', 'woff2', 'eot',
  'epub', 'mobi', 'azw3', 'chm',
]);

/** 从话里抽扩展名。只在白名单内承认，避免把普通英文词当扩展名。 */
function detectExt(u: string): string[] | undefined {
  // 1. 显式点号写法：.ts / file.pdf —— 最可靠
  const dotted = [...u.matchAll(/\.([a-z0-9]{1,6})\b/gi)]
    .map((m) => m[1]!.toLowerCase())
    .filter((e) => KNOWN_EXT.has(e));
  if (dotted.length) return [...new Set(dotted)];

  // 2. ext:xxx 显式语法
  const explicit = [...u.matchAll(/\bext:([a-z0-9;|,]{1,40})/gi)].flatMap((m) =>
    m[1]!.split(/[;|,]/).map((s) => s.trim().toLowerCase()).filter((e) => KNOWN_EXT.has(e)),
  );
  if (explicit.length) return [...new Set(explicit)];

  // 3. 中文别名（"图片""文档""代码"）—— 优先级最高，因为它们意图明确
  for (const [alias, exts] of Object.entries(EXT_ALIAS)) {
    if (u.includes(alias)) return exts;
  }

  // 4. 裸扩展名："ts 文件""pdf 有哪些" —— 必须同时落在白名单里
  const bare = [...u.matchAll(/\b([a-z0-9]{1,6})\b/gi)]
    .map((m) => m[1]!.toLowerCase())
    .filter((e) => KNOWN_EXT.has(e));
  if (bare.length) return [...new Set(bare)];

  return undefined;
}

/** 从话里抽时间范围。 */
function detectTimeRange(u: string): { after?: Date; before?: Date } {
  const now = new Date();
  const day = 24 * 3600 * 1000;
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());

  if (/今天/.test(u)) return { after: startOfToday };
  if (/昨天/.test(u)) return { after: new Date(startOfToday.getTime() - day), before: startOfToday };
  if (/本周|这周|这星期/.test(u)) {
    const dow = (now.getDay() + 6) % 7; // 周一为一周之始
    return { after: new Date(startOfToday.getTime() - dow * day) };
  }
  if (/上周/.test(u)) {
    const dow = (now.getDay() + 6) % 7;
    const thisMon = new Date(startOfToday.getTime() - dow * day);
    return { after: new Date(thisMon.getTime() - 7 * day), before: thisMon };
  }
  const m = u.match(/(\d+)\s*(天|日|周|个月|月)内?/);
  if (m) {
    const n = parseInt(m[1]!, 10);
    const mul = m[2] === '周' ? 7 : m[2] === '个月' || m[2] === '月' ? 30 : 1;
    return { after: new Date(now.getTime() - n * mul * day) };
  }
  if (/最近|近期|latest|recent/i.test(u)) return { after: new Date(now.getTime() - 30 * day) };
  return {};
}

/**
 * 从话里抽搜索关键词（去掉指令性词汇）。
 *
 * ⚠ 踩过的坑：纯靠一串 replace 去词，很容易留下残渣 ——
 * 「找一下 xiaohulu 的 agent 文件」被抠成「一下 xiaohulu agent」，
 * 带着"一下"这种噪音去搜，命中率骤降。
 *
 * 所以改成**整词替换 + 反复清理**：替换后要再 trim、再去掉残留的助词，
 * 直到稳定为止。
 */

/** 指令性词汇（整词匹配，按长度倒序替换避免短词破坏长词） */
const STOP_PHRASES = [
  '帮我找一下', '帮我搜一下', '帮我找找', '帮我找', '帮我查',
  '找一下', '搜一下', '查一下', '看一下', '找找看', '搜搜看',
  '在文件夹里显示', '在资源管理器里显示', '打开所在文件夹', '打开所在目录',
  '有哪些', '有什么', '在哪里', '在哪', '是什么',
  '我最近', '最近改过的', '最近改过', '改过的', '修改过的',
  '本地', '电脑上', '机器上', '这里面', '哪些',
  '一下', '一个', '一些', '帮我', '请问', '麻烦',
];

const STOP_WORDS = [
  '找', '搜', '查', '搜索', '查找', '寻找', '看看', '显示', '打开', '启动', '运行',
  '文件', '文件夹', '目录', '资源管理器', '里面', '里', '中', '的', '了', '在', '有', '是',
  '我', '你', '请', '想要', '要', '想', '和', '与', '及',
  // 方位/时间残留（组合词被拆开后常留下这些）
  '下', '上', '内', '外', '前', '后', '旁边',
  '一周', '一周内', '一月', '一天', '改过', '改的', '新改', '新增', '创建',
  'find', 'search', 'locate', 'open', 'reveal', 'show', 'file', 'files', 'the', 'a', 'an', 'in', 'on',
];

function extractKeyword(u: string): string {
  let s = u;

  // 1. 去掉路径（它由 -path 参数承担）
  s = s.replace(/[A-Za-z]:\\[^\s，。、]*/g, ' ');

  // 2. 去掉时间描述
  s = s.replace(
    /(今天|昨天|前天|本周|这周|这星期|上周|上星期|最近|近期|刚刚|刚才|\d+\s*(天|日|周|个?月|年)内?|过去\s*\d+\s*(天|日|周|个?月))/g,
    ' ',
  );

  // 3. 去掉扩展名别名（已转成 ext 过滤条件）
  for (const alias of Object.keys(EXT_ALIAS)) {
    s = s.split(alias).join(' ');
  }
  // 去掉裸扩展名 token（如 "ts 文件" 里的 ts）
  s = s.replace(/\b([a-z0-9]{1,6})\b/gi, (m) => (KNOWN_EXT.has(m.toLowerCase()) ? ' ' : m));

  // 4. 去掉指令短语（长的先替换）
  for (const ph of [...STOP_PHRASES].sort((a, b) => b.length - a.length)) {
    s = s.split(ph).join(' ');
  }

  // 5. 去掉指令词（中英分开处理：中文直接替换，英文整词替换）
  for (const w of STOP_WORDS) {
    if (/^[a-z]+$/i.test(w)) {
      s = s.replace(new RegExp(`\\b${w}\\b`, 'gi'), ' ');
    } else {
      s = s.split(w).join(' ');
    }
  }

  // 6. 收尾：去掉纯标点与多余空白
  s = s.replace(/[，。、！？；：""''（）()\[\]{}<>《》~`!@#$%^&*+=|\\/]/g, ' ');
  return s.replace(/\s+/g, ' ').trim();
}

/** 从话里抽搜索根目录。 */
function detectRoot(u: string, cwd?: string): string | undefined {
  // 显式盘符路径，如 D:\project
  const p = u.match(/([A-Za-z]:\\[^\s，。]*)/);
  if (p) return p[1]!.replace(/[\\/]+$/, '');
  // 常见语义
  if (/桌面|desktop/i.test(u)) return undefined; // 交给 Everything 全盘，靠关键词定位
  if (/下载|downloads/i.test(u)) return undefined;
  if (/项目|project/i.test(u) && cwd) return cwd;
  return undefined;
}

function humanSize(bytes?: number): string {
  if (bytes == null) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export const localFileCapability: Capability = {
  id: 'localfile',
  name: '本地文件',
  description:
    '搜索本机文件（基于 Everything 索引，毫秒级全盘搜索），可按名称、路径、扩展名、修改时间检索；' +
    '也能打开文件或用资源管理器定位到它。适合「找一下 XX 文件」「我上周改过的 ts」「D 盘的视频」这类需求。',
  /**
   * 搜索只读文件系统（Everything 的索引查询），但 action=open/reveal
   * 会让宿主真的去打开文件或弹资源管理器 —— 那是写不了东西的「启动」动作，
   * 界面上会看到窗口弹出来，属 FileRead 档够用的范围。
   * 一旦这个能力将来加上删除/改名，这里必须跟着升到 FileAccess。
   */
  permissions: CapabilityPermission.FileRead,
  routing: {
    examples: [
      '找一下那个文件', '搜索本地文件', '我上周改过的文件', 'D 盘有什么视频',
      'find the report file', '本地有哪些 pdf', '打开那个文件', '在文件夹里显示',
      '桌面上的图片', '找找 ts 源码',
    ],
    fastPath: false,
    priority: 8,
  },
  params: [
    { name: 'query', description: '搜索关键词（文件名或路径片段）', required: false },
    { name: 'ext', description: '扩展名过滤，多个用逗号分隔，如 ts,js', required: false },
    { name: 'under', description: '限定搜索目录的绝对路径，如 D:\\project', required: false },
    { name: 'days', description: '只看最近 N 天修改的', required: false },
    { name: 'limit', description: '返回条数，默认 20', required: false },
    { name: 'action', description: 'open=打开文件，reveal=资源管理器定位', required: false },
  ],

  async run(inv: CapabilityInvocation): Promise<CapabilityResult> {
    const u = inv.utterance;
    const p = inv.params;

    // ── 前置检查：Everything 是否可用 ──
    const [esPath, running] = await Promise.all([findEs(), everythingRunning()]);
    if (!esPath) {
      return {
        answer:
          '本地搜索需要 Everything 的命令行工具 es.exe，我没找到它。\n\n' +
          '把它放到项目的 bin/ 目录下就行（官网免费下载 ES，115KB）。\n' +
          '下载页：https://www.voidtools.com/downloads/ → "Everything Command-line Interface"',
        evidence: [{ grade: 'none', label: '缺少 es.exe' }],
        confidence: 0.2,
        limits: { gaps: ['未安装 es.exe，无法搜索'], caveats: ['本结果不含任何文件数据'] },
      };
    }
    if (!running) {
      return {
        answer:
          '找到 es.exe 了，但 Everything 主程序没在运行 —— 它才是维护索引的那个。\n\n' +
          '启动 Everything 后我就能毫秒级搜全盘了（它要先把索引建好，第一次启动可能要等一会儿）。',
        evidence: [{ grade: 'none', label: 'Everything 未运行' }],
        confidence: 0.2,
        limits: { gaps: ['Everything 进程未运行'], caveats: ['本结果不含任何文件数据'] },
      };
    }

    // ── 组装查询参数 ──
    const action = (typeof p.action === 'string' && ['open', 'reveal'].includes(p.action)
      ? (p.action as 'open' | 'reveal')
      : detectAction(u)) ?? null;

    const extFromParam =
      typeof p.ext === 'string' ? p.ext.split(',').map((s) => s.trim()).filter(Boolean) : undefined;
    const ext = extFromParam?.length ? extFromParam : detectExt(u);

    const under = (typeof p.under === 'string' && p.under) || detectRoot(u, inv.context?.cwd);

    const tr = detectTimeRange(u);
    const daysFromParam = typeof p.days === 'number' ? p.days : parseInt(String(p.days ?? ''), 10);
    if (Number.isFinite(daysFromParam) && daysFromParam > 0) {
      tr.after = new Date(Date.now() - daysFromParam * 24 * 3600 * 1000);
    }

    const keyword =
      (typeof p.query === 'string' && p.query.trim()) || extractKeyword(u) || '';

    // 时间范围本身就是搜索条件 → 允许空关键词
    const hasTimeOnly = !keyword && !ext && (tr.after || tr.before);
    if (!keyword && !ext && !hasTimeOnly) {
      return {
        answer:
          '你想找什么？告诉我文件名或类型就行，比如「找一下上周改过的 ts 文件」「D 盘有什么视频」。\n\n' +
          `（当前索引 ${(await indexCount())?.toLocaleString('zh-CN') ?? '?'} 条文件）`,
        evidence: [{ grade: 'none', label: '缺少搜索词' }],
        confidence: 0.3,
        limits: { gaps: ['没提取到有效的搜索关键词'] },
      };
    }

    const opts: SearchOptions = {
      limit: typeof p.limit === 'number' ? p.limit : 20,
      under,
      kind: 'file',
      ext,
      modifiedAfter: tr.after,
      modifiedBefore: tr.before,
      sort: tr.after || tr.before ? 'date-modified' : undefined,
      descending: true,
      // node_modules 这类噪音默认排除 —— 数量巨大且几乎无用。
      // ⚠ 不要写成 '\node_modules\'（带反斜杠）：ES 会把反斜杠当转义，
      // 排不掉反而可能报错。用纯名字，ES 按路径片段匹配。
      exclude: ['node_modules', '.git', '$RECYCLE.BIN', 'AppData\\Local\\Temp'],
    };

    let hits: FileHit[];
    try {
      hits = await searchFiles(keyword, opts);
    } catch (e) {
      const msg = (e as Error).message;
      return {
        answer:
          `搜索出错了：${msg}\n\n` +
          (/(not running|not found|Unable to connect)/i.test(msg)
            ? '看起来 Everything 没在运行 —— 启动它再试。'
            : '换个说法或者缩小范围试试。'),
        evidence: [{ grade: 'none', label: '搜索失败' }],
        confidence: 0.15,
        limits: { gaps: [msg] },
      };
    }

    if (hits.length === 0) {
      const desc = [
        keyword && `名字含「${keyword}」`,
        ext?.length && `类型 ${ext.join('/')}`,
        under && `在 ${under} 下`,
        (tr.after || tr.before) && '在指定时间范围内',
      ]
        .filter(Boolean)
        .join('、');
      return {
        answer:
          `没找到符合条件的文件（${desc || '未指定条件'}）。\n\n` +
          '可能是关键词太窄，或者 Everything 的索引还没覆盖到那个位置 —— ' +
          '如果文件在移动硬盘/U盘上，Everything 默认不索引这类可移动磁盘。',
        evidence: [{ grade: 'direct', label: 'Everything 索引查询', ref: 'es://search', quote: desc }],
        confidence: 0.75,
        limits: {
          gaps: ['零结果 —— 但这不等于文件不存在'],
          caveats: ['Everything 默认不索引可移动磁盘与部分系统目录'],
        },
      };
    }

    // ── 动作：打开 / 定位 ──
    if (action && inv.host) {
      const target = hits[0]!;
      const done =
        action === 'open'
          ? await inv.host.openPath(target.path)
          : await inv.host.revealInFolder(target.path);
      const verb = action === 'open' ? '打开' : '在资源管理器里定位';
      if (done.ok) {
        return {
          answer: `已经${verb}：${target.name}\n\n${target.path}`,
          data: { hits, action, target: target.path },
          evidence: [
            { grade: 'direct', label: `Everything 索引 · ${verb}`, ref: target.path, quote: target.name },
          ],
          confidence: 0.95,
          limits: {},
        };
      }
      return {
        answer: `${verb}失败：${done.error ?? '未知原因'}\n\n文件路径：${target.path}`,
        data: { hits, action, target: target.path },
        evidence: [{ grade: 'direct', label: 'Everything 索引', ref: target.path, quote: target.name }],
        confidence: 0.6,
        limits: { gaps: [`${verb}失败：${done.error}`] },
      };
    }

    // ── 纯搜索结果 ──
    const top = hits.slice(0, 12);
    const lines = top.map((h, i) => {
      const meta = [humanSize(h.size), h.modified].filter(Boolean).join(' · ');
      return `${i + 1}. ${h.name}\n   ${h.dir}${meta ? `\n   ${meta}` : ''}`;
    });

    const desc = [
      keyword && `含「${keyword}」`,
      ext?.length && `类型 ${ext.join('/')}`,
      under && `在 ${under} 下`,
      (tr.after || tr.before) && '指定时间内',
    ]
      .filter(Boolean)
      .join('、');

    const evidence: Evidence[] = [
      {
        grade: 'direct',
        label: `Everything 索引查询（${desc}）`,
        ref: 'es://search',
        count: hits.length,
        quote: keyword || ext?.join(',') || 'time-range',
      },
      ...top.slice(0, 5).map((h): Evidence => ({
        grade: 'direct',
        label: h.name,
        ref: h.path,
        quote: [humanSize(h.size), h.modified].filter(Boolean).join(' · '),
      })),
    ];

    // 提示可用的后续动作
    const hint = inv.host
      ? '\n\n（想打开就说「打开第一个」，想定位到文件夹就说「在文件夹里显示」）'
      : '';

    return {
      answer:
        `找到 ${hits.length} 个匹配${desc ? `（${desc}）` : ''}，前 ${top.length} 个：\n\n` +
        lines.join('\n') +
        hint,
      data: { hits: top, total: hits.length, query: keyword, ext, under },
      evidence,
      confidence: 0.92,
      limits: {
        freshness: `Everything 索引实时状态，查询时刻 ${new Date().toLocaleTimeString('zh-CN')}`,
        caveats: hits.length > 200 ? ['结果被截断，建议缩小范围'] : undefined,
      },
    };
  },
};
