import { mentionsProject, projectId, projectLabels, projectSearch, rankedSearch, untaggedProjectSearch, type LbmSearchHit } from '../lbm.js';

type Mode = 'live' | 'assignment' | 'preference' | 'history' | 'general';
const volatile = /天气|气温|多少度|几度|带伞|下雪|下雨|降雨|空气质量|预报|新闻|要闻|热搜|行情|金价|股价|汇率|路况|实时|weather|forecast|news/i;
const retrospective = /以前|前阵子|上回|那天|当年|当时|历史|过去|之前|上次|前次|曾经|查过|问过|说过|记录里|回顾|记得|去年|上周|昨天.{0,8}(?:说|问|查)|那次|回忆|前几天|回看|上个月|此前|原来|last time/i;
const ownership = /由谁|谁(?:推进|牵头|承担|在|去|来|要|继续|跟进|管|接|负|做|维护|开发|了|分配|负责|[？?。]|$)|哪位|哪个团队|哪个人|分工|负责人|由.{1,15}(?:开发|跟进|负责)|谁来|指派|接手|交接|拍板|谁管|谁在|谁接|接手人|定下来|定了什么|owner|in charge/i;
const taste = /偏好|审美|喜欢|更好|更满意|觉得|中意|选了|选中|倾向|反馈|偏爱|看好|更好看|更符合|更合适|更认可|更顺眼|更喜欢|满意|评价|合我|哪一版|哪版|prefer/i;
const design = /设计|界面|配色|布局|风格|字体|排版|视觉|稿子|样式|ui/i;
const obligation = /负责|交给|接管|分工|安排|接手|交接|跟进|承担|维护|牵头|推进|接续|开发|执行|由.{1,15}(?:做|管)|owner|in charge/i;
const suggestion = /(?:模型|助手|我|建议者)(?:给出|的)?建议|建议(?:由|让|交给)|尚未决定|待确认|未确认|可以考虑|提议|拟由|暂定|还没定|尚未选定|未定稿/;
const approval = /用户(?:明确)?(?:决定|确认|要求|指定|选定)|已(?:经)?(?:确定|决定|确认)|最终(?:决定|选定)|就定|确定由/;
const prefEvidence = /觉得|喜欢|偏好|倾向|选了|选中|反馈|中意|满意|更符合|用户.*(?:要求|希望|否定|认为|选择|认可)|prefer/i;
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
const clean = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
const ignore = /^(?:我们|请帮|帮忙|一下|帮我|今天|现在|最近|之前|以前|上次|上回|当时|当前|这次|项目|这个|那个|负责|继续|开发|哪天|哪位|我的|什么|怎么|哪个|怎样|如何|为什么|多少|之前|最后|到底|同事|应该|前阵子|怎么说|会不会|说过|刚才|帮忙找|怎样的|原话|之前查过|记得|原来|还是|现在|提过|问过|查过|历史|记录|查询|搜索|打开|看看|找找|检索|回忆|帮忙|一下子|事情|内容|关于|里头|里面|过去|有没有|给我|交给|管理|目前|确认|最终|分工|偏好|觉得|比较|喜欢|方案|设计|哪个人|是否|提到|之前说|过的|之前查|上周|上回|来着|好像|一下吧|please|who|the|for|is|my)$/i;

function words(q: string) {
  return [...new Set(Array.from(segmenter.segment(q))
    .filter(s => s.isWordLike && s.segment.length > 1 && !ignore.test(s.segment))
    .map(s => s.segment.toLowerCase()))].slice(0, 9);
}

export function planRecall(raw: string) {
  const q = raw.replace(/^\[用户显式意图:[^\]]+\]\s*/, '').split('[附带剪贴板上下文]')[0]!.trim().slice(0, 160);
  // A request for today's answer takes precedence over a reference to an earlier question.
  const current = /(?:今天|明天|此刻|最新|实时|现在|今晚|这周末|周末)/.test(q);
  const explicitHistory = /^\[用户显式意图:\s*检索个人/.test(raw) || /查记忆|翻翻记录|搜记忆|聊天记录/.test(q);
  const history = (explicitHistory || retrospective.test(q)) && !(current && volatile.test(q));
  const mode: Mode = volatile.test(q) && !history ? 'live'
    : ownership.test(q) && !/天气|新闻/.test(q) ? 'assignment'
    : taste.test(q) ? 'preference' : history ? 'history' : 'general';
  // Keep a project name intact even when the tokenizer splits a proper noun.
  const bare = q.replace(/^(?:请问|请|麻烦|能否|帮我|给我|帮忙|再|查一下|回忆一下|说一下|看看|找一下|查查|想知道|告诉我|我想知道|曾经|提到的|前阵子|此前|还记得|上次|上回|以前|之前|过去|当时|目前|现在|最近|关于|咱们|我们|那个|这个|这次|我|对|的|让|接下来|[，,：:\s])+/g, '');
  const quoted = q.match(/[「《“"]([^」》”"]{2,36})[」》”"]/u)?.[1];
  const prefix = bare.split(/这个项目|项目|(?:的)?(?:设计|页面|界面|配色|视觉|风格|排版|原型|方案|稿子|开发|后续|接下来|维护|分工|交接|负责人|负责人选|以前|现在|当时|目前|最终|最后|如今|到底|之前|接着|接手|谁|由|交给|归|让|安排|是|该|已经|后来|这边|我|哪|有谁|里|是否|[？?，,。！\s])/i)[0]!;
  const suffix = bare.match(/^(?:谁|哪位)(?:在|来|继续|负责|接手|维护|跟进|开发|做|管|推进|牵头|接管|的|了|这个|项目|着|主要|同事|\s)+(.+?)(?:这个项目|项目|的|[吗呢呀了？?。]|$)/)?.[1];
  const object = bare.match(/^(?:更|最|比较)?(?:喜欢|偏爱|中意|偏好|选中)(.{2,36}?)(?:的|项目|哪|[？?。]|$)/)?.[1];
  const candidate = (quoted || suffix || object || prefix.split('的')[0]!).replace(/(?:这个|这款|这项|是|的|交|应该|还|又|继续|请问|相关|目前|比较|上次|当时|让|给)$/g, '').trim();
  const subject = (mode === 'assignment' || mode === 'preference' || projectLabels(candidate).length > 1) && candidate.length >= 2 &&
    candidate.length <= 36 && !ignore.test(candidate) && !/^(?:哪|什么|谁|帮|以前|我|给|还记得|更|你|之前|上次)/.test(candidate) ? candidate : '';
  // Segmentation can split short domain terms into single characters.
  const role = !suffix && bare.match(/谁(?:在|来|继续)?(?:负责|维护|跟进|接手|做)([\p{L}\d-]{2,12}?)(?:这块|这部分|工作|任务|呢|了|[？?。]|$)/u)?.[1];
  const focus = words(q).filter(t => !subject || !clean(subject).includes(clean(t)));
  if (role && !ignore.test(role) && !obligation.test(role) && !focus.includes(role)) focus.push(role);
  return { q, mode, subject: projectId(subject), focus, design: design.test(q), history };
}

export function sourceLabel(h: LbmSearchHit): string {
  if (h.decisionState === 'legacy') return '旧版决策，待核实';
  if (h.category === 'preference') return '偏好记录';
  if (h.type === 'decision') return '分工与决策';
  if (h.type === 'note') return '个人笔记';
  if (h.speaker === 'user') return '我的原话';
  if (h.snippet.includes('小葫芦问答')) return '历史问答';
  if (h.drawer.startsWith('kb')) return '资料库';
  return '历史记录';
}

export function selectRecall(plan: ReturnType<typeof planRecall>, hits: LbmSearchHit[], limit: number,
  hidden: (refId: string) => boolean = () => false): LbmSearchHit[] {
  const { q, mode, subject, focus } = plan;
  if (mode === 'live' || !q) return [];
  const scoped = mode === 'assignment' || mode === 'preference';
  const valid: Array<{hit: LbmSearchHit; priority: number; key: string}> = [];
  for (const h of hits) {
    const full = h.snippet + ' ' + (h.preview || '');
    if (subject && h.project && projectId(h.project) !== projectId(subject)) continue;
    if (scoped && h.origin && !['user','human'].includes(h.origin) &&
        !(h.origin === 'unknown' && h.decisionState === 'legacy')) continue;
    if (scoped && h.category && h.category !== (mode === 'assignment' ? 'decision' : 'preference')) continue;
    const body = clean(full);
    const key = clean(h.snippet.replace(/^\d{4}-\d\d-\d\d\s*/, '')).slice(0, 140);
    if (hidden(h.refId) || !key ||
        h.drawer.startsWith('stash') || /assistant|model|system|tool|agent|助手|模型|^ai$/i.test(h.speaker || '') ||
        /^(?:assistant|model|tool|system|agent|stash)$/i.test(h.type || '')) continue;
    if (subject && !h.project && !mentionsProject(full, subject)) continue;
    const matches = focus.filter(t => body.includes(clean(t)));
    if (scoped &&
        (/(?:模型|助手|assistant|AI)(?:回复|说|建议|推荐|认为|提议|[:：])/i.test(full) ||
        /尚未确认|未确认|没有确认|未决定|尚未决定|待确认|建议|提议|暂定|可以考虑/.test(full))) continue;
    const personalNote = h.type === 'note' || (h.type === 'doc' && h.drawer === 'notes/doc' && /用户/.test(full));
    const approved = h.type === 'decision' || (personalNote && approval.test(full)) ||
      (h.speaker === 'user' && !/[?？]|建议|要不要|能否/.test(full) && obligation.test(full));
    const recommendation = suggestion.test(full) && !approval.test(full);
    if (/供参考|假设|也许|可以让/.test(full) && mode === 'assignment') continue;
    let priority = 0;
    if (mode === 'assignment') {
      if (!subject || !approved || recommendation || !obligation.test(full)) continue;
      const roles = focus.filter(t => !obligation.test(t) && !/这个|一下|什么|人选|谁来|谁在|同事|工作|哪位|任务|事情|进展|后续|项目|接下来|分配|人员|确认|现在|负责|还是|接着|哪边|当时|哪一个|安排/.test(t));
      if (roles.length && !roles.some(t => body.includes(clean(t)))) continue;
      priority = h.type === 'decision' ? 2 : 1;
    } else if (mode === 'preference') {
      if (!subject || /[？?]/.test(h.snippet) || !prefEvidence.test(full) || (plan.design && !design.test(full)) ||
          !(personalNote || h.type === 'decision' || h.speaker === 'user')) continue;
      if (recommendation && !/觉得|喜欢|偏好/.test(full)) continue;
      priority = /更符合|更喜欢|更好|更满意|偏爱|更合适|最喜欢|选定了/.test(full) ? 2 : 1;
    } else {
      if (focus.length ? matches.length < Math.ceil(focus.length * .55) : !subject) continue;
      if (volatile.test(full) && !plan.history && !/天气|新闻|行情/.test(q)) continue;
      if (volatile.test(q) && !volatile.test(full)) continue;
      if (/天气|下雨|气温|降雨|带伞|下雪/.test(q) && !/天气|雨|气温|预报|雪|°C|℃/.test(full)) continue;
      if (volatile.test(q) && focus.some(t => !volatile.test(t)) && !matches.some(t => !volatile.test(t))) continue;
      if (h.type === 'chat' && h.speaker !== 'user') continue;
      if (h.type === 'decision' && recommendation) continue;
      priority = matches.length;
    }
    if (scoped && h.decisionState === 'active') priority += 3;
    if (scoped && h.decisionState === 'legacy') priority = 0;
    valid.push({key, hit:{ ...h, historic: volatile.test(full) || undefined }, priority});
  }
  // Stable sort retains LBM rank within the same evidence tier.
  const hasActive = scoped && valid.some(v => v.hit.decisionState === 'active');
  const seen = new Set<string>();
  return valid.sort((a,b) => b.priority - a.priority).filter(({hit, key}) => {
    if (hasActive && hit.decisionState === 'legacy') return false;
    if (seen.has(hit.refId) || seen.has(key)) return false;
    seen.add(hit.refId);
    seen.add(key);
    return true;
  }).slice(0,limit).map(x => x.hit);
}

export async function recallForQuestion(raw: string, limit: number, hidden?: (id: string) => boolean) {
  const plan = planRecall(raw);
  if (plan.mode === 'live') return [];
  const query = plan.subject || plan.focus.join(' OR ');
  if (!query || ((plan.mode === 'assignment' || plan.mode === 'preference') && !plan.subject)) return [];
  const depth = Math.max(24, limit * 5);
  if (plan.subject) {
    const scoped = await projectSearch(plan.subject, depth);
    const matches = selectRecall(plan, scoped, limit, hidden);
    if (matches.length) return matches;
    // Pre-project notes may have only a name in their text. Do not admit
    // another project's records, even when they mention this one.
    const older = await untaggedProjectSearch(plan.subject, depth);
    return selectRecall(plan, older, limit, hidden);
  }
  return selectRecall(plan, await rankedSearch(query, depth), limit, hidden);
}
