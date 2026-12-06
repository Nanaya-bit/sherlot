'use strict';
/*
 * 说明：下面用到了顶层 await，所以整段包在一个 async 里跑（CommonJS 不允许顶层 await）。
 */
(async () => {
/**
 * 追问卡收答案：改"认词"为"读懂意思"（test/answersem.test.js）
 *
 * 三件事要钉住：
 *   ① 规则认不出的整句回答，模型判成"是答案"，并且只带回一个短要点（不是把整句塞进模板）；
 *   ② 判成"换了话头"时，第一次先放过（他可能只是插一句），第二次才把卡收起来；
 *   ③ 首字保险：模型迟迟不开口，stream 得自己掐断并标 FIRST_BYTE，别拖到总超时。
 *
 * 模型一律用假的（不联网、不花钱）；档案落在临时目录。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = path.join(os.tmpdir(), 'sherlot-answersem-' + process.pid);
fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP, { recursive: true });
process.env.SHERLOT_DATA = TMP;
// 假 Key：让 llm.available() 为真；真正的网络调用在下面全被替掉了
process.env.SHERLOT_API_KEY = 'sk-test-' + '0'.repeat(40);

const store = require('../lib/store');
const llm = require('../lib/llm');
const probeJudge = require('../lib/probejudge');
const prompts = require('../lib/prompts');

let pass = 0, fail = 0;
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else { fail++; console.log('  ✗ ' + label + (extra !== undefined ? '  → ' + JSON.stringify(extra) : '')); }
}

const read = p => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const nowISO = () => new Date().toISOString();
function seedProbe(id) {
  const st = store.get();
  st.probes = (st.probes || []).filter(p => p.status !== 'open');
  st.probes.push({
    id: id || 'p_test',
    key: 'major', city: '', kind: '', meta: {},
    question: '你偏哪个方向？是偏实践动手，还是偏理论？',
    reason: '你在做竞赛材料', options: ['偏实践', '偏理论'],
    unlock: 'generic', status: 'open', answer: null, messageId: null,
    createdAt: nowISO(), at: nowISO()
  });
  return st.probes[st.probes.length - 1];
}

const realChat = llm.chat;
function fakeChat(reply) {
  llm.chat = async () => (typeof reply === 'function' ? reply() : reply);
}

console.log('\n① 规则认不出的一句话，模型能认成"回答"');
{
  const p = seedProbe('p_a1');
  fakeChat(JSON.stringify({ pick: 1, value: '偏动手实践', why: '在说自己偏实践' }));
  const r = await probeJudge.judge('主要是动手实践多，理论那块看着就困', store.get().probes, { now: new Date() });
  ok('判成回答，带回那张卡', r && r.probe && r.probe.id === 'p_a1', r);
  ok('答案要点是短值（12 字内），不是整句', r && r.answer === '偏动手实践' && r.answer.length <= 16, r && r.answer);
  ok('原话仍完整带着（落库要用）', r && r.said === '主要是动手实践多，理论那块看着就困', r && r.said);
}

console.log('\n② 判成"换了话头"：先记一次偏题，第二次才收卡');
{
  const p = seedProbe('p_a2');
  fakeChat(JSON.stringify({ pick: 0, why: '在说别的事' }));

  const v1 = await probeJudge.judge('我今天有点累，想早点睡', store.get().probes, { now: new Date() });
  ok('模型给的是 miss，不是回答', v1 && v1.miss && v1.miss.id === 'p_a2', v1);
  const m1 = store.missProbe('p_a2');
  ok('第一次偏题：卡还开着', m1.ok && !m1.skipped && m1.misses === 1, m1);

  const v2 = await probeJudge.judge('这周末想去看场电影', store.get().probes, { now: new Date() });
  ok('第二次仍判成 miss', v2 && v2.miss && v2.miss.id === 'p_a2', v2);
  const m2 = store.missProbe('p_a2');
  ok('第二次偏题：卡收起来（不再拦后面的话）', m2.ok && m2.skipped && m2.misses === 2, m2);
  ok('收卡后状态是 skipped，不是 answered', (store.get().probes.find(x => x.id === 'p_a2') || {}).status === 'skipped');

  // 收起来的卡不再进"还在等答案"的池子
  const again = await probeJudge.judge('随便说一句', store.get().probes, { now: new Date() });
  ok('skipped 的卡不会再被拿来判', again === null, again);
}

console.log('\n③ 太长的句子不问模型（那一看就是另起一段）');
{
  seedProbe('p_a3');
  let called = 0;
  llm.chat = async () => { called++; return '{"pick":1,"value":"x"}'; };
  const long = '今天下午在教学楼那边拍了几张照片，光线特别好，回来路上还碰到了高中同学，两个人在校门口聊了快一个小时才各自走开，晚饭都差点没赶上';
  const r = await probeJudge.judge(long, store.get().probes, { now: new Date() });
  ok('长句直接不判（返回 null）', r === null, r);
  ok('连模型都没叫', called === 0, called);
}

console.log('\n④ 首字保险：迟迟不吐字就掐断，并标 FIRST_BYTE');
{
  const realFetch = global.fetch;
  // 一个"连响应头都不给"的假网关：正好对应模型迟迟不开口的那种卡住
  global.fetch = (url, opt) => new Promise((resolve, reject) => {
    if (opt && opt.signal) {
      opt.signal.addEventListener('abort', () => reject(opt.signal.reason || new Error('ABORTED')));
    }
  });
  let code = '';
  try {
    await llm.stream([{ role: 'user', content: 'hi' }], () => { }, { timeout: 5000, firstByteMs: 80 });
  } catch (e) { code = e.code || ''; }
  ok('抛的是 FIRST_BYTE（不是干等总超时）', code === 'FIRST_BYTE', code);

  // 有字出来之后，首字保险就撤了，不会中途把话掐掉
  global.fetch = async () => new Response(new ReadableStream({
    start(c) {
      c.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"好"}}]}\n\n'));
      setTimeout(() => {
        c.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"的"}}]}\n\n'));
        c.close();
      }, 200);
    }
  }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
  let got = '';
  let err = '';
  try {
    await llm.stream([{ role: 'user', content: 'hi' }], d => { got += d; }, { timeout: 5000, firstByteMs: 60 });
  } catch (e) { err = e.code || e.message; }
  ok('出了第一个字就不再掐', got === '好的' && !err, { got, err });
  global.fetch = realFetch;
}

console.log('\n⑤ 精简提示：短得下来，但该有的还在');
{
  fakeChat('{}');
  const st = store.get();
  st.persona = { name: '夏洛特', style: 'concise' };
  for (let i = 0; i < 60; i++) {
    store.mergeClue({
      dim: 'identity', kind: 'fact', title: '线索' + i, detail: '细节' + i,
      confidence: 0.8, evidence: '证据', at: new Date(Date.now() - i * 60000).toISOString()
    });
  }
  const full = prompts.buildSystem(st, {});
  const lean = prompts.buildLean(st, {});
  ok('完整提示是长的那份', full.length > 5000, full.length);
  ok('精简提示明显更短', lean.length < full.length / 2, { lean: lean.length, full: full.length });
  ok('精简版仍带"现在"和一两条旧账', /现在：/.test(lean) && /线索/.test(lean));
  ok('精简版不铺开十几条线索', (lean.match(/^- \[/gm) || []).length <= 6, (lean.match(/^- \[/gm) || []).length);
}

console.log('\n⑥ 前端三处跟着改到位（静态）');
{
  const app = read('public/js/app.js');
  ok('发送之后强制落到底', /scrollBottom\(true, feed\);/.test(app));
  ok('「其他」展开后滚进视野', /function reveal\(el\)/.test(app) && /reveal\(box\);/.test(app));
  ok('删完模型，列表跟着重画', /if \(\$\('#asstList'\)\) renderAsstList\(\);/.test(app));
  ok('联网那一步有专门的文案', /正在联网搜索 /.test(app) && /function toolStageText/.test(app));
  ok('追问卡被收起来时，屏上那张也拿掉', /case 'probe_skipped'/.test(app));
  const srv = read('server.js');
  ok('服务端也把搜索词写进阶段文案', /function planLabel/.test(srv) && /正在联网搜索 /.test(srv));
  ok('余额不足/Key 失效说清原因', /function llmHint/.test(srv) && /余额不足/.test(srv));
  ok('追问判定先起头、后面只收一次', /const probeJudgeP =/.test(srv) && /await probeJudgeP/.test(srv));
}

console.log('\n' + (fail ? '✗ ' + fail + ' 项失败' : '✓ 全部通过') + '（' + pass + ' 项通过）');
process.exit(fail ? 1 : 0);
})().catch(e => { console.error('测试崩了：', e); process.exit(1); });
