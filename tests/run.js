// Runs gather's browser test suites against a fresh local server (in-memory store, no database needed).
//
//   npm test                 # every suite
//   npm test -- round6 mod   # just these
//   GATHER_URL=https://… npm test   # against a running deployment instead of a local server
//
// A suite fails if it exits non-zero, prints a FAIL line, or reports a page/console error that isn't
// known network noise (Twitch's chat socket being blocked in a sandbox).
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(__dirname, 'out');
const ALL = ['security', 'verify', 'vclient', 'seat', 'ledger', 'sellvoice', 'auctioneer', 'commerce', 'formats', 'groupbuy', 'drops', 'pricegame', 'auction', 'popchat', 'hand', 'sam', 'clips', 'creator-ai', 'v16-suite', 'v17-suite', 'v18-suite', 'v19-suite', 'fxfollow', 'handle', 'v5', 'journey', 'watch', 'pay', 'store', 'voice', 'ai', 'dojo-boundary', 'studio-current-navigation', 'acct', 'turn', 'live', 'livebuiltin', 'e2e', 'feat', 'mod', 'twitch', 'round', 'round4', 'round5', 'round6', 'google', 'subs', 'gaming', 'shaders', 'panels'];
const NOISE = /irc-ws\.chat\.twitch\.tv|tunnel via proxy|ERR_TUNNEL|ERR_PROXY|gis is not defined|status of 403|\[GSI_LOGGER\]/; // Google rejects the stand-in client ID, or the sandbox blocks its frame
const pick = process.argv.slice(2).filter((a) => ALL.includes(a));
const suites = pick.length ? pick : ALL;

function waitFor(url, ms) {
  const until = Date.now() + ms;
  return new Promise((res, rej) => {
    const tick = () => fetch(url).then((r) => (r.ok ? res() : retry())).catch(retry);
    const retry = () => (Date.now() > until ? rej(new Error(`server did not answer at ${url}`)) : setTimeout(tick, 250));
    tick();
  });
}
function run(file) {
  return new Promise((res) => {
    const child = spawn(process.execPath, [file, OUT], { env: process.env, cwd: ROOT });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    // 420s, not 240s. fxfollow (camera effects in a real browser) was observed at 160s, then 223s, then killed at
    // exactly 240s with exit code null on a slower runner -- a pass and a SIGKILL are indistinguishable in a report,
    // so a cap this close to the real runtime turns a slow machine into a phantom failure. clips and feat also run
    // long. This raises the ceiling; it does not hide a hang, which would still be caught.
    const CAP_MS = Number(process.env.TEST_SUITE_TIMEOUT_MS) || 420_000;
    const timer = setTimeout(() => { child.kill('SIGKILL'); out += `\nFAIL timed out after ${Math.round(CAP_MS / 1000)}s`; }, CAP_MS);
    child.on('close', (code) => { clearTimeout(timer); res({ code, out }); });
  });
}
function verdict({ code, out }) {
  if (code !== 0) return `exited with code ${code}`;
  const fail = out.split('\n').find((l) => l.startsWith('FAIL'));
  if (fail) return fail;
  const errText = out.slice(out.search(/^errors /m));
  const errors = out.search(/^errors /m) < 0 ? [] : [...errText.matchAll(/'([^']*)'|"([^"]*)"/g)].map((m) => m[1] ?? m[2]).filter((e) => e && !NOISE.test(e));
  return errors.length ? `page errors: ${errors.slice(0, 3).join(' | ')}` : '';
}

async function main() {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  for (const f of ['deck.pdf', 'logo.png']) fs.copyFileSync(path.join(ROOT, 'scripts', 'fixtures', f), path.join(OUT, f));
  let server = null;
  if (!process.env.GATHER_URL) {
    const port = process.env.TEST_PORT || '8090';
    process.env.GATHER_URL = `http://localhost:${port}`;
    // a stand-in OAuth client ID so the Google features are switched on (google.test.js mocks Google itself)
    const env = { ...process.env, PORT: port, ALLOW_ANON_STUDIOS: '1', SIGNUP_LIMIT: '200', GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID || 'test-client.apps.googleusercontent.com',
      // card payments against pay.test.js's stand-in for Stripe
      STRIPE_SECRET_KEY: 'sk_test_mock', STRIPE_PUBLISHABLE_KEY: 'pk_test_mock', STRIPE_API_BASE: `http://localhost:${process.env.STRIPE_MOCK_PORT || 8099}` };
    for (const k of ['REDIS_URL', 'KV_REST_API_URL', 'KV_REST_API_TOKEN', 'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN', 'GEMINI_API_KEY', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'XAI_API_KEY', 'HOUSE_AI_KEY', 'HOUSE_AI_PROVIDER']) delete env[k];
    server = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: 'ignore' });
    await waitFor(process.env.GATHER_URL + '/', 15_000);
  }
  const failures = [];
  for (const name of suites) {
    const t0 = Date.now();
    const result = await run(path.join(__dirname, `${name}.test.js`));
    const why = verdict(result);
    const secs = ((Date.now() - t0) / 1000).toFixed(0);
    console.log(`${why ? '✗' : '✓'} ${name.padEnd(7)} ${secs.padStart(3)}s${why ? '  ' + why : ''}`);
    if (why) {
      failures.push(name); fs.writeFileSync(path.join(OUT, `${name}.log`), result.out);
      // Show the end of the log inline so a CI failure can be read without downloading the artifact.
      console.log(result.out.trim().split('\n').slice(-20).map((l) => `    ${l}`).join('\n'));
    }
  }
  server?.kill();
  console.log(failures.length ? `\n${failures.length} of ${suites.length} failed. Logs: tests/out/<suite>.log` : `\nAll ${suites.length} suites passed. Screenshots: tests/out/`);
  process.exit(failures.length ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
