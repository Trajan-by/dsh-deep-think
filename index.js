/**
 * Host half of `dsh-deep-think`.
 *
 * 只做两件事：
 *   1. `GET  /deep-think/api/ping`      —— 健康检查（安装后验证用）。
 *   2. `POST /deep-think/api/translate` —— 把一段思考/工作记录译成简体中文。
 *      复用当前界面选择的主模型（ctx.llm.stream），带磁盘缓存与并发去重；
 *      译文缓存在 $DSH_HOME/deep-think/translations.json，供历史回看秒开。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

export const name = 'dsh-deep-think';
export const inject = ['webServer', 'llm'];

const API = '/deep-think/api';
const VERSION = '1.0.0';
const CACHE_VERSION = 'v2';
const CACHE_FILE_VERSION = 3;
const TRANSLATE_MAX_TOKENS = 16384;
const CHUNK_LIMIT = 5000;
const MAX_BODY = 512 * 1024;
const MAX_CACHE_ENTRIES = 1600;
const TIMEOUT_MS = 90_000;

const SYSTEM_PROMPT = [
  '你是专业翻译。把给你的文本翻译成简体中文。',
  '这段文本可能是 AI 模型在完成任务时的思考过程或工作记录。',
  '要求：',
  '- 忠实翻译，不增删信息；不要总结、解释、扩写或评论，只输出译文。',
  '- 保留 Markdown 结构、代码块、行内代码、命令、文件路径、URL、变量名与标识符原样。',
  '- 如果原文已经是中文，原样返回。',
  '- 不要添加「译文：」之类的任何前缀。',
].join('\n');

function queryParam(req, key) {
  const url = req?.url ?? '';
  const q = url.indexOf('?');
  if (q < 0) return undefined;
  return new URLSearchParams(url.slice(q + 1)).get(key) ?? undefined;
}

function sha1(text) {
  return createHash('sha1').update(text).digest('hex');
}

// 网关偶尔会往模型输入里掺入会话系统提示（如 ACP 标签段），导致模型把它也
// 翻译出来。译文里出现这些特征或篇幅异常膨胀，一律判为无效并重试。
const SUSPECT_TRANSLATION = [/ACP\s*标签/, /可寻址消息/, /<\/?acp\b/i, /\[ACP\]/];

function cleanTranslation(raw, chunk) {
  if (typeof raw !== 'string') return '';
  let out = raw.trim().replace(/^译文[：:]\s*/, '');
  const cut = out.search(/\n\s*-{3,}\s*\n/);
  if (cut !== -1 && /ACP|acp|可寻址/.test(out.slice(cut))) out = out.slice(0, cut).trim();
  if (!out) return '';
  if (SUSPECT_TRANSLATION.some((re) => re.test(out))) return '';
  if (out.length > chunk.length * 5 + 200) return '';
  return out;
}

function json(res, code, body) {
  const text = JSON.stringify(body);
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(text);
}

/** 读 JSON 请求体（带上限）。超限后继续把流读空，避免浏览器看到连接重置。 */
function readJsonBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (chunk) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > limit) { tooLarge = true; chunks.length = 0; return; }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) { reject(Object.assign(new Error('请求体过大'), { status: 413 })); return; }
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(Object.assign(new Error('无效的 JSON'), { status: 400 })); }
    });
    req.on('error', (error) => reject(error));
  });
}

/** 把长文本切成 ≤ limit 的块（优先按段落切，再按行、按硬长度切）。 */
function splitText(text, limit) {
  const paragraphs = text.split(/\r?\n{2,}/).map((s) => s.replace(/\s+$/, '')).filter((s) => s.trim() !== '');
  const out = [];
  let buf = '';
  const pushLong = (para) => {
    let cur = '';
    for (const line of para.split('\n')) {
      if (line.length > limit) {
        if (cur) { out.push(cur); cur = ''; }
        for (let i = 0; i < line.length; i += limit) out.push(line.slice(i, i + limit));
        continue;
      }
      const next = cur ? cur + '\n' + line : line;
      if (next.length > limit && cur) { out.push(cur); cur = line; }
      else cur = next;
    }
    if (cur) out.push(cur);
  };
  for (const para of paragraphs) {
    if (para.length > limit) {
      if (buf) { out.push(buf); buf = ''; }
      pushLong(para);
      continue;
    }
    const next = buf ? buf + '\n\n' + para : para;
    if (next.length > limit && buf) { out.push(buf); buf = para; }
    else buf = next;
  }
  if (buf) out.push(buf);
  return out.length ? out : [text];
}

export function apply(ctx) {
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
  const cachePath = path.join(home, 'deep-think', 'translations.json');

  let cache = {};
  let cacheNeedsRewrite = false;
  try {
    const raw = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
    // 旧版缓存里混有被 max-tokens 截断的译文，整体作废、重新累积。
    if (raw && raw.version === CACHE_FILE_VERSION && raw.entries && typeof raw.entries === 'object') {
      for (const [key, value] of Object.entries(raw.entries)) {
        if (typeof value !== 'string' || value.trim() === '') { cacheNeedsRewrite = true; continue; }
        if (SUSPECT_TRANSLATION.some((re) => re.test(value))) { cacheNeedsRewrite = true; continue; }
        cache[key] = value;
      }
    } else {
      cacheNeedsRewrite = true;
    }
  } catch { /* 首次运行没有缓存 */ }

  let saveTimer;
  const scheduleSave = () => {
    if (saveTimer !== undefined) return;
    saveTimer = setTimeout(() => {
      saveTimer = undefined;
      try {
        const keys = Object.keys(cache);
        if (keys.length > MAX_CACHE_ENTRIES) {
          for (const key of keys.slice(0, keys.length - MAX_CACHE_ENTRIES)) delete cache[key];
        }
        fs.mkdirSync(path.dirname(cachePath), { recursive: true });
        const tmp = `${cachePath}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify({ version: CACHE_FILE_VERSION, entries: cache }), 'utf8');
        fs.renameSync(tmp, cachePath);
      } catch (error) {
        try { ctx.logger?.warn?.(`deep-think: 写入翻译缓存失败：${String(error?.message ?? error)}`); } catch { /* ignore */ }
      }
    }, 500);
    if (typeof saveTimer.unref === 'function') saveTimer.unref();
  };
  if (cacheNeedsRewrite) scheduleSave();

  const inflight = new Map();
  const historyCache = new Map();
  const historyInflight = new Map();

  // 模型网关会按 sessionId 关联会话上下文（billion-context 等拦截器），
  // 辅助翻译请求绝不能带会话 id；同时用 purpose 标明是辅助调用，
  // 并且全进程串行执行，避免并发请求下译文互相串台。
  let modelQueue = Promise.resolve();
  const enqueueModelCall = (task) => {
    const run = modelQueue.then(task, task);
    modelQueue = run.then(() => undefined, () => undefined);
    return run;
  };

  const resolveRoute = () => {
    try {
      const service = ctx.get('agentDefaultModel');
      const selection = service?.currentSelection?.();
      if (selection?.provider && selection?.model) return { provider: selection.provider, model: selection.model };
    } catch { /* ignore */ }
    try {
      const llm = ctx.get('llm');
      const first = llm?.listProviders?.()?.find((item) => (item?.models?.length ?? 0) > 0);
      if (first?.id && first.models?.[0]?.id) return { provider: first.id, model: first.models[0].id };
    } catch { /* ignore */ }
    return null;
  };

  /**
   * 走主模型做辅助翻译。全进程串行，翻译任务先关思考
   * （reasoningEffort:'off'）再按 low / 默认档降级；截断（max-tokens 等）一律视为失败重试。
   */
  const callQueuedModel = async (purpose, systemText, userText, tokens, accept) => {
    const route = resolveRoute();
    if (!route) throw new Error('找不到可用的模型路由');
    const messages = [
      { id: randomUUID(), role: 'system', content: [{ type: 'text', text: systemText }], source: { kind: 'system-prompt' } },
      { id: randomUUID(), role: 'user', content: [{ type: 'text', text: userText }], source: { kind: 'user' } },
    ];
    return enqueueModelCall(async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
      if (typeof timer.unref === 'function') timer.unref();
      const run = async (extra) => {
        let raw = '';
        let failure = null;
        let finished = false;
        const stream = ctx.llm.stream({
          provider: route.provider,
          model: route.model,
          purpose,
          system: undefined,
          messages,
          ...extra,
          signal: controller.signal,
        });
        for await (const piece of stream) {
          if (piece?.type === 'text-delta' && typeof piece.text === 'string') raw += piece.text;
          else if (piece?.type === 'finish') {
            finished = true;
            const reason = piece.reason;
            // 只接受正常收尾。max-tokens 等截断结果绝不缓存，宁可报错重试。
            if (!reason || reason.kind !== 'stop') {
              const kind = reason?.kind || 'unknown';
              failure = new Error(String(reason?.failure?.message || `模型调用未正常结束（${kind}）`));
            }
          }
        }
        if (failure) throw failure;
        if (!finished && raw.trim() === '') throw new Error('模型调用未正常结束（缺少 finish 事件）');
        return raw;
      };
      try {
        let lastError = null;
        for (const extra of [
          { reasoningEffort: 'off', maxTokens: tokens },
          { reasoningEffort: 'low', maxTokens: tokens },
          { maxTokens: tokens },
        ]) {
          try {
            const raw = await run(extra);
            const got = accept(raw);
            if (got !== null && got !== undefined) return got;
            lastError = new Error('模型返回了无效结果');
          } catch (error) {
            lastError = error;
            if (controller.signal.aborted) throw error;
          }
        }
        throw lastError || new Error('模型没有返回结果');
      } finally {
        clearTimeout(timer);
      }
    });
  };

  const translateChunk = async (chunk) => {
    const cleaned = await callQueuedModel(
      'deep-think-translate', SYSTEM_PROMPT, chunk, TRANSLATE_MAX_TOKENS,
      (raw) => cleanTranslation(raw, chunk) || null,
    );
    return cleaned;
  };

  const translateText = async (text) => {
    const chunks = splitText(text, CHUNK_LIMIT);
    const out = [];
    let cached = true;
    for (const chunk of chunks) {
      const key = sha1(`${CACHE_VERSION}\n${chunk}`);
      if (typeof cache[key] === 'string') { out.push(cache[key]); continue; }
      cached = false;
      let task = inflight.get(key);
      if (!task) {
        task = translateChunk(chunk)
          .then((translated) => { cache[key] = translated; scheduleSave(); return translated; })
          .finally(() => { inflight.delete(key); });
        task.catch(() => { /* 等待方会收到同一个错误 */ });
        inflight.set(key, task);
      }
      out.push(await task);
    }
    return { text: out.join('\n\n'), cached };
  };

  /** 从落盘会话日志里读每一轮的思考原文与起止时间，保证重启后也能回看历史。 */
  const readHistory = async (sessionId) => {
    const persistence = ctx.get('sessionPersistence');
    if (!persistence || typeof persistence.open !== 'function') return null;
    let handle;
    try { handle = await persistence.open(sessionId, 'read'); } catch { return null; }
    try {
      const result = await handle.read();
      const events = Array.isArray(result?.events) ? result.events : [];
      const turns = new Map();
      const ensure = (n) => {
        let t = turns.get(n);
        if (!t) { t = { turn: n, steps: new Map(), start: null, end: null, closed: false }; turns.set(n, t); }
        return t;
      };
      for (const ev of events) {
        if (!ev || typeof ev !== 'object') continue;
        const d = ev.data;
        if (!d || typeof d !== 'object') continue;
        const type = ev.type;
        if (type === 'turn/start' && typeof d.turn === 'number') {
          const t = ensure(d.turn);
          if (typeof ev.time === 'number') t.start = ev.time;
        } else if (type === 'turn/end' && typeof d.turn === 'number') {
          const t = ensure(d.turn);
          if (typeof ev.time === 'number') t.end = ev.time;
          t.closed = true;
        } else if (type === 'assistant/message' && typeof d.turn === 'number') {
          const content = Array.isArray(d.message?.content) ? d.message.content : [];
          const parts = [];
          for (const block of content) {
            if (block && block.type === 'reasoning' && typeof block.text === 'string' && block.text.trim() !== '') parts.push(block.text);
          }
          if (parts.length > 0) {
            const t = ensure(d.turn);
            const step = typeof d.step === 'number' ? d.step : t.steps.size;
            t.steps.set(step, parts.join('\n\n'));
          }
        }
      }
      return [...turns.values()]
        .map((t) => ({
          turn: t.turn,
          text: [...t.steps.entries()].sort((a, b) => a[0] - b[0]).map((e) => e[1]).join('\n\n'),
          start: t.start,
          end: t.end,
          closed: t.closed,
        }))
        .filter((t) => t.text.trim() !== '')
        .sort((a, b) => a.turn - b.turn);
    } finally {
      try { await handle.close(); } catch { /* ignore */ }
    }
  };

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: `${API}/ping`,
    handler: (req, res) => {
      json(res, 200, {
        ok: true,
        name,
        version: VERSION,
        cacheEntries: Object.keys(cache).length,
        route: resolveRoute(),
      });
    },
  }), 'dsh-deep-think: ping route');

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: `${API}/translate`,
    handler: async (req, res) => {
      if (req.method !== 'POST') { json(res, 405, { ok: false, error: 'method not allowed' }); return; }
      let body;
      try { body = await readJsonBody(req, MAX_BODY); }
      catch (error) { json(res, error?.status ?? 400, { ok: false, error: String(error?.message ?? error) }); return; }
      const text = typeof body?.text === 'string' ? body.text : '';
      if (text.trim() === '') { json(res, 400, { ok: false, error: 'text is required' }); return; }
      const sessionId = typeof body?.sessionId === 'string' ? body.sessionId : undefined;
      void sessionId; // 仅兼容旧客户端请求体；不会传给模型
      try {
        const result = await translateText(text);
        json(res, 200, { ok: true, text: result.text, cached: result.cached });
      } catch (error) {
        json(res, 200, { ok: false, error: String(error?.message ?? error) });
      }
    },
  }), 'dsh-deep-think: translate route');

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: `${API}/history`,
    handler: async (req, res) => {
      if (req.method !== 'GET') { json(res, 405, { ok: false, error: 'method not allowed' }); return; }
      const sessionId = queryParam(req, 'session') || '';
      if (!sessionId) { json(res, 400, { ok: false, error: 'session is required' }); return; }
      try {
        const now = Date.now();
        const hit = historyCache.get(sessionId);
        let turns;
        if (hit && now - hit.at < 2000) turns = hit.turns;
        else {
          let task = historyInflight.get(sessionId);
          if (!task) {
            task = readHistory(sessionId)
              .then((list) => {
                if (Array.isArray(list)) historyCache.set(sessionId, { at: Date.now(), turns: list });
                return list;
              })
              .finally(() => { historyInflight.delete(sessionId); });
            historyInflight.set(sessionId, task);
          }
          turns = await task;
        }
        if (!Array.isArray(turns)) { json(res, 200, { ok: false, error: '会话日志不可用' }); return; }
        json(res, 200, { ok: true, sessionId, turns });
      } catch (error) {
        json(res, 200, { ok: false, error: String(error?.message ?? error) });
      }
    },
  }), 'dsh-deep-think: history route');
}

/** Pure helpers exposed for the zero-dependency test suite (not a runtime API). */
export const __testing = {
  VERSION,
  API,
  SYSTEM_PROMPT,
  queryParam,
  sha1,
  cleanTranslation,
  splitText,
};

