'use strict';
/**
 * 反问与质疑
 *
 * 要钉住的是四件事：
 *   ① 认得出"这是在质疑"：你确定 / 我什么时候说过 / 你怎么知道 / 这也叫安排 / 你是不是记错了
 *   ② 不当成"撤销"：反问不许划档案，也不许回"好，这条不往档案里记"
 *   ③ 真动手：我替他填的时间退回"待定"；推断降成"不当真"；嫌安排不行就摊开来重排
 *   ④ 反问里提到的日子不能当新时间：「你确定是周日？」的意思是"不是周日"
 *
 * 不读写真档案，纯函数对表。
 */
const path = require('path');
const fs = require('fs');

const doubt = require('../lib/doubt');
const correct = require('../lib/correct');
const offline = require('../lib/offline');

let pass = 0, fail = 0;
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else { fail++; console.log('  ✗ ' + label + (extra ? '  → ' + JSON.stringify(extra) : '')); }
}
function eq(label, got, want) {
  ok(label + '（' + JSON.stringify(got) + '）', got === want, { got, want });
}

const NOW = new Date('2026-11-26T20:00:00+08:00');   // 周四晚
const SAT9 = new Date('2026-11-28T09:00:00+08:00');  // 周六九点

/** 一条日程 + 一条画像 + 他说过的那两句 */
function state(extra) {
  return Object.assign({
    reminders: [{ id: 'r1', title: '去爬山', dueAt: SAT9.toISOString() }],
    clues: [{
      id: 'c1', dim: 'interest', title: '蜜雪冰城是首选奶茶',
      detail: '提到蜜雪冰城', kind: 'fact', confidence: 0.8
    }],
    messages: [
      { role: 'user', content: '这周末去爬山' },
      { role: 'sherlot', content: '记下了：11/28 周六 09:00 · 去爬山。' },
      { role: 'user', content: '周六上午九点' }
    ]
  }, extra || {});
}

/* ================================================================== */
console.log('\n一、认得出这是在质疑');
{
  const yes = [
    '你确定？', '确定吗', '真的吗', '你凭什么这么说', '你怎么知道我周末有空',
    '我什么时候说过周末去爬山', '我哪有说过去爬山', '你是不是记错了', '你搞错了吧',
    '这也叫安排？', '这算什么安排', '为什么给我记在周六', '这不对吧',
    '你凭什么说我爱喝蜜雪冰城', '你这也没给我在日历里记上啊'
  ];
  for (const t of yes) ok('「' + t + '」是质疑', doubt.isDoubt(t) === true);

  // 这些不是质疑：真在改、在问、在拒绝
  const no = [
    '不是明天，是后天',
    '取消明天的会',
    '我不喜欢香菜',
    '你搞错了吧，我周四就走了',   // 一边质疑一边给了新时间：那是纠正
    '改到周五下午三点',
    '明天有安排吗',
    '这个不用记',            // 这是"别记"，不是"你怎么没记"
    '不用记了'
  ];
  for (const t of no) ok('「' + t + '」不当质疑', doubt.isDoubt(t) === false);
}

/* ================================================================== */
console.log('\n二、质疑不是撤销：不许划档案');
{
  const st = state();
  const p = doubt.plan('你是不是记错了', st, NOW, { lastAsst: '11/28 周六 09:00 · 去爬山' });
  ok('「你是不是记错了」不划线索', !(p.acts || []).some(a => a.op === 'forget'), p.acts);
  ok('也不回"这条不往档案里记"', !/不往档案里记|划掉了/.test(p.line), p.line);

  // 纠错那层也不许把它当纠正接走
  eq('纠错层不接这句话', correct.plan('你是不是记错了', st, NOW), null);
  eq('纠错层不接「你确定？」', correct.plan('你确定？', st, NOW), null);

  // 一个字洗完的残渣（"是"）不许拿去比对线索
  const st2 = { reminders: [], messages: [], clues: [{ id: 'x', title: '蜜雪冰城是首选奶茶', detail: '', confidence: 0.8 }] };
  const p2 = correct.plan('不对', st2, NOW);
  ok('「不对」不会因为标题里有个"是"就划掉它', !p2 || !(p2.acts || []).some(a => a.op === 'forget'), p2 && p2.acts);
}

/* ================================================================== */
console.log('\n三、他说过的话：摆原话，不打回待定');
{
  const st = state();
  const p = doubt.plan('我什么时候说过要去爬山', st, NOW, { lastAsst: '记下了：11/28 周六 09:00 · 去爬山。' });
  eq('认的是那条日程', p.kind, 'schedule');
  eq('不去动它', (p.acts || []).length, 0);
  ok('摆出他的原话', /这周末去爬山/.test(p.line), p.line);
  ok('也摆出时间那句', /周六上午九点/.test(p.line), p.line);

  // 摆过一次他还不认：这回才撤
  const p2 = doubt.plan('我什么时候说过要去爬山', st, NOW, {
    lastAsst: '「去爬山」不是我编的——你说过「这周末去爬山」、「周六上午九点」，我照这个记的（11/28 周六 09:00）。'
  });
  eq('第二次还否认：撤掉', p2.acts[0] && p2.acts[0].op, 'delete');

  // 只是嫌安排得不好：不撤，摊开来重排
  const p3 = doubt.plan('这也叫安排？', st, NOW, { lastAsst: '「去爬山」不是我编的——你说过「这周末去爬山」…' });
  eq('「这也叫安排」不动库', (p3.acts || []).length, 0);
  ok('问要不要挪', /挪到哪天/.test(p3.line), p3.line);
  ok('挂上"改这条"的追问', p3.pending && p3.pending.moveId === 'r1', p3.pending);
  eq('挂的是补钟点', p3.pending && p3.pending.need, 'clock');
}

/* ================================================================== */
console.log('\n四、我替他填的时间：退回待定');
{
  // 他只说了"周末"，九点是我填的
  const st = state({ messages: [{ role: 'user', content: '这周末去爬山' }] });
  st.reminders[0] = { id: 'r1', title: '去爬山', dueAt: SAT9.toISOString(), vague: false };
  const p = doubt.plan('你怎么知道我周末有空', st, NOW, { lastAsst: '11/28 周六 09:00 · 去爬山。' });
  eq('动的是那条日程', p.kind, 'schedule');
  eq('退回占位', p.acts[0] && p.acts[0].op, 'move');
  eq('标成没定钟点', p.acts[0].patch.vague, true);
  ok('不响铃', p.acts[0].patch.payloadStatus === 'idle' && p.acts[0].patch.leadAsked === true, p.acts[0].patch);
  ok('说的是"这个点是我先填的"', /我先填的/.test(p.line), p.line);
  ok('接着问哪天几点', /哪天、几点/.test(p.line) && !!p.pending, p.line);

  // 本来只是占位：没什么可收回的，把"不响铃"说清
  const st2 = state({ messages: [{ role: 'user', content: '这周末去爬山' }] });
  st2.reminders[0].vague = true;
  st2.reminders[0].untilAt = SAT9.toISOString();
  const p2 = doubt.plan('你确定？', st2, NOW, { lastAsst: '11/28 周六 09:00 · 去爬山。' });
  eq('占位不动', (p2.acts || []).length, 0);
  ok('说清"到点不会响"', /不会响/.test(p2.line), p2.line);
}

/* ================================================================== */
console.log('\n五、画像：给出出处，降成"不当真"，不划掉');
{
  const st = state();
  const p = doubt.plan('你凭什么说我爱喝蜜雪冰城', st, NOW, { lastAsst: '记下了。' });
  eq('认的是那条画像', p.kind, 'clue');
  eq('不删，只降', p.acts[0] && p.acts[0].op, 'doubt');
  eq('只动这一条', p.acts.length, 1);
  ok('给出处', /你说/.test(p.line) || /你说过/.test(p.line), p.line);
  ok('承认"不当真"', /不当真|不拿它当真/.test(p.line), p.line);

  // 点的是画像，就别按到日程上
  const p2 = doubt.plan('我什么时候说过我喝蜜雪冰城', st, NOW, { lastAsst: '11/28 周六 09:00 · 去爬山。' });
  eq('不会拿日程顶包', p2.kind, 'clue');
}

/* ================================================================== */
console.log('\n五之二、「你确定……吗」是在要确认，不是质疑');
{
  const st = state({
    reminders: [{ id: 'e1', title: '高程考试', dueAt: new Date('2026-11-27T13:30:00+08:00').toISOString() }],
    clues: [], messages: [{ role: 'user', content: '明天下午一点半考试' }]
  });
  const p = doubt.plan('你确定明天有考试吗', st, NOW, { lastAsst: '明天 13:30 · 高程考试。' });
  eq('照实答，不动库', (p.acts || []).length, 0);
  ok('答的是这条的时间', /13:30/.test(p.line) && /高程考试/.test(p.line), p.line);

  // 他点的那天跟库里对不上：纠回来，别认错
  const p2 = doubt.plan('你确定是周日吗', st, NOW, { lastAsst: '明天 13:30 · 高程考试。' });
  eq('同样不动库', (p2.acts || []).length, 0);
  ok('直说不是周日', /不是周日/.test(p2.line), p2.line);
  ok('把真的那天说出来', /13:30/.test(p2.line), p2.line);

  // 反过来：「你确定？」这种没给日子的，仍按质疑处理
  const p3 = doubt.plan('你确定？', st, NOW, { lastAsst: '明天 13:30 · 高程考试。' });
  ok('光一句"你确定"还是要凭据', /你说过|不是我编的/.test(p3.line), p3.line);
}

/* ================================================================== */
console.log('\n六、指不到具体哪一条：认自己那句，不装模作样');
{
  const st = state({ reminders: [], clues: [], messages: [] });
  const p = doubt.plan('你凭什么这么说', st, NOW, { lastAsst: '周末爬山，行啊。周六还是周日？' });
  eq('不动库', (p.acts || []).length, 0);
  ok('认的是"我刚才在问你"', /是在问你/.test(p.line), p.line);

  const p2 = doubt.plan('你凭什么这么说', st, NOW, {
    lastAsst: '这周末你有空，我把爬山排在了周六上午。'
  });
  ok('陈述句就认"这一步是我自己接的"', /自己往下接/.test(p2.line), p2.line);

  const p3 = doubt.plan('你凭什么这么说', st, NOW, {
    lastAsst: '我刚说「这句我确实没凭据…」，哪儿不对你点一句。'
  });
  ok('不拿自己认错的话再套一层', !/「我刚说/.test(p3.line), p3.line);
}

/* ================================================================== */
console.log('\n七、催"你到底记了没有"：认下来再补记');
{
  const p = doubt.plan('你这也没给我在日历里记上啊', state(), NOW, {
    lastAsst: '周日十点散步，记下了。', prevUser: '周日十点散步'
  });
  eq('不动库', (p.acts || []).length, 0);
  ok('不打印"不往档案里记"', !/不往档案里记|就不留了/.test(p.line), p.line);
  ok('摆出上一条原话', /周日十点散步/.test(p.line), p.line);
  ok('问该挂哪天', /哪天|几点/.test(p.line), p.line);
}

/* ================================================================== */
console.log('\n八、反问里的日子不能当新时间');
{
  // 「你确定是周日？」意思是"不是周日"：照"周日"改期就正好改反
  const st = state();
  const p = doubt.plan('你确定是周日？', st, NOW, { lastAsst: '11/28 周六 09:00 · 去爬山。' });
  const moves = (p.acts || []).filter(a => a.op === 'move');
  ok('不按"周日"改期', moves.length === 0 || new Date(moves[0].patch.dueAt).getDate() !== 29, moves);

  // 陈述句给了新日子：那是纠正，不是质疑
  eq('「你搞错了吧，我周四就走了」交给纠错', doubt.isDoubt('你搞错了吧，我周四就走了'), false);
  const fix = correct.plan('你搞错了吧，我周四就走了', st, NOW);
  ok('纠错层确实接住了这句（不是质疑）', fix && fix.kind === 'schedule', fix && fix.line);
  /*
   * 他说的"周四"就是今天，而今天已经过完了：不硬把日程挪到一个过去的时刻，
   * 而是当场说清"那个时间已经过了"。把过去的点写进日历，比不动更糟。
   */
  const moved = (fix && fix.acts || []).filter(a => a.op === 'move');
  ok('不把日程挪到一个已经过去的点', moved.every(a => +new Date(a.patch.dueAt) > +NOW), moved);
  ok('挪不动就明说是时间过了，不装没听见', /已经过了/.test(String(fix && fix.line)), fix && fix.line);
}

/* ================================================================== */
console.log('\n九、三问不把质疑当答案');
{
  const deepen = require('../lib/deepen');
  const st = { clues: [], reminders: [], messages: [], deep: { topic: '运动', qs: [], asked: [] } };
  eq('「你凭什么问这个」不往档案里记', deepen.plan('你凭什么问这个', NOW, st), null);
  eq('「你确定？」不往档案里记', deepen.plan('你确定？', NOW, st), null);
}

/* ================================================================== */
console.log('\n十、源码守卫');
{
  const SV = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const CO = fs.readFileSync(path.join(__dirname, '..', 'lib', 'correct.js'), 'utf8');
  const ST = fs.readFileSync(path.join(__dirname, '..', 'lib', 'store.js'), 'utf8');

  ok('server 先问质疑，再走纠错', SV.indexOf('doubt.plan(text, st') > 0
    && SV.indexOf('doubt.plan(text, st') < SV.indexOf('correct.plan(text, st'));
  ok('质疑那一路会把推断降级，而不是删', /act\.op === 'doubt'/.test(SV) && /doubtedAt/.test(SV));
  ok('纠错层认得质疑、不把它当纠正', /doubt\.isDoubt\(t\)\) return false/.test(CO));
  ok('纠错层不拿一个字去比对线索', /q\.length < 2\) return \[\]/.test(CO));
  ok('"改这一条"的挂起不会被当成已办完', /if \(pend\.moveId\) return true;/.test(ST));
}

/* ------------------------------------------------------------------ */
console.log('\n' + (fail === 0 ? '全部通过' : '有失败') + '：' + pass + ' 项通过，' + fail + ' 项失败\n');
if (fail) process.exitCode = 1;
