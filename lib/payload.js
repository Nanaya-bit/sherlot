'use strict';
/**
 * 到点交付物：给一条日程备好"到点能直接递过去"的那份东西。
 *
 * 这件事以前是散在 server.js 里的一段内联代码，出过一个很难看的毛病：
 * 模型给的那条日程被标成 `generating`（准备中），可补交付物那一步只认
 * `local` / `idle`——于是没有任何人接手，日历上那句"正在准备交付物…"
 * 从早挂到晚，到点也拿不出东西。用户看到的是"交付物一直做不好"。
 *
 * 所以规矩改成一句话：**只要还没有成品，就往下走**。
 * 模型写得出来就写；写不出来，落库时那份本地模板也得落下去。
 * 宁可是"本地那份"，也不能是"什么都没有"。
 */

const store = require('./store');
const detective = require('./detective');
const offline = require('./offline');

/** 正在补交付物的日程：同一个 id 只让一条路去做，别两边各写一份 */
const busy = new Set();

/** 本地那份按类拆的模板（不联网、不花钱）；拆不出来也不抛 */
function localFallback(item) {
  try {
    return offline.pickTemplate({ title: item.title, detail: item.detail, dueAt: item.dueAt }) || null;
  } catch (_) {
    return null;
  }
}

/**
 * 给一条日程备交付物。
 *
 *   - 已经有成品（ready）：不动；
 *   - 只有本地那份、还没让模型试过：让模型再细化一层（试过就不再试，省 token）；
 *   - 空的（generating / idle / failed）：现做一份，模型不行就落本地那份；
 *   - force：兜底扫描用，允许把"标了试过却还是空的"也重来一次。
 *
 * 返回补完（或原本就有）的那条；send 给了就往页面推一张更新后的卡片。
 */
async function ensure(item, st, send, force) {
  if (!item || item.vague || !item.id) return item;
  if (busy.has(item.id)) return item;
  // 已经有成品；或者有本地那份、且已经让模型试过——都不再动
  if (item.payload && (item.payloadStatus === 'ready' || item.payloadTried)) return item;
  if (item.payloadTried && !force) return item;
  busy.add(item.id);
  store.updateReminder(item.id, { payloadTried: true });
  try {
    const payload = await detective.buildDeliverable(item, st || store.get());
    if (!payload) {
      if (!item.payload) {
        const fallback = localFallback(item);
        store.updateReminder(item.id, { payload: fallback, payloadStatus: fallback ? 'local' : 'failed' });
      }
      return item;
    }
    const fromLlm = payload.from === 'llm';
    /*
     * 模型真写了才抬成 ready。只是本地那份时：
     *   - 原来就有 local 的，保留那一份，不必再刷一遍；
     *   - 原来是空的（generating），把这份落下去，别再空着。
     */
    if (fromLlm || !item.payload) {
      const upd = store.updateReminder(item.id, {
        payload,
        payloadStatus: fromLlm ? 'ready' : 'local'
      });
      if (upd && typeof send === 'function') send('reminder_update', { reminder: upd });
      return upd || item;
    }
    return item;
  } catch (e) {
    console.warn('[deliverable]', e.message);
    /*
     * 模型写不出来也得给一份：本地模板是同步的，不花钱。
     * 空着比给一份粗的更像坏了——日历上那句"正在准备"会一直挂着。
     */
    if (!item.payload) {
      const fallback = localFallback(item);
      store.updateReminder(item.id, { payload: fallback, payloadStatus: fallback ? 'local' : 'failed' });
    }
    return item;
  } finally {
    busy.delete(item.id);
  }
}

/**
 * 兜底扫描：把"标了准备中、却一直没人接手"的日程补上。
 *
 * 光修生成那一步不够——已经卡在档案里的那几条不会自己好。
 * 启动时扫一遍，之后每十分钟看一次；只挑空着的，补完就不再跑。
 * 早就过去的不补：到点那一刻还有 /api/reminders/due 那一层。
 */
async function sweep(max) {
  const now = Date.now();
  const stuck = (store.get().reminders || []).filter(r => r && !r.vague && !r.payload
    // failed 不扫：那是"试过、没成"，catch 里已经补了本地那份，别每十分钟再花一次钱
    && (r.payloadStatus === 'generating' || r.payloadStatus === 'idle')
    && (!r.dueAt || new Date(r.dueAt).getTime() > now - 3600 * 1000));
  for (const r of stuck.slice(0, max || 3)) {
    await ensure(r, store.get(), null, true);
  }
  return stuck.length;
}

module.exports = { ensure, sweep, localFallback, busy };
