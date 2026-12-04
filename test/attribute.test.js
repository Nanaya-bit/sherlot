'use strict';
/**
 * 他一句话答了好几问，每一截该落到哪一格
 *
 * 截图里的那一轮：
 *   问：是躺下睡不着，还是半夜会醒？/ 一般几点躺下？/ 睡前一般在做什么？
 *   答：睡不着啊，十二点上床睡觉吧，睡前还在调试程序
 *   记：入睡时间：睡不着啊、睡前习惯：十二点上床睡觉吧
 *   又问：是躺下睡不着，还是半夜会醒？
 *
 * 三句都对，就是位置全错：他把三问按顺序答了一遍，程序把这三截按顺序
 * 塞进了三道题里——第一截塞给"几点躺下"，第二截塞给"睡前做什么"，
 * 于是"入睡时间"记成一句"睡不着"，他自己答过的第一问反而又追问一遍。
 *
 * 这份测试钉五件事：
 *   ① 截图那句：三格各就各位，不再追问他答过的事；
 *   ② 语序打乱（段序和题序相反）照样对得上；
 *   ③ 只答两格就只记两格，只追真正空着的那一问；
 *   ④ 他"裸着说"的答法（"睡不着"）也认——不能因为没带"躺下"就当没答；
 *   ⑤ 别的话题不被误伤：学习、求职、买相机照旧，泛化话题不刮他的原话。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const DIR = path.join(os.tmpdir(), 'sherlot-attr-test-' + Date.now().toString(36));
process.env.SHERLOT_DATA = DIR;
fs.rmSync(DIR, { recursive: true, force: true });
fs.mkdirSync(DIR, { recursive: true });

const deepen = require('../lib/deepen');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; return; }
  fail++;
  console.log('  ✗ ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra) : ''));
}
function eq(name, got, want) {
  ok(name + '（得到 ' + JSON.stringify(got) + '）', JSON.stringify(got) === JSON.stringify(want), got);
}

/** 2026-11-27 周五 22:00 */
const NOW = new Date(2026, 10, 27, 22, 0, 0);
const BASE = () => ({ reminders: [], clues: [], messages: [], persona: {} });

/** 问完三问、他答一句 */
function round(src, ans) {
  const p = deepen.plan(src, BASE(), { now: NOW });
  if (!p) return { plan: null, turn: null };
  const t = deepen.turn(p.session, ans, NOW, BASE());
  return { plan: p, turn: t };
}
const titles = r => ((r && r.turn && r.turn.clues) || []).map(c => c.title);
const lineOf = r => String((r && r.turn && r.turn.line) || '');

/** 三问里还剩谁没答（下一轮要问的） */
const left = r => ((r && r.turn && r.turn.session && r.turn.session.items) || []).map(i => i.key);

function main() {
  console.log('\n他一句话答三问：每一截落到哪一格');

  /* ① 截图那一句：三格各就各位 */
  {
    const r = round('最近老失眠', '睡不着啊，十二点上床睡觉吧，睡前还在调试程序');
    eq('三格都对：睡不着 / 十二点 / 调试程序', titles(r),
      ['睡眠：睡不着', '入睡时间：十二点', '睡前习惯：调试程序']);
    ok('没有把"睡不着"记成入睡时间', !/入睡时间：睡不着/.test(lineOf(r)), lineOf(r));
    ok('回执里不重复题面的话（"睡前习惯：睡前还在…"）', !/睡前还在/.test(lineOf(r)), lineOf(r));
    ok('三问都答了，不再追问', !/还想问一句/.test(lineOf(r)), lineOf(r));
    eq('挂起的那一问收干净了', left(r), []);
  }

  /* ② 语序打乱：段序和题序正好相反 */
  {
    const l = round('最近老失眠', '睡前在写代码，十二点半，半夜会醒两三次');
    eq('倒着说也对得上', titles(l),
      ['睡眠：半夜会醒', '入睡时间：十二点半', '睡前习惯：写代码']);
    ok('不按"谁排前面谁得"分配', /写代码/.test(lineOf(l)) && !/入睡时间：睡前/.test(lineOf(l)), lineOf(l));
  }

  /* ③ 只答两格：只记两格，只追真正空着的那一问 */
  {
    const r = round('最近老失眠', '十二点，睡前还在调试程序');
    eq('答了两格就记两格', titles(r), ['入睡时间：十二点', '睡前习惯：调试程序']);
    ok('追的是没答的那一问', /是躺下睡不着/.test(lineOf(r)), lineOf(r));
    ok('答过的"几点躺下"不再追', !/一般几点躺下/.test(lineOf(r)), lineOf(r));
    eq('剩下那一问挂到下一轮', left(r), ['how']);
    ok('纯时间句没被记成别的格', !titles(r).some(x => /目的地/.test(x)), titles(r));
  }

  /* ④ 裸着说的答法也认 */
  {
    const r = round('最近老失眠', '睡不着');
    eq('只回一句"睡不着"也算答了那一问', titles(r), ['睡眠：睡不着']);
    ok('那一问不再追', !/是躺下睡不着/.test(lineOf(r)), lineOf(r));

    // 他一开口就说了"睡不着"，那一问压根不该问出来
    const p = deepen.plan('最近睡不着', BASE(), { now: NOW });
    ok('开头说了"睡不着"，就不再问"是躺下睡不着还是半夜会醒"',
      !!p && !p.session.items.some(i => i.key === 'how'),
      p && p.session.items.map(i => i.key));
  }

  /* ⑤ 别的话题不被误伤 */
  {
    const s = round('复习高数', '数学，函数那块，晚上');
    eq('学习：内容与时间各归各位', titles(s), ['学习内容：数学', '学习时间：晚上']);

    const j = round('想找实习', '产品岗，到二面了，case题最没底');
    eq('求职：方向 / 进度 / 顾虑都对', titles(j),
      ['求职方向：产品岗', '面试进度：二面', '求职顾虑：case题最没底']);

    const b = round('想买台相机', '拍照用，预算五千，看过索尼和富士');
    eq('买相机：用途 / 预算 / 备选都对', titles(b),
      ['设备用途：拍照用', '设备预算：五千', '设备备选：索尼和富士']);

    const g = round('和室友吵架了', '从上个月开始的，最卡的是沟通，试过好好谈一次');
    ok('泛化话题不刮他的原话（"最卡的是沟通"）',
      /最卡的是沟通/.test(lineOf(g)) && !/、的是沟通/.test(lineOf(g)), lineOf(g));
  }

  /* ⑥ 答了日子就是答了那一问：以前"什么时候考"答"十二月十二号"当没听见 */
  {
    const e = round('下个月考四级', '四级，十二月十二号，五百分');
    eq('日子进"考试时间"，分数进"目标"', titles(e), ['考试时间：12/12 周六', '考试目标：五百分']);
    ok('"四级"不占"考试目标"那一格', !/考试目标：四级/.test(lineOf(e)), lineOf(e));
    ok('不再追问"什么时候考"', !/什么时候考/.test(lineOf(e)), lineOf(e));
  }

  /* ⑦ 不是答案的话，这一问照样作废（改分配不能把这条弄丢） */
  {
    const p = deepen.plan('今天去打球了，好爽，明天继续', BASE(), { now: NOW });
    const sess = Object.assign({}, p.session, { rounds: 1, known: { when: '明天' } });
    const r = deepen.turn(sess, '今天好累', NOW, BASE());
    eq('一句"今天好累"不是答案，这一问作废', r, null);

    const r2 = round('最近老失眠', '睡不着，明天下午三点开会');
    eq('答案里夹着另一件日程：先让他把那件事说完', r2.turn, null);
  }

  /* ⑧ 同一截话不会被记两遍 */
  {
    const r = round('最近老失眠', '睡不着，睡不着');
    eq('同一个答案只说了一遍就只记一格', titles(r), ['睡眠：睡不着']);
  }

  /* ⑨ 自述画像句不是"进度"，也不是"准备"（P0：一句无关的话被记成两格） */
  {
    /*
     * 截图外的那一轮：问完"到哪一步了？要准备什么？"，他答了一句自我介绍。
     * 以前开放题兜底按题序填空，于是档案里多出
     *   「写报告·进度：我在上海读研」「写报告·准备：特别爱吃甜的」
     * 一句与他那件事无关的话，被记成两格假进度，推送还会回头引用它。
     */
    const r = round('提醒我明天下午三点写报告', '我在上海读研，特别爱吃甜的');
    eq('自述句不占"进度""准备"两格，这一问干脆不作答', r.turn, null);

    const r2 = round('提醒我明天下午三点写报告', '写到第二章了');
    eq('正经答进度照样记', titles(r2), ['写报告·进度：写到第二章了']);

    const r3 = round('提醒我明天下午三点写报告', '我在写第二章');
    eq('"我在写…"是动作，不是身份：照记', titles(r3), ['写报告·进度：我在写第二章']);

    const s = round('最近老失眠', '我爱吃甜的，十二点睡');
    eq('题库话题同样不拿口味填"睡前习惯"', titles(s), ['入睡时间：十二点']);
    ok('但真的说了睡前在做什么就照记',
      titles(round('最近老失眠', '睡前在写代码，我在上海')).includes('睡前习惯：写代码'),
      titles(round('最近老失眠', '睡前在写代码，我在上海')));

    const w = round('想买台相机', '拍照用，我在杭州读书');
    ok('地点自述不占"设备预算/备选"', !titles(w).some(x => /预算|备选/.test(x) && /杭州/.test(x)), titles(w));
  }

  /* ⑩ 答的是"题面问的那一天"，不是今天 */
  {
    /*
     * 问的是"明天几点？"，他答"晚上七点"——这句里没有日子，日子在题面上。
     * 以前 parseWhen 会替他补一个今天 19:00，于是"明天继续"的那条被记到今天，
     * 还在今天的日历上凭空多出一条。判据改成"这句话里有没有日子"。
     */
    const r = round('今天去打球了，好爽，明天继续', '篮球，晚上七点，还行');
    const when = ((r.turn && r.turn.clues) || []).find(c => /^打球时间/.test(c.title));
    ok('"晚上七点"落在题面问的明天，不是今天', !!when && /明天/.test(when.title), when && when.title);
    ok('日历上也是明天', !!r.turn.reminder && new Date(r.turn.reminder.dueAt).getDate() === 28,
      r.turn.reminder && r.turn.reminder.dueAt);

    // 他自己带了日子，就听他的，不被题面的"明天"绑死（后天 = 11/29）
    const r2 = round('今天去打球了，好爽，明天继续', '篮球，后天下午三点');
    const w2 = ((r2.turn || {}).clues || []).find(c => /^打球时间/.test(c.title));
    ok('答句自己说了"后天"就听答句', !!w2 && / 15:00$/.test(w2.title) && /11\/29/.test(w2.title), w2 && w2.title);
  }

  /* ⑪ 问的是作息，就别替他编一个具体日期 */
  {
    /*
     * 问"一般什么时候玩？"，他答"一般九点"——记的该是"九点"这个作息。
     * 以前照样折成明天 09:00，档案里多出一条他没说过的日子。
     */
    const r = round('晚上打游戏上分', '王者，星耀，一般九点');
    const when = (((r.turn || {}).clues) || []).find(c => /^游戏时间/.test(c.title));
    ok('作息答法记成"九点"，不编日期', !!when && when.title === '游戏时间：九点', when && when.title);
    ok('这类回答不往日历上塞一条', !r.turn || !r.turn.reminder, r.turn && r.turn.reminder);
  }

  /* ⑫ 夹在答案里的"像日程"的半句，是答案就不是另一件事 */
  {
    /*
     * 问"导师看过哪一版了？这周想推进到哪一步？"，他一条条答下去。
     * 以前这两截被当成"另一件日程 / 另一个话题"，整句作废——他答得越全，丢得越多。
     */
    const r = round('论文写不下去了', '文献，导师看过初稿，这周想推进到方法');
    eq('三问各归各位，整句不作废', titles(r),
      ['论文卡点：文献', '导师反馈：看过初稿', '论文进度：这周想推进到方法']);

    // 真的夹了一件日程，仍然先让他把那件事说完
    const r2 = round('论文写不下去了', '文献，明天下午三点开会');
    eq('真夹了一件日程：这一问让路', r2.turn, null);
  }

  /* ⑬ 只是把话题又说一遍，不算答了那一格 */
  {
    /*
     * 他开头就说"下周要考四级"；问"到哪一步了"，答一句"四级"——
     * 那是同一件事的名字，不是进度。以前会记成「考四级·进度：四级」。
     */
    const r = round('下周要考四级', '四级，12月12号上午九点，想考500分');
    ok('不把话题名记成"进度"', !titles(r).some(t => /进度：四级|准备：四级/.test(t)), titles(r));
    eq('时间和目标各归各位', titles(r), ['考试时间：12/12 周六 09:00', '考试目标：想考500分']);
  }

  /* ⑭ 答错了问句：不沾边的半句不许硬塞进空格 */
  {
    /*
     * 问"从什么时候开始的 / 最卡的是哪一步"，他答"室友"（那是事名的一部分）、
     * "一周聊两三次"（那是频率，这三问里没有频率）。
     * 以前靠题面实词对暗号，"室友"蹭上"「室友吵架」这事"就落进了"起因"，
     * 频率落进"卡点"——档案里两条假账。现在：问时间的那一格要求沾点时间，
     * 频次/时长/数量式的半句没有对应问句就不填空。
     */
    const r = round('和室友吵架了', '室友，一周聊两三次，上周吵了一架');
    ok('不把事名记成"起因"', !titles(r).some(t => /起因：室友$/.test(t)), titles(r));
    ok('不把频率记成"卡点"', !titles(r).some(t => /卡点：一周/.test(t)), titles(r));
  }

  console.log('\n归位：' + pass + ' 项通过，' + fail + ' 项失败');
  if (fail) process.exitCode = 1;
  fs.rmSync(DIR, { recursive: true, force: true });
}

main();
