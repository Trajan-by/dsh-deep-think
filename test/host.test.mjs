import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { apply, name, inject, __testing } from '../index.js';
import {
  createHost,
  createLlm,
  makeTempHome,
  removeTempHome,
  wait,
  waitFor,
} from './helpers.mjs';

const { API, cleanTranslation, splitText, queryParam, sha1, SYSTEM_PROMPT, VERSION } = __testing;

const ROUTE_PING = `${API}/ping`;
const ROUTE_TRANSLATE = `${API}/translate`;
const ROUTE_HISTORY = `${API}/history`;

const routeSelection = () => ({ provider: 'deepseek-account', model: 'deepseek-flash' });
const baseServices = (extra = {}) => ({
  agentDefaultModel: { currentSelection: routeSelection },
  ...extra,
});

function setup(t, { llm = null, services = baseServices(), home = makeTempHome() } = {}) {
  t.after(() => removeTempHome(home));
  return createHost({ apply, llm, services });
}

/* ------------------------------------------------------------------ *
 * 模块元信息与路由注册
 * ------------------------------------------------------------------ */

test('module exports name / inject / apply', () => {
  assert.equal(name, 'dsh-deep-think');
  assert.deepEqual(inject, ['webServer', 'llm']);
  assert.equal(typeof apply, 'function');
  assert.equal(VERSION, '1.0.0');
});

test('apply registers three routes and all effect disposers are callable', (t) => {
  const host = setup(t);
  assert.deepEqual([...host.routes.keys()].sort(), [ROUTE_HISTORY, ROUTE_PING, ROUTE_TRANSLATE].sort());
  assert.equal(host.effects.length, 3);
  assert.doesNotThrow(() => host.dispose());
});

test('GET /ping returns version, cache count and resolved route', async (t) => {
  const host = setup(t, { services: baseServices() });
  const r = await host.invoke(ROUTE_PING, { method: 'GET' });
  assert.equal(r.status, 200);
  assert.equal(r.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(r.headers['cache-control'], 'no-store');
  assert.deepEqual(r.body, {
    ok: true,
    name: 'dsh-deep-think',
    version: '1.0.0',
    cacheEntries: 0,
    route: { provider: 'deepseek-account', model: 'deepseek-flash' },
  });
});

test('route resolution falls back to the first llm provider with models', async (t) => {
  const llm = {
    listProviders: () => [
      { id: 'empty', models: [] },
      { id: 'first-with-models', models: [{ id: 'model-a' }] },
    ],
    stream() { throw new Error('not called'); },
  };
  const host = setup(t, { llm, services: { sessionPersistence: null } });
  const r = await host.invoke(ROUTE_PING, { method: 'GET' });
  assert.deepEqual(r.body.route, { provider: 'first-with-models', model: 'model-a' });
});

test('route resolution returns null when nothing is configured', async (t) => {
  const llm = { listProviders: () => [], stream() { throw new Error('not called'); } };
  const host = setup(t, { llm, services: {} });
  const r = await host.invoke(ROUTE_PING, { method: 'GET' });
  assert.equal(r.body.ok, true);
  assert.equal(r.body.route, null);
});

/* ------------------------------------------------------------------ *
 * /translate
 * ------------------------------------------------------------------ */

test('POST /translate translates via the default model with thinking disabled', async (t) => {
  const { llm, calls } = createLlm([{ deltas: ['这是', '译文'], finish: { kind: 'stop' } }]);
  const host = setup(t, { llm });

  const r = await host.invoke(ROUTE_TRANSLATE, {
    body: { text: 'Thought process', sessionId: 'must-not-leak' },
  });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ok: true, text: '这是译文', cached: false });
  assert.equal(calls.length, 1);

  const call = calls[0];
  assert.equal(call.provider, 'deepseek-account');
  assert.equal(call.model, 'deepseek-flash');
  assert.equal(call.purpose, 'deep-think-translate');
  assert.equal(call.reasoningEffort, 'off');
  assert.equal(call.maxTokens, 16384);
  assert.equal(call.system, undefined);
  assert.equal('sessionId' in call, false);
  assert.equal(call.messages.length, 2);
  assert.equal(call.messages[0].role, 'system');
  assert.equal(call.messages[0].content[0].text, SYSTEM_PROMPT);
  assert.equal(call.messages[1].role, 'user');
  assert.equal(call.messages[1].content[0].text, 'Thought process');
  for (const message of call.messages) {
    assert.equal(typeof message.id, 'string');
    assert.ok(message.source);
  }
});

test('second identical translation is served from memory cache', async (t) => {
  const { llm, calls } = createLlm([{ text: '译文' }]);
  const host = setup(t, { llm });
  const first = await host.invoke(ROUTE_TRANSLATE, { body: { text: 'Hello world' } });
  const second = await host.invoke(ROUTE_TRANSLATE, { body: { text: 'Hello world' } });
  assert.deepEqual(first.body, { ok: true, text: '译文', cached: false });
  assert.deepEqual(second.body, { ok: true, text: '译文', cached: true });
  assert.equal(calls.length, 1);
});

test('max-tokens truncation is rejected and retried with a higher reasoning effort', async (t) => {
  const { llm, calls } = createLlm([
    { deltas: ['被截断的一半'], finish: { kind: 'max-tokens' } },
    { deltas: ['完整译文'], finish: { kind: 'stop' } },
  ]);
  const host = setup(t, { llm });

  const r = await host.invoke(ROUTE_TRANSLATE, { body: { text: 'Complete text' } });
  assert.deepEqual(r.body, { ok: true, text: '完整译文', cached: false });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].reasoningEffort, 'off');
  assert.equal(calls[1].reasoningEffort, 'low');
  assert.ok(calls.every((c) => c.maxTokens === 16384));
});

test('truncated output is never cached and eventually reports an error', async (t) => {
  const { llm, calls } = createLlm([{ deltas: ['截断'], finish: { kind: 'max-tokens' } }]);
  const host = setup(t, { llm });

  const r = await host.invoke(ROUTE_TRANSLATE, { body: { text: 'Some text' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, false);
  assert.match(r.body.error, /模型调用未正常结束（max-tokens）/);
  assert.equal(calls.length, 3);
  assert.equal(calls[0].reasoningEffort, 'off');
  assert.equal(calls[1].reasoningEffort, 'low');
  assert.equal(calls[2].reasoningEffort, undefined);
  const ping = await host.invoke(ROUTE_PING, { method: 'GET' });
  assert.equal(ping.body.cacheEntries, 0);
});

test('missing finish event with empty text is an error; non-empty text without finish is accepted only if stop', async (t) => {
  const { llm, calls } = createLlm([{ finish: undefined, deltas: [] }]);
  // 空输出 + 无文本：mock 默认仍会发 finish stop，这里改成真正缺 finish 的 stream。
  llm.stream = (request) => { calls.push(request); return (async function* () { /* nothing */ })(); };
  const host = setup(t, { llm });
  const r = await host.invoke(ROUTE_TRANSLATE, { body: { text: 'Text' } });
  assert.equal(r.body.ok, false);
  assert.match(r.body.error, /缺少 finish 事件/);
  assert.equal(calls.length, 3);
});

test('suspect translations (system prompt leakage) are retried and then fail without caching', async (t) => {
  const { llm, calls } = createLlm([{ text: 'ACP 标签 这是一段可疑文本' }]);
  const host = setup(t, { llm });

  const r = await host.invoke(ROUTE_TRANSLATE, { body: { text: 'Some text' } });
  assert.equal(r.body.ok, false);
  assert.equal(r.body.error, '模型返回了无效结果');
  assert.equal(calls.length, 3);
  const ping = await host.invoke(ROUTE_PING, { method: 'GET' });
  assert.equal(ping.body.cacheEntries, 0);
});

test('missing model route reports a readable error', async (t) => {
  const llm = { listProviders: () => [], stream() { throw new Error('not called'); } };
  const host = setup(t, { llm, services: {} });
  const r = await host.invoke(ROUTE_TRANSLATE, { body: { text: 'Hello' } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ok: false, error: '找不到可用的模型路由' });
});

test('long text is split into chunks below the chunk limit and results joined', async (t) => {
  // 用不同内容避免相同块命中内存缓存
  const long = `${'甲'.repeat(6000)}\n\n${'乙'.repeat(6000)}`;
  const { llm, calls } = createLlm([
    { text: '译文一' },
    { text: '译文二' },
    { text: '译文三' },
    { text: '译文四' },
  ]);
  const host = setup(t, { llm });

  const r = await host.invoke(ROUTE_TRANSLATE, { body: { text: long } });
  assert.equal(r.body.ok, true);
  assert.equal(calls.length, 4);
  assert.equal(r.body.text, '译文一\n\n译文二\n\n译文三\n\n译文四');
  for (const call of calls) {
    const chunk = call.messages[1].content[0].text;
    assert.ok(chunk.length <= 5000, `chunk too long: ${chunk.length}`);
  }
});

test('model calls are serialized process-wide', async (t) => {
  let active = 0;
  let maxActive = 0;
  let callCount = 0;
  const llm = {
    listProviders: () => [],
    stream() {
      const index = ++callCount;
      return (async function* () {
        active += 1;
        maxActive = Math.max(maxActive, active);
        try {
          await wait(20);
          yield { type: 'text-delta', text: `译文${index}` };
          yield { type: 'finish', reason: { kind: 'stop' } };
        } finally {
          active -= 1;
        }
      })();
    },
  };
  const host = setup(t, { llm });

  const [a, b] = await Promise.all([
    host.invoke(ROUTE_TRANSLATE, { body: { text: 'First input' } }),
    host.invoke(ROUTE_TRANSLATE, { body: { text: 'Second input' } }),
  ]);
  assert.equal(a.body.ok, true);
  assert.equal(b.body.ok, true);
  assert.equal(callCount, 2);
  assert.equal(maxActive, 1);
});

test('malformed requests are rejected with proper status codes', async (t) => {
  const host = setup(t);

  const wrongMethod = await host.invoke(ROUTE_TRANSLATE, { method: 'GET' });
  assert.equal(wrongMethod.status, 405);
  assert.deepEqual(wrongMethod.body, { ok: false, error: 'method not allowed' });

  const empty = await host.invoke(ROUTE_TRANSLATE, { body: {} });
  assert.equal(empty.status, 400);
  assert.deepEqual(empty.body, { ok: false, error: 'text is required' });

  const blank = await host.invoke(ROUTE_TRANSLATE, { body: { text: '   \n ' } });
  assert.equal(blank.status, 400);
  assert.equal(blank.body.error, 'text is required');

  const nonString = await host.invoke(ROUTE_TRANSLATE, { body: { text: 42 } });
  assert.equal(nonString.status, 400);

  const badJson = await host.invoke(ROUTE_TRANSLATE, { body: '{not-json' });
  assert.equal(badJson.status, 400);
  assert.deepEqual(badJson.body, { ok: false, error: '无效的 JSON' });

  const tooLarge = await host.invoke(ROUTE_TRANSLATE, {
    body: JSON.stringify({ text: 'a'.repeat(512 * 1024 + 64) }),
  });
  assert.equal(tooLarge.status, 413);
  assert.deepEqual(tooLarge.body, { ok: false, error: '请求体过大' });
});

/* ------------------------------------------------------------------ *
 * 磁盘缓存
 * ------------------------------------------------------------------ */

test('translation cache is written atomically as version 3 and reused after reload', async (t) => {
  const home = makeTempHome();
  t.after(() => removeTempHome(home));
  const cachePath = path.join(home, 'deep-think', 'translations.json');

  const firstLlm = createLlm([{ text: '持久化译文' }]);
  const first = createHost({ apply, llm: firstLlm.llm, services: baseServices() });
  const r1 = await first.invoke(ROUTE_TRANSLATE, { body: { text: 'Persist me' } });
  assert.equal(r1.body.ok, true);

  const written = await waitFor(() => fs.existsSync(cachePath));
  assert.equal(written, true);
  const disk = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
  assert.equal(disk.version, 3);
  assert.deepEqual(disk.entries, { [sha1(`v2\nPersist me`)]: '持久化译文' });
  assert.equal(fs.existsSync(`${cachePath}.${process.pid}.tmp`), false);

  const secondLlm = createLlm([{ text: '不应被调用' }]);
  const second = createHost({ apply, llm: secondLlm.llm, services: baseServices() });
  const r2 = await second.invoke(ROUTE_TRANSLATE, { body: { text: 'Persist me' } });
  assert.deepEqual(r2.body, { ok: true, text: '持久化译文', cached: true });
  assert.equal(secondLlm.calls.length, 0);
});

test('legacy or corrupt cache files are discarded safely', async (t) => {
  const home = makeTempHome();
  t.after(() => removeTempHome(home));
  const dir = path.join(home, 'deep-think');
  fs.mkdirSync(dir, { recursive: true });
  const cachePath = path.join(dir, 'translations.json');

  fs.writeFileSync(cachePath, JSON.stringify({ version: 2, entries: { old: '旧译文' } }), 'utf8');
  const host1 = createHost({ apply, services: baseServices() });
  const ping1 = await host1.invoke(ROUTE_PING, { method: 'GET' });
  assert.equal(ping1.body.cacheEntries, 0);
  const rewritten = await waitFor(() => {
    try { return JSON.parse(fs.readFileSync(cachePath, 'utf8')).version === 3; } catch { return false; }
  });
  assert.equal(rewritten, true);

  fs.writeFileSync(cachePath, '{broken json', 'utf8');
  const host2 = createHost({ apply, services: baseServices() });
  const ping2 = await host2.invoke(ROUTE_PING, { method: 'GET' });
  assert.equal(ping2.body.ok, true);
  assert.equal(ping2.body.cacheEntries, 0);
});

test('invalid entries in a version 3 cache are dropped and the file is scheduled for rewrite', async (t) => {
  const home = makeTempHome();
  t.after(() => removeTempHome(home));
  const dir = path.join(home, 'deep-think');
  fs.mkdirSync(dir, { recursive: true });
  const cachePath = path.join(dir, 'translations.json');
  fs.writeFileSync(cachePath, JSON.stringify({
    version: 3,
    entries: {
      good: '正常译文',
      suspect: 'ACP 标签 泄漏文本',
      blank: '   ',
      numeric: 42,
    },
  }), 'utf8');

  const host = createHost({ apply, services: baseServices() });
  const ping = await host.invoke(ROUTE_PING, { method: 'GET' });
  assert.equal(ping.body.cacheEntries, 1);

  const cleaned = await waitFor(() => {
    try {
      const disk = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
      return disk.version === 3 && Object.keys(disk.entries).length === 1 && disk.entries.good === '正常译文';
    } catch { return false; }
  });
  assert.equal(cleaned, true);
});

/* ------------------------------------------------------------------ *
 * /history
 * ------------------------------------------------------------------ */

function sampleEvents() {
  return [
    null,
    {},
    { type: 'turn/start', time: 1000, data: { turn: 1 } },
    {
      type: 'assistant/message',
      data: {
        turn: 1,
        step: 2,
        message: { content: [
          { type: 'reasoning', text: '第二步思考' },
          { type: 'text', text: '普通文本忽略' },
        ] },
      },
    },
    {
      type: 'assistant/message',
      data: {
        turn: 1,
        step: 1,
        message: { content: [{ type: 'reasoning', text: '第一步思考' }] },
      },
    },
    {
      type: 'assistant/message',
      data: { turn: 1, step: 3, message: { content: [{ type: 'reasoning', text: '   ' }] } },
    },
    { type: 'turn/end', time: 5000, data: { turn: 1 } },
    { type: 'turn/start', time: 6000, data: { turn: 2 } },
    {
      type: 'assistant/message',
      data: { turn: 2, step: 0, message: { content: [{ type: 'reasoning', text: '第二轮思考' }] } },
    },
    {
      type: 'assistant/message',
      data: { turn: 3, step: 0, message: { content: [{ type: 'text', text: '没有思考' }] } },
    },
  ];
}

function historyPersistence(events, state = {}) {
  return {
    state,
    persistence: {
      async open(sessionId, mode) {
        state.opens = (state.opens ?? 0) + 1;
        state.lastOpen = { sessionId, mode };
        return {
          async read() { return { events }; },
          async close() { state.closes = (state.closes ?? 0) + 1; },
        };
      },
    },
  };
}

test('GET /history aggregates reasoning per turn, sorted by step, with timing and close flag', async (t) => {
  const { persistence, state } = historyPersistence(sampleEvents());
  const host = setup(t, { services: baseServices({ sessionPersistence: persistence }) });

  const r = await host.invoke(ROUTE_HISTORY, { method: 'GET', url: `${ROUTE_HISTORY}?session=session-1` });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, {
    ok: true,
    sessionId: 'session-1',
    turns: [
      { turn: 1, text: '第一步思考\n\n第二步思考', start: 1000, end: 5000, closed: true },
      { turn: 2, text: '第二轮思考', start: 6000, end: null, closed: false },
    ],
  });
  assert.equal(state.lastOpen.sessionId, 'session-1');
  assert.equal(state.lastOpen.mode, 'read');
  assert.equal(state.closes, 1);
  assert.equal(state.opens, 1);

  // 2 秒内再次请求命中缓存，不再打开会话日志
  const again = await host.invoke(ROUTE_HISTORY, { method: 'GET', url: `${ROUTE_HISTORY}?session=session-1` });
  assert.deepEqual(again.body, r.body);
  assert.equal(state.opens, 1);
});

test('history validation errors and missing persistence', async (t) => {
  const host = setup(t, { services: baseServices() });

  const wrongMethod = await host.invoke(ROUTE_HISTORY, { method: 'POST' });
  assert.equal(wrongMethod.status, 405);
  assert.deepEqual(wrongMethod.body, { ok: false, error: 'method not allowed' });

  const missing = await host.invoke(ROUTE_HISTORY, { method: 'GET', url: ROUTE_HISTORY });
  assert.equal(missing.status, 400);
  assert.deepEqual(missing.body, { ok: false, error: 'session is required' });

  const unavailable = await host.invoke(ROUTE_HISTORY, { method: 'GET', url: `${ROUTE_HISTORY}?session=abc` });
  assert.equal(unavailable.status, 200);
  assert.deepEqual(unavailable.body, { ok: false, error: '会话日志不可用' });
});

test('history survives persistence.open failure and broken event payloads', async (t) => {
  const brokenOpen = {
    async open() { throw new Error('no such session'); },
  };
  const host1 = setup(t, { services: baseServices({ sessionPersistence: brokenOpen }) });
  const r1 = await host1.invoke(ROUTE_HISTORY, { method: 'GET', url: `${ROUTE_HISTORY}?session=x` });
  assert.deepEqual(r1.body, { ok: false, error: '会话日志不可用' });

  const weirdRead = {
    async open() {
      return {
        async read() { return { events: 'not-an-array' }; },
        async close() { throw new Error('close failed'); },
      };
    },
  };
  const host2 = setup(t, { services: baseServices({ sessionPersistence: weirdRead }) });
  const r2 = await host2.invoke(ROUTE_HISTORY, { method: 'GET', url: `${ROUTE_HISTORY}?session=y` });
  assert.deepEqual(r2.body, { ok: true, sessionId: 'y', turns: [] });
});

/* ------------------------------------------------------------------ *
 * 纯函数
 * ------------------------------------------------------------------ */

test('cleanTranslation strips prefixes, leakage tails and rejects unusable output', () => {
  assert.equal(cleanTranslation('  译文： 你好世界  ', 'Hello world'), '你好世界');
  assert.equal(cleanTranslation('译文: 你好', 'Hello'), '你好');
  assert.equal(cleanTranslation('正文\n\n---\nACP 标签说明', 'text'), '正文');
  assert.equal(cleanTranslation('ACP 标签 泄漏', 'text'), '');
  assert.equal(cleanTranslation('包含可寻址消息的内容', 'text'), '');
  assert.equal(cleanTranslation('prefix <acp> suffix', 'text'), '');
  assert.equal(cleanTranslation('[ACP] 内容', 'text'), '');
  assert.equal(cleanTranslation('a'.repeat(500), 'short'), '');
  assert.equal(cleanTranslation('', 'text'), '');
  assert.equal(cleanTranslation(null, 'text'), '');
  assert.equal(cleanTranslation(42, 'text'), '');
});

test('splitText keeps every chunk under the limit and prefers paragraph boundaries', () => {
  assert.deepEqual(splitText('a'.repeat(120), 50), ['a'.repeat(50), 'a'.repeat(50), 'a'.repeat(20)]);

  const short = splitText('段落一\n\n段落二\n\n段落三', 100);
  assert.deepEqual(short, ['段落一\n\n段落二\n\n段落三']);

  const splitParagraphs = splitText(`${'甲'.repeat(60)}\n\n${'乙'.repeat(60)}`, 100);
  assert.deepEqual(splitParagraphs, ['甲'.repeat(60), '乙'.repeat(60)]);

  const mixed = `${'x'.repeat(130)}\nshort line\n${'y'.repeat(80)}\n\nend`;
  const chunks = splitText(mixed, 50);
  assert.ok(chunks.length > 3);
  for (const chunk of chunks) assert.ok(chunk.length <= 50, `chunk too long: ${chunk.length}`);
  assert.ok(chunks.every((c) => c.trim() !== ''));

  assert.deepEqual(splitText('', 50), ['']);
});

test('queryParam parses the first matching parameter', () => {
  assert.equal(queryParam({ url: '/x?a=1&b=two%20words' }, 'a'), '1');
  assert.equal(queryParam({ url: '/x?a=1&b=two%20words' }, 'b'), 'two words');
  assert.equal(queryParam({ url: '/x?a=1&b=two%20words' }, 'c'), undefined);
  assert.equal(queryParam({ url: '/x' }, 'a'), undefined);
  assert.equal(queryParam({}, 'a'), undefined);
  assert.equal(queryParam(null, 'a'), undefined);
});

test('sha1 is stable and SYSTEM_PROMPT carries the translation constraints', () => {
  assert.equal(sha1('abc').length, 40);
  assert.equal(sha1('abc'), sha1('abc'));
  assert.notEqual(sha1('abc'), sha1('abd'));
  assert.match(SYSTEM_PROMPT, /简体中文/);
  assert.match(SYSTEM_PROMPT, /忠实翻译/);
  assert.match(SYSTEM_PROMPT, /不要总结/);
});
