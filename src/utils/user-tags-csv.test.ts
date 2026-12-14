import { describe, expect, it } from 'vitest';
import { TAG_COLORS, type UserTag } from '@/utils/user-tags.ts';
import {
	exportUserTagsCsv,
	MAX_USER_TAG_CSV_CHARS,
	parseUserTagsCsv,
	userTagsFilename,
} from '@/utils/user-tags-csv.ts';

describe('Harmonic CSV', () => {
	it.each([
		[
			'BOM and blank lines',
			'\uFEFF\r\nUSERName,category,COLOR\r\nAlice, Staff ,pUrPlE\n\n',
			'Staff',
			'purple',
		],
		[
			'two-column header',
			'username,tag\nAlice,"line 1\r\nline 2, ""quoted"""',
			'line 1\r\nline 2, "quoted"',
			'theme',
		],
		['headerless', ' Alice ,标签,missing', '标签', 'theme'],
		['missing fields', 'Alice', 'Imported', 'theme'],
		['blank label', 'Alice,  , blue ', 'Imported', 'blue'],
	])('parses %s', (_name, csv, tag, color) => {
		expect(parseUserTagsCsv(csv)).toEqual({
			tags: [{ username: 'Alice', tag, color }],
			duplicates: 0,
			skipped: 0,
		});
	});

	it('counts skipped rows and exact duplicates separately', () => {
		expect(parseUserTagsCsv('Alice,First\n,Missing\nalice,Lower\nAlice,Last\n,,')).toEqual({
			tags: [
				{ username: 'Alice', tag: 'Last', color: 'theme' },
				{ username: 'alice', tag: 'Lower', color: 'theme' },
			],
			duplicates: 1,
			skipped: 2,
		});
	});

	it.each([
		['', 'no valid'],
		['username,tag\r\n', 'no valid'],
		[',blank', 'no valid'],
		['username,notes\nAlice,x', 'schema'],
		['username,tag\nAlice,x,Blue', 'schema'],
		['Alice,x,y,z', 'schema'],
		['Alice,"unclosed', 'Malformed'],
		['Alice,b"ad', 'Malformed'],
		['Alice,"done"extra', 'Malformed'],
	])('rejects %j', (csv, error) => {
		expect(() => parseUserTagsCsv(csv)).toThrow(error);
	});

	it('enforces the decoded UTF-16 size boundary', () => {
		const prefix = 'a,';
		const csv = prefix + '😀'.repeat((MAX_USER_TAG_CSV_CHARS - prefix.length) / 2);
		expect(parseUserTagsCsv(csv).tags[0]?.tag.length).toBe(
			MAX_USER_TAG_CSV_CHARS - prefix.length
		);
		expect(() => parseUserTagsCsv(`${csv}x`)).toThrow('limit');
	});

	it('writes exact bytes and round-trips all six colours', () => {
		const usernames = ['bob', 'Alice', 'alice', 'céline', 'dan', 'eve'];
		const tags: UserTag[] = TAG_COLORS.map((color, index) => ({
			username: usernames[index] ?? '',
			tag: color === 'red' ? 'Maintainer, "core"\n二' : color,
			color,
		}));
		const csv = exportUserTagsCsv(tags);
		expect(csv).toBe(
			'username,category,color\r\nAlice,"Maintainer, ""core""\n二",Red\r\nalice,orange,Orange\r\nbob,theme,Theme\r\ncéline,green,Green\r\ndan,blue,Blue\r\neve,purple,Purple\r\n'
		);
		expect(parseUserTagsCsv(csv).tags).toEqual([tags[1], tags[2], tags[0], ...tags.slice(3)]);
		expect(userTagsFilename(new Date(2026, 0, 2))).toBe('HarmonicUserTags2026-01-02.csv');
	});

	it('round-trips a synthetic 50 KB export', () => {
		const tags: UserTag[] = Array.from({ length: 1000 }, (_, index) => ({
			username: `reader${String(index).padStart(4, '0')}`,
			tag: 'Maintainer, says "hello" to friends',
			color: 'blue',
		}));
		const csv = exportUserTagsCsv(tags);
		expect(csv.length).toBeGreaterThan(50_000);
		expect(csv.length).toBeLessThan(60_000);
		expect(parseUserTagsCsv(csv).tags).toEqual(tags);
	});
});
