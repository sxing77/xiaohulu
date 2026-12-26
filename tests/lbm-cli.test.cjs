// XHL_TEST_LBM should name a local CLI binary. The process wrapper forces
// every CLI invocation into a disposable working directory and vault.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const { promisify } = require('node:util');

const binary = process.env.XHL_TEST_LBM;
test('真实 LBM CLI 隔离联测', { skip: !binary && 'Set XHL_TEST_LBM to an absolute path' }, async (t) => {
  assert.ok(path.isAbsolute(binary) && fs.statSync(binary).isFile());
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'xh-cli-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const env = {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    HOME: cwd,
    USERPROFILE: cwd,
    APPDATA: cwd,
    LOCALAPPDATA: cwd,
    TMP: cwd,
    TEMP: cwd,
    LBM_GLOBAL_DIR: path.join(cwd, 'memory'),
  };
  const opts = { env, cwd, windowsHide: true };
  const cli = (...args) => cp.execFileSync(binary, args, { ...opts, encoding: 'utf8', timeout: 15000 });
  const version = cli('--version').trim();
  const old = version.includes('0.5.1');
  t.diagnostic(version);
  cli('init', '--global');
  cli('brief');
  const execFile = () => {
    throw Error('expected promisified execFile');
  };
  execFile[promisify.custom] = (_, args, options) =>
    promisify(cp.execFile)(binary, args, { ...options, ...opts });
  const spawn = (_, args, options) => cp.spawn(binary, args, { ...options, ...opts });
  const mod = { exports: {} };
  const code = require('esbuild').buildSync({
    stdin: {
      resolveDir: path.resolve(__dirname, '..'),
      contents: "export * from './src/kernel/lbm.ts'; export * from './src/kernel/harness/recall-policy.ts'",
    },
    platform: 'node',
    format: 'cjs',
    bundle: true,
    write: false,
  }).outputFiles[0].text;
  new Function('module', 'require', code)(mod, (name) =>
    /^(node:)?child_process$/.test(name) ? { execFile, spawn } : require(name),
  );
  const api = mod.exports;

  for (const ns of ['notes', 'chat']) {
    await t.test(ns + ' 长正文、会话、来源、摘要、标签和原文回读', async () => {
      const text = '开头 ' + ns + '\n' + '中文行程“伞与茶” 🌿\n'.repeat(420) + '最后一行。';
      const info = { session: 'demo-' + ns, tag: 'qa, project:小葫芦', summary: '长记录 ' + ns };
      const result = await api.lbmIngestNote(text, ns, info);
      assert.ok(result.ok && result.refId, result.output);
      const found = cli('export', '--ns', ns)
        .trim()
        .split(/\r?\n/)
        .map((line) => JSON.parse(line))
        .find((r) => r.ref_id === result.refId);
      assert.ok(found);
      assert.equal(found.source_type, ns === 'chat' ? 'chat' : 'note');
      assert.equal(found.session_id, info.session);
      assert.equal(found.namespace, ns);
      assert.deepEqual(found.tags, ['qa', 'project:小葫芦']);
      assert.equal(found.summary, info.summary);
      assert.equal(found.content, text);
      const read = await api.lbmRecall(result.refId);
      assert.ok(read.ok && read.text.replace(/\r\n/g, '\n').includes(text));
    });
  }
  await t.test('先按项目查找，正文无需项目名，其他项目即使提及该名称也不参与分工', async () => {
    if (old) {
      cli(
        'ingest',
        '--ns',
        'notes',
        '--type',
        'note',
        '--tag',
        'project:xiaohulu',
        '--note',
        '用户确认由北辰负责开发',
      );
    } else {
      cli(
        'ledger',
        'decision',
        '--project',
        'xiaohulu',
        '--confirmed',
        '--source',
        'user',
        '后续由北辰负责开发',
      );
      cli('ledger', 'decision', '--project', 'xiaohulu', '--source', 'ai', '助手建议南风负责开发');
      cli(
        'ledger',
        'decision',
        '--project',
        'other',
        '--confirmed',
        '--source',
        'user',
        '与小葫芦联调由红叶负责开发',
      );
    }
    cli('ingest', '--ns', 'notes', '--tag', 'project:小葫芦', '--note', '用户更喜欢留白的界面设计');
    for (let i = 0; i < 30; i++)
      cli(
        'ingest',
        '--ns',
        'notes',
        '--type',
        'note',
        '--tag',
        'project:other',
        '--note',
        '用户确认小葫芦与别的产品联调由红叶负责开发 ' + i,
      );
    for (const name of ['小葫芦', 'xiaohulu']) {
      const hits = await api.recallForQuestion(name + '现在由谁继续开发？', 3);
      assert.equal(hits.length, 1);
      assert.match(hits[0].snippet, /北辰/);
      assert.equal(hits[0].project, 'xiaohulu');
      if (!old) assert.equal(hits[0].decisionState, 'active');
      const pref = await api.recallForQuestion(name + '的界面我更喜欢哪一版？', 3);
      assert.equal(pref.length, 1);
      assert.match(pref[0].snippet, /留白/);
    }
  });
  if (old) {
    await t.test('无项目标签的旧分工按历史线索处理', async () => {
      cli('ledger', 'decision', '松果交给阿南负责开发');
      const hits = await api.recallForQuestion('松果由谁负责？', 3);
      assert.equal(hits.length, 1);
      assert.equal(hits[0].decisionState, 'legacy');
    });
  } else {
    await t.test('旧中文项目标签只采纳生效的替代决策', async () => {
      const args = ['ledger', 'decision', '--project', '小葫芦', '--source', 'user', '--confirmed', '--json'];
      const first = JSON.parse(cli(...args, '资料整理交给阿南负责'));
      const replacement = JSON.parse(cli(...args, '--supersedes', first.id, '资料整理交给小北负责'));
      const hits = await api.recallForQuestion('xiaohulu 项目谁负责资料整理？', 4);
      assert.deepEqual(
        hits.map((h) => h.refId),
        [replacement.id],
      );
      const manual = await api.lbmSearch('小葫芦');
      assert.ok(manual.some((h) => h.refId === replacement.id));
      assert.ok(!manual.some((h) => h.refId === first.id || h.project === 'other'));
    });
  }
});
