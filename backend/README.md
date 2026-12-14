# OrangeJuice tag service

A single-user Bun and SQLite API for sharing private tags between OJ and Harmonic. See the [API contract](CONTRACT.md) for wire examples.

## Local development

From this directory, use Bun 1.3.14 or later.

```sh
bun install --frozen-lockfile
bun run fix
bun run check
bun run compile
bun run test
bun run start
```

Local defaults are `TAG_DB_PATH=./data/tags.sqlite`, `TAG_HOST=127.0.0.1` and `TAG_PORT=8080`.

## Deploy to the server

The [inventory](ansible/inventory.ini) uses the existing HealthTracker SSH hostname, `healthtracker.tobiasquinn.com`. You can pass SSH or Ansible options after the recipe, for example `just backend-install -u your-admin-user`. The Debian server needs Python 3, SSH key access and a sudo-capable account. Run from the repository root.

```sh
install -m 0600 backend/.env.example backend/.env
just backend-check
just backend-install
```

The build produces one Linux executable with the Bun runtime included. It targets x86-64 by default. Set `HN_SYNC_BUN_TARGET=bun-linux-arm64` on the controller if the server is ARM64. Ansible checks that the binary runs on the host, installs it into `/opt/hn-sync`, and supplies the environment through a root-only `/etc/hn-sync/hn-sync.env` file. It enables the `hn-sync` systemd service and checks that the loopback API responds with the bearer challenge. A changed executable, unit or environment triggers a restart. Re-running after a failed activation retries the release.

The service runs as the unprivileged `hn-sync` account and binds to `127.0.0.1:8787` by default, alongside HealthTracker on port 8080. SQLite and its WAL files live in `/var/lib/hn-sync`. Versioned database migrations run at startup. Use `sudo systemctl status hn-sync` to inspect the service or `sudo systemctl restart hn-sync` to restart it. Take an online backup before upgrades and rebuild and reinstall with `just backend-install`.

When ready to expose the service, point DNS for `hn-sync.tobiasquinn.com` at your proxy and add the [sample site](ansible/hn-sync.caddy) to your existing Caddy configuration. Change the upstream if you set a different port. With another reverse proxy, use the same hostname and upstream, terminate HTTPS at the proxy, preserve the original path and `Authorization` header, and disable caching and request logging. Keep the backend port unpublished. Check proxy runtime and error logging as well as access logs so request paths, query strings, headers and bodies stay private. For private access, expose the HTTPS site only on the VPN interface with a certificate trusted by both clients. The Ansible playbook operates independently of DNS and the proxy. [Caddy automatic HTTPS](https://caddyserver.com/docs/automatic-https)

## Issue tokens and seed the service

On the server, issue separate credentials for OJ and Android by running this command twice from a private terminal.

```sh
sudo -u hn-sync env TAG_DB_PATH=/var/lib/hn-sync/tags.sqlite /opt/hn-sync/hn-sync issue-token
```

The output contains a token ID and its one-time secret. SQLite stores SHA-256 hashes of randomly generated 256-bit secrets. Save the secrets and keep an operations record mapping token IDs to devices. Test each credential with an authenticated `GET /v1/tags`.

Review Harmonic's legacy identities on the phone. Preserve the original export and back up independent OJ edits. Preview against an empty service using a UTF-8 JSON request with the original CSV as its `csv` field. Review defaults, invalid records, duplicates and conflicts, then confirm once with the exact CSV string, digest and revision. If confirmation loses its response, compare the snapshot or export with the reviewed winners before previewing again. Compare the exported values by exact username, tag and color. Connect OJ first and Android second as their sync features become available. Reconcile differences before enabling writes and verify changes in both directions with a synthetic account.

On rotation, issue a replacement, update and test the one device, then run the same admin command with `revoke-token ID` in place of `issue-token`. Revoke a compromised credential before issuing a replacement. `list-tokens` prints IDs and timestamps. Record revocations off the service volume so you can replay them following a restore.

## Daily online backups

Provision encrypted backup storage off the database volume and mount it directly at `/srv/hn-sync-backups`. Set the mounted directory's owner to `hn-sync:hn-sync` and mode to 0700. Ansible enables `hn-sync-backup.timer` for 03:15 UTC daily. The backup service runs only while this path is a mount point, so a missing backup disk cannot send backups onto the server's root filesystem.

After mounting the storage, run `sudo systemctl start hn-sync-backup.service` and check its status and the resulting files. The job uses SQLite `VACUUM INTO`, runs `PRAGMA integrity_check` on the copy, and writes a timestamped backup and manifest with mode 0600. The manifest contains the global revision and a fingerprint of the complete tag, tombstone and token records. Monitor the timer and the age of the latest database and manifest. Apply retention to each pair together. [SQLite VACUUM INTO](https://www.sqlite.org/lang_vacuum.html#vacuuminto)

## Recovery drill and rollback

Pause both clients and preserve their pending edits, current exports and the current database. Identify revocations since the backup. On the server, copy the chosen backup into a protected, empty recovery directory as the service user.

```sh
backup=/srv/hn-sync-backups/tags-20261214T031500Z.sqlite
recovery=$(sudo -u hn-sync mktemp -d /var/lib/hn-sync/recovery.XXXXXXXX)
sudo -u hn-sync install -m 0600 "$backup" "$recovery/tags.sqlite"
sudo -u hn-sync /opt/hn-sync/hn-sync inspect-backup "$recovery/tags.sqlite"
```

Compare the reported revision and fingerprint with the saved manifest. For a synthetic drill, run `sudo -u hn-sync env TAG_HOST=127.0.0.1 TAG_PORT=18787 TAG_DB_PATH="$recovery/tags.sqlite" /opt/hn-sync/hn-sync serve` in a separate terminal. Compare its authenticated snapshot with the source, verify active and revoked tokens, and confirm the next new row gets the saved global revision plus one. Use a fresh recovery directory for a production restore.

Before reopening access, replay later revocations against the recovered database using the admin command with `TAG_DB_PATH="$recovery/tags.sqlite"`. If the revocation record is incomplete, revoke every inherited credential and issue new ones. Reissue credentials issued after the backup.

Stop `hn-sync-backup.timer` and let any in-progress backup finish. Stop `hn-sync.service` before moving database files. Keep the previous database and any WAL and SHM files together in a protected directory. A WAL from the old database must stay with that database. Move the verified recovered database and its sidecars, if present, into the original state directory. Start the service and backup timer, check access over HTTPS and keep clients paused while resetting snapshot ETags and reconciling pending edits against the restored revisions. The restored server can reuse revisions issued after the backup. Resume OJ first, then Harmonic. Retain the previous database until reconciliation is complete.
