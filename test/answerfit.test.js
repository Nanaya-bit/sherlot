'use strict';
/**
 * 追问只收"真答案"：按内容归位，不按顺序硬塞
 *
 * 真实档案里出现过的两笔错账：
 *   问：卡点 / 试过什么办法？   答："纳尼" "滚"
 *   记：卡点：纳尼 / 试过的办法：滚
 * 以及买器材那张追问卡把"何意味"记成"技术栈"。
 *
 * 这份测试钉四件事：
 *   ① 反问、口头语、骂人话、问助手的话，一律不当答案；
 *   ② 三问的答案打乱顺序也按内容归位（地点/天数/同行各归各）；
 *   ③ 纯时间句、频率句、自述画像句，不占不属于它的格；
 *   ④ 追问卡（probe）同样不吞"何意味"这种话。
 */
const os = require('os');
const path = require('path');

const DIR = path.join(os.tmpdir(), 'sherlot-answerfit-' + Date.now().toString(36));
process.env.SHERLOT_DATA = DIR;
const fs = require('fs');
fs.rmSync(DIR, { recursive: true, force: true });
fs.mkdirSync(DIR, { recursive: true });

const deepen = require('../lib/deepen');
const reason = require('../lib/reason');
const reply = require('../lib/reply');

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
const BASE = () => ({ reminders: [], clues: [], messages: [], persona: {} });

function round(src, ans) {
  const p = deepen.plan(src, BASE(), { now: NOW });
  if (!p) return { plan: null, turn: null };
  return { plan: p, turn: deepen.turn(p.session, ans, NOW, BASE()) };
}
const titles = r => ((r && r.turn && r.turn.clues) || []).map(c => c.title);

function main() {
  console.log('\n追问只收真答案：非答案不记，内容归位');

  /* ① 真实档案里的错账：纳尼 / 滚 / 何意味 / 就这么点吗 */
  {
    eq('"纳尼"不是答案', reply.nonAnswer('纳尼').hit, true);
    eq('"滚"不是答案', reply.nonAnswer('滚').hit, true);
    eq('"何意味"不是答案', reply.nonAnswer('何意味').hit, true);
    eq('"就这么点吗（失望"不是答案', reply.nonAnswer('就这么点吗（失望').hit, true);
    eq('"今天好累"不是答案（没内容）', reply.nonAnswer('今天好累').hit, false);

    for (const ans of ['纳尼', '滚', '何意味', '就这么点吗（失望']) {
      const r = round('论文写不下去了', ans);
      eq('"' + ans + '"不写进任何一格', r.turn, null);
    }

    // 骂人话后面夹着真事：不记骂人话，但那件日程不能被吞
    const mix = round('论文写不下去了', '滚，明天下午三点开会');
    eq('骂人话夹着日程：这一问让路，交给日程', mix.turn, null);
  }

  /* ② 三问打乱顺序，按内容归位 */
  {
    const r = round('明天去爬山', '和室友，两天，外滩');
    eq('地点 / 天数 / 同行各归各位', titles(r), ['目的地：外滩', '出行天数：两天', '同行的人：和室友']);
    ok('没有把人物当目的地', !titles(r).some(x => /目的地：和室友/.test(x)), titles(r));
  }

  /* ③ 纯时间句不占"睡前做什么"；自述画像句不占开放格 */
  {
    const r = round('最近老失眠', '睡前在写代码，我在上海');
    eq('"睡前在写代码"进睡前习惯，"我在上海"不占格', titles(r), ['睡前习惯：写代码']);
    ok('没有被记成"入睡时间"', !titles(r).some(x => /入睡时间/.test(x)), titles(r));

    const r2 = round('最近老失眠', '我爱吃甜的，十二点睡');
    eq('口味自述不占"睡前习惯"', titles(r2), ['入睡时间：十二点']);
  }

  /* ④ 频率句不占"卡点" */
  {
    const r = round('和室友吵架了', '上周开始的，一周聊两三次');
    eq('"一周聊两三次"不记成卡点', titles(r), ['和室友吵架·起因：上周开始的']);
  }

  /* ⑤ 开放题的"东西"答案能认，但多余的一半句不硬塞 */
  {
    const r = round('复习高数', '数学，函数那块，晚上');
    eq('数学归学习内容、晚上归学习时间', titles(r), ['学习内容：数学', '学习时间：晚上']);
    ok('"函数那块"没被塞成学习目标', !titles(r).some(x => /学习目标/.test(x)), titles(r));
  }

  /* ⑥ 追问卡（probe）同样不收非答案 */
  {
    const probes = [{ id: 'p1', key: 'stack', status: 'open', at: new Date().toISOString() }];
    eq('"何意味"不算回答技术栈', reason.matchProbeAnswer('何意味', probes), null);
    eq('"纳尼"不算回答', reason.matchProbeAnswer('纳尼', probes), null);
    const hit = reason.matchProbeAnswer('python', probes);
    ok('"python"照常认', !!hit && hit.answer === 'python', hit);
  }

  console.log('\n追问只收真答案：' + pass + ' 项通过，' + fail + ' 项失败');
  try { require('../lib/store').dispose(); } catch (_) { }
  fs.rmSync(DIR, { recursive: true, force: true });
  process.exit(fail ? 1 : 0);
}

main();
