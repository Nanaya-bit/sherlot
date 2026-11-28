'use strict';
/**
 * 他质疑的是"我说的那个说法"
 *  — 「这个不是舞台剧吧」「这不是游戏吗」「明明是沉浸式的吧」
 *
 * 以前这类句子没有一层认得出：
 *   - 它带否定、又没有"你确定""我什么时候说过"这种话术，doubt 那层套不上；
 *   - 于是掉进纠错层，被当成"这条不要了"，回一句"好，这条不往档案里记"
 *     （措辞层再润一下就是"行，那这条就算了，本子上不留"）——
 *     他是在说"你上一句说错了"，得到的却是"那我把这条撤了"。
 *
 * 他要的不是撤单，是把话说对：**去外面核一下，我错在哪儿，正确的是什么**。
 *
 * 这一层只做三件事：这句是不是在质疑一个说法、质疑的是哪个词、
 * 该拿什么词去搜。查回来之后怎么说，交给模型（见 prompts 里那一段）。
 *
 * 一条边界：只认"某一个东西被说成了什么"，不认"我今天累不累"这类自述，
 * 也不认拿日子和档案发问的句子（"你确定是周日吗""我什么时候说过"），
 * 那些由 doubt / correct 各管各的。
 */

/* 去掉句尾那句"你再查查""别搜了"——它不影响判断，留着会让正则对不上句尾 */
const REQUEST_TAIL = /[，,、\s]*(?:你)?(?:再)?(?:仔细)?(?:查查|查一下|搜搜|搜一下|看看|核实一下|确认一下|核对一下|别搜了|不用搜|别查了|不用查了?)[。.!！?？~～\s]*$/;

/* 日子、钟点：这类质疑归 doubt（"你确定是周日吗"不是外部事实） */
const TIME = /今天|明天|后天|昨天|前天|大后天|周[一二三四五六日天]|星期|礼拜|上午|下午|晚上|早上|中午|凌晨|几点|\d+\s*点|\d+\s*号|[本下这那上]周|[本下这那]个月|月底|月初|周末|工作日|假期|放假|节假/;
/* 档案、记忆：这类质疑归 doubt / correct */
const MEM = /说|讲|提|记|档案|日程|提醒|安排|日历|本子|备忘|意思|故意|可能/;
/* 自述：主语是"我/咱"的，是在说自己，不是外部事实 */
const SELF = /(?:我|咱|俺)$/;

const PATTERNS = [
  // 是 X 才对吧 / 应该叫 X 吧（先认，免得"才对吧"被下面那条吞成 X才对）
  /([^，,。！!？?\s吧吗嘛呀啊么]{2,16})\s*才(?:对|是)(?:吧|啊|呀)?\s*[?？]?\s*$/,
  // 明明是 X 吧 / 其实是 X 啊 / 本来就是 X
  /(?:明明|其实|本来)(?:是|就是|叫|算)\s*([^，,。！!？?\s吧吗嘛呀啊么]{2,14})\s*(?:吧|吗|嘛|呀|啊|么)?\s*[?？]?\s*$/,
  // 你确定是 X ？/ 你肯定这是 X 吧
  /(?:确定|肯定|敢肯定)(?:这|那|它)?(?:是|叫|就是)\s*([^，,。！!？?\s吧吗嘛呀啊么]{2,14})\s*(?:吧|吗|嘛|么)?\s*[?？]?\s*$/,
  // 这个不是 X 吧 / 这不是 X 吗 / 它不像是 X
  /(?:不是|不像是|不像|应该不是|并不是|不该是)\s*([^，,。！!？?\s吧吗嘛呀啊么]{2,14})\s*(?:吧|吗|嘛|呀|啊|么)?\s*[?？]?\s*$/
];

/** 抓回来的词清一遍：去掉"这不是""就是"这类壳，只剩被质疑的那个说法 */
function normWord(w) {
  return String(w || '')
    .replace(/^(?:这|那|它|他|她|个|是|就是|算是|算|叫|不是|不像是|不像|应该|其实|明明|本来|并不|根本|才)+/, '')
    .replace(/(?:才|而已|的|了)+$/, '')
    .trim();
}

function isThing(word) {
  if (!word || word.length < 2) return false;
  if (TIME.test(word) || MEM.test(word)) return false;
  if (/^[我咱你您]/.test(word)) return false;
  return true;
}

/**
 * 这句是不是在质疑我说的某个说法。
 * @returns {{word:string, at:number}|null}
 */
function challenge(text) {
  let t = String(text || '').trim();
  if (!t || t.length > 40) return null;
  if (REQUEST_TAIL.test(t)) t = t.replace(REQUEST_TAIL, '');
  for (const re of PATTERNS) {
    const m = re.exec(t);
    if (!m) continue;
    // 「我不是很喜欢吃辣吧」「咱不是学生」：主语是他自己，不是外部说法
    if (SELF.test(t.slice(0, m.index))) continue;
    const word = normWord(m[1]);
    if (!isThing(word)) continue;
    return { word, at: m.index };
  }
  return null;
}

function isChallenge(text) {
  return !!challenge(text);
}

/**
 * 他质疑的那件事叫什么名字（从我上一句里找）。
 * 「《Unstable Universe》今晚看不了，那是舞台剧」→ Unstable Universe
 *
 * 只认三种：书名号/引号里的名字、英文名、我给那句话的主语。
 * 找不到就交回去——宁可让模型自己搜，也别拿"舞台剧"三个字去撞。
 */
function subjectOf(said) {
  const t = String(said || '');
  if (!t) return '';
  const quoted = [];
  const re = /《([^》]{1,40})》|「([^」]{1,30})」|“([^”]{1,30})”|"([^"]{1,30})"/g;
  let m;
  while ((m = re.exec(t))) quoted.push(m[1] || m[2] || m[3] || m[4]);
  if (quoted.length) return pickName(quoted[quoted.length - 1]);
  // 英文名（Unstable Universe / Project Hail Mary）
  m = t.match(/([A-Za-z][A-Za-z0-9 .:_&'\-]{2,40}?)\s*(?:是|就是|属于|算是|将于|在)/);
  if (m) return pickName(m[1]);
  return '';
}

function pickName(s) {
  return String(s || '')
    .replace(/[《》「」“”"']/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40);
}

/**
 * 这一句要不要去外面核、核什么。
 * @param {string} text 他这一句
 * @param {{lastAsst?:string}} [opt] 我上一句（要找他说的是哪个东西）
 * @returns {{word:string, subject:string, query:string, strong:boolean}|null}
 */
function check(text, opt) {
  const hit = challenge(text);
  if (!hit) return null;
  const userSubj = subjectOf(text);
  const subject = userSubj || subjectOf(opt && opt.lastAsst);
  // 有名字才敢直接去搜；只有一个说法（"这个不是舞台剧吧"）时词太泛，
  // 交给模型定，别拿"舞台剧"三个字白跑一趟
  const said = String((opt && opt.lastAsst) || '');
  // 我上一句里真说过这个词（"那是舞台剧"），那这句就是在挑我这句话——必须去核
  const mine = !!said && said.includes(hit.word);
  const query = subject
    ? (subject.replace(/\s+/g, ' ').trim() + ' ' + hit.word).slice(0, 80)
    : hit.word.slice(0, 60);
  return { word: hit.word, subject, query, mine, strong: !!subject && mine };
}

module.exports = { check, isChallenge, challenge, subjectOf, normWord };
