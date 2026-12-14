import { Database } from 'bun:sqlite';
import { closeSync, fsyncSync, linkSync, mkdtempSync, openSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { sha256 } from './tokens.ts';

export const inspectBackup = (path: string) => {
	const db = new Database(path, { readonly: true, strict: true });
	try {
		return db
			.transaction(() => {
				const integrity = db.query<{ integrity_check: string }, []>('PRAGMA integrity_check').all();
				if (integrity.length !== 1 || integrity[0]?.integrity_check !== 'ok') {
					throw new Error('Database integrity check failed.');
				}
				const sync = db.query('SELECT * FROM sync_state ORDER BY id').all();
				const rows = db.query('SELECT * FROM user_tags ORDER BY username').all();
				const tokens = db.query('SELECT * FROM tokens ORDER BY id').all();
				return { sync, fingerprint: sha256(JSON.stringify([sync, rows, tokens])) };
			})
			.deferred();
	} finally {
		db.close();
	}
};

const syncPath = (path: string) => {
	const descriptor = openSync(path, 'r');
	try {
		fsyncSync(descriptor);
	} finally {
		closeSync(descriptor);
	}
};

export const backup = (db: Database, destination: string) => {
	process.umask(0o077);
	const directory = mkdtempSync(join(dirname(destination), '.tag-backup-'));
	const temporary = join(directory, 'tags.sqlite');
	try {
		db.run('VACUUM INTO ?', [temporary]);
		const result = inspectBackup(temporary);
		syncPath(temporary);
		// Publish a verified file atomically without overwriting an existing backup.
		linkSync(temporary, destination);
		syncPath(dirname(destination));
		return result;
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
};
