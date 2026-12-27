# Existing typed Chat manual Polls shortcut

Author: Uncle Ted.

Exact baseline Gather main da6d4eab39a8f17ee4798adcb478500f121a5b0b. Narrowly extends existing typed Producer parser with exact phrase `open polls`, accessible in the existing authenticated host Chat composer via `@Dojo open polls`. Explicit confirmation says "Manual shortcut (not AI)" and opens the existing native `show:polls` panel. Declining or losing the confirmed host/scope keeps the draft and performs no navigation. No model call, external request, raw endpoint, public chat post, poll creation or state change by the shortcut. The user still manually enters the question/options and clicks existing Launch. No duplicate UI or role changes. Exact same existing server authority for the actual subsequent poll.

Verification:
- Native existing typed parser tests plus new explicit confirmation, host/guest, stale scope, exact phrase, no model request: 3/3 groups PASS.
- Actual local Chromium 390 and 1280, synthetic signed-in host and genuine separate guest, external transport blocked, recording/live/camera/mic disabled, exact baseline app/producer/preview source with only candidate source overlays and current Chat scroll module. 20/20 assertions PASS: explicit confirmation/dismiss, unchanged Chat draft, guest command denied with draft, accepted opens single native poll form with no poll/state/model/chat dispatch, manually clicking existing Launch triggers actual synthetic state send, return preserves command draft, zero runtime errors. This is local synthetic functionality, not a production model or deployment.

Existing typed status and other manual navigation routes retain their prior local status receipt requirements. This one deliberate zero-network manual command does not claim a connected Dojo. The broader typed product preview registry and real AI inference remain separate and unqualified.
