// Renders the memory panel in Chromium with a fake Tavo and takes screenshots.
const { chromium } = require('playwright');
const fs = require('fs'); const path = require('path');
const PKG = path.join(__dirname, '..', 'dist', 'package');
const panel = fs.readFileSync(path.join(PKG, 'ui', 'panel.html'), 'utf8');
const en = fs.readFileSync(path.join(PKG, 'locales', 'en.json'), 'utf8');
const mock = `<script>
const en = ${en};
const H = {}; const vars = {chat:{}, global:{}};
const mems = [
 {id:'a', text:'Aria and the user explored the dark cave beneath Westhollow and found a silver sword guarded by a sleeping wyrm. Aria promised to keep the sword secret from the guild.', data:{seq:1,kind:'auto',fromId:1,toId:20,fromPos:0,toPos:19,count:20,createdAt:'2026-12-20T10:00:00Z'}},
 {id:'b', text:'They reached the village of Emberfall. The innkeeper Doran warned them about a red dragon. Aria admitted she is afraid of fire.', data:{seq:2,kind:'auto',fromId:21,toId:40,fromPos:20,toPos:39,count:20,createdAt:'2026-12-21T09:00:00Z'}},
 {id:'c', text:'Aria is afraid of spiders.', data:{seq:3,kind:'manual',createdAt:'2026-12-21T09:30:00Z'}}];
mems.push({id:'d', text:'They left the village and', data:{seq:4,kind:'auto',fromId:41,toId:50,fromPos:40,toPos:49,count:10,createdAt:'2026-12-22T09:00:00Z',editedAt:'2026-12-22T10:00:00Z',cut:true}});
mems.push({id:'e', text:'They sailed away.', data:{seq:5,kind:'auto',fromId:70,toId:80,fromPos:50,toPos:60,count:11,createdAt:'2026-12-22T11:00:00Z'}});
vars.chat.rolling_memory_state = {seq:5, undone:['e'], backend:'vector', cursorId:50, cursorPos:49, hiddenIds:[], latestId:'d'};
window.fetch = async () => { throw new Error('offline'); }; // never touch the network
window.tavo = {
 plugin:{ on:(t,h)=>{(H[t]=H[t]||[]).push(h)}, emit:(t,d)=>(H[t]||[]).forEach(h=>h(d)), config:{get:()=>null},
   i18n:{locale:'en', t:(k,p)=>(en[k]||k).replace(/\\{(\\w+)\\}/g,(m,n)=>p&&n in p?p[n]:m), onChange(){}}},
 variable:{ get:async(n,s='chat')=>vars[s][n], set:async(n,v,s='chat')=>{vars[s][n]=v}, unset:async()=>true },
 vector:{ collection:()=>({ search:async()=>mems.map((m,i)=>({...m,distance:.4+i*.15})), list:async()=>({items:mems,nextCursor:null}), info:async()=>({count:3,embeddingSpaceId:'rm_x_64',dimensions:64}), get:async(id)=>mems.find(m=>m.id===id), remove:async(ids)=>{ids.forEach(i=>mems.splice(mems.findIndex(m=>m.id===i),1))} }) },
 message:{ find:async()=>Array.from({length:62},(_,i)=>({id:i+1,role:i%2?'assistant':'user',content:'x',hidden:i<36})) },
 preset:{ all:async()=>[{id:1,name:'Default'},{id:2,name:'Summarizer (cheap model)'}] },
 ui:{ getInsets:()=>({topSafe:20,topBar:64,bottomInput:70,bottomSafe:20}), onInsetsChanged(){} },
 utils:{ ask:async(q)=>{ window.asked=q; const o=window.pick&&q.options.find(x=>x.includes(window.pick)); return o?{status:'answered',answer:o}:{status:'cancelled'}; }, toast(){} },
};
</script>`;
const page = (fg, bg) => `<!doctype html><html><head><meta name="viewport" content="width=device-width"></head><body style="margin:0;background:${bg};color:${fg};height:100vh">
<div style="position:fixed;z-index:99999;inset:0 0 auto 0;height:64px;background:${bg};display:flex;align-items:end;padding:12px;box-sizing:border-box">TAVO TOP BAR</div>
<div class="tavo-character-bubble-content" style="margin:90px 16px;color:${fg}">A chat message</div>
<div class="tavo-composer" style="position:fixed;z-index:99999;inset:auto 0 0 0;height:70px;background:${bg}">TAVO INPUT</div>${mock}${panel}</body></html>`;
const assert = require('assert');
(async () => {
  const out = process.argv[2];
  const browser = await chromium.launch();
  const errors = [];
  for (const [name, fg, bg, width] of [['dark', '#eee', '#111', 390], ['light', '#222', '#fff', 390], ['wide', '#eee', '#111', 1100]]) {
    const p = await browser.newPage({ viewport: { width, height: 844 } }); p.setDefaultTimeout(5000);
    p.on('pageerror', e => errors.push(e.message)); p.on('console', m => m.type() === 'error' && errors.push(m.text()));
    await p.setContent(page(fg, bg));
    assert.ok(await p.isHidden('#rm-root'), 'closed at start');
    await p.evaluate(() => RM.serve()); // the entry script's part
    const open = async () => { await p.evaluate(() => tavo.plugin.emit('rm-toggle', { open: true })); await p.waitForTimeout(350); };
    await open();
    const box = await p.locator('#rm-root').boundingBox();
    assert.deepStrictEqual([box.x, box.y, box.width, box.height], [0, 0, width, 844], 'fills the chat screen');
    assert.ok((await p.locator('#rm-close').boundingBox()).y >= 64, 'back button is below the top bar');
    assert.strictEqual(await p.evaluate(() => document.getElementById('rm-root').classList.contains('rm-dark')), name !== 'light', 'matches chat colors');
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways scroll');
    await p.screenshot({ path: path.join(out, `page-${name}-memories.png`) });
    // A failed save must keep the edited text (the fake Tavo has no embedding API).
    await p.locator('.rm-item').getByText('Edit', { exact: true }).first().click();
    await p.fill('.rm-area', 'My careful rewrite');
    await p.click('text=Save'); await p.waitForTimeout(300);
    assert.strictEqual(await p.inputValue('.rm-area'), 'My careful rewrite', 'draft kept after a failed save');
    await p.screenshot({ path: path.join(out, `page-${name}-edit.png`) });
    await p.click('text=Cancel');
    // Regenerate: asks first for an edited memory, then waits for the entry script.
    await p.evaluate(() => { window.sent = []; ['rm-regenerate', 'rm-redo'].forEach(n => tavo.plugin.on(n, d => sent.push([n, d]))); });
    const item = (text) => p.locator('.rm-item', { hasText: text });
    await item('They left the village').getByText('Regenerate', { exact: true }).click(); await p.waitForTimeout(50);
    assert.deepStrictEqual(await p.evaluate(() => sent), [], 'cancelled');
    await p.evaluate(() => { pick = 'Replace'; });
    await item('They left the village').getByText('Regenerate', { exact: true }).click(); await p.waitForTimeout(50);
    assert.deepStrictEqual(await p.evaluate(() => sent), [['rm-regenerate', { id: 'd' }]]);
    assert.ok(await item('They left the village').getByText('Delete').isDisabled(), 'locked while regenerating');
    await p.screenshot({ path: path.join(out, `page-${name}-regenerate.png`) });
    await p.evaluate(() => tavo.plugin.emit('rm-changed', { status: 'Done.', regenerated: 'd' })); await p.waitForTimeout(100);
    assert.strictEqual(await p.innerText('#rm-status'), 'Done.');
    assert.strictEqual(await p.getByText('Regenerating…').count(), 0);
    assert.strictEqual(await item('spiders').getByText('Regenerate').count(), 0, 'not for memories added by hand');
    assert.ok(await item('They left the village').getByText('Looks cut off').isVisible());
    assert.ok(await item('sailed away').getByText('Not used').isVisible());
    assert.strictEqual(await item('sailed away').getByText('Regenerate').count(), 0);
    // Delete only leaves a gap, which Tools offers to fill.
    await p.evaluate(() => { sent = []; pick = 'Delete only'; });
    await item('They left the village').getByText('Delete').click(); await p.waitForTimeout(100);
    assert.strictEqual(await p.evaluate(() => asked.options.length), 3);
    await p.evaluate(() => { pick = 'summarize its messages again'; });
    await item('explored the dark cave').getByText('Delete').click(); await p.waitForTimeout(100);
    assert.deepStrictEqual(await p.evaluate(() => sent.map(x => x[0])), ['rm-redo']);
    assert.strictEqual(await p.locator('.rm-item').count(), 3);
    await p.click('[data-tab="tools"]'); await p.waitForTimeout(300);
    assert.ok(await p.isVisible('text=Summarize missing messages'));
    await p.screenshot({ path: path.join(out, `page-${name}-tools.png`) });
    // Recall test: folded by default, stays open and keeps the text after a run.
    assert.strictEqual(await p.locator('.rm-tab').count(), 2, 'two tabs');
    assert.ok(await p.isHidden('.rm-fold input'), 'recall test is folded');
    await p.click('.rm-fold summary');
    await p.evaluate(() => { window.realFetch = window.fetch; window.fetch = async () => ({ ok: true, status: 200, text: async () => '{"data":[{"index":0,"embedding":[1,2]}]}' }); });
    await p.fill('.rm-fold input', 'the sword'); await p.keyboard.press('Enter'); await p.waitForTimeout(300);
    assert.strictEqual(await p.locator('.rm-fold .rm-item').count(), 2, 'recall test shows results');
    assert.strictEqual(await p.inputValue('.rm-fold input'), 'the sword');
    await p.evaluate(() => { window.fetch = window.realFetch; });
    // The last control can be scrolled clear of the input bar.
    await p.evaluate(() => { const b = document.getElementById('rm-body'); b.scrollTop = b.scrollHeight; });
    const last = await p.locator('.rm-fold .rm-item').last().boundingBox();
    const m = await p.evaluate(() => { const b = document.getElementById('rm-body'); return [b.scrollTop, b.scrollHeight, b.clientHeight, document.querySelector('.rm-fold').open, document.getElementById('rm-status').textContent]; });
    assert.ok(last.y + last.height <= 844 - 70, 'content clears the input bar: ' + JSON.stringify({ name, last, m }));
    await p.screenshot({ path: path.join(out, `page-${name}-test.png`) });
    await p.click('#rm-close');
    assert.ok(await p.isHidden('#rm-root'), 'back closes the page');
    await open(); await p.keyboard.press('Escape');
    assert.ok(await p.isHidden('#rm-root'), 'Escape closes the page');
    await p.close();
  }
  await browser.close();
  assert.deepStrictEqual(errors, []);
  console.log('PASS memories page');
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
