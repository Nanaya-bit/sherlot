'use strict';
/**
 * 推理内核自测：跑 `npm test`
 * 覆盖学业 / 身体 / 口味 / 技术 / 情绪 / 职业 / 否定句 / 追问兑现
 */
const assert = require('assert');
// 测试永远不碰真档案（这些用例本来不写库，加一道保险）
process.env.SHERLOT_DATA = process.env.SHERLOT_DATA || require('path').join(require('os').tmpdir(), 'sherlot-reason-test');
const reason = require('../lib/reason');
const offline = require('../lib/offline');

const fresh = () => ({ clues: [], probes: [] });
let pass = 0;

function ok(name, cond, extra) {
  if (!cond) {
    console.error('  ✗ ' + name + (extra ? ' → ' + JSON.stringify(extra, null, 2) : ''));
    process.exitCode = 1;
  } else {
    pass++;
    console.log('  ✓ ' + name);
  }
}

function brief(r) {
  return {
    kw: r.keywords.map(k => k.word + '/' + k.type),
    branch: r.branches.map(b => `${b.keyword}→${b.dim}:${b.title}(${Math.round(b.confidence * 100)})`),
    cross: r.cross.map(c => `${c.words.join('×')}→${c.title}(${Math.round(c.confidence * 100)})`),
    probe: r.probe ? r.probe.key + '｜' + r.probe.question : null
  };
}

/* ── 1. 学业：地点 + 领域 + 产出物 → 身份合流 + 追问学校 ── */
{
  const r = reason.reason('提醒我今天下午三点开始写上海市国际经济中心建设调研报告', fresh());
  const kws = r.keywords.map(k => k.type);
  ok('学业句：拆出地点/领域/产出物', kws.includes('place') && kws.includes('domain') && kws.includes('artifact'), brief(r));
  ok('学业句：三条支路合流成身份判断', r.cross.some(c => c.dim === 'identity' && c.confidence >= 0.8), brief(r));
  ok('学业句：追问学校并可兑现模板', r.probe && r.probe.key === 'school' && r.probe.meta.city === '上海', brief(r));
}

/* ── 2. 身体 × 作息：不靠学历也能合流 ── */
{
  const r = reason.reason('最近老是头疼，昨晚三点才睡', fresh());
  ok('身体句：拆出身体与作息', r.keywords.some(k => k.type === 'body') && r.keywords.some(k => k.type === 'habit'), brief(r));
  ok('身体句：合流出健康结论', r.cross.some(c => c.dim === 'health'), brief(r));
  ok('身体句：不硬凑追问', r.probe === null, brief(r));
}

/* ── 3. 口味 × 预算：合流到消费，并追问城市 ── */
{
  const r = reason.reason('想吃甜品，但那家太贵了', fresh());
  ok('口味句：拆出口味与消费', r.keywords.some(k => k.type === 'taste') && r.keywords.some(k => k.type === 'money'), brief(r));
  ok('口味句：合流到预算约束', r.cross.some(c => c.dim === 'finance' || c.dim === 'interest'), brief(r));
  ok('口味句：缺城市就追问城市', r.probe && r.probe.key === 'city', brief(r));
  const hit = reason.matchProbeAnswer('成都', [Object.assign({}, r.probe, { id: 'p1', status: 'open', at: new Date().toISOString() })]);
  ok('口味句：回答城市被接住', !!hit && hit.probe.key === 'city', hit && hit.answer);
  const out = reason.resolveProbe(hit, { text: '成都' });
  ok('口味句：回答后拿到城市清单', out.payload && /成都/.test(out.payload.title), out.payload && out.payload.title);
}

/* ── 4. 工具：说了语言就不再问语言 ── */
{
  const r = reason.reason('我在用 Python 写一个爬虫，老是报错', fresh());
  ok('工具句：拆出工具信号', r.keywords.some(k => k.type === 'tool'), brief(r));
  ok('工具句：本事走到技能支路', r.branches.some(b => b.dim === 'skill'), brief(r));
  ok('工具句：已知语言就不追问栈', !r.probe || r.probe.key !== 'stack', brief(r));
}

/* ── 5. 情绪 × 关系 ── */
{
  const r = reason.reason('我妈又催我相亲，烦死了', fresh());
  ok('情绪句：拆出关系与情绪', r.keywords.some(k => k.type === 'relation') && r.keywords.some(k => k.type === 'mood'), brief(r));
  ok('情绪句：合流到关系负荷', r.cross.some(c => c.dim === 'social' || c.dim === 'personality'), brief(r));
}

/* ── 6. 职业：不是学生就别推学校 ── */
{
  const r = reason.reason('我是程序员，天天加班到十点', fresh());
  ok('职业句：拆出职业', r.keywords.some(k => k.type === 'job'), brief(r));
  ok('职业句：走到技术岗身份', r.branches.some(b => b.dim === 'identity' && /技术岗/.test(b.title)), brief(r));
  ok('职业句：不问学校', !r.probe || r.probe.key !== 'school', brief(r));
}

/* ── 7. 否定句与停止短语 ── */
{
  const a = reason.reason('我不喜欢吃甜食', fresh());
  ok('否定句：不记口味', !a.keywords.some(k => k.type === 'taste'), brief(a));

  const b = reason.reason('麻烦你提醒我积累经验，别拖累进度', fresh());
  ok('停止短语：不把"麻烦/积累"读成情绪', !b.keywords.some(k => k.type === 'mood'), brief(b));
}

/* ── 8. 追问兑现：学校 / 技术栈 / 方向 / 期限 ── */
{
  const schoolProbe = { id: 'p2', key: 'school', status: 'open', city: '上海', kind: 'report', meta: { city: '上海', kind: 'report' } };
  const hitS = reason.matchProbeAnswer('同济', [schoolProbe]);
  ok('追问：校名能识别', !!hitS && !!hitS.school, hitS && hitS.school && hitS.school.full);
  const outS = reason.resolveProbe(hitS, { text: '同济' });
  ok('追问：校名换成模板', !!outS.payload && outS.payload.sections.length >= 2, outS.payload && outS.payload.title);

  const stackProbe = { id: 'p3', key: 'stack', status: 'open', at: new Date().toISOString(), meta: { task: '代码' } };
  const hitT = reason.matchProbeAnswer('C++', [stackProbe]);
  ok('追问：技术栈能识别', !!hitT && hitT.answer === 'C++', hitT);
  const outT = reason.resolveProbe(hitT, { text: 'C++' });
  ok('追问：技术栈换成骨架', !!outT.payload && /C\+\+/.test(outT.payload.title), outT.payload && outT.payload.title);

  const majorProbe = { id: 'p4', key: 'major', status: 'open', at: new Date().toISOString(), meta: {} };
  const hitM = reason.matchProbeAnswer('经管', [majorProbe]);
  const outM = reason.resolveProbe(hitM, { text: '经管' });
  ok('追问：方向换成写法框架', !!outM.payload && /经管/.test(outM.payload.title), outM.payload && outM.payload.title);

  const goalProbe = { id: 'p5', key: 'goal', status: 'open', at: new Date().toISOString(), meta: {} };
  const hitG = reason.matchProbeAnswer('还剩一周', [goalProbe]);
  const outG = reason.resolveProbe(hitG, { text: '还剩一周' });
  ok('追问：期限换成倒排表', !!outG.payload && /一周/.test(outG.payload.title), outG.payload && outG.payload.title);
}

/* ── 9. 学段与期限 ── */
{
  const r = reason.reason('我在上海读大三，下周要交一份经济调研报告', fresh());
  ok('学段句：大三识别为学段', r.keywords.some(k => k.type === 'edu'), brief(r));
  ok('学段句：多路合流到身份', r.cross.some(c => c.dim === 'identity'), brief(r));
  ok('学段句：缺学校就问学校', r.probe && r.probe.key === 'school', brief(r));

  const g = reason.reason('下周三要交稿，还没开始写', fresh());
  ok('期限句：拆出稿件', g.keywords.some(k => k.type === 'artifact'), brief(g));
  ok('期限句：追问还剩多久', g.probe && g.probe.key === 'goal', brief(g));
}

/* ── 10. 新话题不该被当成旧追问的答案 ── */
{
  const open = [{ id: 'p9', key: 'stack', status: 'open', at: new Date().toISOString(), meta: {} }];
  ok('防误吞：带标点的新句子不算回答', reason.matchProbeAnswer('想吃甜品，但那家太贵了', open) === null);
  ok('防误吞：带时间的新句子不算回答', reason.matchProbeAnswer('今天下午三点提醒我开会', open) === null);
  ok('防误吞：纯词才算回答', !!reason.matchProbeAnswer('Python', open));

  const g = [{ id: 'p10', key: 'goal', status: 'open', at: new Date().toISOString(), meta: {} }];
  ok('防误吞：情绪句不是期限答案', reason.matchProbeAnswer('室友天天打游戏到半夜，我睡不着', g) === null);
  ok('期限答案：还剩一周能识别', !!reason.matchProbeAnswer('还剩一周', g));
  ok('期限答案：一个月也能识别', !!reason.matchProbeAnswer('一个月', g));

  /*
   * 问"论文落在哪个方向"，回一句"和室友吵架了"：
   * 这既答不上方向，又是他真正要说的事——当初被当成答案吞了，
   * 回复成了"和室友吵架了方向"，进阶提问也一句没问上。
   */
  const m = [{ id: 'p11', key: 'major', status: 'open', at: new Date().toISOString(), meta: {} }];
  ok('防误吞：一件出了的事不是方向答案', reason.matchProbeAnswer('和室友吵架了', m) === null);
  ok('防误吞：一句天气不是方向答案', reason.matchProbeAnswer('今天好热啊', m) === null);
  ok('方向答案：经管照认', !!reason.matchProbeAnswer('经管', m));
  ok('方向答案：八个字的专业名照认', !!reason.matchProbeAnswer('计算机科学与技术', m));
  ok('方向答案：金融照认', !!reason.matchProbeAnswer('金融', m));
}

/* ── 10. 空句与问候不该产出线索 ── */
{
  const r = reason.reason('你好', fresh());
  ok('问候句：不拆词不追问', r.keywords.length === 0 && r.clues.length === 0 && r.probe === null, brief(r));
}

/* ── 12. 本地引擎整链路 ── */
{
  const r = offline.respond('下周三要答辩了，还得改论文', fresh());
  ok('本地引擎：有回复', typeof r.text === 'string' && r.text.length > 10, r.text);
  ok('本地引擎：有线索入库', Array.isArray(r.clues) && r.clues.length > 0, r.clues.length);
  ok('本地引擎：有拆词结构化', !!r.reasoning && Array.isArray(r.reasoning.keywords), Object.keys(r.reasoning || {}));
}

console.log('\n' + (process.exitCode ? '有失败项' : `全部通过（${pass} 项）`));
