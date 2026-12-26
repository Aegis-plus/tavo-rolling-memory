/* Rolling Memory — memory browser page (/chat fragment). */
(function () {
  'use strict';
  var t = RM.t;

  var root = document.getElementById('rm-root');
  var body = document.getElementById('rm-body');
  var inner = document.getElementById('rm-inner');
  var statusEl = document.getElementById('rm-status');

  var view = {
    tab: 'memories',
    memories: [],
    expanded: {},
    editingId: null,
    adding: false,
    regenerating: null, // id of the memory being written again
    draft: '', // text being edited or added; survives re-renders and failed saves
    testOpen: false,
    searchQuery: '',
    searchResults: null,
    info: null,
    presets: null,
    prefs: {},
    working: false
  };

  // ---------- helpers ----------

  function el(tag, attrs, children) {
    var n = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        var v = attrs[k];
        if (v === undefined || v === null || v === false) return;
        if (k === 'class') n.className = v;
        else if (k === 'text') n.textContent = v;
        else if (k.slice(0, 2) === 'on') n.addEventListener(k.slice(2), v);
        else n.setAttribute(k, v === true ? '' : v);
      });
    }
    (children || []).forEach(function (c) {
      if (c === null || c === undefined || c === false) return;
      n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    });
    return n;
  }

  function setStatus(text) { statusEl.textContent = text || ''; }

  function formatDate(iso) {
    if (!iso) return '';
    try { return new Date(iso).toLocaleString(tavo.plugin.i18n.locale); } catch (e) { return iso; }
  }

  async function confirmAsk(question, options) {
    try {
      var r = await tavo.utils.ask({ question: question, options: options, allowOther: false });
      return r && r.status === 'answered' ? r.answer : null;
    } catch (e) {
      return null;
    }
  }

  // Runs an action with a busy state and reports errors in the status line.
  async function work(label, fn) {
    if (view.working) return;
    view.working = true;
    setStatus(label);
    render();
    try {
      var msg = await fn();
      setStatus(msg || '');
    } catch (e) {
      setStatus(t('error.generic', { message: RM.errorText(e) }));
    } finally {
      view.working = false;
      render();
    }
  }

  async function refresh() {
    try {
      view.memories = await RM.listMemories();
    } catch (e) {
      view.memories = [];
      setStatus(t('error.generic', { message: RM.errorText(e) }));
    }
    try { view.info = await RM.status(); } catch (e) { view.info = null; }
    render();
  }

  // ---------- rendering ----------

  function renderMemoryCard(m) {
    var d = m.data || {};
    var editing = view.editingId === m.id;
    var meta = el('div', { class: 'rm-meta' }, [
      el('span', { text: '#' + (d.seq || '?') }),
      d.kind === 'manual' ? el('span', { text: t('panel.manual') }) : null,
      d.count ? el('span', { text: t('panel.coversMessages', { count: d.count, from: (d.fromPos || 0) + 1, to: (d.toPos || 0) + 1 }) }) : null,
      el('span', { text: formatDate(d.editedAt || d.regeneratedAt || d.createdAt) }),
      d.editedAt ? el('span', { text: t('panel.edited') }) : d.regeneratedAt ? el('span', { text: t('panel.regenerated') }) : null,
      d.cut ? el('span', { class: 'rm-warn', text: t('panel.cut') }) : null,
      m.undone ? el('span', { class: 'rm-warn', text: t('panel.undone') }) : d.fromId !== undefined && !m.hasMessages && !m.copied ? el('span', { text: t('panel.noMessages') }) : null
    ]);

    if (editing) {
      var area = el('textarea', { class: 'rm-area', 'aria-label': t('panel.editLabel') });
      area.value = view.draft;
      area.addEventListener('input', function () { view.draft = area.value; });
      return el('div', { class: 'rm-item' }, [
        meta, area,
        el('div', { class: 'rm-row' }, [
          el('button', { class: 'rm-btn rm-primary', type: 'button', disabled: view.working, text: t('panel.save'), onclick: function () {
            var text = area.value;
            work(t('status.saving'), async function () {
              await RM.ask('editMemory', m.id, text);
              view.editingId = null;
              await refresh();
              return t('status.saved');
            });
          } }),
          el('button', { class: 'rm-btn', type: 'button', text: t('panel.cancel'), onclick: function () { view.editingId = null; render(); } })
        ])
      ]);
    }

    var expanded = !!view.expanded[m.id];
    var textEl = el('div', { class: 'rm-text rm-tap' + (expanded ? '' : ' rm-clamp'), text: m.text, onclick: function () {
      view.expanded[m.id] = !expanded; render();
    } });

    return el('div', { class: 'rm-item' }, [
      meta, textEl,
      el('div', { class: 'rm-row' }, [
        el('button', { class: 'rm-btn', type: 'button', disabled: view.working || view.regenerating === m.id, text: t('panel.edit'), onclick: function () {
          view.editingId = m.id; view.adding = false; view.draft = m.text; render();
        } }),
        m.hasMessages ? el('button', { class: 'rm-btn', type: 'button', disabled: view.working || view.regenerating, text: t(view.regenerating === m.id ? 'panel.regenerating' : 'panel.regenerate'), onclick: async function () {
          if (d.editedAt) {
            var replace = t('confirm.regenerateYes');
            if ((await confirmAsk(t('confirm.regenerate'), [replace, t('panel.cancel')])) !== replace) return;
          }
          view.regenerating = m.id;
          setStatus(t('status.regenerating'));
          render();
          tavo.plugin.emit('rm-regenerate', { id: m.id });
        } }) : null,
        m.hasMessages ? el('button', { class: 'rm-btn', type: 'button', disabled: view.working, text: t('panel.unhide'), onclick: function () {
          work(t('status.working'), async function () {
            var n = await RM.ask('unhideForMemory', m.id);
            await refresh();
            return t('status.unhidden', { count: n });
          });
        } }) : null,
        el('button', { class: 'rm-btn rm-danger', type: 'button', disabled: view.working || view.regenerating === m.id, text: t('panel.delete'), onclick: async function () {
          var auto = m.hasMessages;
          var onlyDelete = auto ? t('confirm.deleteForget') : t('confirm.deleteOnly');
          var deleteAgain = t('confirm.deleteAgain');
          var options = auto ? [deleteAgain, onlyDelete, t('panel.cancel')] : [onlyDelete, t('panel.cancel')];
          var answer = await confirmAsk(t('confirm.delete'), options);
          if (answer !== onlyDelete && answer !== deleteAgain) return;
          work(t('status.working'), async function () {
            var queued = await RM.ask('deleteMemory', m.id, answer === deleteAgain);
            await refresh();
            if (!queued) return t('status.deleted');
            tavo.plugin.emit('rm-redo', {});
            return t('status.deletedAgain');
          });
        } })
      ])
    ]);
  }

  function renderMemories() {
    var nodes = [];
    if (view.adding) {
      var area = el('textarea', { class: 'rm-area', placeholder: t('panel.addPlaceholder'), 'aria-label': t('panel.add') });
      area.value = view.draft;
      area.addEventListener('input', function () { view.draft = area.value; });
      nodes.push(el('div', { class: 'rm-item' }, [
        area,
        el('div', { class: 'rm-row' }, [
          el('button', { class: 'rm-btn rm-primary', type: 'button', disabled: view.working, text: t('panel.save'), onclick: function () {
            var text = area.value;
            work(t('status.saving'), async function () {
              await RM.ask('addMemory', text);
              view.adding = false;
              await refresh();
              return t('status.saved');
            });
          } }),
          el('button', { class: 'rm-btn', type: 'button', text: t('panel.cancel'), onclick: function () { view.adding = false; render(); } })
        ])
      ]));
    } else {
      nodes.push(el('div', { class: 'rm-row rm-bar' }, [
        el('button', { class: 'rm-btn rm-primary', type: 'button', disabled: view.working, text: t('panel.summarizeNow'), onclick: function () {
          tavo.plugin.emit('rm-summarize-now', {});
          setStatus(t('status.summarizeRequested'));
        } }),
        el('button', { class: 'rm-btn', type: 'button', disabled: view.working, text: t('panel.add'), onclick: function () { view.adding = true; view.editingId = null; view.draft = ''; render(); } })
      ]));
    }
    if (!view.memories.length) {
      nodes.push(el('div', { class: 'rm-empty', text: t('panel.empty') }));
    } else {
      // Newest first.
      view.memories.slice().reverse().forEach(function (m) { nodes.push(renderMemoryCard(m)); });
    }
    return nodes;
  }

  // Testing aid, folded away at the bottom of Tools.
  function renderRecallTest() {
    var input = el('input', { class: 'rm-input', type: 'text', placeholder: t('panel.searchPlaceholder'), 'aria-label': t('tools.testRecall') });
    input.value = view.searchQuery;
    input.addEventListener('input', function () { view.searchQuery = input.value; });
    function go() {
      var q = input.value.trim();
      view.searchQuery = q;
      if (!q) return;
      work(t('status.searching'), async function () {
        view.searchResults = await RM.searchMemories(q, 10);
        return '';
      });
    }
    input.addEventListener('keydown', function (e) { if (e.key === 'Enter') go(); });
    var nodes = [
      el('div', { class: 'rm-row rm-bar', style: 'flex-wrap: nowrap' }, [
        input,
        el('button', { class: 'rm-btn rm-primary', type: 'button', disabled: view.working, text: t('panel.search'), onclick: go })
      ]),
      el('div', { class: 'rm-note', text: t('panel.searchHint') })
    ];
    if (view.searchResults) {
      if (!view.searchResults.length) nodes.push(el('div', { class: 'rm-empty', text: t('panel.noResults') }));
      view.searchResults.forEach(function (r) {
        nodes.push(el('div', { class: 'rm-item' }, [
          el('div', { class: 'rm-meta' }, [
            el('span', { class: 'rm-sim', text: t('panel.similarity', { percent: Math.round(r.similarity * 100) }) }),
            el('span', { text: '#' + ((r.data && r.data.seq) || '?') })
          ]),
          el('div', { class: 'rm-text', text: r.text })
        ]));
      });
    }
    // Remember the state on click: the toggle event comes later, and a redraw in between would fold it again.
    var summary = el('summary', { text: t('tools.testRecall'), onclick: function () { view.testOpen = !summary.parentNode.open; } });
    return el('details', { class: 'rm-fold', open: view.testOpen }, [summary].concat(nodes));
  }

  function renderTools() {
    var info = view.info;
    var s = RM.settings();
    var nodes = [];

    // Status
    if (info) {
      var backendName = info.backend === 'vector' ? t('tools.backendVector') : info.backend === 'file' ? t('tools.backendFile') : t('tools.backendNone');
      nodes.push(el('div', { class: 'rm-section' }, [
        el('h4', { text: t('tools.status') }),
        el('div', { class: 'rm-stats' }, [
          el('span', { text: t('tools.memories') }), el('span', { text: String(info.count) }),
          el('span', { text: t('tools.messages') }), el('span', { text: String(info.total) }),
          el('span', { text: t('tools.summarizedUpTo') }), el('span', { text: String(info.summarizedUpTo) }),
          el('span', { text: t('tools.pending') }), el('span', { text: String(info.pending) }),
          el('span', { text: t('tools.untilNext') }), el('span', { text: s.autoSummarize ? String(info.untilNext) : t('tools.autoOff') }),
          el('span', { text: t('tools.hidden') }), el('span', { text: String(info.hiddenByPlugin) }),
          info.missing ? el('span', { text: t('tools.missing') }) : null, info.missing ? el('span', { text: String(info.missing) }) : null,
          el('span', { text: t('tools.storage') }), el('span', { text: backendName }),
          el('span', { text: t('tools.embedding') }), el('span', { text: s.embeddingSource === 'tavo' ? t('tools.embeddingTavo') : s.embeddingModel }),
          el('span', { text: t('tools.summaryModel') }), el('span', { text: s.summarySource === 'api' ? (s.summaryModel || '—') : t('tools.summaryChat') })
        ]),
        info.reembedStopped ? el('div', { class: 'rm-note rm-warn', text: t('tools.reembedStopped') }) : null,
        info.missing ? el('div', { class: 'rm-row' }, [
          el('button', { class: 'rm-btn rm-primary', type: 'button', disabled: view.working, text: t('tools.fixMissing'), onclick: function () {
            work(t('status.working'), async function () {
              await RM.ask('queueMissing');
              tavo.plugin.emit('rm-redo', {});
              return t('status.summarizeRequested');
            });
          } })
        ]) : null,
        info.missing ? el('div', { class: 'rm-note', text: t('tools.missingNote') }) : null
      ]));
    }

    // Summary preset
    var select = el('select', { class: 'rm-select', 'aria-label': t('tools.preset') }, [
      el('option', { value: '', text: t('tools.presetChat') })
    ]);
    (view.presets || []).forEach(function (p) {
      var o = el('option', { value: String(p.id), text: p.name || String(p.id) });
      select.appendChild(o);
    });
    select.value = view.prefs.presetId !== undefined && view.prefs.presetId !== null ? String(view.prefs.presetId) : '';
    select.addEventListener('change', function () {
      var v = select.value;
      var match = (view.presets || []).find(function (p) { return String(p.id) === v; });
      view.prefs.presetId = v === '' ? null : (match ? match.id : v);
      RM.savePrefs(view.prefs).then(function () { setStatus(t('status.saved')); }, function (e) {
        setStatus(t('error.generic', { message: RM.errorText(e) }));
      });
    });
    nodes.push(el('div', { class: 'rm-section' }, [
      el('h4', { text: t('tools.preset') }), select,
      el('div', { class: 'rm-note', text: t('tools.presetNote') })
    ]));

    // Actions
    function action(label, cls, fn) {
      return el('button', { class: 'rm-btn' + (cls ? ' ' + cls : ''), type: 'button', disabled: view.working, text: label, onclick: fn });
    }
    nodes.push(el('div', { class: 'rm-section' }, [
      el('h4', { text: t('tools.actions') }),
      el('div', { class: 'rm-row' }, [
        action(t('tools.test'), '', function () {
          work(t('status.testing'), async function () {
            var r = await RM.testEmbedding();
            return t('status.testOk', { dimensions: r.dimensions, ms: r.ms });
          });
        }),
        action(t('tools.testSummary'), '', function () {
          work(t('status.testingSummary'), async function () {
            var r = await RM.testSummaryModel();
            return t('status.testSummaryOk', { ms: r.ms, text: r.text.slice(0, 160) });
          });
        }),
        action(t('tools.reembed'), '', async function () {
          var yes = t('confirm.yes');
          if ((await confirmAsk(t('confirm.reembed'), [yes, t('panel.cancel')])) !== yes) return;
          work(t('status.reembedding'), async function () {
            var n = await RM.ask('reembedAll');
            await refresh();
            return t('status.reembedded', { count: n });
          });
        }),
        action(t('tools.export'), '', function () {
          work(t('status.working'), async function () { await RM.exportMemories(); return ''; });
        }),
        action(t('tools.clear'), 'rm-danger', async function () {
          var clearShow = t('confirm.clearAndShow');
          var clearOnly = t('confirm.clearOnly');
          var answer = await confirmAsk(t('confirm.clear'), [clearShow, clearOnly, t('panel.cancel')]);
          if (answer !== clearShow && answer !== clearOnly) return;
          work(t('status.working'), async function () {
            await RM.ask('clearAll', answer === clearShow);
            await refresh();
            return t('status.cleared');
          });
        })
      ]),
      el('div', { class: 'rm-note', text: t('tools.reembedNote') })
    ]));
    nodes.push(renderRecallTest());
    return nodes;
  }

  function render() {
    document.getElementById('rm-title').textContent = t('panel.title');
    document.getElementById('rm-count').textContent = view.memories.length ? '(' + view.memories.length + ')' : '';
    var closeBtn = document.getElementById('rm-close');
    closeBtn.setAttribute('aria-label', t('panel.close'));
    closeBtn.title = t('panel.close');
    root.setAttribute('aria-label', t('panel.title'));

    var labels = { memories: t('panel.tabMemories'), tools: t('panel.tabTools') };
    Array.prototype.forEach.call(root.querySelectorAll('.rm-tab'), function (b) {
      var key = b.getAttribute('data-tab');
      b.textContent = labels[key];
      b.setAttribute('aria-selected', String(view.tab === key));
    });

    var scroll = body.scrollTop;
    inner.textContent = '';
    var nodes = view.tab === 'tools' ? renderTools() : renderMemories();
    nodes.forEach(function (n) { inner.appendChild(n); });
    body.scrollTop = scroll;
  }

  // ---------- page layout & look ----------

  // Tavo's top bar is not clickable for plugins, so the page content starts below it.
  // Insets are all measured from the screen edge: use the largest one, never the sum.
  function layout() {
    var i = {};
    try { i = tavo.ui.getInsets() || {}; } catch (e) { /* older Tavo */ }
    root.style.setProperty('--rm-top', Math.max(i.topSafe || 0, i.topBar || 0) + 'px');
    root.style.setProperty('--rm-bottom', Math.max(i.bottomSafe || 0, i.bottomInput || 0) + 'px');
  }

  // Tavo has no documented way to read light/dark mode. Light text in the chat
  // bubbles means a dark theme; without bubbles, follow the system.
  function isDark() {
    var choice = tavo.plugin.config.get('pageTheme');
    if (choice === 'dark' || choice === 'light') return choice === 'dark';
    var bubble = document.querySelector('.tavo-character-bubble-content, .tavo-bubble-content');
    var rgb = bubble && getComputedStyle(bubble).color.match(/^rgba?\((\d+), (\d+), (\d+)/);
    if (rgb) return 0.299 * rgb[1] + 0.587 * rgb[2] + 0.114 * rgb[3] > 140;
    return !window.matchMedia || window.matchMedia('(prefers-color-scheme: dark)').matches;
  }

  window.addEventListener('resize', function () { if (!root.hidden) layout(); });
  try {
    tavo.ui.onInsetsChanged(function () { if (!root.hidden) layout(); });
  } catch (e) { /* older Tavo */ }

  // ---------- open / close ----------

  async function open() {
    layout();
    root.classList.toggle('rm-dark', isDark());
    if (root.hidden) {
      root.classList.add('rm-enter');
      root.hidden = false;
    }
    render();
    try { view.prefs = await RM.loadPrefs(); } catch (e) { view.prefs = {}; }
    try { view.presets = await tavo.preset.all(); } catch (e) { view.presets = []; }
    await refresh();
  }

  function close() {
    root.hidden = true;
    root.classList.remove('rm-enter');
    view.editingId = null;
    view.adding = false;
    setStatus('');
  }

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && !root.hidden) close();
  });
  document.getElementById('rm-close').addEventListener('click', close);
  Array.prototype.forEach.call(root.querySelectorAll('.rm-tab'), function (b) {
    b.addEventListener('click', function () {
      view.tab = b.getAttribute('data-tab');
      setStatus('');
      body.scrollTop = 0;
      if (view.tab === 'tools') refresh(); else render();
    });
  });

  tavo.plugin.on('rm-toggle', function (data) {
    if (data && data.open === false) close();
    else if (root.hidden || (data && data.open)) open();
    else close();
  });
  tavo.plugin.on('rm-changed', function (data) {
    data = data || {};
    if (data.regenerated && data.regenerated === view.regenerating) view.regenerating = null;
    if (data.status !== undefined && !root.hidden) setStatus(data.status);
    if (!root.hidden && !view.editingId && !view.adding) refresh();
  });
  tavo.plugin.i18n.onChange(function () { render(); });
})();
