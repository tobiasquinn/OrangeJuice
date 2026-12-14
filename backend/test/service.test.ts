import { Database } from 'bun:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fixtures from '../fixtures/http.json';
import { backup, inspectBackup } from '../src/backup.ts';
import { MAX_USER_TAG_CSV_CHARS, parseUserTagsCsv } from '../src/csv.ts';
import { openDatabase, TagStore } from '../src/database.ts';
import { createHandler } from '../src/http.ts';
import { MAX_BODY_BYTES, MAX_USERNAME } from '../src/model.ts';
import { issueToken, revokeToken } from '../src/tokens.ts';

const TAGS = '/v1/tags';
const IMPORT = `${TAGS}/import`;
const EXPORT = `${TAGS}/export`;
const LIVE = { tag: 'line one\n二', color: 'purple', expectedRevision: 0 };
const TARGET = `${TAGS}/Alice`;

describe('Tag service', () => {
	let directory: string;
	let store: TagStore;
	let server: ReturnType<typeof Bun.serve>;
	let token: ReturnType<typeof issueToken>;

	beforeEach(() => {
		directory = mkdtempSync(join(tmpdir(), 'oj-tags-'));
		store = new TagStore(openDatabase(join(directory, 'tags.sqlite')));
		token = issueToken(store.db);
		server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: createHandler(store) });
	});

	afterEach(async () => {
		await server.stop(true);
		store.db.close();
		rmSync(directory, { recursive: true, force: true });
	});

	const request = (path: string, init?: RequestInit, secret = token.secret) => {
		const headers = new Headers(init?.headers);
		if (secret) {
			headers.set('Authorization', `Bearer ${secret}`);
		}
		return fetch(new URL(path, server.url), { ...init, headers });
	};

	const write = (method: 'PUT' | 'POST', path: string, body: unknown) =>
		request(path, {
			method,
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(body),
		});

	const preview = async (csv: string) => {
		const response = await write('POST', IMPORT, { csv });
		expect(response.status).toBe(200);
		return (await response.json()) as {
			digest: string;
			revision: number;
			counts: unknown;
			conflicts: unknown;
		};
	};

	it.each([
		['missing', TAGS, 'GET'],
		['wrong', EXPORT, 'GET'],
		['revoked', IMPORT, 'POST'],
		['revoked', TARGET, 'PUT'],
		['revoked', `${TARGET}?expectedRevision=0`, 'DELETE'],
	] as const)('rejects %s credentials on %s %s', async (kind, path, method) => {
		const revoked = issueToken(store.db);
		expect(revokeToken(store.db, revoked.id)).toBe(true);
		const secrets = { missing: '', wrong: 'x'.repeat(43), revoked: revoked.secret };
		const response = await request(
			path,
			{ method, headers: { 'If-None-Match': '"0"' } },
			secrets[kind],
		);
		expect(response.status).toBe(401);
		expect(response.headers.get('WWW-Authenticate')).toBe('Bearer');
		expect(await request(TAGS).then((reply) => reply.status)).toBe(200);
	});

	it.each([
		['blank label', { ...LIVE, tag: '  ' }],
		['invalid color', { ...LIVE, color: 'Purple' }],
		['extra field', { ...LIVE, extra: true }],
		['unsafe revision', { ...LIVE, expectedRevision: 2 ** 53 }],
		['string revision', { ...LIVE, expectedRevision: '0' }],
		['negative revision', { ...LIVE, expectedRevision: -1 }],
		['fractional revision', { ...LIVE, expectedRevision: 0.5 }],
		['unpaired surrogate', { ...LIVE, tag: '\ud800' }],
		['null JSON', null],
		['array JSON', []],
	])('rejects %s', async (_name, body) => {
		expect((await write('PUT', TARGET, body)).status).toBe(400);
		expect(store.revision()).toBe(0);
	});

	it.each([
		'%2F',
		'%5C',
		'%00',
		'%20',
		'%ZZ',
		'a'.repeat(MAX_USERNAME + 1),
	])('rejects invalid segment %s', async (segment) => {
		expect((await write('PUT', `${TAGS}/${segment}`, LIVE)).status).toBe(400);
	});

	it.each([
		'',
		'?expectedRevision=0&expectedRevision=0',
		'?expectedRevision=1e0',
		'?expectedRevision=01',
	])('rejects invalid delete query %s', async (query) => {
		expect((await request(`${TARGET}${query}`, { method: 'DELETE' })).status).toBe(400);
	});

	it('bounds streamed and declared bodies, and rejects malformed JSON and incorrect media types', async () => {
		const headers = { Authorization: `Bearer ${token.secret}`, 'Content-Type': 'application/json' };
		const handler = createHandler(store);
		const streamed = new ReadableStream({
			start(controller) {
				controller.enqueue(new Uint8Array(MAX_BODY_BYTES));
				controller.enqueue(new Uint8Array(1));
				controller.close();
			},
		});
		const cases = [
			{ headers, body: streamed, status: 413 },
			{
				headers: { ...headers, 'Content-Length': String(MAX_BODY_BYTES + 1) },
				body: '',
				status: 413,
			},
			{ headers, body: '{"PrivateExample":', status: 400 },
			{ headers, body: new Uint8Array([0xff]), status: 400 },
			{ headers: { ...headers, 'Content-Type': 'text/plain' }, body: '{}', status: 415 },
		];
		for (const { status, ...init } of cases) {
			const result = await handler(
				new Request(new URL(IMPORT, server.url), { method: 'POST', ...init }),
			);
			expect(result.status).toBe(status);
			expect(await result.text()).not.toContain('PrivateExample');
		}
		expect(store.revision()).toBe(0);
	});

	it('handles exact identities, conditional reads, tombstones and retries', async () => {
		for (const name of ['%20Alice%20', 'alice', 'constructor', '__proto__', 'caf%C3%A9']) {
			expect((await write('PUT', `${TAGS}/${name}`, LIVE)).status).toBe(200);
		}
		const response = await request(TAGS);
		const etag = response.headers.get('ETag');
		expect(etag).toBe('"5"');
		expect(response.headers.get('Cache-Control')).toBe('private, no-store');
		const { tags } = await response.json();
		expect(Object.keys(tags).sort()).toEqual([
			'Alice',
			'__proto__',
			'alice',
			'café',
			'constructor',
		]);
		const conditional = await request(TAGS, { headers: { 'If-None-Match': `"0", W/${etag}` } });
		expect(conditional.status).toBe(304);
		expect(await conditional.text()).toBe('');
		const retry = await write('PUT', TARGET, LIVE);
		expect(await retry.json()).toEqual({
			username: 'Alice',
			state: 'live',
			revision: 1,
			tag: LIVE.tag,
			color: LIVE.color,
		});

		const remove = (revision: number, path = TARGET) =>
			request(`${path}?expectedRevision=${revision}`, { method: 'DELETE' });
		expect(await (await remove(0, `${TAGS}/neverSeen`)).json()).toEqual({
			username: 'neverSeen',
			state: 'absent',
			revision: 0,
		});
		for (const revision of [1, 1]) {
			expect(await (await remove(revision)).json()).toEqual({
				username: 'Alice',
				state: 'deleted',
				revision: 6,
			});
		}
		expect(store.db.query('SELECT tag FROM user_tags WHERE username = ?').get('Alice')).toEqual({
			tag: '',
		});
		const stale = await write('PUT', TARGET, LIVE);
		expect(stale.status).toBe(409);
		expect(await stale.json()).toMatchObject({
			current: { username: 'Alice', state: 'deleted', revision: 6 },
		});
		expect((await write('PUT', TARGET, { ...LIVE, expectedRevision: 6 })).status).toBe(200);
		expect(store.revision()).toBe(7);
	});

	it('serializes simultaneous writes against the same base', async () => {
		const responses = await Promise.all([
			write('PUT', TARGET, LIVE),
			write('PUT', TARGET, { ...LIVE, tag: 'another' }),
		]);
		expect(responses.map(({ status }) => status).sort()).toEqual([200, 409]);
		const winner = await responses.find(({ ok }) => ok)?.json();
		const loser = await responses.find(({ ok }) => !ok)?.json();
		expect(loser.current).toEqual(winner);
		expect(store.revision()).toBe(1);
	});

	it('reads a consistent snapshot when another connection commits between queries', async () => {
		using second = openDatabase(join(directory, 'tags.sqlite'), false);
		const writer = new TagStore(second);
		writer.write('Alice', { tag: 'first', color: 'blue' }, 0);
		class InterleavedStore extends TagStore {
			override revision() {
				const revision = super.revision();
				writer.write('Alice', null, revision);
				return revision;
			}
		}
		const handler = createHandler(new InterleavedStore(store.db));
		const response = await handler(
			new Request(new URL(TAGS, server.url), {
				headers: { Authorization: `Bearer ${token.secret}` },
			}),
		);
		expect(response.headers.get('ETag')).toBe('"1"');
		expect(await response.json()).toEqual({
			revision: 1,
			tags: { Alice: { tag: 'first', color: 'blue', revision: 1 } },
			deleted: {},
		});
		expect(store.snapshot().deleted).toEqual({ Alice: 2 });
	});

	it('previews all outcomes and binds confirmation to exact CSV and reviewed revision', async () => {
		await write('PUT', TARGET, LIVE);
		await write('PUT', `${TAGS}/deleted`, { ...LIVE, tag: 'previous' });
		await request(`${TAGS}/deleted?expectedRevision=2`, { method: 'DELETE' });
		await write('PUT', `${TAGS}/same`, { ...LIVE, tag: 'same' });
		const csv =
			'Alice,first,theme\nAlice,changed,green\n,invalid\ndeleted,new,Red\nsame,same,Purple\nconstructor,,';
		const review = await preview(csv);
		expect(review.counts).toEqual({
			additions: 1,
			unchanged: 1,
			overwrites: 1,
			recreations: 1,
			duplicates: 1,
			invalid: 1,
			colorDefaults: 1,
		});
		expect(review.conflicts).toMatchObject([
			{ kind: 'overwrite', current: { tag: LIVE.tag }, incoming: { tag: 'changed' } },
			{ kind: 'recreate', current: { state: 'deleted', revision: 3 }, incoming: { tag: 'new' } },
		]);
		const confirmation = { digest: review.digest, revision: review.revision };
		expect(store.revision()).toBe(4);
		expect((await write('POST', IMPORT, { ...confirmation, csv: `${csv}\n` })).status).toBe(409);
		await write('PUT', `${TAGS}/unrelated`, LIVE);
		expect((await write('POST', IMPORT, { ...confirmation, csv })).status).toBe(409);
		const fresh = await preview(csv);
		expect(
			await (
				await write('POST', IMPORT, { csv, digest: fresh.digest, revision: fresh.revision })
			).json(),
		).toEqual({
			revision: 8,
			counts: review.counts,
		});
		expect(store.current('unrelated')).toMatchObject({ tag: LIVE.tag, revision: 5 });
		expect(store.current('same').revision).toBe(4);
	});

	it.each([
		['empty_csv', 'username,tag\n'],
		['empty_csv', ',no name'],
		['unsupported_csv_schema', 'username,notes\nalice,value'],
		['unsupported_csv_schema', 'username,tag\nalice,tag,red'],
		['malformed_csv', 'alice,"private'],
		['malformed_csv', 'alice,t"ag'],
		['malformed_csv', 'alice,"tag"x'],
	])('reports %s for invalid CSV', async (code, csv) => {
		const response = await write('POST', IMPORT, { csv });
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({ error: { code } });
		expect(store.revision()).toBe(0);
	});

	it('enforces the Harmonic UTF-16 limit independently of HTTP bytes', async () => {
		const csv = `a,${'😀'.repeat((MAX_USER_TAG_CSV_CHARS - 2) / 2)}`;
		expect((await write('POST', IMPORT, { csv })).status).toBe(200);
		expect((await write('POST', IMPORT, { csv: `${csv}x` })).status).toBe(413);
	});

	it('rolls back all imported winners and allocated revisions on SQLite failure', async () => {
		const csv = 'first,tag\nsecond,tag';
		const { digest, revision } = await preview(csv);
		store.db.run(`CREATE TRIGGER abort_insert BEFORE INSERT ON user_tags
			WHEN new.username = 'second' BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END`);
		expect((await write('POST', IMPORT, { csv, digest, revision })).status).toBe(500);
		expect(store.snapshot()).toEqual({ tags: {}, deleted: {}, revision: 0 });
		store.db.run('DROP TRIGGER abort_insert');
		expect((await write('POST', IMPORT, { csv, digest, revision })).status).toBe(200);
	});

	it('round-trips a 50 KB Unicode CSV using exact Harmonic export bytes', async () => {
		const input = Array.from(
			{ length: 1000 },
			(_, index) =>
				`reader${String(index).padStart(4, '0')},"Maintainer, ""友達""\nsecond line",Blue\r\n`,
		).join('');
		const expected = `username,category,color\r\n${input}`;
		expect(Buffer.byteLength(expected)).toBeGreaterThanOrEqual(50_000);
		expect(Buffer.byteLength(expected)).toBeLessThan(60_000);
		const csv = `\uFEFF\r\n${expected}`;
		const { digest, revision } = await preview(csv);
		expect((await write('POST', IMPORT, { csv, digest, revision })).status).toBe(200);
		const response = await request(EXPORT);
		expect(response.headers.get('Content-Type')).toBe('text/csv; charset=utf-8');
		expect(response.headers.get('Content-Disposition')).toMatch(
			/HarmonicUserTags\d{4}-\d{2}-\d{2}\.csv/u,
		);
		expect(await response.text()).toBe(expected);
		expect(parseUserTagsCsv(expected).tags).toHaveLength(1000);
	});

	it('matches the published client fixtures', async () => {
		for (const { request: input, response: expected } of fixtures.exchanges) {
			const headers = new Headers();
			for (const [name, value] of Object.entries(input.headers ?? {})) {
				if (value) {
					headers.set(name, value);
				}
			}
			const secret = headers.has('Authorization') ? '' : token.secret;
			if (input.body) {
				headers.set('Content-Type', 'application/json');
			}
			const response = await request(
				input.path,
				{
					method: input.method,
					headers,
					body: input.body ? JSON.stringify(input.body) : undefined,
				},
				secret,
			);
			expect(response.status).toBe(expected.status);
			for (const [name, value] of Object.entries(expected.headers ?? {})) {
				expect(response.headers.get(name)).toBe(value);
			}
			if (typeof expected.body === 'string' || expected.body === undefined) {
				expect(await response.text()).toBe(expected.body ?? '');
			} else {
				expect(await response.json()).toEqual(expected.body);
			}
		}
	});

	it('restores live rows, tombstones, token revocations and the next revision from an online backup', async () => {
		await write('PUT', TARGET, LIVE);
		await write('PUT', `${TAGS}/gone`, LIVE);
		await request(`${TAGS}/gone?expectedRevision=2`, { method: 'DELETE' });
		const android = issueToken(store.db);
		const retired = issueToken(store.db);
		revokeToken(store.db, retired.id);
		const destination = join(directory, 'backup.sqlite');
		const expected = backup(store.db, destination);
		expect(() => backup(store.db, destination)).toThrow();
		const restore = join(directory, 'restore');
		mkdirSync(restore);
		const restoredPath = join(restore, 'tags.sqlite');
		copyFileSync(destination, restoredPath);
		expect(inspectBackup(restoredPath)).toEqual(expected);
		const source = new Database(join(directory, 'tags.sqlite'), { readonly: true });
		try {
			expect(source.query('SELECT hash FROM tokens WHERE id = ?').get(token.id)).not.toEqual({
				hash: token.secret,
			});
		} finally {
			source.close();
		}
		using restoredDb = openDatabase(restoredPath, false);
		const restored = new TagStore(restoredDb);
		const handler = createHandler(restored);
		const useRestored = (path: string, secret: string, init?: RequestInit) =>
			handler(
				new Request(new URL(path, server.url), {
					...init,
					headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
				}),
			);
		expect((await useRestored(TAGS, retired.secret)).status).toBe(401);
		expect(await (await useRestored(TAGS, android.secret)).json()).toEqual(store.snapshot());
		const next = await useRestored(`${TAGS}/new`, token.secret, {
			method: 'PUT',
			body: JSON.stringify(LIVE),
		});
		expect(await next.json()).toMatchObject({ revision: 4 });
		expect(store.revision()).toBe(3);
	});
});
