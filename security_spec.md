# Firestore Security Specification — Gather Studio

## 1. Data Invariants
1. **Default Deny**: All paths not explicitly matched are denied for both reads and writes. This is enforced by Firestore itself — a path with no matching `allow` is denied. The explicit `match /{document=**} { allow read, write: if false; }` at the top of the file is a statement of intent, **not** a safety net: rules are evaluated as a logical OR, so `if false` grants nothing and blocks nothing, and a permissive rule added lower in the file still wins. Never add a broad rule on the assumption that block will contain it.
2. **Strict Ownership & Email Verification**: Every read/write inside `/users/{uid}` requires an authenticated Google user (`request.auth != null`) and every write requires `request.auth.token.email_verified == true`.
3. **Master Gate Relational Sync**: Every subcollection write — `private`, `paymentSettings`, `scenes`, `triggers`, `highlights`, `cloudClips`, `mediaLibrary` — verifies that the parent `/users/{uid}` document exists (`exists(/databases/$(database)/documents/users/$(uid))`), preventing orphaned records. This covers create, update **and** delete on all seven. See §3 for the deletion-order consequence.
4. **PII Isolation**: User email and Drive folder IDs live in `/users/{uid}/private/info` and are strictly restricted to `isOwner(uid)` — never readable by any other authenticated user.
5. **Immutable Identity & Server Timestamps**: `ownerId`/`uid` and `createdAt` cannot change after creation; `createdAt` (on create) and `updatedAt` (on create/update) must equal `request.time`.
6. **Bounded Strings, Durations & Arrays**: Every string field enforces `.size()` limits matching `firebase-blueprint.json`. `cloudClips.durationSec` permits `0..28800` (up to 8-hour ISO tracks) with `sizeBytes <= 536870912`. Arrays enforce length exactly (`participants <= 12`, `elements <= 24`) and **sample the type of element 0 only**. Rules have no iteration, so element types cannot be verified past a fixed index: `['ok', {evil: 1}, 42]` satisfies `participants[0] is string`. This is a platform limit, not an oversight — full per-element typing must live in the write path (`src/firebase-client.js`) or in tests. Payload 11 below is written to this limitation and so cannot detect drift from it.
7. **Action-Based Updates & Terminal Protection**: Every `allow update` begins with `isValid[Entity](incoming())` and explicitly allowlists mutated keys with `incoming().diff(existing()).affectedKeys().hasOnly([...])`. Terminal protection is enforced by `isValidSyncTransition()` on `cloudClips.syncStatus`, which permits only `local -> syncing`, `syncing -> synced`, `syncing -> error`, `error -> syncing` and no-change. **`synced` is terminal.** Enum membership alone is not sufficient: without this guard `synced -> local` passes validation.
8. **Secure List Queries & Bounded Snapshot Limits**: Every subcollection `allow list` validates `isOwner(uid) && resource.data.ownerId == request.auth.uid` with zero `get()`/`exists()` calls inside `allow list`, paired with client-side `limit(100)` bounds in `src/firebase-client.js`. `/showcases/{code}` (public 3D showcase state, zero PII) permits direct `allow get` by studio code while setting `allow list: if false` so callers cannot scrape active shows, and restricts `create`/`update`/`delete` to verified `ownerId == request.auth.uid`.

## 2. Adversarial Payloads (All Must Return `PERMISSION_DENIED`)
Payloads 1–12 are the original "dirty dozen"; 13–16 cover `paymentSettings` and terminal-state rollback.
1. **Unauthenticated read** of `/users/userA/scenes/scene1`.
2. **Cross-user PII read** of `/users/userA/private/info` by `userB`.
3. **Unverified email write** (`email_verified: false`) creating `/users/userA`.
4. **Shadow field injection** on `/users/userA` adding `"isAdmin": true`.
5. **Identity spoofing** creating `/users/userA/scenes/s1` with `ownerId: "userB"`.
6. **ID poisoning** creating `/users/userA/scenes/../../evil!@#` or 200-char ID.
7. **Orphaned subcollection write** creating `/users/userA/cloudClips/c1` when `/users/userA` does not exist.
8. **Client-forged timestamp** creating `/users/userA/triggers/t1` with `createdAt` != `request.time`.
9. **Immutable field mutation** updating `/users/userA/scenes/s1` to change `ownerId` or `createdAt`.
10. **Value poisoning** updating `/users/userA/cloudClips/c1` with `syncStatus: "hacked"` or 1MB `label`.
11. **Unbounded array abuse** creating `/users/userA/scenes/s1` with 50 `participants` or non-string first element.
12. **Blanket collection scrape** attempting `list` on `/users`, `/users/userA/cloudClips` as `userB`, or `/showcases`.
13. **Payout hijack** updating `/users/userA/paymentSettings/default` as `userB`, or with `ownerId: "userB"`.
14. **Payout link smuggling** setting `stripe` to `https://evil.example/pay`, `https://buy.stripe.com.evil/x` or a `javascript:` URL, or setting `paypal`/`kofi`/`patreon`/`bmc` to a value containing `..`.
15. **Out-of-range amount** setting `minAmount` to `0`, `-1`, `9999` or a string.
16. **Terminal state rollback** updating `/users/userA/cloudClips/c1` from `syncStatus: "synced"` to `"local"` or `"syncing"`.

## 3. Deletion Order (Firestore Does Not Cascade)
Deleting `/users/{uid}` does **not** delete its subcollections. Because every subcollection write is gated on `userParentExists(uid)` (§1.3), deleting the parent first strands `private/info` (email) and `paymentSettings/default` (payout handles) as orphans that the client can no longer remove.

`window.gatherCloud.deleteAccount()` in `src/firebase-client.js` strictly deletes all documents in `scenes`, `mediaLibrary`, `triggers`, `highlights`, `cloudClips`, `private/info`, `paymentSettings/default`, and owned `/showcases/{code}` documents **before** deleting `/users/{uid}` and calling Firebase `deleteUser(user)`.

## 4. Coverage Notes
- `paymentSettings`, `mediaLibrary`, and `/showcases/{code}` are all explicitly modeled in `firebase-blueprint.json` and enforced in `firestore.rules`.
- `tests/firestore-rules.test.js` verifies rule invariants in `firestore.rules`, `firebase-blueprint.json`, and `src/firebase-client.js` (covering all 16 adversarial payloads, ISO clip bounds, and child-first `deleteAccount()` ordering), alongside `npm run check` (`eslint firestore.rules --max-warnings 0`).
