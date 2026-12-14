# Phase 2 implementation brief for an LLM

Build the independent single-user tag service described in [FULL_PLAN.md](FULL_PLAN.md). Work in a separate Bun/TypeScript project with its own source, tests, deployment files and runbook. Follow the target project's instructions. Stop before changing either client. Use synthetic data for development. Keep real exports, secrets, databases and backups out of Git.

## User outcome

I can deploy the service behind HTTPS, seed it once from a reviewed Harmonic CSV, access it with independently revocable OJ and Android tokens and restore a consistent backup.

## 1. Freeze the contract

Read the shared schema and snapshot example in FULL_PLAN.md and the [Phase 1 CSV rules](PHASE1.md#2-implement-csv-transfer). Inspect OJ's `src/utils/user-tags-csv.ts` and tests and Harmonic's `UserTagsTransfer.kt`, `UserTagColor.kt` and transfer tests if available. Keep builds independent of both clients.

Publish request, response and error examples with synthetic fixtures for [OJ](PHASE3.md) and [Harmonic](PHASE4.md). Use these proposed wire details where the master plan leaves choices open.

| Authenticated route | Contract |
| --- | --- |
| GET /v1/tags | Return 200 with the complete revision, tags and deleted maps and quoted global revision as ETag. Matching If-None-Match returns bodyless 304. |
| PUT /v1/tags/{username} | Accept JSON with tag, color and expectedRevision. Return the saved live state and row revision. |
| DELETE /v1/tags/{username} | Accept expectedRevision as a required query parameter. Return the deletion state and row revision. |
| POST /v1/tags/import | Preview JSON containing csv. Confirm with the same csv, preview digest and reviewed global revision. Return counts and resulting revision. |
| GET /v1/tags/export | Return only live rows as a UTF-8 Harmonic CSV attachment. |

Use a common row envelope for successful writes and the current state in 409 responses. Include username, revision and a state of live, deleted or absent. Only live rows include tag and color. Reserve zero for absent rows. Document invalid input, size, authentication and stale preview errors. Never echo secrets or raw input in errors.

## 2. Implement storage and HTTP handlers

1. Initialize versioned migrations using bun:sqlite and the user_tags and sync_state tables from FULL_PLAN.md. Initialize the counter once. Add token records with a unique identifier, hash and revocation state. Provide local administrative commands to issue high-entropy tokens once and revoke each independently. Require bearer authentication even for conditional reads and transfers.
2. Bound request bytes before buffering, including streamed bodies. Validate content type, JSON shape, nonnegative safe integer revisions, field lengths and a single decoded username segment. Preserve trimmed case-sensitive identities and nonempty trimmed multiline labels. Accept only theme, red, orange, green, blue and purple in JSON. Bind SQL parameters. Treat constructor and __proto__ as ordinary keys.
3. In one serialized write transaction read the current row, acknowledge an already matching state without incrementing, otherwise compare expectedRevision and reject mismatches with 409. Increment the global counter once per changed row and stamp its revision and UTC timestamps. A never-seen delete can acknowledge absence at zero. Retain tombstones indefinitely, clear their text and require their revision for recreation. Roll back all changes on failure.
4. Read the global revision and both maps in one read transaction. Keep live and deleted keys disjoint. Prevent shared caching and redact proxy and application logs, including paths, query strings, headers and bodies.

## 3. Implement reviewed transfer

Follow all Phase 1 CSV defaults, quoting, sorting, limits and export bytes. Preview without writes. Report additions, unchanged rows, overwrites, tombstone recreations, duplicates, invalid records and colour defaults. Show conflicting values for review. Bind the preview digest to the exact input and revision. On confirmation recompute the preview and check the global revision inside the write transaction. Reject a changed file or stale review. Apply confirmed winners atomically, preserving unrelated rows. Never infer legacy provenance from spelling.

## 4. Deploy and prove recovery

- Deploy with Ansible and systemd. Use a persistent SQLite state directory, HTTPS through Caddy or an existing proxy, and optional private network access. Keep the database and backend port private. Document configuration, migrations, restart and token rotation.
- Schedule daily SQLite online backups or VACUUM INTO to protected storage off the database volume. Restore into an isolated empty state directory, run integrity checks and compare rows, tombstones, revision, token revocations and the next write. Account for tokens revoked since backup before reopening access.
- Document first deployment. Review legacy identities on the phone, preserve the original CSV and independent OJ edits, preview against an empty database, confirm once and compare exported values. Connect OJ first, then Android. For rollback pause both clients, save pending edits, reset cursors and reconcile before writes resume.

## 5. Verify and deliver

Use temporary databases and table-driven HTTP tests. Cover missing, wrong and revoked tokens, case collisions, malformed and oversized inputs, simultaneous writes against one base, lost-response retries, delete and recreate, consistent snapshots during writes, 304, stale imports, transaction rollback and a 50 KB Unicode CSV round trip. Verify persistence across systemd service restarts and exercise the restore procedure.

Provide Bun scripts for formatting, checks, compilation and tests. Run bun run fix, bun run check, bun run compile and bun run test. Review the diff and status, make focused conventional commits and report IDs, test results and any unverified deployment steps. Deliver the contract fixtures and runbook with the service.
