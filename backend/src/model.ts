export const COLORS = ['theme', 'red', 'orange', 'green', 'blue', 'purple'] as const;
export const MAX_USERNAME = 256;
export const MAX_TAG = 512 * 1024;
export const MAX_BODY_BYTES = 6 * MAX_TAG + 4096;

const INVALID_USERNAME_CHAR = /[/\\\p{Cc}\p{Cs}]/u;
const DECIMAL_REVISION = /^(0|[1-9][0-9]*)$/u;

export type Color = (typeof COLORS)[number];
export type Label = { tag: string; color: Color };
export type Tag = Label & { username: string };
export type Row = { username: string; revision: number } & (
	| ({ state: 'live' } & Label)
	| { state: 'deleted' | 'absent' }
);

export class ApiError extends Error {
	constructor(
		readonly status: number,
		readonly code: string,
		message: string,
	) {
		super(message);
	}
}

export const normalizeUsername = (value: string) => {
	const username = value.trim();
	if (
		!username ||
		username.length > MAX_USERNAME ||
		username === '.' ||
		username === '..' ||
		INVALID_USERNAME_CHAR.test(username)
	) {
		return null;
	}
	return username;
};

export const normalizeTag = (value: unknown) => {
	if (typeof value !== 'string') {
		return null;
	}
	const tag = value.trim();
	return tag && tag.length <= MAX_TAG && tag.isWellFormed() && !tag.includes('\0') ? tag : null;
};

export const isRevision = (value: unknown): value is number =>
	typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

export const parseRevision = (value: string | undefined) => {
	if (!value || !DECIMAL_REVISION.test(value)) {
		return null;
	}
	const revision = Number(value);
	return isRevision(revision) ? revision : null;
};

export const matchesLabel = (row: Row, label: Label) =>
	row.state === 'live' && row.tag === label.tag && row.color === label.color;
