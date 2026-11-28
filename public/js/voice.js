/**
 * 语音输入 —— 对着麦克风说话，字自己跑到输入框里
 *
 * 两条路，一次说话同时走：
 *   ① 浏览器自带识别（SpeechRecognition / webkitSpeechRecognition）
 *      免费、边说边出字，Edge / Chrome 都有。缺点是它连的是浏览器厂商的语音服务，
 *      网络不通就一个字都不出，而用户并不知道为什么。
 *   ② 同时用 MediaRecorder 录一份，万一 ① 什么都没拿到，就把录音交给服务端转写
 *      （/api/asr，走用户自己配的 whisper 一类接口）。
 *
 * 所以"说一次"是两条腿一起迈，不是失败之后再让用户重说一遍。
 *
 * 不依赖任何库；纯逻辑（拼文本、挑编码、错误翻译）单独导出，node 里能直接测。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.VoiceIn = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const MAX_MS = 60000;          // 一次最多说 60 秒
  const SILENT_RMS = 0.012;      // 全程低于这个就当没说话（手机麦克风底噪大约 0.003~0.008）
  const MIN_BLOB = 1200;         // 小于 1.2KB 的录音基本是空的，别浪费一次请求
  const PREF_AUTO = 'sherlot.voice.autosend';

  /* ───────────── 纯逻辑 ───────────── */

  /** 说完就发？默认开——"不用键盘"的重点是不用动手 */
  function autoSendPref() {
    try {
      const v = localStorage.getItem(PREF_AUTO);
      return v === null ? true : v === '1';
    } catch (_) { return true; }
  }
  function setAutoSendPref(on) {
    try { localStorage.setItem(PREF_AUTO, on ? '1' : '0'); } catch (_) { /* 隐私模式里存不了，无所谓 */ }
  }

  /** 有几种能力就开几条路 */
  function pickEngine(hasNative, hasRecorder) {
    if (hasNative && hasRecorder) return 'both';
    if (hasNative) return 'native';
    if (hasRecorder) return 'recorder';
    return 'none';
  }

  /** 用户可能先打了半句再按麦克风：接在后面，不覆盖他打过的字 */
  function joinSpeech(base, text) {
    const b = String(base == null ? '' : base);
    const t = String(text == null ? '' : text).trim();
    if (!t) return b;
    if (!b.trim()) return t;
    // 中文直接接上（"帮我查一下" + "明天天气"），英文留一个空格
    return /[A-Za-z0-9]$/.test(b) && /^[A-Za-z0-9]/.test(t) ? b + ' ' + t : b + t;
  }

  /** 只有标点或空白的"结果"不算说了一句话 */
  function useful(text) {
    const t = String(text == null ? '' : text).trim();
    return t.length > 0 && /[\u4e00-\u9fa5A-Za-z0-9]/.test(t);
  }

  /** 识别结果的清洗：去首尾空白、把换行压成空格；不改字，不改语义 */
  function cleanSpeech(raw) {
    return String(raw == null ? '' : raw)
      .replace(/\s+/g, ' ')
      .replace(/^[\s，。！？、,.!?；;]+/, '')
      .trim();
  }

  /** 同样的文本，取信息更多的那份（原生识别偶尔给半句） */
  function betterText(a, b) {
    const x = cleanSpeech(a), y = cleanSpeech(b);
    if (!useful(x)) return y;
    if (!useful(y)) return x;
    return y.length > x.length ? y : x;
  }

  /** 录音编码：优先 opus（体积小、转写服务都认），Safari 只给 mp4 */
  function chooseMime(supported) {
    const list = [
      'audio/webm;codecs=opus',
      'audio/webm',
      'audio/ogg;codecs=opus',
      'audio/mp4',
      'audio/mpeg'
    ];
    for (let i = 0; i < list.length; i++) {
      const m = list[i];
      if (!supported || supported(m)) return m;
    }
    return '';
  }

  function formatTime(ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }

  /** 麦克风打不开时说清楚是哪种打不开——这几种的处理办法完全不同 */
  function explainMicError(name) {
    const n = String(name || '');
    if (n === 'NotAllowedError' || n === 'PermissionDeniedError' || n === 'SecurityError') {
      return '浏览器没给麦克风权限：点地址栏左边的锁（或麦克风图标）→ 允许麦克风，再按一次';
    }
    if (n === 'NotFoundError' || n === 'DevicesNotFoundError') {
      return '没找到麦克风：插一个，或者看下系统里的输入设备';
    }
    if (n === 'NotReadableError' || n === 'TrackStartError') {
      return '麦克风被别的程序占着（会议软件、录音机），关掉它再试';
    }
    if (n === 'OverconstrainedError') {
      return '这个麦克风不支持当前的录音参数，换一个设备试试';
    }
    if (n === 'AbortError') return '录音被系统打断了，再试一次';
    return '打不开麦克风：' + (n || '未知原因');
  }

  /** 浏览器识别自己的错误码 */
  function explainSpeechError(code) {
    const c = String(code || '');
    if (c === 'network') return '浏览器连不上它的语音服务';
    if (c === 'not-allowed' || c === 'service-not-allowed') return '浏览器没给语音识别权限';
    if (c === 'no-speech') return '没听到声音';
    if (c === 'audio-capture') return '麦克风没声音';
    if (c === 'aborted') return '识别被中断了';
    if (c === 'language-not-supported') return '浏览器不认识这个语言';
    return '浏览器识别出错了：' + (c || '未知原因');
  }

  /**
   * 收尾时用哪份结果。
   * 原生识别有字就用它（它是听原声的，比转写少一道压缩）；
   * 没字才动录音；录音也太小就老实说没听到。
   */
  function chooseResult(nativeText, blobSize, nativeErr) {
    if (useful(nativeText)) return { via: 'native', text: cleanSpeech(nativeText) };
    if (blobSize >= MIN_BLOB) return { via: 'blob' };
    if (nativeErr) return { via: 'error', why: nativeErr };
    return { via: 'empty' };
  }

  /* ───────────── 浏览器那一半 ───────────── */

  function supported() {
    const g = typeof window !== 'undefined' ? window : {};
    const hasNative = !!(g.SpeechRecognition || g.webkitSpeechRecognition);
    const hasRecorder = !!(g.MediaRecorder && navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
    return { hasNative, hasRecorder };
  }

  /**
   * 把一个麦克风按钮接到一个 textarea 上。
   * opt: { btn, textarea, bar, send(text), toast(msg,kind), canStart(), headers(), lang }
   */
  function mount(opt) {
    const btn = opt.btn;
    const ta = opt.textarea;
    const bar = opt.bar;
    if (!btn || !ta) return null;

    const toast = opt.toast || function () { };
    const caps = supported();
    const engine = pickEngine(caps.hasNative, caps.hasRecorder);

    const st = {
      mode: 'idle',          // idle | listening | finishing | transcribing
      baseText: '',
      finalText: '',
      interim: '',
      nativeErr: '',
      chunks: [],
      blob: null,
      mime: '',
      stream: null,
      rec: null,
      sr: null,
      ac: null,
      raf: 0,
      timer: 0,
      t0: 0,
      maxRms: 0,
      stopping: false,
      sendIt: autoSendPref()
    };

    const wave = bar ? Array.from(bar.querySelectorAll('.vb-wave i')) : [];
    const timeEl = bar ? bar.querySelector('.vb-time') : null;
    const tipEl = bar ? bar.querySelector('.vb-tip') : null;
    const autoEl = bar ? bar.querySelector('.vb-auto') : null;

    function setTip(s) { if (tipEl) tipEl.textContent = s; }

    function setMode(m) {
      st.mode = m;
      if (btn) {
        btn.classList.toggle('is-listening', m === 'listening');
        btn.classList.toggle('is-busy', m === 'finishing' || m === 'transcribing');
        btn.disabled = m === 'finishing' || m === 'transcribing';
        btn.setAttribute('aria-pressed', m === 'listening' ? 'true' : 'false');
      }
      if (bar) bar.hidden = m === 'idle';
      if (bar) bar.dataset.mode = m;
      document.body.classList.toggle('is-dictating', m === 'listening');
    }

    function paintWave(level) {
      if (!wave.length) return;
      // 中间高两头低，看着像在听人说话
      const shape = [0.55, 0.85, 1, 0.8, 0.5];
      for (let i = 0; i < wave.length; i++) {
        const h = Math.max(0.12, Math.min(1, level * 8 * shape[i % shape.length]));
        wave[i].style.transform = 'scaleY(' + h.toFixed(2) + ')';
      }
    }

    function syncAutoBtn() {
      if (!autoEl) return;
      autoEl.setAttribute('aria-pressed', st.sendIt ? 'true' : 'false');
      autoEl.textContent = st.sendIt ? '说完就发' : '说完先给我看';
    }

    /** 把"基线 + 已定稿 + 正在说的"实时写进输入框，边说边看见字 */
    function paintText() {
      const live = cleanSpeech(st.finalText + st.interim);
      ta.value = joinSpeech(st.baseText, live);
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    }

    async function start() {
      if (st.mode !== 'idle') return;
      if (opt.canStart && !opt.canStart()) { toast('等这一句回复完再说', 'bad'); return; }
      if (engine === 'none') {
        toast('这个浏览器既不能识别语音，也不能录音——用 Chrome / Edge 试试', 'bad');
        return;
      }
      st.baseText = ta.value || '';
      st.finalText = '';
      st.interim = '';
      st.nativeErr = '';
      st.chunks = [];
      st.blob = null;
      st.mime = '';
      st.maxRms = 0;
      st.stopping = false;

      let stream = null;
      if (caps.hasRecorder) {
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
          });
        } catch (e) {
          toast(explainMicError(e && e.name), 'bad');
          return;
        }
      }
      st.stream = stream;

      setMode('listening');
      st.t0 = Date.now();
      syncAutoBtn();
      setTip(caps.hasNative ? '正在听…（说完停一下就行）' : '正在录音…说完点「说完了」');
      if (timeEl) timeEl.textContent = '0:00';
      paintWave(0.2);

      // 电平 + 计时
      if (stream && (window.AudioContext || window.webkitAudioContext)) {
        try {
          const AC = window.AudioContext || window.webkitAudioContext;
          st.ac = new AC();
          // Safari / 无交互的页面里 AudioContext 会先挂着，不 resume 就只能读到静音
          if (st.ac.state === 'suspended') { try { st.ac.resume(); } catch (_) { } }
          const src = st.ac.createMediaStreamSource(stream);
          const an = st.ac.createAnalyser();
          an.fftSize = 1024;
          src.connect(an);
          // 分析器得往下接一格才会被"拉着走"；接一个 0 增益，免得把自己的声音放出来
          const mute = st.ac.createGain();
          mute.gain.value = 0;
          an.connect(mute);
          mute.connect(st.ac.destination);
          const buf = new Uint8Array(an.fftSize);
          const tick = () => {
            if (st.mode !== 'listening') return;
            an.getByteTimeDomainData(buf);
            let sum = 0;
            for (let i = 0; i < buf.length; i++) {
              const v = (buf[i] - 128) / 128;
              sum += v * v;
            }
            const rms = Math.sqrt(sum / buf.length);
            st.maxRms = Math.max(st.maxRms, rms);
            if (bar) bar.dataset.rms = rms.toFixed(3);
            paintWave(rms);
            st.raf = requestAnimationFrame(tick);
          };
          tick();
        } catch (_) { /* 没电平也能用，只是少了点动感 */ }
      }

      if (timeEl) {
        st.timer = setInterval(() => {
          const ms = Date.now() - st.t0;
          timeEl.textContent = formatTime(ms);
          if (ms >= MAX_MS) {
            toast('一次最多说 60 秒，先发这些', 'bad');
            finish(false);
          }
        }, 200);
      }

      if (caps.hasRecorder && stream) {
        try {
          st.mime = chooseMime(window.MediaRecorder && MediaRecorder.isTypeSupported
            ? m => MediaRecorder.isTypeSupported(m) : null);
          st.rec = new MediaRecorder(stream, st.mime ? { mimeType: st.mime } : undefined);
          st.rec.ondataavailable = e => { if (e.data && e.data.size) st.chunks.push(e.data); };
          st.rec.start(300);
        } catch (e) {
          st.rec = null;   // 录不了就只靠原生识别
        }
      }

      if (caps.hasNative) startSpeech();
    }

    /** 原生识别：一句话说完它自己会 end，这里续上，让人可以连着说 */
    function startSpeech() {
      const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (!SR) return;
      if (!st.sr) {
        st.sr = new SR();
        st.sr.lang = opt.lang || 'zh-CN';
        st.sr.continuous = false;
        st.sr.interimResults = true;
        st.sr.maxAlternatives = 1;
        st.sr.onresult = e => {
          let fin = '', itr = '';
          for (let i = e.resultIndex; i < e.results.length; i++) {
            const r = e.results[i];
            if (r.isFinal) fin += r[0].transcript;
            else itr += r[0].transcript;
          }
          if (fin) st.finalText = betterText(st.finalText, fin);
          st.interim = itr;
          paintText();
        };
        st.sr.onerror = e => {
          st.nativeErr = (e && e.error) || 'unknown';
          // 权限被拒就别再试了；网络错就让它自然结束，交给录音兜底
          if (st.nativeErr === 'not-allowed' || st.nativeErr === 'service-not-allowed') {
            setTip('浏览器不给识别权限，正在改用录音转写…');
          } else if (st.nativeErr === 'network') {
            setTip('浏览器识别连不上，正在改用录音转写…');
          }
        };
        st.sr.onend = () => {
          if (st.mode !== 'listening') return;
          if (st.finalText.trim()) {
            setTip('听到了，继续说，或者说完了');
            paintText();
          }
          // 浏览器把它自己关了：再开一次，最多连着续 6 段
          if ((st.restarts = (st.restarts || 0) + 1) <= 6) {
            setTimeout(() => {
              if (st.mode !== 'listening' || !st.sr) return;
              try { st.sr.start(); } catch (_) { /* 还在跑就忽略 */ }
            }, 120);
          }
        };
      }
      st.restarts = 0;
      try { st.sr.start(); } catch (_) { /* 已经开着 */ }
    }

    function endSpeech() {
      return new Promise(resolve => {
        if (!st.sr) return resolve(cleanSpeech(st.finalText));
        let done = false;
        const fin = () => {
          if (done) return;
          done = true;
          resolve(cleanSpeech(st.finalText));
        };
        st.sr.onend = fin;
        st.sr.onerror = e => { st.nativeErr = (e && e.error) || 'unknown'; };
        try { st.sr.stop(); } catch (_) { fin(); }
        setTimeout(fin, 1000);   // 有的浏览器 stop 之后不吭声
      });
    }

    function endRecorder() {
      return new Promise(resolve => {
        const rec = st.rec;
        if (!rec || rec.state === 'inactive') return resolve(st.blob);
        let done = false;
        const fin = () => {
          if (done) return;
          done = true;
          try {
            st.blob = st.chunks.length
              ? new Blob(st.chunks, { type: st.mime || 'audio/webm' })
              : null;
          } catch (_) { st.blob = null; }
          resolve(st.blob);
        };
        rec.onstop = fin;
        try { rec.stop(); } catch (_) { fin(); }
        setTimeout(fin, 900);
      });
    }

    function closeAudio() {
      if (st.raf) { cancelAnimationFrame(st.raf); st.raf = 0; }
      if (st.timer) { clearInterval(st.timer); st.timer = 0; }
      if (st.ac) { try { st.ac.close(); } catch (_) { } st.ac = null; }
      if (st.stream) {
        st.stream.getTracks().forEach(t => { try { t.stop(); } catch (_) { } });
        st.stream = null;
      }
      if (st.rec) { st.rec.ondataavailable = null; st.rec = null; }
      st.sr = null;
    }

    function reset() {
      closeAudio();
      st.blob = null;
      st.chunks = [];
      st.finalText = '';
      st.interim = '';
      setMode('idle');
      paintWave(0);
    }

    async function finish(cancel) {
      if (st.mode !== 'listening' || st.stopping) return;
      st.stopping = true;
      setMode('finishing');
      setTip('收尾中…');

      const nativeText = await endSpeech();
      const blob = await endRecorder();
      closeAudio();

      if (cancel) {
        ta.value = st.baseText;     // 取消：输入框回到按麦克风之前的样子
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        reset();
        return;
      }

      const pick = chooseResult(nativeText, blob ? blob.size : 0, st.nativeErr);

      if (pick.via === 'native') return deliver(pick.text, 'native');
      if (pick.via === 'blob') return transcribe(blob);

      reset();
      if (pick.via === 'error') {
        toast(explainSpeechError(pick.why) + '；录音也没拿到，再试一次', 'bad');
      } else if (st.maxRms < SILENT_RMS) {
        toast('没听到声音：看一眼系统里的输入设备，或者离麦克风近一点', 'bad');
      } else {
        toast('这次没听清，再说一遍？', 'bad');
      }
    }

    /** 录音交给服务端转写。这条路上任何一步失败，都要说清是哪一步 */
    async function transcribe(blob) {
      setMode('transcribing');
      setTip('录音拿到了，正在转成文字…');
      let j = null;
      try {
        const headers = Object.assign(
          { 'Content-Type': blob.type || 'audio/webm' },
          (opt.headers && opt.headers()) || {}
        );
        const lang = String(opt.lang || 'zh-CN').slice(0, 2);
        const r = await fetch('/api/asr?lang=' + encodeURIComponent(lang), {
          method: 'POST',
          headers,
          body: blob
        });
        const t = await r.text();
        try { j = t ? JSON.parse(t) : null; } catch (_) { j = null; }
        if (!r.ok) throw new Error((j && j.message) || ('HTTP ' + r.status));
      } catch (e) {
        reset();
        toast('转文字失败：' + (e && e.message ? e.message : '连不上服务端'), 'bad');
        return;
      }

      reset();
      if (j && j.ok && useful(j.text)) return deliver(cleanSpeech(j.text), 'asr');
      if (j && j.code === 'NO_ASR') {
        toast(j.message || '没有配转写服务，语音只能靠浏览器自带的识别', 'bad');
        return;
      }
      toast((j && j.message) || '转写没给出文字，再说一遍？', 'bad');
    }

    /** 识别出来了：填进输入框；"说完就发"时直接发出去 */
    function deliver(text, via) {
      const t = cleanSpeech(text);
      if (!useful(t)) {
        reset();
        toast('没听清，再说一遍？', 'bad');
        return;
      }
      const full = joinSpeech(st.baseText, t);
      ta.value = full;
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      reset();

      if (st.sendIt && opt.send) {
        opt.send(full);
        return;
      }
      ta.focus();
      const caret = ta.value.length;
      try { ta.setSelectionRange(caret, caret); } catch (_) { }
      toast(via === 'asr' ? '转好了，看看有没有听错，Enter 发送' : '听到了，看看有没有听错，Enter 发送');
    }

    /* ---- 按钮与语音条 ---- */

    btn.type = 'button';
    if (engine === 'none') {
      btn.classList.add('is-off');
      btn.title = '这个浏览器不支持语音输入';
    } else if (!caps.hasRecorder) {
      btn.title = '语音输入（浏览器自带识别）';
    } else {
      btn.title = '语音输入：点一下开始说，说完自动发';
    }
    btn.onclick = () => {
      if (st.mode === 'listening') finish(false);
      else if (st.mode === 'idle') start();
    };

    if (bar) {
      const stopBtn = bar.querySelector('.vb-stop');
      const xBtn = bar.querySelector('.vb-x');
      if (stopBtn) stopBtn.onclick = () => finish(false);
      if (xBtn) xBtn.onclick = () => finish(true);
      if (autoEl) {
        syncAutoBtn();
        autoEl.onclick = () => {
          st.sendIt = !st.sendIt;
          setAutoSendPref(st.sendIt);
          syncAutoBtn();
        };
      }
      bar.addEventListener('keydown', e => {
        if (e.key === 'Escape') { e.preventDefault(); finish(true); }
      });
    }

    return {
      start,
      stop: () => finish(false),
      cancel: () => finish(true),
      /** 立刻撒手，不碰输入框（用户自己按了发送，这一轮的语音就别再插话） */
      abort: () => {
        st.stopping = true;
        try { if (st.sr) st.sr.abort(); } catch (_) { }
        try { if (st.rec && st.rec.state !== 'inactive') st.rec.stop(); } catch (_) { }
        reset();
      },
      isBusy: () => st.mode !== 'idle',
      mode: () => st.mode,
      caps
    };
  }

  return {
    MAX_MS, SILENT_RMS, MIN_BLOB, PREF_AUTO,
    autoSendPref, setAutoSendPref, pickEngine, joinSpeech, useful, cleanSpeech,
    betterText, chooseMime, formatTime, explainMicError, explainSpeechError,
    chooseResult, supported, mount
  };
});
