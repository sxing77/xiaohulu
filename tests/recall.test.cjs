const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { promisify } = require('node:util');

const source = require('esbuild').buildSync({
  stdin: {
    contents: ['kernel/lbm', 'kernel/recall', 'kernel/harness/pre-invoke',
      'kernel/harness/recall-policy', 'capabilities/lbm-memory']
      .map(name => "export * from './src/" + name + ".ts';").join('\n'),
    resolveDir: path.resolve(__dirname, '..'),
  },
  platform: 'node', bundle: true, format: 'cjs', write: false,
}).outputFiles[0].text;

function isolated(run = () => { throw new Error('unexpected CLI invocation'); }) {
  const m = {exports:{}};
  const execFile = () => { throw new Error('unexpected sync invocation'); };
  execFile[promisify.custom] = async (_file, args) => ({stdout:await run(args),stderr:''});
  new Function('module', 'require', source)(m, name =>
    /^(node:)?child_process$/.test(name) ? {execFile} : require(name));
  return m.exports;
}
const api = isolated();
const row = (ref_id, summary, extra = {}) => ({
  ref_id, summary, source_type:'decision', status:'ok', namespace:'notes', ...extra,
});
const parse = hits => api.parseSearchHits(JSON.stringify({hits}));
const ids = (question, rows) => api.selectRecall(api.planRecall(question),parse(rows),6).map(h => h.refId);
const cfg = {autoRecall:true,autoRecallLimit:4};

test('项目查询先按稳定 ID 和旧中文标签检索，不要求正文包含名称',async()=>{
  const calls=[];
  const cli=isolated(args=>{
    calls.push(args);
    const project=args[args.indexOf('--project')+1];
    return JSON.stringify({hits:project==='xiaohulu' ? [
      row('wrong','小葫芦交给甲负责',{project:'xiaohulu-next'}),
      row('active','日常开发交给乙负责',{project,source:'user',decision_state:'active'}),
      row('mixed','交给丙负责',{project,tags:['project:unrelated']}),
    ] : [row('old','用户更喜欢低饱和配色',{tags:'project:小葫芦,design',source_type:'note',source:'note'})]});
  });
  assert.equal(cli.planRecall('小葫芦交给谁了？').subject,'xiaohulu');
  assert.deepEqual((await cli.recallForQuestion('小葫芦交给谁了？',3)).map(h=>h.refId),['active']);
  assert.deepEqual(calls.map(args=>args.slice(-2)),[['--project','xiaohulu'],['--project','小葫芦']]);
  assert.deepEqual((await cli.recallForQuestion('XIAOHULU 的设计我更喜欢哪版？',3)).map(h=>h.refId),['old']);
  assert.deepEqual(api.parseSearchHits('{"total_hits":0,"hits":null}'),[]);
});

test('不支持 --project 时按标签兼容，不把旧决策误标为已核实',async()=>{
  const calls=[];
  const cli=isolated(args=>{
    calls.push(args);
    if(args.includes('--project')) throw Error('flag provided but not defined: -project');
    if(args.includes('-tag')) return JSON.stringify({hits:null,total_hits:0});
    return JSON.stringify({hits:[
      row('legacy','小葫芦交给园丁负责'),
      row('other','小葫芦交给邻居负责',{tags:'project:another'}),
      row('archive','[小葫芦问答] 另一个项目交给同事负责'),
    ]});
  });
  const hits=await cli.recallForQuestion('xiaohulu 谁负责？',3);
  assert.deepEqual(hits.map(h=>h.refId),['legacy']);
  assert.equal(hits[0].decisionState,'legacy');
  assert.ok(calls.some(args=>args.includes('project:xiaohulu')));
  assert.ok(calls.some(args=>args.includes('project:小葫芦')));
});

test('采用 JSON hits 排序，忽略日期簇，合并重复原文', async () => {
  const calls = [];
  const cli = isolated(args => {
    calls.push(args);
    return JSON.stringify({hits:[
      row('old','松果由小夏负责',{ts:1700000000}),
      row('new','松果由小林负责',{ts:1790000000}),
      row('dup','松果 由小夏负责。'), row('stash','松果由小张负责',{namespace:'stash'}),
    ],clusters:[{ref_ids:['new','old']}]});
  });
  const r = await cli.runPreInvoke('谁来跟进松果项目？',cfg);
  assert.deepEqual(calls[0].slice(0,2),['search','-json']);
  assert.deepEqual(r.recallHits.map(h=>h.refId),['old','new']);
  assert.match(r.promptBlock,/分工与决策/);
});

test('仅旧 CLI 不识别参数时回退文本，损坏的 JSON 不伪造命中', async () => {
  const cli = isolated(args => {
    if (args.includes('-json')) throw Error('unknown flag: -json');
    return '1. [2026-01-15 | qa] 1 hit(s) (refs: old)\n - [old] (notes/decision | example | user) 远帆交给小黄负责';
  });
  assert.equal((await cli.recallForQuestion('远帆由谁推进？',2))[0].refId,'old');
  assert.deepEqual(await isolated(() => '{"hits":').rankedSearch('远帆',4),[]);
});

test('过滤已失效决策，并兼容缺少状态字段的版本', () => {
  const flags = [{active:false},{is_active:false},{decision_active:false},{decision_status:'revoked'},
    {decision_state:'superseded'},{status:'expired',decision_status:'active'},{superseded_by:'r'},
    {is_expired:true},{revoked_at:123},{is_current:false}];
  const rows=flags.map((flag,i) => row('x'+i,'不可使用',flag));
  assert.deepEqual(parse([...rows,row('v1','兼容',{status:undefined}),row('v2','有效',{decision_status:'active'})]).map(h=>h.refId),['v1','v2']);
});

test('分工区分新项目、近似名称、职责及说话人', () => {
  const rows = [row('other','DeltaLab 由小方负责'),row('no','Delta 交给小路负责',{speakers:'assistant'}),
    row('maybe','建议由小方负责 Delta'),row('q','Delta 交给小马负责吗？',{source_type:'chat',speakers:'user'}),
    row('agent','Delta 交给小夏负责',{role:'agent'}),row('yes','用户确认 Delta 由小白负责',{source_type:'note'})];
  assert.deepEqual(ids('Delta 项目由谁维护？',rows),['yes']);
  assert.deepEqual(ids('夜航项目由谁维护？',rows),[]);
  assert.deepEqual(ids('星环的测试谁在跟进',[row('a','星环的客服由小杨负责'),row('b','星环的测试交给小王')]),['b']);
  assert.deepEqual(ids('松果项目谁负责外链？',[row('a','松果的测试由小王负责')]),[]);
});

test('前置偏好动词及未知项目，排除模型建议、疑问和错项目', () => {
  const note = (id, s) => row(id,s,{source_type:'note'});
  const rows = [note('model','助手建议松果布局选蓝色，用户更喜欢简洁'),note('other','用户喜欢星环布局'),
    note('q','用户喜欢松果的布局吗？'),note('real','用户更喜欢松果的第二版布局')];
  assert.deepEqual(ids('我更喜欢松果的哪版布局',rows),['real']);
  assert.deepEqual(ids('云塔的设计我中意哪一版',rows),[]);
});

test('实时问法和混合问法不查询旧记录，不注入过期便签',async () => {
  let calls=0;
  const cli=isolated(()=>{calls++;return '{"hits":[]}'});
  for(const q of ['现在合肥会下雨吗','之前合肥天气怎么样，今天要带伞吗','明天苏州多少度','最新汇率是多少']) {
    const result=await cli.runPreInvoke(q,cfg,{getActiveNotes:()=>[{title:'旧预测',content:'天气晴朗'}]});
    assert.doesNotMatch(result.promptBlock,/旧预测/);
    assert.match(result.promptBlock,/实时资料/);
    assert.equal(result.recallHits.length,0);
  }
  assert.equal(calls,0);
});

test('主动追溯旧天气时限定城市和主题，并标记时效', async () => {
  const cli=isolated(()=>JSON.stringify({hits:[
    row('other','青岛天气',{source_type:'doc'}),row('finance','合肥行情',{source_type:'doc'}),
    row('old','小葫芦问答：合肥天气 周五有阵雨',{source_type:'doc'})]}));
  const r=await cli.runPreInvoke('我上回查过合肥的天气吗',cfg);
  assert.deepEqual(r.recallHits.map(h=>h.refId),['old']);
  assert.equal(cli.pickRecallItems(r.recallHits)[0].stale,true);
  assert.match(r.promptBlock,/仅供历史追溯/);
});

test('低相关、无项目分工与无意义输入不凑数', async () => {
  const rows=[row('x','咖啡豆的烘焙温度')];
  assert.deepEqual(ids('找找上次北京展会的合同和收据',rows),[]);
  assert.deepEqual(ids('谁负责？',rows),[]);
  assert.deepEqual((await api.runPreInvoke('早上好！',cfg)).recallHits,[]);
});

test('兼容旧过滤记录，串行保存两类反馈，重启可撤销，不删除原文',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'xiaohulu-filter-'));
  const file=path.join(dir,'recall-dismissed.json');
  t.after(async()=>{await fs.unlink(file);await fs.rmdir(dir)});
  await fs.writeFile(file,JSON.stringify({ids:['legacy']}));
  const initial=new api.RecallDismissStore(dir);
  await initial.load();
  await Promise.all([initial.update('old','stale'),initial.update('wrong','irrelevant')]);
  const store=new api.RecallDismissStore(dir);
  await store.load();
  assert.equal(store.has('legacy'),true);
  assert.equal(store.list().find(r=>r.refId==='old').reason,'stale');
  const calls=[];
  const cli=isolated(args=>{calls.push(args[0]);return JSON.stringify({hits:[row('old','远帆交给小田负责')]})});
  const providers={isRecallHidden:id=>store.has(id)};
  const q='远帆由谁推进？';
  assert.equal((await cli.runPreInvoke(q,cfg,providers)).recallHits.length,0);
  assert.equal((await cli.lbmSearch('远帆')).length,1);
  const tool=await cli.lbmSearchCapability.run({...providers,utterance:q,params:{refId:'old'}});
  assert.equal(tool.confidence,0);
  await Promise.all(['old','wrong','legacy'].map(k=>store.update(k,null)));
  assert.equal((await cli.runPreInvoke(q,cfg,providers)).recallHits.length,1);
  assert.deepEqual(JSON.parse(await fs.readFile(file,'utf8')).filters,[]);
  assert.ok(calls.every(c=>c==='search'));
});

test('新版结构化字段优先，旧决策仅供核实，项目、来源和时效不可绕过', () => {
  const fields={source:'user',project:'远帆',category:'decision',decision_state:'active'};
  const legacy=row('old','远帆由小田负责',{decision_state:'legacy',source:'unknown'});
  const q='远帆由谁推进？';
  assert.match(api.sourceLabel(parse([legacy])[0]),/待核实/);
  assert.deepEqual(ids(q,[legacy]),['old']);
  const rows=[legacy,row('dup','远帆由小田负责',fields),row('active','由小夏跟进',fields),
    row('expired','远帆由甲负责',{...fields,expires_at:1000}),
    row('conflict','远帆由乙负责',{...fields,decision_state:'conflicted'}),
    row('pending','远帆由丙负责',{...fields,decision_state:'pending'}),
    row('wrong','远帆由丁负责',{...fields,project:'远帆二期'}),
    row('ai','远帆由戊负责',{...fields,source:'ai'}),
    row('summary','远帆由己负责',{...fields,source:'summary'})];
  assert.deepEqual(ids(q,rows),['dup','active']);
});
