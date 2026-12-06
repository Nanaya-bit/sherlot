'use strict';
/**
 * 工具注册表：一张表管住"能做什么、要什么参数、怎么执行、结果怎么读"
 *
 * 每个工具都给三样东西：
 *   summary —— 一句话给人看（前端轨迹条）
 *   model   —— 给模型看的紧凑文本（不塞原始 JSON，省 token）
 *   data    —— 原始结构，给需要的地方用
 */
const fs = require('fs');
const path = require('path');
const web = require('./web');
const sites = require('./sites');
const extract = require('./extract');
const syswin = require('./syswin');
const office = require('./office');
const store = require('./store');
const queryKit = require('./query');

/**
 * 摘要里没有数字时，去页面上找一眼。
 * 并行开两条（一条常打不开、也常是导航页），谁先给出带数字的正文用谁。
 * 每条最多 4.5 秒，两边一起等，不会叠加。
 */
async function glance(urls) {
  const list = (urls || []).filter(Boolean).slice(0, 2);
  if (!list.length) return null;
  const pages = await Promise.all(list.map(u =>
    web.fetchPage(u, { timeout: 4500, max: 2000 }).catch(() => null)
  ));
  const good = pages.filter(p => p && p.text && p.text.length > 80);
  if (!good.length) return null;
  const priced = /\d+(?:\.\d+)?\s*(?:元|块|美元|%|人民币)/;
  const hit = good.find(p => priced.test(p.text));
  const pick = hit || good[0];
  return { title: pick.title, url: pick.url, text: pick.text.slice(0, 900) };
}

function fmtList(items) {
  return items.map((x, i) => `${i + 1}. ${x.title}\n   ${x.url}\n   ${x.snippet || ''}`.trim()).join('\n');
}

const TOOLS = [
  {
    name: 'web_search',
    label: '联网搜索',
    desc: '查外部事实：新闻、价格、政策、分数线、天气、店名、论文、教程。答案是"外面现在的样子"时就该用。'
      + '他点名了某个站（B站、微博、知乎、贴吧、小红书、抖音、GitHub、Steam、网易云、QQ音乐、豆瓣、某个网址）就填 site，进站里搜。',
    params: {
      query: '搜索词，中文即可',
      limit: '条数，默认 5',
      site: '站内搜：bilibili/weibo/zhihu/tieba/xiaohongshu/douyin/github/steam/netease/qqmusic/douban/baidu，或一个域名；不站内就留空'
    },
    run: async (args) => {
      // auto：系统自己判断该查（不是用户开口要的）。失败时不用跟他汇报"搜了但没搜到"
      const auto = !!args.auto;
      let q = String(args.query || '').trim();
      /*
       * 站内：他说"去B站搜"，或者搜索词里就写着 B站/知乎/微博——
       * 别把它当普通关键词丢给通用引擎，那是拿别人的目录找一个站里的号。
       * 没点名但问的是"《三体》评分""《黑神话》多少钱"，也认得出该去哪个站。
       */
      const site = args.site ? sites.byId(args.site) : (sites.detect(q) || (sites.guess(q) || {}).site);
      // 自动查：先把"今日/现在"这类时间副词摘掉再发，它们只会招来"今日头条"
      if (auto) q = q.replace(/(?:今日|今天|现在|目前|当前|此刻)\s*/g, ' ').replace(/\s+/g, ' ').trim() || q;
      /*
       * 站内搜：本来就是在某个站里翻，关键词交给站里的搜索框，不做多路拆分。
       * 通用搜：先把整句拆成实词（地点/型号/品类，指代句从上下文补主语），
       *        再按"单个词各搜一次 + 组合词搜一次"去查，最后合并去重。
       *        拿整句去搜，引擎只会按"有哪些""多少钱"这些虚词去配。
       */
      let r;
      let plan = null;
      if (site) {
        r = await web.search(q, { limit: args.limit, auto, site: site.id });
      } else {
        plan = queryKit.plan(q, store.get(), { hint: String(args.query || ''), now: new Date() });
        r = await web.searchMany(plan, { limit: args.limit, auto });
      }
      /*
       * 一条都没捞着（常见于把"今日""2026年11月26日"写进搜索词：
       * 搜索引擎会拿"今日"去配"今日头条"），把时间词摘掉再试一次。
       * 自动查才有这一步——用户点名的搜索，他要的就是原话。
       * 站内不这么干：站里的搜索词本来就是洗过的。
       */
      if (!site && auto && !r.results.length) {
        const alt = q
          .replace(/今日|今天|昨天|最新|目前|现在|当前|实时/g, ' ')
          .replace(/\d{4}\s*年(\s*\d{1,2}\s*月(\s*\d{1,2}\s*[日号])?)?/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();
        if (alt && alt !== q) {
          plan = queryKit.plan(alt, store.get(), { hint: '', now: new Date() });
          r = await web.searchMany(plan, { limit: args.limit, auto });
          if (r.results.length) q = alt;
        }
      }
      if (!r.results.length) {
        const label = r.siteName || (site && site.name) || '';
        if (label) {
          /*
           * 站内搜过、没有：不许说"站内我够不到"。
           * 把搜了什么、近似的有哪些、站内入口在哪，一次交代清楚——
           * 他说"绝对有这个号"的时候，他能自己从近似项里认出来。
           */
          const near = r.near || [];
          const why = r.blocked ? '这个站这趟被拦了（要登录/要验证码）' : '站里没有对得上的';
          return {
            ok: false,
            summary: `在「${label}」搜「${r.query}」没有结果` + (near.length ? `，有 ${near.length} 个相近的` : ''),
            model: `站内搜索：${label}，搜索词「${r.query}」${r.scanned ? `，翻的是 ${r.scanned}` : ''}。${why}。`
              + (near.length ? `\n名字里带这个词、但不完全对得上的（让他自己认）：\n${fmtList(near)}` : '')
              + (r.note ? `\n注意：${r.note}。` : '')
              + (r.url ? `\n站内搜索页：${r.url}（回复里把这行带上，让他自己点进去看）` : '')
              + `\n照实说：你进${label}搜过了，这个词没有对得上的。别下"这个号不存在"的结论，也别说自己进不去站内——`
              + `把搜过的范围（UP主/视频/专栏/直播 或 账号/帖子）和相近项说清楚，问他是不是记的名字不一样。`,
            data: r
          };
        }
        const why = r.skipped ? '网络这会儿不通' : (r.error || '没有结果');
        // 拆成几条词去搜的，把"试过哪些词"留下：用户问"你是不是没搜到"时，答得上
        const multiTried = (r.queries || []).length > 1 ? r.queries : [];
        const triedNote = multiTried.length ? `（分头搜的是：${multiTried.join('、')}）` : '';
        return {
          ok: false,
          summary: r.skipped ? '这次没连上网'
            : `搜「${r.query}」没有结果` + (multiTried.length ? `（试过 ${multiTried.length} 条词）` : ''),
          model: auto
            ? `这轮自动去查了「${r.query}」${triedNote}，没拿到东西（${why}）。别跟用户抱怨搜索失败，也别编搜索结果：用你已经知道的答；碰到价格、日期、政策这类会变的东西，加一句"这可能不是最新的"。`
            : `搜索「${r.query}」${triedNote}没有返回结果（${why}）。不要编造，告诉用户没查到，并给出可替代的做法。`,
          data: r
        };
      }
      /*
       * 问的是"多少"（价格、分数、汇率），搜回来的摘要却一个数字都没有：
       * 那就把第一条正文点开看一眼——人会这么干，摘要里没有就去页面上找。
       * 只自动查才这么干，只读一条，读不到就算了。
       */
      let page = null;
      /*
       * 问价钱的，就算摘要里看着有数字，也把第一条正文翻开看一眼：
       * 摘要里那个"元"常常是"元/克"单位说明，真数字在页面上（金投网、汇率表都是这种）。
       * 只读一条、只读 2000 字，打不开就算了。
       */
      if (auto && !r.site && /价格|多少钱|几块|汇率|多少分|分数线|国家线|省控线|投档线|复试线|录取线|几分|涨|跌|克价|排名|第几|多少人/.test(q)) {
        page = await glance(r.results.map(x => x.url));
      }
      const where = r.siteName ? `站内=${r.siteName}` : (r.provider === 'multi' ? '多路合并' : `来源 ${r.provider}`);
      const near = r.near || [];
      // 拆词搜的，把"每条词各查回多少"摆出来：哪块有料、哪块空着，模型心里有数
      const gs = Array.isArray(r.groups) ? r.groups.filter(Boolean) : [];
      const gline = gs.length > 1
        ? '\n【分头搜的】' + gs.map(g => `${g.query} → ${(g.results || []).length} 条${g.error ? `（${g.error}）` : ''}`).join('；')
          + `\n【合并去重后】${r.results.length} 条，按"对上几个关键词"排的序。`
        : '';
      const weak = r.provider === 'multi'
        ? (!!r.results.length && (r.results[0].coverage || 0) < 0.34 && (r.results[0].hits || 0) < 2)
        : (typeof r.score === 'number' && r.score < 0.4);
      return {
        ok: true,
        summary: (r.siteName ? `在「${r.siteName}」搜「${r.query}」` : `搜「${r.query}」`) +
          (gs.length > 1 ? `（拆成 ${gs.length} 条词分头搜）` : '') +
          `，取回 ${r.results.length} 条` + (page ? '，翻了第一条正文' : '') + (near.length ? `，另有 ${near.length} 条相近` : ''),
        model: `搜索「${r.query}」（${where}）：` + gline + `\n${fmtList(r.results)}`
          + (gs.length > 1
            ? '\n（这是把一句问话拆成关键词分头搜、再合起来的结果：几条词都对得上的优先。只沾一个词、和问题接不上的别硬塞进答案；哪块没查到就直说。）'
            : '')
          + (near.length
            ? `\n\n名字里带这个词、但不完全对得上的（他要是说"绝对有"，让他看看是不是这几个）：\n${fmtList(near)}`
            : '')
          + (r.note ? `\n（${r.note}）` : '')
          + (r.siteName && r.url ? `\n站内搜索页：${r.url}` : '')
          + (weak
            ? '\n（这批结果跟搜索词只沾一点边，可能不对题：用之前先掂量，别硬凑，也别把里面没有的数字说成查到的。）'
            : '')
          + (page ? `\n\n第一条正文里读到（${page.url}）：\n${page.text}` : ''),
        data: Object.assign({}, r, page ? { page } : {})
      };
    }
  },
  {
    name: 'web_fetch',
    label: '读网页',
    desc: '打开一个具体网址读正文。搜索摘要不够、需要细节时用。',
    params: { url: '完整 http(s) 网址' },
    run: async (args) => {
      const p = await web.fetchPage(args.url);
      if (!p.text || p.text.length < 40) {
        return { ok: false, summary: '这页没读出正文', model: `打开 ${p.url} 没读到正文（可能是脚本渲染的页面或需要登录）。`, data: p };
      }
      return {
        ok: true,
        summary: `读了「${p.title}」（${p.text.length} 字）`,
        model: `网页《${p.title}》${p.url}\n正文节选：\n${p.text.slice(0, 4000)}`,
        data: p
      };
    }
  },
  {
    name: 'file_extract',
    label: '读文件',
    desc: '读本机文件：txt/md/csv/json/代码、docx、xlsx、pptx、文本型 pdf。给绝对路径。',
    params: { path: '文件的绝对路径' },
    run: async (args) => {
      const p = path.resolve(String(args.path || '').replace(/^["']|["']$/g, ''));
      if (!fs.existsSync(p)) throw new Error('没有这个文件：' + p);
      const st = fs.statSync(p);
      if (st.isDirectory()) throw new Error('这是文件夹，给我一个具体文件');
      if (st.size > 40 * 1024 * 1024) throw new Error('文件太大了（>40MB），先挑关键部分给我');
      const r = extract.extractFile(p);
      const head = r.ok
        ? `${r.label}《${r.name}》${(r.bytes / 1024).toFixed(0)} KB，${r.chars} 字`
        : `《${r.name}》读不出来：${r.note}`;
      return {
        ok: r.ok,
        summary: head,
        model: r.ok
          ? `${r.label}《${r.name}》正文${r.truncated ? '（节选）' : ''}：\n${r.text}`
          : `${r.label}《${r.name}》${r.note}`,
        data: r
      };
    }
  },
  {
    name: 'sys_info',
    label: '看系统',
    desc: '看这台电脑：系统版本、CPU、内存、开机时长。',
    params: {},
    run: async () => {
      const i = syswin.info();
      return {
        ok: true,
        summary: `${i.os}｜内存 ${i.memory}`,
        model: `这台机器：${i.os}；CPU ${i.cpu}；内存 ${i.memory}；已开机 ${i.uptime}。`,
        data: i
      };
    }
  },
  {
    name: 'disk_space',
    label: '查磁盘',
    desc: '看各磁盘剩余空间。',
    params: {},
    run: async () => {
      const d = syswin.disk();
      // 轨迹条只有一行，报得紧凑一点（Windows 是盘符，mac/Linux 是挂载点）
      const tag = x => x.short || String(x.drive || '').replace(/[:\\]/g, '');
      const line = d.drives.map(x => `${tag(x)} 剩 ${x.freeGB}G（${x.usedPct}%）`).join('；');
      const full = d.drives.map(x => `${x.drive} 剩 ${x.freeGB}G / 共 ${x.totalGB}G（已用 ${x.usedPct}%）`).join('；');
      return {
        ok: d.drives.length > 0,
        summary: line || '没读到磁盘',
        model: `磁盘情况：${full || '读取失败'}。`,
        data: d
      };
    }
  },
  {
    name: 'battery',
    label: '看电量',
    desc: '看电池电量和是否在充电。',
    params: {},
    run: async () => {
      const b = await syswin.battery();
      if (!b.present) return { ok: false, summary: '这台机器没有电池（台式机）', model: '没有检测到电池，大概率是台式机。', data: b };
      return {
        ok: true,
        summary: `电量 ${b.percent}%${b.charging ? '，正在充电' : ''}`,
        model: `电池 ${b.percent}%，${b.charging ? '正在充电' : '没在充电'}。`,
        data: b
      };
    }
  },
  {
    name: 'processes',
    label: '看进程',
    desc: '看当前最吃内存的几个进程。',
    params: { limit: '看几个，默认 6' },
    run: async (args) => {
      const p = await syswin.processes(args.limit);
      const line = p.top.map(x => `${x.name} ${x.memMB}MB`).join('、');
      return {
        ok: true,
        summary: `内存前列：${p.top.slice(0, 3).map(x => x.name).join('、')}`,
        model: `共 ${p.total} 个进程，最吃内存的：${line}。`,
        data: p
      };
    }
  },
  {
    name: 'open_app',
    label: '开应用',
    desc: '打开白名单里的应用（记事本 / 计算器 / 画图 / 文件管理器 / 任务管理器 / 终端 / 系统设置 / 截图）。名字三个系统通用，会自动换成这台机器上对应的那个。',
    params: { app: '应用名' },
    run: async (args) => {
      const r = syswin.openApp(args.app);
      return { ok: true, summary: `打开了${r.app}`, model: `已在本机打开 ${r.app}。`, data: r };
    }
  },
  {
    name: 'open_path',
    label: '定位文件',
    desc: '在文件管理器里定位一个文件，或打开一个文件夹（Windows 资源管理器 / macOS 访达 / Linux 文件管理器）。',
    params: { path: '绝对路径' },
    run: async (args) => {
      const r = syswin.openPath(args.path);
      return { ok: true, summary: `打开 ${r.path}`, model: `已打开 ${r.path}。`, data: r };
    }
  },
  {
    name: 'clipboard_write',
    label: '写剪贴板',
    desc: '把一段现成的文字放进剪贴板，方便用户直接粘贴。',
    params: { text: '要复制的文字' },
    run: async (args) => {
      const r = await syswin.clipboardWrite(args.text);
      return { ok: true, summary: `复制了 ${r.chars} 字到剪贴板`, model: `已把 ${r.chars} 字放进剪贴板。`, data: r };
    }
  },
  {
    name: 'office_make',
    label: '做成文件',
    desc: '把刚才那份内容做成 Word 文档 / Excel 表格 / PPT 并打开。内容取最近一条实质回复。文件用原生 OOXML 直接生成，不依赖装没装 Office。',
    params: { kind: 'word | excel | ppt', title: '文件名里的标题，可留空' },
    run: async (args) => {
      const k = /excel|表格|xls/i.test(args.kind || '') ? 'excel'
        : /ppt|幻灯|演示/i.test(args.kind || '') ? 'ppt' : 'word';
      const st = store.get();
      // 只有"把刚才那个做成文件"才该走这里；要新内容的话，让模型先把正文写完，
      // 主流程会自动落成文件——否则文件里会是他上一轮说的话，驴唇不对马嘴
      const lastUser = (st.messages || []).slice().reverse().find(m => m.role === 'user');
      const refersBack = /刚才|上面|上一|那份|这份|那个|这个|它|把|将|拿/.test(String(lastUser && lastUser.content || ''));
      if (!refersBack) {
        throw new Error('这句话要的是新内容，不是把已有的做成文件——直接写正文就行，系统会自动落成文件');
      }
      const last = (st.messages || []).slice().reverse()
        .find(m => m.role === 'sherlot' && String(m.content || '').length > 40);
      if (!last) throw new Error('还没有能做成文件的内容，先跟我说说想要什么');
      const spec = office.specFrom({ text: last.content, payload: last.payload, title: args.title }, k);
      const rec = await office.produce({ kind: k, spec, messageId: last.id });
      const doc = office.pub(rec);
      return {
        ok: !!rec.path,
        summary: office.line(rec),
        model: `已经把上一条内容做成《${rec.name}》（${rec.label}，${Math.max(1, Math.round(rec.bytes / 1024))} KB）`
          + (rec.opened ? `，并用 ${rec.app} 打开了，用户现在能直接看到。` : `，但没能自动打开：${rec.openNote}。路径是 ${rec.path}。`)
          + ' 告诉用户做好了、在哪儿，别说"无法生成文件"。',
        data: doc,
        doc
      };
    }
  },
  {
    name: 'office_open',
    label: '打开文档',
    desc: '用一个已存在的文档/表格/PPT 文件：Windows 上调 Word / Excel / PowerPoint，macOS 与 Linux 交给系统默认程序。',
    params: { path: '文件的绝对路径' },
    run: async (args) => {
      const p = path.resolve(String(args.path || '').replace(/^["']|["']$/g, ''));
      if (!fs.existsSync(p)) throw new Error('没有这个文件：' + p);
      const kind = office.guessKind(p);
      const r = await office.openFile(p, kind);
      const label = office.KIND[kind].label;
      return {
        ok: r.ok,
        summary: r.ok ? `用 ${r.app} 打开了 ${path.basename(p)}` : `没能打开 ${path.basename(p)}`,
        model: r.ok
          ? `已用 ${r.app} 打开《${path.basename(p)}》${r.stats && r.stats.pages ? '，' + r.stats.pages + ' 页' : ''}。`
          : `打开失败：${r.note}`,
        data: r
      };
    }
  }
];

const byName = new Map(TOOLS.map(t => [t.name, t]));

function list() {
  return TOOLS.map(t => ({ name: t.name, label: t.label, desc: t.desc, params: t.params }));
}

/** 给提示词的紧凑清单 */
function spec() {
  return TOOLS.map(t => {
    const args = Object.keys(t.params);
    return `- ${t.name}(${args.map(a => a).join(', ')}) — ${t.desc}`;
  }).join('\n');
}

/**
 * 执行一个工具。永远不抛给对方：失败也返回结构化结果，模型才知道该怎么说。
 */
async function run(name, args) {
  const t = byName.get(name);
  if (!t) return { ok: false, summary: '没有这个工具：' + name, model: '工具不存在，换个办法。', data: null };
  const started = Date.now();
  try {
    const r = await t.run(args || {});
    const summary = String(r.summary || '');
    return Object.assign({
      tool: name, label: t.label, ms: Date.now() - started,
      brief: summary.length > 46 ? summary.slice(0, 45) + '…' : summary
    }, r);
  } catch (e) {
    return {
      tool: name, label: t.label, ok: false, ms: Date.now() - started,
      summary: t.label + '没成功：' + e.message,
      brief: t.label + '没成功：' + e.message.slice(0, 30),
      model: `${t.label}执行失败：${e.message}。不要假装成功，如实说明，并给出替代做法。`,
      data: null
    };
  }
}

module.exports = { TOOLS, list, spec, run, byName };
