// Score test files against the same code with the same deliberate bugs (Verity Ladder's mutation engine).
// Works in a scratch folder: the code is saved as target_mod.py and the tests' imports point to it.
// usage: node score_tests.js <python> <importPath> <codeFile> <maxMutants> <label=testfile>...
const fs = require('fs'), os = require('os'), path = require('path'), { execSync } = require('child_process');
const { makeMutants } = require('../../out/core/mutate.js');
const [py, importPath, codeFile, maxS, ...sets] = process.argv.slice(2);
const code = fs.readFileSync(codeFile, 'utf8');
const work = fs.mkdtempSync(path.join(os.homedir(), 'mutwork-'));
const target = path.join(work, 'target_mod.py');
const pytest = (file, extra = '') => {
  try {
    return { ok: true, out: execSync(`${py} -m pytest ${file} -q -p no:cacheprovider ${extra}`, {
      cwd: work, timeout: 30000, stdio: 'pipe',
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', PYTHONPYCACHEPREFIX: fs.mkdtempSync(path.join(work, 'pyc-')) } }).toString() };
  } catch (e) { return { ok: false, out: String(e.stdout || '') + String(e.stderr || '') }; }
};
try {
  fs.writeFileSync(path.join(work, 'conftest.py'), '');
  const mutants = makeMutants(code, 'python', 1, 1e9, Number(maxS));
  console.log(`code: ${path.basename(codeFile)}  mutants: ${mutants.length}`);
  for (const s of sets) {
    const i = s.indexOf('='); const label = s.slice(0, i), file = s.slice(i + 1);
    const test = `test_${label.replace(/\W+/g, '_')}.py`;
    fs.writeFileSync(path.join(work, test), fs.readFileSync(file, 'utf8').split(importPath).join('target_mod'));
    fs.writeFileSync(target, code);
    const base = pytest(test, '-rf').out;
    const failing = [...base.matchAll(/^FAILED (\S+)/gm)].map((m) => m[1]);
    const passed = Number((base.match(/(\d+) passed/) || [0, 0])[1]);
    if (!passed) { console.log(`${label}: could not run on this code: ${base.trim().split('\n').slice(-2).join(' ')}`); continue; }
    const deselect = failing.map((f) => `--deselect '${f}'`).join(' ') + ' -x';
    let caught = 0; const missed = [];
    for (const m of mutants) {
      fs.writeFileSync(target, m.text);
      if (!pytest(test, deselect).ok) caught++; else missed.push(`L${m.line} ${m.change}: ${m.after}`);
    }
    console.log(`${label}: ${passed} pass, ${failing.length} fail on this code; caught ${caught}/${mutants.length} (${Math.round(100 * caught / mutants.length)}%)`);
    for (const m of missed) console.log(`   missed ${m}`);
  }
} finally { fs.rmSync(work, { recursive: true, force: true }); }
