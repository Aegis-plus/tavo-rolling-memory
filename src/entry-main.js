/* Rolling Memory — entry: automatic summaries, recall, and menu actions. */
(function () {
  'use strict';
  var t = RM.t;
  var busy = false;
  var redoWaiting = false; // asked for while another job was running
  var generating = false;
  var timer = null;
  var lastErrorToastAt = 0;

  function toast(text) {
    try { tavo.utils.toast(text); } catch (e) { /* ignore */ }
  }

  // Avoid a wall of identical error toasts: at most one per minute.
  function toastError(key, e) {
    console.warn('[rolling-memory]', key, e);
    if (!RM.settings().notify) return;
    var now = Date.now();
    if (now - lastErrorToastAt < 60000) return;
    lastErrorToastAt = now;
    toast(t(key, { message: RM.errorText(e) }));
  }

  // Tells the page to reload. data: {status: text to show, regenerated: memory id}
  function changed(data) {
    try { tavo.plugin.emit('rm-changed', data || {}); } catch (e) { /* panel may be closed */ }
  }

  // mode: 'auto', 'manual' (Summarize now) or 'redo' (only messages whose memory was deleted)
  async function summarize(mode) {
    var asked = mode !== 'auto';
    if (busy) {
      if (mode === 'redo') redoWaiting = true;
      else if (asked) { toast(t('toast.busy')); changed({ status: t('toast.busy') }); }
      return;
    }
    busy = true;
    var s = RM.settings();
    try {
      var r = await RM.runSummaries({
        manual: mode === 'manual',
        redoOnly: mode === 'redo',
        onBatch: function (count) {
          if (s.notify || asked) toast(t('toast.summarizing', { count: count }));
        }
      });
      if (r.made > 0) {
        var saved = r.cut ? t('toast.savedCut') : t('toast.saved', { count: r.made });
        if (s.notify || asked) toast(saved);
        changed(asked ? { status: saved } : null);
      } else if (asked) {
        var nothing = mode === 'manual' ? t('toast.nothingToSummarize', { keep: s.keepRecent }) : '';
        if (nothing) toast(nothing);
        changed({ status: nothing });
      }
    } catch (e) {
      if (e && e.code === 'chat_changed') return; // the other chat has its own turn
      if (asked) toast(t('error.summarize', { message: RM.errorText(e) }));
      else toastError('error.summarize', e);
      changed(asked ? { status: t('error.summarize', { message: RM.errorText(e) }) } : null);
    } finally {
      release();
    }
  }

  function release() {
    busy = false;
    if (redoWaiting) { redoWaiting = false; summarize('redo'); }
  }

  async function regenerate(id) {
    if (busy) {
      toast(t('toast.busy'));
      changed({ status: t('toast.busy'), regenerated: id });
      return;
    }
    busy = true;
    var text;
    try {
      var r = await RM.regenerateMemory(id);
      text = r.cut ? t('toast.savedCut') : t('toast.regenerated');
    } catch (e) {
      text = t('error.regenerate', { message: RM.errorText(e) });
    }
    toast(text);
    changed({ status: text, regenerated: id });
    release();
  }

  function schedule(ms) {
    clearTimeout(timer);
    timer = setTimeout(function () {
      if (!RM.settings().autoSummarize) return;
      if (generating || busy) { schedule(5000); return; }
      summarize('auto');
    }, ms);
  }

  // ----- recall: add relevant memories to each AI request -----
  tavo.plugin.on('generation:prepare', async function (event) {
    generating = true;
    var s = RM.settings();
    if (!s.recallEnabled || typeof event.addContext !== 'function') return;
    var query = String(event.text || '').trim();
    // If messages were just deleted, stop using their memories before this reply.
    try { await RM.withTimeout(RM.sync(), 2000); } catch (e) { /* recall with what we know */ }
    try {
      if (!query) {
        var lastMsgs = await tavo.message.find(-2);
        query = (lastMsgs || []).map(function (m) { return m.content || ''; }).join('\n').trim();
      }
      var text = await RM.withTimeout(RM.buildRecallText(query.slice(0, 4000), s), s.timeoutMs);
      if (text) event.addContext({ text: text, role: 'system', position: RM.recallPosition(s) });
    } catch (e) {
      if (e && e.partialText) event.addContext({ text: e.partialText, role: 'system', position: RM.recallPosition(s) });
      toastError('error.recall', e);
    }
  });

  function generationEnded() {
    generating = false;
    schedule(3000);
  }
  tavo.plugin.on('generation:success', generationEnded);
  tavo.plugin.on('generation:error', function () { generating = false; });
  tavo.plugin.on('generation:cancelled', generationEnded);

  // ----- automatic summaries -----
  // Notice added and deleted messages soon, also when automatic summaries are off.
  var syncTimer = null;
  function syncSoon() {
    clearTimeout(syncTimer);
    syncTimer = setTimeout(function () {
      RM.sync().catch(function (e) { console.warn('[rolling-memory] sync', e); });
    }, 300);
  }
  tavo.plugin.on('message:added', function () { syncSoon(); schedule(4000); });
  tavo.plugin.on('message:deleted', syncSoon);
  tavo.plugin.on('chat:opened', function () { syncSoon(); schedule(2500); });

  // ----- menu actions -----
  tavo.plugin.onInputAction('summarize-now', function () { summarize('manual'); });
  tavo.plugin.onInputAction('open-memories', function () { tavo.plugin.emit('rm-toggle', { open: true }); });
  tavo.plugin.onSidebarAction('memories', function () { tavo.plugin.emit('rm-toggle', { open: true }); });

  RM.serve();

  // The page asks the entry to do this, so only one summary job runs at a time.
  tavo.plugin.on('rm-summarize-now', function () { summarize('manual'); });
  tavo.plugin.on('rm-redo', function () { summarize('redo'); });
  tavo.plugin.on('rm-regenerate', function (data) { regenerate(data.id); });

  syncSoon();
  schedule(2500);
})();
