/**
 * Client half of `dsh-deep-think` — DeepSeek 风格「深度思考」实时卡片 + 回合尾部的思考回顾。
 *
 * 位置：
 *   - 输入框上方（conversation.input.dock）：只在运行中显示，实时展示思考过程，
 *     当前回合结束后自动关闭（不再停留、不占位）；
 *   - 对话回合尾部（conversation.chat.turnTail）：每个已结束回合末尾一行
 *     「已深度思考（用时 N 秒）」，点击展开可回看该回合思考内容（随会话日志保存）。
 *
 * 中文：思考按段落逐段交给宿主翻译成简体中文（原文/中文可切换，全局记忆）。
 * 数据全部只读来自 DSH 已推给界面的快照（useChat）与宿主读会话日志的 /history 接口。
 * 本插件不改会话、不写会话数据。
 */
window.__ModuleLoader__.load({
  id: 'dsh-deep-think',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { Fragment, useCallback, useEffect, useMemo, useReducer, useRef, useState } = React;

    const NS = 'dshDeepThink';
    const ENTRY_ID = 'dsh-deep-think';
    const SLOT = 'conversation.input.dock';
    const TURN_SLOT = 'conversation.chat.turnTail';
    const ORDER = 15;
    const TURN_ORDER = 35;
    const API = '/deep-think/api';
    const MODE_KEY = 'dsh-deep-think:mode';
    const START_KEY = 'dsh-deep-think:starts';
    const DURATION_KEY = 'dsh-deep-think:durations';
    const TRAILING_DELAY_MS = 800;
    const EMPTY_LIST = [];

    let translate = (key) => key;

    const DICT = {
      zh: {
        thinkingRunning: '深度求索中',
        thinkingRunningFor: '深度求索中，用时 {s} 秒',
        thinkingDone: '已深度思考',
        thinkingDoneFor: '已深度思考（用时 {s} 秒）',
        thinkingWaiting: '正在思考',
        modeZh: '中文',
        modeRaw: '原文',
        modeAria: '切换思考内容的原文 / 中文译文',
        expandAria: '展开思考过程',
        collapseAria: '收起思考过程',
        translateError: '翻译暂不可用，已显示原文',
      },
      en: {
        thinkingRunning: 'Deep diving',
        thinkingRunningFor: 'Deep diving · {s}s',
        thinkingDone: 'Thought deeply',
        thinkingDoneFor: 'Thought deeply (for {s}s)',
        thinkingWaiting: 'Thinking',
        modeZh: '中文',
        modeRaw: 'Original',
        modeAria: 'Switch thinking text between original and Chinese',
        expandAria: 'Expand thinking process',
        collapseAria: 'Collapse thinking process',
        translateError: 'Translation unavailable — showing original',
      },
    };

    const CSS = `
.dt-dock {
  width: calc(100% - 2 * var(--dsh-composer-side-clearance, 16px));
  max-width: var(--dsh-composer-card-max-width, 952px);
  margin: 0 auto 6px;
  box-sizing: border-box;
  font-family: var(--dsw-font-family, inherit);
  font-size: var(--dsh-content-font-size-secondary, 13px);
  line-height: 20px;
  position: relative;
}
.dt-dock *, .dt-dock *::before, .dt-dock *::after { box-sizing: border-box; }
.dt-card {
  position: relative;
  border: 0;
  background: var(--dsw-specific-menu, var(--dsw-alias-bg-layer-1, rgba(128, 128, 128, 0.08)));
  border-radius: var(--dsw-radius-lg, 16px);
  overflow: hidden;
  backdrop-filter: var(--dsw-menu-backdrop-filter, none);
  -webkit-backdrop-filter: var(--dsw-menu-backdrop-filter, none);
}
.dt-card::after {
  content: "";
  position: absolute;
  inset: 0;
  border: 0.5px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.2));
  border-radius: inherit;
  pointer-events: none;
}
.dt-head {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 36px;
  padding: 2px 8px 2px 12px;
}
.dt-head-main {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  height: 32px;
  background: transparent;
  border: 0;
  padding: 0;
  margin: 0;
  color: var(--dsw-alias-label-secondary, rgba(128, 128, 128, 0.95));
  font: inherit;
  text-align: left;
  cursor: pointer;
  border-radius: var(--dsw-radius-sm, 8px);
}
.dt-head-main:hover { color: var(--dsw-alias-label-primary, inherit); }
.dt-head-main:focus-visible, .dt-btn:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #4d6bfe));
  outline-offset: 1px;
}
.dt-spark {
  flex: 0 0 auto;
  color: var(--dsw-alias-label-tertiary, rgba(128, 128, 128, 0.9));
  display: block;
}
.dt-head-main:hover .dt-spark { color: inherit; }
.dt-spark.is-running { animation: dt-pulse 1.6s ease-in-out infinite; }
.dt-title {
  min-width: 0;
  font-size: var(--dsh-content-font-size-secondary, 13px);
  font-weight: 500;
  color: var(--dsw-alias-label-primary, inherit);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.dt-title.is-running {
  color: var(--dsw-alias-label-secondary, inherit);
}
.dt-title.is-running::after {
  content: "···";
  display: inline-block;
  margin-left: 4px;
  letter-spacing: 1px;
  animation: dt-ellipsis 1.5s ease-in-out infinite;
}
.dt-chevron {
  flex: 0 0 auto;
  color: var(--dsw-alias-label-tertiary, rgba(128, 128, 128, 0.9));
  transition: transform 0.14s ease;
  display: block;
}
.dt-head-main:hover .dt-chevron { color: inherit; }
.dt-chevron.is-open { transform: rotate(180deg); }
.dt-tools {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 2px;
}
.dt-btn {
  border: 0;
  background: transparent;
  color: var(--dsw-alias-label-secondary, rgba(128, 128, 128, 0.95));
  font-size: 12px;
  line-height: 18px;
  font-family: inherit;
  height: 28px;
  padding: 0 8px;
  border-radius: var(--dsw-radius-sm, 8px);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  white-space: nowrap;
  transition: background 0.1s ease, color 0.1s ease;
}
.dt-btn:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.12)); color: var(--dsw-alias-label-primary, inherit); }
.dt-btn:active:not(:disabled) { background: var(--dsw-alias-interactive-bg-active, rgba(128, 128, 128, 0.18)); }
.dt-btn:disabled { opacity: 0.4; cursor: not-allowed; background: transparent; color: var(--dsw-alias-label-secondary, rgba(128, 128, 128, 0.95)); }
.dt-btn.is-on {
  color: var(--dsw-alias-label-primary, inherit);
  background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.12));
}
.dt-seg {
  display: inline-grid;
  grid-auto-flow: column;
  grid-auto-columns: 1fr;
  align-items: center;
  gap: 0;
  padding: 2px;
  border-radius: var(--dsw-radius-md, 12px);
  background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.10));
}
.dt-seg-btn {
  height: 24px;
  min-width: 36px;
  padding: 0 8px;
  border-radius: var(--dsw-radius-sm, 8px);
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary, rgba(128, 128, 128, 0.95));
}
.dt-seg-btn:hover:not(.is-on) { background: transparent; color: var(--dsw-alias-label-primary, inherit); }
.dt-seg-btn.is-on {
  background: var(--dsw-alias-bg-layer-1, #fff);
  box-shadow: var(--dsw-elevation-soft, 0 1px 2px rgba(0, 0, 0, 0.08));
  color: var(--dsw-alias-label-primary, inherit);
  font-weight: 500;
}
.dt-body { border-top: 0.5px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.14)); }
.dt-scroll {
  max-height: 30vh;
  overflow-y: auto;
  padding: 8px 12px 10px;
  scrollbar-width: thin;
  overscroll-behavior: contain;
}
.dt-text {
  white-space: pre-wrap;
  word-break: break-word;
  overflow-wrap: anywhere;
  color: var(--dsw-alias-label-secondary, rgba(128, 128, 128, 0.95));
  font-size: var(--dsh-content-font-size-secondary, 13px);
  line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
  margin: 0;
}
.dt-wait {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 2px 0 4px;
  color: var(--dsw-alias-label-tertiary, rgba(128, 128, 128, 0.9));
  font-size: var(--dsh-content-font-size-secondary, 13px);
  line-height: 20px;
}
.dt-dots { display: inline-flex; gap: 4px; align-items: center; }
.dt-dots span {
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: var(--dsw-alias-label-tertiary, rgba(128, 128, 128, 0.9));
  display: inline-block;
  animation: dt-bounce 1.2s ease-in-out infinite;
}
.dt-dots span:nth-child(2) { animation-delay: 0.16s; }
.dt-dots span:nth-child(3) { animation-delay: 0.32s; }
.dt-tail {
  margin: 8px 0 2px;
  font-family: var(--dsw-font-family, inherit);
  font-size: var(--dsh-content-font-size-secondary, 13px);
  line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
  color: var(--dsw-alias-label-secondary, rgba(128, 128, 128, 0.95));
}
.dt-tail-head {
  display: flex;
  align-items: center;
  min-height: calc(24px + var(--dsh-content-font-delta, 0px));
}
.dt-tail-toggle {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: calc(24px + var(--dsh-content-font-delta, 0px));
  max-width: 100%;
  min-width: 0;
  background: transparent;
  border: 0;
  padding: 0;
  margin: 0;
  color: var(--dsw-alias-label-tertiary, rgba(128, 128, 128, 0.85));
  font: inherit;
  text-align: left;
  cursor: pointer;
  border-radius: var(--dsw-radius-sm, 8px);
}
.dt-tail-toggle:hover { color: var(--dsw-alias-label-secondary, rgba(128, 128, 128, 0.95)); }
.dt-tail-toggle:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #4d6bfe));
  outline-offset: 1px;
}
.dt-tail-title {
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.dt-tail-body {
  padding: 4px 0 4px calc(22px + var(--dsh-content-font-delta-secondary, 0px));
}
.dt-tail-tools {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  margin-bottom: 6px;
}
@keyframes dt-ellipsis { 0%, 100% { opacity: 0.25; } 50% { opacity: 1; } }
@keyframes dt-pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.45; } }
@keyframes dt-bounce { 0%, 80%, 100% { transform: translateY(0); opacity: 0.35; } 40% { transform: translateY(-3px); opacity: 1; } }
@media (max-width: 720px) {
  .dt-dock { width: calc(100% - 2 * var(--dsh-composer-side-clearance, 8px)); margin-bottom: 6px; }
  .dt-head { min-height: 40px; padding: 2px 6px 2px 10px; gap: 6px; }
  .dt-head-main { height: 36px; gap: 8px; }
  .dt-title { font-size: var(--dsh-content-font-size-secondary, 14px); }
  .dt-btn { height: 32px; padding: 0 8px; font-size: 13px; }
  .dt-scroll { max-height: 38vh; padding: 8px 12px 10px; }
  .dt-text { line-height: 1.78; }
  .dt-tail-toggle { height: 32px; gap: 8px; }
  .dt-tail-body { padding-left: calc(24px + var(--dsh-content-font-delta-secondary, 0px)); }
}
/* 与进度字幕条（dsh-progress-caption，紧随本卡片之后、同宽同底色）合并成一张卡片：
   思考区在上、步骤/工具状态作为底栏，避免输入框上方叠两条独立卡片。 */
.dt-dock:has(+ .pgc-strip) {
  margin-bottom: -6px;
}
.dt-dock:has(+ .pgc-strip) .dt-card {
  border-bottom-left-radius: 0;
  border-bottom-right-radius: 0;
}
.dt-dock:has(+ .pgc-strip) .dt-card::after {
  border-bottom: 0;
}
.dt-dock + .pgc-strip {
  border-top: 0;
  border-top-left-radius: 0;
  border-top-right-radius: 0;
  border-bottom-left-radius: var(--dsw-radius-lg, 16px);
  border-bottom-right-radius: var(--dsw-radius-lg, 16px);
}
@media (prefers-reduced-motion: reduce) {
  .dt-title.is-running::after, .dt-spark.is-running, .dt-dots span { animation: none; }
}
`;

    /* ------------------------------------------------------------------ *
     * 本机小工具：格式化、持久化、段落切分、翻译缓存
     * ------------------------------------------------------------------ */

    function fmt(template, params) {
      return String(template).replace(/\{(\w+)\}/g, (match, key) => (
        params && Object.prototype.hasOwnProperty.call(params, key) ? String(params[key]) : match
      ));
    }

    function readMode() {
      try { return window.localStorage.getItem(MODE_KEY) === 'raw' ? 'raw' : 'zh'; }
      catch { return 'zh'; }
    }

    function writeMode(mode) {
      try { window.localStorage.setItem(MODE_KEY, mode); } catch { /* ignore */ }
    }

    const modeListeners = new Set();

    /** 全局共享的「中文 / 原文」显示模式（跨 dock、回合尾部卡片同步）。 */
    function useMode() {
      const [mode, setModeState] = useState(readMode);
      useEffect(() => {
        const sync = () => setModeState(readMode());
        modeListeners.add(sync);
        window.addEventListener('storage', sync);
        return () => {
          modeListeners.delete(sync);
          window.removeEventListener('storage', sync);
        };
      }, []);
      const setMode = useCallback((next) => {
        writeMode(next);
        for (const listener of Array.from(modeListeners)) {
          try { listener(); } catch { /* ignore */ }
        }
      }, []);
      return [mode, setMode];
    }

    function loadMap(key) {
      try {
        const raw = JSON.parse(window.localStorage.getItem(key) || '{}');
        return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
      } catch { return {}; }
    }

    function saveMap(key, value) {
      try {
        const keys = Object.keys(value);
        if (keys.length > 400) for (const k of keys.slice(0, keys.length - 400)) delete value[k];
        window.localStorage.setItem(key, JSON.stringify(value));
      } catch { /* ignore */ }
    }

    const startTimes = loadMap(START_KEY);
    const durations = loadMap(DURATION_KEY);
    const runningSeenAt = {};

    /**
     * 提取一块 blocks 里的思考原文（只取与模型思考相关的 reasoning 文本）。
     */
    function reasoningOfBlocks(blocks) {
      if (!Array.isArray(blocks)) return '';
      const parts = [];
      for (const block of blocks) {
        if (!block || block.kind !== 'reasoning') continue;
        if (typeof block.text === 'string' && block.text.trim() !== '') parts.push(block.text);
      }
      return parts.join('\n\n');
    }

    /**
     * 某一轮（turn）的全部思考原文：按 step 汇总已结算节点，再用流式 partial 覆盖正在跑的那一步。
     */
    function reasoningOfTurn(legacy, turn) {
      if (!legacy || typeof turn !== 'number') return '';
      const steps = new Map();
      const nodes = Array.isArray(legacy.nodes) ? legacy.nodes : EMPTY_LIST;
      for (const node of nodes) {
        if (!node) continue;
        // 已结算的 assistant-step 在 legacy.nodes 里是 finalNode：kind 'assistant'，
        // turn / step / blocks 都在节点顶层（不是 data 下）。旧形态 assistant-step 也兼容。
        let data = null;
        if (node.kind === 'assistant' || node.kind === 'assistant-step') {
          data = node.kind === 'assistant-step' && node.data && typeof node.data === 'object' ? node.data : node;
        } else if (Array.isArray(node.blocks) && typeof node.turn === 'number') {
          data = node;
        }
        if (!data || data.turn !== turn) continue;
        const text = reasoningOfBlocks(data.blocks);
        if (!text) continue;
        const step = typeof data.step === 'number' ? data.step : steps.size;
        steps.set(step, steps.has(step) && steps.get(step).length >= text.length ? steps.get(step) : text);
      }
      const partial = legacy.partial;
      if (partial && typeof partial.turn === 'number' && partial.turn === turn) {
        const text = reasoningOfBlocks(partial.blocks);
        if (text) steps.set(typeof partial.step === 'number' ? partial.step : steps.size, text);
      }
      return [...steps.entries()]
        .sort((a, b) => a[0] - b[0])
        .map((entry) => entry[1])
        .join('\n\n');
    }

    /** 历史条目的用时（秒）；拿不到就返回 null。 */
    function durationSecondsOf(sessionId, turn, info, closed, entry) {
      const key = `${sessionId}:${turn}`;
      const entryStart = entry && typeof entry.start === 'number' ? entry.start : undefined;
      const entryEnd = entry && typeof entry.end === 'number' ? entry.end : undefined;
      const start = info && info.start && typeof info.start.time === 'number'
        ? info.start.time
        : (typeof entryStart === 'number' ? entryStart : (typeof startTimes[key] === 'number' ? startTimes[key] : undefined));
      const end = info && info.end && typeof info.end.time === 'number'
        ? info.end.time
        : (typeof entryEnd === 'number' ? entryEnd : undefined);
      if (typeof start === 'number' && typeof end === 'number') return Math.max(1, Math.round(Math.max(0, end - start) / 1000));
      if (typeof start === 'number' && !closed) return Math.max(0, Math.floor((Date.now() - start) / 1000));
      if (typeof durations[key] === 'number') return Math.max(1, Math.round(durations[key] / 1000));
      return null;
    }

    /** 把文本按空行切成段落（保留段落间的原始分隔）。 */
    function splitParagraphs(text) {
      const pieces = String(text).split(/(\n{2,})/);
      const out = [];
      for (let i = 0; i < pieces.length; i += 2) {
        out.push({ text: pieces[i] || '', sep: pieces[i + 1] || '' });
      }
      return out.length ? out : [{ text: String(text), sep: '' }];
    }

    /** 这一段值不值得翻译（已经是中文、代码块、纯符号就跳过）。 */
    function needsTranslation(text) {
      const trimmed = String(text || '').trim();
      if (trimmed.length < 2) return false;
      if (trimmed.startsWith('```')) return false;
      if (!/[A-Za-z]/.test(trimmed)) return false;
      const cjk = (trimmed.match(/[\u4e00-\u9fff]/g) || []).length;
      const letters = (trimmed.match(/[A-Za-z]/g) || []).length;
      if (cjk > letters * 0.8) return false;
      return true;
    }

    /* 翻译缓存：以段落原文为 key。status: 'pending' | 'ok' | 'error' */
    const txCache = new Map();
    const txInflight = new Map();
    const txListeners = new Set();

    function notifyTx() {
      for (const listener of Array.from(txListeners)) {
        try { listener(); } catch { /* ignore */ }
      }
    }

    /* 限制同时发出的翻译请求数，避免历史长文一次性占满浏览器连接 */
    const TX_CONCURRENCY = 3;
    const txQueue = [];
    let txActive = 0;
    function pumpTxQueue() {
      while (txActive < TX_CONCURRENCY && txQueue.length > 0) {
        const job = txQueue.shift();
        txActive += 1;
        Promise.resolve()
          .then(job)
          .catch(() => { /* 每个任务自己处理错误 */ })
          .finally(() => { txActive -= 1; pumpTxQueue(); });
      }
    }

    /* 网关偶尔会掺入杂项文本（如系统提示片段），这类译文直接丢弃并回退显示原文 */
    const SUSPECT_TEXT = /ACP\s*标签|可寻址消息|<\/?acp\b|\[ACP\]/i;

    function acceptTranslation(source, translated) {
      if (typeof translated !== 'string') return '';
      const out = translated.trim();
      if (out === '') return '';
      if (SUSPECT_TEXT.test(out)) return '';
      if (out.length > source.length * 5 + 200) return '';
      return out;
    }

    function ensureTranslation(text, sessionId) {
      if (typeof text !== 'string' || text.trim() === '') return;
      const existing = txCache.get(text);
      if (existing && (existing.status === 'ok' || existing.status === 'pending')) return;
      if (txInflight.has(text)) return;
      txCache.set(text, { status: 'pending' });
      notifyTx();
      const run = () => fetch(`${API}/translate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text, sessionId: sessionId || '' }),
      })
        .then((res) => res.json().catch(() => null).then((data) => ({ res, data })))
        .then(({ res, data }) => {
          const clean = data && data.ok === true ? acceptTranslation(text, data.text) : '';
          if (clean !== '') {
            txCache.set(text, { status: 'ok', text: clean });
          } else {
            txCache.set(text, { status: 'error', error: (data && data.error) || `HTTP ${res && res.status}` });
          }
        })
        .catch((error) => {
          txCache.set(text, { status: 'error', error: String((error && error.message) || error) });
        })
        .finally(() => {
          txInflight.delete(text);
          notifyTx();
        });
      txInflight.set(text, null);
      txQueue.push(() => {
        const task = run();
        txInflight.set(text, task);
        return task;
      });
      pumpTxQueue();
    }

    /** 订阅翻译缓存；enabled 为真时按需触发翻译。 */
    function useTranslation(text, sessionId, enabled) {
      const [, bump] = useReducer((x) => x + 1, 0);
      useEffect(() => {
        const listener = () => bump();
        txListeners.add(listener);
        return () => { txListeners.delete(listener); };
      }, [bump]);
      const want = Boolean(enabled) && needsTranslation(text);
      useEffect(() => {
        if (!want) return;
        ensureTranslation(text, sessionId);
      }, [text, sessionId, want]);
      return want ? txCache.get(text) : undefined;
    }

    /* ------------------------------------------------------------------ *
     * 计时：优先用 timeline 里的 start/end；缺失时退回本机首次观测时间
     * ------------------------------------------------------------------ */

    function useTurnTiming(sessionId, turn, running, closed, info) {
      const [now, setNow] = useState(() => Date.now());
      useEffect(() => {
        if (!running) return undefined;
        const timer = setInterval(() => setNow(Date.now()), 500);
        return () => clearInterval(timer);
      }, [running]);

      if (typeof turn !== 'number') return null;
      const key = `${sessionId}:${turn}`;
      let start = info && info.start && typeof info.start.time === 'number' ? info.start.time : undefined;
      let end = info && info.end && typeof info.end.time === 'number' ? info.end.time : undefined;

      if (running) {
        if (typeof start !== 'number') {
          if (typeof startTimes[key] !== 'number') { startTimes[key] = now; saveMap(START_KEY, startTimes); }
          start = startTimes[key];
        }
        runningSeenAt[key] = now;
      } else if (closed && typeof end !== 'number' && typeof start === 'number') {
        end = typeof runningSeenAt[key] === 'number' ? runningSeenAt[key] : now;
      }

      let ms = null;
      if (typeof start === 'number') {
        if (typeof end === 'number') ms = Math.max(0, end - start);
        else if (running) ms = Math.max(0, now - start);
      }
      if (closed && ms !== null && durations[key] !== ms) {
        durations[key] = ms;
        saveMap(DURATION_KEY, durations);
      }
      if (ms === null && typeof durations[key] === 'number') ms = durations[key];
      return ms;
    }

    /* ------------------------------------------------------------------ *
     * 组件
     * ------------------------------------------------------------------ */

    /* DSH 原生「思考」图标（IconThinkOutlineRegular）：两个交叠环 + 中心点 */
    function ThinkIcon({ running }) {
      return h(
        'svg',
        {
          className: `dt-spark${running ? ' is-running' : ''}`,
          width: 16,
          height: 16,
          viewBox: '0 0 16 16',
          fill: 'none',
          'aria-hidden': true,
        },
        h('path', {
          d: 'M10.2854 5.71481C12.9673 8.39663 14.1182 11.5938 12.8562 12.8559C11.5942 14.1179 8.39706 12.9669 5.71518 10.2851C3.03333 7.60323 1.88236 4.40608 3.14441 3.14403C4.40644 1.882 7.6036 3.03297 10.2854 5.71481Z',
          stroke: 'currentColor',
          strokeWidth: 1,
        }),
        h('path', {
          d: 'M10.2854 10.2851C7.6036 12.9669 4.40644 14.1179 3.14441 12.8559C1.88236 11.5938 3.03333 8.39663 5.71518 5.71481C8.39706 3.03297 11.5942 1.882 12.8562 3.14403C14.1182 4.40608 12.9673 7.60323 10.2854 10.2851Z',
          stroke: 'currentColor',
          strokeWidth: 1,
        }),
        h('path', {
          d: 'M8.86291 8.0002C8.86291 8.47549 8.47762 8.86087 8.00224 8.86087C7.52694 8.86087 7.1416 8.47549 7.1416 8.0002C7.1416 7.52485 7.52694 7.13953 8.00224 7.13953C8.47762 7.13953 8.86291 7.52485 8.86291 8.0002Z',
          fill: 'currentColor',
        }),
      );
    }

    function ChevronIcon({ open }) {
      return h(
        'svg',
        {
          className: `dt-chevron${open ? ' is-open' : ''}`,
          width: 14,
          height: 14,
          viewBox: '0 0 16 16',
          fill: 'none',
          'aria-hidden': true,
        },
        h('path', {
          d: 'M4.25 6.25L8 10l3.75-3.75',
          stroke: 'currentColor',
          strokeWidth: 1.2,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        }),
      );
    }

    /**
     * 单个段落：要翻译时在「稳定后」请求翻译，译文到达且仍对应当前文本才替换显示。
     */
    function Paragraph(props) {
      const { text, sep, sessionId, translate: wantTranslate, delay, t } = props;
      const [stableText, setStableText] = useState(text);

      useEffect(() => {
        if (!delay) {
          if (stableText !== text) setStableText(text);
          return undefined;
        }
        if (stableText === text) return undefined;
        const timer = setTimeout(() => setStableText(text), delay);
        return () => clearTimeout(timer);
      }, [text, delay, stableText]);

      const target = delay ? stableText : text;
      const current = target === text;
      const entry = useTranslation(target, sessionId, Boolean(wantTranslate) && current);
      const ok = current && entry && entry.status === 'ok';
      const isError = current && entry && entry.status === 'error';
      return h(
        Fragment,
        null,
        h('span', { title: isError ? t('translateError') : undefined }, ok ? entry.text : text),
        h('span', null, sep),
      );
    }

    /**
     * 思考正文：中文模式下逐段翻译；运行中最后一段有 1.1s 防抖，避免每个 token 都发请求。
     */
    function TranslatedText(props) {
      const { text, sessionId, mode, translateAll, t } = props;
      const parts = useMemo(() => splitParagraphs(text), [text]);
      if (mode === 'raw') return h('div', { className: 'dt-text' }, text);
      return h(
        'div',
        { className: 'dt-text' },
        parts.map((part, index) => {
          const isLast = index === parts.length - 1;
          const trailing = isLast && !translateAll;
          return h(Paragraph, {
            key: index,
            text: part.text,
            sep: part.sep,
            sessionId,
            translate: true,
            delay: trailing ? TRAILING_DELAY_MS : 0,
            t,
          });
        }),
      );
    }

    function turnNumberOf(turn) {
      if (typeof turn === 'number') return turn;
      if (turn && typeof turn.turn === 'number') return turn.turn;
      return null;
    }

    /** 当前最新回合号（优先 timeline.turnOrder，其次流式 partial）。 */
    function latestTurnOf(legacy, timeline) {
      if (timeline && Array.isArray(timeline.turnOrder) && timeline.turnOrder.length > 0) {
        return timeline.turnOrder[timeline.turnOrder.length - 1];
      }
      const partial = legacy && legacy.partial;
      return partial && typeof partial.turn === 'number' ? partial.turn : null;
    }

    function turnInfoOf(timeline, turn) {
      return turn !== null && timeline && timeline.turns && typeof timeline.turns.get === 'function'
        ? timeline.turns.get(turn)
        : undefined;
    }

    /** 该回合是否已结束（timeline 的 closed 标记或 legacy.turnEnds 命中）。 */
    function isTurnClosed(legacy, turn, info) {
      if (turn === null) return false;
      if (info && info.status === 'closed') return true;
      return Boolean(
        legacy && legacy.turnEnds && typeof legacy.turnEnds.has === 'function' && legacy.turnEnds.has(turn),
      );
    }

    /**
     * 输入框上方的实时思考卡片：只在某个回合正在运行（未结束）时显示，
     * 回合结束即卸载（之后由回合尾部的「已深度思考」回顾）。头部只保留展开/收起，
     * 不再放会随状态增减宽度的翻译状态/翻页/历史按钮，避免视觉跳动。
     */
    function DockLive(props) {
      const t = props.t || translate;
      const sessionId = typeof props.sessionId === 'string' ? props.sessionId : '';
      const useChat = props.useChat;

      const state = useChat((snapshot) => snapshot);
      const legacy = state && state.legacy;
      const timeline = state && state.timeline;
      const latestTurn = useMemo(() => latestTurnOf(legacy, timeline), [timeline, legacy]);
      const latestInfo = turnInfoOf(timeline, latestTurn);
      const latestClosed = latestTurn !== null && isTurnClosed(legacy, latestTurn, latestInfo);
      const running = latestTurn !== null && !latestClosed;

      const reasoning = useMemo(() => reasoningOfTurn(legacy, latestTurn), [legacy, latestTurn]);
      const [mode] = useMode();
      const [collapsed, setCollapsed] = useState(false);
      const scrollRef = useRef(null);
      const followRef = useRef(true);
      const ms = useTurnTiming(sessionId, latestTurn, running, latestClosed, latestInfo);

      /* 流式文本到达 / 译文替换时贴底跟随（用户上滚后不抢） */
      useEffect(() => {
        if (!running || collapsed) return undefined;
        const el = scrollRef.current;
        if (!el) return undefined;
        if (followRef.current) el.scrollTop = el.scrollHeight;
        if (typeof ResizeObserver !== 'function') return undefined;
        const stick = () => { if (followRef.current) el.scrollTop = el.scrollHeight; };
        const ro = new ResizeObserver(stick);
        const watch = () => {
          ro.disconnect();
          for (const child of Array.from(el.children)) ro.observe(child);
        };
        watch();
        let mo;
        if (typeof MutationObserver === 'function') {
          mo = new MutationObserver(watch);
          mo.observe(el, { childList: true });
        }
        return () => {
          ro.disconnect();
          if (mo) mo.disconnect();
        };
      }, [running, collapsed, reasoning, mode]);

      /* 新一轮开始：恢复默认展开并贴底 */
      useEffect(() => {
        if (!running) { setCollapsed(false); followRef.current = true; }
      }, [running, latestTurn]);

      const onScroll = useCallback(() => {
        const el = scrollRef.current;
        if (!el) return;
        followRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 36;
      }, []);

      if (!running) return null;

      const secs = ms !== null ? Math.max(0, Math.floor(ms / 1000)) : null;
      const title = secs === null ? t('thinkingRunning') : fmt(t('thinkingRunningFor'), { s: secs });
      const open = !collapsed;
      const waiting = reasoning.trim() === '';

      return h(
        'div',
        { className: 'dt-dock', 'data-plugin': 'dsh-deep-think' },
        h(
          'div',
          { className: 'dt-card', 'data-state': 'running', 'data-turn': latestTurn },
          h(
            'div',
            { className: 'dt-head' },
            h(
              'button',
              {
                type: 'button',
                className: 'dt-head-main',
                'aria-expanded': open,
                title: open ? t('collapseAria') : t('expandAria'),
                onClick: () => setCollapsed((value) => !value),
              },
              h(ThinkIcon, { running }),
              h('span', { className: 'dt-title is-running', title }, title),
              h(ChevronIcon, { open }),
            ),
          ),
          open
            ? h(
                'div',
                { className: 'dt-body' },
                h(
                  'div',
                  { className: 'dt-scroll', ref: scrollRef, onScroll },
                  waiting
                    ? h(
                        'div',
                        { className: 'dt-wait' },
                        h('span', { className: 'dt-dots' }, h('span'), h('span'), h('span')),
                        h('span', null, t('thinkingWaiting')),
                      )
                    : h(TranslatedText, {
                        text: reasoning,
                        sessionId,
                        mode,
                        translateAll: false,
                        t,
                      }),
                ),
              )
            : null,
        ),
      );
    }

    /**
     * 回合尾部的思考回顾（挂在 conversation.chat.turnTail，每个已结束回合一份）：
     * 一行「已深度思考（用时 N 秒）」，点击展开该回合的思考过程（可切中文/原文）。
     * 思考原文优先取界面快照，快照没有（历史窗口裁剪等）时从宿主 /history 取落盘记录。
     */
    function TailLive(props) {
      const t = props.t || translate;
      const sessionId = typeof props.sessionId === 'string' ? props.sessionId : '';
      const turnNo = turnNumberOf(props.turn);
      const useChat = props.useChat;

      const legacy = useChat((snapshot) => snapshot && snapshot.legacy);
      const timeline = useChat((snapshot) => snapshot && snapshot.timeline);
      const localText = useMemo(() => reasoningOfTurn(legacy, turnNo), [legacy, turnNo]);
      const info = turnInfoOf(timeline, turnNo);
      const closed = turnNo !== null && (!info || isTurnClosed(legacy, turnNo, info));
      const [hostEntry, setHostEntry] = useState(null);
      const needHost = turnNo !== null && closed && localText.trim() === '';

      useEffect(() => {
        if (!needHost || !sessionId) { setHostEntry(null); return undefined; }
        let cancelled = false;
        fetch(`${API}/history?session=${encodeURIComponent(sessionId)}`)
          .then((response) => response.json())
          .then((data) => {
            if (cancelled) return;
            const found = data && data.ok && Array.isArray(data.turns)
              ? data.turns.find((item) => item && item.turn === turnNo)
              : null;
            setHostEntry(found && typeof found.text === 'string' && found.text.trim() !== '' ? found : null);
          })
          .catch(() => {});
        return () => { cancelled = true; };
      }, [needHost, sessionId, turnNo]);

      const reasoning = localText.trim() !== '' ? localText : (hostEntry ? hostEntry.text : '');
      const ms = useTurnTiming(sessionId, turnNo, false, closed, info);
      const [mode, setMode] = useMode();
      const [open, setOpen] = useState(false);

      if (turnNo === null || !closed || reasoning.trim() === '') return null;

      const secs = ms !== null
        ? Math.max(1, Math.round(ms / 1000))
        : durationSecondsOf(sessionId, turnNo, info, true, hostEntry || undefined);
      const title = secs === null ? t('thinkingDone') : fmt(t('thinkingDoneFor'), { s: secs });

      return h(
        'div',
        { className: 'dt-tail', 'data-plugin': 'dsh-deep-think', 'data-turn': turnNo },
        h(
          'div',
          { className: 'dt-tail-head' },
          h(
            'button',
            {
              type: 'button',
              className: 'dt-tail-toggle',
              'aria-expanded': open,
              title: open ? t('collapseAria') : t('expandAria'),
              onClick: () => setOpen((value) => !value),
            },
            h(ThinkIcon, { running: false }),
            h('span', { className: 'dt-tail-title' }, title),
            h(ChevronIcon, { open }),
          ),
        ),
        open
          ? h(
              'div',
              { className: 'dt-tail-body' },
              h(
                'div',
                { className: 'dt-tail-tools' },
                h(
                  'div',
                  { className: 'dt-seg', role: 'group', 'aria-label': t('modeAria') },
                  h(
                    'button',
                    {
                      type: 'button',
                      className: `dt-btn dt-seg-btn${mode === 'zh' ? ' is-on' : ''}`,
                      title: t('modeAria'),
                      'aria-label': t('modeZh'),
                      'aria-pressed': mode === 'zh',
                      onClick: () => setMode('zh'),
                    },
                    t('modeZh'),
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: `dt-btn dt-seg-btn${mode === 'raw' ? ' is-on' : ''}`,
                      title: t('modeAria'),
                      'aria-label': t('modeRaw'),
                      'aria-pressed': mode === 'raw',
                      onClick: () => setMode('raw'),
                    },
                    t('modeRaw'),
                  ),
                ),
              ),
              h(TranslatedText, { text: reasoning, sessionId, mode, translateAll: true, t }),
            )
          : null,
      );
    }

    /** 只有聊天快照在时才挂 live 组件（保持 hook 调用无条件）。 */
    function DeepThinkDock(props) {
      return props.useChat ? h(DockLive, props) : null;
    }

    function DeepThinkTail(props) {
      return props.useChat ? h(TailLive, props) : null;
    }

    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, DICT), 'dsh-deep-think: locale dictionaries');
      translate = ctx.locale.bind(NS);

      ctx.effect(() => {
        const tag = document.createElement('style');
        tag.setAttribute('data-plugin', ENTRY_ID);
        tag.textContent = CSS;
        document.head.appendChild(tag);
        return () => tag.remove();
      }, 'dsh-deep-think: stylesheet');

      ctx.slots.inject(SLOT, () => ctx.slots.register({
        name: SLOT,
        id: ENTRY_ID,
        order: ORDER,
        locale: NS,
        inject: (sessionId) => ({ sessionId }),
      }, DeepThinkDock));

      /* 回合尾部：每轮结束后保留「已深度思考（用时 N 秒）」+ 可展开思考内容 */
      ctx.slots.inject(TURN_SLOT, () => ctx.slots.register({
        name: TURN_SLOT,
        id: `${ENTRY_ID}:turn`,
        order: TURN_ORDER,
        locale: NS,
        inject: (sessionId) => ({ sessionId }),
      }, DeepThinkTail));
    }

    /* 零依赖测试钩子：仅在测试环境预先设置 globalThis.__DSH_DEEP_THINK_TEST__ 时暴露内部函数，
       生产环境（DSH 浏览器）下不会挂任何全局对象。 */
    const testHook = typeof globalThis !== 'undefined' ? globalThis.__DSH_DEEP_THINK_TEST__ : undefined;
    if (testHook && typeof testHook === 'object') {
      testHook.internals = {
        DICT, CSS, API, ORDER, TURN_ORDER, TRAILING_DELAY_MS, EMPTY_LIST,
        fmt, readMode, writeMode,
        reasoningOfBlocks, reasoningOfTurn, durationSecondsOf,
        splitParagraphs, needsTranslation, acceptTranslation,
        turnNumberOf, latestTurnOf, turnInfoOf, isTurnClosed,
      };
      testHook.components = { DockLive, TailLive, DeepThinkDock, DeepThinkTail, Paragraph, TranslatedText, ThinkIcon, ChevronIcon };
      testHook.apply = apply;
    }

    return {
      inject: ['slots', 'locale'],
      apply,
    };
  },
});
