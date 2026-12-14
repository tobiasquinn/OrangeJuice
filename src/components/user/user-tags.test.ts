import { fireEvent, getByRole } from '@testing-library/dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { browser } from '#imports';
import { renderUserTags } from '@/components/user/user-tags.ts';
import lStorage from '@/utils/local-storage.ts';
import { setTagDisplay, TAG_DISPLAY_KEYS } from '@/utils/user-tag-preferences.ts';
import { createUserTagWriter } from '@/utils/user-tags.ts';

const alice = { username: 'Alice', tag: '<img> \n literal', color: 'red' };
const lowerAlice = { username: 'alice', tag: 'Lower', color: 'blue' };

describe('user tag display and editing', () => {
	const cleanups: (() => void)[] = [];
	const ctx = {
		onInvalidated: (cleanup: () => void) => {
			cleanups.push(cleanup);
			return () => undefined;
		},
	};
	const labels = () => [...document.querySelectorAll('.oj-user-tag')];
	const write = createUserTagWriter();

	beforeEach(async () => {
		document.body.replaceChildren();
		await lStorage.clear();
		await write({ action: 'merge', tags: [alice, lowerAlice] });
	});

	afterEach(() => {
		for (const cleanup of cleanups.splice(0)) {
			cleanup();
		}
	});

	it.each([
		{ container: 'comhead', view: 'comment header' },
		{ container: 'subline', view: 'story metadata' },
	])('labels classless author links in $view', async ({ container }) => {
		const markup = `<span class="${container}"><a href="user?id=Alice">Alice</a> <span class="age"><a href="item?id=1">1 hour ago</a></span></span>`;
		document.body.innerHTML = `${markup}<p><a href="user?id=Alice">Alice</a></p>`;
		await renderUserTags(ctx, document);

		const initialAuthor = document.querySelector(`.${container} > a`);
		expect(labels()).toHaveLength(1);
		expect(initialAuthor?.nextSibling).toBe(labels()[0]);
		expect(labels()[0]?.textContent).toBe(alice.tag);

		document.body.insertAdjacentHTML('beforeend', markup);
		await vi.waitFor(() => expect(labels()).toHaveLength(2));
	});

	it('updates repeated author links, added comments and reassigned anchors while signed out', async () => {
		document.body.innerHTML = `<table><tbody>
			<tr><td><a class="hnuser" href="user?id=Alice">display name</a><button type="button">Follow</button></td></tr>
			<tr><td><a class="hnuser" href="user?id=Alice">Alice</a></td></tr>
			<tr><td><a class="hnuser" href="https://example.com/user?id=Alice">Other</a></td></tr>
			<tr><td><a href="user?id=Alice">Unrelated</a> [deleted]</td></tr>
		</tbody></table>`;
		await renderUserTags(ctx, document);
		await renderUserTags(ctx, document);
		expect(labels().map((label) => label.textContent)).toEqual([alice.tag, alice.tag]);
		expect(document.querySelector('img')).toBeNull();
		expect(getByRole(document.body, 'link', { name: 'display name' }).nextSibling).toBe(
			labels()[0]
		);
		expect(getByRole(document.body, 'button', { name: 'Follow' })).toBeTruthy();

		const row = document.querySelector('tbody')?.insertRow();
		const cell = row?.insertCell();
		const author = document.createElement('a');
		author.className = 'hnuser';
		author.href = 'user?id=alice';
		cell?.append(author);
		await vi.waitFor(() => expect(author.nextSibling?.textContent).toBe(lowerAlice.tag));

		author.href = 'user?id=Alice';
		await vi.waitFor(() => expect(author.nextSibling?.textContent).toBe(alice.tag));
		author.remove();
		await vi.waitFor(() => expect(cell?.textContent).toBe(''));

		await setTagDisplay(TAG_DISPLAY_KEYS.colors, false);
		await vi.waitFor(() => expect(labels()[0]?.className).toBe('oj-user-tag'));
		await setTagDisplay(TAG_DISPLAY_KEYS.labels, false);
		await vi.waitFor(() => expect(labels()).toHaveLength(0));
		await setTagDisplay(TAG_DISPLAY_KEYS.labels, true);
		await setTagDisplay(TAG_DISPLAY_KEYS.colors, true);
		await vi.waitFor(() => expect(labels()[0]?.className).toContain('--red'));

		await write({ action: 'remove', username: 'Alice' });
		await vi.waitFor(() => expect(labels()).toHaveLength(0));
		cleanups.at(-1)?.();
		await write({ action: 'merge', tags: [alice] });
		expect(labels()).toHaveLength(0);
	});

	it('edits from the profile with labels hidden and preserves drafts on failure', async () => {
		vi.spyOn(document, 'URL', 'get').mockReturnValue(
			'https://news.ycombinator.com/user?id=Alice'
		);
		document.body.innerHTML =
			'<table><tbody><tr><td>user:</td><td>Alice <button type="button">Mute</button></td></tr></tbody></table>';
		await setTagDisplay(TAG_DISPLAY_KEYS.labels, false);
		const runtime: { sendMessage: (message: unknown) => Promise<unknown> } = browser.runtime;
		const send = vi
			.spyOn(runtime, 'sendMessage')
			.mockResolvedValueOnce({ error: 'Could not save user tags.' })
			.mockResolvedValue({ ok: true });
		await renderUserTags(ctx, document);
		expect(labels()).toHaveLength(0);
		const trigger = getByRole(document.body, 'button', { name: 'Edit tag' });
		trigger.focus();
		fireEvent.click(trigger);
		const dialog = getByRole(document.body, 'dialog', { name: 'Edit tag for Alice' });
		const textarea = getByRole<HTMLTextAreaElement>(dialog, 'textbox', { name: 'Tag' });
		await vi.waitFor(() => expect(textarea.value).toBe(alice.tag));
		expect(getByRole(dialog, 'combobox', { name: 'Colour' }).children).toHaveLength(6);
		expect(getByRole(document.body, 'button', { name: 'Mute' })).toBeTruthy();
		const save = getByRole(dialog, 'button', { name: 'Save' });
		fireEvent.input(textarea, { target: { value: ' ' } });
		fireEvent.click(save);
		expect(getByRole(dialog, 'status').textContent).toContain('Enter a tag');
		expect(send).not.toHaveBeenCalled();
		fireEvent.input(textarea, { target: { value: 'New\nlabel' } });
		fireEvent.click(save);
		await vi.waitFor(() =>
			expect(getByRole(dialog, 'status').textContent).toContain('Could not save')
		);
		expect(textarea.value).toBe('New\nlabel');

		dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
		expect(dialog.isConnected).toBe(false);
		expect(document.activeElement).toBe(trigger);

		fireEvent.click(trigger);
		const reopened = getByRole(document.body, 'dialog');
		const remove = getByRole<HTMLButtonElement>(reopened, 'button', { name: 'Remove' });
		await vi.waitFor(() => expect(remove.disabled).toBe(false));
		fireEvent.click(remove);
		await vi.waitFor(() => expect(reopened.isConnected).toBe(false));
		expect(send).toHaveBeenLastCalledWith({
			type: 'oj:write-user-tags',
			mutation: { action: 'remove', username: 'Alice' },
		});
	});
});
