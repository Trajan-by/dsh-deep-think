import test from 'node:test';
import assert from 'node:assert/strict';

import {
  loadClient,
  findNodes,
  textOf,
  hasClass,
  waitFor,
} from './helpers.mjs';

const NS = 'dshDeepThink';
const MODE_KEY = 'dsh-deep-think:mode';
const API = '/deep-think/api';

function makeCtx() {
  const record = {
    effectLabels: [],
    disposers: [],
    locale: null,
    binds: [],
    injections: [],
    registrations: [],
  };
  const ctx = {
    effect(fn, label) {
      record.effectLabels.push(label);
      const disposer = fn();
      if (typeof disposer === 'function') record.disposers.push(disposer);
      return disposer;
    },
    locale: {
      register(ns, dict) { record.locale = { ns, dict }; return () => {}; },
      bind(ns) { record.binds.push(ns); return (key) => key; },
    },
    slots: {
      inject(name, callback) { record.injections.push(name); return callback(); },
      register(def, component) { record.registrations.push({ def, component }); return () => {}; },
    },
  };
  return { ctx, record };
}

function translator(dict) {
  return (key) => (dict && dict[key] !== undefined ? dict[key] : key);
}

function openSnapshot({ reasoning = 'Let me inspect the repository files first.', sessionId = 's1', startTime = Date.now() - 3000 } = {}) {
  return {
    legacy: {
      nodes: [
        {
          kind: 'assistant',
          turn: 1,
          step: 0,
          blocks: [{ kind: 'reasoning', text: reasoning }, { kind: 'text', text: 'ignored' }],
        },
      ],
      turnEnds: new Set(),
      partial: null,
    },
    timeline: {
      turnOrder: [1],
      turns: new Map([[1, { turn: 1, status: 'open', start: { time: startTime }, end: null }]]),
    },
  };
}

function closedSnapshot({ reasoning = 'Let me inspect the repository files first.', start = 1_000_000, end = 1_002_000 } = {}) {
  return {
    legacy: {
      nodes: [
        {
          kind: 'assistant',
          turn: 1,
          step: 0,
          blocks: [{ kind: 'reasoning', text: reasoning }],
        },
      ],
      turnEnds: new Set([1]),
      partial: null,
    },
    timeline: {
      turnOrder: [1],
      turns: new Map([[1, { turn: 1, status: 'closed', start: { time: start }, end: { time: end } }]]),
    },
  };
}

function useChatOf(snapshot) {
  return (selector) => selector(snapshot);
}

/* ------------------------------------------------------------------ *
 * 模块注册与 apply
 * ------------------------------------------------------------------ */

test('client module registers id dsh-deep-think and exposes react slot plugin', () => {
  const client = loadClient();
  assert.equal(client.definition.id, 'dsh-deep-think');
  assert.deepEqual(Array.from(client.mod.inject), ['slots', 'locale']);
  assert.equal(typeof client.apply, 'function');
  assert.equal(client.internals.ORDER, 15);
  assert.equal(client.internals.TURN_ORDER, 35);
  assert.equal(client.internals.TRAILING_DELAY_MS, 800);
});

test('apply registers locale, stylesheet and both slots', () => {
  const client = loadClient();
  const { ctx, record } = makeCtx();
  client.apply(ctx);

  assert.equal(record.locale.ns, NS);
  assert.deepEqual(Object.keys(record.locale.dict).sort(), ['en', 'zh']);
  const zhKeys = Object.keys(record.locale.dict.zh).sort();
  const enKeys = Object.keys(record.locale.dict.en).sort();
  assert.deepEqual(zhKeys, enKeys);
  for (const key of ['thinkingRunning', 'thinkingRunningFor', 'thinkingDone', 'thinkingDoneFor', 'thinkingWaiting', 'modeZh', 'modeRaw', 'modeAria', 'expandAria', 'collapseAria', 'translateError']) {
    assert.ok(zhKeys.includes(key), `missing zh key: ${key}`);
  }
  assert.deepEqual(record.binds, [NS]);

  assert.equal(client.createdStyles.length, 1);
  const style = client.createdStyles[0];
  assert.equal(style.tagName, 'style');
  assert.equal(style.attrs['data-plugin'], 'dsh-deep-think');
  assert.equal(style.textContent, client.internals.CSS);
  assert.ok(client.headChildren.includes(style));
  assert.deepEqual(record.effectLabels, [
    'dsh-deep-think: locale dictionaries',
    'dsh-deep-think: stylesheet',
  ]);

  // Disposing effects removes the injected stylesheet
  for (const dispose of record.disposers) dispose();
  assert.equal(client.headChildren.includes(style), false);

  assert.deepEqual(record.injections, ['conversation.input.dock', 'conversation.chat.turnTail']);
  assert.equal(record.registrations.length, 2);
  const dock = record.registrations[0];
  const dockDef = { ...dock.def };
  delete dockDef.inject;
  assert.deepEqual(dockDef, {
    name: 'conversation.input.dock',
    id: 'dsh-deep-think',
    order: 15,
    locale: NS,
  });
  assert.equal(dock.def.inject('session-x').sessionId, 'session-x');
  assert.equal(dock.component, client.components.DeepThinkDock);

  const tail = record.registrations[1];
  assert.equal(tail.def.name, 'conversation.chat.turnTail');
  assert.equal(tail.def.id, 'dsh-deep-think:turn');
  assert.equal(tail.def.order, 35);
  assert.equal(tail.def.locale, NS);
  assert.equal(tail.def.inject('session-y').sessionId, 'session-y');
  assert.equal(tail.component, client.components.DeepThinkTail);
});

/* ------------------------------------------------------------------ *
 * CSS 契约（DSH 原生风格、窄屏、合并进度条、清理）
 * ------------------------------------------------------------------ */

test('CSS is scoped, DSH-themed, mobile-ready and uses :has merge with progress strip', () => {
  const { internals } = loadClient();
  const css = internals.CSS;
  assert.ok(css.includes('--dsw-specific-menu'));
  assert.ok(css.includes('--dsw-alias-label-primary'));
  assert.ok(css.includes('--dsw-alias-border-l1'));
  assert.ok(css.includes('.dt-dock'));
  assert.ok(css.includes('.dt-tail'));
  assert.ok(css.includes('.dt-dock:has(+ .pgc-strip)'));
  assert.ok(css.includes('max-height: 30vh'));
  assert.ok(css.includes('@media (max-width: 720px)'));
  assert.ok(css.includes('@media (prefers-reduced-motion: reduce)'));
  assert.equal(css.includes('.dt-history'), false, 'history popover was removed');
  assert.equal(css.includes('.dt-summary'), false, 'summary UI was removed');
  assert.equal(css.includes('.dt-progress'), false, 'summary progress UI was removed');
  assert.equal(css.includes('z-index: 40'), false, 'no floating history layer anymore');
  assert.equal(css.includes('url('), false, 'no external assets in CSS');
  assert.equal((css.match(/\{/g) || []).length, (css.match(/\}/g) || []).length, 'balanced braces');
});

/* ------------------------------------------------------------------ *
 * 纯函数
 * ------------------------------------------------------------------ */

test('fmt substitutes known params and leaves unknown placeholders', () => {
  const { internals } = loadClient();
  assert.equal(internals.fmt('用时 {s} 秒', { s: 5 }), '用时 5 秒');
  assert.equal(internals.fmt('a {b} c {d}', { b: 'B' }), 'a B c {d}');
  assert.equal(internals.fmt('a {b}'), 'a {b}');
  assert.equal(internals.fmt('no placeholders', { a: 1 }), 'no placeholders');
});

test('mode persists to safe localStorage and defaults to zh', () => {
  const client1 = loadClient();
  assert.equal(client1.internals.readMode(), 'zh');
  client1.internals.writeMode('raw');
  assert.equal(client1.storage.get(MODE_KEY), 'raw');
  assert.equal(client1.internals.readMode(), 'raw');
  client1.internals.writeMode('anything-else');
  assert.equal(client1.internals.readMode(), 'zh');

  const stored = loadClient({ storage: { [MODE_KEY]: 'raw' } });
  assert.equal(stored.internals.readMode(), 'raw');

  const denied = loadClient({ localStorageThrows: true });
  assert.equal(denied.internals.readMode(), 'zh');
  assert.doesNotThrow(() => denied.internals.writeMode('raw'));
});

test('reasoningOfBlocks extracts only non-empty reasoning blocks', () => {
  const { internals } = loadClient();
  assert.equal(internals.reasoningOfBlocks(null), '');
  assert.equal(internals.reasoningOfBlocks([]), '');
  assert.equal(internals.reasoningOfBlocks([
    { kind: 'text', text: 'answer' },
    { kind: 'reasoning', text: '思考一' },
    { kind: 'reasoning', text: '   ' },
    { kind: 'reasoning', text: '思考二' },
  ]), '思考一\n\n思考二');
});

test('reasoningOfTurn supports settled assistant nodes, legacy step nodes and partial override', () => {
  const { internals } = loadClient();
  const legacy = {
    nodes: [
      // finalNode 形态：kind 'assistant'，turn/step/blocks 在顶层
      { kind: 'assistant', turn: 1, step: 1, blocks: [{ kind: 'reasoning', text: 'step1' }] },
      // 旧形态：assistant-step，数据在 data 下
      { kind: 'assistant-step', data: { turn: 1, step: 0, blocks: [{ kind: 'reasoning', text: 'step0' }] } },
      // 通用形态：任意带 blocks + turn 的节点
      { kind: 'other', turn: 1, step: 2, blocks: [{ kind: 'reasoning', text: 'step2' }] },
      // 其他回合与非 reasoning 节点忽略
      { kind: 'assistant', turn: 2, step: 0, blocks: [{ kind: 'reasoning', text: 'other turn' }] },
      { kind: 'assistant', turn: 1, step: 3, blocks: [{ kind: 'text', text: 'no reasoning' }] },
    ],
    partial: { turn: 1, step: 2, blocks: [{ kind: 'reasoning', text: 'step2 streaming' }] },
  };
  assert.equal(internals.reasoningOfTurn(legacy, 1), 'step0\n\nstep1\n\nstep2 streaming');
  assert.equal(internals.reasoningOfTurn(legacy, 2), 'other turn');
  assert.equal(internals.reasoningOfTurn(legacy, 9), '');
  assert.equal(internals.reasoningOfTurn(null, 1), '');
  assert.equal(internals.reasoningOfTurn(legacy, '1'), '');
});

test('durationSecondsOf prefers timeline info, then entry, and clamps values', () => {
  const { internals } = loadClient();
  assert.equal(internals.durationSecondsOf('s1', 1, { start: { time: 10_000 }, end: { time: 15_000 } }, true), 5);
  assert.equal(internals.durationSecondsOf('s1', 1, { start: { time: 10_000 }, end: { time: 10_500 } }, true), 1);
  assert.equal(internals.durationSecondsOf('s1', 1, undefined, true, { start: 2_000, end: 5_000 }), 3);
  assert.equal(internals.durationSecondsOf('s1', 1, undefined, true, { start: 2_000, end: 1_000 }), 1);
  assert.equal(internals.durationSecondsOf('s1', 1, undefined, true, {}), null);
  const running = internals.durationSecondsOf('s1', 1, { start: { time: Date.now() - 4_200 } }, false);
  assert.ok(running >= 4);
});

test('splitParagraphs keeps blank-line separators and text exactly', () => {
  const { internals } = loadClient();
  const plain = (value) => JSON.parse(JSON.stringify(value));
  assert.deepEqual(plain(internals.splitParagraphs('a\n\nb\n\n\nc')), [
    { text: 'a', sep: '\n\n' },
    { text: 'b', sep: '\n\n\n' },
    { text: 'c', sep: '' },
  ]);
  assert.deepEqual(plain(internals.splitParagraphs('single')), [{ text: 'single', sep: '' }]);
  assert.deepEqual(plain(internals.splitParagraphs('')), [{ text: '', sep: '' }]);
});

test('needsTranslation skips Chinese, code fences, short and symbol-only blocks', () => {
  const { internals } = loadClient();
  assert.equal(internals.needsTranslation('Hello world'), true);
  assert.equal(internals.needsTranslation('中文 with English'), true);
  assert.equal(internals.needsTranslation('中文中文 with very long english sentence'), true);
  assert.equal(internals.needsTranslation('这是一段纯中文'), false);
  assert.equal(internals.needsTranslation('```js\nconst a = 1\n```'), false);
  assert.equal(internals.needsTranslation('a'), false);
  assert.equal(internals.needsTranslation('!!'), false);
  assert.equal(internals.needsTranslation(''), false);
  assert.equal(internals.needsTranslation(null), false);
});

test('acceptTranslation rejects empty, leaked and oversized translations', () => {
  const { internals } = loadClient();
  assert.equal(internals.acceptTranslation('Hello world', '  你好世界  '), '你好世界');
  assert.equal(internals.acceptTranslation('Hello', ''), '');
  assert.equal(internals.acceptTranslation('Hello', null), '');
  assert.equal(internals.acceptTranslation('Hello', 'ACP 标签 泄漏'), '');
  assert.equal(internals.acceptTranslation('Hello', '包含可寻址消息'), '');
  assert.equal(internals.acceptTranslation('Hello', '<acp> 内容'), '');
  assert.equal(internals.acceptTranslation('Hello', '[ACP] 内容'), '');
  assert.equal(internals.acceptTranslation('short', 'x'.repeat(500)), '');
});

test('turn helpers handle number/object turns, timeline order and closed detection', () => {
  const { internals } = loadClient();
  assert.equal(internals.turnNumberOf(5), 5);
  assert.equal(internals.turnNumberOf({ turn: 7 }), 7);
  assert.equal(internals.turnNumberOf({}), null);
  assert.equal(internals.turnNumberOf(null), null);

  const timeline = { turnOrder: [1, 3, 2], turns: new Map([[2, { status: 'open' }]]) };
  assert.equal(internals.latestTurnOf({ partial: { turn: 9 } }, timeline), 2);
  assert.equal(internals.latestTurnOf({ partial: { turn: 9 } }, { turnOrder: [] }), 9);
  assert.equal(internals.latestTurnOf({}, null), null);

  assert.deepEqual(internals.turnInfoOf(timeline, 2), { status: 'open' });
  assert.equal(internals.turnInfoOf(timeline, 4), undefined);
  assert.equal(internals.turnInfoOf(null, 2), undefined);
  assert.equal(internals.turnInfoOf(timeline, null), undefined);

  assert.equal(internals.isTurnClosed({ turnEnds: new Set([2]) }, 2, undefined), true);
  assert.equal(internals.isTurnClosed({ turnEnds: new Set() }, 2, { status: 'closed' }), true);
  assert.equal(internals.isTurnClosed({ turnEnds: new Set() }, 2, { status: 'open' }), false);
  assert.equal(internals.isTurnClosed(null, 2, null), false);
  assert.equal(internals.isTurnClosed({ turnEnds: new Set([2]) }, null, undefined), false);
});

/* ------------------------------------------------------------------ *
 * 组件：DockLive（运行中卡片）
 * ------------------------------------------------------------------ */

test('DeepThinkDock/DeepThinkTail render nothing without chat snapshot', () => {
  const client = loadClient();
  const react = client.react;
  assert.equal(react.mount(client.components.DeepThinkDock, {}), null);
  assert.equal(react.mount(client.components.DeepThinkTail, {}), null);
});

test('DockLive shows running card with timer, reasoning text and expanded body', () => {
  const client = loadClient();
  const react = client.react;
  const t = translator(client.internals.DICT.zh);
  const snapshot = openSnapshot();
  const tree = react.mount(client.components.DockLive, {
    useChat: useChatOf(snapshot),
    sessionId: 's1',
    t,
  });
  assert.ok(hasClass(tree, 'dt-dock'));
  assert.ok(hasClass(tree, 'dt-card'));
  assert.ok(hasClass(tree, 'dt-body'));
  const card = findNodes(tree, (n) => n.props?.className === 'dt-card')[0];
  assert.equal(card.props['data-state'], 'running');
  assert.equal(card.props['data-turn'], 1);
  const title = findNodes(tree, (n) => typeof n.props?.className === 'string' && n.props.className.split(/\s+/).includes('dt-title'))[0];
  assert.ok(String(title.children).startsWith('深度求索中，用时 '));
  assert.ok(String(title.children).endsWith(' 秒'));
  assert.ok(textOf(tree).includes('Let me inspect the repository files first.'));
  const head = findNodes(tree, (n) => n.props?.className === 'dt-head-main')[0];
  assert.equal(head.props['aria-expanded'], true);

  // 点击头部收起正文
  head.props.onClick();
  const collapsed = react.rerender(client.components.DockLive, {
    useChat: useChatOf(snapshot),
    sessionId: 's1',
    t,
  });
  assert.equal(hasClass(collapsed, 'dt-body'), false);
});

test('DockLive waits gracefully when no reasoning text has arrived yet', () => {
  const client = loadClient();
  const react = client.react;
  const t = translator(client.internals.DICT.zh);
  const snapshot = openSnapshot({ reasoning: '' });
  const tree = react.mount(client.components.DockLive, {
    useChat: useChatOf(snapshot),
    sessionId: 's1',
    t,
  });
  assert.ok(hasClass(tree, 'dt-wait'));
  assert.ok(textOf(tree).includes('正在思考'));
  assert.equal(hasClass(tree, 'dt-body'), true);
});

test('DockLive falls back to streaming partial when timeline is unavailable', () => {
  const client = loadClient();
  const react = client.react;
  const t = translator(client.internals.DICT.zh);
  const snapshot = {
    legacy: {
      nodes: [],
      turnEnds: new Set(),
      partial: { turn: 4, step: 2, blocks: [{ kind: 'reasoning', text: 'Partial thinking content' }] },
    },
    timeline: null,
  };
  const tree = react.mount(client.components.DockLive, {
    useChat: useChatOf(snapshot),
    sessionId: 's1',
    t,
  });
  assert.ok(hasClass(tree, 'dt-dock'));
  assert.ok(textOf(tree).includes('Partial thinking content'));
});

test('DockLive closes (renders null) once the running turn has ended', () => {
  const client = loadClient();
  const react = client.react;
  const t = translator(client.internals.DICT.zh);

  const closedByTimeline = react.mount(client.components.DockLive, {
    useChat: useChatOf(closedSnapshot()),
    sessionId: 's1',
    t,
  });
  assert.equal(closedByTimeline, null);

  const closedByEnds = {
    legacy: closedSnapshot().legacy,
    timeline: { turnOrder: [1], turns: new Map([[1, { turn: 1, status: 'open' }]]) },
  };
  const closedByLegacy = react.mount(client.components.DockLive, {
    useChat: useChatOf(closedByEnds),
    sessionId: 's1',
    t,
  });
  assert.equal(closedByLegacy, null);
});

test('DockLive respects persisted raw mode (no paragraph translation wrappers)', () => {
  const client = loadClient({ storage: { [MODE_KEY]: 'raw' } });
  const react = client.react;
  const t = translator(client.internals.DICT.zh);
  const tree = react.mount(client.components.DockLive, {
    useChat: useChatOf(openSnapshot()),
    sessionId: 's1',
    t,
  });
  const textNode = findNodes(tree, (n) => n.props?.className === 'dt-text')[0];
  assert.equal(textNode.children, 'Let me inspect the repository files first.');
});

/* ------------------------------------------------------------------ *
 * 组件：TailLive（回合尾部回顾）
 * ------------------------------------------------------------------ */

test('DeepThinkTail only renders for closed turns with reasoning and shows duration', () => {
  const client = loadClient();
  const react = client.react;
  const t = translator(client.internals.DICT.zh);

  const openTree = react.mount(client.components.DeepThinkTail, {
    useChat: useChatOf(openSnapshot()),
    turn: 1,
    sessionId: 's1',
    t,
  });
  assert.equal(openTree, null);

  const closedTree = react.mount(client.components.DeepThinkTail, {
    useChat: useChatOf(closedSnapshot()),
    turn: 1,
    sessionId: 's1',
    t,
  });
  assert.ok(hasClass(closedTree, 'dt-tail'));
  assert.equal(findNodes(closedTree, (n) => n.props?.className === 'dt-tail')[0].props['data-turn'], 1);
  assert.equal(findNodes(closedTree, (n) => n.props?.className === 'dt-tail-title')[0].children, '已深度思考（用时 2 秒）');
  assert.equal(hasClass(closedTree, 'dt-tail-body'), false);
  assert.equal(hasClass(closedTree, 'dt-seg'), false);
});

test('TailLive renders nothing when the closed turn has no reasoning', () => {
  const client = loadClient();
  const react = client.react;
  const t = translator(client.internals.DICT.zh);
  const snapshot = closedSnapshot({ reasoning: '' });
  const tree = react.mount(client.components.TailLive, {
    useChat: useChatOf(snapshot),
    turn: 1,
    sessionId: 's1',
    t,
  });
  assert.equal(tree, null);
});

test('TailLive accepts object turn props and translations from DICT.en', () => {
  const client = loadClient();
  const react = client.react;
  const t = translator(client.internals.DICT.en);
  const tree = react.mount(client.components.TailLive, {
    useChat: useChatOf(closedSnapshot()),
    turn: { turn: 1 },
    sessionId: 's1',
    t,
  });
  assert.ok(hasClass(tree, 'dt-tail'));
  assert.equal(findNodes(tree, (n) => n.props?.className === 'dt-tail-title')[0].children, 'Thought deeply (for 2s)');
});

test('TailLive expands on click, switches zh/raw mode, and remembers mode', () => {
  const client = loadClient();
  const react = client.react;
  const t = translator(client.internals.DICT.zh);
  const props = { useChat: useChatOf(closedSnapshot()), turn: 1, sessionId: 's1', t };

  let tree = react.mount(client.components.TailLive, props);
  react.runEffects();
  findNodes(tree, (n) => n.props?.className === 'dt-tail-toggle')[0].props.onClick();
  tree = react.rerender(client.components.TailLive, props);
  assert.ok(hasClass(tree, 'dt-tail-body'));
  assert.ok(hasClass(tree, 'dt-seg'));
  assert.ok(textOf(tree).includes('Let me inspect the repository files first.'));

  const segButton = (label) => findNodes(
    tree,
    (n) => typeof n.props?.className === 'string'
      && n.props.className.split(/\s+/).includes('dt-seg-btn')
      && n.props?.['aria-label'] === label,
  )[0];
  const zhBtn = segButton('中文');
  const rawBtn = segButton('原文');
  assert.equal(zhBtn.props['aria-pressed'], true);
  assert.equal(rawBtn.props['aria-pressed'], false);

  rawBtn.props.onClick();
  tree = react.rerender(client.components.TailLive, props);
  assert.equal(client.storage.get(MODE_KEY), 'raw');
  const rawAfter = segButton('原文');
  assert.equal(rawAfter.props['aria-pressed'], true);
  const textNode = findNodes(tree, (n) => n.props?.className === 'dt-text')[0];
  assert.equal(textNode.children, 'Let me inspect the repository files first.');
});

test('TailLive fetches persisted history from host when local snapshot lacks reasoning', async () => {
  const calls = [];
  const client = loadClient({
    fetch: async (url) => {
      calls.push(url);
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            ok: true,
            sessionId: 'session with space&x',
            turns: [{ turn: 2, text: 'Host saved reasoning', start: 1_000_000, end: 1_004_000, closed: true }],
          };
        },
      };
    },
  });
  const react = client.react;
  const t = translator(client.internals.DICT.zh);
  const snapshot = {
    legacy: {
      nodes: [],
      turnEnds: new Set([2]),
      partial: null,
    },
    timeline: { turnOrder: [2], turns: new Map() },
  };
  const props = { useChat: useChatOf(snapshot), turn: 2, sessionId: 'session with space&x', t };

  // 本地快照没有思考文本，第一次渲染应为空；跑完 effect 触发宿主历史请求
  let tree = react.mount(client.components.TailLive, props);
  assert.equal(tree, null);
  react.runEffects();
  await waitFor(() => calls.length === 1);
  assert.equal(calls[0], `${API}/history?session=${encodeURIComponent('session with space&x')}`);

  // 等 fetch 的 then 链执行完后重渲染
  await new Promise((resolve) => setTimeout(resolve, 20));
  tree = react.rerender(client.components.TailLive, props);
  assert.ok(hasClass(tree, 'dt-tail'));
  assert.equal(findNodes(tree, (n) => n.props?.className === 'dt-tail-title')[0].children, '已深度思考（用时 4 秒）');

  findNodes(tree, (n) => n.props?.className === 'dt-tail-toggle')[0].props.onClick();
  tree = react.rerender(client.components.TailLive, props);
  assert.ok(textOf(tree).includes('Host saved reasoning'));
});

test('TailLive does not render a turn tail for the currently running turn', () => {
  const client = loadClient();
  const react = client.react;
  const t = translator(client.internals.DICT.zh);
  const snapshot = openSnapshot();
  // 即便该回合已有 local reasoning + partial，只要仍在运行就不出现尾部卡片
  snapshot.legacy.partial = { turn: 1, step: 0, blocks: [{ kind: 'reasoning', text: 'still running' }] };
  const tree = react.mount(client.components.TailLive, {
    useChat: useChatOf(snapshot),
    turn: 1,
    sessionId: 's1',
    t,
  });
  assert.equal(tree, null);
});

/* ------------------------------------------------------------------ *
 * 翻译数据流
 * ------------------------------------------------------------------ */

test('TranslatedText triggers a single deduplicated POST /translate for identical pending text', async () => {
  const requests = [];
  const client = loadClient({
    fetch: (url, options) => {
      requests.push({ url, options });
      return new Promise(() => { /* 保持 pending，验证去重 */ });
    },
  });
  const react = client.react;
  const t = translator(client.internals.DICT.zh);

  for (let i = 0; i < 2; i += 1) {
    react.mount(client.components.TranslatedText, {
      text: 'English paragraph to translate',
      sessionId: 'session-42',
      mode: 'zh',
      translateAll: true,
      t,
    });
    react.runEffects();
    await waitFor(() => requests.length >= 1);
  }
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, `${API}/translate`);
  assert.equal(requests[0].options.method, 'POST');
  assert.equal(requests[0].options.headers['content-type'], 'application/json');
  assert.deepEqual(JSON.parse(requests[0].options.body), {
    text: 'English paragraph to translate',
    sessionId: 'session-42',
  });
});

test('TranslatedText splits paragraphs and only requests when enabled and non-Chinese', async () => {
  const requests = [];
  const client = loadClient({
    fetch: (url, options) => {
      requests.push({ url, options });
      return new Promise(() => {});
    },
  });
  const react = client.react;
  const t = translator(client.internals.DICT.zh);

  const tree = react.mount(client.components.TranslatedText, {
    text: 'First English\n\nSecond English',
    sessionId: 's1',
    mode: 'zh',
    translateAll: true,
    t,
  });
  react.runEffects();
  await waitFor(() => requests.length >= 2);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(requests.length, 2);
  assert.deepEqual(requests.map((r) => JSON.parse(r.options.body).text), ['First English', 'Second English']);
  // 未命中译文前应展示原文（包含段落分隔）
  assert.equal(textOf(findNodes(tree, (n) => n.props?.className === 'dt-text')[0]), 'First English\n\nSecond English');

  const rawTree = react.mount(client.components.TranslatedText, {
    text: 'Raw English',
    sessionId: 's1',
    mode: 'raw',
    translateAll: true,
    t,
  });
  assert.equal(findNodes(rawTree, (n) => n.props?.className === 'dt-text')[0].children, 'Raw English');

  const requestsBefore = requests.length;
  react.mount(client.components.TranslatedText, {
    text: '纯中文段落',
    sessionId: 's1',
    mode: 'zh',
    translateAll: true,
    t,
  });
  react.runEffects();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(requests.length, requestsBefore);
});
