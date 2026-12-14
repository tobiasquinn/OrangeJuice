import { fireEvent, getByLabelText, getByRole } from '@testing-library/dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { browser } from '#imports';
import lStorage from '@/utils/local-storage.ts';
import { createUserTagWriter, readUserTags } from '@/utils/user-tags.ts';
import html from './index.html?raw';
import { bindUserTagsTransfer } from './transfer.ts';

const runtime: { sendMessage: (message: unknown) => Promise<unknown> } = browser.runtime;
const file = (content: BlobPart) => new File([content], 'tags.csv', { type: 'text/csv' });
const chooseFile = (csv: File) => {
	fireEvent.change(getByLabelText(document.body, 'Harmonic CSV file'), {
		target: { files: [csv] },
	});
};
const importStatus = () => document.querySelector('#import-status')?.textContent;

describe('user tag transfer page', () => {
	const write = createUserTagWriter();

	beforeEach(async () => {
		const template = new DOMParser().parseFromString(html, 'text/html');
		document.body.replaceChildren(...template.body.children);
		await lStorage.clear();
		await write({
			action: 'merge',
			tags: [
				{ username: 'Alice', tag: 'Existing', color: 'green' },
				{ username: 'other', tag: 'Unrelated', color: 'theme' },
			],
		});
		bindUserTagsTransfer(document);
	});

	it('previews changes, skips writing on cancel and confirms in one bulk write', async () => {
		const send = vi.spyOn(runtime, 'sendMessage').mockImplementation(async (message) => {
			if (typeof message === 'object' && message && 'mutation' in message) {
				await write(message.mutation);
			}
			return { ok: true };
		});
		const persist = vi.spyOn(lStorage, 'setItem');
		const csv = file('username,tag\nAlice,First\nAlice,New\nbob,Friend\n,Missing');
		const preview = '1 addition · 1 overwrite · 1 duplicate · 1 skipped row';

		chooseFile(csv);
		await vi.waitFor(() => expect(importStatus()).toBe(preview));
		fireEvent.click(getByRole(document.body, 'button', { name: 'Cancel' }));
		expect(importStatus()).toBe('Import cancelled.');
		expect(send).not.toHaveBeenCalled();
		expect(persist).not.toHaveBeenCalled();

		chooseFile(csv);
		await vi.waitFor(() => expect(importStatus()).toBe(preview));
		fireEvent.click(getByRole(document.body, 'button', { name: 'Import tags' }));
		await vi.waitFor(() => expect(importStatus()).toBe('Imported 2 user tags.'));
		expect(send).toHaveBeenCalledTimes(1);
		expect(persist).toHaveBeenCalledTimes(1);
		expect([...(await readUserTags()).values()].map(({ tag }) => tag)).toEqual([
			'New',
			'Unrelated',
			'Friend',
		]);
	});

	it.each([
		{ input: 'username,cookie\nAlice,invalid', error: 'Unsupported CSV schema' },
		{ input: new Uint8Array([0xff]), error: 'Could not read the CSV as UTF-8' },
		{ input: 'username,tag\nAlice,"unfinished', error: 'Malformed CSV' },
	])('leaves stored tags alone on invalid input %#', async ({ input, error }) => {
		const persist = vi.spyOn(lStorage, 'setItem');
		chooseFile(file(input));
		await vi.waitFor(() => expect(importStatus()).toContain(error));
		expect(persist).not.toHaveBeenCalled();
		expect((await readUserTags()).get('Alice')?.tag).toBe('Existing');
	});

	it('retains confirmation after a failed write', async () => {
		vi.spyOn(runtime, 'sendMessage').mockResolvedValue({ error: 'Could not save user tags.' });
		chooseFile(file('Alice,Updated'));
		await vi.waitFor(() => expect(importStatus()).toContain('1 overwrite'));
		fireEvent.click(getByRole(document.body, 'button', { name: 'Import tags' }));
		await vi.waitFor(() => expect(importStatus()).toBe('Could not save user tags.'));
		expect(
			getByRole<HTMLButtonElement>(document.body, 'button', { name: 'Import tags' }).disabled
		).toBe(false);
		expect((await readUserTags()).get('Alice')?.tag).toBe('Existing');
	});
});
