# Phase 4 implementation brief for an LLM

Implement optional Android tag sync in Harmonic. Read [FULL_PLAN.md](FULL_PLAN.md), the published [Phase 2 API](PHASE2.md) and [OJ sync plan](PHASE3.md). Work in the Harmonic repository, available locally under `OTHER_PROJECTS/Harmonic-HN`. Follow its instructions and build conventions. Commit there. Keep OJ and the service independently installable and unchanged.

## User outcome

I can edit a tag on Android and see it in an open OJ tab. A browser deletion reaches Android. Both devices keep working offline and let me resolve competing edits without losing either version. Existing installations retain their labels, colours, legacy review choices and CSV tools with sync off by default.

## 1. Trace storage and preserve identity

Read `UserTagsRepository.kt`, `UserTagCodec.kt`, `UserTagColor.kt`, `UserTagsTransfer.kt` and their tests in core. Inspect KeyValueStore implementations, HarmonicAppComposition, UserTagDialog, UserTagLabel, tag transfer settings, lifecycle hooks, settings export and Android backup rules. Start with UserTagsUpgradeTest and UserTagRenderingTest as regression baselines.

- Keep UserTagsRepository and its reactive snapshots as the UI interface. Preserve archived sources, exact overlays, colour overrides and reviewed legacy markers. Never flatten the merged display map into upload records. Use trimmed exact case-sensitive keys and the six shared storage colours.
- Determine provenance from repository metadata. Keep ambiguous legacy matches local until reviewed. A lowercase spelling alone proves nothing. Explain that CSV omits provenance. Review ambiguous seeded rows against the phone before pairing.
- Trace setTag, blank removal, colour edits, UserTagsTransfer.applyTo, resolveLegacyTag and discardLegacyTag. Queue changes only for affected confirmed exact identities. Discarding a fallback must never delete an unrelated remote spelling. Preserve existing collision checks. Ensure a downloaded deletion cannot revive a hidden archive.

## 2. Make local mutations durable

In core/commonMain implement typed UserTagsApi, UserTagsSyncService and persistent UserTagsSyncState. Inject transport, storage, clock and platform credential access through HarmonicAppComposition. Keep Android dependencies out of common code and retain local-only behaviour on other targets.

1. Persist the server identity, last complete snapshot and ETag, tombstones, outstanding operations and conflicts. Keep credentials separate. Migrate existing installations idempotently without creating uploads. Fail safely on unreadable state.
2. Serialize repository writes. Verify actual durability guarantees of KeyValueStore.update. Use a transactional store or a write-ahead journal with idempotent replay before publishing the first snapshot. Commit local data, review markers and queued operations together before network access. Include operation ID, exact key, desired value or deletion and original server revision.
3. Add a remote batch path that updates exact records and cursor together, overlays pending changes and publishes one consistent snapshot. Never route downloads through upload-producing setters. Keep storage and network work off the UI thread.

## 3. Pair and synchronize

Add accessible sync settings beside transfer controls. Include opt-in, HTTPS server URL, token, connection test, manual sync, launch and background options, last success, pending count and actionable errors. Encrypt credentials with an Android Keystore-backed key. Exclude secrets from exports, backups, worker inputs and logs. Handle key loss by pausing for reauthentication. Reject embedded credentials and redirects.

- Test the connection with an authenticated read. Before writes compare a full validated snapshot with local exact data. Adopt identical rows and revisions, download server-only rows, offer local-only uploads at revision zero and review differences or tombstones. Absence alone never means deletion. Preserve edits made during review.
- Serialize runs across foreground and workers. Push queued operations first. Retry lost acknowledgements safely. Clear only the acknowledged ID and advance a newer edit's base revision after success. Never advance the snapshot cursor from a write.
- On 409 retain both versions, including deletions. Continue other keys. **Keep mine** retries against the reviewed revision, including tombstone recreation. **Use server** adopts the reviewed state without uploading. Recheck operation IDs and reopen review on further conflicts.
- Pull with the last fully applied If-None-Match. Keep data on 304. Validate the complete response, exact keys, colours, labels, revision bounds, disjoint maps and matching ETag before batch application. Preserve cache and outstanding work on network or decoding failures. Pause on authentication failure.
- Push immediately online. Refresh on launch or resume according to settings. Use unique network-constrained WorkManager jobs for deferred retries with bounded exponential backoff and optional periodic refresh. Coalesce overlapping triggers. Respect Android scheduling delays.
- On disable cancel scheduled work and active runs, reject late results and preserve local tags and pending work. Reconcile on re-enable. Isolate old credentials, operations and cursors when switching servers. Require new pairing. After backup rollback pause both clients, preserve pending edits, invalidate cursors and review again before pushing.

## 4. Verify and deliver

Use synthetic contract fixtures, a fake API and deterministic scheduling. Add table-driven common tests for every mutation path, exact case collisions, inherited edits, reviewed archives, malformed responses, 304, lost replies, concurrent edits, both conflict choices and remote batches with one emission and zero uploads. Simulate process death before and after each durable step and verify restart recovery.

Run Harmonic's existing core, UI and Android upgrade tests plus new worker, credential and backup checks using its documented build tasks. Verify story and comment rendering, unchanged untagged users and CSV round trips. Exercise the following with separate test tokens against a disposable service.

1. Seed a reviewed CSV once, connect OJ then Android and confirm no duplicate uploads.
2. Edit text and colour on Android. Observe an open active HN tab refresh. Delete in OJ and verify removal on Android after refresh and restart.
3. Edit different names offline, kill and reopen Android, reconnect and verify convergence. Repeat with an edit versus deletion on the same name and exercise both choices. Compare both clients and the server by exact value.

Review the Harmonic diff and status, make focused conventional commits and verify a clean working copy. Report commit IDs, checks, device coverage and any unavailable integration steps.
