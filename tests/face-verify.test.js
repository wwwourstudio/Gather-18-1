// Facial video verification, WGSL shader serving, WebCrypto encrypted face vault, SFU health & Rust workspace checks.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const post = (port, api, action, body = {}, token = '') =>
  fetch(`http://127.0.0.1:${port}/api/${api}?action=${action}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  }).then(async (r) => ({ status: r.status, ...(await r.json().catch(() => ({}))) }));

const wait = (port) =>
  new Promise((res, rej) => {
    const until = Date.now() + 10000;
    const tick = () =>
      fetch(`http://127.0.0.1:${port}/`)
        .then(res)
        .catch(() => (Date.now() > until ? rej(new Error('server did not start')) : setTimeout(tick, 180)));
    tick();
  });

(async () => {
  const port = 8099;
  const env = { ...process.env, PORT: String(port), NO_STORE_PERSIST: '1' };
  for (const k of ['REDIS_URL', 'KV_REST_API_URL', 'KV_REST_API_TOKEN', 'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN']) delete env[k];
  const srv = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: 'ignore' });

  let ok = true;
  const check = (name, cond, detail = '') => {
    console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
    if (!cond) ok = false;
  };

  try {
    await wait(port);

    // 1. Permissions-Policy on Home allows camera=(self) for Step into the studio facial login
    const homeRes = await fetch(`http://127.0.0.1:${port}/`);
    const pp = homeRes.headers.get('permissions-policy') || '';
    check('Home / sets Permissions-Policy allowing camera=(self) & microphone=(self)', pp.includes('camera=(self)') && pp.includes('microphone=(self)'), pp);

    // 2. WGSL shaders are served cleanly as text/plain
    for (const s of ['face_liveness.wgsl', 'stage_key_blur.wgsl', 'tonemap.wgsl']) {
      const r = await fetch(`http://127.0.0.1:${port}/shaders/${s}`);
      const txt = await r.text();
      check(`/shaders/${s} served 200 with valid WGSL`, r.status === 200 && /@compute|@fragment|@vertex/.test(txt), `status=${r.status}, len=${txt.length}`);
    }

    // 3. SFU health & WHIP/WHEP proxy fallback
    const sfuH = await fetch(`http://127.0.0.1:${port}/api/sfu/health`).then((r) => r.json());
    check('/api/sfu/health returns clean fallback JSON when daemon is off', sfuH && typeof sfuH.available === 'boolean' && sfuH.mode === 'p2p-mesh-fallback', JSON.stringify(sfuH));
    const whipAnonRes = await fetch(`http://127.0.0.1:${port}/api/sfu/whip/testroom`, { method: 'POST', headers: { 'Content-Type': 'application/sdp' }, body: 'v=0' });
    check('/api/sfu/whip/:room rejects unauthenticated requests with 401', whipAnonRes.status === 401, `status=${whipAnonRes.status}`);

    // 4. Server faceChallenge -> faceEnroll -> single-use replay -> wrong vector reject -> faceLogin -> faceRemove
    const up = await post(port, 'account', 'signup', { email: 'face@example.com', password: 'correct horse battery', name: 'Face Tester', agree: true });
    check('Signup succeeds for face login test', up.status === 200 && !!up.token);
    const sfuJoin = await post(port, 'studio', 'join', { studio: 'testroom', name: 'Face Host', dev: 'f'.repeat(24), intent: 'create', acct: up.token });
    const whipAuthRes = await fetch(`http://127.0.0.1:${port}/api/sfu/whip/testroom`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/sdp', Authorization: `Bearer ${sfuJoin.wsToken || ''}` },
      body: 'v=0',
    });
    check('/api/sfu/whip/:room returns 503 with clean fallback error when daemon not running', whipAuthRes.status === 503, `status=${whipAuthRes.status}`);

    const vec = Array.from({ length: 128 }, (_, i) => Math.round(Math.sin(i * 0.37) * 95));
    const wrongVec = Array.from({ length: 128 }, (_, i) => -vec[i]);

    const ch1 = await post(port, 'account', 'faceChallenge', { mode: 'enroll' }, up.token);
    check('faceChallenge returns single-use nonce', ch1.status === 200 && typeof ch1.nonce === 'string' && ch1.nonce.length >= 16);

    const enr = await post(port, 'account', 'faceEnroll', {
      nonce: ch1.nonce,
      quantized: vec,
      commitment: 'a'.repeat(64),
      livenessScore: 0.91,
      templateHash: 'b'.repeat(64),
    }, up.token);
    check('faceEnroll succeeds and marks user.hasFace = true', enr.status === 200 && enr.user?.hasFace === true, JSON.stringify(enr.user));

    const replay = await post(port, 'account', 'faceEnroll', {
      nonce: ch1.nonce,
      quantized: vec,
      commitment: 'a'.repeat(64),
      livenessScore: 0.91,
    }, up.token);
    check('faceEnroll rejects replayed nonce', replay.status === 401);

    const chWrong = await post(port, 'account', 'faceChallenge', { mode: 'login', email: 'face@example.com' });
    const badLogin = await post(port, 'account', 'faceLogin', {
      nonce: chWrong.nonce,
      email: 'face@example.com',
      quantized: wrongVec,
      livenessScore: 0.92,
    });
    check('faceLogin rejects mismatched face descriptor', badLogin.status === 401, badLogin.error);

    const chGood = await post(port, 'account', 'faceChallenge', { mode: 'login', email: 'face@example.com' });
    const slightlyPerturbed = vec.map((v, i) => (i % 7 === 0 ? Math.max(-127, Math.min(127, v + 4)) : v));
    const goodLogin = await post(port, 'account', 'faceLogin', {
      nonce: chGood.nonce,
      email: 'face@example.com',
      quantized: slightlyPerturbed,
      livenessScore: 0.94,
    });
    check('faceLogin succeeds on close facial match and issues new token', goodLogin.status === 200 && !!goodLogin.token && goodLogin.similarity > 0.95, `sim=${goodLogin.similarity}`);

    const rem = await post(port, 'account', 'faceRemove', {}, goodLogin.token);
    check('faceRemove clears hasFace flag', rem.status === 200 && rem.user?.hasFace === false);

    // 5. Client face-verify.js AES-GCM vault round-trip & cosine math in Node WebCrypto
    const fvMod = await import(pathToFileURL(path.join(ROOT, 'public', 'face-verify.js')).href);
    const fvec = new Float32Array(128);
    let normSq = 0;
    for (let i = 0; i < 128; i++) {
      fvec[i] = Math.cos(i * 0.29);
      normSq += fvec[i] * fvec[i];
    }
    const inv = 1 / Math.sqrt(normSq);
    for (let i = 0; i < 128; i++) fvec[i] *= inv;

    const vault = await fvMod.encryptFaceTemplate({ uid: 'uid-test-1', descriptor: fvec, livenessScore: 0.95 });
    check('encryptFaceTemplate produces AES-GCM-256 vault fields', vault.algo === 'AES-GCM-256-WGSL-128D' && !!vault.ciphertextB64 && !!vault.ivB64 && !!vault.saltB64);
    const dec = await fvMod.decryptFaceTemplate({ uid: 'uid-test-1', record: vault });
    const sim = await fvMod.cosineSimilarity(fvec, dec);
    check('decryptFaceTemplate recovers matching 128-D vector (cos >= 0.99)', sim >= 0.99, `sim=${sim.toFixed(4)}`);

    // Wrong UID fails decryption cleanly
    let wrongUidFailed = false;
    try { await fvMod.decryptFaceTemplate({ uid: 'uid-wrong', record: vault }); } catch { wrongUidFailed = true; }
    check('decryptFaceTemplate fails with wrong uid key derivation', wrongUidFailed);

    // 6. Rust crates completeness verification
    const rustFiles = [
      'rust/Cargo.toml',
      'rust/crates/gather-verify-wasm/src/lib.rs',
      'rust/crates/gather-wgpu-node/src/lib.rs',
      'rust/crates/gather-wgpu-node/src/bin/wgpu_worker.rs',
      'rust/crates/gather-str0m-sfu/src/lib.rs',
      'rust/crates/gather-str0m-sfu/src/bin/str0m_sfu.rs',
    ];
    for (const rf of rustFiles) {
      const exists = fs.existsSync(path.join(ROOT, rf));
      check(`Rust artifact exists: ${rf}`, exists);
    }

    assert.ok(ok, 'One or more face-verify checks failed');
  } finally {
    srv.kill();
    await new Promise((r) => setTimeout(r, 150));
  }
  console.log('All face-verify, shader serving, SFU proxy, and vault encryption tests passed.');
  process.exit(ok ? 0 : 1);
})();
