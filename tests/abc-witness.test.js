const test = require('node:test');
const assert = require('node:assert/strict');
const verify = require('../lib/verify');
const db = require('../lib/db');

test('analyzeAbcTriple computes squarefree radical, quality, and Protocol 1 Merkle root for Reyssat', () => {
  const res = verify.analyzeAbcTriple({ a: 2, b: 6436341, c: 6436343 });
  assert.equal(res.a, '2');
  assert.equal(res.b, '6436341');
  assert.equal(res.c, '6436343');
  assert.equal(res.rad, '15042');
  assert.equal(res.isHit, true);
  assert.equal(res.cGreaterThanRad, true);
  assert.ok(res.quality > 1.62 && res.quality < 1.64);
  assert.deepEqual(res.distinctPrimes, ['2', '3', '23', '109']);
  assert.match(res.merkleRootHex, /^[a-f0-9]{64}$/);
});

test('analyzeAbcTriple matches Protocol 1 leaf/node/root Merkle construction bit-for-bit', () => {
  const res = verify.analyzeAbcTriple({ a: 1, b: 8, c: 9 });
  assert.equal(res.rad, '6');
  const buf64 = (v) => {
    const b = Buffer.allocUnsafe(8);
    b.writeBigUInt64LE(BigInt(v), 0);
    return b;
  };
  const expectedRoot = verify.merkle.root([
    verify.merkle.leaf(0, buf64(1)),
    verify.merkle.leaf(1, buf64(8)),
    verify.merkle.leaf(2, buf64(9)),
    verify.merkle.leaf(3, buf64(6)),
  ]);
  assert.equal(res.merkleRootHex, expectedRoot.toString('hex'));
});

test('analyzeAbcTriple rejects non-coprime or inconsistent triples', () => {
  assert.throws(() => verify.analyzeAbcTriple({ a: 2, b: 4, c: 6 }), /coprime/i);
  assert.throws(() => verify.analyzeAbcTriple({ a: 1, b: 8, c: 10 }), /!=/);
  assert.throws(() => verify.analyzeAbcTriple({ a: 0, b: 5, c: 5 }), /positive/i);
});

test('createAbcComputeReceipt signs witness and persists into compute receipts', async () => {
  const rec = await verify.createAbcComputeReceipt({
    studio: 'abcteststudio',
    a: 1,
    b: 4374,
    c: 4375,
    secretKey: 'test-key-secret',
    persist: true,
  });
  assert.equal(rec.kind, 'abc-witness');
  assert.equal(rec.abcWitness.rad, '210');
  assert.match(rec.signature, /^[a-f0-9]{64}$/);
  const rows = await db.listComputeReceipts('abcteststudio', 10);
  assert.ok(rows.some((r) => r.commitHash === rec.commitHash));
});
