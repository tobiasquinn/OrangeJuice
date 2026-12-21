import { z } from 'zod';
import { browser } from '#imports';
import lStorage from '@/utils/local-storage.ts';

import {
	labelSchema,
	type SyncLink,
	type SyncRecord,
	syncRecordSchema,
	SYNC_TAG_COLORS as TAG_COLORS,
	usernameSchema,
} from './user-tag-sync-state.ts';

export { SYNC_TAG_COLORS as TAG_COLORS } from './user-tag-sync-state.ts';
export type TagColor = (typeof TAG_COLORS)[number];

export interface UserTag {
	color: TagColor;
	tag: string;
	username: string;
}

export const USER_TAGS_STORAGE_KEY = 'oj_user_tags';
const WRITE_MESSAGE = 'oj:write-user-tags';
const SNAPSHOT_ERROR = 'Could not read saved user tags.';
const WRITE_ERROR = 'Could not save user tags.';
const nonemptyText = z.string().trim().min(1);
const tagSchema = z.object({
	username: nonemptyText,
	tag: nonemptyText,
	color: z.enum(TAG_COLORS),
});
const snapshotSchema = z.object({ version: z.literal(1), tags: z.array(tagSchema) });
const mutationSchema = z.discriminatedUnion('action', [
	z.object({ action: z.literal('merge'), tags: z.array(tagSchema).min(1) }),
	z.object({ action: z.literal('remove'), username: nonemptyText }),
]);

type TagMutation = z.infer<typeof mutationSchema>;
type TagLookup = ReadonlyMap<string, UserTag>;
type TagUpdate = { tags: TagLookup } | { error: Error };

export const tagColorLabel = (color: TagColor): string =>
	`${color.charAt(0).toUpperCase()}${color.slice(1)}`;

export const decodeRecord = (stored: unknown): SyncRecord => {
	if (stored === null) {
		return { version: 2, tags: [], link: null };
	}
	const current = syncRecordSchema.safeParse(stored);
	if (current.success) {
		return current.data;
	}
	const legacy = snapshotSchema.safeParse(stored);
	if (
		!legacy.success ||
		new Set(legacy.data.tags.map((tag) => tag.username)).size !== legacy.data.tags.length
	) {
		throw new Error(SNAPSHOT_ERROR);
	}
	return { version: 2, tags: legacy.data.tags, link: null };
};

const decodeSnapshot = (stored: unknown): Map<string, UserTag> =>
	new Map(decodeRecord(stored).tags.map((tag) => [tag.username, tag]));

export const readTagRecord = async (): Promise<SyncRecord> =>
	decodeRecord(await lStorage.getItem(USER_TAGS_STORAGE_KEY));

export const readUserTags = async (): Promise<TagLookup> => {
	try {
		return decodeSnapshot(await lStorage.getItem(USER_TAGS_STORAGE_KEY));
	} catch (cause) {
		throw new Error(SNAPSHOT_ERROR, { cause });
	}
};

export const watchUserTags = (onUpdate: (update: TagUpdate) => void): (() => void) =>
	lStorage.watch<unknown>(USER_TAGS_STORAGE_KEY, (stored) => {
		let tags: TagLookup;
		try {
			tags = decodeSnapshot(stored);
		} catch {
			onUpdate({ error: new Error(SNAPSHOT_ERROR) });
			return;
		}
		onUpdate({ tags });
	});

const queueLocalEdit = (link: SyncLink, username: string, value: UserTag | null) => {
	if (!usernameSchema.safeParse(username).success) {
		return;
	}
	link.queue.push({
		id: crypto.randomUUID(),
		username,
		value,
		base: link.bases.find((row) => row.username === username)?.revision ?? 0,
	});
	const conflict = link.conflicts.find((item) => item.server.username === username);
	if (conflict) {
		conflict.id = crypto.randomUUID();
	}
};

export const createUserTagWriter = (onEdit: () => void = () => undefined) => {
	let pending = Promise.resolve();
	const update = (change: (record: SyncRecord) => boolean | undefined): Promise<void> => {
		const write = pending.then(async () => {
			const record = await readTagRecord();
			if (change(record) === false) {
				return;
			}
			try {
				await lStorage.setItem(USER_TAGS_STORAGE_KEY, record);
			} catch (cause) {
				throw new Error(WRITE_ERROR, { cause });
			}
		});
		pending = write.catch(() => undefined);
		return write;
	};
	const write = async (input: unknown): Promise<void> => {
		const mutation = mutationSchema.safeParse(input);
		if (!mutation.success) {
			throw new Error('Invalid user tag change.');
		}
		await update((record) => {
			const tags = new Map(record.tags.map((tag) => [tag.username, tag]));
			const changes =
				mutation.data.action === 'remove'
					? [[mutation.data.username, null] as const]
					: mutation.data.tags.map((tag) => [tag.username, tag] as const);
			if (
				record.link?.enabled &&
				changes.some(
					([username, value]) =>
						!usernameSchema.safeParse(username).success ||
						(value && !labelSchema.safeParse(value).success)
				)
			) {
				throw new Error('Tag fields are not supported by the configured sync server.');
			}
			for (const [username, value] of changes) {
				if (value) {
					tags.set(username, value);
				} else {
					tags.delete(username);
				}
				if (record.link) {
					queueLocalEdit(record.link, username, value);
				}
			}
			record.tags = [...tags.values()];
		});
		onEdit();
	};
	return Object.assign(write, { update });
};

export const registerUserTagWriter = (write = createUserTagWriter()): void => {
	browser.runtime.onMessage.addListener((message: unknown, sender, respond) => {
		if (
			sender.id !== browser.runtime.id ||
			!(
				sender.url?.startsWith(browser.runtime.getURL('/')) ||
				sender.url?.startsWith('https://news.ycombinator.com/')
			) ||
			!message ||
			typeof message !== 'object' ||
			!('type' in message && message.type === WRITE_MESSAGE && 'mutation' in message)
		) {
			return;
		}
		write(message.mutation).then(
			() => respond({ ok: true }),
			(error: Error) => respond({ error: error.message })
		);
		return true;
	});
};

const sendMutation = async (mutation: TagMutation): Promise<void> => {
	let result: unknown;
	try {
		result = await browser.runtime.sendMessage({ type: WRITE_MESSAGE, mutation });
	} catch (cause) {
		throw new Error(WRITE_ERROR, { cause });
	}
	if (result && typeof result === 'object') {
		if ('ok' in result && result.ok === true) {
			return;
		}
		if ('error' in result && typeof result.error === 'string') {
			throw new Error(result.error);
		}
	}
	throw new Error(WRITE_ERROR);
};

export const mergeUserTags = async (tags: UserTag[]): Promise<void> => {
	await sendMutation({ action: 'merge', tags });
};

export const upsertUserTag = async (tag: UserTag): Promise<void> => {
	await mergeUserTags([tag]);
};

export const removeUserTag = async (username: string): Promise<void> => {
	await sendMutation({ action: 'remove', username });
};
