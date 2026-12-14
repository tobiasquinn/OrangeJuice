# Phase 3 implementation brief for an LLM

Implement optional tag sync in OJ only. Follow AGENTS.md, [FULL_PLAN.md](FULL_PLAN.md) and the published [Phase 2](PHASE2.md) contract. Use its fixtures and a fake transport for automated tests. Leave the service and Harmonic untouched.

## User outcome

I can connect OJ to my private server, edit offline, restart the browser and see queued edits reach the server after reconnecting. Open HN tabs reflect remote changes. With sync off, [Phase 1](PHASE1.md) still works without network activity or new permission prompts.

## 1. Extend the existing writer

Read `src/utils/user-tags.ts`, `src/utils/local-storage.ts`, `src/entrypoints/background/index.ts`, the transfer entrypoint and their tests. Trace profile, hover and CSV mutations to createUserTagWriter. Inspect the router, popup, storage watchers, `wxt.config.ts` and `src/e2e/user-tags.spec.ts`.

- Keep one serialized background writer for edits and sync results. Migrate oj_user_tags to a versioned record containing the visible local data, server identity, last complete server snapshot with tombstones and ETag, pending operations and unresolved conflicts. Preserve existing tags on upgrade. Reject corrupt data without overwriting it. Keep credentials separate.
- In one durable write save each local change and, when linked and enabled, its operation ID, exact username, desired value or deletion and original server row revision. Include every confirmed CSV winner in one batch. Persist before acknowledging or scheduling I/O. Keep readUserTags and watchUserTags compatible with local rendering.
- Serialize network runs separately. Never hold the local writer during fetch. Persist enough information to retry an in-flight operation after worker termination. Keep newer edits separate until the earlier result is known.

## 2. Secure setup and reconciliation

Add a typed API module under `src/utils`. Perform requests in the background. Validate HTTPS URLs, reject embedded credentials, restrict requests to the configured origin and reject redirects. Encode usernames as path segments. Request only the chosen origin from a user gesture using optional host permissions. Handle denial and revocation. Add alarm permissions as needed.

Keep tokens in trusted extension contexts only. Verify storage isolation in both browsers, using background-owned IndexedDB if extension-local storage is accessible to content scripts. Validate sender, context and payload. Restrict configuration to trusted extension pages. Never accept arbitrary fetch targets from content scripts or expose secrets through messages, logs, page storage or exports.

Add accessible controls beside User Tags, using a dedicated extension page for durable review. Include opt-in, URL, token, connection test, manual sync, last success, pending count and actionable errors. Test with an authenticated read. Before enabling writes, compare exact keys against a full snapshot.

| Comparison | Action |
| --- | --- |
| Identical live rows | Adopt the server revision. |
| Server only | Download locally. |
| Local only, never seen remotely | Offer upload with base zero. |
| Different values or local tag against tombstone | Show both and require review. |

Never infer deletion from absence. Recheck local changes made during review. On disable cancel alarms and requests, ignore late results and retain local data and outstanding work. Reconcile offline changes on re-enable. On server change isolate old credentials, queue and cursor, request fresh access and reconcile from scratch. Provide the same reset path after a server restore.

## 3. Run the shared protocol

1. Push pending operations with their expected revisions. On success update the acknowledged row base, clear only that operation ID and rebase any successor on the returned revision. Never advance the snapshot ETag from a write.
2. On 409 preserve both versions, including deletions. Continue unrelated keys. Offer **Keep mine** against the reviewed revision or **Use server** to adopt it. Guard against newer edits and repeat review if the server changed again.
3. Fetch with If-None-Match from the last fully applied snapshot. On 304 retain local data. Validate the entire 200 response, including ETag, revision bounds, exact keys, disjoint maps, labels and colours. Atomically apply snapshot and cursor, overlaying current pending and conflicted edits. Avoid enqueuing downloads. Let existing watchers refresh all tabs.
4. Preserve data and pending work on failures. Pause on authentication errors until corrected. Surface malformed responses and permanent errors. Retry transient failures with bounded exponential backoff, reconnect and startup recovery.
5. Push promptly after edits. Coalesce startup, manual, navigation and alarm triggers across tabs. Check freshness on HN navigation and target 60-second refresh while an HN tab is active. Allow for browser suspension. Avoid per-author requests and idle polling. Clean up listeners and timers.

## 4. Verify and deliver

Use table-driven tests with controlled requests and clocks. Exercise migration, disabled mode, simultaneous tabs, edits during upload and download, lost acknowledgements, worker restart, stale conflicts, tombstone recreation, 304, unseen changes after PUT, bad responses, denied permissions, token isolation and switching servers mid-request.

In Chrome and Firefox test offline edit, restart, reconnect and cross-tab rendering. Verify a remote colour change and deletion, CSV merge, keyboard review and unchanged untagged users. Run bun run fix, bun run check, bun run compile and bun run test. Review git diff --stat, git diff and git status --short. Make focused conventional commits using jj. Verify a clean working copy and report IDs, results and unavailable browser checks.
