// Builds dist/rolling-memory.tpg from src/ and checks the package against Tavo's rules.
// Usage: node build.js
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { execFileSync } = require('child_process');

const SRC = path.join(__dirname, 'src');
const OUT = path.join(__dirname, 'dist', 'package');
const TPG = path.join(__dirname, 'dist', 'rolling-memory.tpg');
const read = (f) => fs.readFileSync(path.join(SRC, f), 'utf8');

const core = read('core.js');
const entryMain = read('entry-main.js');
const panelMain = read('panel-main.js');
const panelTpl = read('panel.html');
const en = JSON.parse(read('locales/en.json'));

// Pull the default prompts out of core.js so the manifest defaults match the code.
const sandbox = { tavo: {}, console, setTimeout, clearTimeout };
vm.createContext(sandbox);
vm.runInContext(core + '\nthis.RM = RM;', sandbox);
const RM = sandbox.RM;

let manifestText = read('manifest.json')
  .replace('"__DEFAULT_PROMPT__"', JSON.stringify(RM.DEFAULT_PROMPT))
  .replace('"__DEFAULT_RECALL_TEMPLATE__"', JSON.stringify(RM.DEFAULT_RECALL_TEMPLATE));
const manifest = JSON.parse(manifestText);

const entryJs = core + '\n' + entryMain;
const panelHtml = panelTpl.replace('/*__CORE__*/', () => core).replace('/*__PANEL__*/', () => panelMain);

// ---------- checks ----------
const problems = [];
function check(cond, msg) { if (!cond) problems.push(msg); }

// Every i18n key used in code exists in en.json.
for (const [name, code] of [['core.js', core], ['entry-main.js', entryMain], ['panel-main.js', panelMain]]) {
  for (const m of code.matchAll(/\bt\(\s*'([^']+)'/g)) {
    // Keys like 'error.http.' + kind are completed at runtime with 'embedding' or 'summary'.
    const keys = m[1].endsWith('.') ? [m[1] + 'embedding', m[1] + 'summary'] : [m[1]];
    for (const k of keys) check(k in en, `${name}: missing locale key "${k}"`);
  }
}
// Every $t in the manifest exists, and text limits hold.
function walk(node, where) {
  if (Array.isArray(node)) return node.forEach((n, i) => walk(n, `${where}[${i}]`));
  if (node && typeof node === 'object') {
    if (Object.keys(node).length === 1 && '$t' in node) { check(node.$t in en, `manifest ${where}: missing key "${node.$t}"`); return; }
    for (const k of Object.keys(node)) walk(node[k], `${where}.${k}`);
  }
}
walk(manifest, 'manifest');
const L = (v) => (v && v.$t ? en[v.$t] : v) || '';
check(/^[a-z0-9._-]+$/.test(manifest.id), 'id format');
check(/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(manifest.version), 'version must be SemVer');
check(manifest.author.length >= 1 && manifest.author.length <= 32, 'author 1-32 chars');
check(L(manifest.name).length <= 64, 'name <= 64');
check(L(manifest.description).length >= 200 && L(manifest.description).length <= 10000, 'description 200-10000');
check(L(manifest.releaseNotes).length <= 5000, 'releaseNotes <= 5000');
const c = manifest.contributes;
for (const a of [...c.inputActions, ...c.sidebar]) {
  const l = L(a.label);
  check(l.length >= 1 && l.length <= 48 && !l.includes('\n'), `action label "${l}" must be 1-48 chars`);
}
for (const f of c.settings.schema) {
  // Tavo's docs also list header, info, divider and break, but Tavo Hub refused 'header' on upload.
  check(['switch', 'select', 'slider', 'text', 'textarea'].includes(f.type), `settings type may be refused by Tavo Hub: ${f.type}`);
  if (f.label) check(L(f.label).length <= 80, `settings label too long: ${f.key || f.type}`);
  if (f.description) check(L(f.description).length <= 500, `settings description too long (${L(f.description).length}): ${f.key}`);
  if (f.text) check(L(f.text).length <= 500, `info text too long: ${L(f.text).length}`);
  if (f.options) for (const o of f.options) check(L(o.label).length <= 80, `option label too long: ${f.key}`);
  if (f.type === 'slider') check(f.max > f.min && f.default >= f.min && f.default <= f.max, `slider range: ${f.key}`);
}
// The plugin list shows the first 120 characters of the description.
check(L(manifest.description).split('\n')[0].length <= 120, 'first line of the description must fit in 120 characters');
// Images.
const images = [manifest.cover, ...c.inputActions.map((a) => a.icon)].filter(Boolean);
for (const f of images) {
  const file = path.join(SRC, f);
  check(fs.existsSync(file), `missing image: ${f}`);
  if (fs.existsSync(file)) check(fs.statSync(file).size <= 256 * 1024, `image over 256 KB: ${f}`);
}
// Code syntax.
for (const [name, code] of [['entry.js', entryJs], ['panel script', core + '\n' + panelMain]]) {
  try { new vm.Script(code, { filename: name }); } catch (e) { problems.push(`${name}: syntax error: ${e.message}`); }
}

if (problems.length) {
  console.error('Build failed:\n- ' + problems.join('\n- '));
  process.exit(1);
}

// ---------- write & zip ----------
fs.rmSync(path.join(__dirname, 'dist'), { recursive: true, force: true });
fs.mkdirSync(path.join(OUT, 'ui'), { recursive: true });
fs.mkdirSync(path.join(OUT, 'locales'), { recursive: true });
fs.writeFileSync(path.join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
fs.writeFileSync(path.join(OUT, 'entry.js'), entryJs);
fs.writeFileSync(path.join(OUT, 'ui', 'panel.html'), panelHtml);
fs.writeFileSync(path.join(OUT, 'locales', 'en.json'), JSON.stringify(en, null, 2) + '\n');

for (const f of images) {
  fs.mkdirSync(path.dirname(path.join(OUT, f)), { recursive: true });
  fs.copyFileSync(path.join(SRC, f), path.join(OUT, f));
}

execFileSync('python3', ['-c', `
import zipfile, os, sys
out, root = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as z:
    for d, _, files in os.walk(root):
        for f in sorted(files):
            full = os.path.join(d, f)
            z.write(full, os.path.relpath(full, root).replace(os.sep, '/'))
`, TPG, OUT]);
console.log('Built ' + path.relative(__dirname, TPG));
