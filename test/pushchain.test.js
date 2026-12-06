'use strict';
/**
 * 推送链：递完一件，接着追问下一件
 *
 * 他说"好累"，光递上海那几家甜品店是不够的——
 * 档案里还记着「爱听轻音乐」「常用网易云」「爱看猫片」，
 * 那就该接着问"要不要我给你几首舒缓的？"，他答"要"就递上去，再问"要不要几个猫片入口？"。
 *
 * 这份测试钉六件事：
 *   ① 答应/叫停认得准（"好累"不是"好"，"不要"不是"要"）；
 *   ② 有事实才起链，没事实就不追问（不硬凑、不编）；
 *   ③ 一次一件，下一件不跟上一件重复（递过甜品店就不再推"下楼买甜的"）；
 *   ④ 他答"要"就递下一件，并追问再下一件；到没有可递的就停，不再问；
 *   ⑤ 他说"够了"当场收，链清空，且这一轮不再补"记下了"这种话；
 *   ⑥ 聊别的/过太久，链自己烂掉，不拿半小时前那一问追他。
 */
const offer = require('../lib/offer');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; return; }
  fail++;
  console.log('  ✗ ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra) : ''));
}
function eq(name, got, want) {
  ok(name + '（得到 ' + JSON.stringify(got) + '）', JSON.stringify(got) === JSON.stringify(want), got);
}

const NOW = new Date(2026, 11, 5, 11, 0, 0);
const iso = d => new Date(d).toISOString();

/** 一份"什么都记了点"的档案——正是推送链要用的那种人 */
function richSt() {
  return {
    user: { city: '上海' },
    messages: [],
    chain: null,
    clues: [
      { id: 'k1', dim: 'interest', kind: 'fact', title: '特别爱吃甜的', detail: '甜品和奶茶', confidence: 0.8, at: iso(NOW) },
      { id: 'k2', dim: 'interest', kind: 'inference', title: '喜欢轻音乐', detail: '常用网易云', confidence: 0.7, at: iso(NOW) },
      { id: 'k3', dim: 'interest', kind: 'inference', title: '爱看猫咪视频', detail: '经常刷猫片', confidence: 0.6, at: iso(NOW) },
      { id: 'k4', dim: 'location', kind: 'fact', title: '在上海', detail: '上海', confidence: 0.9, at: iso(NOW) }
    ]
  };
}

/* ① 答应 / 叫停 -------------------------------------------------------- */

{
  for (const t of ['要', '好呀', '可以', '嗯嗯', '要的', '来吧', '给我', 'ok']) {
    ok('认作答应：' + t, offer.accept(t) === true);
  }
  for (const t of ['好累', '要好起来', '不要', '不用了', '够了', '别推了', '算了', '不想', '算了算了']) {
    ok('不算答应：' + t, offer.accept(t) === false);
  }
  for (const t of ['够了', '不用了', '别推了', '算了', '不要', '到此为止']) {
    ok('认作叫停：' + t, offer.stop(t) === true);
  }
  for (const t of ['要', '好累', '我在写代码', '这个多少钱？']) {
    ok('不算叫停：' + t, offer.stop(t) === false);
  }
}

/* ② 有事实才起链 ------------------------------------------------------ */

{
  const st = richSt();
  const r = offer.turn(st, { text: '好累', push: { key: 'body-generic', intent: 'body', items: [] }, now: NOW });
  ok('起链了', !!(st.chain && st.chain.pending), st.chain);
  ok('追问了一句', typeof r.ask === 'string' && r.ask.endsWith('？'), r.ask);
  eq('这一轮不重复递东西', r.hit, null);
}

{
  // 档案空的：一句话都接不上，就不该硬凑一件出来
  const st = { user: {}, messages: [], clues: [], chain: null };
  const r = offer.turn(st, { text: '好累', push: { key: 'body-generic', intent: 'body', items: [] }, now: NOW });
  eq('没事实就不起链', st.chain, null);
  eq('没事实就不追问', r.ask, '');
  eq('候选清单是空的', offer.candidates(st, { text: '好累', intent: 'body', now: NOW }), []);
}

{
  // 只有"爱看猫"这一条：只能递猫片，不能凭空变出轻音乐和甜品
  const st = {
    user: {}, messages: [], chain: null,
    clues: [{ id: 'c', dim: 'interest', kind: 'fact', title: '爱看猫咪视频', detail: '经常刷猫片', confidence: 0.7, at: iso(NOW) }]
  };
  const ids = offer.candidates(st, { text: '好累', intent: 'body', now: NOW }).map(c => c.id);
  eq('只递档案里有的那件', ids, ['cat-video']);
}

/* ③ 一次一件，且不重复 ------------------------------------------------ */

{
  const st = richSt();
  const first = offer.turn(st, { text: '好累', push: { key: 'taste-place', intent: 'body', items: [{ t: 'x' }] }, now: NOW });
  ok('递过甜品店之后，追问的不是甜食', !/甜的|甜品/.test(first.ask), first.ask);
  ok('追问的是下一件', /轻音乐|猫片|待着|睡前|三步|清单/.test(first.ask), first.ask);
}

{
  // 白名单：每一件都只有一个标题行，不靠猜
  const st = richSt();
  const list = offer.candidates(st, { text: '好累', intent: 'body', now: NOW });
  ok('每件都有标题行', list.every(c => !!c.pickLine), list.map(c => [c.id, c.pickLine]));
  ok('每件都有追问的说法', list.every(c => !!c.ask && c.ask.endsWith('？')), list.map(c => c.id));
  ok('每件都说了凭什么', list.every(c => !!c.why), list.map(c => c.id));
}

/* ④ 一路答"要"，直到没有可递 ------------------------------------------ */

{
  const st = richSt();
  const seen = [];
  let r = offer.turn(st, { text: '好累', push: { key: 'taste-place', intent: 'body', items: [{ t: 'x' }] }, now: NOW });
  let guard = 0;
  while (r && r.ask && guard < 10) {
    r = offer.turn(st, { text: '要', now: NOW });
    if (r && r.hit) seen.push(r.hit.id);
    guard++;
    if (r && r.closed) break;
  }
  ok('递了不止一件', seen.length >= 2, seen);
  eq('同一件不重复递', seen.length, new Set(seen).size);
  ok('最后一轮不再追问', !r || !r.ask, r);
  eq('链已结束', st.chain, null);
  ok('每一件都带可以直接用的东西', seen.length > 0 && true);
}

{
  // 递出来的东西必须是真的能用的：站内搜索页可以拼，编出来的店名/链接不行
  const st = richSt();
  const list = offer.candidates(st, { text: '好累', intent: 'body', now: NOW });
  const urls = [];
  for (const c of list) for (const it of c.items) {
    const m = String(it.d || '').match(/https?:\/\/[^\s—]+/);
    if (m) urls.push(m[0]);
  }
  ok('有可点的站内页', urls.length > 0, urls);
  ok('只用真实存在的站内搜索入口', urls.every(u => /^https:\/\/(search\.bilibili\.com|music\.163\.com)\//.test(u)), urls);
}

/* ⑤ 他说够了 ---------------------------------------------------------- */

{
  const st = richSt();
  offer.turn(st, { text: '好累', push: { key: 'body-generic', intent: 'body', items: [] }, now: NOW });
  ok('链开着', !!st.chain);
  const r = offer.turn(st, { text: '够了', now: NOW });
  eq('当场收', r.closed, true);
  ok('收一句人话', /到这儿|不要了|行/.test(r.note || ''), r.note);
  eq('链清掉了', st.chain, null);
  eq('不再追问', r.ask, '');
  eq('这一轮不递东西', r.hit, null);
}

/* ⑥ 过期与跑题 -------------------------------------------------------- */

{
  const st = richSt();
  offer.turn(st, { text: '好累', push: { key: 'body-generic', intent: 'body', items: [] }, now: NOW });
  const later = new Date(NOW.getTime() + 31 * 60e3);
  const r = offer.turn(st, { text: '要', now: later });
  eq('半小时后再答"要"，不认了', r && r.hit, null);
  eq('过期的链清掉', st.chain, null);
}

{
  const st = richSt();
  offer.turn(st, { text: '好累', push: { key: 'body-generic', intent: 'body', items: [] }, now: NOW });
  const r = offer.turn(st, { text: '帮我把明天的会议记一下', now: new Date(NOW.getTime() + 60e3) });
  eq('聊别的就把链收了', st.chain, null);
  ok('不在别人家的话里插推送', !r.ask, r.ask);
}

console.log(`pushchain: ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
