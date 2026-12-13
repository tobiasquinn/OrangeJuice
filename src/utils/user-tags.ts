import { z } from 'zod';
import { browser } from '#imports';
import lStorage from '@/utils/local-storage.ts';

export const TAG_COLORS = ['theme', 'red', 'orange', 'green', 'blue', 'purple'] as const;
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

const decodeSnapshot = (stored: unknown): Map<string, UserTag> => {
	if (stored === null) {
		return new Map();
	}
	const snapshot = snapshotSchema.safeParse(stored);
	if (!snapshot.success) {
		throw new Error(SNAPSHOT_ERROR);
	}
	const tags = new Map(snapshot.data.tags.map((tag) => [tag.username, tag]));
	if (tags.size !== snapshot.data.tags.length) {
		throw new Error(SNAPSHOT_ERROR);
	}
	return tags;
};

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

export const createUserTagWriter = () => {
	let pending = Promise.resolve();
	return (input: unknown): Promise<void> => {
		const mutation = mutationSchema.safeParse(input);
		if (!mutation.success) {
			return Promise.reject(new Error('Invalid user tag change.'));
		}
		const write = pending.then(async () => {
			const tags = new Map(await readUserTags());
			if (mutation.data.action === 'remove') {
				tags.delete(mutation.data.username);
			} else {
				for (const tag of mutation.data.tags) {
					tags.set(tag.username, tag);
				}
			}
			try {
				await lStorage.setItem(USER_TAGS_STORAGE_KEY, {
					version: 1,
					tags: [...tags.values()],
				});
			} catch (cause) {
				throw new Error(WRITE_ERROR, { cause });
			}
		});
		pending = write.catch(() => undefined);
		return write;
	};
};

export const registerUserTagWriter = (): void => {
	const write = createUserTagWriter();
	browser.runtime.onMessage.addListener((message: unknown, sender, respond) => {
		if (
			sender.id !== browser.runtime.id ||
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
