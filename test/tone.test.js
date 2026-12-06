'use strict';
/**
 * 说话的口气：生活 / 健康 / 社交放软，其余类别一个字不动
 *
 * 要钉住的是：
 *   ① kind.toneOf：三类放软；带沉重事（葬礼、手术）的放平稳；有一条不在三类里就不动
 *   ② 本地模板（offline.reminderLine / ddl 期限句）：三类换口气，其余四类逐字同旧
 *   ③ 他改过类别（catHints）后，口气跟着新类别走
 *   ④ 模型提示词里带上口气行；不带口气时提示词和以前一样；缓存不串
 *   ⑤ 推送"临期"那条：三类放软，其余不动
 *   ⑥ 危机/情绪命中时不叠口气（server.catToneOf 的约定在这里用 kind 层验证不了，
 *     所以只验 persona.catToneNote(null) 为空）
 */
const llm = require('../lib/llm');
const kind = require('../lib/kind');
const persona = require('../lib/persona');
const offline = require('../lib/offline');
const wording = require('../lib/wording');
const push = require('../lib/push');

let pass = 0, fail = 0;
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else { fail++; console.log('  ✗ ' + label + (extra !== undefined ? '  → ' + JSON.stringify(extra) : '')); }
}
function eq(label, got, want) {
  ok(label + '（' + JSON.stringify(got) + '）', got === want, { got, want });
}

const NOW = new Date('2026-11-24T10:00:00+08:00');
const mk = (title, extra) => Object.assign({
  title, dueAt: '2026-11-28T09:00:00+08:00', repeat: 'none', deliverableHint: ''
}, extra || {});
const line = (title, st, extra) => {
  const r = offline.mkReminder(title, new Date('2026-11-28T09:00:00+08:00'));
  Object.assign(r, extra || {});
  return offline.reminderLine(r, new Date(r.dueAt), NOW, false, false, st);
};

/* ------------------------------------------------------------------ */
console.log('\n① 判定：三类放软，其余不动');
{
  eq('爬山（健康）→ soft', kind.toneOf(['去爬山']), 'soft');
  eq('取快递（生活）→ soft', kind.toneOf(['取快递']), 'soft');
  eq('跟朋友聚餐（社交）→ soft', kind.toneOf(['跟朋友聚餐']), 'soft');
  eq('开会（工作）→ null', kind.toneOf(['开会']), null);
  eq('交房租（财务）→ null', kind.toneOf(['交房租']), null);
  eq('复习高数（学习）→ null', kind.toneOf(['复习高数']), null);
  eq('认不出的（其他）→ null', kind.toneOf(['随便想想']), null);
  eq('空列表 → null', kind.toneOf([]), null);
  eq('不是数组 → null', kind.toneOf(undefined), null);

  // 沉重的事：放平稳，不是放轻快
  eq('探病 → steady', kind.toneOf(['探病']), 'steady');
  eq('参加葬礼 → steady', kind.toneOf(['参加葬礼']), 'steady');
  eq('去扫墓 → steady', kind.toneOf(['去扫墓']), 'steady');
  eq('做手术 → steady', kind.toneOf(['做手术']), 'steady');
  eq('办住院 → steady', kind.toneOf(['办住院']), 'steady');
  eq('普通体检不算沉重', kind.toneOf(['去体检']), 'soft');

  // 一句话里几件事：全在三类才放软；沉重的一件带着整批放平稳
  eq('体检 + 聚餐：都在三类 → soft', kind.toneOf(['去体检', '跟朋友聚餐']), 'soft');
  eq('体检 + 交报告：有一条是工作 → null', kind.toneOf(['去体检', '开会']), null);
  eq('聚餐 + 葬礼：整批放平稳', kind.toneOf(['跟朋友聚餐', '参加葬礼']), 'steady');

  // 对象带 cat 就用 cat（他手改过的），没有才按标题算
  eq('带 cat=work 的"爬山"按他定的算 → null', kind.toneOf([{ title: '去爬山', cat: 'work' }]), null);
  eq('带 cat=life 的"开会"按他定的算 → soft', kind.toneOf([{ title: '开会', cat: 'life' }]), 'soft');
  eq('cat 是脏值就回头按标题算', kind.toneOf([{ title: '取快递', cat: '乱写' }]), 'soft');
}

/* ------------------------------------------------------------------ */
console.log('\n② 本地模板：三类换口气，其余四类逐字同旧');
{
  // 其余类别：必须和改之前一模一样
  const w = line('开会');
  ok('工作仍是"记下了："开头', w.startsWith('记下了：'), w);
  ok('工作的整句没变', /^记下了：11\/28 周六 09:00 · 开会。/.test(w), w);
  ok('财务仍是旧样子', line('交房租').startsWith('记下了：11/28 周六 09:00 · 交房租。'), line('交房租'));
  ok('学习仍是旧样子', line('复习高数').startsWith('记下了：11/28 周六 09:00 · 复习高数。'), line('复习高数'));

  // 三类：不再是回执腔
  const a = line('去爬山');
  ok('健康不再以"记下了："开头', !a.startsWith('记下了'), a);
  ok('健康仍把日期钟点说准', /11\/28 周六 09:00/.test(a), a);
  ok('健康仍带事项名', a.includes('去爬山'), a);
  ok('健康的句子照旧挂着交付物那句', /到点我把/.test(a), a);

  const b = line('取快递');
  ok('生活不再以"记下了："开头', !b.startsWith('记下了'), b);
  const c = line('跟朋友聚餐');
  ok('社交不再以"记下了："开头', !c.startsWith('记下了'), c);

  // 沉重的事：话少、平稳、不摆交付物、不带"行，"
  const d = line('参加葬礼');
  ok('葬礼不带"行，"这种轻快开头', !d.startsWith('行'), d);
  ok('葬礼不摆交付物', !/到点我把/.test(d), d);
  ok('葬礼仍说准日期钟点', /11\/28 周六 09:00/.test(d), d);
  ok('葬礼只说会提你', /我提你一声/.test(d), d);
  ok('葬礼没有感叹号', !/[！!]/.test(d), d);

  // 一段事 / 期限 / 旁路：这三种也要对
  const span = offline.mkReminder('去爬山', new Date('2026-11-28T09:00:00+08:00'), new Date('2026-11-30T09:00:00+08:00'));
  span.clocked = true;
  const s = offline.reminderLine(span, new Date(span.dueAt), NOW, false, false);
  ok('一段事（健康）也放软', !s.startsWith('记下了'), s);
  ok('一段事仍说"共 3 天"', /共 3 天/.test(s), s);

  const dl = line('去体检', null, { allDay: true, deadline: '下周一之前' });
  ok('期限（健康）放软', !dl.startsWith('记下了'), dl);
  ok('期限仍说"全天"', /全天/.test(dl), dl);
  ok('期限仍说"晚上八点"', /晚上八点/.test(dl), dl);

  // 旁路：本子合着，三类也不改（旁路那句有别的要紧话）
  const eph = offline.reminderLine(offline.mkReminder('去爬山', new Date('2026-11-28T09:00:00+08:00')),
    new Date('2026-11-28T09:00:00+08:00'), NOW, true);
  ok('旁路不动', eph.startsWith('听见了：'), eph);

  // 同一句里的第二件事（compact）：简短，同样不念"记下了"
  const r2 = offline.mkReminder('跟朋友聚餐', new Date('2026-11-28T19:00:00+08:00'));
  const compact = offline.reminderLine(r2, new Date(r2.dueAt), NOW, false, true);
  ok('第二件（社交，compact）放软', !compact.startsWith('记下了'), compact);
  const compactWork = offline.reminderLine(offline.mkReminder('开会', new Date('2026-11-28T19:00:00+08:00')),
    new Date('2026-11-28T19:00:00+08:00'), NOW, false, true);
  ok('第二件（工作，compact）仍是旧样子', compactWork.startsWith('记下了：'), compactWork);

  // 调用方整批判好再传：一件工作 + 一件聚餐 → 都不放软
  const tn = kind.toneOf([{ title: '开会' }, { title: '跟朋友聚餐' }]);
  eq('整批判：工作 + 社交 → null', tn, null);
  const mixed = offline.reminderLine(r2, new Date(r2.dueAt), NOW, false, true, null, tn);
  ok('整批判为 null 时，聚餐那条也念旧样子', mixed.startsWith('记下了：'), mixed);
}

/* ------------------------------------------------------------------ */
console.log('\n③ 他改过类别，口气跟着走');
{
  const st = { clues: [], catHints: [{ key: '爬山', cat: 'work', at: null }] };
  const a = line('去爬山', st);
  ok('他把"爬山"改成工作后，句子回到旧样子', a.startsWith('记下了：'), a);
  const st2 = { clues: [], catHints: [{ key: '开会', cat: 'social', at: null }] };
  const b = line('开会', st2);
  ok('他把"开会"改成社交后，句子放软', !b.startsWith('记下了'), b);
}

/* ------------------------------------------------------------------ */
console.log('\n④ 期限追问的回答（ddl 那一句）');
{
  const dlHit = require('../lib/ddl').detect('下周一之前', NOW);
  ok('detect 认得出期限', !!dlHit, dlHit);
  if (dlHit) {
    // 默认：和以前逐字一致
    const old = require('../lib/ddl').line(dlHit, '交房租', NOW);
    ok('不传 head：仍是"记下了：…"', old.startsWith('记下了：'), old);
    // 经 resolvePending 走一遍：健康类放软，财务类不动
    const p1 = { need: 'clock', title: '去体检', src: '下周一之前去体检', askedAt: NOW.toISOString(), dueAt: NOW.toISOString() };
    const r1 = offline.resolvePending(p1, '下周一之前', NOW, { clues: [], catHints: [] });
    ok('健康的期限回答放软', r1 && r1.line && !r1.line.startsWith('记下了'), r1 && r1.line);
    ok('仍带"晚上八点"', r1 && /晚上八点/.test(r1.line), r1 && r1.line);
    const p2 = { need: 'clock', title: '交房租', src: '下周一之前交房租', askedAt: NOW.toISOString(), dueAt: NOW.toISOString() };
    const r2 = offline.resolvePending(p2, '下周一之前', NOW, { clues: [], catHints: [] });
    ok('财务的期限回答仍是旧样子', r2 && r2.line && r2.line.startsWith('记下了：'), r2 && r2.line);
  }
}

/* ------------------------------------------------------------------ */
console.log('\n⑤ 模型提示词 + 缓存');
{
  const ST = { persona: { name: '夏洛特', gender: 'female', style: 'concise', userName: '' } };
  const LINE = '记下了：11/28 周六 09:00 · 去爬山。';

  eq('没有口气：口气提示为空串', persona.catToneNote(null), '');
  eq('未知口气：口气提示为空串', persona.catToneNote('乱写'), '');
  ok('soft 有提示', persona.catToneNote('soft').length > 20, persona.catToneNote('soft'));
  ok('steady 有提示', persona.catToneNote('steady').length > 20, persona.catToneNote('steady'));
  ok('steady 提示里写了不开玩笑', /不开玩笑/.test(persona.catToneNote('steady')));
  ok('soft 提示仍要求日期钟点说准', /说准/.test(persona.catToneNote('soft')));

  const base = wording.prompt(LINE, ST, {});
  const soft = wording.prompt(LINE, ST, { tone: 'soft' });
  const steady = wording.prompt(LINE, ST, { tone: 'steady' });
  ok('带 soft：提示词里多了口气行', soft.includes(persona.catToneNote('soft')));
  ok('带 steady：提示词里多了口气行', steady.includes(persona.catToneNote('steady')));
  ok('不带口气：提示词不含任何口气行', !base.includes('私人生活') && !base.includes('比较重'));
  ok('口气行不替换原有"语气按你那一档来"', soft.includes('语气按你那一档来'));
  ok('soft 与 base 只差那一行', soft.replace(persona.catToneNote('soft'), '').length <= base.length + 4);

  // 缓存：同一句、不同口气，不能拿同一份
  const realChat = llm.chat, realAvail = llm.available;
  llm.available = () => true;
  let calls = 0;
  llm.chat = async () => { calls++; return calls === 1 ? '行，周六早上九点，爬山。到点我提你。' : '周六九点爬山，我记着，到时候叫你。'; };
  wording.reset();
  (async () => {
    const x = await wording.say(LINE, ST, { about: '周六去爬山', tone: 'soft' });
    const y = await wording.say(LINE, ST, { about: '周六去爬山', tone: null });
    ok('同句不同口气：各问各的，不串缓存', calls === 2 && x !== y, { calls, x, y });
    const z = await wording.say(LINE, ST, { about: '周六去爬山', tone: 'soft' });
    ok('同句同口气：命中缓存，不重复问', calls === 2 && z === x, { calls, z, x });

    // 口气行没有放宽事实校验：模型把钟点改了照样被拦下
    llm.chat = async () => '行，周六十点爬山。';
    wording.reset();
    const bad = await wording.say(LINE, ST, { about: '周六去爬山', tone: 'soft' });
    ok('放软后模型改了钟点：仍退回原句', bad === LINE, bad);

    llm.chat = realChat; llm.available = realAvail;
    done();
  })();
}

/* ------------------------------------------------------------------ */
function pushOf(title, extra, ahead) {
  // 提醒时刻（到点前 lead 分钟）要落在"现在之后 45 分钟内"才会推；ahead 是事项离现在多远
  const due = new Date(NOW.getTime() + (ahead || 30) * 60000);
  const state = {
    reminders: [Object.assign({ id: 'r1', title, dueAt: due.toISOString(), leadMinutes: 0, done: false }, extra || {})],
    clues: [], catHints: [], pushLog: {}, pushes: [], messages: []
  };
  const list = push.evaluate(state, NOW);
  return list.find(p => p.kind === 'due');
}

function done() {
  console.log('\n⑥ 推送：临期那条');
  {
    const w = pushOf('开会');
    ok('工作：仍是"到点"旧话', w && /到点/.test(w.body), w && w.body);
    const a = pushOf('去爬山');
    ok('健康：不再说"到点"', a && !/到点/.test(a.body), a && a.body);
    ok('健康：仍说准钟点', a && /\d\d:\d\d/.test(a.body), a && a.body);
    const b = pushOf('取快递', { allDay: true, deadline: '下周一之前' });
    ok('生活期限：不再说"今天就到期了"', b && !/到期/.test(b.body), b && b.body);
    const c = pushOf('参加葬礼');
    ok('葬礼：只说钟点，不带别的', c && /^\d\d:\d\d了。$/.test(c.body), c && c.body);
    const d = pushOf('交房租', { allDay: true, deadline: '下周一之前' });
    ok('财务期限：仍是旧话', d && /今天就到期了/.test(d.body), d && d.body);
    const e = pushOf('去爬山', { leadMinutes: 60 }, 90);
    ok('带提前量：仍说提前多久', e && /提前 1 小时/.test(e.body) && /先跟你说一声/.test(e.body), e && e.body);
  }

  console.log('\n' + (fail ? '✗' : '✓') + ' 口气：' + pass + ' 项通过，' + fail + ' 项失败');
  process.exit(fail ? 1 : 0);
}
