/**
 * Electron 主进程 —— 小葫芦的「容器」。
 *
 * 形态要点（这是从「桌面常驻小球」到「随时随地唤起」的核心转变）：
 *
 *   1. 常驻不可见 —— 平时不在屏幕上占任何位置
 *   2. 双击 Ctrl 唤起 —— 面板出现在**光标附近**（不是固定角落）
 *   3. 跟随光标 —— "它来我这儿"，而不是"我去它那儿"
 *   4. 失焦即隐藏 —— 用完就走，不挡视线
 *   5. 备用入口 —— Alt+Space 与托盘，保证任何环境下都能唤起
 */

import {
  app, BrowserWindow, ipcMain, screen, Tray, Menu, globalShortcut,
  nativeImage, shell,
} from 'electron';
import fs from 'node:fs';
import path from 'node:path';

import { Kernel } from '../kernel/index.js';
import { DoubleCtrlHotkey } from './hotkey.js';
import { hostBridge } from './report.js';

declare const __dirname: string;

/**
 * 安全的日志 —— 主进程里所有 console.log 都应走这里。
 *
 * ⚠ 真实崩溃（用户截图报上来的）：
 *   `Error: EPIPE: broken pipe, write` at console.log → **整个主进程挂掉**。
 *
 * 触发条件：进程被 detached 拉起、stdout 管道被另一端关闭后（比如
 * 终端退出、日志重定向的 stream 销毁），任何一次 console.log 都会抛 EPIPE。
 * 而 Electron 主进程里未捕获的异常 = 整个应用崩掉，弹一个红叉对话框。
 *
 * 一个"写日志"的动作不该能让应用崩掉 —— 所以这里把异常吞掉。
 * console 是调试手段，不是关键路径。
 */
function log(...args: unknown[]): void {
  try {
    console.log(...args);
  } catch {
    // stdout 没了就算了，绝不能因此崩掉应用
  }
}

function logErr(...args: unknown[]): void {
  try {
    console.error(...args);
  } catch {
    /* 同上 */
  }
}

/**
 * 面板尺寸 —— 自适应工作区。
 *
 * 教训：写死 620x440 时，在 1280x680 的工作区上它占了 65% 高度，
 * 「贴着光标」在几何上就不可能（必然被夹到屏幕边缘）。
 *
 * 现在目标 500x340，且两边都不超过工作区 55%。
 *
 * 展开态：长回答要能舒服读，所以支持「一键展开」到屏幕可用最大尺寸。
 * 小屏（本机工作区仅 1280x680）上这是唯一可行的方案 —— 单纯放大默认面板
 * 会直接占满屏高（900x680 就是 100%）。
 */
const PREFERRED_W = 500;
const PREFERRED_H = 340;
const MAX_RATIO = 0.55;

/** 展开态的尺寸上限（取工作区的一定比例，留出边距不要贴边） */
const EXPAND_RATIO_W = 0.82;
const EXPAND_RATIO_H = 0.92;
const EXPAND_MIN_W = 760;
const EXPAND_MIN_H = 520;

let expanded = false;

/** 紧凑态尺寸：贴近光标的那个小面板 */
function compactSize(): { w: number; h: number } {
  const cursor = screen.getCursorScreenPoint();
  const wa = screen.getDisplayNearestPoint(cursor).workArea;
  return {
    w: Math.round(Math.min(PREFERRED_W, wa.width * MAX_RATIO)),
    h: Math.round(Math.min(PREFERRED_H, wa.height * MAX_RATIO)),
  };
}

/** 展开态尺寸：屏幕可用最大（但不贴边） */
function expandedSize(): { w: number; h: number } {
  const cursor = screen.getCursorScreenPoint();
  const wa = screen.getDisplayNearestPoint(cursor).workArea;
  return {
    w: Math.round(Math.max(EXPAND_MIN_W, wa.width * EXPAND_RATIO_W)),
    h: Math.round(Math.max(EXPAND_MIN_H, wa.height * EXPAND_RATIO_H)),
  };
}

let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let kernel: Kernel;
let hotkey: DoubleCtrlHotkey | null = null;
let interactive = false;
let panelVisible = false;
let rendererReady = false;
let quitting = false;
/** 模型（大脑）可用性，形如「可用 ✓ cn:hy3-b」或「不可用：原因」 */
let brainStatus: string | null = null;

/* ============================================================
   窗口：常驻但不可见，唤起时才出现在光标附近
   ============================================================ */

function createWindow() {
  win = new BrowserWindow({
    width: PREFERRED_W,
    height: PREFERRED_H,
    show: false,               // 关键：默认不显示
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: true,         // 它是"层"，不是"窗口"
    resizable: false,
    movable: false,            // 位置由程序决定（跟随光标）
    hasShadow: false,
    focusable: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  win.setAlwaysOnTop(true, 'screen-saver');
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.setIgnoreMouseEvents(true, { forward: true });

  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

  // ⚠ 不用 win.on('blur') 自动隐藏。
  //
  // 实测：transparent + alwaysOnTop + skipTaskbar 的窗口在 Windows 上
  // focus() 常常拿不到真焦点，blur 会立刻触发 —— 面板"显示后自己消失"，
  // 窗口矩形明明算对了（620x440 @ 40,88），vis 却是 False。
  //
  // 改为显式驱动：Esc / 关闭按钮 / 再次按热键 收起。
  // 这更符合"用完就走"，而且行为可预测 —— 不会莫名其妙消失。

  win.on('closed', () => {
    win = null;
  });
}

/** 当前状态下的目标尺寸。 */
function targetSize(): { w: number; h: number } {
  return expanded ? expandedSize() : compactSize();
}

/** 计算面板位置：光标附近，且保证不出屏。 */
function positionNearCursor(): void {
  if (!win) return;

  const { w: W, h: H } = targetSize();
  // 尺寸可能随所在屏变化（不同屏分辨率/缩放不同）
  const cur = win.getSize();
  if (cur[0] !== W || cur[1] !== H) win.setSize(W, H);

  const cursor = screen.getCursorScreenPoint();          // DIP
  const display = screen.getDisplayNearestPoint(cursor);
  const wa = display.workArea;

  const GAP = 14;

  // 展开态：占屏幕大块地方，贴着光标放没意义（反而可能一半在屏外），
  // 直接居中更符合"展开来读东西"的预期。
  if (expanded) {
    const x = wa.x + Math.round((wa.width - W) / 2);
    const y = wa.y + Math.round((wa.height - H) / 2);
    win.setPosition(x, y);
    if (process.env.XIAOHULU_DEBUG_POS === '1') {
      log(`[pos] EXPANDED size=${W}x${H} wa=(${wa.x},${wa.y},${wa.width}x${wa.height}) -> set=(${x},${y})`);
    }
    return;
  }

  // 横向：优先放在光标右侧；右侧放不下则放左侧
  let x: number;
  if (cursor.x + GAP + W <= wa.x + wa.width) {
    x = cursor.x + GAP;
  } else if (cursor.x - GAP - W >= wa.x) {
    x = cursor.x - GAP - W;
  } else {
    // 两侧都放不下（罕见）→ 夹进工作区
    x = Math.min(Math.max(cursor.x - W / 2, wa.x), wa.x + wa.width - W);
  }

  // 纵向：优先让面板顶部略高于光标（面板"托"在光标下方一点），
  // 放不下就上移，但**只移动必要的距离** —— 而不是直接贴到屏幕顶端。
  // 之前就是"越界就夹到 0"，导致面板总是跑到屏幕最上面，看起来完全没跟随光标。
  let y = cursor.y + GAP;
  if (y + H > wa.y + wa.height) {
    // 尝试放到光标上方
    const above = cursor.y - GAP - H;
    y = above >= wa.y ? above : Math.max(wa.y, wa.y + wa.height - H);
  }

  win.setPosition(Math.round(x), Math.round(y));

  if (process.env.XIAOHULU_DEBUG_POS === '1') {
    log(
      `[pos] cursor=(${cursor.x},${cursor.y}) size=${W}x${H} ` +
      `wa=(${wa.x},${wa.y},${wa.width}x${wa.height}) scale=${display.scaleFactor} ` +
      `-> set=(${Math.round(x)},${Math.round(y)}) actual=${JSON.stringify(win.getPosition())}`,
    );
  }
}

/**
 * 展开 / 收起面板。
 *
 * 为什么要这个：本机工作区只有 1280x680，紧凑面板（500x340）读长回答太挤，
 * 而放大默认尺寸又会直接占满屏高。
 * 所以让用户**按需展开** —— 想舒服读就展开，平时还是贴着光标的小浮层。
 */
function setExpanded(next: boolean): void {
  if (!win) return;
  if (expanded === next) return;
  expanded = next;
  positionNearCursor();
  win.webContents.send('ui:expanded', expanded);
}

/* ============================================================
   显示 / 隐藏
   ============================================================ */

function showPanel(): void {
  if (!win || quitting) return;

  positionNearCursor();
  win.show();
  win.focus();
  panelVisible = true;
  setInteractive(true);
  win.webContents.send('ui:open-panel');
}

function hidePanel(): void {
  if (!win || quitting) return;
  panelVisible = false;
  // 收起时恢复紧凑态 —— 下次唤起应该还是贴着光标的小面板，
  // 而不是保留上次展开的大尺寸（否则会显得"它自己变大了"）。
  if (expanded) {
    expanded = false;
    win.webContents.send('ui:expanded', false);
  }
  win.webContents.send('ui:hide-panel');
  win.hide();
  setInteractive(false);
}

function togglePanel(): void {
  if (panelVisible) hidePanel();
  else showPanel();
}

/** 切换鼠标穿透。 */
function setInteractive(next: boolean): void {
  if (!win || interactive === next) return;
  interactive = next;
  win.setIgnoreMouseEvents(!next, { forward: true });
}

/* ============================================================
   IPC
   ============================================================ */

function registerIpc(): void {
  ipcMain.handle('ui:ready', () => {
    rendererReady = true;
    log('[ui] 渲染层已就绪');
    return true;
  });

  ipcMain.handle('window:set-interactive', (_e, v: boolean) => {
    setInteractive(!!v);
    return true;
  });

  ipcMain.handle('window:hide-panel', () => {
    hidePanel();
    return true;
  });

  ipcMain.handle('window:toggle-panel', () => {
    togglePanel();
    return true;
  });

  /** 展开 / 收起面板（长回答时用）。 */
  ipcMain.handle('window:set-expanded', (_e, v: boolean) => {
    setExpanded(!!v);
    return { ok: true, expanded };
  });

  ipcMain.handle('window:drag-by', (_e, dx: number, dy: number) => {
    if (!win) return false;
    const pos = win.getPosition();
    const size = win.getSize();
    const cx = pos[0] ?? 0;
    const cy = pos[1] ?? 0;
    const w = size[0] ?? PREFERRED_W;
    const h = size[1] ?? PREFERRED_H;
    const next = clampToDisplay(cx + Math.round(dx), cy + Math.round(dy), w, h);
    win.setPosition(next.x, next.y);
    return true;
  });

  // ── 内核 ──
  ipcMain.handle('kernel:handle', async (_e, utterance: string) => {
    try {
      return { ok: true, data: await kernel.handle(String(utterance ?? '')) };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  });

  ipcMain.handle('kernel:status', async () => {
    try {
      return { ok: true, data: await kernel.status() };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  });

  ipcMain.handle('kernel:check', async () => {
    try {
      return { ok: true, data: await kernel.checkLLM() };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  });

  // 环境信息：供"这个文件用什么打开"这类判断使用
  ipcMain.handle('env:context', async () => {
    const c = screen.getCursorScreenPoint();
    const d = screen.getDisplayNearestPoint(c);
    return {
      platform: process.platform,
      cwd: process.cwd(),
      cursor: { x: c.x, y: c.y },
      displayId: d.id,
      scale: d.scaleFactor,
    };
  });

  ipcMain.handle('shell:open-external', async (_e, url: string) => {
    try {
      if (/^https?:\/\//i.test(url)) {
        await shell.openExternal(url);
        return { ok: true };
      }
      return { ok: false, error: '只允许 http/https' };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  });

  ipcMain.handle('app:quit', () => {
    quitting = true;
    app.quit();
    return true;
  });
}

function clampToDisplay(x: number, y: number, w: number, h: number) {
  const display = screen.getDisplayNearestPoint({ x: x + w / 2, y: y + h / 2 });
  const a = display.workArea;
  const marginX = Math.round(w * 0.4);
  const marginY = Math.round(h * 0.4);
  return {
    x: Math.min(Math.max(x, a.x - w + marginX), a.x + a.width - marginX),
    y: Math.min(Math.max(y, a.y - h + marginY), a.y + a.height - marginY),
  };
}

/* ============================================================
   托盘
   ============================================================ */

/**
 * 读预生成的托盘图标数据（assets/tray-icons.bin）。
 *
 * 格式： [u32 count][ 每项: u32 size, u32 len, BGRA bytes... ]
 *
 * 为什么用预生成的位图而不是运行时画：
 *   精灵球时代的做法是在代码里循环填像素 —— 小葫芦是斜向渐变 + 曲线轮廓，
 *   运行时逐像素渲染既慢又容易走样。改成构建期用 scripts/make-icon.mjs 生成，
 *   同一份几何同时产出 SVG（界面）和 BGRA（托盘），不会两套走样。
 */
function makeTrayIcon(): Electron.NativeImage {
  try {
    const bin = fs.readFileSync(path.join(__dirname, '..', '..', 'assets', 'tray-icons.bin'));
    const count = bin.readUInt32LE(0);
    let off = 4;
    const images: Array<{ size: number; img: Electron.NativeImage }> = [];
    const scaleFactors: number[] = [];

    for (let i = 0; i < count; i++) {
      const size = bin.readUInt32LE(off);
      const len = bin.readUInt32LE(off + 4);
      const bgra = bin.subarray(off + 8, off + 8 + len);
      off += 8 + len;
      const img = nativeImage.createFromBuffer(Buffer.from(bgra), {
        width: size,
        height: size,
      });
      images.push({ size, img });
    }

    if (images.length === 0) throw new Error('图标数据为空');

    // 以最大的为基准，其余按尺寸推 scaleFactor（Windows 按 DPI 自动挑）
    const base = images[images.length - 1]!;
    for (const { size, img } of images) {
      if (size === base.size) continue;
      images[0]!.img.addRepresentation({
        scaleFactor: size / base.size,
        width: size,
        height: size,
        buffer: img.toPNG(),
      });
    }
    return base.img;
  } catch (e) {
    // 兜底：图标缺失也要能起，用一个 1×1 透明图占位并明确告警
    logErr(`[tray] 图标加载失败（${(e as Error).message}），用占位图`);
    return nativeImage.createEmpty();
  }
}

function createTray(): void {
  tray = new Tray(makeTrayIcon());
  tray.setToolTip('小葫芦 · 双击 Ctrl 唤起');

  const autoLaunch = app.getLoginItemSettings().openAtLogin;

  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '唤起面板  (双击 Ctrl / Alt+Space)', click: () => showPanel() },
    { label: '看看会做什么', click: () => { showPanel(); win?.webContents.send('ui:ask', '你会什么'); } },
    { type: 'separator' },
    {
      // 常驻的东西应该能开机自启，否则每次重启都要手动拉起来
      label: '开机自动启动',
      type: 'checkbox',
      checked: autoLaunch,
      click: (item) => {
        app.setLoginItemSettings({
          openAtLogin: item.checked,
          // 打包后 process.execPath 就是 exe；开发模式指向 electron + 项目路径
          path: process.execPath,
          args: app.isPackaged ? [] : [path.resolve(__dirname, '..', '..')],
        });
        const now = app.getLoginItemSettings().openAtLogin;
        tray?.setToolTip(`小葫芦 · 常驻中${now ? '（开机自启已开）' : ''}`);
        log(`[tray] 开机自启: ${now ? '已开启' : '已关闭'}`);
      },
    },
    { type: 'separator' },
    { label: '退出小葫芦', click: () => { quitting = true; app.quit(); } },
  ]));
  tray.on('click', () => togglePanel());
}

/**
 * 更新托盘提示 —— 把真实热键状态告诉用户。
 *
 * 意义：小葫芦是隐身的（没有常驻可见窗口），「它还在不在」只能靠托盘判断。
 * 如果主热键没注册上（环境限制），必须**明确说出来并指路到备用方式**，
 * 而不是让你按半天没反应、自己猜是不是坏了。
 */
function updateTrayStatus(): void {
  if (!tray) return;
  const doubleCtrlOk = hotkey?.isReady?.() ?? false;
  const altOk = globalShortcut.isRegistered('Alt+Space');

  const lines = ['小葫芦 · 常驻中'];
  lines.push('');
  lines.push(`双击 Ctrl：${doubleCtrlOk ? '可用 ✓' : '不可用（往下看）'}`);
  lines.push(`Alt+Space：${altOk ? '可用 ✓' : '不可用'}`);
  lines.push(`模型：${brainStatus ?? '检查中…'}`);
  if (!doubleCtrlOk) {
    lines.push('');
    lines.push('双击 Ctrl 在这台机器上读不到按键（环境限制），');
    lines.push('请用 Alt+Space 或直接点这个图标。');
  }
  if (brainStatus && !brainStatus.startsWith('可用')) {
    lines.push('');
    lines.push('模型走 WorkBuddy 的本地网关（127.0.0.1:7863），');
    lines.push('它不是常驻的 —— 启动 WorkBuddy 即可恢复。');
  }
  tray.setToolTip(lines.join('\n'));
}

/* ============================================================
   启动
   ============================================================ */

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => showPanel());

  app.whenReady().then(async () => {
    // host 让能力可以请求「打开浏览器看详报」；
    // 内核本身不依赖 Electron —— 传了才有这能力，不传也能跑。
    kernel = new Kernel({ host: hostBridge });
    await kernel.init();

    registerIpc();
    createWindow();
    createTray();

    /**
     * 启动时探一次「大脑」通不通。
     *
     * 小葫芦的模型走 WorkBuddy 的本地网关（127.0.0.1:7863），
     * 那个服务**不是常驻的** —— WorkBuddy 不开它就不在。
     * 与其等用户提问才发现答不上来，不如启动就告诉他。
     */
    kernel
      .checkLLM()
      .then((r) => {
        brainStatus = r.ok ? `可用 ✓ ${r.model}` : `不可用：${r.detail}`;
        if (r.ok) {
          log(`[brain] 模型可用：${r.model}`);
        } else {
          logErr(`[brain] ⚠ 模型不可用：${r.detail}`);
        }
        updateTrayStatus();
      })
      .catch((e) => {
        brainStatus = `自检异常：${e?.message ?? e}`;
        logErr(`[brain] 自检异常: ${e?.message ?? e}`);
        updateTrayStatus();
      });

    // 备用热键：Electron 原生支持，必定可用
    const altOk = globalShortcut.register('Alt+Space', () => togglePanel());
    log(`[hotkey] Alt+Space ${altOk ? '已注册' : '注册失败'}`);

    // 主热键：双击 Ctrl（自实现）
    hotkey = new DoubleCtrlHotkey({
      onDoubleTap: () => togglePanel(),
      onStatus: (s) => {
        if (s.warning) log('[hotkey] ⚠ ' + s.warning);
        else if (s.ready) log('[hotkey] 双击 Ctrl 监听已就绪');
        // 自检结果出来后刷新托盘提示 —— 那时才知道热键到底能不能用
        updateTrayStatus();
      },
    });
    await hotkey.start();

    // 稍后再刷一次：自检要几秒才有结果
    setTimeout(() => updateTrayStatus(), 7000);

    /**
     * 就绪反馈 —— 让「它还活着」变得可感知。
     *
     * 起因：进程被误杀（比如我清理测试环境时无差别 Stop-Process），
     * 用户按快捷键没反应，但**屏幕上没有任何线索**说明它已经不在跑了 ——
     * 只能自己猜「是不是坏了」。这体验很糟。
     *
     * 小葫芦本身没有可见窗口（常驻即隐身），所以唯一能承载状态的
     * 就是托盘：图标在 = 活着，悬停能看到热键说明。
     */
    updateTrayStatus();

    // 启动确认：短暂显示面板，让你看到"我起来了，可以用了"
    if (process.env.XIAOHULU_NO_GREETING !== '1') {
      setTimeout(() => {
        if (!panelVisible) showPanel();
      }, 500);
    }

    // 调试开关：启动即显示面板，便于自动化验收定位逻辑
    if (process.env.XIAOHULU_SHOW_ON_START === '1') {
      setTimeout(() => showPanel(), 400);
    }

    // 调试开关：把光标移到指定坐标，验证"跟随光标"
    const at = process.env.XIAOHULU_CURSOR_AT;
    if (at && /^\d+,\d+$/.test(at)) {
      const [x, y] = at.split(',').map(Number);
      screen.getCursorScreenPoint(); // 触发一次读取
      const { execFile } = await import('node:child_process');
      execFile('powershell.exe',
        ['-NoProfile', '-Command', `Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Cursor]::Position = New-Object System.Drawing.Point(${x},${y})`],
        () => { /* 忽略结果 */ });
      log(`[debug] 光标将移到 ${x},${y}`);
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  // 关窗不等于退出 —— 它是常驻的层，托盘里活着
  app.on('window-all-closed', () => { /* 保持常驻 */ });

  /**
   * 未捕获异常的兜底。
   *
   * 小葫芦是**常驻**的：它应该一直活着，而不是因为某个未预料的异常
   * 突然消失（用户只会看到"快捷键没反应"）。
   *
   * 所以这里不退出，只记录 —— 除非异常发生在关键路径上，
   * 否则让它继续跑比直接崩掉好。真出了大问题，托盘图标仍在，
   * 用户可以右键退出重启。
   */
  process.on('uncaughtException', (err) => {
    logErr('[fatal] 未捕获异常（已兜底，进程继续）:', err?.message ?? err);
    if (err?.stack) logErr(err.stack);
  });

  process.on('unhandledRejection', (reason) => {
    logErr('[fatal] 未处理的 Promise 拒绝（已兜底）:', reason);
  });

  app.on('before-quit', () => { quitting = true; });

  app.on('will-quit', () => {
    hotkey?.stop();
    globalShortcut.unregisterAll();
  });
}
