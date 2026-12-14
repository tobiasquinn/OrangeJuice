import lStorage from '@/utils/local-storage.ts';

export const TAG_DISPLAY_KEYS = {
	colors: 'oj_show_tag_colors',
	labels: 'oj_show_user_tags',
} as const;

type TagDisplayKey = (typeof TAG_DISPLAY_KEYS)[keyof typeof TAG_DISPLAY_KEYS];

export const readTagDisplay = async (key: TagDisplayKey): Promise<boolean> =>
	(await lStorage.getItem<unknown>(key)) !== false;

export const watchTagDisplay = (
	key: TagDisplayKey,
	update: (enabled: boolean) => void
): (() => void) => lStorage.watch<unknown>(key, (value) => update(value !== false));

export const setTagDisplay = async (key: TagDisplayKey, enabled: boolean): Promise<void> => {
	await lStorage.setItem(key, enabled);
};
