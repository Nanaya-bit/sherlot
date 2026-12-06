'use strict';
/**
 * 交付物弹窗里的「其他」（延后 / 删除）
 *
 * 分两段：
 *   一、算时间：这是「延后」唯一一处能出错的地方——说法读错了，界面再漂亮也白搭。
 *       特别是「半小时后」这类"时长 + 后"，以前被当成"后天"那种改日子，
 *       算出来是"今天 + 原来那个钟点"，一落库就在过去。
 *   二、护栏：两个弹窗共用一份实现、快捷片点一下就提交、面板展开时不许重画。
 *       这一层是源码级断言——它守的是"以后改别的地方别把这里弄坏"。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = path.join(os.tmpdir(), 'sherlot-fireother-' + process.pid);
fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP, { recursive: true });
process.env.SHERLOT_DATA = TMP;

const correct = require('../lib/correct');

let pass = 0, fail = 0;
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else { fail++; console.log('  ✗ ' + label + (extra ? '  → ' + JSON.stringify(extra) : '')); }
}
const near = (a, b, tol) => Math.abs(a - b) <= (tol == null ? 60000 : tol);

const NOW = new Date('2026-11-20T20:00:00+08:00');
const at = (h, m) => { const d = new Date(NOW); d.setHours(h, m, 0, 0); return d.toISOString(); };
const rem = (h, m) => ({
  id: 'rmd_x', title: '交报告', dueAt: at(h, m), leadMinutes: 0,
  createdAt: new Date(NOW.getTime() - 864e5).toISOString()
});

console.log('\n── 1. 「延后」要读得懂他说的时间 ──');
{
  const cases = [
    // [说法, 原定时间, 期望的时刻（本地），允许误差分钟]
    ['半小时后', '15:00', 20 * 60 + 30],
    ['一小时后', '15:00', 21 * 60],
    ['10分钟后', '15:00', 20 * 60 + 10],
    ['两个小时后', '15:00', 22 * 60],
    ['明天上午九点', '15:00', 24 * 60 + 9 * 60],
    ['明天下午三点', '15:00', 24 * 60 + 15 * 60],
    ['下周一上午十点', '15:00', 3 * 24 * 60 + 10 * 60],
    ['下午四点', '15:00', 16 * 60],
    ['17号', '15:00', 27 * 24 * 60 + 15 * 60]
  ];
  for (const [text, from, wantMin] of cases) {
    const mv = correct.dueFrom(text, rem(...from.split(':').map(Number)), NOW);
    if (!mv) { ok(text + '：读得出来', false); continue; }
    const d = new Date(mv.due);
    const base = new Date(NOW); base.setHours(0, 0, 0, 0);
    const got = Math.round((d.getTime() - base.getTime()) / 60000);
    ok(text + ' → ' + d.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }),
      near(got, wantMin, 1), { got, wantMin });
  }

  // 这一条是那个真 bug 的护栏：以前「半小时后」会被算成"今天 + 原钟点"，落在过去
  const mv = correct.dueFrom('半小时后', rem(15, 0), NOW);
  ok('「半小时后」不能被当成"改到哪一天"（算出来必须是将来）',
    mv && new Date(mv.due).getTime() > NOW.getTime());

  const mv2 = correct.dueFrom('随便说点什么', rem(15, 0), NOW);
  ok('读不出来的说法就返回 null，不许瞎猜', mv2 === null || mv2 === undefined);

  ok('空的 / 只有标点：返回 null', correct.dueFrom('，。 ', rem(15, 0), NOW) === null);
}

console.log('\n── 2. 服务端接口：挪时间 + 清掉"提醒过" ──');
{
  const srv = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const hit = srv.includes('/postpone$/');
  ok('有一条 POST /api/reminders/:id/postpone', hit);
  const block = srv.slice(srv.indexOf('/postpone'), srv.indexOf('/postpone') + 2600);
  ok('用的是聊天改期那套 dueFrom（两处不会一个读对一个读错）', /correct\.dueFrom\(text/.test(block));
  ok('改完把 firedAt 清掉（不清的话新时刻到了不会响）', /firedAt:\s*null/.test(block));
  ok('交付物原样留着（延后 != 换一份东西）', /patch\.payload = r\.payload/.test(block));
  ok('他说的日子没钟点时仍是占位（vague）', /patch\.vague = true/.test(block));
  ok('听不懂就 400，并把原话还给他', /没听懂/.test(block));
}

console.log('\n── 3. 两个弹窗共用一份「其他」 ──');
{
  const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
  ok('有一份 otherPanelHtml()', /function otherPanelHtml\(/.test(app));
  ok('有一份 mountOther()', /function mountOther\(/.test(app));
  ok('到点弹窗里有「其他」按钮', /id="fireOther"/.test(app));
  ok('预览窗里有「其他」按钮', /id="pvOther"/.test(app));
  ok('两边都是调 mountOther，不是各写一遍',
    /mountOther\('fire', rem, close\)/.test(app) && /mountOther\('pv', fresh, close\)/.test(app));

  // 快捷片必须真的提交，不许只把字填进输入框——这就是"点了看着像改好了、其实没动"的老毛病
  const quick = app.slice(app.indexOf("$$('.fo-quick [data-q]'"), app.indexOf("$$('.fo-quick [data-q]'") + 420);
  ok('快捷片点一下会提交', /submit\(b\.dataset\.q\)/.test(quick));
  ok('快捷片不再只是填输入框', !/^\s*b\.onclick\s*=\s*\(\)\s*=>\s*\{\s*input\.value/.test(quick));
  ok('有并发锁：连点两下不会发两次改期', /let busy = false/.test(app) && /if \(busy\) return/.test(app));

  // 面板容器的 id 不能和按钮重名：重名时 $('#fireLater') 拿到的是那个 div，
  // 「十分钟后再提」的点击就被绑到整个面板上——点一下快捷片，会顺手把日程改成 +10 分钟
  ok('面板容器不和「十分钟后再提」按钮重名',
    !/id="' \+ k \+ 'Later"/.test(app) && !/id="' \+ k \+ 'Drop"/.test(app));

  // 交付物还在生成时弹窗会自己重画：他正展开「其他」打字的那一轮不能重画
  const fire = app.slice(app.indexOf('function showFire('), app.indexOf('function showFire(') + 3600);
  ok('重画前先看「其他」有没有展开', /#fireMore/.test(fire) && /!more\.hidden\) return/.test(fire));
}

console.log('\n── 4. 删除要留得住人 ──');
{
  const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
  ok('删除前有一句明说没有回收站', /没有回收站/.test(app));
  ok('删除要再点一次确认（按钮写的是"确认删除"）', /确认删除/.test(app));
  ok('删的是这一条 id，不是标题', /api\('\/api\/reminders\/' \+ rem\.id, \{ method: 'DELETE' \}\)/.test(app));
}

console.log('\n' + (fail === 0 ? '全部通过' : '有失败') + '：' + pass + ' 项通过，' + fail + ' 项失败\n');
try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) { }
process.exit(fail ? 1 : 0);
