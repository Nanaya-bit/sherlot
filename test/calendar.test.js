'use strict';
/**
 * 日历自测（记事簿里的那张月历）
 *
 * 他答"还没有具体时间"之后，那条事不该消失，也不该被编一个 09:00，
 * 而是占住"这一天"或"这一整段"——在月历上高亮出来，点开能看到当天可能有的行程。
 * 这里不架浏览器：把 app.js 里的纯函数抠出来跑，再核一遍结构与文案。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SRC = fs.readFileSync(path.join(ROOT, 'public', 'js', 'app.js'), 'utf8');
const HTML = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
const CSS = fs.readFileSync(path.join(ROOT, 'public', 'css', 'style.css'), 'utf8');
const SERVER = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');

let pass = 0, fail = 0;
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else { fail++; console.log('  ✗ ' + label + (extra !== undefined ? '  → ' + JSON.stringify(extra) : '')); }
}
function eq(label, got, want) {
  ok(label + '（' + JSON.stringify(got) + '）', got === want, { got, want });
}

/** 从源码里抠出几个纯函数，拼成一个小模块跑——测的是真代码，不是抄一份 */
function pick(names) {
  const parts = names.map(n => {
    const m = SRC.match(new RegExp('function ' + n + '\\([\\s\\S]*?\\n}'));
    if (!m) throw new Error('app.js 里找不到 ' + n);
    return m[0];
  });
  return new Function(parts.join('\n') + '\nreturn {' + names.join(',') + '};')();
}

const cal = pick(['dayKey', 'calCells', 'calRange', 'calMarks']);

console.log('\n① 月历的格子');
// 2026-11-01 是周日：周一开头，前面空 6 格
const cells = cal.calCells(2026, 10);
eq('整行对齐（42 格）', cells.length, 42);
eq('前面空 6 格', cells.slice(0, 6).filter(x => x === null).length, 6);
eq('1 号落在第 7 格', cells[6] && cells[6].d, 1);
eq('30 号是最后一格', cells[35] && cells[35].d, 30);
eq('后面补空', cells.slice(36).filter(x => x === null).length, 6);

const feb = cal.calCells(2026, 1);   // 2026-02 有 28 天，2/1 是周日
eq('平年二月 28 天', feb.filter(Boolean).length, 28);
eq('二月也从周一起排', feb[6].d, 1);

console.log('\n② 一条日程占哪几天');
const timed = { id: 'a', title: '交报告', dueAt: '2026-11-25T15:00:00+08:00' };
let rg = cal.calRange(timed);
eq('定好时间的只占当天（起）', cal.dayKey(rg.from), '2026-11-25');
eq('定好时间的只占当天（止）', cal.dayKey(rg.to), '2026-11-25');

const dayVague = {
  id: 'b', title: '交表', vague: true,
  dueAt: '2026-11-26T00:00:00+08:00', untilAt: '2026-11-26T23:59:59+08:00'
};
rg = cal.calRange(dayVague);
eq('整天占位就是这一天', cal.dayKey(rg.from) + '~' + cal.dayKey(rg.to), '2026-11-26~2026-11-26');

const spanVague = {
  id: 'c', title: '交实习报告', vague: true,
  dueAt: '2026-11-30T00:00:00+08:00', untilAt: '2026-12-06T23:59:59+08:00'
};
rg = cal.calRange(spanVague);
eq('整段从周一到周日', cal.dayKey(rg.from) + '~' + cal.dayKey(rg.to), '2026-11-30~2026-12-06');
eq('没有 due 的返回 null', cal.calRange({ title: 'x' }), null);

console.log('\n③ 这个月每天有哪些事');
const marks = cal.calMarks([timed, dayVague, spanVague], 2026, 10);
eq('11/25 有定好时间的一条', marks['2026-11-25'].timed.length, 1);
eq('11/26 有整天占位', marks['2026-11-26'].vague.length, 1);
eq('11/30 是整段的第一天', marks['2026-11-30'].vague.length, 1);
eq('整段只在本月露一天', Object.keys(marks).filter(k => marks[k].vague.some(r => r.id === 'c')).length, 1);
eq('11/24 空着', marks['2026-11-24'], undefined);

const dec = cal.calMarks([spanVague], 2026, 11);
eq('整段跨到下个月：12/1 也占着', dec['2026-12-01'].vague.length, 1);
eq('一直占到 12/6', dec['2026-12-06'].vague.length, 1);
eq('12/7 就不再占', dec['2026-12-07'], undefined);

const doneMark = cal.calMarks([{ id: 'd', title: 'x', dueAt: '2026-11-25T09:00:00+08:00', done: true }], 2026, 10);
eq('已完成的不上日历', doneMark['2026-11-25'], undefined);

console.log('\n④ 页面里真有一张日历');
ok('记事簿里有日历容器', /id="calGrid"/.test(HTML) && /id="calDay"/.test(HTML));
ok('有翻月与回今天', /id="calPrev"/.test(HTML) && /id="calNext"/.test(HTML) && /id="calToday"/.test(HTML));
ok('周一开头的表头', /cal-week/.test(HTML) && /<span>一<\/span>[\s\S]{0,80}<span>日<\/span>/.test(HTML));
ok('图例分得清"占位"和"会响"', /还没定时间/.test(HTML) && /已定时间/.test(HTML));
ok('app.js 里有 renderCalendar / renderCalDay', /function renderCalendar\(/.test(SRC) && /function renderCalDay\(/.test(SRC));
ok('记事簿渲染时把日历一起画', /function renderNotes\(\)\s*\{\s*\n\s*renderCalendar\(\)/.test(SRC));
ok('翻月按钮绑上了', /#calPrev/.test(SRC) && /#calNext/.test(SRC) && /calShift\(-1\)/.test(SRC));
ok('点格子能选中那一天', /S\.cal\.pick = \(S\.cal\.pick === el\.dataset\.day\)/.test(SRC));
ok('点某天会列出当天的事', /function renderCalDay/.test(SRC) && /cd-item/.test(SRC));
ok('"待定"那条在当天列表里标出来', /待定 · 不响/.test(SRC));
ok('占位能一键去补时间', /data-act="when"/.test(SRC) && /补个时间就行/.test(SRC));

console.log('\n⑤ 占位不参与提醒');
ok('前端 notifyAt 不认占位', /!r\.dueAt \|\| r\.vague/.test(SRC));
ok('"下一件"跳过占位', /filter\(r => !r\.done && !r\.vague && r\.dueAt\)/.test(SRC));
ok('占位卡不弹提前量选项', /!rem\.vague && rem\.leadMinutes == null && rem\.leadAsked/.test(SRC));
ok('预览占位不说"提前多久"', /待定 · 还没定几点/.test(SRC) && /只在日历上标着，不会响/.test(SRC));
ok('服务端到点队列跳过占位', /if \(r\.vague\) return false;/.test(SERVER));
ok('服务端"问提前量"跳过占位', /!r\.done && !r\.vague && r\.leadMinutes == null/.test(SERVER));

console.log('\n⑥ 定下时间后从日历上抹掉');
ok('服务端会推 reminder_remove', /send\('reminder_remove'/.test(SERVER));
ok('前端收到后删卡片', /case 'reminder_remove'/.test(SRC));
ok('同时从列表里移除', /filter\(r => r\.id !== id\)/.test(SRC));

console.log('\n⑦ 样式分得清两种格子');
ok('月历是七列网格', /\.cal-grid\{[^}]*grid-template-columns:repeat\(7,1fr\)/.test(CSS));
ok('占位格子有专门的底色', /\.cal-cell\.is-vague\{/.test(CSS));
ok('段首段尾有圆角', /span-start/.test(CSS) && /span-end/.test(CSS));
ok('窄屏会收窄格子', /@media \(max-width:560px\)[\s\S]{0,220}\.cal-cell/.test(CSS));

console.log('\n日历：' + pass + ' 项通过，' + fail + ' 项失败');
process.exit(fail ? 1 : 0);
