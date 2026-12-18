// Fast static checks: every JavaScript file parses, the TypeScript scripts typecheck under --strict,
// and firestore.rules passes the Firebase security-rules linter.
//   npm run check
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const files = ['server.js', ...['api', 'lib', 'public', 'tests', 'scripts/fixtures'].flatMap((dir) =>
  fs.readdirSync(path.join(ROOT, dir)).filter((f) => f.endsWith('.js')).map((f) => path.join(dir, f)))];
let failed = 0;
for (const f of files) {
  const r = spawnSync(process.execPath, ['--check', f], { cwd: ROOT, encoding: 'utf8' });
  if (r.status !== 0) { failed++; console.log(`✗ ${f}\n${r.stderr.trim()}`); }
}
console.log(`${files.length - failed}/${files.length} JavaScript files parse`);
const tsc = spawnSync(process.execPath, [require.resolve('typescript/bin/tsc'), '-p', 'scripts'], { cwd: ROOT, encoding: 'utf8' });
if (tsc.status !== 0) { failed++; console.log(tsc.stdout.trim() || tsc.stderr.trim()); }
else console.log('scripts/*.ts typecheck under --strict');
// Firestore security rules. eslint.config.mjs ignores every source directory and loads only
// @firebase/eslint-plugin-security-rules, so this lints firestore.rules and nothing else. The plugin
// reports findings as warnings, so --max-warnings 0 is what makes a finding fail the check.
const eslintPkg = require.resolve('eslint/package.json');
const eslintBin = require(eslintPkg).bin;
const eslintPath = path.join(path.dirname(eslintPkg), typeof eslintBin === 'string' ? eslintBin : eslintBin.eslint);
const rules = spawnSync(process.execPath, [eslintPath, 'firestore.rules', '--max-warnings', '0'], { cwd: ROOT, encoding: 'utf8' });
if (rules.status !== 0) { failed++; console.log(rules.stdout.trim() || rules.stderr.trim()); }
else console.log('firestore.rules passes the Firebase security-rules linter');

process.exit(failed ? 1 : 0);
