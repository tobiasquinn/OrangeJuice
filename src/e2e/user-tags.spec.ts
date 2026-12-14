import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { type BrowserContext, chromium, expect, test } from '@playwright/test';

const HN = 'https://news.ycombinator.com';
const extension = resolve('.output/chrome-mv3');
const author = '<a href="user?id=Alice">Alice</a>';
const storyMeta = `<span class="subline"><span class="score">5 points</span> by ${author}</span>`;
const commentMeta = `<span class="comhead">${author} <span class="age"><a href="item?id=2">1 hour ago</a></span></span>`;
const fixture = (path: string) => {
	let content = `<p>${storyMeta}</p><p>${storyMeta}</p>`;
	if (path === '/user') {
		content = '<table><tbody><tr><td>user:</td><td>Alice</td></tr></tbody></table>';
	} else if (path === '/item') {
		content = `<p>${storyMeta}</p><p>${commentMeta}</p>`;
	}
	return `<!doctype html><html lang="en"><head><title>Hacker News</title></head><body>${content}</body></html>`;
};
const fixtureRecords = Array.from(
	{ length: 1000 },
	(_, index) =>
		`reader${String(index).padStart(4, '0')},"Maintainer, says ""hello"" to friends",Blue\r\n`
).join('');
const header = 'username,category,color\r\n';
const initialCsv = `${header}Alice,"First, label",Purple\r\n${fixtureRecords}`;
const filename = 'tags.csv';
const EXPORT_FILENAME = /^HarmonicUserTags\d{4}-\d{2}-\d{2}\.csv$/u;

const openBrowser = async (profile: string, network: string[]) => {
	const context = await chromium.launchPersistentContext(profile, {
		args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
		channel: 'chromium',
		headless: true,
		ignoreDefaultArgs: ['--disable-extensions'],
		viewport: { width: 340, height: 730 },
	});
	await context.route('http{,s}://**/*', async (route) => {
		const url = new URL(route.request().url());
		if (url.origin === HN && route.request().isNavigationRequest()) {
			await route.fulfill({ body: fixture(url.pathname), contentType: 'text/html' });
			return;
		}
		if (url.protocol === 'http:' || url.protocol === 'https:') {
			network.push(url.href);
		}
		await route.abort();
	});
	const background = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
	return { context, extensionUrl: `chrome-extension://${new URL(background.url()).hostname}` };
};

test.describe('local user tags', () => {
	test('imports in a persistent tab, updates tabs offline and round-trips after restart', async () => {
		const profile = await mkdtemp(join(tmpdir(), 'oj-tags-'));
		const network: string[] = [];
		let context: BrowserContext | undefined;
		try {
			const first = await openBrowser(profile, network);
			({ context } = first);
			const profilePage = await context.newPage();
			const listing = await context.newPage();
			const discussion = await context.newPage();
			await profilePage.goto(`${HN}/user?id=Alice`);
			await listing.goto(`${HN}/news`);
			await discussion.goto(`${HN}/item?id=1`);
			const popup = await context.newPage();
			await popup.goto(`${first.extensionUrl}/popup.html`);
			const newTab = context.waitForEvent('page', {
				predicate: (page) =>
					page.url() === `${first.extensionUrl}/user-tags-transfer.html#import`,
			});
			await popup.getByRole('link', { name: 'Import CSV' }).click();
			const transfer = await newTab;
			await popup.close();
			const fileInput = transfer.getByLabel('Harmonic CSV file');
			await fileInput.setInputFiles({
				buffer: Buffer.from(initialCsv),
				mimeType: 'text/csv',
				name: filename,
			});
			await expect(transfer.locator('#import-status')).toContainText('1001 additions');
			await transfer.getByRole('button', { name: 'Import tags' }).click();
			await expect(transfer.locator('#import-status')).toHaveText('Imported 1001 user tags.');

			const labels = listing.locator('.subline > a + .oj-user-tag');
			const commentLabel = discussion.locator('.comhead > a + .oj-user-tag');
			await expect(labels).toHaveText(['First, label', 'First, label']);
			await expect(commentLabel).toHaveText('First, label');
			const preferences = await context.newPage();
			await preferences.goto(`${first.extensionUrl}/popup.html`);
			await preferences.getByRole('checkbox', { name: 'Show tag colours' }).uncheck();
			await expect(labels.first()).toHaveClass('oj-user-tag');
			await preferences.getByRole('checkbox', { name: 'Show user tags' }).uncheck();
			await expect(labels).toHaveCount(0);
			await expect(commentLabel).toHaveCount(0);
			await preferences.getByRole('checkbox', { name: 'Show user tags' }).check();
			await preferences.getByRole('checkbox', { name: 'Show tag colours' }).check();

			const trigger = profilePage.getByRole('button', { name: 'Edit tag' });
			await trigger.focus();
			await profilePage.keyboard.press('Enter');
			const editor = profilePage.getByRole('dialog', { name: 'Edit tag for Alice' });
			await expect(editor.getByRole('textbox', { name: 'Tag' })).toBeFocused();
			await profilePage.keyboard.press('Escape');
			await expect(editor).toBeHidden();
			await expect(trigger).toBeFocused();

			network.length = 0;
			await context.setOffline(true);
			await trigger.press('Enter');
			const edited = `<img>\n${'long'.repeat(30)}`;
			await editor.getByRole('textbox', { name: 'Tag' }).fill(edited);
			await editor.getByRole('combobox', { name: 'Colour' }).selectOption('green');
			await editor.getByRole('button', { name: 'Save' }).click();
			await expect(labels.first()).toHaveClass('oj-user-tag oj-user-tag--green');
			await expect(labels.first()).toHaveText(edited.replace('\n', ' '));
			await expect(commentLabel).toHaveText(edited.replace('\n', ' '));
			await expect(labels.first().locator('img')).toHaveCount(0);
			await expect(labels.first()).toHaveCSS('background-color', 'rgb(204, 234, 203)');
			await listing.locator('html').evaluate((root) => root.classList.add('oj-dark-mode'));
			await expect(labels.first()).toHaveCSS('background-color', 'rgb(37, 79, 52)');
			expect((await labels.first().boundingBox())?.width).toBeLessThan(130);
			expect(network).toEqual([]);

			await context.close();
			const restarted = await openBrowser(profile, network);
			({ context } = restarted);
			const exportPage = await context.newPage();
			await exportPage.goto(`${restarted.extensionUrl}/user-tags-transfer.html#export`);
			const downloadReady = exportPage.waitForEvent('download');
			await exportPage.getByRole('button', { name: 'Download CSV' }).click();
			const download = await downloadReady;
			expect(download.suggestedFilename()).toMatch(EXPORT_FILENAME);
			const exported = await readFile(await download.path());
			expect(exported.toString('utf8')).toBe(
				`${header}Alice,"${edited}",Green\r\n${fixtureRecords}`
			);
			await exportPage
				.getByLabel('Harmonic CSV file')
				.setInputFiles({ buffer: exported, mimeType: 'text/csv', name: filename });
			await expect(exportPage.locator('#import-status')).toContainText('1001 overwrites');
			await exportPage.getByRole('button', { name: 'Import tags' }).click();
			await expect(exportPage.locator('#import-status')).toHaveText(
				'Imported 1001 user tags.'
			);
			const roundTripReady = exportPage.waitForEvent('download');
			await exportPage.getByRole('button', { name: 'Download CSV' }).click();
			const roundTrip = await roundTripReady;
			expect(await readFile(await roundTrip.path())).toEqual(exported);
		} finally {
			await context?.close();
			await rm(profile, { force: true, recursive: true });
		}
	});
});
