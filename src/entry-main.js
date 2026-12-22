/* Rolling Memory — entry: automatic summaries, recall, and menu actions. */
(function () {
  'use strict';
  var t = RM.t;
  var busy = false;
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

  function changed() {
    try { tavo.plugin.emit('rm-changed', {}); } catch (e) { /* panel may be closed */ }
  }

  async function summarize(manual) {
    if (busy) {
      if (manual) toast(t('toast.busy'));
      return;
    }
    busy = true;
    var s = RM.settings();
    try {
      var made = await RM.runSummaries({
        manual: manual,
        onBatch: function (n, count) {
          if (s.notify || manual) toast(t('toast.summarizing', { count: count }));
        }
      });
      if (made > 0) {
        if (s.notify || manual) toast(t('toast.saved', { count: made }));
        changed();
      } else if (manual) {
        toast(t('toast.nothingToSummarize', { keep: s.keepRecent }));
      }
    } catch (e) {
      if (manual) toast(t('error.summarize', { message: RM.errorText(e) }));
      else toastError('error.summarize', e);
      changed();
    } finally {
      busy = false;
    }
  }

  function schedule(ms) {
    clearTimeout(timer);
    timer = setTimeout(function () {
      if (!RM.settings().autoSummarize) return;
      if (generating || busy) { schedule(5000); return; }
      summarize(false);
    }, ms);
  }

  // ----- recall: add relevant memories to each AI request -----
  tavo.plugin.on('generation:prepare', async function (event) {
    generating = true;
    var s = RM.settings();
    if (!s.recallEnabled || typeof event.addContext !== 'function') return;
    var query = String(event.text || '').trim();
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
  tavo.plugin.on('message:added', function () { schedule(4000); });
  tavo.plugin.on('chat:opened', function () { schedule(2500); });

  // ----- menu actions -----
  tavo.plugin.onInputAction('summarize-now', function () { summarize(true); });
  tavo.plugin.onInputAction('open-memories', function () { tavo.plugin.emit('rm-toggle', { open: true }); });
  tavo.plugin.onSidebarAction('memories', function () { tavo.plugin.emit('rm-toggle', { open: true }); });

  // The panel asks the entry to summarize, so only one summary job runs at a time.
  tavo.plugin.on('rm-summarize-now', function () { summarize(true); });

  schedule(2500);
})();
