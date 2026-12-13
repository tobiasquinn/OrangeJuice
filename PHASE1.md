# Phase 1 implementation brief for an LLM

Implement local Harmonic-compatible user tags in the OJ extension in this checkout. Deliver working code, tests and focused commits. Follow AGENTS.md. Read [FULL_PLAN.md](FULL_PLAN.md) for context. Stop after Phase 1. Leave Harmonic and the server untouched. Do not add sync UI, credentials, network requests, host permissions or a backend.

## User outcome

I can import a roughly 50 KB Harmonic CSV, see a coloured label beside each tagged HN username, edit or remove it from the browser, and export my changes for Harmonic. The extension works offline with locally stored tags. Users with no tags see no extra labels.

## Inspect before coding

- Read the router in `src/entrypoints/router.content/index.ts`, the user feature in `src/components/user/index.ts`, and the author link and profile handling in `src/components/follow/index.ts`. Inspect story, comment, threads, following and profile markup and tests. Check how new content enters the DOM.
- Inspect `src/components/user/show-user-info-hover.ts`, the muted-user controls, `src/utils/local-storage.ts`, `src/utils/preferences.ts`, `src/utils/preferences-live.ts` and `src/entrypoints/popup/popup-app.tsx`. Reuse the existing WXT lifecycle, settings and styling patterns.
- If available, read Harmonic's `UserTagsTransfer.kt`, `UserTagsTransferTest.kt`, `UserTagColor.kt` and `UserTagsRepository.kt` under `OTHER_PROJECTS/Harmonic-HN`. This directory is ignored by Git. Keep builds and tests independent of it. Use synthetic fixtures only.

## 1. Build a typed local repository

Create a focused module such as `src/utils/user-tags.ts`. Define a closed colour set and derive the TypeScript union from it.

```ts
const TAG_COLORS = ['theme', 'red', 'orange', 'green', 'blue', 'purple'] as const;
type TagColor = (typeof TAG_COLORS)[number];

interface UserTag {
    username: string;
    tag: string;
    color: TagColor;
}
```

- Store one trimmed nonempty label per trimmed exact username. Keep Alice and alice distinct. Do not guess legacy lowercase matches. Validate unknown values at storage and import boundaries.
- Use a versioned, JSON-serializable snapshot in extension-local storage through lStorage. An array of records plus an in-memory Map is sufficient. Treat keys such as __proto__ and constructor as data. Never store private tags in page storage or browser sync.
- Expose read, watch, upsert, remove and bulk merge operations. Write the whole import once. Serialize concurrent read-modify-write operations across tabs and the popup, for example through a single background writer with validated messages. Test that unrelated edits survive.
- Handle missing data as empty. Report unreadable data and failed writes without overwriting a valid snapshot or claiming success. Do not log private values.

## 2. Implement CSV transfer

Put pure parse and export functions in a module such as `src/utils/user-tags-csv.ts`. Start with table-driven tests. Use a CSV-aware parser that handles quoted fields, doubled quotes, embedded commas and newlines. Never split records naively on commas or newlines.

```csv
username,category,color
Alice,"Maintainer, core",Purple
alice,"Says ""hello""",Green
pg,Creator,Theme
```

| Input | Expected behaviour |
| --- | --- |
| UTF-8 BOM, CRLF or LF, blank lines | Strip an initial BOM and ignore empty records. |
| username,category,color or username,tag | Accept either header and headerless records. Detect the first username header case-insensitively. |
| Missing or blank username | Skip and count the invalid record. |
| Missing or blank category | Use Imported, following Harmonic. Preserve internal whitespace and line breaks. |
| Missing or unknown colour | Use Theme. Match known labels case-insensitively. |
| Duplicate exact username | Last valid row wins. Count duplicates separately. |
| Empty, header-only, unreadable or structurally broken input | Explain the problem and leave storage unchanged. |
| More than 512 × 1024 decoded UTF-16 code units | Reject before parsing to match Harmonic's MAX_CHARS. |

Preview additions, overwrites, duplicates and skipped rows. Require confirmation before merging. Imported rows win for matching usernames. Keep unrelated local records. Cancellation must have no side effects. Reject unsupported schemas clearly.

Export UTF-8 CSV with the exact header `username,category,color`, title-case colour labels, CRLF records and a final CRLF. Sort by lowercased username then exact username using deterministic string comparison. Quote fields containing commas, double quotes, CR or LF and double embedded quotes. Use `HarmonicUserTagsYYYY-MM-DD.csv`. Warn if the output exceeds Harmonic's import limit. Revoke download object URLs after use.

## 3. Render labels efficiently

- Add a feature under `src/components/user/` and register it through the router. The existing user feature requires login. Ensure tag display also works signed out without changing login requirements for unrelated features.
- Start with `a.hnuser` on supported HN pages. Prefer the exact id from a validated HN profile URL. Handle the profile identity separately using the existing profile conventions. Cover listings, story authors, comments, threads, following and any search views already supported by OJ. Ignore deleted authors and unrelated links.
- Insert one extension-owned sibling label beside the username. Preserve anchor text, href, focus, click targets and follow controls. Never place tags in the link or rewrite page HTML. Use textContent and allowlisted CSS classes. Keep long labels readable without breaking narrow layouts. Support light and dark modes and sufficient contrast.
- Load one lookup map per document. Update repeated occurrences and open tabs from storage changes. Remove stale labels when hidden, deleted or reassigned. Reuse existing insertion hooks where possible. If necessary, observe only relevant added subtrees, batch work and ignore self-generated mutations. Avoid polling and full-page scans per mutation.
- Make initialization idempotent. Clean up watchers, observers, event handlers, pending work and injected UI on context invalidation. Use the supplied document throughout.

## 4. Add editing and settings

Provide a shared editor from the existing user hover interface and a keyboard-accessible profile control that works independently of hover. Show the target username, current text, six named colour options, Save, Cancel and Remove. Allow multiline labels. Reject blank saves and use explicit removal. Preserve the draft on failure, announce errors, support Escape and restore focus. Prevent hover dismissal while interacting with the editor.

Add a User Tags section to the popup with **Show user tags**, **Show tag colours**, **Import CSV** and **Export CSV**. Default both switches on. Hiding colours uses neutral styling and retains stored colours. Hiding labels retains data and editor access. Apply preferences immediately across tabs. Use labelled native controls and accessible status feedback. Verify file selection and confirmation survive popup dismissal. Use a dedicated extension page for transfer if necessary.

## 5. Verify and deliver

Use top-level describe blocks, table-driven cases and valid DOM fixtures. Write failing regression tests before fixing any bugs encountered. Await asynchronous rendering in tests.

- Test all CSV cases above, exact export bytes, all six colours, Unicode, multiline round trips, the size boundary and a realistic 50 KB import. Verify one bulk write and no changes on cancellation or failure.
- Test storage persistence, case collisions, adversarial keys, concurrent edits, missing or corrupt data, and watcher cleanup.
- Test repeated authors, dynamically added comments, reinitialization, removal, visibility and colour settings, signed-out display, profile editing, hover controls and coexistence with follow and mute. Ensure HTML-like labels render literally.
- Exercise the popup, keyboard navigation, narrow layouts and both themes. In Chrome and Firefox where available, import the fixture, edit in one tab, verify another tab updates, restart, export and compare reimported values. Check that tags generate no network activity.
- Run `bun run fix`, `bun run check`, `bun run compile` and `bun run test`. Inspect formatting changes and resolve regressions. Record any unavailable browser checks explicitly.
- Review `git diff --stat`, `git diff` and `git status --short`. Make focused conventional commits using jj, verify a clean working copy and report commit IDs, checks and outstanding limitations.
