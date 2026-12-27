# Bounded owner-authorized visitor admission

Author: Uncle Ted.

This candidate uses actual Gather account authentication, existing studio owner and active host-member records, and local in-memory store operations. It adds **no HTTP route**, browser invite flow, playback, chat writer, production credential issuance or deployment. Redis REST/TCP and other backends explicitly fail closed. Tests create synthetic accounts through the existing local account and studio handlers with network blocked. No real user records, login or provider traffic.

## Scope and lifecycle

Issued invite and session credentials are distinct private random values; only their SHA-256 references are stored. An invite is bound to a verified signed-in account that matches the current recorded owner, active host and a separate immutable creation-owner receipt. Sessions additionally bind exact studio, creator, host generation, parent invite, unique internal subject and non-secret mount identity. The recorded deadline is at most 15 minutes and revocation deletes the parent invite so all its sessions fail future admission; self-retirement affects only that session. New host-instance identity or studio closure cannot reuse an old visitor credential. No new credential grants existing Studio or commerce-capable Watch authority. Resolver checks scope and parent again; lifecycle rechecks before returning a read. This is **not** a proof of distributed atomic account/role/chat mutation or production authorization. The current store exposes single-key atomic SET NX and DEL; memory semantics are tested. The separate authoritative ordinary-chat atomic transaction and Redis verification remain open.

## Immutable creation-owner contract (proposal, not yet an active writer)

The existing studio's mutable owner record can transfer upon explicit host Leave. The visitor capability therefore refuses to infer the original show creator from current ownership/host seat. It requires an exact server-owned five-field receipt:
- kind = visitor-creation-owner.v1
- studio = exact studio code
- creator = authoritative authenticated original creator account
- host = exact owner-host membership generation
- creationId = unique server-issued creation lifetime identifier

A future trusted *new creation* seam must install this immutable receipt (single-key create-if-absent) together with authoritative show lifetime, never accept it from the browser or derive it from legacy current-owner records. A verified same-creator continuation may bind a new host generation only after the server proves the original lifetime and creator. Owner transfer, closure and new creation retire old authority. Do not backfill unverified existing shows. Old records with no creation receipt, malformed or mismatching receipt, a changed mutable owner, inherited host seat, or unverified new host generation all fail closed. **Production currently has no creation-receipt writer; the test explicitly seeds the receipt immediately after actual synthetic creation as the trusted seam.** The existing owner/host transfer behavior itself is not changed by these files; durable original-creator control remains a separate requirement.

## Qualification

`env -i PATH="$PATH" HOME=/tmp node --test tests/visitor-feed.test.js tests/visitor-lifecycle.test.js tests/visitor-published-read.test.js tests/visitor-admission.test.js`

The seven new admission groups use synthetic local accounts, actual studio create/join/leave, positive owner authorization with a synthetic trusted creation receipt, invite/session distinction, recorded deadline, self-retirement, parent revocation and concurrent redemption, close/reopen, transient inherited host seat, missing legacy receipt and current-owner/creator mismatch. No network, no media, no payment, no route. Production requires immutable creation lifetime writer/continuation, verified distributed store atomicity and ordinary chat writer with moderation, dedicated visitor playback/signalling and route/browser qualification.
