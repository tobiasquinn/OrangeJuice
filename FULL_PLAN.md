# Shared Hacker News user tags

Give one person the same private username labels in Harmonic on Android and the OJ browser extension. Start with the existing 50 KB CSV. Once sync is enabled, editing a tag on either device should update the other without another export. Both clients must remain usable offline.

## Delivery sequence

| Phase | Deliverable | Completion check |
| --- | --- | --- |
| 1 | [Local extension support](PHASE1.md) | Import a Harmonic CSV, display and edit tags, then export back to Harmonic without a server. |
| 2 | Independent self-hosted service | Deploy the API, seed an empty database, test authenticated reads and writes, and restore a backup. |
| 3 | Optional extension sync | Changes survive a browser restart offline and reach the server after reconnection. |
| 4 | Optional Harmonic sync | An Android edit appears in an open HN tab and a browser deletion reaches Android, including after offline edits. |

Keep the service in its own project. Keep OJ and Harmonic independently installable. The CSV format remains a backup and migration path throughout.

## Shared data contract

Use one label and colour per trimmed, case-sensitive username. Never lowercase account keys. Use the lowercase colour identifiers theme, red, orange, green, blue and purple internally. Theme follows the client's palette.

Harmonic's reference files are under `OTHER_PROJECTS/Harmonic-HN`. Inspect the core settings files `UserTagsRepository.kt`, `UserTagColor.kt`, `UserTagCodec.kt` and `UserTagsTransfer.kt` plus the transfer tests.

```csv
username,category,color
dang,Moderator,Red
simonw,"Python, SQLite",Blue
```

The category column holds the tag text. Accept two-column username/tag files too. Preserve quoting, line breaks and Unicode. See Phase 1 for parser defaults. Harmonic also supports fallback matching for archived lowercase keys. CSV loses that distinction. Review those entries on the phone before export or carry their provenance separately during first sync. Never infer legacy status from lowercase spelling alone.

## Phase 1 · OJ without a server

Render small, readable labels beside story and comment authors, profile identities and other supported HN username links. Keep links intact and work alongside follow, mute, hover and dark mode. Provide editing from the profile and existing hover interface, visibility and colour preferences, and CSV import/export. Store everything in extension-local storage. Read once per page, update all open tabs on changes and handle dynamically inserted content. No tag-related network traffic.

## Phase 2 · Single-user service

Run a small Bun/TypeScript REST service with `bun:sqlite` and a persistent SQLite state directory. Deploy the service with Ansible and run it under systemd. Terminate HTTPS at Caddy or the existing reverse proxy. Optionally restrict access to a private network such as Tailscale. No account registration is needed.

Issue separate revocable bearer tokens for Android and OJ. Store only token hashes on the server. Authenticate every endpoint, limit request sizes, validate fields, bind SQL parameters and keep credentials and tag contents out of logs. Schedule daily SQLite-consistent backups off the service volume and test restoration.

### Storage and revisions

```sql
CREATE TABLE user_tags (
    username TEXT PRIMARY KEY COLLATE BINARY,
    tag TEXT NOT NULL,
    color TEXT NOT NULL DEFAULT 'theme',
    revision INTEGER NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT
);
CREATE TABLE sync_state (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    revision INTEGER NOT NULL
);
INSERT INTO sync_state VALUES (1, 0);
```

Assign revisions on the server. In one write transaction, check the expected row revision, increment the global counter and stamp the changed row. Retain deleted rows as tombstones with their revision to detect stale writes. At this scale retain them indefinitely unless a safe expiry and full reconciliation policy is introduced. Omit deleted label text from responses. Generate snapshots and their revision from the same read transaction.

| Request | Behaviour |
| --- | --- |
| GET /v1/tags | Return all live tags, deletion revisions and a global ETag. Return 304 for a matching If-None-Match. |
| PUT /v1/tags/{username} | Create or edit one tag with its expected revision. Return the saved row revision. |
| DELETE /v1/tags/{username} | Check the expected revision and record a deletion. |
| POST /v1/tags/import | Preview counts and conflicts, then merge a confirmed CSV atomically against the reviewed global revision. |
| GET /v1/tags/export | Download live rows as Harmonic CSV. |

Example snapshot with ETag `"103"`

```json
{
  "revision": 103,
  "tags": {
    "dang": { "tag": "Moderator", "color": "red", "revision": 101 },
    "simonw": { "tag": "Datasette", "color": "blue", "revision": 103 }
  },
  "deleted": { "example": 102 }
}
```

Use an expected revision of zero for a never-seen username. Recreating a deleted tag requires the tombstone revision. Return 409 with the current row state for conflicting writes. A retry whose desired state already matches can be acknowledged without a new revision. Test authentication, case sensitivity, stale writes, retry after a lost response, imports, deletion and conditional reads.

## Sync protocol for both clients

A full snapshot is inexpensive at 50 KB. Conditional requests avoid transferring unchanged data. Avoid per-user requests while reading pages.

1. Persist each local edit and its pending operation together before attempting network I/O. Keep the original server row revision and a local operation ID. Render immediately from local data.
2. Serialize sync runs. Send queued changes with their expected revisions. Only clear the acknowledged operation. Preserve edits made during a request and advance their base revision after success.
3. Fetch the snapshot using the last fully applied ETag. A single successful write must never advance this cursor past unseen changes. On 304 keep the cache.
4. Validate a complete response before replacing the cached server state and ETag together. Overlay pending changes. Never enqueue downloaded changes as local edits.
5. Merge different usernames independently. On same-user conflicts, retain both versions and offer **Keep mine** or **Use server**, including deletion conflicts. Retry a chosen local version against the newly reviewed revision.
6. Preserve the cache and queue on network errors or malformed responses. Retry transient failures with bounded exponential backoff and on reconnection. Surface authentication errors and pause until fixed.

Both clients expose an opt-in sync switch, server URL, token, connection test, manual sync, last success, pending count and actionable errors. Disabling sync leaves local tags intact. Reconcile again before enabling a different server. Avoid silently transferring a previous server's credentials or queued edits.

## Phase 3 · OJ sync

Add an API client under `src/utils` and coordinate synchronization in `src/entrypoints/background`. Request only the configured server origin at setup and add scheduling permissions in `wxt.config.ts` as needed. Keep credentials in trusted extension contexts and restrict messages to validated tag operations. Never expose tokens to HN page code.

Push edits immediately. Check for stale data on HN navigation and aim to refresh every 60 seconds while an HN tab is active. Coalesce requests across tabs. Let storage watchers refresh labels. Browser suspension may delay updates. Test Chrome and Firefox, permission denial, simultaneous tabs, offline restart and reconnect.

## Phase 4 · Harmonic sync

Keep `UserTagsRepository` and its reactive snapshots as the interface for the existing `UserTagDialog.kt` and `UserTagLabel.kt`. Preserve local storage, exact identity edits, legacy review markers, colours and CSV tools.

- In core/commonMain add a typed UserTagsApi, UserTagsSyncService and persistent UserTagsSyncState. Integrate all mutation paths including imports, removals and legacy resolutions. Use a durable journal or transactional store so a crash cannot lose a pending edit.
- Add a repository path for applying remote snapshots without triggering uploads. Publish one consistent update after a batch. Wire dependencies through HarmonicAppComposition.
- On Android, protect credentials with Keystore-backed encryption and exclude them from settings exports and backups. Add sync settings alongside tag transfer controls, including launch and background options.
- Push immediately when online, refresh on launch or resume and use unique network-constrained WorkManager jobs for deferred retries and periodic refresh. Allow manual sync. Cancel scheduled work when disabled.
- Test existing installation upgrades, process death, legacy mappings, offline edits, conflict resolution, deletion propagation and unchanged rendering in stories and comments.

## First deployment and recovery

1. Resolve legacy identities where possible. Export and retain an untouched phone CSV. Back up any independent extension edits.
2. Preview the CSV against an empty server. Review invalid rows, duplicates, colours and counts before importing once. Compare a round-trip export by value.
3. Connect OJ and then Harmonic. On each first connection compare local and server data before writing. Accept identical rows, download server-only rows, offer upload of local-only rows and review differences or tombstones. Absence alone is never a first-sync deletion.
4. Verify changes in both directions with a test account, including a colour change, offline edit and deletion. Confirm untagged users remain unchanged.
5. If restoring an older server backup, pause clients, preserve pending edits, invalidate cached sync cursors and reconcile both datasets again before resuming writes.
