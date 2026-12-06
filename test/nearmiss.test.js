'use strict';
/**
 * 近失兜底：本地闸门没认成日程，但这句"有时间、有钟点、有标题"
 *
 * 这一层是"先让模型判一句是不是事，时间仍由本地算"那条路：
 *   · 认出是事 → 按本地 parseWhen 的时间落库（模型不碰钟点）；
 *   · 模型说不是 / 超时 / 没 Key → 退一步问"这件事要记进日历吗？"，
 *     他答"要"就记，"不"就作废；
 *   · 问句、撤销、改期不是漏认——它们各有各的去处，不能在这儿补一句"要记吗"。
 *
 * 还钉住这一轮词表的两处收口：整场活动只收"说得出是哪一场"的名字
 * （「仪式感」「大会小会」不许进日程），而「竞赛」「表彰大会」这类
 * 被测试点过名的事必须照旧认得。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const DIR = path.join(os.tmpdir(), 'sherlot-nearmiss-test-' + Date.now().toString(36));
process.env.SHERLOT_DATA = DIR;
fs.rmSync(DIR, { recursive: true, force: true });
fs.mkdirSync(DIR, { recursive: true });

const offline = require('../lib/offline');
const agenda = require('../lib/agenda');
const deepen = require('../lib/deepen');

let pass = 0, fail = 0;
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else { fail++; console.log('  ✗ ' + label + (extra !== undefined ? '   → ' + JSON.stringify(extra) : '')); }
}

const NOW = new Date('2026-12-06T11:30:00+08:00');
const at = (day, h, m) => new Date(2026, 11, day, h, m || 0, 0).toISOString();

console.log('\n── ① 词表收口：整场活动只收说得出名字的 ──');
ok('「今天下午三点半有竞赛闭幕式」算一件事', agenda.storable('今天下午三点半有竞赛闭幕式'));
ok('标题是「竞赛闭幕式」', offline.taskTitleOf('今天下午三点半有竞赛闭幕式') === '竞赛闭幕式',
  offline.taskTitleOf('今天下午三点半有竞赛闭幕式'));
ok('「我的表彰大会在下午三点」算一件事', agenda.storable('我的表彰大会在下午三点'));
ok('「明天下午三点参加招聘会」算一件事', agenda.storable('明天下午三点参加招聘会'));
ok('「明天晚上八点音乐会」算一件事', agenda.storable('明天晚上八点音乐会'));
ok('「今晚想要点仪式感」不算日程', !agenda.storable('今晚想要点仪式感'));
ok('「明天大会小会一堆」不算日程', !agenda.storable('明天大会小会一堆'));

console.log('\n── ② 近失：只报"本地没认出、但像一件真事"的句子 ──');
const a = offline.nearMiss('明天下午三点半去教务处盖章', NOW);
ok('认出「去教务处盖章」', !!a && a.title === '去教务处盖章', a && a.title);
ok('时间是明天 15:30（本地算的）', !!a && a.when.due.toISOString() === at(7, 15, 30),
  a && a.when.due.toISOString());
ok('钟点是明确的', !!a && !!a.when.clock);

ok('本地已认得出的句子不再报（免得重复问）',
  !offline.nearMiss('明天下午三点半参加毕业典礼', NOW));
ok('问句不报（「明天下午三点有空吗？」）',
  !offline.nearMiss('明天下午三点有空吗？', NOW));
ok('撤销/改期不报（「明天下午三点半的会取消了吗」）',
  !offline.nearMiss('明天下午三点半的会取消了吗', NOW));
ok('只说了"下午"、没有钟点的不报',
  !offline.nearMiss('明天下午去教务处盖章', NOW));
ok('不在日程里的闲聊不报', !offline.nearMiss('今天天气不错', NOW));

console.log('\n── ③ 退一步问过之后：他答"要"就记，答"不"就作废 ──');
const pend = {
  need: 'confirm', title: '去教务处盖章', dueAt: at(7, 15, 30),
  src: '', question: '这件事要记进日历吗？', askedAt: NOW.toISOString()
};
const yes = offline.resolvePending(pend, '要', NOW, { clues: [], reminders: [] });
ok('答「要」→ 给出一条日程', !!yes && !!yes.reminder, yes);
ok('标题沿用挂起里那个', !!yes && yes.reminder.title === '去教务处盖章', yes && yes.reminder.title);
ok('时间沿用挂起里那个', !!yes && new Date(yes.reminder.dueAt).toISOString() === at(7, 15, 30),
  yes && yes.reminder.dueAt);

const yes2 = offline.resolvePending(pend, '嗯，记着吧', NOW, { clues: [], reminders: [] });
ok('答「嗯，记着吧」也照记', !!yes2 && !!yes2.reminder);

const no = offline.resolvePending(pend, '不用了，算了', NOW, { clues: [], reminders: [] });
ok('答「不用了，算了」→ 作废，不落库', !!no && no.dropPending === true && !no.reminder, no);
ok('作废时回一句人话', !!no && /不记了/.test(String(no.line || '')), no && no.line);

const other = offline.resolvePending(pend, '对了，明天还要开会', NOW, { clues: [], reminders: [] });
ok('答别的 → 撤掉这一问，这句话照常接', !!other && other.dropPending === true, other);

const stale = offline.resolvePending(
  Object.assign({}, pend, { askedAt: new Date(NOW.getTime() - 8 * 3600 * 1000).toISOString() }),
  '要', NOW, { clues: [], reminders: [] });
ok('隔了八小时再答「要」→ 不认（不凭空冒日程）', stale === null, stale);

console.log('\n── ④ 问「负责哪块」，他把原话又报一遍：不算答案 ──');
const BASE = () => ({ persona: {}, clues: [], reminders: [], messages: [], catHints: {}, probes: [], gen: 0 });
const plan1 = deepen.plan('今天下午三点半有竞赛闭幕式', BASE(), { now: NOW });
ok('追问里确实有「担任角色」', !!plan1 && (plan1.session.items || []).some(i => i.key === 'role'),
  plan1 && (plan1.session.items || []).map(i => i.key));

const restate = deepen.turn(plan1.session, '竞赛闭幕式', NOW, BASE());
ok('把「竞赛闭幕式」当答案交上去 → 一格都不填',
  !restate || !(restate.session && restate.session.known && restate.session.known.role),
  restate && restate.session && restate.session.known);

const real = deepen.turn(deepen.plan('今天下午三点半有竞赛闭幕式', BASE(), { now: NOW }).session,
  '我负责签到和发奖', NOW, BASE());
ok('真说了职责 → 记进「担任角色」',
  !!real && !!real.session && real.session.known && real.session.known.role === '我负责签到和发奖',
  real && real.session && real.session.known);

console.log('\n' + (fail ? '有失败：' : '全部通过：') + pass + ' 项通过，' + fail + ' 项失败');
fs.rmSync(DIR, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
