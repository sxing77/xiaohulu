/**
 * 成本守卫的自测 —— 确认它真的能拦住收费模型。
 *
 * 为什么要测守卫本身：
 *   守卫是"防烧钱"的最后一道闸。如果它自己有 bug，
 *   就会给人一种虚假的安全感 —— 比没有守卫更糟。
 *
 * 本测试会**临时改写配置再还原**，所以不要在正在使用小葫芦时跑。
 */

import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkModelCost } from './_guard.mjs';

const cfgFile = path.join(os.homedir(), '.xiaohulu', 'config.json');
const original = await fs.readFile(cfgFile, 'utf8');

/** 用给定的 provider 列表写一份配置（保持 v2 结构） */
async function writeCfg(providers) {
  const c = JSON.parse(original);
  c.version = 2;
  c.providers = providers;
  delete c.llm; // v2 不再用这个字段
  await fs.writeFile(cfgFile, JSON.stringify(c, null, 2), 'utf8');
}

const LOCAL = 'http://127.0.0.1:7863/v1';
const CLOUD = 'https://api.deepseek.com/v1';

let pass = 0, fail = 0;
const check = (name, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${name}${extra ? '  ' + extra : ''}`);
  ok ? pass++ : fail++;
};

console.log('══ 成本守卫自测 ══\n');

try {
  // 1. 本机端点 → 放行（本机不计费）
  await writeCfg([{ name: '本机', baseURL: LOCAL, model: '任何模型', requiresKey: true }]);
  let r = await checkModelCost();
  check('本机端点 → 放行', r.ok === true, r.reason);

  // 2. 云端 + 已知收费模型 → 拦截
  await writeCfg([{ name: '云端', baseURL: CLOUD, model: 'cn:hy4-preview', apiKey: 'x' }]);
  r = await checkModelCost();
  check('云端收费模型 → 拦截', r.ok === false, r.reason.split('\n')[0].slice(0, 46));

  // 3. 云端 + 已确认免费 → 放行
  await writeCfg([{ name: '云端', baseURL: CLOUD, model: 'deepseek-chat', apiKey: 'x' }]);
  r = await checkModelCost();
  check('云端已知免费 → 放行', r.ok === true, r.reason);

  // 4. 云端 + 未知模型 → 拦截（宁严勿松）
  await writeCfg([{ name: '云端', baseURL: CLOUD, model: 'some-new-model', apiKey: 'x' }]);
  r = await checkModelCost();
  check('云端未知模型 → 拦截（宁严勿松）', r.ok === false, r.reason.split('\n')[0].slice(0, 40));

  // 5. 降级链藏收费模型 → 拦截（最隐蔽的情况）
  await writeCfg([
    { name: '云端', baseURL: CLOUD, model: 'deepseek-chat', apiKey: 'x', fallbacks: ['cn:glm-5.3'] },
  ]);
  r = await checkModelCost();
  check('降级链藏收费模型 → 拦截', r.ok === false, r.reason.split('\n')[0].slice(0, 40));

  // 6. 配置为空 → 拦截
  await writeCfg([]);
  r = await checkModelCost();
  check('空配置 → 拦截', r.ok === false, r.reason.slice(0, 30));
} finally {
  // 无论成败都要还原
  await fs.writeFile(cfgFile, original, 'utf8');
}

const back = await checkModelCost();
check('配置已还原', back.ok === true, `当前 ${back.model}`);

console.log(`\n══ ${pass} 通过 / ${fail} 失败 ══`);
process.exit(fail > 0 ? 1 : 0);
