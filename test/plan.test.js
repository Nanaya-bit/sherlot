'use strict';
/**
 * 到点交付物：得是这件事的做法，不是放之四海皆准的清单
 *
 * 要钉住的是四件事：
 *   ① 认得准：不同的活认得出来（球类、复习、办事、采买、看病、出行…），
 *      认不出的才走兜底
 *   ② 说得出：步骤里带着这件事自己的名字和它自己的做法——
 *      「考排球垫球」得说垫球怎么垫，不能只说"手机静音"
 *   ③ 不套话：通用时间管理套话一条都不许进交付物
 *   ④ 老档案也修：旧的那份"行动清单"会被换掉，模型写过的干货一条不动
 *
 * 前七节是纯函数对表，最后一节在临时目录里跑 store，不碰真档案。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const DIR = path.join(os.tmpdir(), 'sherlot-plan-test-' + Date.now().toString(36));
process.env.SHERLOT_DATA = DIR;
fs.rmSync(DIR, { recursive: true, force: true });
fs.mkdirSync(DIR, { recursive: true });

const plan = require('../lib/plan');
const offline = require('../lib/offline');
const store = require('../lib/store');
const detective = require('../lib/detective');

let pass = 0, fail = 0;
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else { fail++; console.log('  ✗ ' + label + (extra ? '  → ' + JSON.stringify(extra) : '')); }
}
function eq(label, got, want) {
  ok(label + '（' + JSON.stringify(got) + '）', got === want, { got, want });
}

const txt = p => JSON.stringify(p || {});
/** 通用套话：这些话对任何事都成立，出现在交付物里就等于没说 */
const NOISE = /手机静音|番茄钟|番茄工作法|只推进一个子目标|把要做的东西打开|先做 ?5 ?分钟/;

/* ------------------------------------------------------------------ */
console.log('\n── 1. 先认出"这件事本身"叫什么 ──');
{
  eq('考排球垫球 → 排球垫球', plan.coreOf('考排球垫球'), '排球垫球');
  eq('交实习报告 → 实习报告', plan.coreOf('交实习报告'), '实习报告');
  eq('跑步五公里 → 跑步五公里（别剥成"步五公里"）', plan.coreOf('跑步五公里'), '跑步五公里');
  eq('整理照片 → 整理照片（别剥成"理照片"）', plan.coreOf('整理照片'), '整理照片');
  eq('明天九点交房租 → 房租', plan.coreOf('明天九点交房租'), '房租');
  eq('有高程考试 → 高程考试', plan.coreOf('有高程考试'), '高程考试');
  eq('有氧运动不被当成"有…"剥掉', plan.coreOf('有氧运动'), '有氧运动');
  eq('陪猫玩 保留"陪"', plan.coreOf('陪猫玩'), '陪猫玩');
  eq('什么都不剩就留着原话', plan.coreOf('考试'), '考试');
  eq('空标题不至于崩', plan.coreOf(''), '这件事');
}

/* ------------------------------------------------------------------ */
console.log('\n── 2. 每件事都认得出来，且认到该去的那一类 ──');
const SAMPLES = [
  ['考排球垫球', /排球/],
  ['游泳', /游泳/],
  ['骑车', /骑车/],
  ['爬山', /爬山/],
  ['跑步五公里', /跑步/],
  ['去健身房', /健身/],
  ['写论文', /论文/],
  ['做调研报告', /调研/],
  ['体测八百米', /体测/],
  ['期末考高数', /高数/],
  ['参加面试', /面试/],
  ['开组会', /组会/],
  ['复习高数', /高数/],
  ['背单词', /单词/],
  ['写作业', /作业/],
  ['去体检', /体检/],
  ['看牙', /牙/],
  ['打疫苗', /疫苗/],
  ['理发', /理发/],
  ['搬家', /搬家/],
  ['洗衣服', /衣服/],
  ['做饭', /做饭/],
  ['买甜品', /甜品/],
  ['聚餐', /聚餐/],
  ['出差去杭州', /杭州/],
  ['看电影', /电影/],
  ['打游戏', /游戏/],
  ['练吉他', /吉他/],
  ['给妈妈打电话', /妈妈/],
  ['发邮件给导师', /邮件/],
  ['取快递', /快递/],
  ['买牛奶', /牛奶/],
  ['交房租', /房租/],
  ['修电脑', /电脑/],
  ['办居住证', /居住证/],
  ['交实习报告', /报告/],
  ['整理照片', /照片/],
  ['去实习', /实习/],
  ['大扫除', /扫除/],
  ['去机场接女友', /路上这段|航站楼/],
  ['参加表彰大会', /到场前后/]
];
{
  const hit = new Set();
  for (const [title, want] of SAMPLES) {
    const f = plan.facetOf(title);
    if (f) hit.add(f);
    const p = plan.build({ title });
    ok('「' + title + '」认得出来 → ' + p.title, !!f && want.test(p.title), p && p.title);
  }
  eq('每个类别都有样本走到（没有死代码）', hit.size, plan.__FACETS.length);
}

/* ------------------------------------------------------------------ */
console.log('\n── 3. 「考排球垫球」说的得是垫球 ──');
{
  const p = plan.build({ title: '考排球垫球' });
  const all = txt(p);
  ok('标题带这件事的名字', /排球|垫球/.test(p.title), p.title);
  ok('开场就说垫球', /垫球|排球/.test(p.intro), p.intro);
  ok('给了垫球的动作要领（插、夹、提、蹬）', /插.*夹.*提.*蹬/.test(all), all.slice(0, 200));
  ok('给了对着墙/定落点的练法', /对墙|落点/.test(all), all.slice(0, 200));
  ok('给了组数和个数（20 个一组）', /20 个一组|5 组/.test(all), all.slice(0, 200));
  ok('提了热身与拉伸', /绕环|拉伸/.test(all), all.slice(0, 200));
  ok('没有一句"手机静音/番茄钟"', !NOISE.test(all), all.slice(0, 200));
  ok('署名是"排球"而不是别的球', !/篮球|足球|羽毛球/.test(all), all.slice(0, 200));

  const bb = plan.build({ title: '打羽毛球' });
  ok('羽毛球给的是拍类要领（脚到腰到手）', /脚到腰|挥拍/.test(txt(bb)), bb.intro);
  const bk = plan.build({ title: '打球' });
  ok('只说"打球"时给通用球类，不硬认成排球', !/插、夹、提、蹬/.test(txt(bk)), bk.title);
}

/* ------------------------------------------------------------------ */
console.log('\n── 4. 别的事也各有各的做法 ──');
{
  const rent = txt(plan.build({ title: '交房租' }));
  ok('交房租：核对金额/账期/留凭证', /金额/.test(rent) && /账期|到期/.test(rent) && /截图|凭证/.test(rent), rent.slice(0, 200));

  const hotpot = txt(plan.build({ title: '今晚吃火锅' }));
  ok('吃火锅：说订位、点菜、买单', /订位|位子|排队/.test(hotpot) && /点菜|招牌/.test(hotpot), hotpot.slice(0, 200));
  ok('吃火锅不再塞一份上海甜品店清单', !/蔡嘉|Luneurs|Farine|甜品地图/.test(hotpot), hotpot.slice(0, 200));

  const exam = txt(plan.build({ title: '期末考高数' }));
  ok('考试：说证件、答题顺序、留时间复查', /证件|准考证/.test(exam) && /答题|先.*会做/.test(exam), exam.slice(0, 200));

  const tooth = txt(plan.build({ title: '看牙' }));
  ok('看牙：说先吃东西、术后别漱口', /吃东西|进食/.test(tooth) && /漱口|吐血|口/.test(tooth), tooth.slice(0, 200));

  const shot = txt(plan.build({ title: '打疫苗' }));
  ok('打疫苗：说留观 30 分钟', /留观/.test(shot) && /30 分钟/.test(shot), shot.slice(0, 200));

  const words = txt(plan.build({ title: '背单词' }));
  ok('背单词：分批 + 回想 + 明天先测', /20 个一组|一批/.test(words) && /回想|遮住/.test(words), words.slice(0, 200));

  const trip = txt(plan.build({ title: '赶高铁' }));
  ok('赶高铁：按发车时间倒推', /倒推|发车/.test(trip), trip.slice(0, 200));

  const photo = txt(plan.build({ title: '整理照片' }));
  ok('整理照片：先删再归，不套"擦柜子拖地"', /删/.test(photo) && !/拖地|柜顶/.test(photo), photo.slice(0, 200));

  const mail = txt(plan.build({ title: '发邮件给导师' }));
  ok('发邮件：三句话说事 / 请求 / 时限', /请求/.test(mail) && /附件/.test(mail), mail.slice(0, 200));

  const joke = txt(plan.build({ title: '陪猫玩' }));
  ok('认不出的也不瞎套专业词，只问这件事本身', !NOISE.test(joke) && /做完/.test(joke), joke.slice(0, 200));
}

/* ------------------------------------------------------------------ */
console.log('\n── 5. 同一件事在不同情形下给不同的东西 ──');
{
  const a = txt(plan.build({ title: '去体检' }));
  const b = txt(plan.build({ title: '看牙' }));
  const c = txt(plan.build({ title: '打疫苗' }));
  ok('体检 / 看牙 / 打疫苗 三份互不相同', a !== b && b !== c && a !== c, '');
  ok('体检说空腹，看牙不说空腹', /空腹/.test(a) && !/空腹/.test(b), b.slice(0, 160));
  ok('洗衣服不说擦柜子', !/柜子|桌面/.test(txt(plan.build({ title: '洗衣服' }))), '');
  ok('搬家和打扫不是同一份', txt(plan.build({ title: '搬家' })) !== txt(plan.build({ title: '大扫除' })), '');
}

/* ------------------------------------------------------------------ */
console.log('\n── 6. 一条套话都不许有，格式也不能超 ──');
{
  let bad = [];
  for (const [title] of SAMPLES) {
    const p = plan.build({ title });
    if (NOISE.test(txt(p))) bad.push(title);
    if (!p.sections.length || p.sections.length > 4) bad.push(title + '(节数)');
    if (p.sections.some(s => !s.items.length || s.items.length > 6)) bad.push(title + '(条数)');
    if (p.sections.some(s => s.items.some(i => !i || i.length > 120))) bad.push(title + '(长度)');
    if (!p.title || !p.intro || !p.closing) bad.push(title + '(缺字段)');
    if (!p.sources.length) bad.push(title + '(缺依据)');
  }
  ok('全部 ' + SAMPLES.length + ' 份都不含套话、不超格式', bad.length === 0, bad);
  eq('都带版本号（老档案靠它判断要不要重算）', plan.build({ title: '交房租' }).v, plan.V);
  eq('本地生成的都标 local（好让模型再细化一层）', plan.build({ title: '交房租' }).from, 'local');
}

/* ------------------------------------------------------------------ */
console.log('\n── 7. 模型跑偏了也得拦下来 ──');
{
  const good = plan.build({ title: '考排球垫球' });
  ok('本地这份自己就过得了关', detective.onTopic('考排球垫球', good), good.title);

  const off = {
    title: '行动清单',
    intro: '到点了。这件事拆成下面几步。',
    sections: [
      { heading: '先做 5 分钟', items: ['把要做的东西打开，只做第一步', '手机静音并放到看不见的地方'] },
      { heading: '主体 25 分钟', items: ['只推进一个子目标'] }
    ],
    closing: '开始了就不算晚。'
  };
  ok('模型给的通用清单会被判"与这件事无关"', !detective.onTopic('考排球垫球', off), off.title);
  ok('提到这件事的就放行', detective.onTopic('考排球垫球', {
    title: '垫球考核，进场前后',
    intro: '先活动手腕',
    sections: [{ heading: '开练', items: ['对墙垫球 20 个一组'] }],
    closing: '稳住'
  }));
  ok('源码里真的接了这道闸', /if \(!onTopic\(reminder\.title, out\)\)/.test(
    fs.readFileSync(path.join(__dirname, '..', 'lib/detective.js'), 'utf8')));
}

/* ------------------------------------------------------------------ */
console.log('\n── 8. 老档案：旧的"行动清单"换掉，模型写的留着 ──');
{
  const legacy = {
    version: 3,
    reminders: [
      {
        id: 'rmd_a', title: '考排球垫球', dueAt: '2026-12-02T01:00:00.000Z',
        payload: { title: '行动清单', intro: '到点了。', sections: [{ heading: '先做 5 分钟', items: ['手机静音'] }], closing: '', sources: [] },
        payloadStatus: 'ready'
      },
      {
        id: 'rmd_b', title: '英语四级考试', dueAt: '2026-12-12T01:00:00.000Z',
        payload: { title: '四级考前90分钟行动单', intro: '模型写的', sections: [{ heading: '进场', items: ['先写作文'] }], closing: '', sources: [] },
        payloadStatus: 'ready'
      },
      {
        id: 'rmd_c', title: '占位的事', dueAt: '2026-12-20T01:00:00.000Z',
        vague: true, payload: null, payloadStatus: 'idle'
      }
    ],
    messages: [], clues: [], config: {}, user: {}
  };
  fs.writeFileSync(path.join(DIR, 'state.json'), JSON.stringify(legacy), 'utf8');

  const st = store.get();
  const a = st.reminders.find(r => r.id === 'rmd_a');
  const b = st.reminders.find(r => r.id === 'rmd_b');
  const c = st.reminders.find(r => r.id === 'rmd_c');

  ok('旧的那份"行动清单"被换成垫球的做法', /排球|垫球/.test(a.payload.title) && !NOISE.test(txt(a.payload)), a.payload.title);
  eq('换完标回 local，模型还能再细化', a.payloadStatus, 'local');
  eq('并允许模型试一次', a.payloadTried, false);
  eq('模型写的干货一个字没动', b.payload.title, '四级考前90分钟行动单');
  eq('占位日程仍然没有交付物', c.payload, null);

  // 迁移只该发生一次：再读一遍，标题不会来回变
  const again = plan.build(a);
  ok('重算结果稳定（同一件事永远同一份）', again.title === a.payload.title, { again: again.title, now: a.payload.title });

  // 本地出口与 plan 是同一份规则
  const viaOffline = offline.pickTemplate({ title: '考排球垫球' });
  eq('offline.pickTemplate 与 plan.build 同源', viaOffline.title, plan.build({ title: '考排球垫球' }).title);
}

console.log('\n' + (fail === 0 ? '全部通过' : '有失败') + '：' + pass + ' 项通过，' + fail + ' 项失败\n');
process.exit(fail ? 1 : 0);
