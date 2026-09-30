/**
 * 模型配置向导 —— 让小葫芦自己连上大模型。
 *
 * 为什么需要这个：小葫芦的「大脑」是个大模型，早期版本写死了
 * 某个本机应用的端点，结果是"那个应用不开，小葫芦就哑了"。
 * 用户不可能天天记得开另一个软件。
 *
 * 现在：随便哪个 OpenAI 兼容端点都能接 —— 本机 Ollama、云端各家，
 * 甚至是你自己搭的。这个向导帮你**探测 + 实测 + 写入配置**。
 *
 * 用法：
 *   node scripts/setup-model.mjs              # 交互式
 *   node scripts/setup-model.mjs --discover   # 只自动发现，不交互
 *   node scripts/setup-model.mjs --list       # 看当前配置
 */

import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

const CONFIG = path.join(os.homedir(), '.xiaohulu', 'config.json');
const ENV_FILE = path.join(os.homedir(), '.xiaohulu', '.env');

/** 常见供应商预设 —— 用户选一个填 key 就行。 */
const PRESETS = [
  {
    id: 'local-openai',
    name: '本机 OpenAI 兼容服务（7863）',
    baseURL: 'http://127.0.0.1:7863/v1',
    needsKey: true,
    envKey: 'XIAOHULU_LLM_API_KEY',
    hint: '本机已运行的 OpenAI 兼容网关',
  },
  {
    id: 'ollama',
    name: 'Ollama（本机，免费）',
    baseURL: 'http://127.0.0.1:11434/v1',
    needsKey: false,
    hint: '先装 Ollama 并 `ollama pull qwen2.5:7b`',
  },
  {
    id: 'lmstudio',
    name: 'LM Studio（本机，免费）',
    baseURL: 'http://127.0.0.1:1234/v1',
    needsKey: false,
    hint: 'LM Studio 里开启 Local Server',
  },
  {
    id: 'llamacpp',
    name: 'llama.cpp server（本机，免费）',
    baseURL: 'http://127.0.0.1:8080/v1',
    needsKey: false,
    hint: 'llama-server -m 模型.gguf',
  },
  {
    id: 'deepseek',
    name: 'DeepSeek 官方',
    baseURL: 'https://api.deepseek.com/v1',
    needsKey: true,
    envKey: 'DEEPSEEK_API_KEY',
    hint: 'https://platform.deepseek.com 申请，便宜',
  },
  {
    id: 'dashscope',
    name: '阿里云百炼（通义千问）',
    baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    needsKey: true,
    envKey: 'DASHSCOPE_API_KEY',
    hint: 'https://bailian.console.aliyun.com 有免费额度',
  },
  {
    id: 'zhipu',
    name: '智谱 GLM',
    baseURL: 'https://open.bigmodel.cn/api/paas/v4',
    needsKey: true,
    envKey: 'ZHIPU_API_KEY',
    hint: 'https://open.bigmodel.cn 有免费模型（glm-4-flash）',
  },
  {
    id: 'moonshot',
    name: '月之暗面 Kimi',
    baseURL: 'https://api.moonshot.cn/v1',
    needsKey: true,
    envKey: 'MOONSHOT_API_KEY',
  },
  {
    id: 'siliconflow',
    name: '硅基流动',
    baseURL: 'https://api.siliconflow.cn/v1',
    needsKey: true,
    envKey: 'SILICONFLOW_API_KEY',
    hint: '有免费模型',
  },
  {
    id: 'openai',
    name: 'OpenAI',
    baseURL: 'https://api.openai.com/v1',
    needsKey: true,
    envKey: 'OPENAI_API_KEY',
  },
  {
    id: 'custom',
    name: '自定义端点（任意 OpenAI 兼容服务）',
    baseURL: '',
    needsKey: true,
  },
];

const args = process.argv.slice(2);

/* ============================================================
   工具
   ============================================================ */

async function readConfig() {
  try {
    return JSON.parse(await fs.readFile(CONFIG, 'utf8'));
  } catch {
    return null;
  }
}

async function writeConfig(cfg) {
  await fs.mkdir(path.dirname(CONFIG), { recursive: true });
  cfg.updatedAt = Date.now();
  await fs.writeFile(CONFIG, JSON.stringify(cfg, null, 2), 'utf8');
}

/** 端点连通性探测 */
async function probeEndpoint(baseURL, apiKey, timeoutMs = 6000) {
  const headers = {};
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  try {
    const r = await fetch(`${baseURL.replace(/\/+$/, '')}/models`, {
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!r.ok) {
      const t = await r.text().catch(() => '');
      let code = '';
      try { code = JSON.parse(t)?.error?.code ?? ''; } catch { /* */ }
      return { ok: false, why: `HTTP ${r.status} ${code}`.trim() };
    }
    const j = await r.json();
    const models = (j?.data ?? []).map((m) => m.id).filter(Boolean);
    return { ok: true, models };
  } catch (e) {
    return { ok: false, why: e.name === 'AbortError' ? '超时' : (e.cause?.code ?? e.message) };
  }
}

/** 真实对话测试 */
async function testChat(baseURL, apiKey, model) {
  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const t0 = Date.now();
  try {
    const r = await fetch(`${baseURL.replace(/\/+$/, '')}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: '只回复两个字：可用' }],
        max_tokens: 200,
      }),
      signal: AbortSignal.timeout(60000),
    });
    const ms = Date.now() - t0;
    if (!r.ok) {
      const t = await r.text().catch(() => '');
      let code = '';
      try { code = JSON.parse(t)?.error?.code ?? ''; } catch { /* */ }
      return { ok: false, ms, why: `HTTP ${r.status} ${code}`.trim() };
    }
    const j = await r.json();
    const msg = j?.choices?.[0]?.message ?? {};
    const out = String(msg.content ?? msg.reasoning_content ?? '').trim();
    return out ? { ok: true, ms, reply: out.slice(0, 20) } : { ok: false, ms, why: 'HTTP 200 空回复' };
  } catch (e) {
    return { ok: false, ms: Date.now() - t0, why: e.name === 'AbortError' ? '超时' : e.message };
  }
}

/** 从环境 / .env 里找现成的 key */
async function findExistingKey(envKey) {
  if (envKey && process.env[envKey]) return process.env[envKey];
  try {
    const raw = await fs.readFile(ENV_FILE, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)$/);
      if (m && envKey && m[1] === envKey) return m[2].trim();
    }
  } catch { /* 没有就算了 */ }
  return null;
}

async function saveKeyToEnv(envKey, value) {
  await fs.mkdir(path.dirname(ENV_FILE), { recursive: true });
  let lines = [];
  try {
    lines = (await fs.readFile(ENV_FILE, 'utf8')).split(/\r?\n/).filter((l) => l.trim());
  } catch { /* 新文件 */ }
  const idx = lines.findIndex((l) => l.startsWith(`${envKey}=`));
  const entry = `${envKey}=${value}`;
  if (idx >= 0) lines[idx] = entry;
  else lines.push(entry);
  await fs.writeFile(ENV_FILE, lines.join('\n') + '\n', 'utf8');
}

/**
 * 从模型列表里挑一个适合当助手大脑的。
 *
 * ⚠ 踩过的坑：只按 /chat|glm|qwen/ 这类关键词匹配，会挑到
 * `cn:glm-5v-turbo`（**视觉模型**）—— 名字里有 glm 但不是干这个的。
 *
 * 所以要按「优先级分层 + 排除明显不合适的」来挑：
 *   1. 先排除：视觉(vl/v)、嵌入(embedding)、重排(rerank)、语音(tts/asr/audio/vision)
 *   2. 再按能力分层：flash/turbo/mini 这类快模型 > 通用 chat > 其它
 */
function pickBestModel(models) {
  if (!models?.length) return null;

  // 明显不适合当对话大脑的
  const exclude = /(embedding|embed|rerank|tts|asr|whisper|audio|speech|vision|-vl|vl-|v\d+$|image|video|dall|stable|sora|moderation)/i;
  const candidates = models.filter((m) => !exclude.test(m));
  if (candidates.length === 0) return models[0];

  // 分层打分：越靠前越优先
  const tiers = [
    // 快模型优先 —— 助手要响应快
    /(flash|turbo|mini|fast|lite|small)/i,
    // 通用对话模型
    /(chat|instruct|qwen|glm-4|deepseek|gpt|llama|mistral|moonshot|kimi)/i,
  ];
  for (const re of tiers) {
    const hit = candidates.find((m) => re.test(m));
    if (hit) return hit;
  }
  return candidates[0];
}

/* ============================================================
   --list：看当前配置
   ============================================================ */

if (args.includes('--list')) {
  const cfg = await readConfig();
  console.log('════ 当前模型配置 ════\n');
  if (!cfg?.providers?.length) {
    console.log('  还没配置任何模型。');
    console.log('  跑 `node scripts/setup-model.mjs` 配一个。');
    process.exit(0);
  }
  console.log(`  配置文件: ${CONFIG}\n`);
  for (const [i, p] of cfg.providers.entries()) {
    console.log(`  ${i + 1}. ${p.name}`);
    console.log(`     端点: ${p.baseURL}`);
    console.log(`     模型: ${p.model}`);
    if (p.fallbacks?.length) console.log(`     备选: ${p.fallbacks.join(', ')}`);
    console.log(`     密钥: ${p.apiKey ? '已配置' : p.requiresKey === false ? '不需要' : '未配置'}`);
    console.log('');
  }
  process.exit(0);
}

/* ============================================================
   --discover：自动发现
   ============================================================ */

async function runDiscover(silent = false) {
  const found = [];
  for (const p of PRESETS) {
    if (!p.baseURL) continue;
    const key = p.envKey ? await findExistingKey(p.envKey) : undefined;
    if (p.needsKey && !key) continue; // 没 key 的云端端点不用探
    const r = await probeEndpoint(p.baseURL, key);
    if (!r.ok) continue;
    const model = pickBestModel(r.models);
    if (!model) continue;
    found.push({ ...p, key, model });
    if (!silent) console.log(`  ✓ ${p.name}  (${model})`);
  }
  return found;
}

if (args.includes('--discover')) {
  console.log('自动发现本机可用的模型端点…\n');
  const found = await runDiscover(false);
  console.log('');
  if (found.length === 0) {
    console.log('没发现可用端点。');
    console.log('你可以：');
    console.log('  · 装 Ollama 跑本机模型（免费）');
    console.log('  · 或者跑 `node scripts/setup-model.mjs` 手动配一个云端模型');
    process.exit(1);
  }
  const providers = found.map((f) => ({
    name: f.name,
    baseURL: f.baseURL,
    model: f.model,
    apiKey: f.key,
    requiresKey: f.needsKey,
    timeoutMs: 60000,
    note: f.hint,
  }));
  await writeConfig({ version: 2, providers, discoveredAt: Date.now() });
  console.log(`已写入 ${providers.length} 个供应商到 ${CONFIG}`);
  process.exit(0);
}

/* ============================================================
   交互式配置
   ============================================================ */

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const ask = (q) => new Promise((res) => rl.question(q, (a) => res(a.trim())));

console.log('════ 小葫芦 · 模型配置 ════\n');
console.log('小葫芦需要一个能理解自然语言的模型。选一个：\n');

// 先自动发现，能发现的直接列出来
console.log('正在探测本机已有端点…');
const auto = await runDiscover(true);
if (auto.length) {
  console.log(`  ✓ 发现 ${auto.length} 个可直接用的端点\n`);
} else {
  console.log('  没发现（稍后可以装 Ollama 跑本机模型）\n');
}

for (const [i, p] of PRESETS.entries()) {
  const found = auto.find((a) => a.id === p.id);
  const tag = found ? '  ← 检测到可用' : '';
  console.log(`  ${String(i + 1).padStart(2)}. ${p.name}${tag}`);
}
console.log('');

const pick = await ask(`选一个 [1-${PRESETS.length}]（直接回车 = 1）：`);
const idx = pick ? Number(pick) - 1 : 0;
const preset = PRESETS[idx];
if (!preset) {
  console.log('无效选择。');
  rl.close();
  process.exit(1);
}

let baseURL = preset.baseURL;
let apiKey = null;

// 自定义端点：问地址
if (preset.id === 'custom') {
  baseURL = await ask('端点地址（形如 https://xxx/v1）：');
  if (!baseURL) {
    console.log('没填地址，退出。');
    rl.close();
    process.exit(1);
  }
}

// 需要 key 的：先找现成的，没有再问
if (preset.needsKey) {
  const existing = preset.envKey ? await findExistingKey(preset.envKey) : null;
  if (existing) {
    console.log(`\n检测到已有 ${preset.envKey}（${existing.slice(0, 8)}…），直接用它。`);
    apiKey = existing;
  } else {
    if (preset.hint) console.log(`\n提示：${preset.hint}`);
    apiKey = await ask('API Key（粘贴后回车）：');
    if (!apiKey) {
      console.log('没填 key，退出。');
      rl.close();
      process.exit(1);
    }
    if (preset.envKey) {
      await saveKeyToEnv(preset.envKey, apiKey);
      console.log(`已保存到 ${ENV_FILE}（不会进项目目录）`);
    }
  }
}

console.log('\n正在测试连接…');
const probeResult = await probeEndpoint(baseURL, apiKey);
if (!probeResult.ok) {
  console.log(`  ✗ 连不上：${probeResult.why}`);
  console.log('\n检查一下端点地址和 key。配置未修改。');
  rl.close();
  process.exit(1);
}
console.log(`  ✓ 端点可用，发现 ${probeResult.models?.length ?? 0} 个模型`);

// 挑模型
let model;
const autoPick = pickBestModel(probeResult.models);
if (autoPick) {
  const useIt = await ask(`\n用哪个模型？（回车 = ${autoPick}）：`);
  model = useIt || autoPick;
} else {
  model = await ask('\n填模型名：');
}
if (!model) {
  console.log('没填模型名，退出。');
  rl.close();
  process.exit(1);
}

console.log('\n真实对话测试…');
const chat = await testChat(baseURL, apiKey, model);
if (!chat.ok) {
  console.log(`  ✗ ${chat.why}`);
  console.log('\n模型能用但对话失败，可能是模型名不对。配置未修改。');
  rl.close();
  process.exit(1);
}
console.log(`  ✓ 模型可用（${chat.ms}ms）`);

// 写入配置（保留其它已有 provider 作为备选）
const cfg = (await readConfig()) ?? { version: 2, providers: [] };
if (!Array.isArray(cfg.providers)) cfg.providers = [];

const entry = {
  name: preset.name,
  baseURL,
  model,
  apiKey: apiKey ?? undefined,
  requiresKey: !!preset.needsKey,
  timeoutMs: 60000,
  note: preset.hint,
};

// 新配置放最前（优先用），旧的降级为备选
cfg.providers = [entry, ...cfg.providers.filter((p) => p.baseURL !== baseURL)].slice(0, 4);
await writeConfig(cfg);

console.log('');
console.log('════ 配置完成 ════');
console.log(`  供应商: ${preset.name}`);
console.log(`  端点  : ${baseURL}`);
console.log(`  模型  : ${model}`);
console.log(`  备选  : ${cfg.providers.length - 1} 个（前一个配置自动降级为备份）`);
console.log('');
console.log('重启小葫芦生效：');
console.log('  node scripts/start.mjs');
console.log('');

rl.close();
