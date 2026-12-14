import { TAG_COLORS, tagColorLabel, type UserTag } from '@/utils/user-tags.ts';

export const MAX_USER_TAG_CSV_CHARS = 512 * 1024;
const HEADER = 'username,category,color';
const BOM = /^\uFEFF/u;
const SPECIAL_FIELD_CHAR = /[",\r\n]/u;
const QUOTE = /"/gu;
const RECORD_END = '\r\n';
const SCHEMA_ERROR = 'Unsupported CSV schema. Use username,category,color or username,tag.';
const MALFORMED_ERROR = 'Malformed CSV. Check field quoting.';

interface UserTagImport {
	duplicates: number;
	skipped: number;
	tags: UserTag[];
}

const readQuotedField = (content: string, start: number) => {
	let field = '';
	let offset = start + 1;
	while (offset <= content.length) {
		const quote = content.indexOf('"', offset);
		if (quote === -1) {
			break;
		}
		field += content.slice(offset, quote);
		if (content[quote + 1] !== '"') {
			return { field, end: quote + 1 };
		}
		field += '"';
		offset = quote + 2;
	}
	throw new Error(MALFORMED_ERROR);
};

const readField = (content: string, start: number) => {
	if (content[start] === '"') {
		return readQuotedField(content, start);
	}
	let end = start;
	while (end < content.length && !SPECIAL_FIELD_CHAR.test(content.charAt(end))) {
		end += 1;
	}
	return { field: content.slice(start, end), end };
};

function* csvRecords(content: string): Generator<string[]> {
	let row: string[] = [];
	let offset = 0;
	while (offset <= content.length) {
		const { field, end } = readField(content, offset);
		const delimiter = content[end];
		row.push(field);
		offset = end + 1;
		if (delimiter === ',') {
			continue;
		}
		if (delimiter !== undefined && delimiter !== '\r' && delimiter !== '\n') {
			throw new Error(MALFORMED_ERROR);
		}
		yield row;
		row = [];
		if (delimiter === '\r' && content[offset] === '\n') {
			offset += 1;
		}
	}
}

const headerColumns = (row: string[]): number => {
	const [, category, color] = row.map((field) => field.trim().toLowerCase());
	if (row.length === 3 && category === 'category' && color === 'color') {
		return 3;
	}
	if (row.length === 2 && category === 'tag') {
		return 2;
	}
	throw new Error(SCHEMA_ERROR);
};

export const parseUserTagsCsv = (content: string): UserTagImport => {
	if (content.length > MAX_USER_TAG_CSV_CHARS) {
		throw new Error('The CSV exceeds Harmonic’s 512 Ki UTF-16 code unit import limit.');
	}
	const tags = new Map<string, UserTag>();
	let duplicates = 0;
	let skipped = 0;
	let firstRecord = true;
	let maxColumns = 3;

	for (const row of csvRecords(content.replace(BOM, ''))) {
		const [username = '', category = '', colorLabel = ''] = row.map((field) => field.trim());
		if (row.length === 1 && !username) {
			continue;
		}
		if (firstRecord && username.toLowerCase() === 'username') {
			maxColumns = headerColumns(row);
			firstRecord = false;
			continue;
		}
		firstRecord = false;
		if (row.length > maxColumns) {
			throw new Error(SCHEMA_ERROR);
		}
		if (!username) {
			skipped += 1;
			continue;
		}
		if (tags.has(username)) {
			duplicates += 1;
		}
		const color = TAG_COLORS.find((value) => value === colorLabel.toLowerCase()) ?? 'theme';
		tags.set(username, { username, tag: category || 'Imported', color });
	}
	if (!tags.size) {
		throw new Error('The CSV contains no valid user tags.');
	}
	return { tags: [...tags.values()], duplicates, skipped };
};

const compare = (left: string, right: string): number => {
	if (left < right) {
		return -1;
	}
	return Number(left > right);
};

const escapeField = (field: string): string =>
	SPECIAL_FIELD_CHAR.test(field) ? `"${field.replaceAll(QUOTE, '""')}"` : field;

export const exportUserTagsCsv = (tags: Iterable<UserTag>): string => {
	const sorted = Array.from(tags, (tag) => ({ ...tag, sortKey: tag.username.toLowerCase() }));
	sorted.sort((a, b) => compare(a.sortKey, b.sortKey) || compare(a.username, b.username));
	const lines = [HEADER];
	for (const { username, tag, color } of sorted) {
		lines.push(`${escapeField(username)},${escapeField(tag)},${tagColorLabel(color)}`);
	}
	return lines.join(RECORD_END) + RECORD_END;
};

export const userTagsFilename = (date: Date): string => {
	const month = String(date.getMonth() + 1).padStart(2, '0');
	const day = String(date.getDate()).padStart(2, '0');
	return `HarmonicUserTags${date.getFullYear()}-${month}-${day}.csv`;
};
