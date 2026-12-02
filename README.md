# 小葫芦 Xiaohulu 2.1

**轻量常驻的个人生活桌面助理 —— 灵动岛 + 双活卡片 + 纯白工作台。**

基于 **Tauri v2 (Rust) + React 19 + Tailwind v4 + 本地 TypeScript Kernel** 构建，整包体积约 11 MB、常驻内存 ~30 MB。融合 **LBM 外挂记忆**、**内置 `dsh-search` v1.2 多引擎搜索**、**零代码 `SKILL.md` 技能包**与**每日自动进化的主人画像数字分身**。

---

## 核心形态与特性

### 1. 灵动岛（Dynamic Island）
- **全局热键 `Alt+Q`** 随时唤起输入胶囊，支持自由拖动（自动记忆位置）与一键收起到系统托盘。
- 实时播报工具执行进度与流式生成状态，结束后自动弹出桌面活卡片。

### 2. 双活卡片（Dual Live Cards）
- **常驻桌面便签**：8 方向所见即所得自由缩放、多色切换、钉住置顶，自动同步至 LBM 外挂记忆。
- **60 秒智能渐隐输出卡**：支持完整 GFM Markdown（表格 / 加粗 / 引用块 / 可点击外链）与天气/新闻原生富卡片流式输出；鼠标悬停暂停、点击唤醒、支持一键钉住或转成桌面便签。

### 3. 纯白工作台（Workbench）
| 页面 | 能力说明 |
|---|---|
| **深度提问** | 流式输出 + 富卡片 + 证据去重 + 一键甩出活卡片 / 转便签 |
| **便签与 LBM** | 管理全部桌面便签 + 跨库联邦检索 + 随手灵感归档 |
| **生活技能包** | 扫描 `~/.xiaohulu/skills/*/SKILL.md` 零代码热插拔，预装 6 个高频生活/办公技能 |
| **定时任务** | 内置后台调度器（支持「每天 08:30」「工作日 15:00」等中文规则） |
| **空间与文件整理** | 直连 LBM 记忆空间树与常用本地目录，AI 规划目录命名与分类；**只移动不删除 + 一键撤销** |
| **公众号阅读库** | 联动 `dsh-search` 免 Key 直抓 `mp.weixin.qq.com` 清洗成纯净 Markdown + 30 秒 AI 速读 + 存入 LBM |
| **AI 模型与 MCP** | 可视化配置多模型故障转移（DeepSeek / 通义 / GLM / Kimi / 本机 Ollama）、`dsh-search` Key 与引擎顺序、和风天气 / NewsNow 增强源及自定义 MCP |
| **主人画像** | 每天 18:00 自动提炼 LBM/便签/阅读记录增量进化，接入 `@dicebear/core` 离线 4 画风「堆积木」换装分身，支持锁定偏好 |

---

## 本地开发与构建

前置环境：Node.js >= 20、Rust 1.80+（Windows 需 WebView2，Win10/11 默认自带）。

```powershell
# 1. 安装根目录与前端依赖
npm install
npm --prefix ui install

# 2. 编译本地 Kernel（含内置 dsh-search MCP 打包）与前端 UI
npm run build
npm run build:ui

# 3. 打包 Release 版桌面程序
cargo build --release --manifest-path src-tauri/Cargo.toml
```

产物位于：
- `src-tauri/target/release/xiaohulu.exe`
- `dist/kernel/server.cjs`
- `dist/mcp/dsh-search.mjs`

如需拷贝到另一台 Windows 电脑运行，只需把 `xiaohulu.exe` 连同 `dist/` 目录一起拷走即可开箱即用。

---

## 数据与隐私边界
- 所有配置、模型密钥、便签、技能与主人画像均仅保存在本机 `~/.xiaohulu/`，绝不上传至第三方。
- 如需接入本机微信聊天记录，推荐使用独立的 LBM 桥接项目单向脱敏写入 LBM，与小葫芦桌面程序彻底解耦。
