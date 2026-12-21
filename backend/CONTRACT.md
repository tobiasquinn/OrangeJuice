# User tag API v1

This contract is shared by [OJ Phase 3](../PHASE3.md) and [Harmonic Phase 4](../PHASE4.md). [Synthetic HTTP exchanges](fixtures/http.json) and the matching [CSV](fixtures/synthetic.csv) can be used as client fixtures. The exchanges start from an empty database.

## Requests

Use HTTPS and send `Authorization: Bearer <token>` on every request, including conditional reads and transfers. Send JSON writes as UTF-8 with `Content-Type: application/json`. The service allows up to 3,149,824 request body bytes. It accepts exact, trimmed case-sensitive usernames of 1–256 UTF-16 code units. Encode each username as one URL path segment. Username separators `/` and `\`, control characters, unpaired surrogates and the dot segments `.` and `..` are invalid. Tag text is trimmed, must contain 1–524,288 UTF-16 code units after trimming, and may include internal whitespace and line breaks. NUL and unpaired surrogates are invalid. The six JSON colors are `theme`, `red`, `orange`, `green`, `blue` and `purple`. Revisions are nonnegative safe integers. DELETE uses one canonical decimal query parameter.

| Request                                         | Success                                                                                                                                                                                                                                                          |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /v1/tags`                                  | `200` with global `revision`, a `tags` map of live `{tag,color,revision}` entries, and a disjoint `deleted` map of username to tombstone revision. The quoted global revision is the `ETag`. A matching `If-None-Match` returns a bodyless `304` with that ETag. |
| `PUT /v1/tags/{username}`                       | With `{tag,color,expectedRevision}`, returns `200` and the live row envelope.                                                                                                                                                                                    |
| `DELETE /v1/tags/{username}?expectedRevision=2` | Returns `200` and the deleted or absent row envelope.                                                                                                                                                                                                            |
| `POST /v1/tags/import`                          | With `{csv}`, returns `200` and a preview. With `{csv,digest,revision}`, returns `200` and counts plus the resulting global revision.                                                                                                                            |
| `GET /v1/tags/export`                           | `200` and a UTF-8 `text/csv` attachment of live rows, named `HarmonicUserTagsYYYY-MM-DD.csv` using the UTC date.                                                                                                                                                 |

Browser calls originate in the OJ background extension context using the configured host permission. Android uses native HTTPS requests. The service sends `Cache-Control: private, no-store`. Each client persists the ETag of its last fully applied snapshot and sends it explicitly.

## Revision semantics

The same row envelope appears on write success and as `current` in a row conflict. It has `username`, `revision` and `state` (`live`, `deleted` or `absent`). Only live envelopes include `tag` and `color`. Zero is reserved for an absent row or the initial snapshot. A state-changing write increments the global revision exactly once. A retry that already matches the desired state returns the current row without incrementing. Recreating a deleted tag requires the tombstone revision. A successful mutation response supplies the row's new base revision. Only a complete snapshot advances the client cursor.

## Reviewed transfer

A preview returns `revision`, `digest`, `counts` and `conflicts`. The counts report `additions`, `unchanged`, `overwrites`, `recreations`, `duplicates`, `invalid` and `colorDefaults`. Each conflict lists its `kind` (`overwrite` or `recreate`), the current row envelope and the incoming `{username,tag,color}` winner. Duplicate counts include every additional valid row for the same exact username. Color defaults count missing and unknown colors among valid records, including duplicates. Explicit Theme is a recognized color. Invalid records include blank usernames and fields failing service username or tag validation. Malformed quoting, unsupported schemas and files with zero valid rows reject the whole input.

CSV follows the [Phase 1 rules](../PHASE1.md#2-implement-csv-transfer), including the 524,288 UTF-16 code unit limit before BOM removal. The last valid exact duplicate wins. Blank categories default to Imported. Missing and unrecognized colors default to Theme. Exports sort by lowercase username then exact username, use title-case colors, CRLF record endings and a final CRLF. `X-Harmonic-Importable: false` warns when the complete export exceeds the Harmonic import size limit. The full CSV is still available.

For confirmation, send the exact CSV string as previewed, including its line endings and any BOM, together with the returned digest and revision. The digest binds the decoded CSV string and global revision. It is opaque to clients. A change to the CSV or a newer global revision requires another preview. The confirm transaction changes only winning rows whose state differs and preserves all other rows. Preview and export carry no legacy-spelling provenance.

## Errors

The JSON error envelope is `{"error":{"code":"invalid_input","message":"Invalid request fields."}}`. Branch on status and code. A transport-level rejection can have an empty or non-JSON body.

| Status | Codes and behavior                                                                                                                     |
| ------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| `400`  | `invalid_input`, `invalid_json`, `malformed_csv`, `unsupported_csv_schema` or `empty_csv`. Fix the input before retrying.              |
| `401`  | `unauthorized` for missing, wrong or revoked credentials. Includes `WWW-Authenticate: Bearer`. Pause sync until credentials are fixed. |
| `404`  | `not_found` for an unknown method and path combination.                                                                                |
| `409`  | `revision_conflict` includes `current` for row review. `stale_preview` calls for a new import review.                                  |
| `413`  | `body_too_large` or `csv_too_large`. The server or proxy can reject oversized bodies before the handler.                               |
| `415`  | `unsupported_media_type` for a JSON request with a missing or unsupported Content-Type.                                                |
| `500`  | `internal_error` with a generic message. Writes remain atomic.                                                                         |
