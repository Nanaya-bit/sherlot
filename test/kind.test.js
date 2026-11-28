'use strict';
/**
 * 日程分类
 *
 * 盯的是这件事：日程堆在一起，光看标题分不出公事私事。
 * 现在每条都归一个类（工作/学习/生活/健康/社交/财务/其他），界面上按类别上色。
 *
 * 规矩：
 *   1. 每一类都认得出来，颜色同一份来源（lib/kind.js），前后端不各写一套；
 *   2. 「报告」「组会」看人：学生在读算学习，否则算工作；
 *   3. 钱的词最优先（"交房租"不能被"交"字带进生活）；
 *   4. 认不出就进"其他"，不猜；
 *   5. 改名会重算，但他自己选过的类别，改名也不动。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = path.join(os.tmpdir(), 'sherlot-kind-' + process.pid);
fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP, { recursive: true });
process.env.SHERLOT_DATA = TMP;

const store = require('../lib/store');
const kind = require('../lib/kind');

let pass = 0, fail = 0;
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else { fail++; console.log('  ✗ ' + label + (extra !== undefined ? '  → ' + JSON.stringify(extra) : '')); }
}
function eq(label, got, want) {
  ok(label + '（' + JSON.stringify(got) + '）', got === want, { got, want });
}
const label = id => kind.info(id).label;

const NOW = new Date('2026-11-24T10:00:00+08:00');
const STUDENT = [{ dim: 'identity', title: '研究生在读' }];
const WORKER = [{ dim: 'identity', title: '互联网公司产品经理' }];

/* ------------------------------------------------------------------ */
console.log('\n① 七类都认得出来');
{
  const yes = {
    work: ['周一下午三点开会', '项目评审', '客户对接', '年终述职', '面试'],
    study: ['复习高数', '写论文', '上课', '期末考', '背单词'],
    life: ['取快递', '买菜', '搬家', '订机票', '去超市'],
    health: ['体检', '洗牙', '复诊', '打疫苗', '夜跑'],
    social: ['跟朋友聚餐', '同事生日', '团建', '参加婚礼', '同学会'],
    money: ['交房租', '还信用卡', '报销差旅', '交水电费', '发工资']
  };
  for (const id of Object.keys(yes)) {
    for (const t of yes[id]) eq('「' + t + '」→ ' + label(id), kind.guess(t), id);
  }
  // 颜色和名字不能两处各写一套
  const ids = kind.CATS.map(c => c.id);
  eq('七个类别不多不少', ids.length, 7);
  eq('id 不重复', new Set(ids).size, 7);
  const hexes = kind.CATS.map(c => c.hex);
  eq('颜色不重复', new Set(hexes).size, 7);
  ok('每个都有中文名', kind.CATS.every(c => c.label && c.label.length <= 3));
  ok('每个颜色都是 #rrggbb', kind.CATS.every(c => /^#[0-9a-f]{6}$/i.test(c.hex)));
  ok('每个都带 rgb 分量（给 rgba 用）', kind.CATS.every(c => /^\d{1,3},\d{1,3},\d{1,3}$/.test(c.rgb)));
  ok('最后一个是"其他"兜底', ids[ids.length - 1] === 'other');
}

/* ------------------------------------------------------------------ */
console.log('\n② 同一个词，看人');
{
  eq('学生说组会 → 学习', kind.guess('周一下午三点组会', { clues: STUDENT }), 'study');
  eq('上班的说组会 → 工作', kind.guess('周一下午三点组会', { clues: WORKER }), 'work');
  eq('学生说交报告 → 学习', kind.guess('交开题报告', { clues: STUDENT }), 'study');
  eq('上班的说交报告 → 工作', kind.guess('交周报报告', { clues: WORKER }), 'work');
  eq('答辩永远是学业', kind.guess('论文答辩'), 'study');
  ok('档案空着不算学生', kind.isStudent([]) === false);
  ok('线索栏对不上不算学生', kind.isStudent([{ dim: 'interest', title: '学生时代爱打球' }]) === false);
  ok('看得出读研', kind.isStudent([{ dim: 'identity', title: '在读研二' }]) === true);
  ok('看得出本科', kind.isStudent([{ dim: 'identity', title: '某高校本科生' }]) === true);
}

/* ------------------------------------------------------------------ */
console.log('\n③ 钱和身体排在最前面');
{
  eq('"交房租"是财务，不是生活', kind.guess('交房租'), 'money');
  eq('"交学费"是财务，不是学习', kind.guess('交学费'), 'money');
  eq('"体检报告"是健康，不是工作', kind.guess('拿体检报告'), 'health');
  eq('"牙科复诊"是健康', kind.guess('牙科复诊'), 'health');
  eq('"健身餐"仍是健康', kind.guess('健身'), 'health');
  eq('"交水电"是财务', kind.guess('交水电'), 'money');
  eq('"跟客户吃饭"是工作（客户在前）', kind.guess('跟客户吃饭'), 'work');
  eq('"同学聚会"是社交', kind.guess('同学聚会'), 'social');
}

/* ------------------------------------------------------------------ */
console.log('\n④ 认不出就说认不出');
{
  eq('空标题 → 其他', kind.guess(''), 'other');
  eq('null → 其他', kind.guess(null), 'other');
  eq('只有空格 → 其他', kind.guess('   '), 'other');
  eq('一句闲话 → 其他', kind.guess('啊啊啊'), 'other');
  eq('认不出的值回落 other', kind.normalize('随便写的'), 'other');
  eq('空值回落 other', kind.normalize(''), 'other');
  eq('认得出的原样返回', kind.normalize('money'), 'money');
  eq('大小写不认（id 是固定的）', kind.normalize('MONEY'), 'other');
  const info = kind.info('health');
  ok('info 给得出名字和颜色', info.label === '健康' && info.hex === '#f2706f', info);
  ok('info 认不出也给"其他"', kind.info('xxx').id === 'other');
}

/* ------------------------------------------------------------------ */
console.log('\n⑤ 落库：新建就带类别');
{
  const a = store.addReminder({ title: '交房租', dueAt: '2026-11-30T10:00:00+08:00', source: 'manual' });
  eq('新日程直接带 cat', a.cat, 'money');
  const b = store.addReminder({ title: '周会', dueAt: '2026-11-27T10:00:00+08:00', source: 'manual' });
  eq('另一条归工作', b.cat, 'work');
  const c = store.addReminder({ title: '体检', dueAt: '2026-11-28T10:00:00+08:00', source: 'manual' });
  eq('第三条归健康', c.cat, 'health');
  ok('落盘里也有 cat', JSON.stringify(store.publicState().reminders).includes('"cat"'));
}

/* ------------------------------------------------------------------ */
console.log('\n⑥ 改名会重算，他选过的不会');
{
  const r = store.addReminder({ title: '交房租', dueAt: '2026-12-05T10:00:00+08:00', source: 'manual' });
  eq('先是财务', r.cat, 'money');
  store.updateReminder(r.id, { title: '陪妈妈体检' });
  eq('改名后按新标题重算', store.get().reminders.find(x => x.id === r.id).cat, 'health');

  const m = store.addReminder({ title: '开会', dueAt: '2026-12-06T10:00:00+08:00', source: 'manual' });
  eq('先是工作', m.cat, 'work');
  store.updateReminder(m.id, { cat: 'social' });
  eq('手动改成社交', store.get().reminders.find(x => x.id === m.id).cat, 'social');
  ok('记下"他定过"的标记', store.get().reminders.find(x => x.id === m.id).catFixed === true);
  store.updateReminder(m.id, { title: '开会聊方案' });
  eq('之后再改名也不动他选的', store.get().reminders.find(x => x.id === m.id).cat, 'social');

  store.updateReminder(m.id, { cat: '乱七八糟' });
  eq('乱传的值回落其他，不写脏数据', store.get().reminders.find(x => x.id === m.id).cat, 'other');
}

/* ------------------------------------------------------------------ */
console.log('\n⑦ 老档案补算：只补空的');
{
  const old = [
    { id: 'o1', title: '交房租', dueAt: '2026-11-30T10:00:00+08:00', done: false },
    { id: 'o2', title: '开会', dueAt: '2026-12-01T10:00:00+08:00', done: false, cat: 'social' },
    { id: 'o3', title: '体检', dueAt: '2026-12-02T10:00:00+08:00', done: false, cat: '不认识的' }
  ];
  kind.hydrate(old, []);
  eq('缺的补上', old[0].cat, 'money');
  eq('有的不动', old[1].cat, 'social');
  eq('坏值修好', old[2].cat, 'health');
  ok('空数组也安全', Array.isArray(kind.hydrate(undefined, [])) && kind.hydrate(undefined, []).length === 0);
  ok('夹着 null 也不炸', kind.hydrate([null, { title: '开会' }], [])[1].cat === 'work');
}

/* ------------------------------------------------------------------ */
console.log('\n⑧ 前后端同一份颜色');
{
  const st = store.publicState();
  ok('state 里带 cats', Array.isArray(st.cats) && st.cats.length === 7);
  ok('跟 lib/kind.js 一致', JSON.stringify(st.cats) === JSON.stringify(kind.CATS));
  ok('每条日程都有认得出的 cat', st.reminders.every(r => kind.BY_ID[r.cat]));
}

/* ------------------------------------------------------------------ */
console.log('\n⑨ 一大片真实说法：别动不动就"其他"');
{
  /*
   * 这一节盯的是"归得上却归不上"：有明确类别的事被丢进其他，
   * 他就得一条条手动改。下面这些说法都是日常会说的，一条都不该落空。
   */
  const T = {
    work: ['工作交接', '立项会', '写周报', '画原型', '联调', '代码审查', '竞品分析', '竞标',
      '月度经营会', '年度预算会', '跨部门沟通', '催进度', '排期会', '发版', '纪要', '验收测试',
      '给老板汇报', '客户拜访', '跟甲方谈合同', '面试', '加班'],
    study: ['文献综述', '数学建模竞赛', '中期检查', '英语角', '习题课', '开题报告', '第3章习题',
      '做卷子', '论文查重', '雅思口语', '复习高数', '背单词', '期末考'],
    life: ['换灯泡', '值机', '家长会', '换手机卡', '办居住证', '收房', '量房', '看房',
      '洗被子', '换床单', '扔掉旧家具', '接孩子放学', '换驾照', '大扫除', '订酒店',
      '寄行李', '打印材料', '倒垃圾', '给猫铲屎'],
    health: ['拿药', '拔智齿', '按摩', '心理咨询', '测血糖', '量血压', '配眼镜', '看皮肤科',
      '做核磁', '拍片', '打点滴', '抽血化验', '做胃镜'],
    social: ['探病', '参加葬礼', '满月酒', '见家长', '参加开业典礼', '老家亲戚来访', '团建',
      '打电话', '剧本杀', '暖房'],
    money: ['交党费', '续保', '交税', '开发票', '交停车费', '买基金', '交社保', '公积金',
      '交电费', '还借款', '交团费', '交罚款', '续会员费']
  };
  const missed = [];
  for (const id of Object.keys(T)) {
    for (const t of T[id]) {
      const got = kind.guess(t);
      if (got !== id) missed.push(t + '（应' + label(id) + '，实' + label(got) + '）');
    }
  }
  ok('这一批 ' + Object.values(T).reduce((s, a) => s + a.length, 0) + ' 条全归上类', missed.length === 0, missed.slice(0, 8));

  // 结构兜底：实词都没命中时，靠"…费""…会""某科"这些形状也能站住
  eq('"交物业服务费"靠动宾结构归财务', kind.guess('交物业服务费'), 'money');
  eq('"补水费"确实是钱', kind.guess('补一下水费'), 'money');
  eq('"牙科"是身体', kind.guess('牙科'), 'health');
  eq('"第 5 章"是功课', kind.guess('第 5 章'), 'study');
  eq('"周例会"是公事', kind.guess('周例会'), 'work');

  // 带孩子的事是家里的活，但钱和身体仍排在前面
  eq('带孩子上兴趣班 → 生活', kind.guess('带孩子上兴趣班'), 'life');
  eq('接孩子放学 → 生活', kind.guess('接孩子放学'), 'life');
  eq('给孩子交学费仍是财务', kind.guess('给孩子交学费'), 'money');
  eq('跟孩子他妈吃饭仍是社交', kind.guess('跟孩子他妈吃饭'), 'social');

  // 认不出的还是别瞎猜
  ['啊啊啊', '随便想想', '整理一下思路', '处理点私事', '看情况', '发个消息'].forEach(t => {
    eq('「' + t + '」仍归其他', kind.guess(t), 'other');
  });
}

/* ------------------------------------------------------------------ */
console.log('\n⑩ 改一次就学会，不用反复改');
{
  // 词表把它归成学习（"课"），他其实当健身课
  const a = store.addReminder({ title: '团课', dueAt: '2026-12-10T19:00:00+08:00', source: 'manual' });
  eq('一开始按词表归学习', a.cat, 'study');

  store.updateReminder(a.id, { cat: 'health' });
  const hs = store.get().catHints;
  ok('记下了这个说法', Array.isArray(hs) && hs.some(h => h.key === '团课' && h.cat === 'health'), hs);

  const b = store.addReminder({ title: '周三团课', dueAt: '2026-12-11T19:00:00+08:00', source: 'manual' });
  eq('下次同类直接归对', b.cat, 'health');
  const c = store.addReminder({ title: '团课私教', dueAt: '2026-12-12T19:00:00+08:00', source: 'manual' });
  eq('换个说法也认得出', c.cat, 'health');

  // 他单独定过的，不跟着连坐
  const keep = store.addReminder({ title: '开黑上线', dueAt: '2026-12-18T20:00:00+08:00', source: 'manual' });
  eq('"开黑上线"词表认得是工作', keep.cat, 'work');
  store.updateReminder(keep.id, { cat: 'work' });
  ok('标成他定过的', store.get().reminders.find(x => x.id === keep.id).catFixed === true);

  // 已经躺在那儿的同类也一起改对：他要的是"这一类都对"，不是一条条点
  const x1 = store.addReminder({ title: '周末开黑', dueAt: '2026-12-19T20:00:00+08:00', source: 'manual' });
  const x2 = store.addReminder({ title: '开黑', dueAt: '2026-12-21T20:00:00+08:00', source: 'manual' });
  eq('"周末开黑"词表认不出', x1.cat, 'other');
  eq('"开黑"词表也认不出', x2.cat, 'other');
  store.updateReminder(x2.id, { cat: 'social' });
  eq('同类的一起改对', store.get().reminders.find(x => x.id === x1.id).cat, 'social');
  eq('他自己那条也改了', store.get().reminders.find(x => x.id === x2.id).cat, 'social');
  eq('他定过的那条没被连坐', store.get().reminders.find(x => x.id === keep.id).cat, 'work');

  // 学的词只留"事本身"：日子、铺垫、量词、泛动词都不进词表
  eq('学到的是"团课"，不带日子', kind.keyOf('周三团课'), '团课');
  eq('不带"还有一节"', kind.keyOf('还有一节团课'), '团课');
  eq('不带"提醒我明天九点"', kind.keyOf('提醒我明天九点交房租'), '房租');
  eq('留着事情本身', kind.keyOf('交开题报告'), '开题报告');
  eq('"的"也去掉', kind.keyOf('周五下午两点的组会'), '组会');

  // 换个说法也是同一件事：说"还有团课"改的，说"上团课"的那条也跟着对
  const f1 = store.addReminder({ title: '喂鱼', dueAt: '2026-12-22T09:00:00+08:00', source: 'manual' });
  const f2 = store.addReminder({ title: '周五一早喂鱼', dueAt: '2026-12-23T09:00:00+08:00', source: 'manual' });
  eq('先都归其他', f1.cat, 'other');
  eq('另一条也是其他', f2.cat, 'other');
  store.updateReminder(f2.id, { cat: 'life' });
  eq('改了带日子的那条', store.get().reminders.find(x => x.id === f1.id).cat, 'life');
  eq('学到的词是"喂鱼"', store.get().catHints.some(h => h.key === '喂鱼' && h.cat === 'life'), true);

  // 记的是"事本身"，不把"交/写/去"这类泛动词记进去
  const d = store.addReminder({ title: '交党费', dueAt: '2026-12-13T10:00:00+08:00', source: 'manual' });
  store.updateReminder(d.id, { cat: 'work' });
  const key = (store.get().catHints.find(h => h.key === '党费') || {}).key;
  eq('学习用的词是"党费"，不是"交党费"', key, '党费');

  // 同一个词再改一次：以最近一次为准
  store.updateReminder(d.id, { cat: 'health' });
  eq('改两次就跟后一次', store.addReminder({ title: '代交党费', dueAt: '2026-12-14T10:00:00+08:00', source: 'manual' }).cat, 'health');
  eq('同一个词只留一条', store.get().catHints.filter(h => h.key === '党费').length, 1);

  // 改成"其他"不往词表里灌：那等于教它"以后都别猜"
  const e = store.addReminder({ title: '遛乌龟', dueAt: '2026-12-15T10:00:00+08:00', source: 'manual' });
  store.updateReminder(e.id, { cat: 'other' });
  ok('改成其他不记进词表', !store.get().catHints.some(h => h.key === '遛乌龟'), store.get().catHints);

  // 脏值进不来
  ok('坏 key / 坏类别被洗掉', kind.cleanHints([
    { key: 'x', cat: 'work' },
    { key: '开会', cat: '胡说' },
    { key: '开会', cat: 'other' },
    { key: '开会', cat: 'work' },
    null, { key: 123, cat: 'work' }
  ]).length === 1);
  ok('洗过的能直接用', kind.cleanHints([{ key: '开会', cat: 'work' }])[0].cat === 'work');

  // 读档时就用上学过的：老日程补算不该把"改过的"又改回去
  const old = [{ id: 'h1', title: '周三团课', dueAt: '2026-12-11T19:00:00+08:00' }];
  kind.hydrate(old, [], store.get().catHints);
  eq('补算时先看他改过的', old[0].cat, 'health');

  // 中文标签也认：别处给"工作"两个字，不该被打成其他
  eq('normalize 认中文名', kind.normalize('工作'), 'work');
  eq('normalize 认"财务"', kind.normalize('财务'), 'money');
  eq('还是不认乱写的', kind.normalize('随便写的'), 'other');

  // 别人给的类别只用来"补空"，不抢词表的权
  eq('模型给的类别补空', store.addReminder({ title: '啊啊啊', catGuess: 'social', dueAt: '2026-12-16T10:00:00+08:00', source: 'chat' }).cat, 'social');
  eq('词表认得出就不听模型的', store.addReminder({ title: '交房租', catGuess: 'social', dueAt: '2026-12-17T10:00:00+08:00', source: 'chat' }).cat, 'money');
}

/* ------------------------------------------------------------------ */
store.dispose();
try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) { }
console.log('\n' + (fail ? '✗' : '✓') + ' 分类：' + pass + ' 项通过，' + fail + ' 项失败');
process.exit(fail ? 1 : 0);
