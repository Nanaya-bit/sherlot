'use strict';
/**
 * 措辞层（lib/wording.js）：说法交给模型，事实留在本地
 *
 * 要钉住的是四件事：
 *   ① 改写不许动事实：日期、钟点、星期、天数只要不是原句里那个，就退回模板
 *   ② 改写不许自己开问：原句问两处，改写最多两处；原句没问，就不许冒问号
 *   ③ 没有模型、模型超时、模型胡说，一律退回原句——这一层的承诺是"更自然"，
 *      不能拿准确性去换
 *   ④ 提示词里必须有：人格、事实清单、"不许照抄"、"不许说系统话"
 *
 * 模型的回复用桩替换（不联网），所以这里跑的是纯逻辑。
 */
const path = require('path');
const fs = require('fs');

const llm = require('../lib/llm');
const wording = require('../lib/wording');

let pass = 0, fail = 0;
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else { fail++; console.log('  ✗ ' + label + (extra ? '  → ' + JSON.stringify(extra) : '')); }
}
function eq(label, got, want) {
  ok(label + '（' + JSON.stringify(got) + '）', got === want, { got, want });
}

const ST = { persona: { name: '夏洛特', gender: 'female', style: 'concise', userName: '' } };
const LINE = '记下了：11/28 周六 09:00 · 去爬山。到点我把「爬山，怎么走完」摆出来。';

/* 桩：模型的回复由每个用例自己定 */
let stub = '';
let stubErr = null;
const realChat = llm.chat;
const realAvailable = llm.available;
llm.available = () => true;
llm.chat = async () => {
  if (stubErr) throw stubErr;
  return stub;
};

/* ------------------------------------------------------------------ */
console.log('\n── 1. 句子里哪些是"不许动"的事实 ──');
/* ------------------------------------------------------------------ */
{
  const f = t => [...wording.factsIn(t)].sort().join(' ');
  eq('11/28 认成日期', f('11/28 去爬山'), 'date:11/28');
  eq('11月28日 也是 11/28', f('11月28日'), 'date:11/28');
  eq('28 号只给日子', f('28号'), 'dom:28');
  eq('09:00 认成九点整', f('09:00 开会'), 'hour:9 min:0');
  eq('九点半是九点三十', f('九点半'), 'hour:9 min:30');
  eq('下午一点半就是 13:30', f('下午一点半'), 'hour:13 min:30');
  eq('晚上八点是二十点', f('晚上八点'), 'hour:20');
  eq('周六十点是十点，不是六十点', f('周六十点'), 'hour:10 week:6');
  eq('周六', f('周六'), 'week:6');
  eq('星期天算周日', f('星期天'), 'week:7');
  eq('三天', f('写三天'), 'days:3');
  eq('十二点是十二点，不是十二天', f('十二点'), 'hour:12');
}

/* ------------------------------------------------------------------ */
console.log('\n── 2. 改写通过了才许发出去 ──');
/* ------------------------------------------------------------------ */
{
  eq('口语说同一天同一时刻：放行', wording.lint('行，周六早上九点，爬山。到点我提你。', LINE, { max: 200 }), null);
  eq('原样照抄也算合规（只是不好看）', wording.lint(LINE, LINE, { max: 200 }), null);
  eq('换成周日：拦下', wording.lint('行，周日早上九点，爬山。', LINE, { max: 200 }), 'fact:week:7');
  eq('钟点挪到十点：拦下', wording.lint('记下了，周六十点去爬山。', LINE, { max: 200 }), 'fact:hour:10');
  eq('日期换成 11/29：拦下', wording.lint('11/29 周六去爬山。', LINE, { max: 200 }), 'fact:date:11/29');
  eq('日子换成 28 号：放行（同一天）', wording.lint('28 号周六九点去爬山。', LINE, { max: 200 }), null);
  eq('事实有日子、改写不提哪天：拦下', wording.lint('记下了，去爬山这件事我记着了。', LINE, { max: 200 }), 'lost-when');
  // 模板里的钟点常常只是举例（"比如下午三点"）：改写不念这个例子是对的，不能拦
  eq('钟点只在例子里：不提也放行', wording.lint('明天去打球啊，几点？说个时间我就记上。',
    '明天 · 去打球了。几点？给我个时间点就记上，比如"下午三点"。', { max: 200 }), null);
  eq('自己多问一句：拦下', wording.lint('行，周六九点爬山。要不要我帮你查天气？', LINE, { max: 200 }), 'extra-ask');
  eq('冒出"系统/档案"：拦下', wording.lint('系统已把这条写进档案。', LINE, { max: 200 }), 'banned-word');
  eq('空话：拦下', wording.lint('好的。', LINE, { max: 200 }), 'too-short');
  eq('太长：拦下', wording.lint('行，' + '周六早上九点去爬山，'.repeat(20), LINE, { max: 60 }), 'too-long');

  // 原句有两处问，改写也问两处：放行
  const ask = '这周末（11/28–11/29） · 去爬山。周六还是周日？几点？说个具体时间就记上。';
  eq('原来是两问，改写成两问：放行', wording.lint('周末爬山好啊。周六还是周日？几点，你说一声我就记上。', ask, { max: 200 }), null);
  eq('13:30 说成"下午一点半"：放行', wording.lint('明天下午一点半，高程考试。', '明天有 1 件：13:30 · 有高程考试。', { max: 200 }), null);
  eq('13:30 说成"下午两点半"：拦下', wording.lint('明天下午两点半，高程考试。', '明天有 1 件：13:30 · 有高程考试。', { max: 200 }), 'fact:hour:14');
  eq('原来是两问，改写成三问：拦下', wording.lint('周末爬山？周六还是周日？几点？', ask, { max: 200 }), 'extra-ask');
}

/* ------------------------------------------------------------------ */
(async () => {
  console.log('\n── 3. 说不好就退回原句 ──');
  /* ------------------------------------------------------------------ */
  {
    stub = '行，周六早上九点，爬山。到点我提你一句。';
    wording.reset();
    eq('模型写得合规就用它', await wording.say(LINE, ST, {}), stub);

    // 每换一个桩都要清缓存，否则拿到的是上一条的改写
    stub = '行，周日早上九点，爬山。';
    wording.reset();
    eq('模型改了日子：退回原句', await wording.say(LINE, ST, {}), LINE);

    stub = '系统已记录该日程，请查看档案。';
    wording.reset();
    eq('模型说系统话：退回原句', await wording.say(LINE, ST, {}), LINE);

    stubErr = new Error('LLM_500');
    wording.reset();
    eq('模型报错：退回原句', await wording.say(LINE, ST, {}), LINE);
    stubErr = null;

    let called = 0;
    llm.chat = async () => { called++; return '行，周六九点爬山。'; };
    llm.available = () => false;
    eq('没配模型：原样返回', await wording.say(LINE, ST, {}), LINE);
    eq('没配模型：根本没发请求', called, 0);
    llm.available = () => true;

    const long = '一、先写结论。二、方法照抄。三、发现留到明早。'.repeat(8);
    eq('太长的句子不改（' + long.length + ' 字）', await wording.say(long, ST, {}), long);
    const multi = '查到了三条新闻。\n\n记下了：11/28 周六 09:00 · 去爬山。';
    eq('多段的句子不改', await wording.say(multi, ST, {}), multi);

    let n = 0;
    llm.chat = async () => { n++; return '行，周六早上九点，爬山。到点我提你一句。'; };
    wording.reset();
    await wording.say(LINE, ST, {});
    await wording.say(LINE, ST, {});
    eq('同一句话只问模型一次（缓存）', n, 1);
  }

  /* ---------------------------------------------------------------- */
  console.log('\n── 4. 提示词：给的是说法，不是事实 ──');
  /* ---------------------------------------------------------------- */
  {
    const p = wording.prompt(LINE, ST, { max: 150 });
    ok('带助手名字', p.includes('夏洛特'));
    ok('带风格名', p.includes('简洁干脆'));
    ok('带事实原文', p.includes('11/28 周六 09:00'));
    ok('写明事实不许改', /一个字都不许改/.test(p));
    ok('写明问句不能多', /最多问几处/.test(p));
    ok('写明不许照抄', /原样抄一遍/.test(p));
    ok('写明不许说系统话', /不许提"系统"/.test(p));
    ok('给了长度上限', p.includes('150 字'));
    ok('给了范本', (p.match(/^事实：/gm) || []).length >= 2);
    ok('只要一句话，不要解释', /只输出你要说的那一句/.test(p));
  }

  /* ---------------------------------------------------------------- */
  console.log('\n── 5. 接线：短句先过措辞层，不在线就照模板 ──');
  /* ---------------------------------------------------------------- */
  {
    const SRV = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const PROMPT = fs.readFileSync(path.join(__dirname, '..', 'lib', 'prompts.js'), 'utf8');
    const OFF = fs.readFileSync(path.join(__dirname, '..', 'lib', 'offline.js'), 'utf8');
    ok('server 引入了措辞层', /require\('\.\/lib\/wording'\)/.test(SRV));
    ok('有一层"先改写再念"的短句入口', /async function speakLine\(/.test(SRV));
    /*
     * 改写要等一次模型往返（两秒上下），而他正在等这句结果。
     * 所以只让"需要人味"的那几处走措辞层（改期/补时间/问句/本地模板那句），
     * 其余照本地模板念——事实由本地定死，说法才交出去。
     * 每一句都改写就等于把最要紧的等待又拖长一截。
     */
    ok('改期/补时间/问句这几处走措辞层', (SRV.match(/await speakLine\(/g) || []).length >= 4,
      (SRV.match(/await speakLine\(/g) || []).length);
    ok('本地引擎那句话也过一遍', /wording\.say\(a\.text/.test(SRV));
    ok('改写后消息标记为大模型引擎', /voiced \? 'llm' : 'local'/.test(SRV));
    ok('提示词里不再教它把拆词说出来', !/允许把这套拆法说给用户听/.test(PROMPT));
    ok('提示词里明说拆词只在心里', /一个字都不说出口/.test(PROMPT));
    ok('提示词里有"聊天的时候"', /【聊天的时候，别当客服】/.test(PROMPT));
    ok('提示词里有"别像个复读机"', /【别像个复读机】/.test(PROMPT));
    ok('离线模板还在（模型不在线时的兜底）', /记下了/.test(OFF));
  }

  console.log('\n' + (fail === 0 ? '全部通过' : '有失败') + '：' + pass + ' 项通过，' + fail + ' 项失败\n');
  if (fail) process.exitCode = 1;
  llm.chat = realChat;
  llm.available = realAvailable;
})();
