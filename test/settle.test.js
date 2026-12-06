'use strict';
/**
 * 「今天下午去体检」被记到明天 / 「延后一小时」跑到现在 / 文件拖不进来
 *
 * 三个都是"看着像小毛病"的坑，其实各有一处口子：
 *   ① 模型给的时间不再对原话 —— 落库前少了 settle.time 这一道，
 *      「今天下午」写成明天 09:00 也照收，日历上就落到了明天；
 *   ② 「延后」的快捷片是相对"现在"的（"半小时后"），不是相对这条日程，
 *      明晚八点的事点一下就成了今天此刻，还因为提前量落在过去而立刻响；
 *   ③ 上传只能点回形针，拖进来的文件浏览器会当成网页打开。
 *
 * 这里守的是规则本身：日子/钟点按原话改回来、只到"哪天"的按整天占位、
 * 相对位移别越界、界面上那两处口子还在。
 */
const fs = require('fs');
const path = require('path');

const settle = require('../lib/settle');

let pass = 0, fail = 0;
const ok = (label, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else { fail++; console.log('  ✗ ' + label + (extra !== undefined ? '  → ' + JSON.stringify(extra) : '')); }
};

const NOW = new Date('2026-12-06T09:00:00+08:00');
const ymd = v => {
  const d = new Date(v);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
};
const hm = v => {
  const d = new Date(v);
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
};
const day = (s, h = 9, mi = 0) => {
  const d = new Date(s + 'T00:00:00');
  d.setHours(h, mi, 0, 0);
  return d.toISOString();
};

console.log('\n① 他说的日子是"今天"，模型写成明天 → 按原话改回今天');
{
  const r = settle.time({ title: '去体检', dueAt: day('2026-12-07', 9) }, '今天下午去体检', NOW);
  ok('日子落到今天（' + ymd(r.dueAt) + '）', ymd(r.dueAt) === '2026-12-06', r.dueAt);
  ok('没说几点就不替他说 → 按整天占位', r.vague === true, r);
  ok('占位不排提醒', r.leadMinutes === null && r.payload === null, r);
}
{
  const r = settle.time({ title: '去体检', dueAt: day('2026-12-07', 15) }, '今天下午去体检', NOW);
  ok('模型给的下午三点不能当成他说过的钟点（' + ymd(r.dueAt) + '）', ymd(r.dueAt) === '2026-12-06', r.dueAt);
  ok('还是占位，不编 15:00', r.vague === true, r);
}

console.log('\n② 日子给了、钟点也给了：两样都按原话对回来');
{
  const r = settle.time({ title: '交表', dueAt: day('2026-12-07', 15) }, '下午三点交表', NOW);
  ok('模型写成明天 15:00，改回今天 15:00', ymd(r.dueAt) === '2026-12-06' && hm(r.dueAt) === '15:00',
    [ymd(r.dueAt), hm(r.dueAt)]);
  ok('有钟点就不是占位', r.vague !== true, r);
}
{
  const r = settle.time({ title: '交报告', dueAt: day('2026-12-07', 9) }, '明天九点交报告', NOW);
  ok('说对了就原样放行', ymd(r.dueAt) === '2026-12-07' && hm(r.dueAt) === '09:00', [ymd(r.dueAt), hm(r.dueAt)]);
}
{
  const r = settle.time({ title: '开会', dueAt: day('2026-12-07', 20) }, '今晚八点开会', NOW);
  ok('「今晚八点」落到今天 20:00', ymd(r.dueAt) === '2026-12-06' && hm(r.dueAt) === '20:00',
    [ymd(r.dueAt), hm(r.dueAt)]);
}

console.log('\n③ 期限（"下周一之前"）：整天 + 那天最后一趟');
{
  const r = settle.time({ title: '交报告', dueAt: day('2026-12-07', 9) }, '下周一之前交报告', NOW);
  ok('标成全天', r.allDay === true, r);
  ok('响铃点是截止那天 20:00', hm(r.dueAt) === '20:00', hm(r.dueAt));
  ok('不响在 09:00', hm(r.dueAt) !== '09:00', r.dueAt);
}

console.log('\n④ 说不清时间的不动它');
{
  const src = { title: '交报告', dueAt: day('2026-12-07', 9) };
  ok('空的话原样返回', settle.time(src, '', NOW) === src);
  ok('没有 dueAt 也原样返回', settle.time({ title: 'x', dueAt: null }, '明天交报告', NOW).dueAt == null);
}

console.log('\n⑤ 服务端：相对位移是"按这条自己的时间"，不是按现在');
{
  const srv = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  ok('有一条 POST /api/reminders/:id/shift', /\/shift\$/.test(srv));
  const block = srv.slice(srv.indexOf('/shift$'), srv.indexOf('/shift$') + 4200);
  ok('加减的是这条原来的时间（base + delta）', /new Date\(base \+ delta\)/.test(block), block.slice(0, 80));
  ok('已经过去的那条以现在为底，不会越挪越过去', /Math\.max\(oldDue\.getTime\(\), now\)/.test(block));
  ok('挪过去一律拒绝，原日程不动', /原日程没有改动/.test(block));
  ok('占位只按天挪', /dayShift/.test(block));
  ok('提前量收口：新提醒时刻已经过去就改成准时', /patch\.leadMinutes = 0/.test(block));
}

console.log('\n⑥ 「其他 → 延后」的快捷片走相对位移，不再用"半小时后"');
{
  const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
  ok('有按条目的相对位移片', /data-shift="' \+ m \+ '"/.test(app));
  ok('点片子的那一路打的是 /shift', /\/shift', \{\s*[\r\n\s]*method: 'POST'/.test(app) || /\/shift'/.test(app));
  ok('旧的「半小时后」片子不再出现', !/const quick = \['半小时后'/.test(app));
  ok('日历上每一条都有「改」的入口', /class="cd-edit"/.test(app));
  ok('记事簿上也有「改期 / 改名」', /data-act="edit"/.test(app));
  ok('改名在原名字上改（输入框带着当前名字）', /id="edTitle"[^>]*value="' \+ esc\(cur\.title\)/.test(app));
  ok('提前 / 延后都有', /data-dir="-1"/.test(app) && /data-dir="1"/.test(app));
}

console.log('\n⑦ 文件拖进对话框');
{
  const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
  const drop = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'drop.js'), 'utf8');
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'style.css'), 'utf8');
  ok('对话框里有一层"松手就收下"', /id="dropZone"/.test(html));
  ok('拖拽绑在对话视图上', /function bindDropFile\(/.test(app) && /\.view\[data-view="chat"\]/.test(app));
  ok('挑文件的入口也接上了', /bindDropFile\(\)/.test(app));
  ok('点回形针和拖进来共用一条上传路', /async function uploadFile\(/.test(app));
  // 监听逻辑挪到 js/drop.js（主对话和工坊共用一套），这里只认"整页兜底"还在不在
  ok('框外也挡住默认行为（不会把文件当网页打开）',
    /doc\.addEventListener\('drop'/.test(drop) && /bindDropGuard\(\{/.test(app));
  ok('那一层有样式', /\.drop-zone\{/.test(css));
}

console.log('\n⑧ 助手列表：括号里的话不许被截断');
{
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'style.css'), 'utf8');
  const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
  const em = css.slice(css.indexOf('.ap-txt em'), css.indexOf('.ap-txt em') + 300);
  ok('不再 nowrap + ellipsis', !/white-space:nowrap/.test(em) && !/text-overflow:ellipsis/.test(em), em);
  ok('允许折行', /white-space:normal/.test(em), em);
  ok('有个 title 兜底，悬停能看全', /<em title="/.test(app));
}

console.log('\n' + (fail === 0 ? '全部通过' : '有失败') + '：' + pass + ' 项通过，' + fail + ' 项失败\n');
process.exit(fail ? 1 : 0);
