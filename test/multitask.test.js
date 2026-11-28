'use strict';
/**
 * 一句话里的多任务：情绪 + 日程，谁都不许把谁盖掉
 *
 * 回归的是这个真 bug：
 *   「今天好累，明天九点还要交报告」原来只被读成情绪，
 *   日程整条丢失——因为闸门拿整句打了一个"状态"标签，就整句否决了。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = path.join(os.tmpdir(), 'sherlot-multitask-' + process.pid);
fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP, { recursive: true });
process.env.SHERLOT_DATA = TMP;

const store = require('../lib/store');
const agenda = require('../lib/agenda');
const offline = require('../lib/offline');
const mood = require('../lib/mood');
const prompts = require('../lib/prompts');

let pass = 0, fail = 0;
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else { fail++; console.log('  ✗ ' + label + (extra ? '  → ' + JSON.stringify(extra) : '')); }
}
function eq(label, got, want) {
  ok(label + '（' + JSON.stringify(got) + '）', got === want, { got, want });
}

const NOW = new Date('2026-11-21T16:00:00+08:00');

console.log('\n── 1. 情绪 + 日程：两种信息同时成立 ──');
{
  const mixed = [
    '今天好累，明天九点还要交报告',
    '明天九点要交报告，今天好累',
    '今天好累，但是明天九点要交报告',
    '头疼得厉害，明早八点还得去体检',
    '压力好大，下午三点要开会',
    '我又熬夜了，明天还要交报告'
  ];
  mixed.forEach(t => ok('该记：' + t, agenda.wantsReminder(t) && agenda.storable(t)));

  ok('纯情绪不记', !agenda.storable('我今天好累'));
  ok('纯状态 + 时间词也不记', !agenda.storable('我今天好累，晚上也没睡好'));
  ok('否定的动作不记', !agenda.storable('明天不用交报告'));
  ok('否定的动作（带情绪）也不记', !agenda.storable('今天好累，明天不打算写报告'));
  ok('时间在另一句也能记', agenda.storable('明天，我要交报告'));
  ok('过去 + 将来混着说，只记将来那件', agenda.storable('昨天开会开到十点，明天九点还要交报告'));
}

console.log('\n── 2. 标题只取"要做的那件"，不把抱怨写进去 ──');
{
  eq('情绪 + 交报告', offline.taskTitleOf('今天好累，明天九点还要交报告'), '交报告');
  eq('头疼 + 体检', offline.taskTitleOf('头疼得厉害，明早八点还得去体检'), '去体检');
  eq('只说一件事', offline.taskTitleOf('提醒我明天九点交工科导论报告'), '交工科导论报告');
  eq('文档 + 提醒：挑带时间那句，并补回对象', offline.taskTitleOf('帮我写一份工科导论报告，明早九点提醒我交'), '交工科导论报告');
  ok('标题里没有抱怨词', !/累|头疼|熬夜/.test(offline.taskTitleOf('今天好累，明天九点还要交报告')));
  ok('标题里没有提醒词', !/提醒我/.test(offline.taskTitleOf('提醒我明天九点交工科导论报告')));
}

console.log('\n── 3. 一句话两件不同的事，各记各的 ──');
{
  const rs = offline.remindersOf('明早九点交报告，下午三点去体检', NOW);
  eq('两条都记下来', rs.length, 2);
  eq('第一件标题', rs[0] && rs[0].title, '交报告');
  eq('第二件标题', rs[1] && rs[1].title, '去体检');
  if (rs[0]) eq('第一件时间', new Date(rs[0].dueAt).getHours(), 9);
  if (rs[1]) eq('第二件时间', new Date(rs[1].dueAt).getHours(), 15);

  const one = offline.remindersOf('晚上八点写调研报告，写完发给我', NOW);
  eq('同一件事的两个阶段不拆成两条', one.length, 1);

  // 「明天，我要交报告」只说了哪天、没说几点：这一版不再自己填 9:00，
  // 而是把这件事挂起来问一句"几点"，他答了才落库。
  const carry = offline.remindersOf('明天，我要交报告', NOW);
  eq('时间模糊时不急着落库', carry.length, 0);
  const ask = offline.respond('明天，我要交报告', store.get(), {});
  eq('改问几点', ask.reminders.length, 0);
  ok('问句里带着事和日子', /明天 · 交报告。几点？/.test(ask.text), ask.text);
  eq('挂起的是"缺点"这一种', ask.pending && ask.pending.need, 'clock');
  eq('挂起时标题是对的', ask.pending && ask.pending.title, '交报告');
  const fixed = offline.resolvePending(ask.pending, '下午三点');
  ok('补一句时间就成形', !!fixed && !!fixed.reminder, fixed && fixed.line);
  ok('补出来的时间对得上', !!fixed && /记下了：明天 15:00 · 交报告/.test(fixed.line), fixed && fixed.line);
}

console.log('\n── 4. 离线回复：情绪与日程同时出现 ──');
{
  store.resetAll();
  const t = '今天好累，明天九点还要交报告';
  const mm = mood.read(t);
  const r = offline.respond(t, store.get(), { mood: mm });
  eq('日程记上了', r.reminders.length, 1);
  eq('日程标题正确', r.reminders[0].title, '交报告');
  ok('情绪也接住了', /电真的用完了|身体先替你喊停/.test(r.text), r.text);
  ok('同时也说了记下', /记下了：明天 09:00 · 交报告/.test(r.text), r.text);
  ok('情绪与记事分了两段', /停。\n\n记下了/.test(r.text), r.text);

  const st = offline.respond('我今天好累', store.get(), { mood: mood.read('我今天好累') });
  eq('纯情绪不产生日程', st.reminders.length, 0);

  const two = offline.respond('明早九点交报告，下午三点去体检', store.get(), {});
  eq('两件事都记上', two.reminders.length, 2);
  // 第二件别再复读一遍模板（末尾可能还有一句风格收尾，所以只截这一行来看）
  // 这里不写死"今天/明天"：跑测试的时刻不同，15:00 有时还没到、有时已经过了
  const line2 = (two.text.match(/记下了：[^·]+· 去体检。[^\n]*/) || [''])[0];
  ok('第二件用短句，不复读模板', !!line2 && !/拆成能动手的几步/.test(line2), two.text);
}

console.log('\n── 5. 边界：危机 / 旁路 / 文档 ──');
{
  store.resetAll();
  const crisis = offline.respond('我不想活了，明天还要交报告', store.get(), { mood: mood.read('我不想活了，明天还要交报告') });
  eq('危机时不记日程', crisis.reminders.length, 0);
  ok('危机时给求助渠道', /12356/.test(crisis.text));

  const t = '今天好累，明天九点还要交报告';
  const eph = offline.respond(t, store.get(), { mood: mood.read(t), eph: true });
  eq('旁路不落库', eph.reminders.length, 0);
  ok('旁路说得清不会响', /本子合着/.test(eph.text), eph.text);
  ok('旁路仍然接住情绪', /电真的用完了|身体先替你喊停/.test(eph.text), eph.text);

  const doc = offline.respond('帮我写一份工科导论报告，明早九点提醒我交', store.get(), {});
  eq('文档请求也照记日程', doc.reminders.length, 1);
  ok('文档正文照给', /骨架/.test(doc.text), doc.text);
  ok('文档标题干净', /「工科导论报告」/.test(doc.text), doc.text);
}

console.log('\n── 6. 提示词写死了"几件事就办几件" ──');
{
  const sys = prompts.buildSystem({ persona: {}, clues: [], reminders: [] }, {});
  ok('对话提示词：一句话里有几件事', /一句话里有几件事/.test(sys));
  ok('对话提示词：先接情绪再确认日程', /先接住情绪，再把日程确认一句/.test(sys));

  const ana = prompts.buildAnalysis({ clues: [], reminders: [] }, '今天好累，明天九点还要交报告', '');
  ok('推理提示词：情绪与日程不互斥', /情绪与日程不互斥/.test(ana));
  ok('推理提示词：最多 2 条', /一次最多 2 条/.test(ana));
  ok('推理提示词：举了混合句的例子', /今天好累，明天九点还要交报告/.test(ana));
}

console.log('\n── 7. 落库前判重：两条不同的事都放行 ──');
{
  store.resetAll();
  const list = store.get().reminders;
  const a = agenda.judge('明早九点交报告，下午三点去体检', { title: '交报告', dueAt: '2026-11-22T01:00:00Z' }, list, NOW);
  ok('第一件放行', a.ok);
  const b = agenda.judge('明早九点交报告，下午三点去体检', { title: '去体检', dueAt: '2026-11-22T07:00:00Z' }, list, NOW);
  ok('第二件也放行', b.ok);
  const again = agenda.judge('明早九点交报告，下午三点去体检', { title: '交报告', dueAt: '2026-11-22T01:00:00Z' }, [Object.assign({}, list[0], { id: 'x', title: '交报告', dueAt: '2026-11-22T01:00:00Z', done: false })], NOW);
  ok('同一件重复说只标重复', again.ok && again.dup === 'skip');
}

setTimeout(() => {
  console.log('\n──────────────────────────────────────────────');
  if (fail) {
    console.log('✗ 多任务：' + pass + ' 项通过，' + fail + ' 项失败');
    process.exit(1);
  }
  console.log('✓ 多任务：' + pass + ' 项全部通过');
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) { }
}, 30);
