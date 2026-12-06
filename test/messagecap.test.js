'use strict';
/**
 * 对话不设条数上限
 *  — 原来主对话写到 200 条就把最老的挤掉，工坊 120、旁路 60 同理；
 *    页面上看着就是"数到某个数就不长了"。现在只往后接，一句都不删。
 *  — 但"存多少"和"一次画多少"要分开：几千条一口气塞进 DOM 会卡，
 *    所以前端只画最近一页，往前的点一下再加一页（数据都在本地）。
 * 跑在临时目录里（SHERLOT_DATA），不碰真档案。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = path.join(os.tmpdir(), 'sherlot-cap-' + process.pid);
fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP, { recursive: true });
process.env.SHERLOT_DATA = TMP;

const store = require('../lib/store');

let pass = 0, fail = 0;
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else { fail++; console.log('  ✗ ' + label + (extra ? '  → ' + JSON.stringify(extra) : '')); }
}

const read = p => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

console.log('\n① 主对话：写过 200 条以后还在长');
{
  const N = 420;
  for (let i = 0; i < N; i++) {
    store.addMessage({ role: i % 2 ? 'sherlot' : 'user', content: '第' + i + '条' });
  }
  const msgs = store.get().messages;
  ok('420 条一条不少', msgs.length === N, msgs.length);
  ok('最早那句还在（不再被挤掉）', msgs[0].content === '第0条', msgs[0].content);
  ok('最后那句也在', msgs[msgs.length - 1].content === '第' + (N - 1) + '条');
  const pub = store.publicState();
  ok('发给页面的也是全量（不是只给 200）', pub.messages.length === N, pub.messages.length);
  ok('条数计数照样往上加', store.get().stats.messages === N, store.get().stats.messages);
}

console.log('\n② 工坊：每个模块自己的对话也不封顶');
{
  store.setWorkshop('solve');
  for (let i = 0; i < 180; i++) {
    store.addMessage({ role: i % 2 ? 'sherlot' : 'user', content: '解题第' + i + '句' });
  }
  const info = store.workshopInfo();
  ok('180 句都在', info.count === 180, info.count);
  ok('刷新后能拿到的也是 180 句（不是只回传 120）', info.messages.length === 180, info.messages.length);
  ok('第一句还在', info.messages[0].content === '解题第0句', info.messages[0].content);
  ok('工坊的话没混进主对话', store.get().messages.length === 420, store.get().messages.length);
  store.setWorkshop(null);
}

console.log('\n③ 旁路：只活在这一屏，但也不数到 60 就停');
{
  store.setEphemeral(true);
  for (let i = 0; i < 90; i++) {
    store.addMessage({ role: i % 2 ? 'sherlot' : 'user', content: '旁路第' + i + '句' });
  }
  ok('90 句都在内存里', store.ephMessages().length === 90, store.ephMessages().length);
  ok('页面重载能拿回整段', store.ephemeralInfo().messages.length === 90, store.ephemeralInfo().messages.length);
  ok('旁路的话一个字都没写进档案', store.get().messages.length === 420, store.get().messages.length);
  store.setEphemeral(false);
}

console.log('\n④ 源码护栏：别再有人把上限加回来');
{
  const st = read('lib/store.js');
  ok('写消息那儿没有 slice(-200)', !/messages\.push\(item\);\s*\n\s*if \(S\(\)\.messages\.length > 200\)/.test(st));
  ok('没有「库满 200 就截断」的写法', !/S\(\)\.messages\.length > 200/.test(st));
  ok('工坊没有 120 条截断', !/cell\.messages\.length > 120/.test(st));
  ok('旁路没有 60 条截断', !/e\.messages\.length > 60/.test(st));
  ok('发给页面的工坊对话不再只取最后 120 条', !/cell\.messages\.slice\(-120\)/.test(st));
  ok('发给页面的旁路对话不再只取最后 40 条', !/e\.messages\.slice\(-40\)/.test(st));

  const srv = read('server.js');
  /*
   * 窗口现在是 8 句：放开的是"存"，收紧的是"发"。
   * 十句里后两句往往只是前半段的回声，换来的只有更长的首字等待。
   */
  ok('发给模型的历史仍然只取最近 8 句（放开存储不等于撑爆上下文）', /src\.slice\(-8\)/.test(srv));
}

console.log('\n⑤ 前端：一次只画一页，往前的点一下接回来');
{
  const app = read('public/js/app.js');
  ok('有一页多少条的常量', /const FEED_PAGE = \d+/.test(app));
  ok('这一屏只画最近的一段', /msgs\.length - \(S\.feedShown \|\| FEED_PAGE\)/.test(app));
  ok('有「更早的 N 条」那一条', /function earlierBarEl\(/.test(app) && /<span>更早的 ' \+ n \+ ' 条/.test(app));
  ok('点一下只加一页（不是重新请求服务端）', /S\.feedShown \+= FEED_PAGE/.test(app));
  ok('接完把视口位置还回去（眼前那段不跳）', /feed\.scrollTop = Math\.max\(0, feed\.scrollHeight - hold\)/.test(app));
  ok('翻页那一次不先跳到底（否则会闪一下再弹回来）', /if \(feedHold\) \{/.test(app) && /if \(feedHold\) \{[\s\S]{0,400}?scrollBottom\(true, feed\);/.test(app));
  ok('换助手／重新载入时回到最近这一页', /S\.feedShown = FEED_PAGE/.test(app));
  ok('页面上没有把消息砍到 200 的写法', !/messages\.slice\(-200\)/.test(app));
}

console.log('\n对话条数上限：' + pass + ' 项通过，' + fail + ' 项失败');
// 先 dispose 再删：store 退出时还会 flush 一次，不掐掉它就会把刚删的目录又写回来
store.dispose();
fs.rmSync(TMP, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
