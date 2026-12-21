import { describe, expect, it, vi } from 'vitest';
import fixtures from '../../backend/fixtures/http.json';
import lStorage from './local-storage.ts';
import { createTagApi, serverOrigin } from './user-tag-api.ts';
import { acknowledgeOperation, applySnapshot } from './user-tag-sync.ts';
import { type SyncRecord, snapshotSchema } from './user-tag-sync-state.ts';
import { createUserTagWriter, readTagRecord, USER_TAGS_STORAGE_KEY } from './user-tags.ts';

const makeRecord = (): SyncRecord => ({
	version: 2,
	tags: [{ username: 'Alice', tag: 'Local', color: 'blue' }],
	link: {
		id: 'server',
		origin: 'https://example.com',
		enabled: true,
		reviewing: true,
		snapshot: null,
		bases: [],
		queue: [],
		conflicts: [],
		lastSuccess: null,
		error: null,
		paused: false,
	},
});

describe('user tag sync', () => {
	it.each(['http://example.com', 'https://user:pass@example.com', 'https://example.com/path'])(
		'rejects invalid origins %s',
		(url) => {
			expect(() => serverOrigin(url)).toThrow();
		}
	);

	it('uses the published full snapshot and conditional read fixtures', async () => {
		const [full, unchanged] = fixtures.exchanges.filter(
			(entry) =>
				entry.request.path === '/v1/tags' && [200, 304].includes(entry.response.status)
		);
		if (!(full && unchanged)) {
			throw new Error('Missing fixtures.');
		}
		const transport = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(
				new Response(JSON.stringify(full.response.body), {
					status: 200,
					headers: { ETag: full.response.headers?.ETag ?? '' },
				})
			)
			.mockResolvedValueOnce(
				new Response(null, {
					status: 304,
					headers: { ETag: unchanged.response.headers?.ETag ?? '' },
				})
			);
		const api = createTagApi(
			'https://example.com',
			'secret',
			new AbortController().signal,
			transport
		);
		const snapshot = await api.snapshot();
		expect(snapshot?.revision).toBe(2);
		expect(await api.snapshot(2)).toBeNull();
		expect(transport).toHaveBeenLastCalledWith(
			new URL('https://example.com/v1/tags'),
			expect.objectContaining({
				redirect: 'error',
				headers: { Authorization: 'Bearer secret', 'If-None-Match': '"2"' },
			})
		);
	});

	it('preserves exact prototype keys and rejects invalid map overlap', () => {
		const snapshot = snapshotSchema.parse(
			JSON.parse(
				'{"revision":2,"tags":{"__proto__":{"tag":"A","color":"red","revision":1},"constructor":{"tag":"B","color":"blue","revision":2}},"deleted":{}}'
			)
		);
		expect(Object.keys(snapshot.tags)).toEqual(['__proto__', 'constructor']);
		expect(snapshotSchema.safeParse({ ...snapshot, deleted: { constructor: 2 } }).success).toBe(
			false
		);
	});

	it('reviews initial differences, downloads server-only rows and preserves queued edits during a snapshot', async () => {
		const record = makeRecord();
		applySnapshot(record, {
			revision: 2,
			tags: {
				Alice: { tag: 'Remote', color: 'red', revision: 1 },
				alice: { tag: 'Other', color: 'green', revision: 2 },
			},
			deleted: {},
		});
		expect(record.link?.conflicts.map((conflict) => conflict.server.username)).toEqual([
			'Alice',
		]);
		expect(record.tags).toContainEqual({ username: 'alice', tag: 'Other', color: 'green' });
		await lStorage.setItem(USER_TAGS_STORAGE_KEY, record);
		await createUserTagWriter()({
			action: 'merge',
			tags: [{ username: 'alice', tag: 'Offline', color: 'green' }],
		});
		const restarted = await readTagRecord();
		expect(restarted.link?.queue[0]).toMatchObject({ username: 'alice', base: 2 });
		applySnapshot(restarted, {
			revision: 3,
			tags: { Alice: { tag: 'Remote', color: 'red', revision: 1 } },
			deleted: { alice: 3 },
		});
		expect(restarted.tags).toContainEqual({
			username: 'alice',
			tag: 'Offline',
			color: 'green',
		});
		expect(restarted.link?.snapshot?.revision).toBe(3);
	});
	it('retries a lost acknowledgement and rebases a successor without advancing the cursor', async () => {
		const record = makeRecord();
		applySnapshot(record, {
			revision: 1,
			tags: { Alice: { tag: 'Local', color: 'blue', revision: 1 } },
			deleted: {},
		});
		await lStorage.setItem(USER_TAGS_STORAGE_KEY, record);
		const writer = createUserTagWriter();
		await writer({
			action: 'merge',
			tags: [{ username: 'Alice', tag: 'First', color: 'red' }],
		});
		const initial = await readTagRecord();
		const operation = initial.link?.queue[0];
		if (!operation) {
			throw new Error('Queue missing.');
		}
		const transport = vi
			.fn<typeof fetch>()
			.mockRejectedValueOnce(new Error('Lost response'))
			.mockResolvedValueOnce(
				new Response(
					JSON.stringify({
						username: 'Alice',
						state: 'live',
						tag: 'First',
						color: 'red',
						revision: 3,
					}),
					{ status: 200 }
				)
			);
		const api = createTagApi(
			'https://example.com',
			'secret',
			new AbortController().signal,
			transport
		);
		await expect(api.push(operation)).rejects.toThrow('Lost response');
		await writer({
			action: 'merge',
			tags: [{ username: 'Alice', tag: 'Second', color: 'green' }],
		});
		const restarted = await readTagRecord();
		const retry = restarted.link?.queue[0];
		if (!(retry && restarted.link)) {
			throw new Error('Queue missing after restart.');
		}
		expect(retry.id).toBe(operation.id);
		const result = await api.push(retry);
		acknowledgeOperation(restarted.link, retry, result.row, result.conflict);
		expect(restarted.link.queue).toEqual([
			expect.objectContaining({
				base: 3,
				value: { username: 'Alice', tag: 'Second', color: 'green' },
			}),
		]);
		expect(restarted.link.snapshot?.revision).toBe(1);
		applySnapshot(restarted, {
			revision: 3,
			tags: {
				Alice: { tag: 'First', color: 'red', revision: 3 },
				other: { tag: 'Unseen', color: 'orange', revision: 2 },
			},
			deleted: {},
		});
		expect(restarted.tags).toEqual(
			expect.arrayContaining([
				{ username: 'Alice', tag: 'Second', color: 'green' },
				{ username: 'other', tag: 'Unseen', color: 'orange' },
			])
		);
	});

	it.each([
		{ revision: 1, tags: { Alice: { tag: 'Bad', color: 'pink', revision: 1 } }, deleted: {} },
		{ revision: 1, tags: {}, deleted: { Alice: 2 } },
		{ revision: 1, tags: {}, deleted: { Alice: 0 } },
	])('rejects malformed snapshots %#', async (body) => {
		const transport = vi
			.fn<typeof fetch>()
			.mockResolvedValue(
				new Response(JSON.stringify(body), { status: 200, headers: { ETag: '"1"' } })
			);
		await expect(
			createTagApi(
				'https://example.com',
				'secret',
				new AbortController().signal,
				transport
			).snapshot()
		).rejects.toThrow('Invalid server snapshot');
	});
	it('keeps a reviewed conflict stable after storage parsing and invalidates it on server change', async () => {
		const record = makeRecord();
		const snapshot = {
			revision: 1,
			tags: { Alice: { tag: 'Remote', color: 'green' as const, revision: 1 } },
			deleted: {},
		};
		applySnapshot(record, snapshot);
		const original = record.link?.conflicts[0]?.id;
		await lStorage.setItem(USER_TAGS_STORAGE_KEY, record);
		const restored = await readTagRecord();
		applySnapshot(restored, snapshot);
		expect(restored.link?.conflicts[0]?.id).toBe(original);
		applySnapshot(restored, { revision: 2, tags: {}, deleted: { Alice: 2 } });
		expect(restored.link?.conflicts[0]?.id).not.toBe(original);
		expect(restored.link?.conflicts[0]?.server).toEqual({
			username: 'Alice',
			state: 'deleted',
			revision: 2,
		});
	});
	it('keeps a tombstone conflict and acknowledges unrelated keys using the published conflict fixture', async () => {
		const exchange = fixtures.exchanges.find(
			(entry) => entry.response.status === 409 && entry.request.path === '/v1/tags/alice'
		);
		if (!exchange) {
			throw new Error('Missing conflict fixture.');
		}
		const transport = vi
			.fn<typeof fetch>()
			.mockResolvedValue(
				new Response(JSON.stringify(exchange.response.body), { status: 409 })
			);
		const api = createTagApi(
			'https://example.com',
			'secret',
			new AbortController().signal,
			transport
		);
		const operation = {
			id: 'stale',
			username: 'alice',
			base: 2,
			value: { username: 'alice', tag: 'Stale', color: 'blue' as const },
		};
		const record = makeRecord();
		const { link } = record;
		if (!link) {
			throw new Error('Missing link.');
		}
		const unrelated = { id: 'other', username: 'Alice', base: 1, value: null };
		link.queue = [operation, unrelated];
		const response = await api.push(operation);
		acknowledgeOperation(link, operation, response.row, response.conflict);
		expect(link.conflicts[0]?.server).toEqual({
			username: 'alice',
			state: 'deleted',
			revision: 4,
		});
		acknowledgeOperation(
			link,
			unrelated,
			{ username: 'Alice', state: 'deleted', revision: 5 },
			false
		);
		expect(link.queue).toEqual([operation]);
	});
});
