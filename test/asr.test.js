'use strict';
/**
 * 语音转写自测
 *
 * 这条链路上最容易出错的地方，都是"没人看得到"的地方：
 * 地址拼错一个后缀、multipart 少一个 CRLF、文件名字给错、Key 借错了对象——
 * 表现都只是"转不出来"，用户完全不知道卡在哪。所以这里逐项验。
 */
const asr = require('../lib/asr');

let pass = 0, fail = 0;
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else { fail++; console.log('  ✗ ' + label + (extra !== undefined ? '   → ' + JSON.stringify(extra) : '')); }
}
function eq(label, got, want) {
  ok(label + '（' + JSON.stringify(got) + '）', got === want, { got, want });
}

const BASE = { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', apiKey: 'sk-mainkey-1234567890' };

console.log('── 1. 地址怎么拼 ──');
eq('填到 /v1 就补 /audio/transcriptions', asr.transcribeUrl('https://api.openai.com/v1'), 'https://api.openai.com/v1/audio/transcriptions');
eq('填全了就原样用', asr.transcribeUrl('https://api.openai.com/v1/audio/transcriptions'), 'https://api.openai.com/v1/audio/transcriptions');
eq('末尾斜杠不成灾', asr.transcribeUrl('https://api.openai.com/v1/audio/transcriptions//'), 'https://api.openai.com/v1/audio/transcriptions');
eq('只给域名就补 /v1', asr.transcribeUrl('https://api.groq.com'), 'https://api.groq.com/v1/audio/transcriptions');
eq('空地址给空串', asr.transcribeUrl(''), '');
eq('别的版本号也认（/v4）', asr.transcribeUrl('https://open.bigmodel.cn/api/paas/v4'), 'https://open.bigmodel.cn/api/paas/v4/audio/transcriptions');

console.log('\n── 2. 音频格式与文件后缀 ──');
eq('带参数的 MIME 也能认', asr.mimeOf('audio/webm;codecs=opus'), 'audio/webm');
eq('webm → webm', asr.audioExt('audio/webm'), 'webm');
eq('mp4 → m4a（Safari 给的就是这个）', asr.audioExt('audio/mp4'), 'm4a');
eq('wav → wav', asr.audioExt('audio/x-wav'), 'wav');
eq('没见过的类型退回 webm', asr.audioExt('application/octet-stream'), 'webm');
eq('没见过的类型但名字有后缀就用后缀', asr.audioExt('application/octet-stream', 'note.m4a'), 'm4a');

console.log('\n── 3. 该用哪个 Key、哪个地址 ──');
const p1 = asr.pick(BASE);
eq('主连接是 DeepSeek：不硬当成转写服务', p1.ready, false);
eq('给的原因是"这地址不像有转写"', p1.why, 'not-audio');
eq('但 URL 还是备好了（万一用户就是要这么用）', p1.url, 'https://api.deepseek.com/v1/audio/transcriptions');
eq('Key 来自主连接', p1.source, 'main');

const p2 = asr.pick(Object.assign({}, BASE, { baseUrl: 'https://api.openai.com/v1' }));
eq('主连接是 OpenAI：直接能用', p2.ready, true);
eq('模型默认 whisper-1', p2.model, 'whisper-1');

const p3 = asr.pick(Object.assign({}, BASE, { asrBaseUrl: 'https://api.siliconflow.cn/v1' }));
eq('单独填了转写地址：认', p3.ready, true);
eq('地址用单独那份', p3.baseUrl, 'https://api.siliconflow.cn/v1');
eq('Key 还是借主连接的', p3.source, 'main');

const p4 = asr.pick(Object.assign({}, BASE, { asrKey: 'sk-asr-key', asrModel: 'FunAudioLLM/SenseVoiceSmall' }));
eq('单独填了 Key：认', p4.source, 'asr');
eq('模型名照抄，不擅自改', p4.model, 'FunAudioLLM/SenseVoiceSmall');

const p5 = asr.pick({ baseUrl: '', apiKey: '' });
eq('什么都没有时不能用', p5.ready, false);
eq('原因是没 Key', p5.why, 'no-key');
ok('并且会说人话', asr.hint({ baseUrl: '', apiKey: '' }).text.length > 8);

console.log('\n── 4. multipart 拼得对不对 ──');
const bytes = Buffer.from([0xff, 0x00, 0x7f, 0x01]);
const mp = asr.buildMultipart({
  boundary: 'BOUND',
  fields: [['model', 'whisper-1'], ['language', 'zh'], ['skip', '']],
  file: { name: 'speech.webm', type: 'audio/webm', data: bytes }
});
const raw = mp.body.toString('latin1');
ok('以边界开头', raw.startsWith('--BOUND\r\n'));
ok('以收尾边界结束', raw.endsWith('--BOUND--\r\n'));
ok('模型字段在', raw.indexOf('name="model"') > 0 && raw.indexOf('whisper-1') > 0);
ok('语言字段在', raw.indexOf('name="language"') > 0);
eq('空字段直接跳过，不发空串', raw.indexOf('name="skip"'), -1);
ok('文件名写对', raw.indexOf('filename="speech.webm"') > 0);
ok('文件 MIME 写对', raw.indexOf('Content-Type: audio/webm') > 0);
eq('原始字节一个不少地嵌进去了', mp.body.indexOf(bytes) > 0, true);
ok('文件字节后面有 CRLF 才收尾', raw.indexOf('\u0001\r\n--BOUND--\r\n') > 0);
eq('边界可以用两次不一样（默认随机）', asr.buildMultipart({ fields: [], file: null }).boundary !== asr.buildMultipart({ fields: [], file: null }).boundary, true);
eq('字段里的引号被转义，不会截断表单', asr.escq('a"b\nc'), 'a%22b c');

console.log('\n── 5. 转写结果怎么收拾 ──');
eq('去掉字幕时间戳', asr.clean('[00:03] 我喜欢吃甜食'), '我喜欢吃甜食');
eq('合并多余空白', asr.clean('提醒我   明天   开会'), '提醒我 明天 开会');
eq('折叠重复标点（中间有空格也算）', asr.clean('交报告。 。 '), '交报告。');
eq('剥掉开头的语气词', asr.clean('嗯，提醒我明天下午三点交报告'), '提醒我明天下午三点交报告');
eq('只有语气词就留着，不要清成空', asr.clean('嗯'), '嗯');
eq('空输入不炸', asr.clean(null), '');
eq('末尾重复的一整句剪掉', asr.clean('我明天要去上海我明天要去上海'), '我明天要去上海');
eq('JSON 里取 text', asr.parseTranscript('{"text":"  提醒我 开会  "}'), '提醒我 开会');
eq('嵌套一层的也认', asr.parseTranscript('{"data":{"text":"你好"}}'), '你好');
eq('纯文本原样收下', asr.parseTranscript('你好呀'), '你好呀');
eq('空响应给空串', asr.parseTranscript(''), '');

console.log('\n── 6. 出错时说人话 ──');
ok('401 说 Key 不对', /Key/.test(asr.explain(401, '')));
ok('404 说出没有转写接口', /转写接口/.test(asr.explain(404, '')));
ok('404 建议换个服务', /OpenAI|语音服务/.test(asr.explain(404, '')));
ok('400 且提到 model 时说模型不支持', /模型/.test(asr.explain(400, '{"error":{"message":"model not supported"}}')));
ok('429 说太频繁', /频繁/.test(asr.explain(429, '')));
ok('503 说是服务端的锅', /服务/.test(asr.explain(503, '')));
ok('把服务端原话附在后面', /invalid key/.test(asr.explain(401, '{"error":{"message":"invalid key"}}')));

console.log('\n── 7. 真的发一次（注入假 fetch，不出网）──');
function fakeFetch(handler) {
  const calls = [];
  const fn = async (url, opt) => {
    calls.push({ url, opt });
    const r = handler(url, opt);
    return {
      ok: r.status >= 200 && r.status < 300,
      status: r.status,
      text: async () => r.body
    };
  };
  fn.calls = calls;
  return fn;
}

(async () => {
  const f1 = fakeFetch(() => ({ status: 200, body: '{"text":"提醒我 明天 下午三点 交报告"}' }));
  const r1 = await asr.transcribe(Buffer.from('abcd'), 'audio/webm;codecs=opus', {
    cfg: Object.assign({}, BASE, { baseUrl: 'https://api.openai.com/v1' }),
    fetchImpl: f1
  });
  eq('拿到清洗后的文字', r1.text, '提醒我 明天 下午三点 交报告');
  eq('打到 /v1/audio/transcriptions', f1.calls[0].url, 'https://api.openai.com/v1/audio/transcriptions');
  eq('带 Bearer', f1.calls[0].opt.headers.Authorization, 'Bearer ' + BASE.apiKey);
  ok('Content-Type 带 boundary', /multipart\/form-data; boundary=----sherlot/.test(f1.calls[0].opt.headers['Content-Type']));
  ok('请求体里有音频字节', f1.calls[0].opt.body.indexOf(Buffer.from('abcd')) > 0);
  ok('默认带中文', f1.calls[0].opt.body.toString('latin1').indexOf('name="language"') > 0);
  eq('来源标成主连接', r1.source, 'main');

  const f2 = fakeFetch(() => ({ status: 200, body: '{"text":"hi"}' }));
  await asr.transcribe(Buffer.from('abcd'), 'audio/webm', {
    cfg: Object.assign({}, BASE, { baseUrl: 'https://api.openai.com/v1' }),
    fetchImpl: f2, lang: 'auto'
  });
  eq('lang=auto 时不发 language 字段', f2.calls[0].opt.body.toString('latin1').indexOf('name="language"'), -1);

  let noAsr = null;
  try {
    await asr.transcribe(Buffer.from('abcd'), 'audio/webm', { cfg: BASE, fetchImpl: fakeFetch(() => ({ status: 200, body: '{}' })) });
  } catch (e) { noAsr = e; }
  eq('没配转写时抛 NO_ASR', noAsr && noAsr.code, 'NO_ASR');
  ok('NO_ASR 也带一句人话', noAsr && noAsr.message.length > 8);

  let empty = null;
  try {
    await asr.transcribe(Buffer.alloc(0), 'audio/webm', {
      cfg: Object.assign({}, BASE, { baseUrl: 'https://api.openai.com/v1' }),
      fetchImpl: fakeFetch(() => ({ status: 200, body: '{"text":""}' }))
    });
  } catch (e) { empty = e; }
  eq('空录音直接拒，不发请求', empty && empty.code, 'EMPTY_AUDIO');

  let big = null;
  try {
    await asr.transcribe(Buffer.alloc(asr.MAX_BYTES + 1), 'audio/webm', {
      cfg: Object.assign({}, BASE, { baseUrl: 'https://api.openai.com/v1' }),
      fetchImpl: fakeFetch(() => ({ status: 200, body: '{"text":"x"}' }))
    });
  } catch (e) { big = e; }
  eq('超 12MB 直接拒', big && big.code, 'TOO_LARGE');

  let st401 = null;
  try {
    await asr.transcribe(Buffer.from('abcd'), 'audio/webm', {
      cfg: Object.assign({}, BASE, { baseUrl: 'https://api.openai.com/v1' }),
      fetchImpl: fakeFetch(() => ({ status: 401, body: '{"error":{"message":"invalid key"}}' }))
    });
  } catch (e) { st401 = e; }
  eq('401 抛 ASR_401', st401 && st401.code, 'ASR_401');
  ok('401 的话能看懂', /Key/.test(st401 && st401.message));
  eq('原始错误留在 detail 里', st401 && st401.detail, 'invalid key');

  let silent = null;
  try {
    await asr.transcribe(Buffer.from('abcd'), 'audio/webm', {
      cfg: Object.assign({}, BASE, { baseUrl: 'https://api.openai.com/v1' }),
      fetchImpl: fakeFetch(() => ({ status: 200, body: '{"text":"   "}' }))
    });
  } catch (e) { silent = e; }
  eq('200 但空文本：说没听清，不假装成功', silent && silent.code, 'ASR_SILENT');

  let netErr = null;
  try {
    await asr.transcribe(Buffer.from('abcd'), 'audio/webm', {
      cfg: Object.assign({}, BASE, { baseUrl: 'https://api.openai.com/v1' }),
      fetchImpl: async () => { throw new Error('ECONNREFUSED'); }
    });
  } catch (e) { netErr = e; }
  eq('连不上归为 ASR_NET', netErr && netErr.code, 'ASR_NET');
  ok('连不上也说是哪一步', /连不上/.test(netErr && netErr.message));

  console.log('\n' + '─'.repeat(46));
  console.log(fail ? '✗ 语音转写：' + pass + ' 过 / ' + fail + ' 挂' : '✓ 语音转写：' + pass + ' 项全部通过');
  process.exit(fail ? 1 : 0);
})();
