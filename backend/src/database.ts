import { Database } from 'bun:sqlite';
import { type Color, type Label, matchesLabel, type Row } from './model.ts';

const MIGRATIONS = [
	`
	CREATE TABLE user_tags (
		username TEXT PRIMARY KEY COLLATE BINARY NOT NULL,
		tag TEXT NOT NULL,
		color TEXT NOT NULL DEFAULT 'theme' CHECK (color IN ('theme','red','orange','green','blue','purple')),
		revision INTEGER NOT NULL UNIQUE CHECK (revision BETWEEN 1 AND 9007199254740991),
		updated_at TEXT NOT NULL,
		deleted_at TEXT
	) STRICT;
	CREATE TABLE sync_state (
		id INTEGER PRIMARY KEY CHECK (id = 1),
		revision INTEGER NOT NULL CHECK (revision BETWEEN 0 AND 9007199254740991)
	) STRICT;
	INSERT INTO sync_state VALUES (1, 0);
	CREATE TABLE tokens (
		id TEXT PRIMARY KEY NOT NULL,
		hash TEXT NOT NULL UNIQUE,
		created_at TEXT NOT NULL,
		revoked_at TEXT
	) STRICT;
`,
] as const;

export const openDatabase = (path: string, create = true) => {
	const db = new Database(path, { create, strict: true });
	try {
		db.run('PRAGMA busy_timeout = 5000');
		db.run('PRAGMA journal_mode = WAL');
		db.run('PRAGMA synchronous = FULL');
		db.transaction(() => {
			const version = db
				.query<{ user_version: number }, []>('PRAGMA user_version')
				.get()?.user_version;
			if (version === undefined || version > MIGRATIONS.length) {
				throw new Error('Unsupported database version.');
			}
			for (const [index, migration] of MIGRATIONS.entries()) {
				if (index >= version) {
					db.run(migration);
					db.run(`PRAGMA user_version = ${index + 1}`);
				}
			}
		}).immediate();
		return db;
	} catch (error) {
		db.close();
		throw error;
	}
};

type StoredRow = {
	username: string;
	tag: string;
	color: Color;
	revision: number;
	deleted_at: string | null;
};

export class TagStore {
	constructor(readonly db: Database) {}

	revision() {
		const entry = this.db
			.query<{ revision: number }, []>('SELECT revision FROM sync_state WHERE id = 1')
			.get();
		if (!entry) {
			throw new Error('Missing sync state.');
		}
		return entry.revision;
	}

	current(username: string): Row {
		const row = this.db
			.query<StoredRow, [string]>('SELECT * FROM user_tags WHERE username = ?')
			.get(username);
		if (!row) {
			return { username, revision: 0, state: 'absent' };
		}
		const { revision, tag, color, deleted_at } = row;
		if (deleted_at !== null) {
			return { username, revision, state: 'deleted' };
		}
		return { username, revision, state: 'live', tag, color };
	}

	snapshot() {
		return this.db
			.transaction(() => {
				const revision = this.revision();
				const entries = this.db
					.query<StoredRow, []>('SELECT username, tag, color, revision, deleted_at FROM user_tags')
					.all();
				const tags: Record<string, Label & { revision: number }> = Object.create(null);
				const deleted: Record<string, number> = Object.create(null);
				for (const row of entries) {
					if (row.deleted_at === null) {
						tags[row.username] = { tag: row.tag, color: row.color, revision: row.revision };
					} else {
						deleted[row.username] = row.revision;
					}
				}
				return { revision, tags, deleted };
			})
			.deferred();
	}

	write(username: string, label: Label | null, expectedRevision: number) {
		return this.db
			.transaction(() => {
				const current = this.current(username);
				const matches = label ? matchesLabel(current, label) : current.state !== 'live';
				if (matches) {
					return { conflict: false, row: current };
				}
				if (current.revision !== expectedRevision) {
					return { conflict: true, row: current };
				}
				return { conflict: false, row: this.save(username, label) };
			})
			.immediate();
	}

	// The caller must hold the same write transaction for inspection and saving.
	save(username: string, label: Label | null): Row {
		if (!this.db.inTransaction) {
			throw new Error('Saving requires an active transaction.');
		}
		this.db.run('UPDATE sync_state SET revision = revision + 1 WHERE id = 1');
		const revision = this.revision();
		const now = new Date().toISOString();
		this.db.run(
			`
			INSERT INTO user_tags (username, tag, color, revision, updated_at, deleted_at)
			VALUES (?, ?, ?, ?, ?, ?)
			ON CONFLICT(username) DO UPDATE SET tag = excluded.tag, color = excluded.color,
				revision = excluded.revision, updated_at = excluded.updated_at, deleted_at = excluded.deleted_at
		`,
			[username, label?.tag ?? '', label?.color ?? 'theme', revision, now, label ? null : now],
		);
		return this.current(username);
	}
}
