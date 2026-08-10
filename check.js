// Syntax-checks every source file. `node --check` silently exits 0 on a .js
// file containing `import` — it abandons the CommonJS parse when it sees ESM
// syntax without validating anything — so browser modules are copied to .mjs
// first, which is the only way the check actually runs.
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gamemap-check-'));
let failed = 0;

function check(label, file) {
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
    console.log('ok   ' + label);
  } catch (err) {
    console.error('FAIL ' + label + '\n' + (err.stderr || '').toString().trim());
    failed++;
  }
}

for (const name of fs.readdirSync('js').filter((f) => f.endsWith('.js'))) {
  const copy = path.join(tmp, name.replace(/\.js$/, '.mjs'));
  fs.copyFileSync(path.join('js', name), copy);
  check('js/' + name, copy);
}

check('server.js', 'server.js');
check('check.js', 'check.js');

// tools/ is CommonJS like the server, so it checks directly.
for (const name of fs.readdirSync('tools').filter((f) => f.endsWith('.js'))) {
  check('tools/' + name, path.join('tools', name));
}

for (const dir of ['data/games', 'data/candidates']) {
  if (!fs.existsSync(dir)) continue;
  for (const name of fs.readdirSync(dir).filter((f) => f.endsWith('.json'))) {
    const file = path.join(dir, name);
    try {
      JSON.parse(fs.readFileSync(file, 'utf8'));
      console.log('ok   ' + file);
    } catch (err) {
      console.error('FAIL ' + file + ': ' + err.message);
      failed++;
    }
  }
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(failed ? `\n${failed} file(s) failed` : '\nall files ok');
process.exit(failed ? 1 : 0);
