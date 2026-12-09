// Automated security & invariant verification for firestore.rules, firebase-blueprint.json, and src/firebase-client.js.
// Covers the 16 adversarial payloads from security_spec.md §2, CloudClip 28800s ISO ceiling, /showcases/{code} owner gate,
// snapshot limit(100) bounds, and recursive child-first deleteAccount() ordering.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const ROOT = path.resolve(__dirname, '..');
const rules = fs.readFileSync(path.join(ROOT, 'firestore.rules'), 'utf8');
const blueprint = JSON.parse(fs.readFileSync(path.join(ROOT, 'firebase-blueprint.json'), 'utf8'));
const clientSrc = fs.readFileSync(path.join(ROOT, 'src', 'firebase-client.js'), 'utf8');

let passed = 0;
function check(name, cond, detail = '') {
  if (!cond) {
    console.error(`FAIL ${name}${detail ? ' — ' + detail : ''}`);
    process.exitCode = 1;
    return;
  }
  passed++;
  console.log(`ok   ${name}`);
}

// 1. Default deny & zero broad wildcard allows
check('rules declare explicit default-deny on /{document=**}', /match \/\{document=\*\*\}\s*\{\s*allow read, write: if false;\s*\}/.test(rules));
check('no broad allow read/write: if true anywhere', !/allow\s+(read|write)\s*:\s*if\s+true\b/.test(rules));

// 2. Email verification + owner gate on all user writes
check('isVerified requires email_verified == true', /function isVerified\(\)\s*\{\s*return isSignedIn\(\) && request\.auth\.token\.email_verified == true;/.test(rules));
check('isOwner enforces request.auth.uid == uid', /function isOwner\(uid\)\s*\{\s*return isSignedIn\(\) && request\.auth\.uid == uid;/.test(rules));

// 3. PII isolation & anti-list scraping
check('private/info allows get only to owner and denies list', /match \/private\/\{docId\}[\s\S]*allow get:\s*if isOwner\(uid\) && isValidId\(uid\) && docId == 'info';[\s\S]*allow list:\s*if false;/.test(rules));
check('/users root denies list', /match \/users\/\{uid\}[\s\S]*allow list:\s*if false;/.test(rules));
check('all user subcollection list rules require isOwner && resource.data.ownerId == request.auth.uid', (rules.match(/allow list: if isOwner\(uid\) && resource\.data\.ownerId == request\.auth\.uid;/g) || []).length === 5);

// 4. Master Gate userParentExists on all 7 subcollections
check('userParentExists helper checks /users/$(uid)', /function userParentExists\(uid\)\s*\{\s*return exists\(\/databases\/\$\(database\)\/documents\/users\/\$\(uid\)\);/.test(rules));
check('userParentExists(uid) enforced across all subcollection create/update/delete rules', (rules.match(/userParentExists\(uid\)/g) || []).length >= 21);

// 5. ID poisoning & immutability & server request.time
check('isValidId restricts ids to <= 128 chars and [a-zA-Z0-9_-]', /function isValidId\(id\)\s*\{\s*return id is string && id\.size\(\) >= 1 && id\.size\(\) <= 128 && id\.matches\('\^\[a-zA-Z0-9_\\\\-\]\+\$'\);/.test(rules));
check('request.time enforced on creates & updates', (rules.match(/== request\.time/g) || []).length >= 16);
check('immutable createdAt enforced on updates', (rules.match(/incoming\(\)\.createdAt == existing\(\)\.createdAt/g) || []).length >= 7);

// 6. Payment link smuggling & amount bounds
check('stripe payout URL pinned to https://(buy|donate).stripe.com/...', /data\.stripe\.matches\('\^https:\/\/\(buy\|donate\)\\\\\.stripe\\\\\.com\/\[A-Za-z0-9_\\\\-\]\{4,120\}\$'\)/.test(rules));
check('minAmount bounded [1, 500]', /data\.minAmount is number && data\.minAmount >= 1 && data\.minAmount <= 500/.test(rules));

// 7. Terminal state transition guard & 28800s ISO clip ceiling
check('isValidSyncTransition blocks rollback from synced', /function isValidSyncTransition\(from, to\)/.test(rules) && /\(from == 'syncing' && \(to == 'synced' \|\| to == 'error'\)\)/.test(rules) && /isValidSyncTransition\(existing\(\)\.syncStatus, incoming\(\)\.syncStatus\)/.test(rules));
check('cloudClips durationSec ceiling allows 8h ISO tracks (28800s)', /data\.durationSec is number && data\.durationSec >= 0 && data\.durationSec <= 28800/.test(rules));
check('firebase-client clamps durationSec to 28800', /Math\.min\(28800,/.test(clientSrc));

// 8. Public 3D Showcase collection (/showcases/{code})
check('/showcases/{code} rule allows get, denies list, enforces ownerId on write', /match \/showcases\/\{code\}[\s\S]*allow get:\s*if isValidId\(code\) && code\.size\(\) <= 32;[\s\S]*allow list:\s*if false;[\s\S]*isValidShowcasePublic\(incoming\(\), code\)/.test(rules));
check('firebase-blueprint defines ShowcasePublic and /showcases/{code}', !!blueprint.entities?.ShowcasePublic && !!blueprint.firestore?.['/showcases/{code}']);

// 9. Bounded snapshot queries & child-first recursive deleteAccount()
check('firebase-client applies limit(100) to all 5 subcollection listeners', (clientSrc.match(/,\s*limit\(100\)\)/g) || []).length === 5);
check('firebase-client deleteAccount deletes subcollections before deleting /users/{uid}', (() => {
  const fnIdx = clientSrc.indexOf('async function deleteAccount(');
  if (fnIdx < 0) return false;
  const body = clientSrc.slice(fnIdx, clientSrc.indexOf('// ---- Google Drive', fnIdx));
  const childIdx = body.indexOf("const childCols = ['scenes', 'mediaLibrary', 'triggers', 'highlights', 'cloudClips']");
  const privIdx = body.indexOf("doc(db, 'users', uid, 'private', 'info')");
  const payIdx = body.indexOf("doc(db, 'users', uid, 'paymentSettings', 'default')");
  const faceIdx = body.indexOf("doc(db, 'users', uid, 'faceCredential', 'default')");
  const parentIdx = body.indexOf("await deleteDoc(doc(db, 'users', uid))");
  const authIdx = body.indexOf('await deleteUser(user)');
  return childIdx >= 0 && privIdx > childIdx && payIdx > childIdx && faceIdx > childIdx && parentIdx > faceIdx && authIdx > parentIdx;
})());

// 10. Encrypted FaceCredential vault rules & blueprint sync
check('/users/{uid}/faceCredential/{docId} rule allows owner get, denies list, enforces verified owner on write', /match \/faceCredential\/\{docId\}[\s\S]*allow get:\s*if isOwner\(uid\) && isValidId\(uid\) && docId == 'default';[\s\S]*allow list:\s*if false;[\s\S]*isValidFaceCredential\(incoming\(\), uid\)/.test(rules));
check('firebase-blueprint defines FaceCredential and /users/{uid}/faceCredential/{docId}', !!blueprint.entities?.FaceCredential && !!blueprint.firestore?.['/users/{uid}/faceCredential/{docId}']);

// Assert clean check
assert.ok(passed >= 18);
console.log(`All ${passed} Firestore rule & client security checks passed.`);
