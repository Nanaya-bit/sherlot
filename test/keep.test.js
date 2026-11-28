'use strict';
/**
 * 退出旁路：留不留、留哪几段
 *
 * 需求只有一句话，但拆开有四个必须成立的点：
 *   ① 关旁路要先问，不能一声不响就烧；
 *   ② 说「留」能逐段挑，没挑中的当场销毁；
 *   ③ 留下的要出现在主对话里（publicState.kept，刷新、重启都还在）；
 *   ④ 留下的**不计入侦探档案**——不进 messages，不拆词、不提线索、不参与推理。
 * 全部跑在临时目录里，绝不碰真档案。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const DIR = path.join(os.tmpdir(), 'sherlot-keep-test-' + Date.now().toString(36));
process.env.SHERLOT_DATA = DIR;
fs.rmSync(DIR, { recursive: true, force: true });
fs.mkdirSync(DIR, { recursive: true });

const store = require('../lib/store');
const prompts = require('../lib/prompts');

let pass = 0, fail = 0;
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else {
    fail++;
    console.log('  ✗ ' + label + (extra !== undefined ? '   → ' + JSON.stringify(extra) : ''));
  }
}
function eq(label, got, want) {
  ok(label + '（' + JSON.stringify(got) + '）', JSON.stringify(got) === JSON.stringify(want), { got, want });
}

const stateFile = id => path.join(DIR, 'assistants', id, 'state.json');
const readState = id => JSON.parse(fs.readFileSync(stateFile(id), 'utf8'));

const APP = fs.readFileSync(path.join(__dirname, '..', 'public/js/app.js'), 'utf8');
const HTML = fs.readFileSync(path.join(__dirname, '..', 'public/index.html'), 'utf8');
const CSS = fs.readFileSync(path.join(__dirname, '..', 'public/css/style.css'), 'utf8');
const SERVER = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
const STORE = fs.readFileSync(path.join(__dirname, '..', 'lib/store.js'), 'utf8');

const A = store.createAssistant({ name: '甲助手', gender: 'male', style: 'pro', userName: '小王' });

/* ------------------------------------------------------------------ */
console.log('\n① 开一段旁路，聊三轮');
/* ------------------------------------------------------------------ */
let ids = [];
store.run(A.id, () => {
  const st = store.get();
  const n0 = st.messages.length;
  const s0 = st.stats.messages;
  const c0 = st.clues.length;

  store.setEphemeral(true);
  const u1 = store.addMessage({ role: 'user', content: '我问一句私事：最近在考虑换工作' });
  const a1 = store.addMessage({ role: 'sherlot', content: '这事儿不走账，你说。', engine: 'llm' });
  const u2 = store.addMessage({ role: 'user', content: '第二句：其实我拿到了一个 offer' });
  const a2 = store.addMessage({ role: 'sherlot', content: '恭喜。要不要先把两边列一下？', engine: 'llm' });
  const u3 = store.addMessage({ role: 'user', content: '第三句：但我怕家里人不同意' });
  const a3 = store.addMessage({ role: 'sherlot', content: '那就先想清楚你怕的是什么。', engine: 'llm' });
  ids = [u1, a1, u2, a2, u3, a3].map(m => m.id);

  eq('旁路里攒了六句', store.ephMessages().length, 6);
  eq('档案消息没动', st.messages.length, n0);
  eq('计数没动', st.stats.messages, s0);
  eq('线索没动', st.clues.length, c0);
  eq('还没留下什么', store.keptOf().length, 0);
});

/* ------------------------------------------------------------------ */
console.log('\n② 说「留」：只留点中的那几段');
/* ------------------------------------------------------------------ */
store.run(A.id, () => {
  const st = store.get();
  const n0 = st.messages.length;
  // 只留第二轮（u2、a2）
  const info = store.setEphemeral(false, { keep: [ids[2], ids[3]] });
  eq('关掉了', info.on, false);
  eq('旁路内存清空', store.ephMessages().length, 0);
  eq('留下两句', store.keptOf().length, 2);
  eq('留下的顺序和原话一致', store.keptOf().map(m => m.content).join('|'),
    '第二句：其实我拿到了一个 offer|恭喜。要不要先把两边列一下？');
  eq('留下的角色也对', store.keptOf().map(m => m.role).join(','), 'user,sherlot');
  ok('都带 kept 标记', store.keptOf().every(m => m.kept === true));
  ok('没有 eph 标记了（那不是旁路里的话了）', store.keptOf().every(m => !m.eph));
  ok('有新 id，不和旧消息撞', store.keptOf().every(m => !ids.includes(m.id)));

  // 关键：真的没进档案
  eq('档案 messages 一条没多', st.messages.length, n0);
  ok('档案消息里搜不到留下的内容',
    !(st.messages || []).some(m => /offer|家里人不同意/.test(m.content)));
  eq('线索还是零条', st.clues.length, 0);
});

/* ------------------------------------------------------------------ */
console.log('\n③ 它得出现在主对话里：刷新、重启都还在');
/* ------------------------------------------------------------------ */
{
  const raw = readState(A.id);
  eq('state.json 里存着 kept', Array.isArray(raw.kept) && raw.kept.length, 2);
  eq('state.json 的 messages 仍是空的', raw.messages.length, 0);
  ok('落盘的是那两句', /offer/.test(JSON.stringify(raw.kept)));

  // 冷启动：另一个进程读同一份数据
  const { execFileSync } = require('child_process');
  const out = execFileSync(process.execPath, ['-e', `
    const store = require('./lib/store');
    const s = store.run('${A.id}', () => store.publicState());
    console.log(JSON.stringify({ kept: s.kept.length, msgs: s.messages.length, eph: s.ephemeral.messages.length,
      text: s.kept.map(m => m.content).join('|') }));
    store.dispose();
  `], { cwd: path.join(__dirname, '..'), env: Object.assign({}, process.env, { SHERLOT_DATA: DIR }), encoding: 'utf8' });
  const cold = JSON.parse(out.trim().split('\n').pop());
  eq('重启后 kept 还在', cold.kept, 2);
  eq('重启后档案消息还是空的', cold.msgs, 0);
  eq('重启后旁路里没有残留', cold.eph, 0);
  ok('重启后内容对得上', /offer/.test(cold.text), cold.text);
}

/* ------------------------------------------------------------------ */
console.log('\n④ 留下的东西不算档案：推理读不到它');
/* ------------------------------------------------------------------ */
store.run(A.id, () => {
  const st = store.get();
  const vis = store.visibleMessages();
  eq('推理用的那份里没有它', vis.length, 0);
  ok('profiles 也不会把它当旧事',
    !JSON.stringify(prompts.buildSystem(st, {})).includes('offer'));

  // 留下的那段不占档案条数：新建一句正常对话，计数只 +1
  store.addMessage({ role: 'user', content: '这条要记账：明天九点交报告' });
  eq('档案只多了这一句', store.get().messages.length, 1);
  eq('计数只 +1', store.get().stats.messages, 1);
  eq('kept 没被挤掉', store.keptOf().length, 2);
});

/* ------------------------------------------------------------------ */
console.log('\n⑤ 说「否」：全销毁，一个字节都不写');
/* ------------------------------------------------------------------ */
store.run(A.id, () => {
  store.setEphemeral(true);
  store.addMessage({ role: 'user', content: '这一句谁也别留' });
  store.addMessage({ role: 'sherlot', content: '好。', engine: 'llm' });
  store.flush();
  const before = fs.readFileSync(stateFile(A.id), 'utf8');

  const info = store.setEphemeral(false);
  eq('关掉了', info.on, false);
  eq('旁路清空', store.ephMessages().length, 0);
  eq('kept 没变（旧的还在，新的一句没加）', store.keptOf().length, 2);
  ok('档案文件一个字节都没变', fs.readFileSync(stateFile(A.id), 'utf8') === before);

  // 传空数组也等于全烧
  store.setEphemeral(true);
  store.addMessage({ role: 'user', content: '再来一句' });
  store.setEphemeral(false, { keep: [] });
  eq('空数组不留东西', store.keptOf().length, 2);
});

/* ------------------------------------------------------------------ */
console.log('\n⑥ 边界：挑不存在的、挑脏值、挑重复');
/* ------------------------------------------------------------------ */
store.run(A.id, () => {
  store.setEphemeral(true);
  const m1 = store.addMessage({ role: 'user', content: 'A 句' });
  const m2 = store.addMessage({ role: 'user', content: 'B 句' });
  const base = store.keptOf().length;

  eq('全是不存在的 id → 一条不留', store.setEphemeral(false, { keep: ['nope', 123, null] }).count, 0);
  eq('kept 没被脏值撑大', store.keptOf().length, base);

  store.setEphemeral(true);
  const n1 = store.addMessage({ role: 'user', content: 'C 句' });
  const n2 = store.addMessage({ role: 'user', content: 'D 句' });
  // 重复传同一个 id 只能算一条
  store.setEphemeral(false, { keep: [n1.id, n1.id, n1.id] });
  eq('重复的只留一条', store.keptOf().filter(m => m.content === 'C 句').length, 1);
  eq('没点的那条没了', store.keptOf().filter(m => m.content === 'D 句').length, 0);
  void m1; void m2; void n2;
});

/* ------------------------------------------------------------------ */
console.log('\n⑦ 留下的只带话：附件、成果、卡片都不跟过来');
/* ------------------------------------------------------------------ */
store.run(A.id, () => {
  const base = store.keptOf().length;
  store.setEphemeral(true);
  const f = store.addFile({ name: '私下拍的图.png', bytes: 1200, kind: 'image' });
  const d = store.addDoc({ kind: 'word', name: '旁路里做的.docx', path: 'C:/tmp/x.docx', bytes: 900 });
  const m = store.addMessage({
    role: 'sherlot', content: '文件在这儿',
    docs: [d], payload: { kind: 'doc', name: 'x.docx' }, safety: true
  });
  store.addMessage({ role: 'user', content: '看见了', fileId: f.id });
  store.setEphemeral(false, { keep: store.ephMessages().map(x => x.id) });

  const got = store.keptOf().slice(base);
  eq('两句都留下了', got.length, 2);
  ok('附件引用清掉了', got.every(x => x.fileId == null));
  ok('成果引用清掉了', got.every(x => !x.docs || x.docs.length === 0));
  ok('结构化卡片不跟过来', got.every(x => x.payload === null));
  ok('危机提示这种保命的标记留着', got.some(x => x.safety === true));
});

/* ------------------------------------------------------------------ */
console.log('\n⑧ 条数有上限：它不是第二个档案');
/* ------------------------------------------------------------------ */
store.run(A.id, () => {
  store.get().kept = [];
  // 一次旁路最多攒 60 句，所以用三次攒到 140，看它会不会掐
  const round = (tag, n) => {
    store.setEphemeral(true);
    for (let i = 0; i < n; i++) store.addMessage({ role: 'user', content: tag + i });
    store.setEphemeral(false, { keep: store.ephMessages().map(m => m.id) });
  };
  round('X', 60);
  eq('先攒 60', store.keptOf().length, 60);
  round('Y', 60);
  eq('两次刚好 120', store.keptOf().length, 120);
  round('Z', 20);
  eq('超过 120 就掐到 120', store.keptOf().length, 120);
  eq('丢的是最前面那几条', store.keptOf()[0].content, 'X20');
  eq('最后一条留着', store.keptOf()[119].content, 'Z19');
});

/* ------------------------------------------------------------------ */
console.log('\n⑨ 清空对话时，留下的也一起清');
/* ------------------------------------------------------------------ */
store.run(A.id, () => {
  ok('清之前有东西', store.keptOf().length > 0);
  store.clearMessages();
  eq('kept 清空', store.keptOf().length, 0);
  eq('落盘也是空的', readState(A.id).kept.length, 0);
});

/* ------------------------------------------------------------------ */
console.log('\n⑩ 前端：先问，再挑，最后才关');
/* ------------------------------------------------------------------ */
{
  ok('关旁路不再直接提交，先问一句',
    /if \(!want\) \{[\s\S]{0,200}openEphLeave\(\)/.test(APP));
  ok('一句没说过就不打扰，直接关',
    /closeEphNow\(\[\]\)/.test(APP));
  ok('有「先不关」这条退路', APP.includes('id="ephStay"') && APP.includes("stay.onclick = () => closeEphLeave()"));
  ok('有「全部销毁」', APP.includes('id="ephDrop"') && /ephDrop[\s\S]{0,80}closeEphNow\(\[\]\)/.test(APP));
  ok('有「挑几条留下」', APP.includes('id="ephPickGo"'));
  ok('有全选与取消全选', APP.includes('id="ephAllSel"') && APP.includes('id="ephNoSel"'));
  ok('全选真的全选', /function setAllEphPicks[\s\S]{0,300}for \(let i = 0; i < total; i\+\+\) EPH_LEAVE\.pick\.add\(i\)/.test(APP));
  ok('取消全选真的清空', /function setAllEphPicks\(v\)[\s\S]{0,200}EPH_LEAVE\.pick = new Set\(\)/.test(APP));
  ok('两个快捷键都在挑人身上', /setAllEphPicks\(true\)/.test(APP) && /setAllEphPicks\(false\)/.test(APP));
  ok('一问一答算一段', /function ephRounds[\s\S]{0,300}m\.role === 'user' \|\| !last/.test(APP));
  ok('提交时只把选中的 id 送出去', /EPH_LEAVE\.pick\.has\(i\)[\s\S]{0,80}ids\.push\(m\.id\)/.test(APP));
  ok('一段没选就不让点确定', /go\.disabled = !sel/.test(APP));
  ok('Esc 等于先不关', /Escape[\s\S]{0,200}closeEphLeave\(\)/.test(APP));
  ok('点空白也是先不关', /if \(e\.target === layer\) closeEphLeave\(\)/.test(APP));
}

/* ------------------------------------------------------------------ */
console.log('\n⑪ 对话里分得清三种话：档案 / 旁路留下 / 旁路中');
/* ------------------------------------------------------------------ */
{
  ok('三种消息各有各的类名',
    /m\.eph \? ' eph' : ''/.test(APP) && /m\.kept \? ' kept' : ''/.test(APP));
  ok('合并显示按时间排（留下的那段要夹在中间，不是甩在末尾）',
    /function feedMsgs[\s\S]{0,700}\.sort\(\(a, b\) => \(t\(a\.m\) - t\(b\.m\)\)/.test(APP));
  ok('旧档案没有 kept 也不炸', /const kept = \(S\.state && S\.state\.kept\) \|\| \[\]/.test(APP));
  ok('留下的气泡有专门的标记', /\.kept-tag\{/.test(CSS) && APP.includes("tag.className = 'kept-tag'")
    && APP.includes('旁路留下 · 不进档案'));
  ok('和「未归档」的琥珀角标分得开（一个挂气泡上方，一个还留在角上）',
    /\.msg\.eph \.bubble::after/.test(CSS)
    && /\.msg\.kept \.bubble\{/.test(CSS)
    && !/\.msg\.kept \.bubble::after/.test(CSS));
  ok('留下的气泡是虚线，不假装成档案', /border-style:dashed;border-color:rgba\(var\(--accent-rgb\),\.24\)/.test(CSS));
  ok('选择界面有条目样式', /\.eph-round\b/.test(CSS) && /\.eph-round\.on/.test(CSS));
  ok('选择界面能滚，不把按钮挤出去', /\.eph-list\{[\s\S]{0,160}overflow-y:auto/.test(CSS));
  ok('窄屏也放得下', /@media \(max-width:560px\)\{[\s\S]{0,160}\.eph-leave\.is-pick/.test(CSS));
  ok('HTML 里留了这层弹窗', /id="ephLayer"/.test(HTML));
}

/* ------------------------------------------------------------------ */
console.log('\n⑫ 服务端接线');
/* ------------------------------------------------------------------ */
{
  ok('接口收 keep', /const keep = Array\.isArray\(body\.keep\)/.test(SERVER));
  ok('只认数组，别的形状当没给', /Array\.isArray\(body\.keep\) \? body\.keep\.map\(String\)\.slice\(0, 400\) : null/.test(SERVER));
  ok('keep 一路传到 store', /store\.setEphemeral\(!!body\.on, \{ clear: !!body\.clear, keep \}\)/.test(SERVER));
  ok('store 里只有数组才触发保留', /if \(opts && Array\.isArray\(opts\.keep\)\) keepMessages\(opts\.keep\)/.test(STORE));
  ok('保留时立刻落盘，不等节流', /keepMessages[\s\S]{0,1400}flush\(\);/.test(STORE));
  ok('publicState 把 kept 传出去', /kept: keptOf\(\),/.test(STORE));
  ok('老档案读进来补空数组', /kept: Array\.isArray\(raw\.kept\) \? raw\.kept\.slice\(-KEPT_MAX\) : \[\]/.test(STORE));
}

/* ------------------------------------------------------------------ */
try { store.flush(); } catch (_) { }
try { store.dispose(); } catch (_) { }
try { fs.rmSync(DIR, { recursive: true, force: true }); } catch (_) { }

console.log('\n退出旁路留不留：' + pass + ' 项通过' + (fail ? '，' + fail + ' 项失败' : '，全部通过'));
process.exit(fail ? 1 : 0);
