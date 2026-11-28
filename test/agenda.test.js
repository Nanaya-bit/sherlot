'use strict';
/**
 * 日程闸门的单元测试
 *  — 什么该记、什么不该记
 *  — 同一件事不会记两遍
 * 跑在临时目录里（SHERLOT_DATA），不碰真档案
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = path.join(os.tmpdir(), 'sherlot-agenda-' + process.pid);
fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP, { recursive: true });
process.env.SHERLOT_DATA = TMP;

const store = require('../lib/store');
const agenda = require('../lib/agenda');
const detective = require('../lib/detective');
const offline = require('../lib/offline');

let pass = 0, fail = 0;
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else { fail++; console.log('  ✗ ' + label + (extra ? '  → ' + JSON.stringify(extra) : '')); }
}
function eq(label, got, want) {
  ok(label + '（' + JSON.stringify(got) + '）', got === want, { got, want });
}

const NOW = new Date('2026-11-20T20:00:00+08:00');

console.log('\n── 1. 该记的：真日程 ──');
{
  const yes = [
    '提醒我明天九点交工科导论报告',
    '后天下午一点半入党培训会，提醒我',
    '我明天九点开会',
    '今天下午三点开会',
    '明天上午考试',
    '待会儿提醒我喝水',
    '晚上八点写调研报告',
    '能提醒我明天九点交报告吗？',
    '昨天头疼，提醒我明天去复查',
    '我明天要去医院复查',
    '周五提醒我开组会',
    // 陈述式安排（没写"提醒我"）也算：跟"我明天九点开会"是同一类。
    // 以前"组会"不在动作词表里，这两句被当成闲聊漏掉了。
    '周五有组会',
    '明天有个会'
  ];
  yes.forEach(t => ok(t, agenda.wantsReminder(t)));
}

console.log('\n── 2. 不该记的：状态 / 往事 / 习惯 / 提问 ──');
{
  const no = [
    '我今天好累',
    '我最近压力好大',
    '想吃甜点',
    '我在同济读研',
    '我今天吃了蛋糕',
    '昨晚三点才睡',
    '昨天开会开到十点',
    '我每天八点跑步',
    '明天几点上课？',
    '明天有空吗',
    '你记得我上次说的吗？',
    '明天要下雨',
    '哈哈哈哈哈'
  ];
  no.forEach(t => ok(t, !agenda.wantsReminder(t)));
}

console.log('\n── 3. 说不清时间的不落库 ──');
{
  ok('“提醒我交报告”没有具体时间 → 不落库', !agenda.storable('提醒我交报告'));
  ok('“提醒我明天交报告”有具体时间 → 落库', agenda.storable('提醒我明天交报告'));
  ok('闲聊也不落库', !agenda.storable('我今天好累'));
}

console.log('\n── 4. 时间合理性 ──');
{
  const base = { title: '交报告' };
  const past = agenda.judge('提醒我明天九点交报告', Object.assign({}, base, { dueAt: '2026-11-19T01:00:00Z' }), [], NOW);
  ok('过去的时间不记（' + past.reason + '）', !past.ok && past.reason === 'past-due');
  const far = agenda.judge('提醒我明天九点交报告', Object.assign({}, base, { dueAt: '2028-11-19T01:00:00Z' }), [], NOW);
  ok('一年多以后的不记（' + far.reason + '）', !far.ok && far.reason === 'far-due');
  const none = agenda.judge('提醒我明天九点交报告', { title: '交报告' }, [], NOW);
  ok('没有 dueAt 不记', !none.ok && none.reason === 'no-due');
  const done = agenda.judge('提醒我明天九点交报告', { title: '已经交了报告', dueAt: '2026-11-21T01:00:00Z' }, [], NOW);
  ok('完成态的标题不记', !done.ok && done.reason === 'past-title');
  const fine = agenda.judge('提醒我明天九点交报告', { title: '交报告', dueAt: '2026-11-21T01:00:00Z' }, [], NOW);
  ok('正常的一条放行', fine.ok && !fine.dup);
}

console.log('\n── 5. 判重：同一件事只留一条 ──');
{
  store.resetAll();
  const a = store.addReminder({ title: '写调研报告', dueAt: '2026-11-22T12:00:00Z', source: 'chat' });
  eq('第一条正常写入', store.get().reminders.length, 1);
  ok('第一条没有重复标记', !a.__dup);

  const b = store.addReminder({ title: '写调研报告', dueAt: '2026-11-22T12:00:00Z', source: 'chat' });
  eq('同标题同时间不再新增', store.get().reminders.length, 1);
  eq('标记为完全重复', b.__dup, 'skip');
  eq('返回的是原来那条', b.id, a.id);

  const c = store.addReminder({ title: '写调研报告', dueAt: '2026-11-22T13:00:00Z', source: 'chat' });
  eq('同标题改期不再新增', store.get().reminders.length, 1);
  eq('标记为改期', c.__dup, 'update');
  eq('时间就地更新了', c.dueAt, '2026-11-22T13:00:00Z');
  eq('还是同一条', c.id, a.id);

  const d = store.addReminder({ title: '写调研报告', dueAt: '2026-11-25T13:00:00Z', source: 'chat' });
  eq('不同天的同名事项照样新增', store.get().reminders.length, 2);
  ok('不同天不算重复', !d.__dup);

  const e = store.addReminder({ title: '交论文', dueAt: '2026-11-22T01:00:00Z', source: 'chat' });
  eq('不同的事不误合', store.get().reminders.length, 3);
  ok('不同的事没有重复标记', !e.__dup);

  // 内部标记不能进 state.json
  store.flush();
  const raw = JSON.parse(fs.readFileSync(path.join(TMP, 'state.json'), 'utf8'));
  ok('__dup 没有写进档案', raw.reminders.every(r => !('__dup' in r)));
}

console.log('\n── 6. 相似标题：该合的合，不该合的不合 ──');
{
  ok('“交论文”与“交论文修改稿”算同一件', agenda.similarity('交论文', '交论文修改稿') >= 0.62);
  ok('“写报告”与“写调研报告”不算同一件', agenda.similarity('写报告', '写调研报告') < 0.62);
  ok('“买牛奶”与“买酸奶”不算同一件', agenda.similarity('买牛奶', '买酸奶') < 0.62);
  ok('完全一样算 1', agenda.similarity('开会', '开会，') === 1);
}

console.log('\n── 7. 已完成的日程可以被重新记 ──');
{
  store.resetAll();
  const a = store.addReminder({ title: '交报告', dueAt: '2026-11-22T01:00:00Z', source: 'chat' });
  store.updateReminder(a.id, { done: true });
  const b = store.addReminder({ title: '交报告', dueAt: '2026-11-22T01:00:00Z', source: 'chat' });
  eq('完成过的同一条，下次可以再记', store.get().reminders.length, 2);
  ok('新的一条是新的 id', b.id !== a.id);
}

console.log('\n── 8. 模型给的脏数据被挡住（sanitizeReminder）──');
{
  ok('没有 dueAt 的丢掉', detective.sanitizeReminder({ title: '交报告' }) === null);
  ok('时间解析不了的丢掉', detective.sanitizeReminder({ title: '交报告', dueAt: '明天' }) === null);
  ok('过去的时间丢掉', detective.sanitizeReminder({ title: '交报告', dueAt: '2020-01-01T00:00:00Z' }) === null);
  ok('完成态标题丢掉', detective.sanitizeReminder({ title: '已经交了报告', dueAt: '2030-01-01T00:00:00Z' }) === null);
  const good = detective.sanitizeReminder({ title: '交报告', dueAt: '2027-01-01T00:00:00Z' });
  ok('正常的一条保留', !!good && good.title === '交报告');
  // 整条标题只是句应声（"哦对"）：模型把语气词当成了事，这条不能收
  ok('标题只有语气词 → 丢掉', detective.sanitizeReminder({ title: '哦对', dueAt: '2027-01-01T00:00:00Z' }) === null);
  ok('"嗯"也算语气词', detective.sanitizeReminder({ title: '嗯', dueAt: '2027-01-01T00:00:00Z' }) === null);
  ok('但"那个会"是事，照收', !!detective.sanitizeReminder({ title: '那个会', dueAt: '2027-01-01T00:00:00Z' }));
}

console.log('\n── 9. 本地引擎：闲聊不会变成日程 ──');
{
  store.resetAll();
  const chat = offline.respond('我今天好累', store.get());
  eq('“我今天好累”不产生日程', chat.reminders.length, 0);
  const past = offline.respond('昨晚三点才睡', store.get());
  eq('“昨晚三点才睡”不产生日程', past.reminders.length, 0);
  const habit = offline.respond('我每天八点跑步', store.get());
  eq('“我每天八点跑步”不产生日程', habit.reminders.length, 0);
  const ask = offline.respond('明天几点上课？', store.get());
  eq('提问不产生日程', ask.reminders.length, 0);
  const real = offline.respond('提醒我明天九点交报告', store.get());
  eq('真日程照常记', real.reminders.length, 1);
  ok('标题干净（没带“提醒我”）', real.reminders[0].title === '交报告', real.reminders[0]);
}

console.log('\n── 10. 同一句话反复说，只留一条 ──');
{
  store.resetAll();
  const text = '提醒我明天九点交报告';
  for (let i = 0; i < 5; i++) {
    const r = offline.respond(text, store.get());
    for (const item of r.reminders) {
      const v = agenda.judge(text, item, store.get().reminders, new Date());
      if (v.ok) store.addReminder(item);
    }
  }
  eq('说五遍只记一条', store.get().reminders.length, 1);
}

console.log('\n── 11. 追问之后的省略句也能接住 ──');
{
  const msgs = [
    { role: 'user', content: '提醒我交报告' },
    { role: 'sherlot', content: '时间我还没抓准——说个具体的点？比如"明晚九点"。' },
    { role: 'user', content: '明天九点' }
  ];
  const merged = agenda.contextFor('明天九点', msgs);
  ok('接上上一轮的事项（' + merged + '）', /交报告/.test(merged));
  ok('拼起来能判成日程', agenda.storable(merged));
  ok('单看这半句不成立', !agenda.storable('明天九点'));

  const noAsk = agenda.contextFor('明天九点', [
    { role: 'user', content: '提醒我交报告' },
    { role: 'sherlot', content: '好，记下了。' },
    { role: 'user', content: '明天九点' }
  ]);
  eq('上一轮没追问就不乱接', noAsk, '明天九点');
}

/* 清理 */
store.dispose();
try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) { }

console.log('\n' + (fail === 0 ? '全部通过' : '有失败') + '：' + pass + ' 项通过，' + fail + ' 项失败\n');
process.exit(fail ? 1 : 0);
