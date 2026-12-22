// Runs entry.js against a fake Tavo to check summarizing, hiding, recall and memory management.
// Usage: node test/simulate.js
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const PKG = path.join(__dirname, '..', 'dist', 'package');
const entryJs = fs.readFileSync(path.join(PKG, 'entry.js'), 'utf8');
const en = JSON.parse(fs.readFileSync(path.join(PKG, 'locales', 'en.json'), 'utf8'));

function fakeEmbedding(text) {
  // Bag-of-words hashed into 64 dims: related texts get similar vectors.
  const v = new Array(64).fill(0);
  for (const w of String(text).toLowerCase().match(/[a-z]+/g) || []) {
    let h = 0; for (const ch of w) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    v[h % 64] += 1;
  }
  return v;
}

function makeTavo({ vectorAcceptsCustomSpace, config = {} }) {
  const handlers = {};
  const vars = { chat: {}, global: {} };
  const files = {};
  const toasts = [];
  const collections = {};
  let nextId = 1;
  const messages = [];
  const log = { generatePrompts: [], fetchCalls: 0 };

  const cosine = (a, b) => { let d = 0, x = 0, y = 0; for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; x += a[i] ** 2; y += b[i] ** 2; } return x && y ? d / Math.sqrt(x * y) : 0; };
  const clone = (o) => o === undefined ? undefined : JSON.parse(JSON.stringify(o));

  const tavo = {
    plugin: {
      on(type, h) { (handlers[type] = handlers[type] || []).push(h); return () => {}; },
      emit(type, data) { (handlers[type] || []).forEach((h) => h(data)); },
      onInputAction(id, h) { handlers['inputActions:' + id] = [h]; },
      onSidebarAction(id, h) { handlers['sidebar:' + id] = [h]; },
      config: { get: (k) => (k in config ? config[k] : null) },
      i18n: {
        locale: 'en',
        t: (k, p) => (en[k] || k).replace(/\{(\w+)\}/g, (m, n) => (p && n in p ? String(p[n]) : m)),
        onChange() {}
      }
    },
    message: {
      async find(range) {
        const all = clone(messages);
        if (typeof range === 'number') return range < 0 ? all.slice(range) : all.slice(range);
        return all;
      },
      async update(m) {
        const x = messages.find((y) => y.id === m.id);
        x.content = m.content; if (m.hidden !== undefined) x.hidden = m.hidden;
      }
    },
    variable: {
      async get(n, scope = 'chat') { return clone(vars[scope][n]); },
      async set(n, v, scope = 'chat') { vars[scope][n] = clone(v); },
      async unset(n, scope = 'chat') { delete vars[scope][n]; return true; }
    },
    file: {
      async save(name, content, o) { files[(o.scope || 'chat') + '/' + name] = content; return name; },
      async load(name, o) { const v = files[(o.scope || 'chat') + '/' + name]; return v === undefined ? null : v; },
      async delete(name, o) { delete files[(o.scope || 'chat') + '/' + name]; },
      async export() { return true; }
    },
    vector: {
      collection(name) {
        const c = collections[name] = collections[name] || { space: null, entries: new Map() };
        return {
          async upsert(space, entries) {
            if (!vectorAcceptsCustomSpace && space.startsWith('rm_')) { const e = new Error('unknown embedding space'); e.code = 'invalid_arguments'; throw e; }
            if (c.space && c.entries.size && c.space !== space) { const e = new Error('mismatch'); e.code = 'embedding_space_mismatch'; throw e; }
            c.space = space;
            entries.forEach((e) => c.entries.set(e.id, clone(e)));
            return { ids: entries.map((e) => e.id) };
          },
          async search(space, vector, { limit = 10 } = {}) {
            if (c.space !== space) { const e = new Error('mismatch'); e.code = 'embedding_space_mismatch'; throw e; }
            return [...c.entries.values()].map((e) => ({ id: e.id, text: e.text, data: e.data, distance: 1 - cosine(vector, e.vector) }))
              .sort((a, b) => a.distance - b.distance).slice(0, limit);
          },
          async get(id) { const e = c.entries.get(id); return e ? { id: e.id, text: e.text, data: clone(e.data) } : null; },
          async list() { return { items: [...c.entries.values()].map((e) => ({ id: e.id, text: e.text, data: clone(e.data) })), nextCursor: null }; },
          async remove(ids) { ids.forEach((i) => c.entries.delete(i)); return { deleted: ids.length }; },
          async info() { return c.entries.size ? { collection: name, embeddingSpaceId: c.space, dimensions: 64, count: c.entries.size } : null; },
          async drop() { c.entries.clear(); c.space = null; return { deleted: 1 }; }
        };
      }
    },
    text: {
      async isAvailable() { return true; },
      async generate(prompt) {
        log.generatePrompts.push(prompt);
        const part = prompt.split('Conversation excerpt:\n')[1] || '';
        const firstLine = part.split('\n')[0];
        return 'SUMMARY of ' + (part.match(/\n\n/g) || []).length + ' gaps, starting with: ' + firstLine;
      }
    },
    character: { async get() { return { name: 'Aria' }; } },
    utils: { toast: (x) => toasts.push(x) },
    embedding: { async isAvailable() { return false; } }
  };

  async function fetch(url, opts) {
    log.fetchCalls++;
    const body = JSON.parse(opts.body);
    if (url.endsWith('/chat/completions')) {
      log.chatCalls = (log.chatCalls || []).concat([{ url, auth: opts.headers.Authorization, body }]);
      // Act like a newer OpenAI model that refuses max_tokens.
      if ('max_tokens' in body) return { ok: false, status: 400, text: async () => '{"error":{"message":"Unsupported parameter: max_tokens. Use max_completion_tokens instead."}}' };
      const text = 'API SUMMARY: ' + body.messages[0].content.split('Conversation excerpt:\n')[1].split('\n')[0];
      return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: '<think>hmm</think>' + text } }] }) };
    }
    assert.ok(url.endsWith('/embeddings'), 'url ends with /embeddings: ' + url);
    const data = body.input.map((t, i) => ({ index: i, embedding: fakeEmbedding(t) }));
    return { ok: true, status: 200, text: async () => JSON.stringify({ data }) };
  }

  function addMessage(role, content) {
    const m = { id: nextId++, role, content, hidden: false, characterId: role === 'assistant' ? 7 : null };
    messages.push(m);
    return m;
  }

  return { tavo, fetch, handlers, vars, files, toasts, messages, addMessage, log, collections };
}

async function run(label, opts) {
  const env = makeTavo(opts);
  env.label = label;
  // Fast timers: run scheduled callbacks almost immediately.
  const ctx = { tavo: env.tavo, fetch: env.fetch, console: { log() {}, warn() {} }, AbortController, Promise, Date, JSON, Math,
    setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms, 5)), clearTimeout };
  vm.createContext(ctx);
  vm.runInContext(entryJs, ctx);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const fire = async (type, ev) => { for (const h of env.handlers[type] || []) await h(ev); };
  const settle = async () => { for (let i = 0; i < 40; i++) await sleep(5); };

  // Topics so recall can be checked: the cave + silver sword appears early, a dragon later.
  const topics = (i) => i <= 8 ? 'We explore the dark cave and find a silver sword.' : i >= 41 && i <= 48 ? 'The red dragon attacks the village at night.' : 'We walk along the road and chat about the weather.';

  for (let i = 1; i <= 60; i++) {
    env.addMessage(i % 2 ? 'user' : 'assistant', `Msg ${i}: ${topics(i)}`);
    await fire('message:added', {});
    await settle();
  }

  const state = env.vars.chat.rolling_memory_state;
  const hidden = env.messages.filter((m) => m.hidden).map((m) => m.id);
  return { env, state, hidden, fire, settle, ctx };
}

(async () => {
  for (const vectorAcceptsCustomSpace of [true, false]) {
    const label = vectorAcceptsCustomSpace ? 'vector backend' : 'file fallback';
    const { env, state, hidden, fire, settle, ctx } = await run(label, { vectorAcceptsCustomSpace });

    // Defaults: interval 20, keepRecent 10, keepVisible 4. With 60 messages: batches 1-20 (at 30) and 21-40 (at 50).
    assert.strictEqual(state.seq, 2, label + ': two summaries');
    assert.strictEqual(state.cursorId, 40, label + ': summarized up to message 40');
    assert.strictEqual(state.backend, vectorAcceptsCustomSpace ? 'vector' : 'file', label + ': backend');
    assert.deepStrictEqual(hidden, Array.from({ length: 36 }, (_, i) => i + 1), label + ': messages 1-36 hidden, 37-40 visible');
    assert.ok(env.log.generatePrompts[0].includes('Aria: Msg 2'), label + ': transcript uses character name');
    assert.ok(env.log.generatePrompts[1].includes('SUMMARY of'), label + ': second prompt gets previous summary');

    // Recall: asking about the sword should bring back memory #1 (messages 1-20).
    const added = [];
    await fire('generation:prepare', { text: 'Do you still have the silver sword from the cave?', addContext: (c) => added.push(c) });
    assert.strictEqual(added.length, 1, label + ': context added');
    assert.ok(added[0].text.includes('Msg 1:'), label + ': recalled the cave memory');
    assert.strictEqual(JSON.stringify(added[0].position), '{"type":"beforeChatHistory"}');

    // Panel functions (same core, run in the same fake context).
    const RM = ctx.RM || vm.runInContext('RM', ctx);
    let mems = await RM.listMemories();
    assert.strictEqual(mems.length, 2);
    await RM.editMemory(mems[0].id, 'The heroes found a silver sword in the cave.');
    await RM.addMemory('Aria is afraid of spiders.');
    const res = await RM.searchMemories('spiders scare Aria', 3);
    assert.strictEqual(res[0].text, 'Aria is afraid of spiders.', label + ': search finds manual memory');
    const n = await RM.unhideForMemory(mems[1].id);
    assert.strictEqual(n, 16, label + ': unhide memory 2 shows messages 21-36');
    await RM.deleteMemory(mems[1].id, false);
    mems = await RM.listMemories();
    assert.strictEqual(mems.length, 2);
    const st = await RM.status();
    assert.strictEqual(st.count, 2);
    await RM.clearAll(true);
    assert.strictEqual(env.messages.filter((m) => m.hidden).length, 0, label + ': clear all shows every message');
    assert.strictEqual((await RM.listMemories()).length, 0);

    // Summarize now (manual): summarizes everything except the 10 newest, even a smaller last batch.
    await fire('inputActions:summarize-now');
    await settle();
    const s2 = env.vars.chat.rolling_memory_state;
    assert.strictEqual(s2.cursorId, 50, label + ': manual summarize covers 1-50');
    assert.strictEqual(s2.seq, 3, label + ': 20 + 20 + 10');

    assert.strictEqual(env.log.chatCalls, undefined, label + ': chat model mode never calls the summary API');
    console.log('PASS ' + label + ` (${env.log.fetchCalls} embedding calls, toasts: ${env.toasts.length})`);
  }

  // Summary model = Plugin API.
  {
    const config = { summarySource: 'api', summaryApiUrl: 'https://example.test/v1/', summaryModel: 'small-model', apiKey: 'emb-key' };
    const { env, state, ctx } = await run('summary api', { vectorAcceptsCustomSpace: true, config });
    assert.strictEqual(state.seq, 2, 'api: two summaries');
    assert.strictEqual(env.log.generatePrompts.length, 0, 'api: chat model not used');
    const calls = env.log.chatCalls;
    assert.strictEqual(calls[0].url, 'https://example.test/v1/chat/completions');
    assert.strictEqual(calls[0].auth, 'Bearer emb-key', 'api: reuses embedding key when summary key is empty');
    assert.strictEqual(calls[0].body.model, 'small-model');
    assert.ok('max_completion_tokens' in calls[1].body, 'api: retried with max_completion_tokens');
    const mems = await ctx.RM.listMemories();
    assert.ok(mems[0].text.startsWith('API SUMMARY: User: Msg 1'), 'api: memory text comes from the API: ' + mems[0].text);
    console.log('PASS summary api (' + calls.length + ' summary API calls)');
  }
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
