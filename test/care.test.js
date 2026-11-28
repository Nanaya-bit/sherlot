'use strict';
/**
 * 他要的是一句人话（不是搜索结果）
 *
 * 「好烦，不想体测」→ 一句安慰；
 * 「你不问问我哪天体测吗？我很伤心，你不关心我」→ 以前这句被当成"问句"，送进搜索：
 *   联网搜索：搜「不问问我哪天体测 我很伤心 你不关心我」没有结果
 * 他要的从来不是这个结果，他要的是有人问一句"哪天体测"。
 *
 * 这份测试钉四件事：
 *   判得准（这类句子不联网，硬事实照查）；
 *   问得对（把"他要被问的那件事"取出来，原样问回去）；
 *   接得住（他答"下周三""上午十点"，真记下来，不是回一句"记下了"空着）；
 *   说人话（本地引擎不吐"好，这条不往档案里记"这种手续话）。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const DIR = path.join(os.tmpdir(), 'sherlot-care-test-' + Date.now().toString(36));
process.env.SHERLOT_DATA = DIR;
fs.rmSync(DIR, { recursive: true, force: true });
fs.mkdirSync(DIR, { recursive: true });

const care = require('../lib/care');
const need = require('../lib/need');
const mood = require('../lib/mood');
const offline = require('../lib/offline');
const agenda = require('../lib/agenda');
const store = require('../lib/store');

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

function main() {
  const SHOT = '你不问问我哪天体测吗？我很伤心，你不关心我';

  /* ① 截图那句：不联网，搜索词也不该是他的原话 */
  for (const t of [
    SHOT,
    '你都不问我今天怎么样',
    '你怎么不问我考试时间',
    '你不关心我',
    '你是不是不喜欢我',
    '陪我说会儿话吧',
    '你能不能关心我一下'
  ]) {
    const o = need.outside(t, { lastAsst: '', mood: mood.read(t, { now: NOW }) });
    eq('「' + t.slice(0, 14) + '」不联网', o.level, 'no');
    eq('  ——搜索词是空的', o.query, '');
  }
  const shot = need.outside(SHOT, { lastAsst: '' });
  ok('截图那句连"可能用得上外面"都不是', shot.level === 'no', shot);
  ok('理由说的是"要人接话"', /接话/.test(shot.why), shot.why);

  /* ② 不误伤：答案真在外面，照查 */
  for (const [t, why] of [
    ['你能帮我查一下明天天气吗', '天气'],
    ['这个价格贵吗', '价格'],
    ['我很伤心，明天会下雨吗', '下雨'],
    ['调剂政策今年变了吗', '政策']
  ]) {
    eq('「' + t.slice(0, 14) + '」照查（' + why + '）', need.outside(t, { lastAsst: '', mood: mood.read(t, { now: NOW }) }).level, 'high');
  }
  eq('「我不关心政治」不是在求关心', care.read('我不关心政治').hit, false);
  eq('「麻烦你帮我改到明天下午三点」不是在求关心', care.read('麻烦你帮我改到明天下午三点').hit, false);
  eq('「这个价格贵吗」不是在求关心', care.read('这个价格贵吗').hit, false);

  /* ③ 取"他要被问的那件事" */
  const r1 = care.read(SHOT);
  eq('认成"要我问一句"', r1.kind, 'askMe');
  eq('问句就是他那句', r1.ask, '哪天体测？');
  eq('要挂起的那件事叫「体测」', care.titleOf(r1), '体测');
  ok('是"问日子"的那种', r1.dateish === true);
  eq('「你怎么不问我考试时间」→ 问哪天', care.read('你怎么不问我考试时间').ask, '考试时间是哪天？');
  eq('「你都不问我今天怎么样」→ 问得怎么样', care.read('你都不问我今天怎么样').ask, '今天怎么样？');
  eq('「你不问问我吃没吃饭」→ 不加"是哪天"', care.read('你不问问我吃没吃饭').ask, '吃没吃饭？');
  eq('只求陪、没具体事：取不出事', care.titleOf(care.read('陪我说会儿话吧')), '');

  /* ④ 本地引擎：先认，再问，不搜 */
  {
    const t = SHOT;
    const r = offline.respond(t, BASE(), { now: NOW, mood: mood.read(t, { now: NOW }) });
    ok('回复里不出现"搜"', !/搜|查一下|联网/.test(r.text), r.text);
    ok('先认一句', /是我不好/.test(r.text), r.text);
    ok('真的把那一句问出来', /哪天体测？/.test(r.text), r.text);
    ok('简洁那档也不超过两行', r.text.split('\n').length <= 2, r.text);

    const warm = offline.respond(t, Object.assign(BASE(), { persona: { style: 'warm' } }), {
      now: NOW, mood: mood.read(t, { now: NOW })
    });
    ok('暖的那档多说一句"记着"', /记着/.test(warm.text), warm.text);
    eq('不顺手记一条假日程', (warm.reminders || []).length, 0);

    const crave = offline.respond('你不关心我', BASE(), { now: NOW, mood: mood.read('你不关心我', { now: NOW }) });
    ok('只求关心、没具体事：问他想说哪件', /哪一件|哪件/.test(crave.text), crave.text);
    eq('这种不挂起', crave.pending, null);
  }

  /* ⑤ 他答了，就真记下来（不能"说记上了、本子空着"） */
  {
    const t = SHOT;
    const r = offline.respond(t, BASE(), { now: NOW, mood: mood.read(t, { now: NOW }) });
    const p = r.pending;
    ok('问出口就挂起来', !!(p && p.need === 'clock' && p.title === '体测' && !p.dueAt), p);
    eq('挂起的问题就是那一句', p && p.question, '哪天体测？');

    const d = offline.resolvePending(p, '下周三', NOW, BASE());
    ok('答"下周三"先占住那一天', !!(d && d.reask && d.reask.dueAt), d);
    ok('再问一句几点', /几点/.test((d && d.line) || ''), d && d.line);
    eq('问的是体测，不是别的', d && d.reask && d.reask.title, '体测');

    const k = offline.resolvePending(d.reask, '上午十点', NOW, BASE());
    ok('答"上午十点"就落库', !!(k && k.reminder), k);
    eq('落的是「体测」', k && k.reminder && k.reminder.title, '体测');
    eq('时间是 12/2 10:00', k && k.reminder && new Date(k.reminder.dueAt).getMonth() + '/' + new Date(k.reminder.dueAt).getDate() + ' ' + new Date(k.reminder.dueAt).getHours(), '11/2 10');

    /* 答"还没定"：不写 1969，也不追第三遍 */
    const v = offline.resolvePending(p, '还没定', NOW, BASE());
    ok('说"还没定"就问哪天，不写空日子', !!(v && v.reask && !v.reminder), v);
    const v2 = offline.resolvePending(v.reask, '还没定', NOW, BASE());
    ok('再问一次就放手', !!(v2 && v2.dropPending), v2);
  }

  /* ⑥ 他很烦、说的是一件具体的事：不是撤单，别再回"不往档案里记" */
  {
    for (const t of ['好烦，不想体测', '论文写不下去，好烦']) {
      const r = offline.respond(t, BASE(), { now: NOW, mood: mood.read(t, { now: NOW }) });
      ok('「' + t + '」回的是安慰，不是手续话', !/不往档案里记|不往日程里记/.test(r.text), r.text);
      ok('  ——也没有"记下了"', !/记下了/.test(r.text), r.text);
    }
    const r = offline.respond('我明天不想高数小测', BASE(), { now: NOW, mood: mood.read('我明天不想高数小测', { now: NOW }) });
    ok('真撤单的（点名了那一条）不被这条挡住', !/不往档案里记/.test(r.text) || /小测/.test(r.text), r.text);
  }

  /* ⑦ 提示词：模型也得知道他要的是什么 */
  {
    const PROMPT = fs.readFileSync(path.join(__dirname, '..', 'lib/prompts.js'), 'utf8');
    ok('系统提示里单列了一段', /【他在要一句人话，不是在要资料】/.test(PROMPT));
    ok('说清"别搜"', /别搜、别列建议清单/.test(PROMPT));
    ok('说清"原样问出来"', /原样问出来/.test(PROMPT));
    const block = care.block(care.read(SHOT));
    ok('给模型的块里点名要问的那句', /哪天体测？/.test(block), block);
    ok('块里明确不许搜', /不要联网/.test(block));
  }

  /* ⑧ 接线：判定带上情绪，本地与模型两条路都过这一层 */
  {
    const ROOT = path.join(__dirname, '..');
    const SRV = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
    const AG = fs.readFileSync(path.join(ROOT, 'lib/agent.js'), 'utf8');
    const OFF = fs.readFileSync(path.join(ROOT, 'lib/offline.js'), 'utf8');
    const NEED = fs.readFileSync(path.join(ROOT, 'lib/need.js'), 'utf8');
    ok('落库前那条路把情绪递进判定', /need\.outside\(text, \{ lastAsst: lastAsstText\(st\), mood: ctx\.mood \}\)/.test(SRV));
    ok('模型那条路也递进去', /agent\.decide\(text, st, ctx\.mood\)/.test(SRV) && /need\.outside\(text, \{ lastAsst: lastAsstOf\(st\), mood \}\)/.test(AG));
    ok('判定里"求关心"排在质疑之前', NEED.indexOf('care.read(t)') < NEED.indexOf('fact.check(t, opt)'));
    ok('情绪重 + 要人听 → 不搜', /need === 'listen' && !opt\.mood\.positive/.test(NEED));
    ok('本地引擎接了这一层', /careKit\.read\(text\)/.test(OFF));
    ok('提示词块也注入了', /careKit\.block\(asking\)/.test(SRV));

    /*
     * 挂起的那条要标明来处：判"这算不算一件事"时，
     * 「你不问问我哪天体测吗」整句都是情绪，拿去判只会 not-agenda——那件事是「体测」。
     */
    const r = offline.respond(SHOT, BASE(), { now: NOW, mood: mood.read(SHOT, { now: NOW }) });
    eq('挂起标着"这是问出来的那件事"', r.pending && r.pending.care, true);
    ok('判闸门时用「体测」而不是那句抱怨', /pend\.care \? pend\.title : pend\.src/.test(SRV));
    ok('「体测，上午十点」过得了闸门', agenda.wantsReminder('体测，上午十点') && agenda.storable('体测，上午十点'));
  }

  /* ⑨ 不误记：这类句子不该长出日程 */
  {
    for (const t of [SHOT, '你不关心我', '陪我说会儿话吧', '你是不是不喜欢我']) {
      eq('「' + t.slice(0, 12) + '」不记日程', offline.remindersOf(t, NOW).length, 0);
    }
    const r = offline.respond(SHOT, BASE(), { now: NOW, mood: mood.read(SHOT, { now: NOW }) });
    eq('回复里也没吐收条', /记下了/.test(r.text), false);
  }

  console.log('\n人文关怀：' + pass + ' 项通过，' + fail + ' 项失败');
  if (fail) process.exitCode = 1;
  fs.rmSync(DIR, { recursive: true, force: true });
}

main();
