'use strict';
/**
 * 看图自测
 *
 * 这一轮的真实故障：传了图，AI 说看不见 / 或者更糟，看不见还编一段。
 *
 * 根因不是"上传失败"，而是三件事：
 *  ① 回形针的 accept 里没有图片扩展名，资源管理器里根本选不到图；
 *  ② deepseek 这类纯文本模型收下 image_url **照样回 200**，心里却说"图片不受支持"——
 *     服务端以为图发出去了，还叮嘱它"直接看图回答"，它只能编；
 *  ③ 看不了的时候没有第二条路（先把图转成文字）。
 *
 * 这里验的就是这三条：
 *  · 名字认得出来的模型，能不能直接附图；
 *  · 看不出来又没配看图模型时，**绝不附图**，并且提示里说清"你看不到"；
 *  · 配了看图模型时，图先给它转成文字，主模型拿到的是文字，不是原图。
 */
process.env.SHERLOT_DATA = require('path').join(require('os').tmpdir(), 'sherlot-vision-unit-' + Date.now().toString(36));

const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const http = require('http');
const { spawn } = require('child_process');

const extract = require('../lib/extract');
const vision = require('../lib/vision');

let pass = 0, fail = 0;
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else { fail++; console.log('  ✗ ' + label + (extra !== undefined ? '   → ' + JSON.stringify(extra) : '')); }
}
function eq(label, got, want) {
  ok(label + '（' + JSON.stringify(got) + '）', got === want, { got, want });
}

console.log('\n── 1. 按名字认：谁是视觉模型，谁只是会认字 ──');
eq('deepseek-v4-pro 看不见图', vision.byName('deepseek-v4-pro'), false);
eq('deepseek-chat 看不见图', vision.byName('deepseek-chat'), false);
eq('deepseek-reasoner 看不见图', vision.byName('deepseek-reasoner'), false);
eq('moonshot-v1-8k 看不见图', vision.byName('moonshot-v1-8k'), false);
eq('glm-4-flash 看不见图', vision.byName('glm-4-flash'), false);
eq('qwen-plus 看不见图', vision.byName('qwen-plus'), false);
eq('glm-4v-flash 能看图', vision.byName('glm-4v-flash'), true);
eq('qwen-vl-plus 能看图', vision.byName('qwen-vl-plus'), true);
eq('gpt-4o 能看图', vision.byName('gpt-4o'), true);
eq('gpt-4o-mini 能看图', vision.byName('gpt-4o-mini'), true);
eq('claude-sonnet 能看图', vision.byName('claude-sonnet-4'), true);
eq('认不出的名字不硬猜', vision.byName('my-own-model'), null);

console.log('\n── 2. 三种状态各说各的话 ──');
const sBlind = vision.summary({ model: 'deepseek-v4-pro', apiKey: 'sk-x' });
eq('没视觉也没代理 = blind', sBlind.level, 'blind');
ok('说清了"看不了图"', /看不了图/.test(sBlind.text), sBlind.text);
ok('给了三条出路（换模型 / 看图模型 / 贴文字）', /换成能看图|看图模型/.test(sBlind.text) && /贴出来/.test(sBlind.text));
ok('没有假装能看', sBlind.canSee === false);

const sProxy = vision.summary({ model: 'deepseek-v4-pro', apiKey: 'sk-x', vision: { model: 'glm-4v-flash' } });
eq('有代理 = proxy', sProxy.level, 'proxy');
ok('说清了"先转成文字"', /转成文字/.test(sProxy.text), sProxy.text);
eq('配了代理也算有路', sProxy.hasProxy, true);

const sSee = vision.summary({ model: 'gpt-4o', apiKey: 'sk-x' });
eq('视觉模型 = see', sSee.level, 'see');
eq('它自己就能看', sSee.canSee, true);

// 纯文本模型 + 本机有识别引擎：设置页那句提示得把这条路说出来，别让人以为只有换模型
const sBlindOcr = vision.summary({ model: 'deepseek-v4-pro', apiKey: 'sk-x' }, { ocrReady: true });
ok('带系统识别时，blind 的提示里说了"先在本机认字"',
  /系统自带|本机/.test(sBlindOcr.text) && /认字|认出来/.test(sBlindOcr.text), sBlindOcr.text);

const sOcr = vision.summary({ model: 'deepseek-v4-pro', apiKey: 'sk-x' }, { ocr: true, chars: 42 });
eq('这张图本机认出了字 = ocr', sOcr.level, 'ocr');
ok('说清了它拿到的是文字、不经过模型', /本机/.test(sOcr.text) && /不经过任何模型/.test(sOcr.text), sOcr.text);

console.log('\n── 3. 探测用的那张图，是张真 PNG ──');
const png = vision.solidPng(24, [220, 20, 30]);
const meta = extract.extractBuffer(png, 'probe.png');
eq('认得出是图片', meta.kind, 'image');
eq('格式 PNG', meta.meta.format, 'PNG');
ok('尺寸 24×24', meta.meta.width === 24 && meta.meta.height === 24, meta.meta);

/* ── 真起服务 + 假网关：看模型实际收到什么 ───────────────── */

async function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject).listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
}

const GW_TEXT = '【图里的内容】\n竞赛闭幕式 今天下午三点半\nError: Cannot read property';

function makeGateway() {
  const seen = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => {
      let body = null;
      try { body = JSON.parse(raw); } catch (_) { }
      seen.push({ model: body && body.model, body });

      // 看图模型：把图"读"成文字；主模型：正常回一句
      const isVl = body && body.model === 'fake-vl';
      const text = isVl ? GW_TEXT : '好，我在。';
      if (body && body.stream) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: text } }] }) + '\n\n');
        res.write('data: [DONE]\n\n');
        res.end();
      } else {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: text } }] }));
      }
    });
  });
  return { server, seen };
}

async function withApp(cfg, run) {
  const gw = makeGateway();
  const gwPort = await freePort();
  await new Promise(r => gw.server.listen(gwPort, '127.0.0.1', r));

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sherlot-vision-'));
  fs.writeFileSync(path.join(dir, 'state.json'),
    JSON.stringify({ messages: [], clues: [], reminders: [], assists: [] }), 'utf8');
  fs.writeFileSync(path.join(dir, 'config.json'),
    JSON.stringify(Object.assign({ apiKey: 'sk-fake-0123456789abcdef0123456789abcdef' }, cfg, {
      baseUrl: 'http://127.0.0.1:' + gwPort + '/v1'
    })), 'utf8');

  const port = await freePort();
  const url = 'http://127.0.0.1:' + port;
  const child = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: Object.assign({}, process.env, {
      PORT: String(port), SHERLOT_HOST: '127.0.0.1', SHERLOT_DATA: dir,
      SHERLOT_NO_OPEN: '1', SHERLOT_KEY_ALL: '0', SHERLOT_OFFLINE: ''
    }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let log = '';
  child.stdout.setEncoding('utf8').on('data', s => { log += s; });
  child.stderr.setEncoding('utf8').on('data', s => { log += s; });

  try {
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('启动超时：' + log)), 10000);
      const tick = setInterval(() => {
        if (log.includes(url)) { clearInterval(tick); clearTimeout(t); resolve(); }
      }, 80);
      child.once('close', c => { clearInterval(tick); clearTimeout(t); reject(new Error('服务退出 ' + c + '：' + log)); });
    });

    const req = (route, method = 'GET', data) => fetch(url + route, {
      method, headers: { 'content-type': 'application/json' },
      body: data === undefined ? undefined : JSON.stringify(data),
      signal: AbortSignal.timeout(30000)
    });

    const upload = async (bytes) => (await req('/api/upload', 'POST', {
      name: '截图.png', data: (bytes || png).toString('base64')
    })).json();

    const chat = async (text, fileId) => {
      const res = await req('/api/chat', 'POST', { text, fileId: fileId || null, mode: 'chat' });
      const body = await res.text();
      const notices = [...body.matchAll(/event: notice\ndata: ([^\n]+)/g)]
        .map(m => { try { return JSON.parse(m[1]).text; } catch (_) { return ''; } });
      const say = [...body.matchAll(/event: message\ndata: ([^\n]+)/g)]
        .map(m => { try { return JSON.parse(m[1]).message.content; } catch (_) { return ''; } }).join('');
      return { say, notices: notices.join(' | ') };
    };

    await run({ upload, chat, seen: () => gw.seen.slice() });
  } finally {
    child.kill();
    gw.server.close();
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { }
  }
}

const hasImagePart = body => !!body && Array.isArray(body.messages) && body.messages.some(m =>
  Array.isArray(m.content) && m.content.some(p => p && p.type === 'image_url'));
const sysText = body => ((body && body.messages) || [])
  .filter(m => m.role === 'system').map(m => String(m.content || '')).join('\n');

(async () => {
  console.log('\n── 4. 主模型能看图：原图真的发过去了 ──');
  await withApp({ model: 'gpt-4o-mini' }, async ({ upload, chat, seen }) => {
    const up = await upload();
    eq('上传返回：当前模型能看图', up.vision && up.vision.level, 'see');
    await chat('看看这张图', up.file.id);
    const withImg = seen().filter(s => hasImagePart(s.body));
    ok('至少有一次请求带着 image_url', withImg.length > 0, seen().map(s => s.model));
    ok('带图的那次是主模型', withImg.every(s => s.model === 'gpt-4o-mini'));
    const parts = (withImg[0] && withImg[0].body.messages.find(m => Array.isArray(m.content)) || {}).content || [];
    ok('图是 data URL', parts.some(p => p.type === 'image_url' && /^data:image\/png;base64,/.test(p.image_url.url)));
  });

  console.log('\n── 5. 看不了图、也没配看图模型：不许发图，也不许装看过 ──');
  await withApp({ model: 'deepseek-v4-pro' }, async ({ upload, chat, seen }) => {
    const up = await upload();
    eq('上传返回：blind（当面告诉他看不了）', up.vision && up.vision.level, 'blind');
    const r = await chat('看看这张图', up.file.id);
    ok('没有把图发过去', seen().every(s => !hasImagePart(s.body)), seen().map(s => s.model));
    const sys = seen().map(s => sysText(s.body)).join('\n');
    ok('提示里说清了"图像没有随消息发给你"', /没有随消息发给你/.test(sys));
    ok('还点了模型的名字', /deepseek-v4-pro/.test(sys), sys.slice(0, 200));
    ok('不要求它"直接看图回答"', !/已经作为图像一起发给你/.test(sys));
    ok('老老实实回了一句话，没有编图里的内容', !/闭幕式/.test(r.say), r.say);
  });

  console.log('\n── 6. 看不了图、但配了看图模型：先转文字 ──');  await withApp({ model: 'deepseek-v4-pro', vision: { model: 'fake-vl' } }, async ({ upload, chat, seen }) => {
    const up = await upload();
    eq('上传返回：proxy（会先转成文字）', up.vision && up.vision.level, 'proxy');
    const r = await chat('看看这张图', up.file.id);

    const vl = seen().filter(s => s.model === 'fake-vl');
    ok('看图模型被叫了一次', vl.length >= 1, seen().map(s => s.model));
    ok('交给看图模型的是原图', vl.some(s => hasImagePart(s.body)));

    const main = seen().filter(s => s.model === 'deepseek-v4-pro' && s.body && s.body.stream);
    ok('主模型那次没有带图', main.every(s => !hasImagePart(s.body)));
    const sys = main.map(s => sysText(s.body)).join('\n');
    ok('转写结果进了提示词', /竞赛闭幕式 今天下午三点半/.test(sys), sys.slice(0, 300));
    ok('说明了"这是转写、可能有错字"', /转成了文字|转写/.test(sys));
    ok('回复能接着这段文字说', /我在/.test(r.say), r.say);
  });

  console.log('\n── 6b. 模型看不见、也没配看图模型：本机先把字认出来 ──');
  {
    const ocr = require('../lib/ocr');
    const sample = fs.readFileSync(path.join(__dirname, 'fixtures', 'ocr-sample.png'));
    if (!ocr.windows()) {
      console.log('  （这台机器不是 Windows，跳过：只能靠视觉模型）');
    } else {
      await withApp({ model: 'deepseek-v4-pro' }, async ({ upload, chat, seen }) => {
        const up = await upload(sample);
        if (!up.ocr || !up.ocr.ok) {
          // 没装中文识别包的机器：退回 blind，也是对的
          ok('本机没认出字时退回 blind（不装看得见）', up.vision && up.vision.level === 'blind',
            up.ocr || up.vision);
          return;
        }
        eq('上传返回：ocr（本机认字）', up.vision && up.vision.level, 'ocr');
        ok('认出来的字存成了这张图的正文', Number(up.file.chars) >= 8, up.file);
        ok('认得出是中文', /^zh/i.test(String(up.ocr.lang || '')), up.ocr);

        const r = await chat('图里写了什么', up.file.id);
        ok('没把原图发给纯文本模型', seen().every(s => !hasImagePart(s.body)), seen().map(s => s.model));
        const sys = seen().map(s => sysText(s.body)).join('\n');
        ok('提示词里带着认出来的字', /竞赛闭幕式/.test(sys), sys.slice(0, 300));
        ok('说清是本机认的，不是看图模型转的', /本机/.test(sys));
        ok('不要求它"直接看图回答"', !/已经作为图像一起发给你/.test(sys));
        ok('回复没跑偏（收到的是文字）', !/看不见|读不到/.test(r.say) || /文字/.test(r.say), r.say);
      });
    }
  }

  console.log('\n── 7. 前端：三条入口都得通（点按钮 / 拖 / 粘贴） ──');
  {
    const APP = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
    /*
     * 这一条是这一轮故障的另一半：回形针的 accept 里没有图片扩展名，
     * 资源管理器里根本选不到 png/jpg，只能切"所有文件"。
     */
    ok('回形针认图片（accept 里有 png/jpg）',
      /const IMAGE_ACCEPT = '\.png,\.jpg/.test(APP) && /inp\.accept = MAIN_ACCEPT/.test(APP));
    // 截图以后 Ctrl+V：以前根本没监听 paste，图停在剪贴板里
    ok('输入框监听了粘贴', /addEventListener\('paste'/.test(APP));
    const hasKind = APP.includes("it.kind === 'file'");
    const hasImg = APP.includes('/^image\\/');
    const hasGuard = APP.includes('if (!f) return;');
    ok('只有剪贴板里是图片时才接管（粘文字照常）', hasKind && hasImg && hasGuard, { hasKind, hasImg, hasGuard });
    ok('粘贴走的是同一条上传路', /if \(inWs\) await uploadWsFile\(f\);\s*\n?\s*else await uploadFile\(f\);/.test(APP));
    ok('图片不再说"读到了 0 字"', /图拿在手上：/.test(APP) && !/读到了《' \+ file\.name \+ '》' \+ \(file\.chars \|\| 0\) \+ ' 字';\s*\n\s*\}\s*else if/.test(APP));
  }

  console.log('\n── 8. 工坊也能拖进来（跟主对话同一套，不落主对话的附件位） ──');
  {
    const APP = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
    const INDEX = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    const CSS = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'style.css'), 'utf8');
    const DROP = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'drop.js'), 'utf8');

    // 蒙层得真在工坊这一屏里，而且工坊得能定位它（position:relative）
    const wsSection = INDEX.slice(INDEX.indexOf('data-view="workshop"'));

    ok('工坊里有自己的拖放蒙层', /id="wsDropZone"/.test(wsSection));
    ok('工坊视图能托住这层蒙层', /\.view\[data-view="workshop"\]\.is-on\{[^}]*position:relative/.test(CSS));

    // 拖放逻辑抽成一套，两边共用（细节由 test/drop.test.js 用假 DOM 真跑）
    ok('拖放逻辑是一套共用的（js/drop.js）', /root\.SherlotDrop = \{ isFileDrag, bindDropTarget, bindDropGuard \}/.test(DROP));
    ok('主对话用它绑', /view: '\.view\[data-view="chat"\]'[\s\S]{0,80}zone: '#dropZone'/.test(APP));
    ok('工坊也用它绑，且指向工坊自己的蒙层',
      /view: '\.view\[data-view="workshop"\]'[\s\S]{0,80}zone: '#wsDropZone'/.test(APP));
    ok('工坊初始化时真调了', /bindWsDropFile\(\);/.test(APP));

    // 关键：工坊收下的文件不能进 S.pendingFile（那是主对话的附件位）
    const wsBind = APP.slice(APP.indexOf('function bindWsDropFile'), APP.indexOf('const WS_ACCEPT'));
    ok('工坊拖进来的文件走 uploadWsFile', /onFile: f =>[\s\S]{0,200}uploadWsFile\(f\)/.test(wsBind), wsBind.slice(0, 200));
    ok('工坊这条路不碰主对话的 pendingFile', !/pendingFile\s*=/.test(wsBind));

    // 门厅里没有模块：不该装作收下，要让他先开门
    ok('没进模块时只提醒"先进一个模块"', /ready: \(\) => !!\(S\.ws && S\.ws\.active\)/.test(wsBind)
      && /先进一个模块，再把文件拖进来/.test(wsBind));
  }

  console.log('\n' + (fail ? '有失败：' : '全部通过：') + pass + ' 项通过，' + fail + ' 项失败');
  process.exit(fail ? 1 : 0);
})().catch(e => {
  console.error(e);
  process.exit(1);
});
