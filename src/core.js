/* Rolling Memory — shared core. Used by entry.js and the memory panel. */
var RM = (function () {
  'use strict';

  var COLLECTION = 'rolling_memory';
  var STORE_FILE = 'rolling-memory-store.json';
  var BACKUP_FILE = 'rolling-memory-backup.json';
  var STATE_VAR = 'rolling_memory_state';      // chat scope
  var PREFS_VAR = 'rolling_memory_prefs';      // global scope
  var VECTOR_UNSUPPORTED_VAR = 'rolling_memory_vector_unsupported'; // global scope

  var DEFAULT_PROMPT =
    'You are the memory keeper of an ongoing roleplay story.\n' +
    'Write a detailed memory of the conversation excerpt below. It replaces these messages for good, ' +
    'so anything you leave out is forgotten.\n\n' +
    'Rules:\n' +
    '- Write in the same language as the conversation, in third person, past tense, in chronological order.\n' +
    '- Be detailed and specific. Keep:\n' +
    '  - events and what caused them, and how scenes ended\n' +
    '  - decisions, promises, plans, deals and secrets, and who knows them\n' +
    '  - names of characters, places, items and groups, with important descriptions\n' +
    '  - how characters feel and how their relationships changed, with the moments that changed them\n' +
    '  - important lines of dialogue (quote them briefly when they matter)\n' +
    '  - injuries, possessions, locations, time of day and other facts that matter later\n' +
    '  - unresolved threads and open questions\n' +
    '- Leave out only filler, such as greetings and small talk that changed nothing.\n' +
    '- Use up to {{maxWords}} words. Use as much of that as the excerpt needs; do not shorten important details to save words.\n' +
    '- Output only the memory, with no title or commentary.\n\n' +
    'Previous memory (for continuity, do not repeat it):\n{{previous}}\n\n' +
    'Conversation excerpt:\n{{transcript}}';

  var DEFAULT_RECALL_TEMPLATE =
    '[Memories from earlier in this story. Use them for continuity when relevant.]\n{{memories}}';

  function t(key, params) {
    try { return tavo.plugin.i18n.t(key, params); } catch (e) { return key; }
  }

  function makeError(code, message) {
    var e = new Error(message);
    e.code = code;
    return e;
  }

  function errorText(e) {
    if (!e) return '';
    return String(e.message || e.code || e);
  }

  // ---------- settings ----------

  function rawCfg(key) {
    try { return tavo.plugin.config.get(key); } catch (e) { return null; }
  }
  function cfgStr(key, fallback) {
    var v = rawCfg(key);
    return v === null || v === undefined || String(v).trim() === '' ? fallback : String(v);
  }
  function cfgNum(key, fallback) {
    var v = Number(rawCfg(key));
    return rawCfg(key) === null || rawCfg(key) === undefined || !Number.isFinite(v) ? fallback : v;
  }
  function cfgBool(key, fallback) {
    var v = rawCfg(key);
    return typeof v === 'boolean' ? v : fallback;
  }

  function settings() {
    var interval = Math.max(2, Math.round(cfgNum('interval', 20)));
    var keepVisible = Math.max(0, Math.round(cfgNum('keepVisible', 4)));
    if (keepVisible >= interval) keepVisible = interval - 1;
    return {
      autoSummarize: cfgBool('autoSummarize', true),
      interval: interval,
      keepRecent: Math.max(0, Math.round(cfgNum('keepRecent', 10))),
      keepVisible: keepVisible,
      hideSummarized: cfgBool('hideSummarized', true),
      summaryPrompt: cfgStr('summaryPrompt', DEFAULT_PROMPT),
      summaryMaxTokens: Math.max(50, Math.round(cfgNum('summaryMaxTokens', 600))),
      summarySource: cfgStr('summarySource', 'chat'),
      summaryApiUrl: cfgStr('summaryApiUrl', 'https://api.openai.com/v1').trim(),
      summaryApiKey: cfgStr('summaryApiKey', '').trim(),
      summaryModel: cfgStr('summaryModel', '').trim(),
      summaryTemperature: Math.min(2, Math.max(0, cfgNum('summaryTemperature', 0.3))),
      embeddingSource: cfgStr('embeddingSource', 'standalone'),
      apiUrl: cfgStr('apiUrl', 'https://api.openai.com/v1').trim(),
      apiKey: cfgStr('apiKey', '').trim(),
      embeddingModel: cfgStr('embeddingModel', 'text-embedding-3-small').trim(),
      recallEnabled: cfgBool('recallEnabled', true),
      recallCount: Math.max(1, Math.round(cfgNum('recallCount', 3))),
      minSimilarity: Math.min(1, Math.max(0, cfgNum('minSimilarity', 0) / 100)),
      includeLatest: cfgBool('includeLatest', true),
      injectPosition: cfgStr('injectPosition', 'beforeChatHistory'),
      injectDepth: Math.max(0, Math.round(cfgNum('injectDepth', 4))),
      recallTemplate: cfgStr('recallTemplate', DEFAULT_RECALL_TEMPLATE),
      timeoutMs: Math.max(3, cfgNum('timeoutSeconds', 30)) * 1000,
      notify: cfgBool('notifications', true)
    };
  }

  // ---------- small helpers ----------

  function newId() {
    return 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  function slug(s) {
    return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'model';
  }

  function stripMarkup(s) {
    return String(s || '')
      .replace(/<style[\s\S]*?<\/style>/gi, '')
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<[^>]+>/g, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function withTimeout(promise, ms, code) {
    if (!ms) return promise;
    var timer;
    return Promise.race([
      promise,
      new Promise(function (_, reject) {
        timer = setTimeout(function () { reject(makeError(code || 'timeout', t('error.timeout'))); }, ms);
      })
    ]).finally(function () { clearTimeout(timer); });
  }

  // Tavo can reject calls during a chat switch; retry those once.
  async function retrying(fn) {
    try { return await fn(); }
    catch (e) {
      if (e && e.code === 'conflict' && e.details && e.details.retryable) {
        await new Promise(function (r) { setTimeout(r, 800); });
        return fn();
      }
      throw e;
    }
  }

  function cosineSimilarity(a, b) {
    var dot = 0, na = 0, nb = 0;
    var n = Math.min(a.length, b.length);
    for (var i = 0; i < n; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
    if (!na || !nb) return 0;
    return dot / (Math.sqrt(na) * Math.sqrt(nb));
  }

  // ---------- state ----------

  function emptyState() {
    return { v: 1, cursorId: null, cursorPos: -1, hideCursorId: null, hidePos: -1, seq: 0, latestId: null, backend: null, hiddenIds: [], redo: [] };
  }

  async function loadState() {
    var s = await retrying(function () { return tavo.variable.get(STATE_VAR, 'chat'); });
    if (!s || typeof s !== 'object') return emptyState();
    var base = emptyState();
    for (var k in s) base[k] = s[k];
    if (!Array.isArray(base.hiddenIds)) base.hiddenIds = [];
    if (!Array.isArray(base.redo)) base.redo = []; // message ranges to summarize again
    return base;
  }

  async function saveState(state) {
    await retrying(function () { return tavo.variable.set(STATE_VAR, state, 'chat'); });
  }

  async function loadPrefs() {
    var p = null;
    try { p = await tavo.variable.get(PREFS_VAR, 'global'); } catch (e) { p = null; }
    return p && typeof p === 'object' ? p : {};
  }

  async function savePrefs(prefs) {
    await tavo.variable.set(PREFS_VAR, prefs, 'global');
  }

  // ---------- outside APIs (OpenAI-compatible) ----------

  function apiUrl(base, endpoint) {
    var url = String(base).replace(/\/+$/, '');
    var re = new RegExp('/' + endpoint.replace('/', '\\/') + '$', 'i');
    return re.test(url) ? url : url + '/' + endpoint;
  }

  // kind is 'embedding' or 'summary' and picks the error messages.
  async function postJson(url, key, body, timeoutMs, kind) {
    if (typeof fetch !== 'function') throw makeError('network', t('error.noFetch.' + kind));
    var headers = { 'Content-Type': 'application/json' };
    if (key) headers.Authorization = 'Bearer ' + key;
    var ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, timeoutMs);
    var res, bodyText;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: headers,
        body: JSON.stringify(body),
        signal: ctrl ? ctrl.signal : undefined
      });
      bodyText = await res.text();
    } catch (e) {
      var msg = e && e.name === 'AbortError' ? t('error.timeout') : errorText(e);
      throw makeError('network', t('error.network.' + kind, { message: msg }));
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) {
      var err = makeError('http', t('error.http.' + kind, { status: res.status, message: String(bodyText || '').slice(0, 200) }));
      err.status = res.status;
      err.body = String(bodyText || '');
      throw err;
    }
    try { return JSON.parse(bodyText); } catch (e) { throw makeError('bad_response', t('error.badResponse.' + kind)); }
  }

  // ---------- embeddings ----------

  async function embed(texts, s) {
    s = s || settings();
    texts = texts.map(function (x) { return String(x).slice(0, 8000) || ' '; });

    if (s.embeddingSource === 'tavo') {
      var ok = await tavo.embedding.isAvailable();
      if (!ok) throw makeError('config', t('error.noTavoEmbedding'));
      var r = await tavo.embedding.generate(texts, { timeout: s.timeoutMs });
      if (!r) throw makeError('cancelled', t('error.embedDeclined'));
      return { vectors: r.vectors, spaceId: r.embeddingSpaceId, dimensions: r.dimensions };
    }

    if (!s.apiUrl) throw makeError('config', t('error.noApiUrl'));
    if (!s.embeddingModel) throw makeError('config', t('error.noModel'));

    var json = await postJson(apiUrl(s.apiUrl, 'embeddings'), s.apiKey,
      { model: s.embeddingModel, input: texts }, s.timeoutMs, 'embedding');
    var data = json && Array.isArray(json.data) ? json.data.slice() : null;
    if (!data || data.length !== texts.length) throw makeError('bad_response', t('error.badResponse.embedding'));
    data.sort(function (a, b) { return (a.index || 0) - (b.index || 0); });
    var vectors = data.map(function (d) { return d.embedding; });
    if (!vectors.every(function (v) { return Array.isArray(v) && v.length > 0; })) {
      throw makeError('bad_response', t('error.badResponse.embedding'));
    }
    var dims = vectors[0].length;
    return { vectors: vectors, spaceId: 'rm_' + slug(s.embeddingModel) + '_' + dims, dimensions: dims };
  }

  async function embedMany(texts, s) {
    var out = [];
    var spaceId = null;
    for (var i = 0; i < texts.length; i += 16) {
      var r = await embed(texts.slice(i, i + 16), s);
      spaceId = r.spaceId;
      out = out.concat(r.vectors);
    }
    return { vectors: out, spaceId: spaceId };
  }

  // ---------- storage backends ----------
  // "vector": Tavo vector storage (preferred).
  // "file":   JSON file in the chat, searched with cosine similarity in JS.
  //           Used only if Tavo vector storage refuses our vectors.

  function collection() { return tavo.vector.collection(COLLECTION); }

  async function fileLoad() {
    var raw = await tavo.file.load(STORE_FILE, { scope: 'chat', encoding: 'utf8' });
    if (!raw) return { spaceId: null, entries: [] };
    try {
      var j = JSON.parse(raw);
      return { spaceId: j.spaceId || null, entries: Array.isArray(j.entries) ? j.entries : [] };
    } catch (e) { return { spaceId: null, entries: [] }; }
  }

  async function fileSave(db) {
    await tavo.file.save(STORE_FILE, JSON.stringify(db), { scope: 'chat', encoding: 'utf8' });
  }

  function isMismatch(e) { return e && e.code === 'embedding_space_mismatch'; }

  async function resolveBackend(state) {
    if (state.backend) return state.backend;
    var unsupported = false;
    try { unsupported = !!(await tavo.variable.get(VECTOR_UNSUPPORTED_VAR, 'global')); } catch (e) { unsupported = false; }
    return unsupported || !tavo.vector ? 'file' : 'vector';
  }

  // Writes entries [{id, text, data, vector}] in embedding space spaceId.
  // Picks and remembers the backend on the first write in a chat.
  async function storeUpsert(state, spaceId, entries) {
    var backend = await resolveBackend(state);
    if (backend === 'vector') {
      try {
        await collection().upsert(spaceId, entries.map(function (e) {
          return { id: e.id, vector: e.vector, text: e.text, data: e.data };
        }));
        state.backend = 'vector';
        return;
      } catch (e) {
        if (isMismatch(e)) throw makeError('embedding_space_mismatch', t('error.mismatch'));
        if (state.backend === 'vector') throw e; // worked before, so this is a real error
        if (e && (e.code === 'conflict' || e.code === 'timeout' || e.code === 'cancelled')) throw e; // temporary
        // First write failed: Tavo probably refuses outside vectors. Fall back to file storage.
        console.warn('[rolling-memory] vector storage refused, using file storage:', e);
        try { await tavo.variable.set(VECTOR_UNSUPPORTED_VAR, true, 'global'); } catch (e2) { /* ignore */ }
      }
    }
    var db = await fileLoad();
    if (db.spaceId && db.entries.length && db.spaceId !== spaceId) throw makeError('embedding_space_mismatch', t('error.mismatch'));
    db.spaceId = spaceId;
    entries.forEach(function (e) {
      var i = db.entries.findIndex(function (x) { return x.id === e.id; });
      var row = { id: e.id, text: e.text, data: e.data, vector: e.vector };
      if (i >= 0) db.entries[i] = row; else db.entries.push(row);
    });
    await fileSave(db);
    state.backend = 'file';
  }

  async function storeSearch(state, spaceId, vector, limit) {
    var backend = state.backend;
    if (!backend) return [];
    if (backend === 'vector') {
      try {
        var hits = await collection().search(spaceId, vector, { limit: Math.min(100, limit) });
        return hits.map(function (h) { return { id: h.id, text: h.text || '', data: h.data || {}, similarity: 1 - h.distance }; });
      } catch (e) {
        if (isMismatch(e)) throw makeError('embedding_space_mismatch', t('error.mismatch'));
        throw e;
      }
    }
    var db = await fileLoad();
    if (!db.entries.length) return [];
    if (db.spaceId !== spaceId) throw makeError('embedding_space_mismatch', t('error.mismatch'));
    return db.entries
      .map(function (e) { return { id: e.id, text: e.text, data: e.data || {}, similarity: cosineSimilarity(vector, e.vector || []) }; })
      .sort(function (a, b) { return b.similarity - a.similarity; })
      .slice(0, limit);
  }

  async function storeList(state) {
    if (!state.backend) return [];
    if (state.backend === 'vector') {
      var items = [], cursor = null, guard = 0;
      do {
        var page = await collection().list(cursor ? { limit: 100, cursor: cursor } : { limit: 100 });
        items = items.concat(page.items || []);
        cursor = page.nextCursor;
      } while (cursor && ++guard < 200);
      return items.map(function (e) { return { id: e.id, text: e.text || '', data: e.data || {} }; });
    }
    var db = await fileLoad();
    return db.entries.map(function (e) { return { id: e.id, text: e.text, data: e.data || {} }; });
  }

  async function storeGet(state, id) {
    if (!state.backend || !id) return null;
    if (state.backend === 'vector') {
      var e = await collection().get(id);
      return e ? { id: e.id, text: e.text || '', data: e.data || {} } : null;
    }
    var db = await fileLoad();
    var row = db.entries.find(function (x) { return x.id === id; });
    return row ? { id: row.id, text: row.text, data: row.data || {} } : null;
  }

  async function storeRemove(state, ids) {
    if (!state.backend) return;
    if (state.backend === 'vector') { await collection().remove(ids); return; }
    var db = await fileLoad();
    db.entries = db.entries.filter(function (x) { return ids.indexOf(x.id) < 0; });
    await fileSave(db);
  }

  async function storeDrop(state) {
    if (state.backend === 'vector') {
      try { await collection().drop(); } catch (e) { /* missing collection is fine */ }
    } else if (state.backend === 'file') {
      try { await tavo.file.delete(STORE_FILE, { scope: 'chat' }); } catch (e) { /* ignore */ }
    }
  }

  async function storeInfo(state) {
    if (state.backend === 'vector') {
      var info = await collection().info();
      return info ? { count: info.count, spaceId: info.embeddingSpaceId, dimensions: info.dimensions } : { count: 0, spaceId: null };
    }
    if (state.backend === 'file') {
      var db = await fileLoad();
      return { count: db.entries.length, spaceId: db.spaceId, dimensions: db.entries[0] && db.entries[0].vector ? db.entries[0].vector.length : null };
    }
    return { count: 0, spaceId: null };
  }

  // ---------- messages ----------

  async function conversation() {
    var all = await retrying(function () { return tavo.message.find(); });
    return (all || []).filter(function (m) { return m && (m.role === 'user' || m.role === 'assistant'); });
  }

  function indexOfId(conv, id, fallbackPos) {
    if (id === null || id === undefined) return -1;
    var i = conv.findIndex(function (m) { return m.id === id; });
    if (i >= 0) return i;
    // The message was deleted: fall back to the remembered position.
    return Math.min(fallbackPos, conv.length - 1);
  }

  // Where a memory's messages are now: [first, last], or null if none are left.
  // Ids decide. Remembered positions shift when messages are deleted, so they are
  // only used with loose = true, where a wrong guess does no harm.
  function rangeOf(conv, d, loose) {
    if (!d || d.fromId === undefined || d.fromId === null) return null;
    var a = -1, b = -1;
    for (var i = 0; i < conv.length; i++) {
      var id = conv[i].id;
      if (id === d.fromId || id === d.toId || (id > d.fromId && id < d.toId)) { if (a < 0) a = i; b = i; }
    }
    if (a >= 0) return [a, b];
    if (loose && d.fromPos < conv.length) return [d.fromPos, Math.min(d.toPos, conv.length - 1)];
    return null;
  }

  // Hidden by the user (not by this plugin), e.g. out-of-character notes.
  function hiddenByUser(m, state) { return m.hidden && state.hiddenIds.indexOf(m.id) < 0; }

  var nameCache = {};
  async function speakerName(m) {
    if (m.role === 'user') return t('label.user');
    var key = String(m.characterId);
    if (nameCache[key]) return nameCache[key];
    var name = t('label.character');
    try {
      if (m.characterId !== undefined && m.characterId !== null && tavo.character && tavo.character.get) {
        var c = await tavo.character.get(m.characterId);
        if (c && c.name) name = c.name;
      }
    } catch (e) { /* keep default */ }
    nameCache[key] = name;
    return name;
  }

  async function transcriptOf(messages, state) {
    var lines = [];
    for (var i = 0; i < messages.length; i++) {
      var m = messages[i];
      if (hiddenByUser(m, state)) continue;
      var text = stripMarkup(m.content).slice(0, 6000);
      if (!text) continue;
      lines.push((await speakerName(m)) + ': ' + text);
    }
    return lines.join('\n\n');
  }

  async function setHidden(message, hidden) {
    await retrying(function () {
      return tavo.message.update({ id: message.id, content: message.content, hidden: hidden });
    });
  }

  // ---------- summarizing ----------

  // Calls an OpenAI-compatible /chat/completions endpoint set in the plugin settings.
  async function generateWithApi(prompt, s) {
    if (!s.summaryApiUrl) throw makeError('config', t('error.noSummaryApiUrl'));
    if (!s.summaryModel) throw makeError('config', t('error.noSummaryModel'));
    var key = s.summaryApiKey || s.apiKey; // empty: reuse the embedding key
    var url = apiUrl(s.summaryApiUrl, 'chat/completions');
    var body = {
      model: s.summaryModel,
      messages: [{ role: 'user', content: prompt }],
      temperature: s.summaryTemperature,
      max_tokens: s.summaryMaxTokens
    };
    var timeout = Math.max(60000, s.timeoutMs * 4);
    var json;
    try {
      json = await postJson(url, key, body, timeout, 'summary');
    } catch (e) {
      // Newer OpenAI models want max_completion_tokens instead of max_tokens.
      if (e.status === 400 && /max_tokens|max_completion_tokens/i.test(e.body || '')) {
        delete body.max_tokens;
        body.max_completion_tokens = s.summaryMaxTokens;
        json = await postJson(url, key, body, timeout, 'summary');
      } else {
        throw e;
      }
    }
    var choice = json && json.choices && json.choices[0];
    var content = choice && choice.message ? choice.message.content : choice && choice.text;
    if (Array.isArray(content)) content = content.map(function (p) { return p && p.text ? p.text : ''; }).join('');
    if (typeof content !== 'string') throw makeError('bad_response', t('error.badResponse.summary'));
    return content;
  }

  async function generateWithChatModel(prompt, s) {
    if (!(await tavo.text.isAvailable())) throw makeError('config', t('error.noTextApi'));
    var prefs = await loadPrefs();
    var opts = { timeout: Math.max(60000, s.timeoutMs * 4), context: false, settings: { maxCompletionTokens: s.summaryMaxTokens } };
    if (prefs.presetId !== undefined && prefs.presetId !== null && prefs.presetId !== '') opts.preset = { id: prefs.presetId };
    return tavo.text.generate(prompt, opts);
  }

  function cleanOutput(out) {
    return String(out || '')
      .replace(/<think>[\s\S]*?<\/think>/gi, '') // reasoning models
      .replace(/<think>[\s\S]*$/i, '') // cut off while still thinking: there is no summary
      .trim();
  }

  // A word budget that fits in the token limit, also for languages that use more tokens per word.
  function maxWords(s) {
    return Math.max(30, Math.round(s.summaryMaxTokens * 0.35 / 10) * 10);
  }

  async function generateSummary(transcript, previous, s) {
    var prompt = s.summaryPrompt;
    if (prompt.indexOf('{{transcript}}') < 0) prompt += '\n\n{{transcript}}';
    prompt = prompt
      .split('{{maxWords}}').join(String(maxWords(s)))
      .split('{{previous}}').join(previous || t('prompt.noPrevious'))
      .split('{{transcript}}').join(transcript);
    var out = s.summarySource === 'api' ? await generateWithApi(prompt, s) : await generateWithChatModel(prompt, s);
    out = cleanOutput(out);
    if (!out) throw makeError('empty', t('error.emptySummary'));
    return out;
  }

  async function testSummaryModel() {
    var s = settings();
    var started = Date.now();
    var text = await generateSummary(t('test.transcript'), '', s);
    return { text: text, ms: Date.now() - started };
  }

  function newestAuto(items, beforeSeq) {
    var best = null;
    items.forEach(function (r) {
      if (r.data.kind !== 'auto' || (beforeSeq !== undefined && r.data.seq >= beforeSeq)) return;
      if (!best || r.data.seq > best.data.seq) best = r;
    });
    return best;
  }

  // Writes and embeds a summary of conv[a..b]. Saves nothing. Null if there is nothing to summarize.
  async function writeSummary(state, conv, a, b, seq, s) {
    var transcript = await transcriptOf(conv.slice(a, b + 1), state);
    if (!transcript) return null;
    var prev = newestAuto(await storeList(state), seq);
    var text = await generateSummary(transcript, prev ? prev.text : '', s);
    var emb = await embed([text], s);
    return { text: text, vector: emb.vectors[0], spaceId: emb.spaceId };
  }

  function rangeData(conv, a, b, seq) {
    return {
      seq: seq, kind: 'auto',
      fromId: conv[a].id, toId: conv[b].id, fromPos: a, toPos: b, count: b - a + 1,
      createdAt: new Date().toISOString()
    };
  }

  async function hideRange(state, conv, a, b) {
    try {
      for (var i = Math.max(0, a); i <= b && i < conv.length; i++) {
        if (conv[i].hidden) continue;
        await setHidden(conv[i], true);
        state.hiddenIds.push(conv[i].id);
      }
    } finally {
      await saveState(state); // also after a failure, so we still know which messages we hid
    }
  }

  // Summarizes one batch, saves it, then hides older messages.
  async function summarizeBatch(state, conv, start, batch, s) {
    var seq = (state.seq || 0) + 1;
    var data = rangeData(conv, start, start + batch.length - 1, seq);
    var made = await writeSummary(state, conv, data.fromPos, data.toPos, seq, s);

    // Writing takes a while. Reload, so changes made in the meantime are not overwritten.
    var cursorBefore = state.cursorId;
    state = await loadState();
    if (state.cursorId !== cursorBefore) return; // e.g. Clear all: start over with the new state
    if (made) {
      data.seq = (state.seq || 0) + 1;
      var entry = { id: newId(), text: made.text, vector: made.vector, data: data };
      await storeUpsert(state, made.spaceId, [entry]);
      state.seq = data.seq;
      state.latestId = entry.id;
    }
    state.cursorId = data.toId;
    state.cursorPos = data.toPos;
    await saveState(state);

    if (s.hideSummarized) {
      conv = await conversation();
      var hideEnd = indexOfId(conv, data.toId, data.toPos) - s.keepVisible;
      var hideStart = indexOfId(conv, state.hideCursorId, state.hidePos) + 1;
      if (hideEnd >= hideStart) {
        await hideRange(state, conv, hideStart, hideEnd);
        state.hideCursorId = conv[hideEnd].id;
        state.hidePos = hideEnd;
        await saveState(state);
      }
    }
  }

  // ---------- summarizing again ----------
  // state.redo lists ranges whose memory was deleted: {fromId, toId, fromPos, toPos, seq?}.

  function sameRange(x, y) { return x.fromId === y.fromId && x.toId === y.toId; }
  function withoutRange(list, r) { return list.filter(function (x) { return !sameRange(x, r); }); }

  // A number that puts a new memory between its neighbors in story order.
  function seqForRange(items, conv, a, state) {
    var before = 0, after = (state.seq || 0) + 1, used = {};
    items.forEach(function (it) {
      used[it.data.seq] = true;
      var r = rangeOf(conv, it.data, true);
      if (!r) return;
      if (r[0] < a) before = Math.max(before, it.data.seq);
      else after = Math.min(after, it.data.seq);
    });
    for (var n = Math.floor(before) + 1; n < after; n++) if (!used[n]) return n;
    return after > before ? (before + after) / 2 : before;
  }

  // Summarizes the first range in state.redo. Returns 1 if a memory was made.
  async function redoNext(s, onBatch) {
    var state = await loadState();
    var job = state.redo[0];
    var conv = await conversation();
    var r = rangeOf(conv, job);
    var made = null, seq, data;
    if (r) {
      var items = await storeList(state);
      var taken = items.some(function (it) { return it.data.seq === job.seq; });
      seq = job.seq !== undefined && !taken ? job.seq : seqForRange(items, conv, r[0], state);
      data = rangeData(conv, r[0], r[1], seq);
      if (onBatch) onBatch(data.count);
      try {
        made = await writeSummary(state, conv, r[0], r[1], seq, s);
      } catch (e) {
        // Keep it for later, behind the others, so one bad range can't block the rest.
        state = await loadState();
        if (state.redo.some(function (x) { return sameRange(x, job); })) {
          state.redo = withoutRange(state.redo, job).concat([job]);
          await saveState(state);
        }
        throw e;
      }
    }

    state = await loadState();
    if (!state.redo.some(function (x) { return sameRange(x, job); })) return 0; // e.g. Clear all
    if (made) {
      await storeUpsert(state, made.spaceId, [{ id: newId(), text: made.text, vector: made.vector, data: data }]);
      state.seq = Math.max(state.seq || 0, Math.ceil(seq));
      var latest = newestAuto(await storeList(state));
      state.latestId = latest ? latest.id : null;
    }
    state.redo = withoutRange(state.redo, job);
    await saveState(state);

    if (made && s.hideSummarized) {
      // Messages after the hide cursor are meant to stay visible for now.
      conv = await conversation();
      r = rangeOf(conv, data);
      if (r) await hideRange(state, conv, r[0], Math.min(r[1], indexOfId(conv, state.hideCursorId, state.hidePos)));
    }
    return made ? 1 : 0;
  }

  // Messages counted as summarized that no memory covers, as ranges of at most one batch.
  function missingRanges(state, conv, items, s) {
    var end = indexOfId(conv, state.cursorId, state.cursorPos);
    var covered = {};
    items.forEach(function (it) {
      var r = rangeOf(conv, it.data, true);
      if (r) for (var i = r[0]; i <= r[1]; i++) covered[i] = true;
    });
    var out = [], run = null;
    for (var i = 0; i <= end; i++) {
      if (covered[i]) { run = null; continue; }
      if (hiddenByUser(conv[i], state) || !stripMarkup(conv[i].content)) continue;
      if (!run || run.count >= s.interval) {
        run = { fromId: conv[i].id, fromPos: i, count: 0 };
        out.push(run);
      }
      run.toId = conv[i].id; run.toPos = i; run.count++;
    }
    return out;
  }

  // Queues every summarized message that has no memory. Returns the number of messages.
  async function queueMissing() {
    var state = await loadState();
    var conv = await conversation();
    var ranges = missingRanges(state, conv, await storeList(state), settings());
    // Replaces the queue: queued ranges have no memory either, so they are included.
    var total = 0;
    state.redo = ranges.map(function (r) {
      total += r.count;
      var known = state.redo.find(function (x) { return sameRange(x, r); });
      return known || { fromId: r.fromId, toId: r.toId, fromPos: r.fromPos, toPos: r.toPos };
    });
    await saveState(state);
    return total;
  }

  // Writes a new text for an existing memory. The old text stays until the new one is ready.
  async function regenerateMemory(id) {
    var s = settings();
    var state = await loadState();
    var mem = await storeGet(state, id);
    if (!mem) throw makeError('not_found', t('error.notFound'));
    var conv = await conversation();
    var r = rangeOf(conv, mem.data);
    var made = r ? await writeSummary(state, conv, r[0], r[1], mem.data.seq, s) : null;
    if (!made) throw makeError('not_found', t('error.noMessages'));
    state = await loadState();
    mem = await storeGet(state, id);
    if (!mem) throw makeError('not_found', t('error.notFound')); // deleted in the meantime
    var data = mem.data;
    delete data.editedAt;
    data.regeneratedAt = new Date().toISOString();
    await storeUpsert(state, made.spaceId, [{ id: id, text: made.text, vector: made.vector, data: data }]);
    await saveState(state);
  }

  // Looks at unsummarized messages and summarizes full batches.
  // manual = true also summarizes a final, smaller batch.
  // redoOnly = true only summarizes the ranges in state.redo.
  async function pendingInfo(s) {
    s = s || settings();
    var state = await loadState();
    var conv = await conversation();
    var start = indexOfId(conv, state.cursorId, state.cursorPos) + 1;
    var pending = Math.max(0, conv.length - start);
    return { state: state, conv: conv, start: start, pending: pending, available: Math.max(0, pending - s.keepRecent) };
  }

  async function runSummaries(opts) {
    opts = opts || {};
    var s = settings();
    var made = 0;
    for (var guard = 0; guard < 100 && !opts.redoOnly; guard++) {
      var p = await pendingInfo(s);
      if (p.available <= 0) break;
      if (!opts.manual && p.available < s.interval) break;
      var batch = p.conv.slice(p.start, p.start + Math.min(s.interval, p.available));
      if (!batch.length) break;
      if (opts.onBatch) opts.onBatch(batch.length);
      await summarizeBatch(p.state, p.conv, p.start, batch, s);
      made++;
    }
    // After the new messages, so a range that keeps failing never holds those up.
    for (guard = 0; guard < 100 && (await loadState()).redo.length; guard++) {
      made += await redoNext(s, opts.onBatch);
    }
    return made;
  }

  // ---------- recall ----------

  async function buildRecallText(query, s) {
    s = s || settings();
    var state = await loadState();
    if (!state.backend || !state.seq) return '';
    var chosen = [];
    var failure = null;
    if (query) {
      try {
        var emb = await embed([query], s);
        var hits = await storeSearch(state, emb.spaceId, emb.vectors[0], s.recallCount);
        chosen = hits.filter(function (h) { return h.similarity >= s.minSimilarity; });
      } catch (e) {
        failure = e; // still try to add the latest memory below
      }
    }
    if (s.includeLatest && state.latestId && !chosen.some(function (h) { return h.id === state.latestId; })) {
      var latest = await storeGet(state, state.latestId);
      if (latest) chosen.push(latest);
    }
    if (!chosen.length) {
      if (failure) throw failure;
      return '';
    }
    chosen.sort(function (a, b) { return ((a.data && a.data.seq) || 0) - ((b.data && b.data.seq) || 0); });
    var list = chosen.map(function (h) { return '- ' + h.text.replace(/\n+/g, ' '); }).join('\n');
    var tpl = s.recallTemplate;
    if (tpl.indexOf('{{memories}}') < 0) tpl += '\n{{memories}}';
    var result = tpl.split('{{memories}}').join(list);
    if (failure) { var e2 = failure; e2.partialText = result; throw e2; }
    return result;
  }

  function recallPosition(s) {
    if (s.injectPosition === 'atDepth') return { type: 'atDepth', depth: s.injectDepth };
    var allowed = ['beforeMainPrompt', 'afterMainPrompt', 'beforeChatHistory', 'afterChatHistory'];
    return { type: allowed.indexOf(s.injectPosition) >= 0 ? s.injectPosition : 'beforeChatHistory' };
  }

  // ---------- memory management (panel) ----------

  async function listMemories() {
    var state = await loadState();
    var items = await storeList(state);
    items.sort(function (a, b) { return ((a.data && a.data.seq) || 0) - ((b.data && b.data.seq) || 0); });
    return items;
  }

  async function addMemory(text) {
    text = String(text || '').trim();
    if (!text) throw makeError('invalid', t('error.emptyText'));
    var s = settings();
    var state = await loadState();
    var emb = await embed([text], s);
    var seq = (state.seq || 0) + 1;
    var entry = { id: newId(), text: text, vector: emb.vectors[0], data: { seq: seq, kind: 'manual', createdAt: new Date().toISOString() } };
    await storeUpsert(state, emb.spaceId, [entry]);
    state.seq = seq;
    await saveState(state);
    return entry.id;
  }

  async function editMemory(id, text) {
    text = String(text || '').trim();
    if (!text) throw makeError('invalid', t('error.emptyText'));
    var s = settings();
    var state = await loadState();
    var old = await storeGet(state, id);
    if (!old) throw makeError('not_found', t('error.notFound'));
    var emb = await embed([text], s);
    var data = old.data || {};
    data.editedAt = new Date().toISOString();
    await storeUpsert(state, emb.spaceId, [{ id: id, text: text, vector: emb.vectors[0], data: data }]);
    await saveState(state);
  }

  async function unhideForMemory(id) {
    var state = await loadState();
    var mem = await storeGet(state, id);
    var conv = await conversation();
    var r = mem && rangeOf(conv, mem.data);
    if (!r) return 0;
    var n = 0;
    for (var i = r[0]; i <= r[1]; i++) {
      var m = conv[i];
      var k = state.hiddenIds.indexOf(m.id);
      if (m.hidden && k >= 0) {
        await setHidden(m, false);
        state.hiddenIds.splice(k, 1);
        n++;
      }
    }
    await saveState(state);
    return n;
  }

  // again = true: its messages count as not summarized. They are shown to the AI again
  // and queued, so they get a new memory. Returns whether anything was queued.
  // again = false: the AI forgets this part.
  async function deleteMemory(id, again) {
    if (again) await unhideForMemory(id);
    var state = await loadState();
    var mem = await storeGet(state, id);
    var job = null;
    if (again && mem && rangeOf(await conversation(), mem.data)) {
      var d = mem.data;
      job = { fromId: d.fromId, toId: d.toId, fromPos: d.fromPos, toPos: d.toPos, seq: d.seq };
      state.redo = withoutRange(state.redo, job).concat([job]);
      await saveState(state); // before deleting, so the range can't get lost
    }
    try {
      await storeRemove(state, [id]);
    } catch (e) {
      if (job) { state.redo = withoutRange(state.redo, job); await saveState(state); }
      throw e;
    }
    if (state.latestId === id) {
      var latest = newestAuto(await storeList(state));
      state.latestId = latest ? latest.id : null;
      await saveState(state);
    }
    return !!job;
  }

  // Deletes all memories, shows every message this plugin hid, and starts over.
  async function clearAll(unhide) {
    var state = await loadState();
    if (unhide && state.hiddenIds.length) {
      var conv = await conversation();
      for (var i = 0; i < conv.length; i++) {
        if (conv[i].hidden && state.hiddenIds.indexOf(conv[i].id) >= 0) await setHidden(conv[i], false);
      }
    }
    await storeDrop(state);
    var fresh = emptyState();
    if (!unhide) {
      // Keep summarizing from where we were so hidden messages are not summarized twice.
      fresh.cursorId = state.cursorId; fresh.cursorPos = state.cursorPos;
      fresh.hideCursorId = state.hideCursorId; fresh.hidePos = state.hidePos;
      fresh.hiddenIds = state.hiddenIds;
    }
    await saveState(fresh);
  }

  async function searchMemories(query, limit) {
    var s = settings();
    var state = await loadState();
    if (!state.backend) return [];
    var emb = await embed([query], s);
    return storeSearch(state, emb.spaceId, emb.vectors[0], limit || 10);
  }

  // Re-embeds every memory with the current embedding model (after changing model or source).
  async function reembedAll() {
    var s = settings();
    var state = await loadState();
    var items = await storeList(state);
    if (!items.length) return 0;
    await tavo.file.save(BACKUP_FILE, JSON.stringify({ savedAt: new Date().toISOString(), items: items }), { scope: 'chat', encoding: 'utf8' });
    var emb = await embedMany(items.map(function (i) { return i.text; }), s);
    await storeDrop(state);
    var backend = state.backend;
    state.backend = null;
    if (backend === 'file') state.backend = 'file';
    var entries = items.map(function (it, k) { return { id: it.id, text: it.text, data: it.data, vector: emb.vectors[k] }; });
    await storeUpsert(state, emb.spaceId, entries);
    await saveState(state);
    return items.length;
  }

  async function testEmbedding() {
    var s = settings();
    var started = Date.now();
    var r = await embed([t('test.sample')], s);
    return { dimensions: r.vectors[0].length, spaceId: r.spaceId, ms: Date.now() - started };
  }

  async function exportMemories() {
    var items = await listMemories();
    var json = JSON.stringify({ plugin: 'rolling-memory', exportedAt: new Date().toISOString(), memories: items }, null, 2);
    return tavo.file.export('rolling-memories.json', json, { encoding: 'utf8' });
  }

  async function status() {
    var s = settings();
    var p = await pendingInfo(s);
    var info = { count: 0, spaceId: null };
    try { info = await storeInfo(p.state); } catch (e) { /* none yet */ }
    var missing = 0;
    try {
      missingRanges(p.state, p.conv, await storeList(p.state), s).forEach(function (r) { missing += r.count; });
    } catch (e) { /* unknown */ }
    return {
      backend: p.state.backend,
      count: info.count || 0,
      spaceId: info.spaceId,
      missing: missing,
      total: p.conv.length,
      summarizedUpTo: p.start,
      pending: p.pending,
      untilNext: Math.max(0, s.interval + s.keepRecent - p.pending),
      hiddenByPlugin: p.state.hiddenIds.length
    };
  }

  return {
    t: t,
    errorText: errorText,
    settings: settings,
    loadPrefs: loadPrefs,
    savePrefs: savePrefs,
    withTimeout: withTimeout,
    runSummaries: runSummaries,
    buildRecallText: buildRecallText,
    recallPosition: recallPosition,
    listMemories: listMemories,
    addMemory: addMemory,
    editMemory: editMemory,
    deleteMemory: deleteMemory,
    regenerateMemory: regenerateMemory,
    queueMissing: queueMissing,
    unhideForMemory: unhideForMemory,
    clearAll: clearAll,
    searchMemories: searchMemories,
    reembedAll: reembedAll,
    testEmbedding: testEmbedding,
    testSummaryModel: testSummaryModel,
    exportMemories: exportMemories,
    status: status,
    DEFAULT_PROMPT: DEFAULT_PROMPT,
    DEFAULT_RECALL_TEMPLATE: DEFAULT_RECALL_TEMPLATE
  };
})();
