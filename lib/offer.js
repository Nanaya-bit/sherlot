'use strict';
/**
 * 推送链：一次递一件，递完接着追问下一件
 *
 * 他说"好累"，档案里记着「嗜甜」「在上海」「爱看猫咪视频」「常用网易云」。
 * 一件事只能做一次推送：递完上海的甜品店，这场对话就结束了。
 * 但他的档案里还有别的东西——不该由他再开口问一遍，该由我们接着往下递。
 *
 * 所以这里是一条链：
 *   第 1 件（proactive 递的店单）
 *   → 追问「要不要我挑几首舒缓的、网易云能直接听的？」（这是第 2 件）
 *   → 他说"要" → 递第 2 件，再追问「要不要给你几个猫片的入口？」（第 3 件）
 *   → 他说"够了" → 当场收住，不再问
 *   → 档案里没有能接上的事实了 → 不问，链自己停（不硬凑）
 *
 * 三条规矩，和 proactive 一致：
 *   1. 只用档案里真有的事实。查不到就停，绝不为了"再推一条"去编店名、编链接。
 *   2. 一次一件。追问只说下一件，不列菜单（"我还能给你 A、B、C"是把选择推回给他）。
 *   3. 每件都说清凭什么——why 里写明用了哪条线索。
 *
 * 这个模块只管"下一件是什么、该不该问"，不管怎么说。怎么说在 proactive.line/block 里。
 */

const proactive = require('./proactive');
const { AREAS } = proactive;

/* ─────────────── 他是在答应，还是在叫停 ─────────────── */

const NEGATION = /(?:不|别|甭|勿|没)/;

/** 叫停。只在链开着、句子很短时才认（"不用了"常常是在拒绝别的事） */
const STOP_RE = /(?:够了|够啦|不用了|不用啦|不要了|不必了|别推了|别推荐了|别再推|到此为止|先不用|先这样|不用|算了|打住|停下来|不要|不需要|没兴趣|下次吧)/;

/*
 * 答应。必须整句就是"要"，不能只是"以'要'开头"——
 * "好累"以"好"开头，要是按前缀匹配，他连着喊两次累，第二次就成了"答应推送"。
 */
const YES_RE = /^(?:要|要啊|要呀|要的|要的呀|好的|好|好啊|好呀|好嘞|好吧|好滴|行|行啊|行呀|可以|可以啊|嗯|嗯嗯|嗯好|嗯呢|来|来吧|来呀|说|说说|看看|给我|发我|发吧|安排|需要|想|想听|想看|有吗|有啊|当然|必须|ok|okay|yes|中|成|阔以)$/i;

function short(t) {
  return String(t || '').trim().replace(/[\s，,。.！!？?~～…]+/g, '');
}

/** 他这句话是不是在叫停推送 */
function stop(text) {
  const t = short(text);
  if (!t || t.length > 12) return false;
  return STOP_RE.test(t);
}

/** 他这句话是不是在答应下一件 */
function accept(text) {
  const t = short(text);
  if (!t || t.length > 10) return false;
  if (NEGATION.test(t)) return false;
  return YES_RE.test(t);
}

/* ─────────────── 档案里有的，能变成什么 ─────────────── */

const DAY = 86400e3;

/** 越近的线索越值钱；三个月前的只作参考 */
function fresh(at) {
  const t = Date.parse(at || '') || 0;
  if (!t) return 0.6;
  const d = (Date.now() - t) / DAY;
  if (d <= 2) return 1;
  if (d <= 7) return 0.9;
  if (d <= 30) return 0.75;
  if (d <= 90) return 0.6;
  return 0.45;
}

/** 在一堆线索里找最贴题的一条（可用 = 没被改口） */
function factFor(clues, re, dims) {
  let best = null;
  for (const c of (clues || [])) {
    if (!c || c.supersededAt) continue;
    if (dims && dims.length && !dims.includes(c.dim)) continue;
    const s = String(c.title || '') + ' ' + String(c.detail || '');
    if (!re.test(s)) continue;
    const base = c.kind === 'fact' ? 1 : 0.7;
    const score = base * (0.5 + (Number(c.confidence) || 0.5)) * fresh(c.at || c.firstAt);
    if (!best || score > best.score) best = { clue: c, score, label: String(c.title || '').trim() };
  }
  return best;
}

/**
 * 每一件"能递的东西"。
 *
 * need：这句话要什么（proactive.INTENTS 的 key）；空表示什么场合都行。
 * match(ctx) 返回 null 表示"这一件现在递不出去"——宁可少一件，也不编。
 */
const OFFERS = [
  {
    id: 'music-calm',
    need: ['body', 'comfort', 'sleep', 'relax', 'lonely', 'stuck'],
    dim: 'interest',
    match: (c) => {
      const f = factFor(c.clues, /轻音乐|纯音乐|钢琴|器乐|网易云|歌单|听歌|白噪音|民谣|治愈/, ['interest', 'routine']);
      if (!f) {
        // 没线索：他这句话本身提到听歌也算
        if (!/轻音乐|纯音乐|听歌|歌单|音乐/.test(c.text)) return null;
        return {
          why: '你想听点东西', whyLabel: '',
          title: '几首能一直放着的轻音乐',
          lead: '不用挑，边做事边放着就行。',
          items: [
            { t: '坂本龙一《Merry Christmas Mr. Lawrence》', d: '钢琴，四分钟，情绪往下走的时候最稳' },
            { t: '久石让《Summer》', d: '轻快一点，走路、收拾屋子时听' },
            { t: '林海《琵琶语》', d: '纯器乐，不吵，当背景正好' },
            { t: '网易云搜「治愈系钢琴」', d: 'https://music.163.com/#/search/m/?s=治愈系钢琴 —— 点开是一整类，能连着放' }
          ],
          teaser: '要不要我给你几首舒缓的、网易云上能直接听的轻音乐？',
          pickLine: '这几首现在就能点开：'
        };
      }
      const piao = /网易云/.test(String(f.clue.title + ' ' + f.clue.detail));
      return {
        why: `爱听${/钢琴/.test(f.label) ? '钢琴' : '轻音乐'}${piao ? '，常用网易云' : ''}`,
        whyLabel: f.label,
        score: f.score,
        title: '几首能一直放着的轻音乐',
        lead: '不用挑，边做事边放着就行。',
        items: [
          { t: '坂本龙一《Merry Christmas Mr. Lawrence》', d: '钢琴，四分钟，情绪往下走的时候最稳' },
          { t: '久石让《Summer》', d: '轻快一点，走路、收拾屋子时听' },
          { t: '林海《琵琶语》', d: '纯器乐，不吵，当背景正好' },
          { t: '网易云搜「治愈系钢琴」', d: 'https://music.163.com/#/search/m/?s=治愈系钢琴 —— 点开是一整类，能连着放' }
        ],
        teaser: '要不要我给你几首舒缓的、网易云上能直接听的轻音乐？',
        pickLine: '这几首现在就能点开：'
      };
    }
  },
  {
    id: 'cat-video',
    need: ['body', 'comfort', 'sleep', 'relax', 'lonely', 'stuck'],
    dim: 'interest',
    match: (c) => {
      const f = factFor(c.clues, /猫|猫片|猫咪|宠物|狗|仓鼠|撸猫|动物/, ['interest', 'social']);
      if (!f) return null;
      return {
        why: '爱看猫',
        whyLabel: f.label,
        score: f.score,
        title: '猫片：三个能一直刷下去的入口',
        lead: '都是搜索页，点开就有新的，不用我一条条发。',
        items: [
          { t: 'B 站「猫咪日常」', d: 'https://search.bilibili.com/all?keyword=猫咪日常' },
          { t: 'B 站「猫咪救助」', d: 'https://search.bilibili.com/all?keyword=猫咪救助 —— 看别人把猫养好，比刷短视频解压' },
          { t: '抖音搜「猫咪」按最新翻', d: '别睡前看，越看越精神' }
        ],
        teaser: '要不要我给你几个猫片的入口，点开就有新的？',
        pickLine: '这几个入口点开就有新的：'
      };
    }
  },
  {
    id: 'sweet-run',
    need: ['body', 'comfort', 'food', 'lonely', 'relax'],
    dim: 'interest',
    match: (c) => {
      const f = factFor(c.clues, /甜|蛋糕|甜品|奶茶|巧克力|面包|烘焙|冰淇淋|糖/, ['interest']);
      if (!f) return null;
      const city = c.city ? c.city.name : '';
      return {
        why: `爱吃${/奶茶/.test(f.label) ? '甜的、带奶的' : '甜'}${city ? `，人在${city}` : ''}`,
        whyLabel: f.label,
        score: f.score,
        title: '下楼就能买到的三样甜的',
        lead: '不用特意跑一趟，楼下便利店和面包店就有。',
        items: [
          { t: '便利店的冷藏布丁', d: '五六块，甜度低，吃完不腻' },
          { t: '面包店的现烤蛋挞', d: '出炉那一炉最香，放凉了就不行' },
          { t: '超市冷柜的提拉米苏盒装', d: '二十上下，配一杯热水刚好' }
        ],
        teaser: '要不要我说几样楼下就能买到的甜的，比等外卖快？',
        pickLine: '楼下这三样就有：'
      };
    }
  },
  {
    id: 'city-quiet',
    need: ['comfort', 'relax', 'lonely', 'body'],
    dim: 'location',
    match: (c) => {
      if (!c.city) return null;
      const area = AREAS[c.city.name];
      if (!area || !(area.quiet || []).length) return null;
      const f = factFor(c.clues, new RegExp(c.city.name), ['location']);
      return {
        why: `人在${c.city.name}`,
        whyLabel: f ? f.label : '',
        score: (f && f.score) || 0.6,
        title: `${c.city.name}能坐一下午的地方`,
        lead: '不用消费很多，坐下就有人给你倒水的那种。',
        items: (area.quiet || []).slice(0, 3).map(x => {
          const i = x.indexOf('：');
          return i > 0 ? { t: x.slice(0, i), d: x.slice(i + 1) } : { t: x, d: '' };
        }),
        teaser: `要不要我挑几个${c.city.name}能待着的地方？`,
        pickLine: '这几处坐着不被赶：'
      };
    }
  },
  {
    id: 'sleep-reset',
    need: ['sleep', 'body', 'comfort'],
    dim: 'routine',
    match: (c) => {
      const f = factFor(c.clues, /熬夜|失眠|睡不着|睡眠|晚睡|作息|睡不够|起不来|两三点|一点睡/, ['routine', 'health']);
      if (!f) return null;
      return {
        why: '睡得晚',
        whyLabel: f.label,
        score: f.score,
        title: '今晚就能做的三件小事',
        lead: '不用一下子改过来，先把今晚这一觉弄好。',
        items: [
          { t: '睡前四十分钟把灯调暗', d: '大灯关掉，只留一盏，人自己会困' },
          { t: '手机放到伸手够不到的地方', d: '不是不看，是"要起身才能拿"' },
          { t: '明早固定一个起床时间', d: '哪怕只睡五小时，起的时间别飘' }
        ],
        teaser: '要不要我把今晚的睡觉时间记下来，到点提醒你？',
        pickLine: '今晚就这三件：'
      };
    }
  },
  {
    id: 'focus-step',
    need: ['stuck', 'body', 'comfort'],
    dim: 'skill',
    match: (c) => {
      const f = factFor(c.clues, /卡住|拖延|开不了头|写不出|学不进|没思路|做不完|复习|考试|作业|论文|代码|项目/, ['skill', 'routine']);
      if (!f && !/卡住|拖延|开不了头|写不出|学不进|没思路|做不完/.test(c.text)) return null;
      return {
        why: f ? '手上这件事卡着' : '你说卡住了',
        whyLabel: f ? f.label : '',
        score: (f && f.score) || 0.55,
        title: '先做第一步',
        lead: '卡住的时候不缺计划，缺一个能在二十分钟内做完的动作。',
        items: [
          { t: '只做前 200 字 / 前 10 行', d: '写完就停，允许它很烂' },
          { t: '定 25 分钟，响了就站起来', d: '不追进度，先把"坐下来"变成习惯' },
          { t: '把手机调成飞行模式放另一个房间', d: '不是靠意志力，是靠距离' }
        ],
        teaser: '要不要我把它拆成明天能做完的三步？',
        pickLine: '现在就能做的三步：'
      };
    }
  },
  {
    id: 'budget-swap',
    need: ['buy', 'body', 'comfort'],
    dim: 'finance',
    match: (c) => {
      const f = factFor(c.clues, /平价|便宜|实惠|性价比|预算|省钱|舍不得|贵/, ['finance']);
      if (!f) return null;
      return {
        why: '在意价格',
        whyLabel: f.label,
        score: f.score,
        title: '同样的东西，便宜在哪儿',
        lead: '不降要求，只换买法。',
        items: [
          { t: '看上一代', d: '新品发布后三个月，上一代普遍降两成，功能差得不多' },
          { t: '先租/先借一次', d: '一年用不到五次的，租比买划算' },
          { t: '等大促再下单', d: '把想买的放购物车，记下今天价，大促那天再看' }
        ],
        teaser: '要不要我按你的预算列个清单，把能省的地方标出来？',
        pickLine: '这三处最容易省：'
      };
    }
  }
];

/* ─────────────── 排一下：这一轮该递哪件 ─────────────── */

/**
 * 现在能递出去的东西，按"贴不贴这句话 + 线索可不可信 + 新不新"排序。
 * @param {object} state 档案
 * @param {{text?:string, intent?:string, now?:Date, mood?:object}} opt
 */
function candidates(state, opt) {
  const o = opt || {};
  const st = state || {};
  const clues = (st.clues || []).filter(c => c && !c.supersededAt);
  const text = String(o.text || '');
  const cityRec = safe(() => proactive.cityOf(clues)) || null;
  const city = cityRec ? { name: cityRec } : (st.user && st.user.city ? { name: st.user.city } : null);
  const ctx = { clues, text, city, intent: o.intent || '', now: o.now || new Date() };

  const out = [];
  for (const off of OFFERS) {
    if (o.intent && off.need && off.need.length && !off.need.includes(o.intent)) continue;
    let r = null;
    try { r = off.match(ctx); } catch (_) { r = null; }
    if (!r) continue;
    const fit = (!o.intent || !off.need) ? 0 : (off.need.includes(o.intent) ? 0.3 : 0);
    out.push({
      key: off.id,
      id: off.id,
      dim: off.dim,
      intent: o.intent || '',
      title: r.title,
      why: r.why,
      sayWhy: r.whyLabel ? `你说过${r.whyLabel}——` : '',
      lead: r.lead || '',
      items: r.items || [],
      teaser: r.teaser || '',
      ask: r.teaser || '',
      pickLine: r.pickLine || '',
      label: r.label || '',
      score: Math.round(((r.score || 0.5) + fit) * 100) / 100
    });
  }
  out.sort((a, b) => b.score - a.score);
  return out;
}

function safe(fn) {
  try { return fn(); } catch (_) { return null; }
}

/* ─────────────── 链本身 ─────────────── */

const MAX_CHAIN = 4;        // 一条链最多追问四次：再多就成了推销
const EXPIRE_MS = 30 * 60e3; // 半小时没接上，就当这段对话过去了

/** 第一件已经递了这件，第二件就不再重复同一个话题 */
const SKIP_BY_PUSH = {
  'taste-place': ['sweet-run', 'city-quiet'],
  'taste-area': ['sweet-run', 'city-quiet'],
  'taste-how': ['sweet-run'],
  'city-quiet': ['city-quiet']
};

/** 这一轮之后，链该是什么样 */
function turn(state, opt) {
  const o = opt || {};
  const st = state || {};
  const text = String(o.text || '');
  const now = o.now ? new Date(o.now) : new Date();
  const push = o.push || null;
  let ch = (st.chain && typeof st.chain === 'object') ? st.chain : null;

  // 放太久的那条自己烂掉：昨天问过的那一句，今天再答就莫名其妙
  if (ch && ch.at && (now.getTime() - Date.parse(ch.at) > EXPIRE_MS)) {
    st.chain = null;
    ch = null;
  }

  /* ① 他叫停：当场收，别再补一句"那我随时可以" */
  if (ch && stop(text)) {
    st.chain = null;
    return { hit: null, ask: '', closed: true, changed: true, note: '行，那就到这儿。想再要的时候说一声。' };
  }

  /* ② 他答应了：把挂着的那件递上去，再问下一件 */
  if (ch && ch.pending && accept(text)) {
    const pool = candidates(st, { text: ch.text || '', intent: ch.intent, now });
    const hit = pool.find(x => x.id === ch.pending) || null;
    if (!hit) {
      st.chain = null;
      return { hit: null, ask: '', closed: true, changed: true, note: '这条线索我记的不全了，先到这儿。' };
    }
    const seen = (ch.shown || []).concat([hit.id]);
    const next = pool.filter(x => !seen.includes(x.id))[0] || null;
    const count = (ch.count || 0) + 1;
    if (!next || count >= MAX_CHAIN) {
      st.chain = null;
      return { hit, ask: '', closed: true, changed: true, note: '' };
    }
    st.chain = Object.assign({}, ch, {
      at: now.toISOString(), shown: seen, pending: next.id, count, text: ch.text || ''
    });
    return { hit, ask: next.teaser, closed: false, changed: true, note: '' };
  }

  /* ③ 这一轮他提了新需求：由 proactive 递第一件，这里只负责挂上"下一件" */
  if (push) {
    /*
     * 已经递过甜食店的，下一件别又是"下楼买甜的"——
     * 追问的意义是换一件事，不是同一件事换个说法再说一遍。
     */
    const skip = SKIP_BY_PUSH[push.key] || [];
    const pool = candidates(st, { text, intent: push.intent, now })
      .filter(x => x.id !== push.key && !skip.includes(x.id));
    if (!pool.length) {
      // 档案里没有第二件能接上的：不追问。他要的是"有就给，没有就别说"
      st.chain = null;
      return { hit: null, ask: '', closed: false, changed: true, note: '' };
    }
    const next = pool[0];
    st.chain = {
      at: now.toISOString(),
      intent: push.intent || '',
      shown: [next.id],
      pending: next.id,
      count: 0,
      text
    };
    return { hit: null, ask: next.teaser, closed: false, changed: true, note: '' };
  }

  /* ④ 链开着、他却在说别的：这条链到此为止，别再拿昨晚的问句追他 */
  if (ch) {
    st.chain = null;
    return { hit: null, ask: '', closed: true, changed: true, note: '' };
  }

  return null;
}

module.exports = {
  turn, candidates, stop, accept, factFor, OFFERS,
  MAX_CHAIN, EXPIRE_MS
};
