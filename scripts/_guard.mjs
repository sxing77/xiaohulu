/**
 * 模型成本守卫 —— 跑测试前的准入检查。
 *
 * 起因（真实事故）：
 *   把内核主模型设成了一个**收费**模型却以为是免费的，
 *   于是每次端到端测试、助手每次回答都在真实产生费用 —— 跑了十几轮才发现。
 *
 * 根因不是"不小心"，而是**没有任何机制阻止这件事**。
 * 所以这里加一道闸：模型没被显式标记为「免费/本地」时，
 * 端到端测试拒绝运行（退出码 2）。
 *
 * 怎么把自己确认免费的模型加进来：
 *   往下面 FREE_MODELS 里加名字就行。
 *   本机端点（localhost / 127.0.0.1）默认视为免费 —— 它不产生云端费用。
 *
 * 用法：
 *   node scripts/test-all.mjs              # 会自动调用本守卫
 *   node scripts/_guard.mjs                # 单独查当前模型是否放行
 */

import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * 已确认**免费**的模型名。
 *
 * 这份名单是「省钱护栏」，不是功能依赖 ——
 * 你用的模型如果不是云端计费的，直接加进来即可。
 * 本机端点无需列在这里（见 isLocal）。
 */
const FREE_MODELS = [
  // 混元系列免费变体（-f 后缀 = free）
  'cn:hy3-b',
  'cn:hy3-c',
  'cn:hy3',
  'cn:hy3-x',
  'cn:hy4-preview-f',
  // 常见本机/免费模型名（按需增删）
  'qwen2.5:7b',
  'qwen2.5:14b',
  'llama3.2',
  'glm-4-flash',
  'deepseek-chat',
];

/**
 * 已知**收费**的模型名（同名变体极易混淆，命中即拒）。
 * 例如 cn:hy4-preview（收费）与 cn:hy4-preview-f（免费）只差一个后缀。
 */
const PAID_MODELS = [
  'cn:hy4-preview',
  'cn:hy4-preview-pro',
  'cn:deepseek-v4.1-flash',
  'cn:deepseek-v4-pro',
  'cn:glm-5.3',
  'cn:glm-5.2',
  'cn:kimi-k2.6',
  'cn:minimax-m3',
  'cn:balanced-model',
  'cn:auto',
];

/** 本机端点不产生云端费用。 */
function isLocal(baseURL) {
  try {
    const h = new URL(baseURL).hostname;
    return h === '127.0.0.1' || h === 'localhost' || h === '::1';
  } catch {
    return false;
  }
}

const CONFIG = path.join(os.homedir(), '.xiaohulu', 'config.json');

/**
 * 检查配置里的模型是否放行。
 * @returns {{ ok: boolean, model: string|null, baseURL: string|null, reason: string }}
 */
export async function checkModelCost() {
  let cfg;
  try {
    cfg = JSON.parse(await fs.readFile(CONFIG, 'utf8'));
  } catch (e) {
    return { ok: false, model: null, baseURL: null, reason: `读不到配置（${e.message}）` };
  }

  // 兼容 v1（llm）与 v2（providers）
  const list = cfg?.providers?.length ? cfg.providers : cfg?.llm ? [cfg.llm] : [];
  if (list.length === 0) {
    return { ok: false, model: null, baseURL: null, reason: '配置里没有模型' };
  }

  const first = list[0];
  const model = first.model ?? null;
  const baseURL = first.baseURL ?? null;

  // 本机端点 → 放行（不产生云端费用）
  if (baseURL && isLocal(baseURL)) {
    return { ok: true, model, baseURL, reason: '本机端点，不计费' };
  }

  if (!model) {
    return { ok: false, model, baseURL, reason: '配置里没有模型名' };
  }

  if (PAID_MODELS.includes(model)) {
    return {
      ok: false,
      model,
      baseURL,
      reason:
        `「${model}」在收费名单里。免费版通常是同名加 -f 后缀的变体。\n` +
        `      如果你确认它不是计费的，把它从 scripts/_guard.mjs 的 PAID_MODELS 移除。`,
    };
  }

  if (!FREE_MODELS.includes(model)) {
    return {
      ok: false,
      model,
      baseURL,
      reason:
        `「${model}」不在已确认免费的名单里，无法判断是否计费。\n` +
        `      确认它免费后，加进 scripts/_guard.mjs 的 FREE_MODELS 即可。`,
    };
  }

  // 降级链也要查 —— 降级是自动发生的，最容易悄悄烧钱
  const all = [];
  for (const p of list) {
    all.push(p.model);
    for (const f of p.fallbacks ?? []) all.push(f);
  }
  const bad = all.filter((m) => m && !FREE_MODELS.includes(m) && !isLocal(baseURL));
  if (bad.length) {
    return {
      ok: false,
      model,
      baseURL,
      reason:
        `主模型没问题，但降级链里有未确认免费的模型：${bad.join('、')}。\n` +
        `      降级是自动触发的，跑测试时可能悄悄切过去。`,
    };
  }

  return { ok: true, model, baseURL, reason: '已确认免费' };
}

/**
 * 断言当前模型免费 —— 端到端脚本的准入检查。
 * 不通过时打印醒目说明并退出（退出码 2，和测试失败区分开）。
 */
export async function assertFreeModel() {
  const r = await checkModelCost();
  if (r.ok) {
    console.log(`[成本守卫] ✓ ${r.model ?? '(本机)'} —— ${r.reason}\n`);
    return;
  }
  console.error('');
  console.error('╔══════════════════════════════════════════════════════╗');
  console.error('║  [成本守卫] 拒绝运行 —— 当前模型可能产生费用          ║');
  console.error('╚══════════════════════════════════════════════════════╝');
  console.error('');
  console.error(`  当前模型: ${r.model ?? '(未配置)'}`);
  console.error(`  端点    : ${r.baseURL ?? '(未知)'}`);
  console.error(`  原因    : ${r.reason}`);
  console.error('');
  console.error('  这是在防止"测试/日常使用悄悄烧钱"。');
  console.error('  换模型：node scripts/setup-model.mjs');
  console.error('');
  process.exit(2);
}

// 直接运行时：只报告，不退出
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const r = await checkModelCost();
  console.log('════ 模型成本检查 ════\n');
  console.log(`  模型 : ${r.model ?? '(未配置)'}`);
  console.log(`  端点 : ${r.baseURL ?? '(未知)'}`);
  console.log(`  结论 : ${r.ok ? '✓ 放行' : '✗ 拦截'} —— ${r.reason}`);
  console.log('');
}
