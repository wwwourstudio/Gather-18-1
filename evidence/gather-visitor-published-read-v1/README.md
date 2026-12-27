# Real Watch published live/chat read adapter

Author: Uncle Ted.

Scoped candidate only. The new internal function in `lib/watch.js` reads actual existing Watch's published state and ordinary public chat, including its existing blocked/timeout moderation policy, hidden/deleted/reported messages. It does not invoke the existing broad public Watch feed handler, presence, membership, checkout/activity, order, provider, or broadcast code. Returned input fields are copied explicitly for the previously qualified visitor lifecycle and final DTO.

This adapter is not itself authorization and is not an HTTP action. No route mapping, production user, provider call, payment, media or deployment. Production requires an authoritative dedicated visitor session, atomic ordinary-chat policy/write, scoped update and playback transport, and coherent browser mount. Existing public Watch bag/shop/payment behavior is unchanged.

Base: exact `lib/watch.js` Git blob `8078e91bcba1df4896371d1dc65fb379126fed6d`. Only an additive internal reader is changed in that file.

Qualification: `env -i PATH="$PATH" HOME=/tmp node --test tests/visitor-feed.test.js tests/visitor-lifecycle.test.js tests/visitor-published-read.test.js` passed **10/10 native groups**. Real existing in-memory store seeded with isolated synthetic records; lifecycle final projection checks moderation, ordinary chat, removed IDs, private marker absence, offline and invalid scope. Traced read pipeline contains only one GET, one LRANGE and two HGETALL operations per actual read. Network, broadcasting, membership reads, credential/ID issuance and write calls were blocked in the test. No external provider was contacted.

Qualified artifact SHA256:
- lib/watch.js: b1a1bf8f6458bb46b60c8e950798d23ea024c2a649b1d0ecee8f315998486465
- tests/visitor-published-read.test.js: 259cc3a1733094c1666bb7c939867d2940cb7df78c9f569abb73b79c80c74bdb
