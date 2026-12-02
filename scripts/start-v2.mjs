/**
 * Starts Xiaohulu 2.0 (Tauri v2 native desktop app + local Node Kernel server).
 * Detached so closing your terminal keeps Xiaohulu alive in the system tray.
 */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const releaseExe = path.join(root, 'src-tauri', 'target', 'release', 'xiaohulu.exe');
const debugExe = path.join(root, 'src-tauri', 'target', 'debug', 'xiaohulu.exe');
const exe = existsSync(releaseExe) ? releaseExe : debugExe;

if (!existsSync(exe)) {
  console.error('未找到编译产物 xiaohulu.exe，请先执行: npm run v2:build');
  process.exit(1);
}

const child = spawn(exe, [], {
  cwd: root,
  detached: true,
  stdio: 'ignore',
});
child.unref();

console.log(`小葫芦 2.0 已常驻启动 (${path.relative(root, exe)})`);
console.log('· 屏幕顶部：灵动岛（按 Alt+Q 液态展开提问舱）');
console.log('· 系统托盘：晨光琉璃小葫芦图标（左键打开洁净工作台）');
