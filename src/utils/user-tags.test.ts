import { beforeEach, describe, expect, it, vi } from 'vitest';
import lStorage from '@/utils/local-storage.ts';
import {
	createUserTagWriter,
	readUserTags,
	USER_TAGS_STORAGE_KEY,
	watchUserTags,
} from '@/utils/user-tags.ts';

const tag = (username: string, label = username) => ({ username, tag: label, color: 'theme' });
const merge = (...tags: ReturnType<typeof tag>[]) => ({ action: 'merge', tags });

describe('user tags storage', () => {
	beforeEach(async () => {
		await lStorage.setItem(USER_TAGS_STORAGE_KEY, null);
	});

	it('starts empty and preserves exact keys across concurrent writes and reopening', async () => {
		const write = createUserTagWriter();
		await Promise.all([
			write(merge(tag(' Alice ', ' Admin '), tag('__proto__'))),
			write(merge(tag('alice'), tag('constructor'))),
		]);
		expect([...(await readUserTags())]).toEqual([
			['Alice', tag('Alice', 'Admin')],
			['__proto__', tag('__proto__')],
			['alice', tag('alice')],
			['constructor', tag('constructor')],
		]);
		await createUserTagWriter()({ action: 'remove', username: ' Alice ' });
		expect((await readUserTags()).has('Alice')).toBe(false);
		expect((await readUserTags()).has('alice')).toBe(true);
	});

	it.each([
		{ version: 2, tags: [] },
		{ version: 1, tags: [{ ...tag('alice'), color: 'invalid' }] },
		{ version: 1, tags: [tag('alice'), tag(' alice ')] },
	])('preserves corrupt storage %#', async (stored) => {
		await lStorage.setItem(USER_TAGS_STORAGE_KEY, stored);
		await expect(readUserTags()).rejects.toThrow('Could not read');
		await expect(createUserTagWriter()(merge(tag('bob')))).rejects.toThrow('Could not read');
		expect(await lStorage.getItem(USER_TAGS_STORAGE_KEY)).toEqual(stored);
	});

	it('validates mutations, writes a bulk merge once and recovers after a failed write', async () => {
		const write = createUserTagWriter();
		await write(merge(tag('original')));
		const set = vi.spyOn(lStorage, 'setItem').mockRejectedValueOnce(new Error('quota'));
		await expect(write(merge(tag(' ')))).rejects.toThrow('Invalid');
		await expect(write(merge(tag('failed')))).rejects.toThrow('Could not save');
		expect([...(await readUserTags().then((tags) => tags.keys()))]).toEqual(['original']);
		await write(merge(tag('first'), tag('second')));
		expect(set).toHaveBeenCalledTimes(2);
		expect([...(await readUserTags().then((tags) => tags.keys()))]).toEqual([
			'original',
			'first',
			'second',
		]);
	});

	it('reports invalid updates and stops watching on cleanup', async () => {
		const update = vi.fn();
		const unwatch = watchUserTags(update);
		await lStorage.setItem(USER_TAGS_STORAGE_KEY, 'invalid');
		await vi.waitFor(() => expect(update).toHaveBeenCalledWith({ error: expect.any(Error) }));
		unwatch();
		await lStorage.setItem(USER_TAGS_STORAGE_KEY, null);
		expect(update).toHaveBeenCalledTimes(1);
	});
});
