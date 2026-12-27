# Visitor stream-and-chat read model

Author: Uncle Ted.

This is a deliberately unconnected pure DTO boundary. It is not a new route, authorization rule, live viewer session, playback implementation, permission change or complete guest privacy repair. No credentials, real customers, media, provider traffic or commerce are used in qualification.

The visitor's output contains only schema, found status, clock, show title, published public live playback references, chat enabled, ordinary public chat text and removed-message IDs. Nested fields are explicitly reconstructed, not spread. Financial, account, store, role, administration, private notes/metadata, attachments, paid/reward/AI/system/producer messages and nonpublic chat are not relayed. The playback link checker is a shape validator for an already approved published link, not a destination authorization service. Public Watch commerce remains unchanged.

## Exact future integration contract

1. Invite landing uses an explicit visitor intent and server-authorized visitor session, never a privileged studio participant join or state snapshot. Existing human collaborator admission remains explicit host-controlled and separate.
2. Build a dedicated server live/chat read projection from trusted published state and moderated public chat. Do not wrap the existing broad public Watch checkout/commerce feed handler as a read-only source; it carries additional data and bundled activity. Explicit shared read-only extraction is required.
3. Pass that read model through projectVisitorFeed, preserving the same scope on initial load and every refresh/poll. For chat events, issue only projected public feed items through projectVisitorChatEvent; never forward raw room state, account, commerce, role, admin or private event objects. Live-state changes and moderation deletion require explicit typed updates or an authorized read refresh; do not use raw all-audience state fanout.
4. Establish visitor-only direct playback/signalling qualification, no camera/microphone or studio role authority. Existing public stream links require trusted scope/admission, separate from this link shape check. Test actual browser playback using synthetic inert state, not customer media or live broadcasts.
5. Visitor UI renders DTO text via textContent and exposes stream + ordinary chat only. Shop, payments, analytics, admin, Dojo operator and stage controls do not mount. Ordinary chat sender is limited to the authorized public text channel; payment/reward/queue/privileged operations are not exposed or delegated. Public Watch remains a separately scoped commerce surface.
6. Prove initial load, polling/reconnect, session retirement and realtime share the same authoritative visitor boundary before any production claim. Verify host and explicitly approved collaborator control stays intact, plus ordinary live/chat and moderation removal. UI visibility is not authorization.

## Qualification

`env -i PATH="$PATH" HOME=/tmp node --test tests/visitor-feed.test.js`

Pure fixture tests only: rich nested private-marker omission, explicit message classes, offline/malformed/removed/duplicate handling, playback link and text shape guard, allowlisted public event shape. No provider or network imports. Current production join, poll and realtime routes are deliberately unchanged.
