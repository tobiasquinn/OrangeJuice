import { ApiError, COLORS, normalizeTag, normalizeUsername, type Tag } from './model.ts';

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
	invalid: number;
	colorDefaults: number;
	tags: Tag[];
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
	throw new ApiError(400, 'malformed_csv', MALFORMED_ERROR);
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
			throw new ApiError(400, 'malformed_csv', MALFORMED_ERROR);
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
	throw new ApiError(400, 'unsupported_csv_schema', SCHEMA_ERROR);
};

export const parseUserTagsCsv = (content: string): UserTagImport => {
	if (content.length > MAX_USER_TAG_CSV_CHARS) {
		throw new ApiError(
			413,
			'csv_too_large',
			'The CSV exceeds Harmonic’s 512 Ki UTF-16 code unit import limit.',
		);
	}
	const tags = new Map<string, Tag>();
	let duplicates = 0;
	let invalid = 0;
	let colorDefaults = 0;
	let firstRecord = true;
	let maxColumns = 3;

	for (const row of csvRecords(content.replace(BOM, ''))) {
		const [rawUsername = '', category = '', colorLabel = ''] = row.map((field) => field.trim());
		if (row.length === 1 && !rawUsername) {
			continue;
		}
		if (firstRecord && rawUsername.toLowerCase() === 'username') {
			maxColumns = headerColumns(row);
			firstRecord = false;
			continue;
		}
		firstRecord = false;
		if (row.length > maxColumns) {
			throw new ApiError(400, 'unsupported_csv_schema', SCHEMA_ERROR);
		}
		const username = normalizeUsername(rawUsername);
		const tag = normalizeTag(category || 'Imported');
		if (!username || !tag) {
			invalid += 1;
			continue;
		}
		if (tags.has(username)) {
			duplicates += 1;
		}
		const color = COLORS.find((value) => value === colorLabel.toLowerCase());
		if (!color) {
			colorDefaults += 1;
		}
		tags.set(username, { username, tag, color: color ?? 'theme' });
	}
	if (!tags.size) {
		throw new ApiError(400, 'empty_csv', 'The CSV contains no valid user tags.');
	}
	return { tags: [...tags.values()], duplicates, invalid, colorDefaults };
};

const compare = (left: string, right: string): number => {
	if (left < right) {
		return -1;
	}
	return Number(left > right);
};

const escapeField = (field: string): string =>
	SPECIAL_FIELD_CHAR.test(field) ? `"${field.replaceAll(QUOTE, '""')}"` : field;

export const exportUserTagsCsv = (tags: Iterable<Tag>): string => {
	const sorted = Array.from(tags, (tag) => ({ ...tag, sortKey: tag.username.toLowerCase() }));
	sorted.sort((a, b) => compare(a.sortKey, b.sortKey) || compare(a.username, b.username));
	const lines = [HEADER];
	for (const { username, tag, color } of sorted) {
		lines.push(
			`${escapeField(username)},${escapeField(tag)},${color.charAt(0).toUpperCase()}${color.slice(1)}`,
		);
	}
	return lines.join(RECORD_END) + RECORD_END;
};

export const userTagsFilename = (date: Date): string =>
	`HarmonicUserTags${date.toISOString().slice(0, 10)}.csv`;
