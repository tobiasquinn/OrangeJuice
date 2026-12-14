import type { Database } from 'bun:sqlite';
import { createHash, randomBytes, randomUUID } from 'node:crypto';

const BEARER = /^Bearer ([\w-]{43})$/iu;
const HASH_ALGORITHM = 'sha256';

export const sha256 = (value: string) => createHash(HASH_ALGORITHM).update(value).digest('hex');

export const authenticate = (db: Database, authorization: string | null) => {
	const secret = authorization?.match(BEARER)?.[1];
	return Boolean(
		secret &&
			db.query('SELECT 1 FROM tokens WHERE hash = ? AND revoked_at IS NULL').get(sha256(secret)),
	);
};

export const issueToken = (db: Database) => {
	const id = randomUUID();
	const secret = randomBytes(32).toString('base64url');
	db.run('INSERT INTO tokens (id, hash, created_at) VALUES (?, ?, ?)', [
		id,
		sha256(secret),
		new Date().toISOString(),
	]);
	return { id, secret };
};

export const revokeToken = (db: Database, id: string) =>
	db.run('UPDATE tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?', [
		new Date().toISOString(),
		id,
	]).changes === 1;
