'use strict';
/**
 * Sherlot 档案库 —— 支持多个互不干扰的助手
 *
 * 默认助手仍是 data/state.json（老档案原地不动）；之后新建的助手落在
 * data/assistants/<id>/state.json。消息、线索、日程、上传的文件、做出来的
 * Office 文件全在各自目录里，互相看不见。
 *
 * 为什么不用"全局 active 变量"：
 * 一轮对话要 await 模型、await 工具，中途别的助手随时可能插进来。全局变量
 * 在 await 之后就被改掉了，那半句话就会写进别人的档案。这里用
 * AsyncLocalStorage 把"这一份档案"钉在整条异步链上，一步都不会串。
 */
const fs = require('fs');
const path = require('path');
const { AsyncLocalStorage } = require('async_hooks');
const agenda = require('./agenda');
const kind = require('./kind');
const persona = require('./persona');
const workshop = require('./workshop');
const plan = require('./plan');
const asr = require('./asr');
const platform = require('./platform');
const theme = require('./theme');
const topic = require('./topic');

// 测试时可用 SHERLOT_DATA 指到临时目录，绝不碰真档案
const DATA_DIR = process.env.SHERLOT_DATA || path.join(__dirname, '..', 'data');
const DEFAULT_ID = 'main';
const REG_FILE = path.join(DATA_DIR, 'assistants.json');
const CFG_FILE = path.join(DATA_DIR, 'config.json');
// 背景图只有一张，而且是"这台机器的界面偏好"，所以和 config 放同一层，不跟助手走
const WALL_FILE = path.join(DATA_DIR, 'wallpaper.jpg');

const DIMENSIONS = [
  { key: 'identity', label: '身份与学历', code: 'IDN' },
  { key: 'location', label: '地理与半径', code: 'GEO' },
  { key: 'health', label: '身体与健康', code: 'HLT' },
  { key: 'personality', label: '性格与情绪', code: 'PSN' },
  { key: 'interest', label: '兴趣与口味', code: 'INT' },
  { key: 'routine', label: '作息与节奏', code: 'RTN' },
  { key: 'social', label: '关系与社交', code: 'SOC' },
  { key: 'skill', label: '技能与工具', code: 'SKL' },
  { key: 'finance', label: '消费与预算', code: 'FIN' },
  { key: 'environment', label: '设备与环境', code: 'ENV' }
];
const DIM_KEYS = new Set(DIMENSIONS.map(d => d.key));

function uid(prefix) {
  return (prefix || 'x') + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}
function nowISO() { return new Date().toISOString(); }

/** 旁路留下的对话最多存这么多条：它只是"别当场消失"，不是第二个档案 */
const KEPT_MAX = 120;

function defaultState() {
  return {
    version: 1,
    createdAt: nowISO(),
    config: {
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat',
      apiKey: '',
      searchProvider: 'auto',
      searchKey: '',
      // 语音转写：留空就借主连接；主连接不能转写时，语音只用浏览器自带的识别
      asrBaseUrl: '',
      asrModel: '',
      asrKey: ''
    },
    user: { name: null, city: null },
    // 这个助手是谁：叫什么、什么性别、怎么说话、怎么称呼你
    persona: { name: persona.DEFAULT_NAME, gender: persona.DEFAULT_GENDER, style: persona.DEFAULT_STYLE, userName: '' },
    clues: [],
    reminders: [],
    // 他手动改过类别的那些说法：{ key:'开题', cat:'study' }。
    // 只记"事本身"那几个字，下次同类说法直接照着归，不用他再改一遍。
    catHints: [],
    messages: [],
    /*
     * 旁路里被留下来的那几段：在对话里看得见，但不进 messages，
     * 也就不参与推理、不计线索、不画像——「留下」只是别让它当场消失，
     * 不等于「记进档案」。见 keepMessages()
     */
    kept: [],
    // 工坊：三个模块各存一份对话，只干活用，永远不当"档案"去推理
    workshop: workshop.empty(),
    probes: [],
    // 待补一句的日程：「明天要交报告」这种点还没定的，先挂在这儿，
    // 等他说出"九点"再落库。落盘是为了刷新/关页面之后这句话还认得上。
    pending: null,
    /*
     * 进一步询问：他刚说的这件事还差几个具体的事（什么球、几点、什么水平），
     * 一次问完、他答一句就补一格。和 pending 分开，是因为它可以一次挂三问，
     * 而且答上来的东西进的是档案（clues），不是日程。
     */
    deep: null,
    /*
     * 推送链：第一件递完之后，还想接着追问下一件（见 lib/offer.js）。
     * 存下来是为了刷新页面、隔两句话之后再答"要"，链还接得上。
     */
    chain: null,
    deepAt: null,     // 上一次开问的时刻：用来隔开两问，别追着问
    deepDone: {},     // 问过的话题 → 时间：同一个话题三天内不再问
    deepMute: {},     // 他说过"不想说"的话题 → 时间：以后不碰
    reasonings: [],
    files: [],
    docs: [],
    pushes: [],
    pushLog: {},
    env: { reports: [] },
    insight: { mood: '', summary: '', at: null },
    // 情绪读数：只留"读到过什么"，不留原话，也不当性格档案用
    moods: [],
    stats: { messages: 0 }
  };
}

/* ---------------- 全局连接配置 ---------------- */

/**
 * 模型地址、Key、搜索配置是"这台机器怎么连网"，不是"这个助手记得什么"。
 * 所以它只有一份：换个助手不用重新填 Key。
 */
function readCfg() {
  const base = defaultState().config;
  try {
    if (fs.existsSync(CFG_FILE)) {
      return Object.assign(base, JSON.parse(fs.readFileSync(CFG_FILE, 'utf8')));
    }
  } catch (e) { console.error('[store] 配置读不出来：', e.message); }
  // 迁移：老用户的 Key 写在默认助手的 state.json 里，别让他重填
  try {
    const f = path.join(DATA_DIR, 'state.json');
    if (fs.existsSync(f)) {
      const raw = JSON.parse(fs.readFileSync(f, 'utf8'));
      if (raw.config && raw.config.apiKey) return Object.assign(base, raw.config);
    }
  } catch (_) { }
  return base;
}

let globalCfg = readCfg();

/*
 * 主题色是「这台机器上的界面偏好」，和模型配置不是一回事：
 * 模型配置跟着连接走，主题只跟人走（换助手也不该换掉颜色）。
 * 同一份 config.json 里单开一个 ui 字段存，读的时候从 config 上摘掉，
 * 免得它混进 state.config 被当成模型参数。
 */
let globalTheme = theme.normalize(globalCfg.ui && globalCfg.ui.theme);
// 背景图：{ hex:'主色调', lum:平均亮度 0~1, at:上传时刻 }。图本身落在 wallpaper.jpg
let globalWall = theme.normalizeWall(globalCfg.ui && globalCfg.ui.wall);
delete globalCfg.ui;

function writeCfg(cfg) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = CFG_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(Object.assign({}, cfg, {
      ui: { theme: globalTheme, wall: globalWall }
    }), null, 2), 'utf8');
    fs.renameSync(tmp, CFG_FILE);
  } catch (e) { console.error('[store] 配置写入失败：', e.message); }
}

/** 当前主题 id（认不出的一律回落默认） */
function themeOf() { return globalTheme; }

/**
 * 局域网口令
 * 存在 config.json 里（不跟助手走——它是"这台机器"的门禁，不是某个助手的）。
 * 不用 save()：那是 150ms 防抖的，口令要在开服那一刻就落盘，
 * 否则第一次启动的窗口刚打印出口令、文件里还没有，重启就换了一个。
 */
function lanKeyOf() {
  return String((globalCfg && globalCfg.lanKey) || '');
}

function setLanKey(v) {
  const k = String(v || '').trim().slice(0, 24);
  if (!k) return '';
  globalCfg.lanKey = k;
  writeCfg(globalCfg);
  return k;
}

/** 换主题：立刻落盘，刷新、重启、换助手都还在 */
function setTheme(id) {
  globalTheme = theme.normalize(id);
  writeCfg(globalCfg);
  return globalTheme;
}

/**
 * 当前壁纸。文件被人删了就当没设过——宁可回到默认底，也不给一块打不开的黑。
 */
function wallOf() {
  if (!globalWall) return null;
  try {
    if (!fs.statSync(WALL_FILE).isFile()) return null;
  } catch (_) { return null; }
  return Object.assign({}, globalWall);
}

/** 给前端的壁纸：地址带上 at 当版本号，换一张立刻拿到新图，不用清缓存 */
function wallPublic() {
  const w = wallOf();
  if (!w) return null;
  const vars = theme.wallVars(w.hex, w.lum);
  return Object.assign({}, w, {
    url: '/api/ui/wallpaper?v=' + w.at,
    vars,
    css: Object.keys(vars).map(k => k + ':' + vars[k]).join(';')
  });
}

/**
 * 存一张新壁纸。裁剪、缩放、压 JPEG 都在浏览器里做完，服务器只负责：
 * 认一下确实是 JPEG、落盘、把主色和亮度记进 config.json。
 */
function setWall(buf, hex, lum) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = WALL_FILE + '.tmp';
  fs.writeFileSync(tmp, buf);
  fs.renameSync(tmp, WALL_FILE);
  globalWall = theme.normalizeWall({ hex, lum, at: Date.now() }) || null;
  writeCfg(globalCfg);
  return wallPublic();
}

/** 恢复默认背景：文件删掉，记录清掉，主题色还是原来那张卡 */
function clearWall() {
  globalWall = null;
  try { fs.unlinkSync(WALL_FILE); } catch (_) { }
  writeCfg(globalCfg);
  return null;
}

function wallFile() { return WALL_FILE; }

/* ---------------- 助手：目录、注册表、上下文 ---------------- */

/** 默认助手原地用 DATA_DIR；新助手各自一个子目录 */
function dirOf(id) {
  return id === DEFAULT_ID ? DATA_DIR : path.join(DATA_DIR, 'assistants', String(id));
}

function readReg() {
  try {
    if (fs.existsSync(REG_FILE)) {
      const raw = JSON.parse(fs.readFileSync(REG_FILE, 'utf8'));
      const list = Array.isArray(raw.list) ? raw.list.filter(a => a && a.id) : [];
      if (list.length) {
        const active = list.some(a => a.id === raw.activeId) ? raw.activeId : list[0].id;
        return { activeId: active, list };
      }
    }
  } catch (e) {
    console.error('[store] 助手清单读不出来：', e.message);
  }
  // 第一次跑：把已有档案认作默认助手，一条线索都不动
  return {
    activeId: DEFAULT_ID,
    list: [{ id: DEFAULT_ID, name: '夏洛特', createdAt: nowISO(), builtin: true, counts: {} }]
  };
}

let reg = readReg();

// 默认助手别跟品牌名撞车：顶部已经写着 Sherlot 了
const LEGACY_NAMES = ['Sherlot', '谢洛特', '维多里奥', 'Vittorio'];
const mainItem = reg.list.find(a => a.id === DEFAULT_ID);
if (mainItem && LEGACY_NAMES.includes(mainItem.name)) { mainItem.name = '夏洛特'; writeReg(); }

function writeReg() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = REG_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(reg, null, 2), 'utf8');
    fs.renameSync(tmp, REG_FILE);
  } catch (e) { console.error('[store] 助手清单写入失败：', e.message); }
}

function nameOf(id) {
  const a = reg.list.find(x => x.id === id);
  return a ? a.name : '夏洛特';
}

/** 注册表里的名字（loadState 早期要用，不能依赖 rec） */
function personaNameOf(id) {
  const a = reg.list.find(x => x.id === id);
  return (a && a.name) || persona.DEFAULT_NAME;
}

/**
 * 一个助手 = 一份内存档案 rec。
 * fileTexts / timer / lastBatch 全都挂在 rec 上——上传的正文、待写入的节流器、
 * 批量操作的撤销快照，都不会在助手之间串。
 */
const recs = new Map();
const als = new AsyncLocalStorage();

/*
 * 「这一句算谁的」——和助手是同一类问题，所以要另一层 AsyncLocalStorage。
 *
 * 工坊的 active 只说明"工坊那一屏上开着哪个模块"，它进 state.json，会跨刷新、
 * 跨关页面活下来。拿它决定消息去哪儿，就会出现：上一轮没点退出，下一次从主对话
 * 说一句，这句话被上一轮的模块接走了。所以每一句自己声明来处：
 *   'chat'      主对话输入框
 *   'ws:<模块>' 工坊里那个输入框，连模块一起钉死（这一轮中途退出也不会写错格）
 * 没声明（老前端 / 别的调用）才回头看 active，保持原行为。
 */
const scopeAls = new AsyncLocalStorage();

function runScope(scope, fn) { return scopeAls.run(String(scope || ''), fn); }
function scopeNow() { return scopeAls.getStore() || ''; }

function recFor(id) {
  const key = String(id || DEFAULT_ID);
  let rec = recs.get(key);
  if (!rec) {
    rec = {
      id: key,
      dir: dirOf(key),
      state: null,
      fileTexts: new Map(),
      timer: null,
      lastBatch: null,
      // 局内旁路：只活在这台服务的内存里。不进 state，不落盘，退出即清空
      eph: { on: false, messages: [], docs: [], since: null }
    };
    recs.set(key, rec);
  }
  return rec;
}

/**
 * 交付物改版迁移：只换"我们自己那份旧模板，且版本旧"的。
 *
 * 老档案里的交付物有两种来源，长得很像，得分清楚：
 *   - 我们按模板生成的（标题就是那四份模板名："行动清单"这样）
 *   - 模型按他当时那句话现写的（"四级考前90分钟行动单"这种）
 * 后者是干货，不能碰；只把前者换成新版按这件事拆的那份。
 *
 * 换完把状态退回 'local'，模型在线时还能再往上细化一层。
 */
const OLD_PAYLOAD_TITLES = new Set([
  '行动清单',
  '学位论文通用骨架（同济版）',
  '调研报告骨架',
  '上海甜品地图（按你的口味挑）'
]);

function migratePayloads(list) {
  for (const r of list) {
    if (!r || r.vague || !r.payload) continue;
    if (r.payload.from === 'llm') continue;
    if (Number(r.payload.v || 0) >= plan.V) continue;
    // 认不出是旧模板的（多半是模型写的），一律不动
    if (!r.payload.from && !OLD_PAYLOAD_TITLES.has(String(r.payload.title || ''))) continue;
    const next = plan.build(r);
    if (!next || !next.sections.length) continue;
    r.payload = next;
    r.payloadStatus = 'local';
    r.payloadTried = false;
  }
}

function loadState(id) {
  const file = path.join(dirOf(id), 'state.json');
  try {
    fs.mkdirSync(dirOf(id), { recursive: true });
    if (!fs.existsSync(file)) return defaultState();
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const st = Object.assign(defaultState(), raw, {
      config: Object.assign(defaultState().config, raw.config || {}),
      user: Object.assign(defaultState().user, raw.user || {}),
      // 老档案没有 persona：按默认补齐，名字对齐注册表里那一份
      persona: persona.normalize(Object.assign({ name: personaNameOf(id) }, raw.persona || {})),
      env: Object.assign({ reports: [] }, raw.env || {}),
      insight: Object.assign({ mood: '', summary: '', at: null }, raw.insight || {}),
      stats: Object.assign({ messages: 0 }, raw.stats || {}),
      probes: Array.isArray(raw.probes) ? raw.probes : [],
      pending: (raw.pending && typeof raw.pending === 'object') ? raw.pending : null,
      // 进一步询问：老档案没有这几栏，补空的；会话本身不做格式校验，
      // 真用的时候按 askedAt 过期，坏掉的一律当没有
      deep: (raw.deep && typeof raw.deep === 'object' && Array.isArray(raw.deep.items)) ? raw.deep : null,
      // 推送链：老档案没有这一栏，补空的；过期的由 offer.turn 自己判
      chain: (raw.chain && typeof raw.chain === 'object') ? raw.chain : null,
      deepAt: raw.deepAt || null,
      deepDone: (raw.deepDone && typeof raw.deepDone === 'object') ? raw.deepDone : {},
      deepMute: (raw.deepMute && typeof raw.deepMute === 'object') ? raw.deepMute : {},
      reasonings: Array.isArray(raw.reasonings) ? raw.reasonings : [],
      files: Array.isArray(raw.files) ? raw.files : [],
      docs: Array.isArray(raw.docs) ? raw.docs : [],
      pushes: Array.isArray(raw.pushes) ? raw.pushes : [],
      pushLog: (raw.pushLog && typeof raw.pushLog === 'object') ? raw.pushLog : {},
      moods: Array.isArray(raw.moods) ? raw.moods.slice(-160) : [],
      // 老档案没有这一栏：补空数组。旁路留下的那几段只影响对话显示，不影响推理
      kept: Array.isArray(raw.kept) ? raw.kept.slice(-KEPT_MAX) : [],
      // 老档案没有工坊：补一份空的；有的话把坏字段修好（缺模块、active 指向不存在的模块）
      workshop: workshop.normalize(raw.workshop),
      /*
       * 他改过类别之后记下的说法。先洗一遍再用来补算日程——
       * 坏 key、认不出的 cat 一律丢掉，别让脏值改了一整天的颜色。
       */
      catHints: kind.cleanHints(raw.catHints),
      /*
       * 老档案的日程没有类别：读的时候补算一遍（只补空的，不动已有的）。
       * 不在这里落盘——读档案不该有副作用；等他下次改点什么，自然会一起写回去。
       */
      reminders: kind.hydrate(raw.reminders, raw.clues, kind.cleanHints(raw.catHints))
    });
    /*
     * 重启之后接着问的那一问，如果早就没意义了（占位删了、时间定下来了），
     * 就不要再留着——不然一进对话，那句"哪天、几点"又冒出来。
     * 读档案本身不写盘，等下次有改动自然写回去。
     */
    if (st.pending && !pendingAlive(st.pending, st.reminders || [])) st.pending = null;
    /*
     * 交付物改版：老档案里那份放之四海皆准的清单（"手机静音、只推进一个子目标"）
     * 换成本地按这件事拆的新版。模型写过的不动，v 已经是最新的也不动。
     * 同样只在内存里改，下次保存自然写回去。
     */
    migratePayloads(st.reminders || []);
    return st;
  } catch (e) {
    console.error('[store] 档案损坏，已备份并重建：', e.message);
    try { fs.renameSync(file, file + '.broken-' + Date.now()); } catch (_) { }
    return defaultState();
  }
}

function boot(rec) {
  if (!rec.state) {
    rec.state = loadState(rec.id);
    // 同一个对象：谁改了配置，所有助手立刻都用新的
    rec.state.config = globalCfg;
  }
  return rec;
}

/** 当前请求绑定的那份档案；没有上下文时退到"上次用的那个" */
function cur() {
  const rec = als.getStore();
  return rec ? boot(rec) : boot(recFor(reg.activeId));
}
function S() { return cur().state; }
function F() { return cur().fileTexts; }
function getLast() { return cur().lastBatch; }
function setLast(v) { cur().lastBatch = v; }

/* ---------------- 局内旁路（不上账） ---------------- */

/**
 * 旁路模式：聊天和工具照常，但不拆词、不画像、不落库。
 * 这一份是"局内"的，只放在内存里：
 *  - 不进 state.json，所以原档案一个字节都不会改；
 *  - 服务重启、切助手、或者手动关掉，就整段消失；
 *  - 关掉时连内存也清空——用户点它是为了"说过就过"，不是攒着等以后记。
 */
function eph() {
  const rec = cur();
  if (!rec.eph) rec.eph = { on: false, messages: [], docs: [], files: [], since: null };
  if (!Array.isArray(rec.eph.files)) rec.eph.files = [];
  return rec.eph;
}

function isEphemeral() { return !!eph().on; }

/** 旁路留下的那几段（老档案没有就补一个空数组） */
function keptOf() {
  const s = S();
  if (!Array.isArray(s.kept)) s.kept = [];
  return s.kept;
}

/**
 * 把旁路里的某几条留下来。
 *
 * 「留下」只答应一件事：它们继续显示在主对话里，不会在他眼前当场消失。
 * 它**不是**「记进档案」：
 *   - 不进 state.messages，所以下一轮的推理、线索、画像、计数全都不受影响；
 *   - 附件、做出来的文件、结构化卡片一律不跟过来——那些是旁路里的临时物，
 *     留着只会在对话里留下一个点不开的引用。
 * 返回真正留下的条数。
 */
function keepMessages(ids) {
  const e = eph();
  const want = new Set((Array.isArray(ids) ? ids : []).map(String));
  if (!want.size) return 0;
  const picked = e.messages.filter(m => want.has(String(m.id)));
  if (!picked.length) return 0;
  const box = keptOf();
  for (const m of picked) {
    box.push({
      id: uid('msg'),
      role: m.role === 'user' ? 'user' : 'sherlot',
      content: String(m.content || ''),
      at: m.at || nowISO(),
      // 界面上标「旁路留下」，和档案里的话一眼分得开
      kept: true,
      keptAt: nowISO(),
      engine: m.engine || null,
      mood: (m.mood && typeof m.mood === 'object') ? m.mood : null,
      safety: !!m.safety,
      verify: (m.verify && typeof m.verify === 'object') ? m.verify : null,
      fileId: null,
      docs: [],
      payload: null,
      // 旁路本来就不拆词；这里再钉死一次，免得哪天别处算出来的线索跟着溜进来
      clues: []
    });
  }
  if (box.length > KEPT_MAX) S().kept = box.slice(-KEPT_MAX);
  // 「留下」是他点过的一次决定，别等 150ms 的节流：这会儿掉电也得算数
  flush();
  return picked.length;
}

/** 清掉旁路留下的那几段（清空对话时一起清） */
function clearKept() {
  const s = S();
  const n = Array.isArray(s.kept) ? s.kept.length : 0;
  s.kept = [];
  return n;
}

function setEphemeral(on, opts) {
  const e = eph();
  const want = !!on;
  if (want && !e.on) e.since = nowISO();
  if (want && opts && opts.clear) {
    // 只清这一段旁路对话，档案不动
    e.messages = [];
  }
  if (!want) {
    /*
     * 关掉时有三条路，都由调用方说清楚：
     *   keep 是数组 → 把点中的那几条留在对话里（不进档案），其余作废；
     *   keep 是 []（或没给）→ 整段作废，一条不留。
     * 只有第一种会写盘，所以「否」之后档案仍然一个字节都不变。
     */
    if (opts && Array.isArray(opts.keep)) keepMessages(opts.keep);
    e.messages = [];
    e.docs = [];
    e.files = [];
    e.since = null;
  }
  // 旁路和工坊互斥：开了旁路就退出工坊（工坊对话留着，只是不再往里写）
  if (want) {
    const w = S().workshop;
    if (w && w.active) { w.active = null; flush(); }
  }
  e.on = want;
  return ephemeralInfo();
}

/** 给前端看的旁路信息（不含档案内容） */
function ephemeralInfo() {
  const e = eph();
  return {
    on: e.on,
    since: e.since,
    count: e.messages.length,
    // 旁路这一屏的对话也整段给：原来只回传最后 40 条，翻回去就少了一截
    messages: e.on ? e.messages : [],
    // 旁路里传的文件也只活在这一屏，关掉就没了
    files: e.on ? (e.files || []).slice(0, 20).map(pubFile) : []
  };
}

function ephMessages() { return eph().messages; }

/* ---------------- 工坊（只干活，不上账） ---------------- */

/**
 * 工坊和旁路是两回事，别混：
 *  - 旁路在上面：只活在内存里，关掉即焚，连痕迹都不留；
 *  - 工坊在这里：按模块落盘——下次点进同一个模块还要看得见上次的对话，
 *    所以它必须进 state.json；但它永远不参与推理，也不进线索/日程/追问。
 */
function ws() {
  const s = S();
  if (!s.workshop || typeof s.workshop !== 'object') s.workshop = workshop.empty();
  if (!s.workshop.mods || typeof s.workshop.mods !== 'object') s.workshop.mods = {};
  workshop.ids().forEach(id => {
    const c = s.workshop.mods[id];
    if (!c || typeof c !== 'object') s.workshop.mods[id] = { messages: [], files: [], updatedAt: null };
    else {
      if (!Array.isArray(c.messages)) c.messages = [];
      if (!Array.isArray(c.files)) c.files = [];
    }
  });
  if (s.workshop.active && !workshop.get(s.workshop.active)) s.workshop.active = null;
  return s.workshop;
}

function workshopActive() {
  const scope = scopeNow();
  // 这一句明确是从主对话说的：工坊还开着哪个模块都不接
  if (scope === 'chat') return null;
  // 这一句点名了某个模块：就按它，不看 active（中途退出也不挪窝）
  if (scope.indexOf('ws:') === 0) return workshop.get(scope.slice(3));
  return workshop.get(ws().active);
}
function isWorkshop() { return !!workshopActive(); }

/**
 * 进/出工坊。
 * 传 null 或空 → 退出（三个模块的对话全都留着，下次接着看）。
 */
function setWorkshop(modId) {
  const w = ws();
  const want = workshop.norm(modId);
  if (!want) {
    w.active = null;
    flush();   // 进出工坊是状态切换，别等 150ms 的节流：这会儿掉电也得算数
    return workshopInfo();
  }
  // 同一个人不能既在旁路又在工坊：那等于两套"不记账"叠着，用户会以为都不留痕
  if (isEphemeral()) setEphemeral(false);
  w.active = want;
  flush();
  return workshopInfo();
}

/** 只清某一个模块的对话，不动 active，也不动别的模块 */
function clearWorkshop(modId) {
  const w = ws();
  const id = workshop.norm(modId) || w.active;
  if (!id) return workshopInfo();
  w.mods[id].messages = [];
  // 附件跟着这一格一起清：留下的文件既看不见、又占着列表位置
  w.mods[id].files = [];
  w.mods[id].updatedAt = null;
  flush();   // 清空要立刻落盘，不能出现"界面上清了、文件里还在"
  return workshopInfo();
}

/** 给前端看的工坊信息：目录 + 各模块条数 + 当前模块的对话 */
function workshopInfo() {
  const w = ws();
  const active = workshopActive();
  const cell = active ? w.mods[active.id] : null;
  return {
    active: active ? active.id : null,
    modules: workshop.list().map(m => ({
      id: m.id, name: m.name, tag: m.tag, icon: m.icon, hint: m.hint,
      desc: m.desc, placeholder: m.placeholder, openLine: m.openLine, chips: m.chips,
      count: (w.mods[m.id].messages || []).length,
      updatedAt: w.mods[m.id].updatedAt || null,
      lastSay: lastUserLine(w.mods[m.id].messages)
    })),
    // 整段都给：原来这里是 slice(-120)，配合上面的条数上限，刷新一次就少一截
    messages: cell ? cell.messages : [],
    // 本模块传过的附件：刷新后消息里的附件条靠它还原
    files: cell ? (cell.files || []).slice(0, 20).map(pubFile) : [],
    count: cell ? cell.messages.length : 0
  };
}

function lastUserLine(msgs) {
  const list = msgs || [];
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i].role === 'user') return String(list[i].content || '').slice(0, 40);
  }
  return '';
}

function workshopMessages() {
  const w = ws();
  const cell = w.active && w.mods[w.active];
  return cell ? cell.messages : [];
}

/** 当前该拿去当上下文的那些话：工坊里就是本模块的，别的一概不带 */
function visibleMessages() {
  return isWorkshop() ? workshopMessages() : S().messages;
}

/** 把一个请求/一段异步流程钉在某个助手的档案上 */
function run(id, fn) {
  return als.run(recFor(id), fn);
}
function curId() {
  return cur().id;
}

/* ------------------------------------------------------------------ */
/* 按天留底                                                            */
/* ------------------------------------------------------------------ */

const BACKUPS_KEEP = 3;
const BACKUP_RE = /^state-(\d{4})-(\d{2})-(\d{2})\.json$/;
/** 这个进程今天已经给哪个助手留过底了（同一个进程一天只拷一次，免得每 150ms 都去动磁盘） */
const backedOn = new Map();

const dayKey = d => {
  const x = d instanceof Date ? d : new Date(d);
  const p = n => String(n).padStart(2, '0');
  return x.getFullYear() + '-' + p(x.getMonth() + 1) + '-' + p(x.getDate());
};

/**
 * 今天第一次写档案之前，把昨天那份 state.json 拷进 backups/。
 *
 * 为什么要有：原子写只保证"要么旧的、要么新的"，保证不了"我昨天还好好的"。
 * 改坏了、误删了一条线索、程序自己写歪了一次——没有留底就只能认了。
 * 单进程 + 一个 JSON 的项目，三份按天快照就够回退，成本是每天一次 copyFile。
 *
 * 只留最近三份：备份是救命用的，不是归档；多了只会占地方、还容易被人当成真档案。
 */
function backupDaily(rec, file) {
  const today = dayKey(new Date());
  if (backedOn.get(rec.id) === today) return;
  try {
    if (!fs.existsSync(file)) { backedOn.set(rec.id, today); return; }
    const dir = path.join(rec.dir, 'backups');
    const target = path.join(dir, 'state-' + today + '.json');
    if (!fs.existsSync(target)) {
      fs.mkdirSync(dir, { recursive: true });
      fs.copyFileSync(file, target);
    }
    pruneBackups(dir);
    backedOn.set(rec.id, today);
  } catch (e) {
    // 留底失败不能连累存档：这一次就算了，明天再试
    backedOn.set(rec.id, today);
    console.error('[store] 留底失败：', e.message);
  }
}

/** 只留最近三份；认不出的文件一概不碰 */
function pruneBackups(dir) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch (_) { return; }
  const mine = names.filter(n => BACKUP_RE.test(n)).sort().reverse();
  for (const n of mine.slice(BACKUPS_KEEP)) {
    try { fs.unlinkSync(path.join(dir, n)); } catch (_) { }
  }
}

/** 给界面 / 排查用：这台机器上现有哪几份底 */
function backupsOf(id) {
  const dir = path.join(dirOf(id || curId()), 'backups');
  let names = [];
  try { names = fs.readdirSync(dir); } catch (_) { return []; }
  return names.filter(n => BACKUP_RE.test(n)).sort().reverse().map(name => {
    const full = path.join(dir, name);
    let bytes = 0;
    try { bytes = fs.statSync(full).size; } catch (_) { }
    return { name, path: full, bytes };
  });
}

function flushRec(rec) {
  if (!rec.state) return false;
  try {
    fs.mkdirSync(rec.dir, { recursive: true });
    const file = path.join(rec.dir, 'state.json');
    const tmp = file + '.tmp';
    // 先给"今天开工前的那一份"留个底，再覆盖（只在今天第一次写时做）
    backupDaily(rec, file);
    fs.writeFileSync(tmp, JSON.stringify(rec.state, null, 2), 'utf8');
    fs.renameSync(tmp, file);
  } catch (e) {
    console.error('[store] 写入失败：', e.message);
    return false;
  }
  // 主档案已提交。附属配置或助手清单写失败，不能把已存的日程当成没存。
  try {
    if (rec.state.config) writeCfg(rec.state.config);
    // 顺手把条数记进清单，助手列表就不用去读每个档案
    const item = reg.list.find(a => a.id === rec.id);
    if (item) {
      // clues 数"还作数的"（与档案页同一个口径），另给一个 cluesAll 说明改口掉的有几条
      const live = (rec.state.clues || []).filter(c => c && !c.supersededAt).length;
      item.counts = {
        messages: (rec.state.messages || []).length,
        clues: live,
        cluesAll: (rec.state.clues || []).length,
        reminders: (rec.state.reminders || []).length
      };
      item.touchedAt = nowISO();
      writeReg();
    }
  } catch (e) { console.error('[store] 更新附属清单失败：', e.message); }
  return true;
}

function flush() { return flushRec(cur()); }

// 日程事件和成功话术都只能在这次同步提交之后发出。失败时也恢复被改期或吸收的旧条目。
function commitReminders(change) {
  const rec = cur();
  const st = rec.state;
  const before = structuredClone({ reminders: st.reminders, pending: st.pending, catHints: st.catHints });
  try {
    const value = change();
    if (flushRec(rec)) {
      if (rec.timer) { clearTimeout(rec.timer); rec.timer = null; }
      return { ok: true, value };
    }
  } catch (e) { console.error('[store] 提交日程失败：', e.message); }
  Object.assign(st, before);
  return { ok: false };
}

/**
 * 只给测试用：把内存里的档案全部丢掉
 * 否则 process.on('exit') 会在临时目录删掉之后又把它写回来
 */
function dispose() {
  for (const rec of recs.values()) {
    if (rec.timer) { clearTimeout(rec.timer); rec.timer = null; }
    rec.state = null;
    rec.fileTexts = null;
  }
  recs.clear();
}

function save() {
  const rec = cur();
  if (rec.timer) return;
  rec.timer = setTimeout(() => { rec.timer = null; flushRec(rec); }, 150);
}

process.on('exit', () => {
  for (const rec of recs.values()) {
    if (rec.timer) { clearTimeout(rec.timer); rec.timer = null; }
    flushRec(rec);
  }
});
process.on('SIGINT', () => { process.exit(0); });

/* ---------------- 助手的增删改查 ---------------- */

/** 已经装进内存的助手直接数，没装过的用落盘时记下的数 */
function countsOf(a) {
  const rec = recs.get(a.id);
  if (rec && rec.state) {
    const live = (rec.state.clues || []).filter(c => c && !c.supersededAt).length;
    return {
      messages: (rec.state.messages || []).length,
      clues: live,
      cluesAll: (rec.state.clues || []).length,
      reminders: (rec.state.reminders || []).length
    };
  }
  const c = a.counts || {};
  // 老清单里没有 cluesAll：只有 clues（当时数的是原始条数）就按"没有改口"处理
  return { cluesAll: c.clues || 0, ...c };
}

function listAssistants() {
  const here = cur().id;
  return reg.list.map(a => ({
    id: a.id,
    name: a.name,
    gender: persona.fixGender(a.gender),
    style: persona.fixStyle(a.style),
    createdAt: a.createdAt,
    builtin: !!a.builtin,
    active: a.id === here,
    counts: countsOf(a),
    touchedAt: a.touchedAt || a.createdAt
  }));
}

/**
 * 新建一个助手：全新档案，零记忆。
 * 只继承"连接参数"（模型地址、模型名、API Key、搜索配置）——
 * 不继承任何线索、消息、日程、文件，否则就不叫全新了。
 */
function createAssistant(opt) {
  const o = opt || {};
  const id = uid('a');
  const st = defaultState();
  st.config = globalCfg;      // 共用连接配置
  st.createdAt = nowISO();

  // 新建时填的三件事：叫什么、什么性别、怎么说话（还有怎么称呼你）
  const p = persona.normalize({
    name: o.name, gender: o.gender, style: o.style, userName: o.userName
  });
  st.persona = p;
  if (p.userName) st.user.name = p.userName;

  const rec = recFor(id);
  rec.state = st;
  rec.dir = dirOf(id);
  flushRec(rec);

  reg.list.push({
    id, name: p.name, gender: p.gender, style: p.style,
    createdAt: nowISO(), counts: { messages: 0, clues: 0, reminders: 0 }
  });
  writeReg();
  return { id, name: p.name, gender: p.gender, style: p.style, userName: p.userName, createdAt: st.createdAt };
}

function renameAssistant(id, name) {
  const a = reg.list.find(x => x.id === id);
  if (!a) return null;
  const n = String(name || '').trim().slice(0, 20);
  if (!n) return null;
  a.name = n;
  writeReg();
  // 档案里那份也要跟上，否则提示词还按旧名字自称
  const rec = recs.get(String(id));
  if (rec && rec.state && rec.state.persona) {
    rec.state.persona.name = n;
    flushRec(rec);
  }
  return { id, name: n };
}

/** 当前（或指定）助手的人格：名字以注册表为准，其余取档案里的 */
function personaOf(id) {
  const rec = boot(recFor(id || cur().id));
  return persona.normalize(Object.assign({ name: personaNameOf(rec.id) }, rec.state.persona || {}));
}

/** 改性别 / 改风格 / 改称呼（不改名字，名字走 renameAssistant） */
function setPersona(id, patch) {
  const rec = boot(recFor(id || cur().id));
  const cur = persona.normalize(Object.assign({ name: personaNameOf(rec.id) }, rec.state.persona || {}));
  const next = persona.normalize(Object.assign({}, cur, patch || {}));
  rec.state.persona = next;
  if (next.userName) rec.state.user.name = next.userName;
  const a = reg.list.find(x => x.id === rec.id);
  if (a) { a.gender = next.gender; a.style = next.style; writeReg(); }
  flushRec(rec);
  return next;
}

/**
 * 删掉一个助手：目录整体挪进 data/.trash，不直接 rm。
 * 手滑点错还能捞回来，也不会顺手带走别的助手的东西。
 */
function removeAssistant(id) {
  if (id === DEFAULT_ID) return { ok: false, error: '默认助手不能删' };
  const idx = reg.list.findIndex(a => a.id === id);
  if (idx < 0) return { ok: false, error: '没有这个助手' };

  const rec = recs.get(id);
  const dir = dirOf(id);
  let trashed = '';
  try {
    if (fs.existsSync(dir)) {
      const trash = path.join(DATA_DIR, '.trash');
      fs.mkdirSync(trash, { recursive: true });
      trashed = path.join(trash, id + '-' + Date.now().toString(36));
      fs.renameSync(dir, trashed);
    }
  } catch (e) {
    return { ok: false, error: '删不掉：' + e.message };
  }

  if (rec && rec.timer) { clearTimeout(rec.timer); rec.timer = null; }
  recs.delete(id);
  reg.list.splice(idx, 1);
  if (reg.activeId === id) reg.activeId = DEFAULT_ID;
  writeReg();
  return { ok: true, id, trashed, activeId: reg.activeId };
}

function switchAssistant(id) {
  if (!reg.list.some(a => a.id === id)) return { ok: false, error: '没有这个助手' };
  reg.activeId = id;
  writeReg();
  return { ok: true, activeId: id };
}

/** 新会话 = 这个助手的消息清空，线索和日程留着 */
function newSessionFor(id) {
  const target = recFor(id || cur().id);
  const st = target.state || loadState(target.id);
  st.messages = [];
  st.probes = [];
  st.reasonings = [];
  st.pending = null;
  st.deep = null;
  /*
   * 新的一段对话，那些"别追着问"的账也一起清零：
   *   · deepAt  —— 上一问之后至少隔两句。消息都清空了，"两句"永远数不满，
   *                不清就会卡在前两句、怎么问都不开口；
   *   · deepDone —— 这个话题三天内不重复问。清空对话是他主动重新开始，
   *                上次问过（甚至没答）不该把这次也挡住。
   * deepMute 不动：他明确说过"不想说"的那个话题，换一段对话也该尊重。
   */
  st.deepAt = null;
  st.deepDone = {};
  st.insight = { mood: '', summary: '', at: null };
  target.state = st;
  target.lastBatch = null;
  // 立刻落盘：清空之后马上关页面，下次打开也不该还留着旧的那一问
  flushRec(target);
  return { ok: true, id: target.id };
}

/* ---------------- 线索 ---------------- */

function slug(s) {
  return String(s || '').toLowerCase().replace(/[\s\p{P}]/gu, '').slice(0, 24);
}

/**
 * 把一条新来的并进已有那条。
 *
 * 三种关系，处理方式不一样：
 *   · 已确认的事实又被他提到 —— 只记一次印证（hits / corroborated），
 *     绝不改结论。他已经确认过的事，再推一遍不算新发现；
 *   · 推断这次被他亲口说了 —— 转正成事实，标题换成他这次的说法；
 *   · 同一件事换了个说法 —— 合并到原来那条，置信度上升、标题不动。
 * 无论哪种，档案里都只有一条。
 */
function absorbClue(same, input, confidence, quote) {
  // 现场勘查每次刷新都会重复上报，只更新时间，不累加置信度
  if (input.source === 'env') {
    same.at = nowISO();
    save();
    return { clue: same, isNew: false };
  }

  const incomingFact = input.kind === 'fact';
  const wasFact = same.kind === 'fact';
  const title = String(input.title || '').trim().slice(0, 24);
  const before = Number(same.confidence) || 0;
  let replaced = false;

  same.hits = (same.hits || 1) + 1;
  if (!same.firstAt) same.firstAt = same.at || nowISO();
  same.lastSeenAt = nowISO();
  if (!same.topic) same.topic = topic.of(same).key;

  if (wasFact && !incomingFact) {
    /*
     * 事实被推断又碰了一次：这是"印证"，不是"更新"。
     * 置信度只小幅上浮（已经 88% 上下的东西，再涨也涨不到哪去），
     * 单独记一个 corroborated，翻档案时看得出"这条被反复推到过"。
     */
    same.corroborated = (same.corroborated || 0) + 1;
    same.confidence = Math.min(0.99, Math.round((before + (1 - before) * 0.15) * 100) / 100);
  } else if (!wasFact && incomingFact) {
    // 他亲口说了：推断转正。旧标题留在 said 里，翻得到"它以前是这么写的"
    same.kind = 'fact';
    same.upgradedAt = nowISO();
    same.confidence = Math.min(0.99, Math.max(before, confidence, 0.86));
    if (title && slug(title) !== slug(same.title)) {
      same.said = [same.title].concat(same.said || []).filter(Boolean).slice(0, 3);
      same.title = title;
      same.dim = input.dim;
    }
  } else {
    // 同一条结论：置信度随证据累积上升；标题保持第一次的说法
    same.confidence = Math.min(0.99, Math.round((before + (1 - before) * confidence * 0.6) * 100) / 100);
    const moved = title && slug(title) !== slug(same.title);
    if (moved) {
      /*
       * 如果这次说的是更硬、更具体的版本（"上海本地学生或职场人" → "研究生在读"），
       * 标题跟新的走；只是换个措辞的，留在原来那条上，变异记进 said。
       */
      const oldKey = topic.of(same).key;
      const newKey = topic.of({ dim: input.dim, title, detail: input.detail, kind: same.kind }).key;
      if (oldKey !== newKey && confidence > before) {
        same.said = [same.title].concat(same.said || []).filter(Boolean).slice(0, 3);
        same.title = title;
        same.dim = input.dim;
        same.topic = newKey;
        /*
         * 换的不只是标题：这条为什么成立也换了。
         * 旧说法那句"城市决定了机会结构"套在"研究生在读"上是不对的，
         * 而且合并后的置信度不能比新来的那条更低——那是合并，不是打折。
         */
        same.confidence = Math.max(before, confidence);
        if (input.detail) same.detail = String(input.detail).slice(0, 80);
        if (input.reasoning) same.reasoning = String(input.reasoning).slice(0, 100);
        if (input.keyword) same.keyword = String(input.keyword).slice(0, 20);
        replaced = true;
      } else {
        same.said = Array.from(new Set([].concat(same.said || [], title))).slice(0, 3);
      }
    }
  }

  /*
   * 解释跟着"更硬的那次"走，不跟着"更长的那次"走。
   * 以前是谁的 detail 长就用谁的，于是 44% 的"城市决定了机会结构"
   * 会一直盖在 82% 的"有导师，有论文节点"上面——留下的解释比结论还软。
   */
  if (!replaced && input.detail) {
    const nd = String(input.detail).slice(0, 80);
    if (!same.detail || confidence > before + 0.02) same.detail = nd;
  }
  if (!replaced && input.keyword && !same.keyword) same.keyword = String(input.keyword).slice(0, 20);
  if (input.crossWords && input.crossWords.length && !(same.crossWords || []).length) same.crossWords = input.crossWords.slice(0, 3);
  // 深层结论的元信息：几跳、由谁推出、用了哪些旧档案、下一步做什么
  if (input.depth && (!same.depth || input.depth > same.depth)) {
    same.depth = input.depth;
    same.via = input.via || same.via || '';
    if (Array.isArray(input.parents) && input.parents.length) same.parents = input.parents.slice(0, 2);
    if (Array.isArray(input.pastWords) && input.pastWords.length) same.pastWords = input.pastWords.slice(0, 3);
    if (input.next) same.next = String(input.next).slice(0, 60);
  }
  if (quote) {
    same.evidence = same.evidence || [];
    if (!same.evidence.some(e => e.quote === quote)) same.evidence.unshift({ quote, at: nowISO() });
    same.evidence = same.evidence.slice(0, 3);
  }
  if (input.slot && !same.slot) same.slot = String(input.slot).slice(0, 20);
  if (input.value && !same.value) same.value = String(input.value).slice(0, 24);
  /*
   * 他又改回去了（研究生 → 本科）：命中的是那条被标过"已改口"的旧账，
   * 得把它重新激活，否则档案里这条既写着"被改口"、又刚刚被确认过。
   */
  if (input.slot && input.value && same.supersededAt) {
    delete same.supersededAt;
    delete same.supersededBy;
    delete same.supersededValue;
    same.revivedAt = nowISO();
  }
  supersedeSame(input, same);
  same.at = nowISO();
  save();
  return { clue: same, isNew: false, corroborated: wasFact && !incomingFact };
}

/**
 * 合并一条线索。
 *
 * 认"同一条"的顺序：
 *   1) 已确认的结论已经把这条答过了 → 只加一次印证，不新建；
 *   2) 同一件事换了个说法（topic.sameAs）→ 并进原来那条；
 *   3) 老规矩：同维度同标题。
 * 只有三关都不过，才真的新开一条。
 */
function mergeClue(input) {
  const dim = DIM_KEYS.has(input.dim) ? input.dim : 'personality';
  const title = String(input.title || '').trim().slice(0, 24) || '未命名线索';
  const confidence = Math.max(0.05, Math.min(0.99, Number(input.confidence) || 0.5));
  const quote = String(input.evidence || '').trim().slice(0, 80);
  const incoming = {
    dim, title, confidence,
    detail: String(input.detail || '').slice(0, 80),
    kind: input.kind === 'fact' ? 'fact' : 'inference',
    slot: input.slot || '',
    value: input.value || ''
  };

  /*
   * 1) 档案里已经答过这件事：不再写第二条，只把这次提到记成一次印证。
   *    "答过"不只限 fact——一条 82% 的"研究生在读"也早就把 44% 的
   *    "上海本地学生或职场人"答完了，后面的弱推断不该再占一格。
   */
  const known = incoming.kind === 'fact' ? null : S().clues.find(c => c && !c.supersededAt
    && (topic.confirmed(c) || (Number(c.confidence) - confidence) >= 0.15)
    && topic.coveredBy(c, incoming));
  if (known) return absorbClue(known, input, confidence, quote);

  // 2) 同一件事的另一种说法（睡眠不足 / 长期睡不够），并进原来那条
  const twin = S().clues.find(c => c && !c.supersededAt && topic.sameAs(c, incoming));
  const same = twin || S().clues.find(c => c.dim === dim && slug(c.title) === slug(title));
  if (same) return absorbClue(same, input, confidence, quote);

  const clue = {
    id: uid('clue'),
    dim,
    kind: input.kind === 'fact' ? 'fact' : 'inference',
    title,
    detail: String(input.detail || '').slice(0, 80),
    confidence,
    evidence: quote ? [{ quote, at: nowISO() }] : [],
    reasoning: String(input.reasoning || '').slice(0, 100),
    keyword: String(input.keyword || '').slice(0, 20),
    crossWords: Array.isArray(input.crossWords) ? input.crossWords.slice(0, 3) : [],
    source: input.source || 'chat',
    hits: 1,
    topic: topic.of(incoming).key,
    firstAt: nowISO(),
    at: nowISO()
  };
  // 推理链产出的线索：把"几跳、下一跳从哪来、下一步做什么"一起存下来，
  // 否则第二天只剩一句结论，看不出它凭什么
  if (input.depth) {
    clue.depth = Number(input.depth) || 1;
    clue.via = String(input.via || '').slice(0, 40);
    clue.parents = Array.isArray(input.parents) ? input.parents.slice(0, 2) : [];
    clue.pastWords = Array.isArray(input.pastWords) ? input.pastWords.slice(0, 3) : [];
    clue.next = String(input.next || '').slice(0, 60);
  }
  // 改口：这一条是从哪条改过来的、属于哪个话题的哪个取值
  if (input.slot) clue.slot = String(input.slot).slice(0, 20);
  if (input.value) clue.value = String(input.value).slice(0, 24);
  S().clues.push(clue);
  supersedeSame(input, clue);
  save();
  return { clue, isNew: true };
}

/**
 * 改口落库：旧的那条不删，标成"被改口"。
 *
 * 为什么不删：删了就没有"它曾经怎么以为"的证据，"猜错了、后来改过来了"
 * 这段正是要给人看的东西；而且撤销/回溯都还得靠它。
 * 标了 supersededAt 之后，推理、提示词、播报都只看还作数的那些（conflict.live）。
 */
function supersedeSame(input, clue) {
  // 绕一圈又回来说了老样子：把那几条重新算数
  for (const id of [].concat(input.revives || [])) {
    if (!id || id === clue.id) continue;
    const back = S().clues.find(c => c.id === id);
    if (!back || !back.supersededAt) continue;
    delete back.supersededAt;
    delete back.supersededBy;
    delete back.supersededValue;
    back.revivedAt = nowISO();
  }
  const ids = [].concat(input.replaces || [], input.supersedes || []).filter(Boolean);
  if (!ids.length) return;
  const uniq = Array.from(new Set(ids)).filter(id => id !== clue.id);
  const marked = [];
  for (const id of uniq) {
    const old = S().clues.find(c => c.id === id);
    if (!old || old.id === clue.id || old.supersededAt) continue;
    old.supersededAt = nowISO();
    old.supersededBy = clue.id;
    old.supersededValue = String(input.supersededLabel || clue.title || input.value || '').slice(0, 24);
    marked.push(old.id);
  }
  if (marked.length) {
    clue.replaces = input.replaces || marked[0];
    clue.supersedes = marked;
  }
}

/**
 * 又提到一次已经确认的结论 → 记一次印证。
 *
 * 本地内核在推断前会看档案：这件事已经确认过，就不再推一条新的，
 * 把这次"他又说了 / 又对上了"交给这里，只抬可信度。
 * 这样"反复得出结论"有用，但档案不会变厚。
 */
function corroborate(keys) {
  const set = new Set([].concat(keys || []).filter(Boolean));
  if (!set.size) return 0;
  let n = 0;
  for (const c of S().clues) {
    if (!topic.confirmed(c)) continue;
    if (!set.has(topic.of(c).key)) continue;
    const before = Number(c.confidence) || 0.5;
    c.hits = (c.hits || 1) + 1;
    c.corroborated = (c.corroborated || 0) + 1;
    c.lastSeenAt = nowISO();
    c.confidence = Math.min(0.99, Math.round((before + (1 - before) * 0.15) * 100) / 100);
    n++;
  }
  if (n) save();
  return n;
}

function forgetClue(id) {
  const before = S().clues.length;
  S().clues = S().clues.filter(c => c.id !== id);
  save();
  return before !== S().clues.length;
}

function findClue(id) {
  return S().clues.find(c => c.id === id) || null;
}

/* ---------------- 批量处理 ---------------- */

/**
 * 一次批量操作前拍一张快照，撤销就靠它。
 * 只放在内存里：重启后不留把柄，也不会把"删除前的档案"写进磁盘。
 */
function snapshot(label) {
  return {
    at: nowISO(),
    label,
    clues: JSON.parse(JSON.stringify(S().clues))
  };
}

function clampConf(v, fallback) {
  const n = Number(v);
  if (!isFinite(n)) return fallback;
  return Math.max(0.05, Math.min(0.99, Math.round(n * 100) / 100));
}

/** 同维度同标题的两条合并成一条（改维度后可能撞车） */
function dedupeClues() {
  const kept = [];
  const index = new Map();
  let merged = 0;
  for (const c of S().clues) {
    const key = c.dim + '|' + slug(c.title);
    const prev = index.get(key);
    if (!prev) {
      index.set(key, c);
      kept.push(c);
      continue;
    }
    prev.hits = (prev.hits || 1) + (c.hits || 1);
    prev.confidence = clampConf(1 - (1 - prev.confidence) * (1 - c.confidence), prev.confidence);
    if (String(c.detail || '').length > String(prev.detail || '').length) prev.detail = c.detail;
    if (String(c.reasoning || '').length > String(prev.reasoning || '').length) prev.reasoning = c.reasoning;
    const ev = (prev.evidence || []).concat(c.evidence || []);
    const seen = new Set();
    prev.evidence = ev.filter(e => {
      if (!e || seen.has(e.quote)) return false;
      seen.add(e.quote);
      return true;
    }).slice(0, 3);
    if (c.kind === 'fact') prev.kind = 'fact';
    prev.at = nowISO();
    merged++;
  }
  if (merged) S().clues = kept;
  return merged;
}

/** 批量遗忘：返回真正被删掉的 id */
function batchForget(ids) {
  const set = new Set((ids || []).filter(Boolean));
  if (!set.size) return { affected: [], label: '' };
  const hit = S().clues.filter(c => set.has(c.id));
  if (!hit.length) return { affected: [], label: '' };
  setLast(snapshot('遗忘 ' + hit.length + ' 条'));
  S().clues = S().clues.filter(c => !set.has(c.id));
  save();
  return { affected: hit.map(c => c.id), label: getLast().label };
}

const PATCH_FIELDS = ['dim', 'kind', 'title', 'detail', 'reasoning', 'confidence'];

/** 批量修改：只认白名单字段，改完顺手去重 */
function batchPatch(ids, patch) {
  const set = new Set((ids || []).filter(Boolean));
  const p = patch && typeof patch === 'object' ? patch : {};
  const fields = PATCH_FIELDS.filter(k => p[k] !== undefined);
  // 相对调整（±10%）也算"改置信度"，否则会被当成空操作挡掉
  const rel = Number(p.confidenceDelta) || 0;
  if (rel && !fields.includes('confidence')) fields.push('confidence');
  if (!set.size || !fields.length) return { affected: [], merged: 0, label: '' };

  const hit = S().clues.filter(c => set.has(c.id));
  if (!hit.length) return { affected: [], merged: 0, label: '' };

  const abs = p.confidence;

  setLast(snapshot('修改 ' + hit.length + ' 条'));
  for (const c of hit) {
    if (fields.includes('dim') && DIM_KEYS.has(p.dim)) c.dim = p.dim;
    if (fields.includes('kind') && (p.kind === 'fact' || p.kind === 'inference')) c.kind = p.kind;
    if (fields.includes('title')) {
      const t = String(p.title || '').trim().slice(0, 30);
      if (t) c.title = t;
    }
    if (fields.includes('detail')) c.detail = String(p.detail || '').slice(0, 80);
    if (fields.includes('reasoning')) c.reasoning = String(p.reasoning || '').slice(0, 100);
    if (abs !== undefined) c.confidence = clampConf(abs, c.confidence);
    if (rel) c.confidence = clampConf(c.confidence + rel, c.confidence);
    // 手工改过就不再算"模型推的"，留个记号，便于回看
    c.editedAt = nowISO();
    c.at = nowISO();
  }
  const merged = dedupeClues();
  save();
  return { affected: hit.map(c => c.id), merged, label: getLast().label };
}

/** 合并成一条：以目标为准，置信度按互证提升 */
function mergeClues(ids, targetId) {
  const set = new Set((ids || []).filter(Boolean));
  const picked = S().clues.filter(c => set.has(c.id));
  if (picked.length < 2) return { affected: [], merged: 0, label: '' };

  const target = picked.find(c => c.id === targetId) ||
    picked.slice().sort((a, b) => b.confidence - a.confidence)[0];

  setLast(snapshot('合并 ' + picked.length + ' 条'));
  let conf = 0;
  const evidence = [];
  const words = new Set();
  for (const c of picked) {
    conf = 1 - (1 - conf) * (1 - c.confidence);
    for (const e of (c.evidence || [])) evidence.push(e);
    for (const w of (c.crossWords || [])) words.add(w);
    if (c.id !== target.id) {
      target.hits = (target.hits || 1) + (c.hits || 1);
      if (String(c.detail || '').length > String(target.detail || '').length) target.detail = c.detail;
      if (String(c.reasoning || '').length > String(target.reasoning || '').length) target.reasoning = c.reasoning;
      if (c.kind === 'fact') target.kind = 'fact';
    }
  }
  target.confidence = clampConf(Math.max(conf, target.confidence), target.confidence);
  const seen = new Set();
  target.evidence = evidence.filter(e => {
    if (!e || !e.quote || seen.has(e.quote)) return false;
    seen.add(e.quote);
    return true;
  }).slice(0, 3);
  if (words.size) target.crossWords = Array.from(words).slice(0, 3);
  target.at = nowISO();
  target.editedAt = nowISO();
  target.mergedFrom = picked.length;

  S().clues = S().clues.filter(c => c.id === target.id || !set.has(c.id));
  save();
  return { affected: [target.id], merged: picked.length, label: getLast().label };
}

/** 撤销上一次批量操作；返回是否成功 */
function undoBatch() {
  const snap = getLast();
  if (!snap) return null;
  S().clues = snap.clues;
  const label = snap.label;
  setLast(null);
  save();
  return { label, total: S().clues.length };
}

function batchInfo() {
  const snap = getLast();
  return snap ? { label: snap.label, at: snap.at } : null;
}

/* ---------------- 日程 ---------------- */

/**
 * 记一条日程
 *
 * 同一件事只说一遍就够。这里在写入前做最后一道判重：
 *  — 同标题、时间差不到一分钟 → 完全重复，返回原来那条（不再新增）
 *  — 同标题、时间在同一天或一小时内 → 视为改期，就地改，不新增
 * 返回的对象上带一个不可枚举的 __dup（'skip'|'update'），调用方据此决定
 * 是推新卡片还是更新旧卡片；这个字段不会写进 state.json。
 */
/* ---------------- 待补一句的日程 ---------------- */

/**
 * 「明天要交报告」只说了哪天，几点还没定。这条先挂在档案里，
 * 下一轮他回一句"九点"，就能直接补成一条日程——不用把原话再问一遍。
 * 只留一条：后一句说的是另一件事，就该换掉前一条。
 */
function setPending(p) {
  S().pending = p ? Object.assign({ askedAt: nowISO() }, p) : null;
  save();
  return S().pending;
}

function clearPending() {
  if (!S().pending) return false;
  S().pending = null;
  save();
  return true;
}

/* ---------------- 进一步询问 ---------------- */

/**
 * 挂起一组"还想知道"的问题。
 *
 * 和 pending 的区别：pending 等的是一个时间点，落库成日程；这里等的是
 * 几件补充信息（什么球、什么水平），落库成档案里的线索。一次最多三问。
 * 顺手记下话题与时刻——冷却（别追着问）和"这个话题问过没有"都靠它们。
 */
function setDeep(s) {
  if (!s || typeof s !== 'object' || !Array.isArray(s.items) || !s.items.length) {
    S().deep = null;
    save();
    return null;
  }
  const at = nowISO();
  S().deep = Object.assign({}, s, { askedAt: s.askedAt || at });
  S().deepAt = at;
  if (s.topic) S().deepDone[s.topic] = at;
  save();
  return S().deep;
}

/**
 * 撤掉正在等他的那一问。
 *
 * 默认为"作废"（他说了别的事、开了新对话、这一问没意义了）：
 * 没答过就不算问过——把三天冷却的账和两句冷却的起点一起划掉，
 * 下次说到同一个话题还能再问。否则"问一次没答"就把话题封三天，
 * 用户会以为追问功能不见了。
 *
 * keepTopic：他真答上了（或者还要再问一轮），这一问算数，账留着。
 */
function clearDeep(opt) {
  const d = S().deep;
  if (!d) return false;
  if (!(opt && opt.keepTopic)) {
    if (d.topic && S().deepDone) delete S().deepDone[d.topic];
    S().deepAt = null;
  }
  S().deep = null;
  save();
  return true;
}

function deepOf() {
  return S().deep || null;
}

/** 他说过"这条不想说"：记下来，以后不再问同类问题 */
function muteDeep(topic) {
  const t = String(topic || '');
  if (!t) return false;
  S().deepMute[t] = nowISO();
  save();
  return true;
}

/**
 * 这一问还算不算数？
 *
 * 只靠"六小时过期"不够：他可能中途自己在记事簿里把时间定了、把那条占位删了，
 * 或者那句话早就补完了。这一问留着，下一句随口的"三点"就会被它扣到一件
 * 早就定好的事上，刷新页面后也还是那句追问——看着就像"又弹了一次"。
 *
 * 判定只做减法，不确定的一律留着：
 *  — 他点名要动的那条已经不在 → 作废
 *  — 同一件事已经有带钟点的那一条 → 说明补完了，作废
 *  — 静默跟随的那条占位已经不在了 → 作废
 * "哪一条？"这种清单式追问不指向具体条目，这里不碰。
 */
function pendingAlive(p, list) {
  const pend = p || S().pending;
  if (!pend) return false;
  const items = Array.isArray(list) ? list : (S().reminders || []);
  const live = items.filter(x => x && !x.done);
  const asked = pend.askedAt ? new Date(pend.askedAt).getTime() : 0;

  if (pend.moveId && !live.some(x => x.id === pend.moveId)) return false;
  /*
   * 指着"把这一条改到哪"的那一问：那条本来就在库里，而且早就定好了点。
   * 再拿"同名日程已经定好"去判它作废，等于刚问完"挪到哪天"就当场把这一问扔掉——
   * 他下一句"周日下午三点"落不到那条上，只回一句"记下了，再给我两句"。
   */
  if (pend.moveId) return true;

  if (pend.title) {
    const same = live.filter(x => sameThing(pend.title, x.title));
    if (pend.quiet) {
      /*
       * 跟着占位走的那一问：那条占位已经转正（有钟点了），
       * 或者同名的占位已经不存在——都不用再等他补时间。
       */
      if (!same.some(x => x.vague)) return false;
    } else {
      // 显式问过一句、还没落库的：只认"问完之后才定下来的"那一条，
      // 之前就有的同名日程跟这一问无关，别拿来当答案。
      const settled = same.some(x => !x.vague
        && (!asked || !x.createdAt || new Date(x.createdAt).getTime() >= asked - 60 * 1000));
      if (settled) return false;
    }
  }

  // 跟着占位走的那一问：整本日历上一条占位都不剩了，就没什么可补的了
  if (pend.quiet && !live.some(x => x.vague)) return false;

  return true;
}

/** 上面那几条命中就清掉；返回是否清过 */
function syncPending() {
  if (!S().pending) return false;
  if (pendingAlive(S().pending)) return false;
  S().pending = null;
  save();
  return true;
}

/**
 * 两个标题是不是在说同一件事。
 * 除了相似度，还认"短的整个包在长的里面"——
 * 「培训座谈会」和「我有一场培训座谈会」是同一条占位，不该各留一份。
 */
function sameThing(a, b) {
  const x = String(a || '').trim();
  const y = String(b || '').trim();
  if (!x || !y) return false;
  if (agenda.similarity(x, y) >= 0.75) return true;
  /*
   * 核心词互相包含：「我有一场重要的年终报告」和「年终报告」是同一条。
   * 模型常把整句连修饰一起当标题，光比相似度会漏。
   */
  const ka = kind.keyOf(x);
  const kb = kind.keyOf(y);
  if (ka.length >= 2 && kb.length >= 2
    && (ka === kb || ka.indexOf(kb) >= 0 || kb.indexOf(ka) >= 0)) return true;
  const [s, l] = x.length <= y.length ? [x, y] : [y, x];
  return s.length >= 2 && s.length / l.length >= 0.4 && l.indexOf(s) >= 0;
}

/** 某一天的最后一毫秒：预测性日程占的就是"这一整天" */
function dayEnd(iso) {
  const x = new Date(iso);
  if (isNaN(x.getTime())) return null;
  x.setHours(23, 59, 59, 999);
  return x;
}

/**
 * 一条占位占住的是哪一段（毫秒）。
 * 只说了一天的（没 untilAt）就到那天 23:59 为止——两条占位能不能比较，
 * 全靠这个区间：收窄了该跟着改，挪到段外了也该跟着改。
 */
function vagueWindow(r) {
  if (!r || !r.dueAt) return null;
  const a = new Date(r.dueAt).getTime();
  if (isNaN(a)) return null;
  const e = r.untilAt ? new Date(r.untilAt) : dayEnd(r.dueAt);
  const b = e && !isNaN(e.getTime()) ? e.getTime() : a;
  return [Math.min(a, b), Math.max(a, b)];
}

function addReminder(r, opts) {
  const now = new Date();
  const vague = !!r.vague;
  const wholeEnd = vague && r.dueAt && dayEnd(r.dueAt);
  /*
   * 跨天的一段（"写三天""25号到30号出差"）：dueAt 是开头，untilAt 是结尾。
   * 以前只有占位才留 untilAt，于是定好钟点的那条一落库就丢了后面几天——
   * 日历只标第一天，提醒也只响一个点。这里把终点留给会响的那条。
   */
  const spanUntil = (() => {
    if (!r.dueAt || !r.untilAt) return null;
    const a = new Date(r.dueAt);
    const b = new Date(r.untilAt);
    if (isNaN(a.getTime()) || isNaN(b.getTime())) return null;
    const d0 = new Date(a); d0.setHours(0, 0, 0, 0);
    const d1 = new Date(b); d1.setHours(0, 0, 0, 0);
    return d1 > d0 ? b.toISOString() : null;
  })();
  const cand = {
    title: String(r.title || '待办').slice(0, 40),
    detail: String(r.detail || '').slice(0, 200),
    dueAt: r.dueAt || null,
    untilAt: spanUntil || (vague ? (r.untilAt || (wholeEnd ? wholeEnd.toISOString() : null)) : null),
    vague,
    /*
     * 期限（"下周一之前"）：日历上占的是整天，响在截止那天晚上八点。
     * 它和占位是两件事——占位不响，期限要响，所以单开一个字段。
     */
    allDay: !vague && !!r.allDay,
    deadline: (!vague && r.deadline) ? String(r.deadline).slice(0, 14) : null
  };
  const dedupe = !opts || opts.dedupe !== false;
  // "这条是在回答占位那条"的戳由调用方传进来（它不进 JSON，所以不能只靠字段带过来）
  const settle = !!(opts && opts.settle) || !!r.settlePlaceholder;

  /*
   * 「这件事定下来了」：先把他之前答"还没定"时占着的那一整天/那一段收走。
   * 判据只有两条：说的是同一件事（标题像），时间落在它标出的范围内。
   * 只收不提醒的占位，不动别的日程。
   */
  const absorbed = [];
  if (!vague && cand.dueAt) {
    const d = new Date(cand.dueAt).getTime();
    // 他是在回答"占位那条"补时间：就算改口换了一天，也认这条占位该收走
    S().reminders = S().reminders.filter(x => {
      if (!x || !x.vague || x.done) return true;
      const near = agenda.similarity(cand.title, x.title) >= 0.55;
      // 标题几乎就是同一件事（"培训座谈会" / "我有一场培训座谈会"）
      const same = near || sameThing(cand.title, x.title);
      if (!same) return true;
      const a = new Date(x.dueAt).getTime();
      const b = x.untilAt ? new Date(x.untilAt).getTime() : (dayEnd(x.dueAt) ? dayEnd(x.dueAt).getTime() : a);
      if (isNaN(a) || isNaN(b) || isNaN(d)) return true;
      /*
       * 时间落在占位那一段之外：他可能改口挪到了别的日子（"其实是下下周"）。
       * 只要还是同一件事，那条占位就该收走——留着它，日历上会一直挂着"待定"，
       * 下一轮还会再问"哪天、几点"，他补过的时间像没补一样。
       * 认不准的（标题只是沾边）仍然不动，宁可不收也别把别的事删掉。
       */
      if (!settle && (d < a || d > b) && !sameThing(cand.title, x.title)) return true;
      absorbed.push(x.id);
      return false;
    });
  }

  if (dedupe && vague) {
    // 占位只和占位比：同一件事不占两格
    const old = S().reminders.find(x => !x.done && x.vague && agenda.similarity(cand.title, x.title) >= 0.62);
    if (old) {
      /*
       * 同一件事的占位，这次说得更准了（"三周后"→"12/17 那天"）：
       * 就地收窄，别让日历上留着一整段"待定"。
       * 以前这里是直接丢掉新的一条——他说了日子、回复里也应了，
       * 日历上却还是那一片，下一轮又要问一次。
       */
      const now2 = vagueWindow(cand);
      const was = vagueWindow(old);
      const tighter = now2 && was && now2[0] >= was[0] && now2[1] <= was[1]
        && (now2[0] > was[0] || now2[1] < was[1]);
      // 标题几乎是同一件事，却挪到了段外：那是他改口了，跟着走，别留旧的那片
      const moved = now2 && was && (now2[0] > was[1] || now2[1] < was[0])
        && (sameThing(cand.title, old.title) || agenda.similarity(cand.title, old.title) >= 0.85);
      if (tighter || moved) {
        old.dueAt = cand.dueAt;
        old.untilAt = cand.untilAt;
        old.vague = true;
        old.leadMinutes = null;
        old.leadAsked = true;
        old.payload = null;
        old.payloadStatus = 'idle';
        old.firedAt = null;
        old.done = false;
        old.updatedAt = nowISO();
        sortReminders();
        save();
        syncPending();
        flag(old, tighter ? 'narrow' : 'move');
        return old;
      }
      flag(old, 'skip');
      return old;
    }
  } else if (dedupe) {
    const dup = agenda.findDup(cand, S().reminders, now);
    if (dup) {
      const old = dup.item;
      const prevDue = old.dueAt;
      if (dup.kind === 'update') {
        old.title = cand.title;
        if (cand.detail) old.detail = cand.detail;
        // 改了名字，类别跟着重算（除非他自己定过）
        if (!old.catFixed) old.cat = pickCat({ catGuess: r.catGuess }, cand.title);
        old.dueAt = cand.dueAt || old.dueAt;
        /*
         * 原来是期限、这次还是期限（"改到月底前"）：期限那句原话和"全天"一起更新；
         * 这次改成具体钟点了（cand.allDay 为假）：这两样作废，
         * 别让日历上写着"全天"、人却按 15:00 去等。
         */
        old.allDay = !!cand.allDay;
        old.deadline = cand.allDay ? cand.deadline : null;
        if (cand.allDay && (r.leadMinutes === undefined || r.leadMinutes === null)) old.leadMinutes = 0;
        /*
         * 一段事改了时长（"改成写五天"）：终点跟着换。
         * 只在这次真的带了终点时才覆盖——否则「改到周五下午三点」会把
         * 原来那段事的尾巴一刀切掉。
         */
        if (cand.untilAt) old.untilAt = cand.untilAt;
        else if (old.untilAt) {
          const ob = new Date(old.untilAt).getTime();
          const od = new Date(old.dueAt).getTime();
          if (!isNaN(ob) && !isNaN(od) && ob <= od) old.untilAt = null;
        }
        // 改期时用户又说了新的提前量，就按新的来；没说就别动原来设好的
        if (r.leadMinutes !== undefined && r.leadMinutes !== null) {
          old.leadMinutes = agenda.clampLead(r.leadMinutes);
        }
        old.updatedAt = nowISO();
        // 改了时间，原来那份到点交付物就对不上了，重新生成
        if (String(prevDue) !== String(old.dueAt) || !old.payload) {
          old.payload = r.payload || null;
          old.payloadStatus = r.payloadStatus || (old.payload ? 'ready' : 'idle');
        }
        // 改期意味着又要提醒一次
        old.firedAt = null;
        old.done = false;
      }
      sortReminders();
      save();
      flag(old, dup.kind);
      // 这个回执只描述本次调用，不能沿用上一次吸收过的 ID。
      tag(old, '__absorbed', absorbed);
      return old;
    }
  }

  const item = {
    id: uid('rmd'),
    title: cand.title,
    detail: cand.detail,
    dueAt: cand.dueAt,
    // 预测性日程标出的范围（整段）；只到"某一天"时就是那天 23:59:59
    untilAt: cand.untilAt,
    // 只到"整天/整段"的占位：进日历、不响铃
    vague,
    // 期限：日历上写"全天"，但到点要响（响在截止那天晚上八点）
    allDay: cand.allDay,
    deadline: cand.deadline,
    /*
     * 进去哪一类：只用来上色，不影响提醒。用户手动改过的，catFixed 挡住重算。
     * 优先用他/接口明确给的；没给就先按词表定；
     * 词表认不出（other）而模型给了个认得出的，就用模型的——这是"补空"，不是抢权。
     */
    cat: pickCat(r, cand.title),
    catFixed: !!r.catFixed,
    // 提前多久提醒（分钟）；null = 还没定，AI 会问一句
    leadMinutes: (vague || r.leadMinutes === undefined || r.leadMinutes === null) ? null : agenda.clampLead(r.leadMinutes),
    leadAsked: vague ? true : !!r.leadAsked,
    repeat: r.repeat || 'none',
    source: r.source || 'chat',
    payload: vague ? null : (r.payload || null),
    payloadStatus: vague ? 'idle' : (r.payloadStatus || (r.payload ? 'ready' : 'idle')),
    createdAt: nowISO(),
    firedAt: null,
    done: false
  };
  S().reminders.push(item);
  if (absorbed.length) tag(item, '__absorbed', absorbed);
  sortReminders();
  save();
  // 这条要是把某件事定下来了，挂在它上面的那一问就不必再等他回答
  syncPending();
  return item;
}

function sortReminders() {
  S().reminders.sort((a, b) => String(a.dueAt || '').localeCompare(String(b.dueAt || '')));
}

/**
 * 给一个标题定类：先看他改过的说法（catHints），再看词表，最后结构兜底。
 * 三处调用点（新建、改期、改名）都走这一个口子，规则只有一份。
 */
function guessCat(title) {
  return kind.guess(title, { clues: S().clues, hints: S().catHints });
}

/**
 * 一条新日程归哪类：
 *   他/接口明确点了名 → 用点名的（认不出的值回落 other，不写脏数据）
 *   没点名 → 词表 + 学过的说法
 *   词表也说不出，而模型给了个认得出的 → 用模型的（只补空，不覆盖）
 */
function pickCat(r, title) {
  if (r.cat !== undefined && r.cat !== null && r.cat !== '') return kind.normalize(r.cat);
  const local = guessCat(title);
  if (local !== 'other') return local;
  if (r.catGuess) {
    const g = kind.normalize(r.catGuess);
    if (g !== 'other') return g;
  }
  return 'other';
}

/** 把"这条是不是重复的"挂在对象上，但不让它进 JSON */
function flag(obj, kind) {
  Object.defineProperty(obj, '__dup', {
    value: kind, enumerable: false, configurable: true, writable: true
  });
}

/** 临时挂在对象上的附加信息（同样不落盘） */
function tag(obj, prop, value) {
  Object.defineProperty(obj, prop, {
    value, enumerable: false, configurable: true, writable: true
  });
}

function updateReminder(id, patch) {
  const r = S().reminders.find(x => x.id === id);
  if (!r) return null;
  const p = Object.assign({}, patch);
  // 提前量只收 0~一周，别让奇怪的数字把提醒时间推到明年
  if (p.leadMinutes !== undefined && p.leadMinutes !== null) p.leadMinutes = agenda.clampLead(p.leadMinutes);
  /*
   * 改类别是"他自己定的"：从此改名也不再重算。
   * 只收认得出的七个值，认不出的回落 other——别让前端传什么就存什么。
   */
  if (p.cat !== undefined) {
    const was = r.cat;
    p.cat = kind.normalize(p.cat);
    p.catFixed = true;
    /*
     * 他改的不只是这一条，也是"这类事该归哪"的一句话。
     * 记下标题里的核心词（开题、团建、值班…），下次同类直接归对；
     * 同样一个词第二次改，就把上一次的想当然盖掉——以最近一次为准。
     */
    if (p.cat !== 'other' && p.cat !== was) {
      S().catHints = kind.learn(p.title || r.title, p.cat, S().catHints);
      /*
       * 已经躺在那儿的同类也一起改对：
       * 他要的是"团课都算健康"，不是"这一条算健康，剩下几条我再点四遍"。
       * 只动标题里真的有这个词、而且他没单独定过的那些条。
       */
      const key = kind.keyOf(p.title || r.title);
      if (key.length >= 2) {
        for (const x of S().reminders) {
          if (x === r || x.catFixed || x.cat === p.cat) continue;
          // 两边各取一次"事本身"再比：说"还有团课"和说"上团课"是同一件事
          const kx = kind.keyOf(x.title);
          if (kx.length < 2) continue;
          if (!(kx.indexOf(key) >= 0 || key.indexOf(kx) >= 0)) continue;
          x.cat = p.cat;
        }
      }
    }
  } else if (p.title && !r.catFixed) {
    p.cat = guessCat(p.title);
  }
  /*
   * 改期时那段事的尾巴怎么办：
   *   - 短段（两三天）跟着整体挪，长度不变（"改到周四" = 周四到周六）；
   *   - 长段（出差、培训）终点本来就是他给的日子，别被一次改点连带推走；
   *     只有新起点已经越过终点时，才把终点收回到那天结束。
   */
  if (p.dueAt !== undefined && p.untilAt === undefined && r.untilAt && !r.vague) {
    const od = new Date(r.dueAt).getTime();
    const oe = new Date(r.untilAt).getTime();
    const nd = new Date(p.dueAt).getTime();
    if (!isNaN(od) && !isNaN(oe) && !isNaN(nd) && oe > od) {
      /*
       * 三天以内算"短段"：长度跟着走（25–27 挪到 26 号 → 26–28）。
       * 再长的（出差、封闭开发）终点本来就是他给的日子，不该被一次改点连带推走。
       */
      if (oe - od >= 3 * 864e5) {
        if (oe <= nd) p.untilAt = (dayEnd(p.dueAt) || new Date(nd)).toISOString();
      } else {
        /*
         * 短段按"天数"挪，不按毫秒挪：25–27（三天）改到 26 号 10:00，
         * 该是 26–28，而不是把 23:59 也往后推一小时变成 29 号。
         */
        const day0 = new Date(nd);
        day0.setHours(0, 0, 0, 0);
        const start0 = new Date(od);
        start0.setHours(0, 0, 0, 0);
        const days = Math.floor((oe - start0.getTime()) / 864e5) + 1;
        const tailDay = new Date(day0.getTime() + (Math.max(1, days) - 1) * 864e5);
        p.untilAt = (dayEnd(tailDay.toISOString()) || new Date(nd)).toISOString();
      }
    }
  }
  /*
   * 给"只占着某天/某段"的那条补上了具体时间：当场转正。
   * 只把 dueAt 改掉、vague 还留着的话，日历上会一直显示"待定"、永远不响铃，
   * 下一轮还会再问"哪天、几点"——他明明已经说清楚了。
   */
  if (p.dueAt !== undefined && r.vague && p.vague === undefined) {
    p.vague = false;
    // 整段的占位转正时把尾巴留着；只占一天的就没有尾巴
    if (p.untilAt === undefined) {
      const oe = r.untilAt ? new Date(r.untilAt).getTime() : NaN;
      const a = new Date(r.dueAt).getTime();
      const b = new Date(p.dueAt).getTime();
      const multi = !isNaN(oe) && !isNaN(a) && oe - a >= 864e5;
      p.untilAt = (multi && oe > b) ? new Date(oe).toISOString() : null;
    }
    p.payloadStatus = p.payloadStatus || 'idle';
    if (p.leadAsked === undefined) p.leadAsked = false;
    if (p.leadMinutes === undefined) p.leadMinutes = null;
  }
  /*
   * 从"期限全天"改成具体钟点：全天和那句期限都不作数了。
   * 留着它们，日历上一直写"全天"，人却按 15:00 去等——两处说法会打起来。
   */
  if (p.dueAt !== undefined && p.allDay === undefined && r.allDay) {
    p.allDay = false;
    p.deadline = null;
  }
  Object.assign(r, p);
  if (patch.dueAt !== undefined) sortReminders();
  save();
  return r;
}

function removeReminder(id) {
  const before = S().reminders.length;
  S().reminders = S().reminders.filter(x => x.id !== id);
  save();
  return before !== S().reminders.length;
}

/* ---------------- 消息 ---------------- */

function addMessage(m) {
  const item = {
    id: uid('msg'),
    role: m.role === 'user' ? 'user' : 'sherlot',
    content: String(m.content || ''),
    at: nowISO(),
    clues: m.clues || [],
    payload: m.payload || null,
    docs: m.docs || [],
    engine: m.engine || null,
    // 这一轮带的附件。重画对话时要靠它把附件条摆回去
    fileId: m.fileId || null,
    // 复核结论（解题模块）：刷回来还要能看见验没验过
    verify: (m.verify && typeof m.verify === 'object') ? m.verify : null,
    superseded: !!m.superseded,
    // 这一句读到的情绪（只存类别与强度，不存分析过程）；刷新回来气泡下那条还在
    mood: (m.mood && typeof m.mood === 'object') ? m.mood : null,
    // 危机提示卡：内容里没写求助渠道时，卡片兜底
    safety: !!m.safety,
    /*
     * 这一轮想了多久（毫秒）。只存时长、不存过程：
     * 刷新回来气泡底下那句「思考 2.4 秒」还看得见，档案里也不多出别的东西。
     * 老消息没有这一栏，就是 null——界面上不显示，不补假数。
     */
    thinkMs: (typeof m.thinkMs === 'number' && m.thinkMs >= 0) ? Math.round(m.thinkMs) : null
  };
  // 工坊：进这个模块自己的对话，档案的 messages、计数、线索一概不动
  const wmod = workshopActive();
  if (wmod) {
    item.ws = wmod.id;
    const cell = ws().mods[wmod.id];
    cell.messages.push(item);
    // 工坊也是档案的一部分（它落盘），同样不设条数上限：只往后接
    cell.updatedAt = item.at;
    save();
    return item;
  }
  // 旁路：只进内存，不碰 state——档案的长度、计数、mtime 都不变
  if (isEphemeral()) {
    item.eph = true;
    const e = eph();
    // 同样是只往后接：旁路不进磁盘，多留几句不占档案，别让这一屏也数到 60 就停
    e.messages.push(item);
    return item;
  }
  S().messages.push(item);
  /*
   * 这里原来是一条 `slice(-200)`：聊到第 200 句，就把最老的挤掉。
   * 在页面上看着就是"数到 200 之后不再长了"——新的一句进来了，顶上那句悄悄没了。
   * 档案是他自己的东西，哪句不重要不该由代码替他挑：现在只往后接，不删旧的。
   * 发给模型的历史一直是 src.slice(-10)（见 server.js），所以放开也不会把上下文撑大。
   */
  S().stats.messages = (S().stats.messages || 0) + 1;
  save();
  return item;
}

function clearMessages() {
  S().messages = [];
  // 清空对话＝这一屏不留东西：旁路留下的那几段也跟着走
  S().kept = [];
  // 清空对话就等于那件事不办了：挂起等时间的那条一起撤掉
  S().pending = null;
  // 「还想知道」的那几问同理：这一屏都清了，没什么可补的了
  S().deep = null;
  // 追问的冷却与"问过"的账也归零：消息都清空了，"隔两句"永远数不满；
  // 清空是他主动重新开始，同一个话题该允许再问（说过"不想说"的仍然尊重）
  S().deepAt = null;
  S().deepDone = {};
  // 这也是一次「他点过了」的决定，立刻落盘，不等 150ms
  flush();
}

/** 给某条消息打个补丁：复核翻了案，原来那条要标"已作废" */
function patchMessage(id, patch) {
  const key = String(id || '');
  if (!key) return null;
  const find = arr => (Array.isArray(arr) ? arr.find(x => x.id === key) : null);
  const w = ws();
  let msg = (w.active && w.mods[w.active]) ? find(w.mods[w.active].messages) : null;
  if (!msg) msg = find(S().messages);
  if (!msg) {
    const e = cur().eph;
    if (e) msg = find(e.messages);
  }
  if (!msg) return null;
  Object.assign(msg, patch || {});
  save();
  return msg;
}

function markSuperseded(id, reason) {
  return patchMessage(id, { superseded: true, supersededReason: String(reason || '').slice(0, 200) });
}

/* ---------------- 追问 ---------------- */

/** 登记一个待回答的追问；同一 key 只保留最新的一个 */
function addProbe(p) {
  if (!p || !p.question) return null;
  S().probes = (S().probes || []).filter(x => x.key !== p.key || x.status !== 'open');
  const item = {
    id: uid('probe'),
    key: p.key || 'school',
    city: p.city || '',
    kind: p.kind || '',
    // 追问兑现时要用到的上下文（方向、技术栈、口味…）
    meta: (p.meta && typeof p.meta === 'object') ? JSON.parse(JSON.stringify(p.meta)) : {},
    question: String(p.question).slice(0, 120),
    reason: String(p.reason || '').slice(0, 80),
    options: (Array.isArray(p.options) ? p.options : []).slice(0, 4),
    unlock: p.unlock || 'generic',
    status: 'open',
    answer: null,
    messageId: p.messageId || null,
    createdAt: nowISO(),
    at: nowISO()
  };
  S().probes.push(item);
  if (S().probes.length > 12) S().probes = S().probes.slice(-12);
  save();
  return item;
}

function openProbes() {
  return (S().probes || []).filter(p => p.status === 'open');
}

function answerProbe(id, answer) {
  const p = (S().probes || []).find(x => x.id === id);
  if (!p) return null;
  p.status = 'answered';
  p.answer = String(answer || '').slice(0, 40);
  p.at = nowISO();
  save();
  return p;
}

function dropProbe(id) {
  const before = (S().probes || []).length;
  S().probes = (S().probes || []).filter(x => x.id !== id);
  save();
  return before !== S().probes.length;
}

/**
 * 他这句话不像在答这一问：记一次"偏题"。
 *
 * 第一次先放过（他可能只是先插一句别的，下一句再答），第二次还偏，
 * 就把这张卡收起来（status 改成 skipped）——不再拦后面的话，也不删记录：
 * 推理台上仍看得见"问过这一句、没等到答案"。
 * 以前这张卡会一直挂着 open，后面每一句都得先被它问一遍，
 * 于是新话总被当成答案，读起来前言不搭后语。
 */
function missProbe(id) {
  const p = (S().probes || []).find(x => x.id === id);
  if (!p || p.status !== 'open') return { ok: false, skipped: false, misses: 0 };
  p.misses = (Number(p.misses) || 0) + 1;
  if (p.misses >= 2) {
    p.status = 'skipped';
    p.at = nowISO();
  }
  save();
  return { ok: true, skipped: p.status === 'skipped', misses: p.misses };
}

/* ---------------- 推理记录 ---------------- */

/** 存一轮推理的全过程（拆词 → 分路 → 合流），给"推理台"用 */
function addReasoning(r) {
  if (!r) return null;
  const item = {
    id: uid('rsn'),
    at: nowISO(),
    text: String(r.text || '').slice(0, 200),
    messageId: r.messageId || null,
    engine: r.engine || 'local',
    keywords: (r.keywords || []).slice(0, 6),
    branches: (r.branches || []).slice(0, 8).map(b => ({
      keyword: String(b.keyword || '').slice(0, 20),
      title: String(b.title || '').slice(0, 24),
      dim: b.dim || 'identity',
      confidence: Number(b.confidence) || 0.5,
      logic: String(b.logic || b.reasoning || '').slice(0, 100),
      kind: b.kind === 'fact' ? 'fact' : 'inference',
      clueId: b.clueId || null
    })),
    cross: (r.cross || []).slice(0, 4).map(c => ({
      words: (c.words || []).slice(0, 3),
      title: String(c.title || '').slice(0, 24),
      dim: c.dim || 'identity',
      confidence: Number(c.confidence) || 0.7,
      logic: String(c.logic || '').slice(0, 100)
    })),
    // 多词联合 / 多跳 / 旧档参与的那一层：前端"深层推断"区就用它
    deep: (r.deep || []).slice(0, 3).map(c => ({
      words: (c.words || []).slice(0, 6),
      title: String(c.title || '').slice(0, 24),
      detail: String(c.detail || '').slice(0, 60),
      dim: c.dim || 'identity',
      confidence: Number(c.confidence) || 0.7,
      logic: String(c.logic || '').slice(0, 100),
      next: String(c.next || '').slice(0, 60),
      depth: Number(c.depth) || 1,
      parents: Array.isArray(c.parents) ? c.parents.slice(0, 2) : [],
      past: Array.isArray(c.past) ? c.past.slice(0, 3) : []
    })),
    probe: r.probe ? { id: r.probe.id || null, key: r.probe.key, question: r.probe.question, status: r.probe.status || 'open' } : null
  };
  /*
   * 推理台留多少条：以前写死 12，翻两页就见底，看着像"它不推理了"。
   * 现在默认留 200 条（可用 SHERLOT_REASONINGS_MAX 调），只丢最老的，
   * 新推出来的一定在最前面。
   */
  const keepReasons = Math.max(12, Number(process.env.SHERLOT_REASONINGS_MAX || 200));
  S().reasonings = [item].concat(S().reasonings || []).slice(0, keepReasons);
  save();
  return item;
}

/* ---------------- 情绪轨迹 ---------------- */

/**
 * 记一次情绪读数。
 * 只留类别、强度、指向和一句原话片段——不留推理过程，也不进 clues，
 * 免得"今天很累"变成这个人的性格标签。
 */
function addMood(m) {
  if (!m || !m.hit) return null;
  const item = {
    id: uid('mood'),
    at: m.at || nowISO(),
    label: String(m.label || '').slice(0, 8),
    kind: String(m.id || '').slice(0, 12),
    level: m.level || 'light',
    valence: Number(m.valence) || 0,
    intensity: Number(m.intensity) || 0,
    about: (m.about || []).slice(0, 3).map(a => a.label),
    need: m.need || 'listen',
    subject: m.subject || 'self',
    crisis: !!(m.crisis && m.crisis.hit),
    quote: String(m.quote || '').slice(0, 40)
  };
  S().moods = (S().moods || []).concat([item]).slice(-160);
  save();
  return item;
}

/** 近 n 天的情绪读数，给右栏的轨迹用 */
function recentMoods(n) {
  const list = S().moods || [];
  return list.slice(-(n || 40));
}

function updateReasoningProbe(probeId, status, answer) {  for (const r of (S().reasonings || [])) {
    if (r.probe && r.probe.id === probeId) {
      r.probe.status = status;
      if (answer) r.probe.answer = String(answer).slice(0, 40);
    }
  }
  save();
}

/* ---------------- 文件 ---------------- */

/**
 * 存一份上传记录（正文单独放，别把 S().json 撑爆）
 * text 只留在内存里，需要时按 id 取
 */

/** 给前端的文件壳：不带本地路径，也不带正文 */
function pubFile(f) {
  return {
    id: f.id, name: f.name, ext: f.ext, kind: f.kind, label: f.label,
    bytes: f.bytes, chars: f.chars, ok: f.ok, note: f.note,
    meta: f.meta || {}, at: f.at
  };
}

function addFile(f) {
  const item = {
    id: uid('file'),
    name: String(f.name || '未命名').slice(0, 120),
    ext: f.ext || '',
    kind: f.kind || 'binary',
    label: f.label || '文件',
    bytes: Number(f.bytes) || 0,
    chars: Number(f.chars) || 0,
    ok: !!f.ok,
    note: String(f.note || '').slice(0, 200),
    path: String(f.path || '').slice(0, 300),
    preview: String(f.preview || '').slice(0, 400),
    // 图片的宽高与格式：界面上要显示"PNG · 1280×720"，而不是"0 字"
    meta: (f.meta && typeof f.meta === 'object') ? JSON.parse(JSON.stringify(f.meta)) : {},
    at: nowISO()
  };
  if (f.text) F().set(item.id, String(f.text));

  // 工坊：附件属于这一格，不进 state.files。退出工坊后历史消息里还能点开
  const wmod = workshopActive();
  if (wmod) {
    item.ws = wmod.id;
    const cell = ws().mods[wmod.id];
    cell.files = [item].concat(cell.files || []).slice(0, 20);
    save();
    return item;
  }
  // 旁路：只放在这一屏的内存里，关掉即焚
  if (isEphemeral()) {
    item.eph = true;
    const e = eph();
    e.files = [item].concat(e.files || []).slice(0, 20);
    return item;
  }

  S().files = [item].concat(S().files || []).slice(0, 30);
  save();
  return item;
}

function getFileText(id) {
  return F().get(id) || null;
}

/** 三个地方都要找：主对话、工坊各模块、旁路内存 */
function getFile(id) {
  if (!id) return null;
  const hit = (S().files || []).find(f => f.id === id);
  if (hit) return hit;
  const w = S().workshop;
  if (w && w.mods) {
    for (const mod of Object.keys(w.mods)) {
      const f = ((w.mods[mod] && w.mods[mod].files) || []).find(x => x.id === id);
      if (f) return f;
    }
  }
  return (eph().files || []).find(f => f.id === id) || null;
}

/* ---------------- 成果（它做出来的 Office 文件） ---------------- */

function addDoc(d) {
  const item = {
    id: d.id || uid('doc'),
    kind: d.kind || 'word',
    label: d.label || '文档',
    name: String(d.name || '').slice(0, 160),
    path: String(d.path || '').slice(0, 320),
    bytes: Number(d.bytes) || 0,
    stats: d.stats || {},
    opened: !!d.opened,
    app: String(d.app || '').slice(0, 40),
    openNote: String(d.openNote || '').slice(0, 160),
    messageId: d.messageId || null,
    at: d.at || nowISO()
  };
  // 同一个文件重开一次不新增两条
  if (isEphemeral()) {
    // 文件是真做出来了（他点名要的），但不登记进档案；退出旁路时这条记录一起消失
    const e = eph();
    e.docs = [item].concat(e.docs.filter(x => x.path !== item.path)).slice(0, 20);
    item.eph = true;
    return item;
  }
  S().docs = [item].concat((S().docs || []).filter(x => x.path !== item.path)).slice(0, 40);
  save();
  return item;
}

function getDoc(id) {
  const hit = (S().docs || []).find(x => x.id === id);
  if (hit) return hit;
  // 旁路里刚做出来的文件也要能下载
  return (eph().docs || []).find(x => x.id === id) || null;
}

function readDocs(n) {
  return (S().docs || []).slice(0, n || 12);
}

/* ---------------- 推送 ---------------- */

function addPush(p) {
  if (!p || !p.key) return null;
  const item = {
    id: uid('push'),
    key: p.key,
    kind: p.kind || 'note',
    level: Number(p.level) || 0,
    title: String(p.title || '').slice(0, 40),
    body: String(p.body || '').slice(0, 300),
    actions: Array.isArray(p.actions) ? p.actions.slice(0, 3) : [],
    refId: p.refId || null,
    at: nowISO(),
    readAt: null
  };
  S().pushes = [item].concat(S().pushes || []).slice(0, 30);
  S().pushLog = S().pushLog || {};
  S().pushLog[item.key] = item.at;
  // 同一个 key 的历史记录只留最近一条
  const seen = new Set();
  S().pushes = S().pushes.filter(x => {
    const k = x.key + '|' + String(x.at).slice(0, 10);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  save();
  return item;
}

function readPush(id) {
  const p = (S().pushes || []).find(x => x.id === id);
  if (!p) return null;
  if (!p.readAt) p.readAt = nowISO();
  save();
  return p;
}

function unreadPushes() {
  return (S().pushes || []).filter(p => !p.readAt);
}

/* ---------------- 统计 / 视图 ---------------- */

/**
 * 统计只数"还作数的"那些。
 *
 * 改口是把一条换成另一条（旧那条留着当证据，标着 supersededAt），不是多了一条。
 * 以前这里数的是数组长度：档案页写 800，助手列表和备份信息写 822，
 * 同一个东西两个数，看的人只会以为哪边坏了。
 * 现在统一成 live，原始条数与已改口条数另外给，需要的地方自己说明。
 */
function clueStats() {
  const all = S().clues || [];
  const live = all.filter(c => c && !c.supersededAt);
  const byDim = {};
  for (const c of live) byDim[c.dim] = (byDim[c.dim] || 0) + 1;
  const avg = live.length ? live.reduce((s, c) => s + (Number(c.confidence) || 0), 0) / live.length : 0;
  return {
    total: live.length,                 // 还作数的（各处显示都用这个）
    all: all.length,                    // 连改口掉的一起
    superseded: all.length - live.length,
    dimsCovered: Object.keys(byDim).length,
    avgConfidence: Math.round(avg * 100) / 100,
    byDim,
    facts: live.filter(c => c.kind === 'fact').length,
    inferences: live.filter(c => c.kind === 'inference').length
  };
}

function profileStats() {
  return clueStats();
}

/** 页面看到的那一问：把"对话户口"摘掉，那是服务端隔断用的内部字段 */
function pubDeep(d) {
  if (!d || typeof d !== 'object') return null;
  const { conv, ...rest } = d;
  return rest;
}

function publicState() {
  const cfg = S().config;
  const envKey = process.env.SHERLOT_API_KEY || process.env.DEEPSEEK_API_KEY || process.env.OPENAI_API_KEY || '';
  const keySet = !!(cfg.apiKey && cfg.apiKey.length > 10) || (envKey || '').length > 20;
  const voice = asr.hint(cfg);
  const asrKey = String(cfg.asrKey || '').trim();
  return {
    dimensions: DIMENSIONS,
    // 外观：当前主题 + 可选的全部色卡（连变量一起给，前端换色不用再请求）
    // 壁纸不是第三套主题：它是一张图 + 一套从图里推出来的变量，撤掉就回到选中的那张卡
    ui: { theme: themeOf(), wall: wallPublic() },
    themes: theme.THEMES.map(t => ({ id: t.id, name: t.name, hex: t.hex, note: t.note, vars: t.vars })),
    // 日程的七个类别：名字和颜色只在后端定义一份，前端照着画
    cats: kind.CATS,
    // 这台机器是什么系统、能做什么：前端据此显示/隐藏"导 PDF"这类动作
    platform: platform.caps(),
    config: {
      baseUrl: cfg.baseUrl,
      model: cfg.model,
      apiKeySet: keySet,
      apiKeyMasked: cfg.apiKey ? cfg.apiKey.slice(0, 4) + '****' + cfg.apiKey.slice(-4) : (keySet ? '环境变量已配置' : ''),
      keyFromEnv: !cfg.apiKey && (envKey || '').length > 20,
      engine: keySet ? 'llm' : 'local',
      searchProvider: cfg.searchProvider || 'auto',
      searchKeySet: !!(cfg.searchKey && cfg.searchKey.length > 6),
      searchKeyMasked: cfg.searchKey ? cfg.searchKey.slice(0, 3) + '****' + cfg.searchKey.slice(-3) : '',
      // 语音：前端只拿得到"配没配、能不能用"，拿不到 Key 本身
      asrBaseUrl: cfg.asrBaseUrl || '',
      asrModel: cfg.asrModel || '',
      asrKeySet: !!asrKey,
      asrKeyMasked: asrKey ? asrKey.slice(0, 3) + '****' + asrKey.slice(-3) : '',
      asrReady: voice.ready,
      asrFrom: voice.pick.source,
      asrNote: voice.text,
      /*
       * 看图模型：只暴露"填了什么、配没配 Key"，Key 本身不出本机。
       * 能不能直接看图（以及为什么不能）由 server 用 lib/vision 补一句过来。
       */
      vision: {
        baseUrl: (cfg.vision && cfg.vision.baseUrl) || '',
        model: (cfg.vision && cfg.vision.model) || '',
        keySet: !!(cfg.vision && String(cfg.vision.key || '').trim()),
        keyMasked: (cfg.vision && cfg.vision.key)
          ? String(cfg.vision.key).slice(0, 3) + '****' + String(cfg.vision.key).slice(-3) : ''
      }
    },
    user: S().user,
    clues: S().clues.slice().sort((a, b) => String(b.at).localeCompare(String(a.at))),
    reminders: S().reminders,
    messages: S().messages,
    // 旁路里被留下来的那几段：只在对话里显示，永远不进 messages、不参与推理
    kept: keptOf(),
    // 旁路里的对话只给界面看，和 messages 分开传，前端合并显示时才不会当成档案内容
    ephemeral: ephemeralInfo(),
    // 工坊：当前开着哪个模块、三个模块各攒了多少句、当前模块的对话
    workshop: workshopInfo(),
    probes: S().probes || [],
    // 还等着他补一句时间的那条（前端可以据此提示，也可以不管）
    pending: S().pending || null,
    // 正在等他的那几问（进一步询问）；界面可以据此提示，也可以不管
    // conv 是这段对话的户口，只给服务端做隔断用，不往页面上发
    deep: pubDeep(S().deep),
    reasonings: S().reasonings || [],
    files: (S().files || []).map(pubFile),
    docs: (S().docs || []).slice(0, 12).map(d => ({
      id: d.id, kind: d.kind, label: d.label,
      icon: ({ word: 'W', excel: 'X', ppt: 'P' })[d.kind] || 'F',
      name: d.name, path: d.path, bytes: d.bytes, stats: d.stats || {},
      opened: !!d.opened, app: d.app, note: d.openNote || '', at: d.at,
      url: '/api/office/file?id=' + d.id
    })),
    pushes: (S().pushes || []).slice(0, 10),
    /*
     * 这一轮刚递到他手上的那件东西（"心情不好"→上海几家甜的）。
     * 存下来是为了刷新之后还在：他可能关掉页面、过十分钟再回来看。
     */
    servePush: S().servePush || null,
    env: S().env,
    insight: S().insight,
    // 情绪轨迹：近 40 次读数，够画一条线；原话只留 40 字片段
    moods: recentMoods(40),
    stats: profileStats(),
    createdAt: S().createdAt,
    // 前端靠这两个字段渲染切换器：当前是谁、一共有谁
    assistant: { id: cur().id, name: nameOf(cur().id), builtin: cur().id === DEFAULT_ID, persona: personaOf(cur().id) },
    assistants: listAssistants()
  };
}

function resetAll() {
  const rec = cur();
  rec.state = defaultState();
  rec.state.config = globalCfg;   // 保留模型配置
  rec.fileTexts.clear();
  rec.lastBatch = null;
  flushRec(rec);
}

module.exports = {
  DIMENSIONS, DIM_KEYS, uid, nowISO, DATA_DIR, DEFAULT_ID,
  get: () => S(),
  set: (v) => { cur().state = v; },
  save, flush, commitReminders, publicState, dispose,
  // 按天留底：backupsOf 给界面/排查看，backupDaily 由 flushRec 自己调
  backupsOf,
  // 多助手
  run, curId, dirOf, nameOf,
  // 「这一句算谁的」：'chat' 主对话 / 'ws:<模块>' 工坊某一格
  runScope, scope: scopeNow,
  listAssistants, createAssistant, renameAssistant, removeAssistant,
  personaOf, setPersona,
  // 外观（界面偏好，不跟助手走）
  themeOf, setTheme,
  // 局域网口令（存在 config.json，只有"这台机器"一份）
  lanKeyOf, setLanKey,
  wallOf, wallPublic, setWall, clearWall, wallFile,
  switchAssistant, newSessionFor, activeId: () => reg.activeId,
  mergeClue, corroborate, forgetClue, findClue,
  batchForget, batchPatch, mergeClues, undoBatch, batchInfo,
  addReminder, updateReminder, removeReminder,
  setPending, clearPending, syncPending, pendingAlive,
  setDeep, clearDeep, deepOf, muteDeep,
  addProbe, openProbes, answerProbe, dropProbe, missProbe,
  addReasoning, updateReasoningProbe,
  addMood, recentMoods,
  addMessage, clearMessages, patchMessage, markSuperseded,
  addFile, getFile, getFileText, pubFile,
  addDoc, getDoc, readDocs,
  // 局内旁路（不上账）
  isEphemeral, setEphemeral, ephemeralInfo, ephMessages,
  // 旁路里留下的那几段（显示用，不算档案）
  keptOf, keepMessages, clearKept,
  // 工坊（只干活，不上账；按模块留对话）
  workshopActive, isWorkshop, setWorkshop, clearWorkshop, workshopInfo, workshopMessages, visibleMessages,
  addPush, readPush, unreadPushes,
  resetAll, profileStats
};
