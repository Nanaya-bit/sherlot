'use strict';
/**
 * 站内检索：他说"去 B站 搜一下""知乎上有没有""微博有这个号吗"，
 * 就别只拿整句去通用引擎碰运气——那是拿别人的目录找一个站里的号，找不到很正常。
 * 这一层真正进站里搜。
 *
 * 每个站点三件事：
 *   words   他怎么说这个站（B站 / 小破站 / 哔哩哔哩…）
 *   direct  真进站搜（有公开接口的：B站、微博、GitHub、Steam、网易云、QQ音乐、豆瓣）
 *   engine  没有接口、或被拦的：借 360 的 site: 语法搜这个域名（知乎、贴吧、小红书、抖音）
 *   page    站内搜索页——永远给得出来，搜不到也有个能点的入口
 *
 * 一条原则：站里搜出来的东西，名字里没有他给的那个词，就不算数。
 * B站对任何词都能返回 20 条不相干的视频（"Virt_Paradise" 能搜回"V AM 模拟人"），
 * 不筛就等于拿垃圾喂模型。
 */

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

let _fetch = (url, opt) => fetch(url, opt);
function setFetch(fn) { _fetch = fn || ((url, opt) => fetch(url, opt)); }

const enc = s => encodeURIComponent(String(s || ''));
const CK_MS = 20 * 60 * 1000;
const jar = new Map();

async function getText(url, opt) {
  const o = opt || {};
  const res = await _fetch(url, {
    method: o.method || 'GET',
    headers: Object.assign({
      'User-Agent': o.ua || UA,
      'Accept-Language': 'zh-CN,zh;q=0.9',
      Accept: 'text/html,application/json;q=0.9,*/*;q=0.8'
    }, o.headers || {}),
    body: o.body,
    redirect: 'follow',
    signal: AbortSignal.timeout(o.timeout || 12000)
  });
  const text = await res.text();
  return { ok: !!res.ok, status: res.status, text, headers: res.headers };
}

function setCookies(headers) {
  try {
    const list = headers && headers.getSetCookie ? headers.getSetCookie() : [];
    return list.map(s => s.split(';')[0]).join('; ');
  } catch (_) { return ''; }
}

/** 暖一次手，拿一站自己的 cookie：没有它，B站接口会甩 412，微博会甩访客页 */
async function freshCookie(kind) {
  if (kind === 'bilibili') {
    const r = await getText('https://www.bilibili.com/', { timeout: 9000 });
    return setCookies(r.headers);
  }
  if (kind === 'weibo') {
    const g = await getText('https://passport.weibo.com/visitor/genvisitor', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Referer: 'https://weibo.com/' },
      body: 'cb=gen_callback&fp=' + enc('{"os":"1","browser":"Chrome131","fonts":"undefined","screenInfo":"1920*1080*24","plugins":""}'),
      timeout: 9000
    });
    const tid = (g.text.match(/"tid":"([^"]+)"/) || [])[1];
    if (!tid) return '';
    const inc = await getText('https://passport.weibo.com/visitor/visitor?a=incarnate&t=' + enc(tid) + '&w=2&c=095&gc=&cb=check&from=weibo.com', {
      headers: { Referer: 'https://weibo.com/' }, timeout: 9000
    });
    return setCookies(inc.headers);
  }
  return '';
}

async function cookieFor(kind, force) {
  const hit = jar.get(kind);
  if (!force && hit && Date.now() - hit.at < CK_MS) return hit.cookie;
  let cookie = '';
  try { cookie = await freshCookie(kind); } catch (_) { cookie = ''; }
  jar.set(kind, { at: Date.now(), cookie });
  return cookie;
}

/* ---------------- 站表 ---------------- */

const REG = [
  {
    id: 'bilibili', name: 'B站', host: 'bilibili.com', scanned: 'UP主、视频、专栏、直播',
    words: ['B站', 'b站', '哔哩哔哩', '哔哩', 'bilibili', 'Bilibili', '小破站'],
    page: q => 'https://search.bilibili.com/all?keyword=' + enc(q)
  },
  {
    id: 'weibo', name: '微博', host: 'weibo.com', engine: 'weibo.com', scanned: '账号',
    words: ['微博', '新浪微博', 'weibo', 'Weibo'],
    page: q => 'https://s.weibo.com/weibo?q=' + enc(q)
  },
  {
    id: 'zhihu', name: '知乎', host: 'zhihu.com', engine: 'zhihu.com', scanned: '站内网页',
    words: ['知乎', 'zhihu', 'Zhihu'],
    page: q => 'https://www.zhihu.com/search?type=content&q=' + enc(q)
  },
  {
    id: 'tieba', name: '贴吧', host: 'tieba.baidu.com', engine: 'tieba.baidu.com', scanned: '站内网页',
    words: ['贴吧', '百度贴吧', 'tieba'],
    page: q => 'https://tieba.baidu.com/f/search/res?ie=utf-8&qw=' + enc(q)
  },
  {
    id: 'xiaohongshu', name: '小红书', host: 'xiaohongshu.com', engine: 'xiaohongshu.com', scanned: '站内笔记',
    words: ['小红书', '小红书号', 'xiaohongshu', 'RED'],
    page: q => 'https://www.xiaohongshu.com/search_result?keyword=' + enc(q)
  },
  {
    id: 'douyin', name: '抖音', host: 'douyin.com', engine: 'douyin.com', scanned: '站内视频',
    words: ['抖音', 'douyin', 'Douyin'],
    page: q => 'https://www.douyin.com/search/' + enc(q)
  },
  {
    id: 'github', name: 'GitHub', host: 'github.com', engine: 'github.com', scanned: '仓库、账号',
    words: ['GitHub', 'github', 'Github'],
    page: q => 'https://github.com/search?q=' + enc(q)
  },
  {
    id: 'youtube', name: 'YouTube', host: 'youtube.com', engine: 'youtube.com', scanned: '视频',
    words: ['YouTube', 'youtube', '油管'],
    page: q => 'https://www.youtube.com/results?search_query=' + enc(q)
  },
  /*
   * 娱乐与生活：这四个都有公开接口，能真进站。
   * 他说"Steam上多少钱""网易云上搜一下""豆瓣评分多少"，不该只丢给通用引擎。
   */
  {
    id: 'steam', name: 'Steam', host: 'store.steampowered.com',
    words: ['Steam', 'steam', 'STEAM', 'steam商店', '蒸汽平台'],
    scanned: '游戏、捆绑包',
    page: q => 'https://store.steampowered.com/search/?term=' + enc(q)
  },
  {
    id: 'netease', name: '网易云音乐', host: 'music.163.com',
    words: ['网易云音乐', '网易云', '网抑云', 'netease', 'NetEase'],
    scanned: '歌曲、歌手、专辑、歌单',
    page: q => 'https://music.163.com/#/search/m/?s=' + enc(q) + '&type=1'
  },
  {
    id: 'qqmusic', name: 'QQ音乐', host: 'y.qq.com',
    words: ['QQ音乐', 'qq音乐', 'QQ 音乐', 'qqmusic', 'QQMusic', 'Q音'],
    scanned: '歌曲',
    page: q => 'https://y.qq.com/n/ryqq/search?w=' + enc(q)
  },
  {
    id: 'douban', name: '豆瓣', host: 'douban.com',
    words: ['豆瓣电影', '豆瓣读书', '豆瓣音乐', '豆瓣', 'douban', 'Douban'],
    scanned: '电影、剧集、书、音乐',
    page: q => 'https://www.douban.com/search?q=' + enc(q)
  },
  {
    /*
     * 百度自家的搜索页对机房 IP 要验证码（十次有九次只回一个"安全验证"），
     * 所以这一站走通用搜索，但把话说明白：用的是 360 的公开结果，不是装作百度通了。
     */
    id: 'baidu', name: '百度', host: 'baidu.com', general: true,
    words: ['百度', 'baidu', 'Baidu'],
    page: q => 'https://www.baidu.com/s?wd=' + enc(q)
  }
];

const HOSTWORDS = [
  ['bilibili.com', 'bilibili'], ['b23.tv', 'bilibili'],
  ['weibo.com', 'weibo'], ['weibo.cn', 'weibo'],
  ['zhihu.com', 'zhihu'], ['tieba.baidu.com', 'tieba'],
  ['xiaohongshu.com', 'xiaohongshu'], ['douyin.com', 'douyin'],
  ['github.com', 'github'], ['youtube.com', 'youtube'], ['youtu.be', 'youtube'],
  ['store.steampowered.com', 'steam'], ['steampowered.com', 'steam'], ['steamcommunity.com', 'steam'],
  ['music.163.com', 'netease'], ['y.qq.com', 'qqmusic'], ['i.y.qq.com', 'qqmusic'],
  ['douban.com', 'douban'],
  ['baidu.com', 'baidu']
];

function byId(id) {
  const s = String(id || '').replace(/^site:/, '');
  const hit = REG.find(x => x.id === s);
  if (hit) return hit;
  return virtual(s);
}

function virtual(host) {
  const h = String(host || '').toLowerCase().replace(/^www\./, '');
  if (!h) return null;
  return {
    id: h, name: h, host: h, engine: h, virtual: true,
    words: [h],
    page: q => 'https://' + h + '/search?q=' + enc(q)
  };
}

/** 这句话里点的是哪个站（先认网址，再认名字，最后认"xx.com"这种写法） */
function detect(text) {
  const t = String(text || '');
  if (!t) return null;
  const u = t.match(/https?:\/\/([^\s/?#]+)/i);
  if (u) {
    const host = u[1].toLowerCase().replace(/^www\./, '');
    const known = HOSTWORDS.find(x => host === x[0] || host.endsWith('.' + x[0]));
    return known ? byId(known[1]) : virtual(host);
  }
  for (const s of REG) {
    for (const w of s.words) {
      if (w === 'RED') continue;      // 大写 RED 太容易误伤英文句子
      if (t.includes(w)) return s;
    }
  }
  const d = t.match(/(?:^|[\s，,、])([a-z0-9][a-z0-9-]{1,30}\.(?:com|cn|net|org|io|cc|me|tv|xyz|top|app|dev))(?=$|[\s，,。！!？?])/i);
  if (d) return virtual(d[1].toLowerCase());
  return null;
}

/**
 * "在B站搜一下《xxx》有没有开服" → "《xxx》 开服"
 * 站名、客套、"有没有这个号"这类词留在搜索词里，只会把结果搅浑。
 */
function toQuery(site, q) {
  let s = ' ' + String(q || '') + ' ';
  const words = ((site && site.words) || []).filter(Boolean).slice()
    .sort((a, b) => b.length - a.length);   // "百度贴吧"要整块摘，别先摘成"百度"+"里"
  if (words.length) {
    const alt = words.map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
    // 站名连同后面的"上/里/站内"一起拿掉："知乎上怎么看" → "怎么看"
    s = s.replace(new RegExp('(?:' + alt + ')\\s*(?:上|里|站内|里面)?', 'g'), ' ');
  }
  if (site && site.host) s = s.split(site.host).join(' ');
  s = s
    .replace(/(?:站内|站里|里面)/g, ' ')
    // "在/去"只有单独成词时才摘：它们是虚词，但也是"在线""去年"的头一个字
    .replace(/(^|\s)(?:在|去)(?=\s|搜|查|找|看)/g, ' ')
    .replace(/(?:这个号|那个号|这个账号|那个账号|账号|的号)/g, ' ')
    .replace(/(?:有没有|有哪些|有什么|是不是|是什么|是谁|是啥|在不在|搜一下|搜搜|搜索|查一下|查查|查下|看看|看一下|帮我|帮忙|麻烦|你去)/g, ' ')
    // 价格/评分/发售这类"要什么"的词，站内接口不认，留着只会搜空
    .replace(/(?:多少钱|多少|几块钱|价格|售价|打折|折扣|史低|特惠|评分|口碑|几分|值得买|值得看|值得读|好不好玩|好玩吗|好看吗|好不好|怎么样|什么时候上映|什么时候发售|什么时候出|什么时候上线|谁唱的?|唱的|原唱是谁)/g, ' ')
    .replace(/(?:怎么看|怎么说|怎么|如何|为什么|为啥|在哪|有人提过)/g, ' ')
    .replace(/(?:不对啊|不对|不是啊|哪有|明明有|确实有|真的有|就是有|肯定有|绝对有|我说的是|我说过)/g, ' ')
    .replace(/的内容|的东西|这个视频|那个视频/g, ' ')
    .replace(/[，,。；;：:！!？?、"'“”‘’《》〈〉]/g, ' ')
    .replace(/(?:^|\s)(?:吗|呢|吧|啊|呀|嘛)(?=\s|$)/g, ' ')
    .replace(/(?:^|\s)有(?=\s|$)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  s = s.replace(/^(?:的|了)\s*/, '').replace(/^号$/, '').replace(/^有$/, '').trim();
  return s;
}

/**
 * 他没说出要找什么（"B站有这个号啊"），从上一轮里把那个名字捞出来：
 * 《书名号》、引号，或一串拉丁字母（Virt_Paradise）。
 */
function contextQuery(text, lastAsst) {
  const t = String(lastAsst || '');
  if (!t) return '';
  const q = t.match(/《([^》]{2,40})》|“([^”]{2,24})”|「([^」]{2,24})」|"([^"]{2,24})"/);
  if (q) return q[1] || q[2] || q[3] || q[4] || '';
  const latin = (t.match(/[A-Za-z][A-Za-z0-9_.\-]{2,}/g) || [])
    .filter(x => x.length >= 3
      && !/^(?:https?|www|com|cn|net|org)$/i.test(x)
      && !/^www\./i.test(x)
      && !/\.(?:com|cn|net|org|io|cc|me|tv|app|dev|html?)$/i.test(x));
  if (latin.length) return latin.sort((a, b) => b.length - a.length)[0];
  return '';
}

/* ---------------- 没点名，但问的就是那一类 ---------------- */

/**
 * "《三体》评分多少""《黑神话》什么时候发售"——他没说豆瓣、也没说 Steam，
 * 但这类东西最准的目录就在那儿。认得出类别就进站查，比拿整句丢给通用引擎强。
 *
 * 只在两件事同时成立时才认：句子里有《》引号里的具体名字，且有类别的词。
 * "这个游戏多少钱"不认——连是哪个游戏都不知道，进 Steam 也只能搜回一屏无关的东西。
 */
const GUESS = [
  {
    id: 'steam',
    cat: /(?:游戏|单机|联机|3A|独立游戏|dlc|steam|发售|开售|公测|开测|史低|打折)/i,
    ask: /[?？]|吗|呢|多少|几时|什么时候|哪天|值不值|好不好|有没有|怎么样|搜|查|找|看看/
  },
  {
    id: 'douban',
    cat: /(?:电影|电视剧|剧集|纪录片|动漫|番剧|动画|小说|书|作者|主演|导演|评分|好看|讲什么|谁演的)/,
    ask: /[?？]|吗|呢|多少|几分|怎么样|好不好|值不值|有没有|谁|讲什么|搜|查|找|看看/
  },
  {
    id: 'netease',
    cat: /(?:歌|歌曲|专辑|歌手|歌词|单曲|翻唱|原唱|唱的|音乐)/,
    ask: /[?？]|吗|呢|谁|哪首|什么|有没有|好听|怎么样|搜|查|找|看看/
  }
];

/** 句子里《》/引号包着的那个名字——没它就不猜站 */
function entityOf(text) {
  const t = String(text || '');
  const q = t.match(/《([^》]{2,40})》|“([^”]{2,24})”|「([^」]{2,24})」|"([^"]{2,24})"/);
  if (!q) return '';
  return String(q[1] || q[2] || q[3] || q[4] || '').trim();
}

/**
 * 认类别。返回 {site, query}（query 是书名号里那个名字），认不出返回 null。
 */
function guess(text) {
  const t = String(text || '');
  if (!t) return null;
  const name = entityOf(t);
  if (!name) return null;
  for (const g of GUESS) {
    if (g.cat.test(t) && g.ask.test(t)) {
      const s = byId(g.id);
      if (s) return { site: s, query: name };
    }
  }
  return null;
}

/* ---------------- B站 ---------------- */

const NORM = s => String(s || '').toLowerCase().replace(/[\s_\-.·・]+/g, '');

function sameName(a, b) {
  const x = NORM(a), y = NORM(b);
  return !!x && !!y && x === y;
}

/** 标题跟搜索词贴不贴：0 = 就是这个词，1 = 带括号后缀的同名版本，2 = 以它开头，3 = 只是沾边 */
function titleRank(title, q) {
  const h = NORM(title), w = NORM(q);
  if (!w) return 3;
  if (h === w) return 0;
  if (h.replace(/[（(【\[].*$/, '') === w) return 1;
  if (h.startsWith(w)) return 2;
  return 3;
}

/**
 * 这段文字算不算提到了 q。
 * 名字类的（拉丁字母、带下划线）要严：Virt_Paradise 不能靠一个 paradise 混过去；
 * 中文短语（"我的世界服务器"）放宽到二字片段覆盖七成——标题里常夹着"1.20""推荐"。
 */
function cover(text, q) {
  const h = NORM(text), w = NORM(q);
  if (!w || !h) return false;
  if (h.includes(w)) return true;
  if (!/[\u4e00-\u9fa5]/.test(w) || w.length < 4) return false;
  let hit = 0, all = 0;
  for (let i = 0; i < w.length - 1; i++) {
    const g = w.slice(i, i + 2);
    if (!/[\u4e00-\u9fa5]{2}/.test(g)) continue;
    all++;
    if (h.includes(g)) hit++;
  }
  return all > 0 && hit / all >= 0.7;
}

function variantsOf(q) {
  const base = String(q || '').trim();
  const out = [base];
  const flat = base.replace(/[_\-./]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (flat && flat !== base) out.push(flat);
  const glue = base.replace(/[\s_\-./]+/g, '');
  if (glue && glue !== base) out.push(glue);
  return [...new Set(out.filter(Boolean))].slice(0, 3);
}

async function biliJson(type, keyword) {
  const path = '/x/web-interface/search/type?search_type=' + type + '&keyword=' + enc(keyword);
  for (let i = 0; i < 2; i++) {
    const ck = await cookieFor('bilibili', i > 0);
    let r;
    try {
      r = await getText('https://api.bilibili.com' + path, {
        headers: { Referer: 'https://search.bilibili.com/', Cookie: ck },
        timeout: 9000
      });
    } catch (e) { return { code: -1 }; }
    if (r.status === 412) continue;            // 风控：换一张 cookie 再来
    try { return JSON.parse(r.text); } catch (_) { return { code: -1 }; }
  }
  return { code: 412 };
}

function biliUsers(json, q) {
  const arr = (json && json.data && json.data.result) || [];
  const out = [];
  for (const u of arr) {
    const name = String(u.uname || '');
    if (!name) continue;
    const exact = sameName(name, q);
    if (!exact && !NORM(name).includes(NORM(q))) continue;
    out.push({
      title: 'UP主：' + name,
      url: 'https://space.bilibili.com/' + u.mid,
      snippet: [
        u.fans ? '粉丝 ' + u.fans : '',
        u.usign ? String(u.usign).replace(/\s+/g, ' ').slice(0, 80) : ''
      ].filter(Boolean).join(' · '),
      site: 'B站', kind: 'UP主', exact
    });
  }
  return out;
}

function biliVideos(json, q) {
  const arr = (json && json.data && json.data.result) || [];
  const out = [];
  for (const v of arr) {
    const title = String(v.title || '').replace(/<[^>]+>/g, '');
    const desc = String(v.description || '');
    if (!title) continue;
    if (!cover(title + desc + (v.author || ''), q)) continue;
    const d = v.pubdate ? new Date(Number(v.pubdate) * 1000) : null;
    out.push({
      title,
      url: v.bvid ? 'https://www.bilibili.com/video/' + v.bvid : (v.arcurl || ''),
      snippet: [
        v.author ? 'UP：' + v.author : '',
        v.play ? '播放 ' + v.play : '',
        d && !isNaN(d) ? d.toISOString().slice(0, 10) : ''
      ].filter(Boolean).join(' · '),
      site: 'B站', kind: '视频', exact: true
    });
  }
  return out;
}

async function biliSearch(q, opt) {
  const limit = (opt && opt.limit) || 5;
  const out = { results: [], near: [], blocked: false, note: '' };

  const [u1, v1] = await Promise.all([biliJson('bili_user', q), biliJson('video', q)]);
  if (u1.code === 412 || v1.code === 412) out.blocked = true;
  out.results.push(...biliUsers(u1, q), ...biliVideos(v1, q));

  // 账号是最难找的：UP主那儿一条没有，就再试"专栏 / 直播"，有人会拿它当服务器公告
  if (!out.results.length) {
    const [a1, l1] = await Promise.all([biliJson('article', q), biliJson('live_room', q)]);
    const arts = ((a1 && a1.data && a1.data.result) || [])
      .map(a => ({ title: String(a.title || '').replace(/<[^>]+>/g, ''), id: a.id }))
      .filter(a => a.title && cover(a.title, q))
      .map(a => ({
        title: a.title, url: 'https://www.bilibili.com/read/cv' + a.id,
        snippet: 'B站专栏', site: 'B站', kind: '专栏', exact: true
      }));
    const lives = ((l1 && l1.data && l1.data.result) || [])
      .map(x => ({ title: String(x.title || '').replace(/<[^>]+>/g, ''), room: x.roomid, uname: x.uname }))
      .filter(x => x.title && cover(x.title + (x.uname || ''), q))
      .map(x => ({
        title: x.title, url: 'https://live.bilibili.com/' + x.room,
        snippet: '直播间' + (x.uname ? ' · ' + x.uname : ''), site: 'B站', kind: '直播', exact: true
      }));
    out.results.push(...arts, ...lives);
  }

  // 换写法再试：Virt_Paradise / Virt Paradise / VirtParadise
  if (!out.results.length) {
    for (const v of variantsOf(q).slice(1)) {
      const j = await biliJson('bili_user', v);
      const got = biliUsers(j, v);
      if (got.length) { out.results.push(...got); break; }
    }
  }

  /*
   * 还是没有：退一步，用最长的那个词做前缀（"Virt_Paradise" → "Virt"），
   * 把名字里带它的账号列出来。他说"绝对有这个号"，那就给他能自己认出来的候选，
   * 而不是一句"没有"。
   */
  if (!out.results.length) {
    const prefix = (String(q).match(/[A-Za-z]{2,}/) || [''])[0];
    if (prefix && NORM(prefix) !== NORM(q)) {
      const j = await biliJson('bili_user', prefix);
      const near = biliUsers(j, prefix).slice(0, 6).map(x => Object.assign({}, x, { near: true }));
      if (near.length) {
        out.near = near;
        out.note = '没有正好叫这个名字的 UP主；名字里带「' + prefix + '」的有 ' + near.length + ' 个，看看是不是其中一个';
      }
    }
  }

  out.results = dedupe(out.results).slice(0, limit);
  return out;
}

/* ---------------- GitHub ---------------- */

function ghItems(repos, users, q) {
  const out = [];
  for (const r of ((repos && repos.items) || [])) {
    const name = String(r.full_name || r.name || '');
    if (!name) continue;
    if (!NORM(name + ' ' + (r.description || '')).includes(NORM(q))) continue;
    out.push({
      title: '仓库：' + name,
      url: r.html_url,
      snippet: [
        r.stargazers_count ? '★ ' + r.stargazers_count : '',
        r.language || '',
        String(r.description || '').slice(0, 80)
      ].filter(Boolean).join(' · '),
      site: 'GitHub', kind: '仓库', exact: sameName(name.split('/').pop(), q)
    });
  }
  for (const u of ((users && users.items) || [])) {
    const login = String(u.login || '');
    if (!login) continue;
    if (!NORM(login).includes(NORM(q))) continue;
    out.push({
      title: '账号：' + login,
      url: u.html_url,
      snippet: 'GitHub 用户',
      site: 'GitHub', kind: '账号', exact: sameName(login, q)
    });
  }
  return out;
}

async function githubSearch(q, opt) {
  const limit = (opt && opt.limit) || 5;
  const out = { results: [], near: [], blocked: false, note: '' };
  const headers = { 'User-Agent': 'Sherlot', Accept: 'application/vnd.github+json' };
  try {
    const [repos, users] = await Promise.all([
      getText('https://api.github.com/search/repositories?per_page=' + limit + '&q=' + enc(q), { headers, timeout: 9000 }),
      getText('https://api.github.com/search/users?per_page=' + Math.min(limit, 5) + '&q=' + enc(q), { headers, timeout: 9000 })
    ]);
    let rj = null, uj = null;
    try { rj = JSON.parse(repos.text); } catch (_) { }
    try { uj = JSON.parse(users.text); } catch (_) { }
    if (!rj && !uj) out.blocked = true;
    out.results = ghItems(rj, uj, q);
  } catch (e) {
    out.blocked = true;
  }
  return out;
}

/* ---------------- 微博 ---------------- */

function parseWeiboUsers(html, q) {
  const parts = String(html || '').split('class="card card-user-b');
  const out = [];
  for (const p of parts.slice(1)) {
    const href = (p.match(/href="(\/\/weibo\.com\/u\/\d+)"/) || [])[1];
    const name = (p.match(/class="name"[^>]*>([\s\S]*?)<\/a>/) || [])[1];
    const fans = (p.match(/粉丝：\s*([\d,]+)/) || [])[1];
    if (!href || !name) continue;
    const n = String(name).replace(/<[^>]+>/g, '').trim();
    if (!n) continue;
    if (q && !NORM(n).includes(NORM(q))) continue;
    out.push({
      title: '微博：' + n,
      url: 'https:' + href,
      snippet: (fans ? '粉丝 ' + fans : '') + (sameName(n, q) ? ' · 名字对得上' : ''),
      site: '微博', kind: '账号', exact: sameName(n, q)
    });
  }
  return out;
}

async function weiboSearch(q, opt) {
  const out = { results: [], near: [], blocked: false, note: '' };
  const ck = await cookieFor('weibo');
  let r;
  try {
    r = await getText('https://s.weibo.com/user?q=' + enc(q), {
      headers: { Cookie: ck, Referer: 'https://s.weibo.com/' }, timeout: 9000
    });
  } catch (e) { out.blocked = true; return out; }
  if (/Sina Visitor System|请登录|passport\.weibo\.com\/sso/i.test(r.text) && r.text.length < 5000) out.blocked = true;
  out.results = parseWeiboUsers(r.text, q).slice(0, (opt && opt.limit) || 5);
  return out;
}

/* ---------------- Steam ---------------- */

/** Steam 的价格单位是"分"，货币跟着 cc 走 */
function money(cents, currency) {
  const sym = { CNY: '¥', USD: '$', EUR: '€', GBP: '£', JPY: '¥' }[currency];
  const n = (Number(cents || 0) / 100).toFixed(2).replace(/\.00$/, '');
  return sym ? sym + n : n + (currency ? ' ' + currency : '');
}

function steamPrice(p) {
  if (!p) return '';
  if (!p.final) return p.final === 0 ? '免费' : '';
  if (p.initial && p.initial > p.final) {
    return `${money(p.final, p.currency)}（原价 ${money(p.initial, p.currency)}，-${Math.round((1 - p.final / p.initial) * 100)}%）`;
  }
  return money(p.final, p.currency);
}

function steamItems(json, q, limit) {
  const items = (json && json.items) || [];
  const out = [];
  for (const it of items) {
    const name = String(it.name || '').trim();
    if (!name) continue;
    const pl = it.platforms || {};
    const plat = [pl.windows && 'Win', pl.mac && 'Mac', pl.linux && 'Linux'].filter(Boolean).join('/');
    out.push({
      title: name,
      url: 'https://store.steampowered.com/app/' + it.id + '/',
      snippet: [steamPrice(it.price), it.metascore ? `媒体评分 ${it.metascore}` : '', plat].filter(Boolean).join(' · '),
      site: 'Steam', kind: it.type === 'package' ? '捆绑包' : '游戏', exact: cover(name, q)
    });
    if (out.length >= limit) break;
  }
  return out;
}

/** 发售日这类信息只在详情接口里；只问详情时才多跑一趟，且给死 2.5 秒 */
async function steamDate(id) {
  const r = await getText('https://store.steampowered.com/api/appdetails?appids=' + id + '&l=schinese&cc=CN', { timeout: 2500 });
  const j = JSON.parse(r.text);
  const d = j && j[String(id)] && j[String(id)].data;
  if (!d) return '';
  return [
    d.release_date && d.release_date.date ? '发售 ' + d.release_date.date : '',
    (d.genres || []).slice(0, 3).map(g => g.description).filter(Boolean).join('/')
  ].filter(Boolean).join(' · ');
}

async function steamSearch(q, opt) {
  const limit = (opt && opt.limit) || 5;
  const out = { results: [], near: [], blocked: false, note: '' };
  const url = term => 'https://store.steampowered.com/api/storesearch/?term=' + enc(term) + '&l=schinese&cc=CN';
  let j = null;
  try {
    const r = await getText(url(q), { timeout: 4500 });
    j = JSON.parse(r.text);
  } catch (e) {
    out.blocked = true;
  }
  if (j) out.results = steamItems(j, q, limit);

  /*
   * 商店里的标题常带冒号（"黑神话：悟空"），他说的时候多半不打。
   * 整串对不上，就拿最前面的三个汉字再问一次——"黑神话悟空" → "黑神话"能搜到。
   */
  if (j && !out.results.length && /[\u4e00-\u9fa5]/.test(q)) {
    const pre = String(q).replace(/[^\u4e00-\u9fa5]/g, '').slice(0, 3);
    if (pre.length >= 2 && pre !== q) {
      try {
        const r2 = await getText(url(pre), { timeout: 3500 });
        out.results = steamItems(JSON.parse(r2.text), pre, limit);
        if (out.results.length) out.note = `整串没对上，用「${pre}」搜到的`;
      } catch (_) { }
    }
  }

  /*
   * 接口整段没连上（这个站偶尔几秒内完全不通）：退到公开网页里找这个站的页面，
   * 总比一口咬定"Steam 没有"强。
   */
  if (!out.results.length && out.blocked) {
    const fb = await bingHost('store.steampowered.com', q, limit, 4000).catch(() => []);
    if (fb.length) {
      out.results = fb.map(x => Object.assign({}, x, { site: 'Steam', kind: '商店页' }));
      out.note = 'Steam 的接口这趟没连上，这几条是从公开网页里找到的商店页';
      out.blocked = false;
    }
  }

  if (!out.results.length && !out.blocked && !out.note && /[\u4e00-\u9fa5]/.test(q)) {
    out.note = 'Steam 的公开接口只按英文标题索引，中文名这一趟没搜到——可以用英文名再试';
  }

  // 问发售/配置：把第一名的详情翻一眼（只在真问详情时才多这一趟）
  if (out.results.length && /发售|上市|上线|什么时候出|配置|要求|好评|评价/.test(q)) {
    const id = (String(out.results[0].url).match(/app\/(\d+)/) || [])[1];
    if (id) {
      try {
        const d = await steamDate(id);
        if (d) out.results[0].snippet = [d, out.results[0].snippet].filter(Boolean).join(' · ');
      } catch (_) { }
    }
  }
  return out;
}

/* ---------------- 网易云音乐 ---------------- */

function mmss(ms) {
  const s = Math.round(Number(ms || 0) / 1000);
  if (!s) return '';
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}

function neteaseItems(json, type, q) {
  const r = (json && json.result) || {};
  const out = [];
  if (type === 1) {
    for (const s of (r.songs || [])) {
      const name = String(s.name || '');
      const ar = s.ar || s.artists || [];
      const singers = ar.map(a => a.name).filter(Boolean).join('/');
      if (!name || !cover(name + ' ' + singers, q)) continue;
      const al = s.al || s.album || {};
      out.push({
        title: '歌曲：' + name + (singers ? ' — ' + singers : ''),
        url: 'https://music.163.com/song?id=' + s.id,
        snippet: [al.name ? '专辑《' + al.name + '》' : '', mmss(s.dt || s.duration), '网易云'].filter(Boolean).join(' · '),
        site: '网易云音乐', kind: '歌曲', exact: sameName(name, q),
        _r: titleRank(name, q)
      });
    }
    /*
     * 这个站的搜索里，翻唱常常排在原唱前面（"晴天"前几条全是翻唱版），
     * 按"标题是不是就是这个词"排一下：不带括号后缀的版本先出来。
     */
    out.sort((a, b) => a._r - b._r);
    out.forEach(x => { delete x._r; });
  } else if (type === 100) {
    for (const a of (r.artists || [])) {
      const name = String(a.name || '');
      if (!name || !cover(name + ' ' + (a.alias || []).join(' '), q)) continue;
      out.push({
        title: '歌手：' + name,
        url: 'https://music.163.com/artist?id=' + a.id,
        snippet: [
          a.alias && a.alias.length ? a.alias.slice(0, 2).join('/') : '',
          a.musicSize ? '单曲 ' + a.musicSize : '',
          a.albumSize ? '专辑 ' + a.albumSize : ''
        ].filter(Boolean).join(' · '),
        site: '网易云音乐', kind: '歌手', exact: sameName(name, q)
      });
    }
  } else if (type === 10) {
    for (const a of (r.albums || [])) {
      const name = String(a.name || '');
      const singer = (a.artist && a.artist.name) || '';
      if (!name || !cover(name + ' ' + singer, q)) continue;
      const d = a.publishTime ? new Date(Number(a.publishTime)) : null;
      out.push({
        title: '专辑：' + name + (singer ? ' — ' + singer : ''),
        url: 'https://music.163.com/album?id=' + a.id,
        snippet: [d && !isNaN(d) ? d.toISOString().slice(0, 10) : '', a.size ? a.size + ' 首' : ''].filter(Boolean).join(' · '),
        site: '网易云音乐', kind: '专辑', exact: sameName(name, q)
      });
    }
  } else if (type === 1000) {
    for (const p of (r.playlists || [])) {
      const name = String(p.name || '');
      if (!name || !cover(name, q)) continue;
      out.push({
        title: '歌单：' + name,
        url: 'https://music.163.com/playlist?id=' + p.id,
        snippet: [
          p.trackCount ? p.trackCount + ' 首' : '',
          p.playCount ? '播放 ' + p.playCount : '',
          (p.creator && p.creator.nickname) || ''
        ].filter(Boolean).join(' · '),
        site: '网易云音乐', kind: '歌单', exact: sameName(name, q)
      });
    }
  }
  return out;
}

/** 他问的是歌、还是歌手、还是专辑/歌单：按问法挑类型，默认歌 + 歌手都翻 */
function neteaseTypes(q) {
  const t = String(q || '');
  const want = [];
  if (/歌单/.test(t)) want.push(1000);
  if (/专辑/.test(t)) want.push(10);
  if (/歌手|艺人|谁唱的?|原唱/.test(t)) want.push(100);
  if (!want.length) want.push(1, 100);
  else want.push(1);
  return [...new Set(want)];
}

async function neteaseSearch(q, opt) {
  const limit = (opt && opt.limit) || 5;
  const out = { results: [], near: [], blocked: false, note: '' };
  const types = neteaseTypes(q);
  const got = {};
  await Promise.all(types.map(async ty => {
    try {
      const r = await getText('https://music.163.com/api/cloudsearch/pc?s=' + enc(q) + '&type=' + ty
        + '&limit=' + Math.max(3, limit) + '&offset=0', {
        headers: { Referer: 'https://music.163.com/', Cookie: 'appver=2.0.2' }, timeout: 8000
      });
      got[ty] = JSON.parse(r.text);
    } catch (_) { got[ty] = null; }
  }));
  if (types.every(ty => !got[ty])) { out.blocked = true; return out; }
  for (const ty of [1, 100, 10, 1000]) {
    if (got[ty]) out.results.push(...neteaseItems(got[ty], ty, q));
  }
  // 他搜的就是个歌手名（且没有同名的歌）：歌手卡片排最前面，别让一堆合唱挡着
  const exactSong = out.results.some(x => x.kind === '歌曲' && x.exact);
  if (!exactSong) {
    out.results.sort((a, b) => (a.kind === '歌手' && a.exact ? 0 : 1) - (b.kind === '歌手' && b.exact ? 0 : 1));
  }
  out.results = dedupe(out.results).slice(0, limit);
  return out;
}

/* ---------------- QQ音乐 ---------------- */

function qqItems(json, q) {
  const list = (json && json.data && json.data.song && json.data.song.list) || [];
  const out = [];
  for (const s of list) {
    const name = String(s.songname || '');
    const singers = (s.singer || []).map(x => x.name).filter(Boolean).join('/');
    if (!name || !cover(name + ' ' + singers, q)) continue;
    out.push({
      title: '歌曲：' + name + (singers ? ' — ' + singers : ''),
      url: s.songmid ? 'https://y.qq.com/n/ryqq/songDetail/' + s.songmid : 'https://y.qq.com/',
      snippet: [s.albumname ? '专辑《' + s.albumname + '》' : '', mmss((s.interval || 0) * 1000)].filter(Boolean).join(' · '),
      site: 'QQ音乐', kind: '歌曲', exact: sameName(name, q),
      _r: titleRank(name, q)
    });
  }
  out.sort((a, b) => a._r - b._r);
  out.forEach(x => { delete x._r; });
  return out;
}

async function qqSearch(q, opt) {
  const limit = (opt && opt.limit) || 5;
  const out = { results: [], near: [], blocked: false, note: '' };
  try {
    const r = await getText('https://c.y.qq.com/soso/fcgi-bin/client_search_cp?w=' + enc(q)
      + '&format=json&n=' + Math.max(5, limit) + '&p=1&cr=1&t=0', {
      headers: { Referer: 'https://y.qq.com/' }, timeout: 8000
    });
    out.results = qqItems(JSON.parse(r.text), q).slice(0, limit);
  } catch (e) {
    out.blocked = true;
  }
  return out;
}

/* ---------------- 豆瓣 ---------------- */

/** 影/书/乐三个联想接口一起问：他没说是书还是电影，就别替他定 */
const DB = [
  { host: 'movie.douban.com', label: '影视' },
  { host: 'book.douban.com', label: '书' },
  { host: 'music.douban.com', label: '音乐' }
];

function doubanItems(list, label, q) {
  const out = [];
  for (const x of (Array.isArray(list) ? list : [])) {
    const title = String(x.title || '').replace(/[\u200e\u200f\u00a0\s]+$/g, '').trim();
    if (!title) continue;
    if (!cover(title + ' ' + (x.sub_title || '') + ' ' + (x.author_name || ''), q)) continue;
    out.push({
      title,
      url: String(x.url || '').split('?')[0],
      snippet: [label, x.year || '', x.author_name || '', x.episode ? x.episode + ' 集' : ''].filter(Boolean).join(' · '),
      site: '豆瓣', kind: label, exact: sameName(title, q)
    });
  }
  return out;
}

/** 豆瓣的评分要单独问一条：没有分数，这一站就只剩个链接 */
async function doubanRate(item) {
  const id = (String(item.url || '').match(/subject\/(\d+)/) || [])[1];
  if (!id) return '';
  const host = /book\.douban/.test(item.url) ? 'book.douban.com'
    : /music\.douban/.test(item.url) ? 'music.douban.com' : 'movie.douban.com';
  try {
    const r = await getText('https://' + host + '/j/subject_abstract?subject_id=' + id, {
      headers: { Referer: 'https://' + host + '/' }, timeout: 4000
    });
    const j = JSON.parse(r.text);
    const s = j && j.subject;
    return s && s.rate ? '评分 ' + s.rate : '';
  } catch (_) { return ''; }
}

async function doubanSearch(q, opt) {
  const limit = (opt && opt.limit) || 5;
  const out = { results: [], near: [], blocked: false, note: '' };
  const packs = await Promise.all(DB.map(async d => {
    try {
      const r = await getText('https://' + d.host + '/j/subject_suggest?q=' + enc(q), {
        headers: { Referer: 'https://' + d.host + '/' }, timeout: 7000
      });
      return JSON.parse(r.text);
    } catch (_) { return null; }
  }));
  if (packs.every(x => x === null)) { out.blocked = true; return out; }

  const flat = [].concat(...packs.map((p, i) => doubanItems(p, DB[i].label, q)));
  // 名字完全对得上的排在前面：搜"三体"别让"三体Ⅱ"顶在最上面
  flat.sort((a, b) => (b.exact ? 1 : 0) - (a.exact ? 1 : 0));
  const top = dedupe(flat).slice(0, limit);
  if (top.length) {
    const rate = await doubanRate(top[0]);
    if (rate) top[0].snippet = [rate, top[0].snippet].filter(Boolean).join(' · ');
    /*
     * 豆瓣只有影视条目问得到分数，书和音乐那个接口早就没了。
     * 明写一句：否则第一名是剧集、第二名是书时，模型会把剧集的 8.8 安到书上。
     */
    if (rate && top.some(x => !/评分/.test(x.snippet))) {
      out.note = '只有影视条目能取到豆瓣评分，书和音乐这里没有分数，别把影视的分安到书上';
    }
  }
  out.results = top;
  return out;
}

/* ---------------- 借 360 的站内语法 ---------------- */

function parseSo(html, engine, limit) {
  const out = [];
  const chunks = String(html || '').split('<li class="res-list');
  for (const c of chunks.slice(1)) {
    const href = (c.match(/data-mdurl="([^"]+)"/) || [])[1];
    const title = (c.match(/<h3[^>]*>([\s\S]*?)<\/h3>/) || [])[1];
    const sn = (c.match(/<p class="res-desc"[^>]*>([\s\S]*?)<\/p>/) || [])[1];
    if (!href || !title) continue;
    let host = '';
    try { host = new URL(href).hostname.toLowerCase(); } catch (_) { continue; }
    if (engine && host !== engine && !host.endsWith('.' + engine)) continue;
    const t = String(title).replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    if (!t) continue;
    if (out.some(x => x.url === href)) continue;
    out.push({
      title: t,
      url: href,
      snippet: String(sn || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim().slice(0, 160),
      site: engine || '搜索', kind: '网页', exact: false
    });
    if (out.length >= limit) break;
  }
  return out;
}

async function soSearch(engine, q, limit) {
  const query = (engine ? 'site:' + engine + ' ' : '') + q;
  if (Date.now() < soCool.until) return { list: [], blocked: true };
  let r;
  try {
    r = await getText('https://www.so.com/s?q=' + enc(query), { timeout: 11000 });
  } catch (e) {
    return { list: [], blocked: true };
  }
  // 机房 IP 连查几次会被甩到验证页：歇五分钟，别每句话都陪它转一圈
  if (/qcaptcha|访问异常页面/.test(r.text.slice(0, 1200))) {
    soCool.until = Date.now() + 5 * 60 * 1000;
    return { list: [], blocked: true };
  }
  return { list: parseSo(r.text, engine, limit), blocked: false };
}

const soCool = { until: 0 };

/**
 * 站内索引被拦时的退路：用普通搜索找"这个站 + 关键词"的页面，再按域名筛。
 * 比不上站内索引，但总比一句"我够不到"强。
 */
async function bingHost(host, q, limit, timeout) {
  const url = 'https://www.bing.com/search?q=' + enc(q + ' ' + host) + '&setlang=zh-Hans&cc=CN';
  const r = await getText(url, { timeout: timeout || 11000 });
  const out = [];
  const chunks = String(r.text || '').split('<li class="b_algo');
  for (const c of chunks.slice(1)) {
    const href = (c.match(/<h2[^>]*>\s*<a[^>]+href="([^"]+)"/) || [])[1];
    const title = (c.match(/<h2[^>]*>\s*<a[^>]+href="[^"]+"[^>]*>([\s\S]*?)<\/a>/) || [])[1];
    if (!href || !title) continue;
    let h = '';
    try { h = new URL(href).hostname.toLowerCase(); } catch (_) { continue; }
    if (host && h !== host && !h.endsWith('.' + host)) continue;
    const t = String(title).replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    if (!t || out.some(x => x.url === href)) continue;
    const sn = (c.match(/<p[^>]*>([\s\S]*?)<\/p>/) || [])[1] || '';
    out.push({
      title: t, url: href,
      snippet: String(sn).replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim().slice(0, 160),
      site: host, kind: '网页', exact: false
    });
    if (out.length >= limit) break;
  }
  return out;
}

/* ---------------- 每个站怎么进 ---------------- */

/* 有公开接口的走自己的函数；没列在这里的（知乎/贴吧/小红书/抖音/百度/任意网址）走站内语法 */
const HANDLERS = {
  bilibili: biliSearch,
  weibo: weiboSearch,
  github: githubSearch,
  steam: steamSearch,
  netease: neteaseSearch,
  qqmusic: qqSearch,
  douban: doubanSearch
};

/* ---------------- 对外 ---------------- */

/**
 * 进站搜一次。
 * @param {object|string} site 站对象或站 id
 * @param {string} q 搜索词（调用前用 toQuery 洗过也可以，这里再洗一次无妨）
 * @returns {Promise<{id,name,query,results,note,blocked,url}>}
 */
async function search(site, q, opt) {
  const s = typeof site === 'string' ? byId(site) : site;
  const o = opt || {};
  const limit = Math.max(1, Math.min(8, o.limit || 5));
  const keyword = toQuery(s, q);
  const out = {
    id: s && s.id, name: s ? s.name : '', query: keyword,
    results: [], near: [], note: '', blocked: false,
    url: s ? s.page(keyword) : ''
  };
  if (!s || !keyword || keyword.length < 2) {
    out.note = '没听出要在这个站里搜什么';
    return out;
  }
  // 说清"翻了哪几类"：模型照着这个说，才不会编成"只搜了 UP主"
  out.scanned = s.scanned || '站内网页';

  const fn = HANDLERS[s.id];
  if (fn) {
    const r = await fn(keyword, { limit });
    Object.assign(out, {
      results: r.results || [], near: r.near || [],
      blocked: !!r.blocked, note: r.note || ''
    });
  }

  // 直连没结果（或被拦），再借站内语法补一轮
  if (s.engine && out.results.length < limit) {
    const r = await soSearch(s.engine, keyword, limit - out.results.length);
    out.results.push(...r.list);
    if (r.blocked && out.results.length < limit) {
      const fb = await bingHost(s.engine, keyword, limit - out.results.length);
      if (fb.length) {
        out.results.push(...fb);
        out.note = '站内索引这趟被拦，先从公开网页里挑了这个站的页面';
      } else if (!out.results.length && !out.note) {
        out.blocked = true;
      }
    }
  }

  // 百度自家页面要验证码，走通用搜索，但别假装是百度给的
  if (s.general && !out.results.length) {
    const r = await soSearch(null, keyword, limit);
    out.results = r.list;
    if (!out.results.length) out.results = await bingHost(null, keyword, limit);
    if (out.results.length) {
      out.note = r.list.length
        ? '百度自家搜索要验证码，这一趟用的是 360 的公开结果'
        : '百度自家搜索要验证码，这一趟用的是必应的公开结果';
    } else out.blocked = true;
  }

  out.results = dedupe(out.results).slice(0, limit);
  if (!out.results.length && !out.note) {
    out.note = out.blocked
      ? '站里这趟没进去（被拦了），入口在下面'
      : '站内搜过，没有对得上的';
  }
  return out;
}

function dedupe(list) {
  const seen = new Set();
  const out = [];
  for (const x of list || []) {
    const k = String(x.url || '') + '|' + String(x.title || '');
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(x);
  }
  return out;
}

module.exports = {
  detect, toQuery, contextQuery, byId, search, sameName, variantsOf, dedupe, guess, entityOf,
  parseSo, parseWeiboUsers, biliUsers, biliVideos, biliSearch, weiboSearch, ghItems, githubSearch,
  steamItems, steamSearch, neteaseItems, neteaseSearch, neteaseTypes,
  qqItems, qqSearch, doubanItems, doubanSearch, steamPrice,
  sites: REG,
  _setFetch: setFetch,
  _resetCookie: () => jar.clear(),
  _resetSo: () => { soCool.until = 0; }
};
