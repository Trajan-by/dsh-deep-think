/**
 * 零依赖测试辅助工具：
 *  - 宿主（index.js）：模拟 webServer / llm / sessionPersistence 与 HTTP 请求响应；
 *  - 客户端（client.js）：在 vm 沙箱中加载浏览器模块，提供最小 React hooks 渲染器。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/* ------------------------------------------------------------------ *
 * 通用
 * ------------------------------------------------------------------ */

export function makeTempHome() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-deep-think-'));
  process.env.DSH_HOME = dir;
  return dir;
}

export function removeTempHome(dir) {
  delete process.env.DSH_HOME;
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
}

export function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function waitFor(predicate, { timeout = 2000, interval = 20 } = {}) {
  const start = Date.now();
  for (;;) {
    const value = await predicate();
    if (value) return value;
    if (Date.now() - start > timeout) return value;
    await wait(interval);
  }
}

/* ------------------------------------------------------------------ *
 * 宿主测试工具
 * ------------------------------------------------------------------ */

export function mockReq(method, url, body) {
  const req = new Readable({ read() { /* push manually */ } });
  req.method = method;
  req.url = url;
  if (body !== undefined) {
    const chunk = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    req.push(chunk);
  }
  req.push(null);
  return req;
}

export function mockRes() {
  return {
    statusCode: 0,
    headers: null,
    body: '',
    writeHead(code, headers) { this.statusCode = code; this.headers = headers; },
    end(text) { this.body = text ?? ''; },
    json() { return this.body === '' ? null : JSON.parse(this.body); },
  };
}

/**
 * 创建宿主测试环境。services 中的键会通过 ctx.get(name) 返回。
 */
export function createHost({ apply, llm = null, services = {} } = {}) {
  const routes = new Map();
  const disposers = [];
  const effects = [];
  const ctx = {
    logger: { warn() {} },
    effect(fn, label) {
      effects.push(label);
      const dispose = fn();
      if (typeof dispose === 'function') disposers.push(dispose);
      return dispose;
    },
    get(name) {
      if (name === 'llm' && llm) return llm;
      return services[name];
    },
    webServer: {
      register(route) {
        routes.set(route.path, route);
        return () => { routes.delete(route.path); };
      },
    },
    llm: llm ?? { stream() { throw new Error('llm.stream should not be called'); }, listProviders: () => [] },
  };
  apply(ctx);

  const invoke = async (routePath, { method = 'POST', url = routePath, body } = {}) => {
    const route = routes.get(routePath);
    if (!route) throw new Error(`route not registered: ${routePath}`);
    const req = mockReq(method, url, body);
    const res = mockRes();
    await route.handler(req, res);
    return { status: res.statusCode, headers: res.headers, body: res.json() };
  };

  return {
    ctx,
    routes,
    effects,
    invoke,
    dispose() { for (const fn of disposers) fn(); },
  };
}

/**
 * 构造一个可编排返回的 llm mock；steps 里每项 { deltas?: string[], text?: string, finish?: {kind, failure?} }。
 * 超出 steps 长度时复用最后一项。
 */
export function createLlm(steps) {
  const calls = [];
  return {
    calls,
    llm: {
      listProviders: () => [],
      stream(request) {
        calls.push(request);
        const step = steps[Math.min(calls.length - 1, steps.length - 1)];
        return (async function* generate() {
          if (typeof step === 'function') {
            for await (const piece of step(request)) yield piece;
            return;
          }
          const deltas = Array.isArray(step.deltas) ? step.deltas : (typeof step.text === 'string' ? [step.text] : []);
          for (const delta of deltas) yield { type: 'text-delta', text: delta };
          yield { type: 'finish', reason: step.finish ?? { kind: 'stop' } };
        })();
      },
    },
  };
}

/* ------------------------------------------------------------------ *
 * 客户端测试工具（最小 React hooks 实现 + 沙箱加载）
 * ------------------------------------------------------------------ */

export function createReact() {
  const state = { hooks: [], idx: 0, effects: [] };

  const React = {
    Fragment: Symbol('Fragment'),
    createElement(type, props, ...children) {
      const next = { ...(props || {}) };
      if (children.length === 1) next.children = children[0];
      else if (children.length > 1) next.children = children;
      return { type, props: next };
    },
    useState(init) {
      const i = state.idx++;
      if (!(i in state.hooks)) state.hooks[i] = typeof init === 'function' ? init() : init;
      return [state.hooks[i], (value) => { state.hooks[i] = typeof value === 'function' ? value(state.hooks[i]) : value; }];
    },
    useReducer(reducer, init) {
      const i = state.idx++;
      if (!(i in state.hooks)) state.hooks[i] = typeof init === 'function' ? init() : init;
      return [state.hooks[i], (action) => { state.hooks[i] = reducer(state.hooks[i], action); }];
    },
    useMemo(factory) { return factory(); },
    useCallback(fn) { return fn; },
    useRef(init) {
      const i = state.idx++;
      if (!(i in state.hooks)) state.hooks[i] = { current: init };
      return state.hooks[i];
    },
    useEffect(effect) {
      state.idx += 1;
      state.effects.push(effect);
    },
  };

  function render(node) {
    if (node === null || node === undefined || node === false || node === true) return null;
    if (Array.isArray(node)) return node.map(render);
    if (typeof node !== 'object') return node;
    if (typeof node.type === 'function') return render(node.type(node.props));
    const props = node.props || {};
    const children = props.children !== undefined ? render(props.children) : null;
    return { type: node.type, props, children };
  }

  return {
    React,
    mount(Component, props) {
      state.hooks = [];
      state.idx = 0;
      state.effects = [];
      return render({ type: Component, props: props || {} });
    },
    /** 保留 hook 状态重新渲染（用于模拟状态更新 / 异步数据到达后的重渲染）。 */
    rerender(Component, props) {
      state.idx = 0;
      state.effects = [];
      return render({ type: Component, props: props || {} });
    },
    effectCount() { return state.effects.length; },
    runEffects() {
      const list = state.effects;
      state.effects = [];
      for (const effect of list) {
        try { effect(); } catch (error) {
          if (process.env.DSH_TEST_DEBUG) console.error('[test effect error]', error);
        }
      }
    },
  };
}

/** 在 Node 沙箱里加载 client.js，返回模块、内部函数、组件与 DOM 记录。 */
export function loadClient(options = {}) {
  const code = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8');
  const storage = new Map(Object.entries(options.storage ?? {}));
  const createdStyles = [];
  const headChildren = [];
  const listeners = new Set();
  const fetched = [];

  const document = {
    head: {
      appendChild(node) { createdStyles.push(node); headChildren.push(node); },
      removeChild(node) { const i = headChildren.indexOf(node); if (i >= 0) headChildren.splice(i, 1); },
    },
    createElement(tag) {
      const attrs = {};
      const el = {
        tagName: tag,
        attrs,
        textContent: '',
        setAttribute(key, value) { attrs[key] = value; },
        remove() { const i = headChildren.indexOf(el); if (i >= 0) headChildren.splice(i, 1); },
      };
      return el;
    },
    querySelector() { return null; },
  };

  const fakeWindow = {
    __ModuleLoader__: { load(definition) { captured = definition; } },
    localStorage: {
      getItem(key) {
        if (options.localStorageThrows) throw new Error('storage denied');
        return storage.has(key) ? storage.get(key) : null;
      },
      setItem(key, value) {
        if (options.localStorageThrows) throw new Error('storage denied');
        storage.set(key, String(value));
      },
      removeItem(key) { storage.delete(key); },
    },
    addEventListener(type, fn) { listeners.add(fn); },
    removeEventListener(type, fn) { listeners.delete(fn); },
  };

  let captured = null;
  const testHook = {};
  const fetchImpl = options.fetch ?? (async () => ({ ok: true, status: 200, json: async () => ({ ok: false }) }));
  const wrappedFetch = async (...args) => {
    fetched.push(args);
    return fetchImpl(...args);
  };

  const sandbox = {
    window: fakeWindow,
    document,
    console,
    fetch: wrappedFetch,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    __DSH_DEEP_THINK_TEST__: testHook,
  };
  vm.runInNewContext(code, sandbox, { filename: 'client.js' });
  if (!captured) throw new Error('client module was not registered');
  const react = createReact();
  const mod = captured.factory((name) => {
    if (name === 'react') return react.React;
    throw new Error(`unexpected require: ${name}`);
  });

  return {
    definition: captured,
    mod,
    react,
    internals: testHook.internals,
    components: testHook.components,
    apply: testHook.apply,
    storage,
    createdStyles,
    headChildren,
    listeners,
    fetched,
    fakeWindow,
  };
}

/** 在渲染树里收集满足条件的节点。 */
export function findNodes(tree, predicate, out = []) {
  if (tree === null || tree === undefined) return out;
  if (Array.isArray(tree)) {
    for (const item of tree) findNodes(item, predicate, out);
    return out;
  }
  if (typeof tree !== 'object') return out;
  if (predicate(tree)) out.push(tree);
  findNodes(tree.children, predicate, out);
  return out;
}

export function textOf(tree) {
  if (tree === null || tree === undefined) return '';
  if (typeof tree === 'string' || typeof tree === 'number') return String(tree);
  if (Array.isArray(tree)) return tree.map(textOf).join('');
  if (typeof tree !== 'object') return '';
  return textOf(tree.children);
}

export function hasClass(tree, className) {
  return findNodes(tree, (n) => typeof n.props?.className === 'string'
    && n.props.className.split(/\s+/).includes(className)).length > 0;
}
