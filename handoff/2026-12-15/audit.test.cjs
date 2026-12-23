// Run from the repository root with node --test handoff/2026-12-15/audit.test.cjs
// Exercise actual kernel logic with simulated messages and no persistent I/O.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { build } = require('esbuild');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '../..');
const day = '2026-12-15';
const stashes = [];
const ready = (async () => {
  const buildResult = await build({
    stdin: {
      resolveDir: root,
      contents: [
        'daily-digest', 'wechat-vault', 'wechat', 'harness/post-tool', 'harness/types',
      ].map(file => "export * from './src/kernel/" + file + ".ts'").join('\n'),
    },
    bundle: true, platform: 'node', format: 'cjs', write: false,
    plugins: [{
      name: 'simulated-lbm',
      setup(b) {
        b.onResolve({filter: /\/lbm\.js$/}, () => ({path:'lbm', namespace:'fake'}));
        b.onLoad({filter: /.*/, namespace:'fake'}, () => ({ contents: `
          export async function lbmIngestNote() { return {ok:false, output:'simulated failure'} }
          export async function lbmStashPayload(text) {
            recordStash(text);
            return {ok:true, refId:'mock'};
          }
        ` }));
      },
    }],
  });
  const module = { exports: {} };
  function loadBuiltin(id) {
    if (id === 'node:fs') return {promises: {}};
    if (id === 'node:child_process') return {execFile() { throw Error('unexpected process'); }};
    if (['node:path','node:util','node:os'].includes(id)) return require(id);
    throw Error('Unexpected dependency ' + id);
  }
  vm.runInNewContext(buildResult.outputFiles[0].text, {
    module, require:loadBuiltin, recordStash: text => stashes.push(text), Buffer, URL,
  });
  return module.exports;
})();

async function digest() {
  const { DailyDigestStore } = await ready;
  const store = new DailyDigestStore('.');
  store.items = [{ time:'12:00', question:'sample', shortSummary:'summary' }];
  store.save = async () => {};
  return store;
}

test('MEM-1 跨日写入失败不能报成功，昨天的精华仍可重试', async () => {
  const d = await digest();
  d.date = '2000-01-01';
  const result = await d.rolloverIfNeeded();
  assert.equal(result.archived, false, 'LBM 写失败却返回了 archived=true');
  assert.equal(result.pendingCount, 1);
  const pending = d.pendingArchives ?? [];
  assert.equal(pending.length, 1, '失败后应保留昨日的待重试归档批次');
  assert.equal(pending[0].date, '2000-01-01');
  assert.equal(pending[0].items.length, 1);
  assert.equal(pending[0].attempts, 1);
  assert.equal(d.items.length, 0, '昨日记录不能混入今日列表');
  const retry = await d.retryPendingArchives();
  assert.equal(retry.ok, false);
  assert.equal(retry.archivedBatches, 0);
  assert.equal(retry.remainingBatches, 1);
  assert.equal(d.pendingArchives[0].attempts, 2);
});

test('MEM-1 对照：手动归档失败，内核返回失败并保留精华', async () => {
  const d = await digest();
  assert.equal((await d.archiveAndClear()).ok, false);
  assert.equal(d.items.length, 1);
});

async function reports(names, targets, chatType = 'group') {
  const { WechatVaultService } = await ready;
  const service = new WechatVaultService('.');
  service.getEvents = async () => ({items:names.map(chat => ({
    chat, chatType, sender:'A', kind:'text', time:'10:00', summary:'demo',
  }))});
  service.getStatus = async () => ({installed:true, config:{privacy:{allowChats:[]}}});
  service.saveReports = async () => {};
  service.generateSingleGroupReport = async (chatName, date) => ({chatName,date});
  return service.generatePerGroupReports(day, {}, '', targets);
}

test('WX-1 指定读书群时不能选中读书群2', async () => {
  const r = await reports(['读书群2','读书群'], ['读书群']);
  assert.equal(r.generated[0]?.chatName, '读书群');
});

test('WX-1 只有私聊且没有显式目标时不得自动生成私聊日报', async () => {
  const { WechatVaultDataError } = await ready;
  try {
    const r = await reports(['模拟私聊'], [], 'private');
    assert.equal(r.generated.length, 0);
  } catch (error) {
    if (!(error instanceof WechatVaultDataError)) throw error;
  }
});

test('WX-2 勾选七个有消息的群，每个群都要有结果', async () => {
  const names = Array.from({length:7}, (_, i) => '测试群' + i);
  const r = await reports(names, names);
  assert.deepEqual(Array.from(r.generated, g => g.chatName).sort(), names);
});

const url = 'https://mp.weixin.qq.com/s/ExampleTest123';
const data = {mcpServer:'dsh-search', tool:'dsh_search', raw:url};
async function capture(payload) {
  const { WechatStore } = await ready;
  const store = new WechatStore('.');
  store.fetchAndSave = async (_, url) => ({url});
  return Array.from(await store.captureFromAgentResponse('找公众号文章', payload, {}, null), a => a.url);
}

test('OA-1 自由问单个工具返回的链接应触发入库', async () => {
  assert.deepEqual(await capture(data), [url]);
});
test('OA-1 对照：多工具返回相同链接也能入库', async () => {
  const results = [{capability:'mcp_dsh_search_dsh_search',data}, {capability:'time',data:{}}];
  assert.deepEqual(await capture(results), [url]);
});

test('OA-2 公众号正文不能随通用工具结果进入 stash', async () => {
  const { runPostToolSpill, DEFAULT_HARNESS_CONFIG } = await ready;
  const text = 'engine: wechat\n' + url + '\n' + '样例'.repeat(2200) + 'END_MARKER';
  await runPostToolSpill('mcp_dsh_search_dsh_fetch','dsh_fetch',
    {answer:text, data:{mcpServer:'dsh-search',tool:'dsh_fetch',raw:text}}, DEFAULT_HARNESS_CONFIG);
  assert.equal(stashes.some(s => s.includes('END_MARKER')), false, '正文末尾标记已进入暂存参数');
});
