/**
 * Preload —— 渲染层与主进程之间唯一的桥。
 *
 * 只暴露必要方法，不给渲染层任何 Node/文件系统权限。
 * 这是安全边界，也是「薄脸」的实现方式：脸只能说话，不能乱动。
 */

import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('xiaohulu', {
  /** 入口唯一的方法：把一句话交给内核 */
  handle: (utterance: string) => ipcRenderer.invoke('kernel:handle', utterance),

  /** 运行时状态（能力清单、记忆统计、模型是否配好） */
  status: () => ipcRenderer.invoke('kernel:status'),

  /** 模型自检 */
  check: () => ipcRenderer.invoke('kernel:check'),

  /** 鼠标穿透控制 */
  setInteractive: (v: boolean) => ipcRenderer.invoke('window:set-interactive', v),

  /** 收起面板（真正隐藏窗口） */
  hidePanel: () => ipcRenderer.invoke('window:hide-panel'),

  /** 切换显隐 */
  togglePanel: () => ipcRenderer.invoke('window:toggle-panel'),

  /** 展开 / 收起面板（长回答时放大窗口） */
  setExpanded: (v: boolean) => ipcRenderer.invoke('window:set-expanded', v),

  /** 渲染层就绪信号 —— 用于确认 JS 真的执行了 */
  ready: () => ipcRenderer.invoke('ui:ready'),

  /** 拖动窗口（用 movementX/Y 累加，避免 HiDPI 坐标不一致） */
  dragBy: (dx: number, dy: number) => ipcRenderer.invoke('window:drag-by', dx, dy),

  /** 环境上下文：光标位置、所在屏、工作目录 */
  envContext: () => ipcRenderer.invoke('env:context'),

  /** 打开外部链接（白名单：http/https） */
  openExternal: (url: string) => ipcRenderer.invoke('shell:open-external', url),

  quit: () => ipcRenderer.invoke('app:quit'),

  /** 主进程 → 渲染层的指令 */
  onOpenPanel: (cb: () => void) => ipcRenderer.on('ui:open-panel', () => cb()),
  onHidePanel: (cb: () => void) => ipcRenderer.on('ui:hide-panel', () => cb()),
  onAsk: (cb: (text: string) => void) => ipcRenderer.on('ui:ask', (_e, t: string) => cb(t)),
  onExpanded: (cb: (v: boolean) => void) => ipcRenderer.on('ui:expanded', (_e, v: boolean) => cb(v)),
});
