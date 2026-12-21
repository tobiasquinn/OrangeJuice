import { describe, expect, it, vi } from 'vitest';
import fixtures from '../../backend/fixtures/http.json';
import lStorage from './local-storage.ts';
import { createTagApi, serverOrigin } from './user-tag-api.ts';
import { applySnapshot } from './user-tag-sync.ts';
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
});
