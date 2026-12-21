import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { type BrowserContext, chromium, expect, test } from '@playwright/test';
import type { Browser } from '#imports';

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
		args: [
			`--disable-extensions-except=${extension}`,
			`--load-extension=${extension}`,
			'--host-resolver-rules=MAP squeeze.oj-hn.com ~NOTFOUND',
			'--no-proxy-server',
		],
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

test.describe('private user tag sync', () => {
	test('queues offline edits across restart and refreshes open tabs', async () => {
		const profile = await mkdtemp(join(tmpdir(), 'oj-sync-'));
		const network: string[] = [];
		const server = 'https://squeeze.oj-hn.com';
		let context: BrowserContext | undefined;
		let online = true;
		let revision = 1;
		let remote = { tag: 'Remote label', color: 'purple', revision };
		let deleted = false;
		let holdUpload = false;
		let uploadStarted = false;
		let releaseUpload: (() => void) | undefined;
		const heldUpload = new Promise<void>((complete) => {
			releaseUpload = complete;
		});
		const routeServer = async (browserContext: BrowserContext) => {
			await browserContext.route(`${server}/v1/tags**`, async (route) => {
				if (!online) {
					await route.abort();
					return;
				}
				const request = route.request();
				expect(request.headers().authorization).toBe('Bearer synthetic-test-token');
				if (request.method() === 'PUT') {
					if (holdUpload) {
						uploadStarted = true;
						await heldUpload;
						await route.abort().catch(() => undefined);
						return;
					}
					const body = request.postDataJSON();
					expect(body.expectedRevision).toBe(remote.revision);
					revision += 1;
					remote = { tag: body.tag, color: body.color, revision };
					await route.fulfill({ json: { username: 'Alice', state: 'live', ...remote } });
					return;
				}
				const etag = `"${revision}"`;
				if (request.headers()['if-none-match'] === etag) {
					await route.fulfill({ status: 304, headers: { ETag: etag } });
					return;
				}
				await route.fulfill({
					headers: { ETag: etag },
					json: {
						revision,
						tags: deleted ? {} : { Alice: remote },
						deleted: deleted ? { Alice: revision } : {},
					},
				});
			});
		};
		try {
			const first = await openBrowser(profile, network);
			({ context } = first);
			await routeServer(context);
			const localProfile = await context.newPage();
			await localProfile.goto(`${HN}/user?id=Alice`);
			await localProfile.getByRole('button', { name: 'Edit tag' }).click();
			const localEditor = localProfile.getByRole('dialog', { name: 'Edit tag for Alice' });
			await localEditor.getByRole('textbox', { name: 'Tag' }).fill('Local before setup');
			await localEditor.getByRole('button', { name: 'Save' }).click();
			await expect(localProfile.locator('.oj-user-tag')).toHaveText('Local before setup');
			const settings = await context.newPage();
			await settings.goto(`${first.extensionUrl}/user-tags-sync.html`);
			const denied = await settings.evaluate(
				async () =>
					await (
						globalThis as typeof globalThis & { chrome: typeof Browser }
					).chrome.runtime.sendMessage({
						type: 'oj:tag-sync',
						action: 'connect',
						origin: 'https://ungranted.example.test',
						token: 'synthetic-test-token',
					})
			);
			expect(denied.error).toBeTruthy();
			await settings.getByLabel('HTTPS server URL').fill(server);
			await settings.getByLabel('Bearer token').fill('synthetic-test-token');
			await settings
				.getByRole('button', { name: 'Test connection and enable / reset sync' })
				.click();
			await expect(settings.locator('#status')).toContainText('Enabled');
			await expect(settings.locator('#conflicts')).toContainText('Local before setup');
			await expect(settings.locator('#conflicts')).toContainText('Remote label');
			await settings.getByRole('button', { name: 'Use server' }).press('Enter');
			await expect(localProfile.locator('.oj-user-tag')).toHaveText('Remote label');

			expect(
				await settings.evaluate(async () =>
					JSON.stringify(
						await (
							globalThis as typeof globalThis & { chrome: typeof Browser }
						).chrome.storage.local.get(null)
					)
				)
			).not.toContain('synthetic-test-token');
			const listing = await context.newPage();
			await listing.goto(`${HN}/news`);
			await expect(listing.locator('.oj-user-tag').first()).toHaveText('Remote label');
			expect(
				await listing.evaluate(async () =>
					(await indexedDB.databases()).map((database) => database.name)
				)
			).not.toContain('oj-tag-credentials');
			const cdp = await context.newCDPSession(listing);
			const contexts: number[] = [];
			cdp.on('Runtime.executionContextCreated', ({ context: executionContext }) => {
				if (executionContext.auxData?.type === 'isolated') {
					contexts.push(executionContext.id);
				}
			});
			await cdp.send('Runtime.enable');
			const evaluations = await Promise.all(
				contexts.map((contextId) =>
					cdp.send('Runtime.evaluate', {
						contextId,
						expression:
							"(async () => typeof chrome?.runtime?.id === 'string' ? { storage: JSON.stringify(await chrome.storage.local.get(null)), databases: (await indexedDB.databases()).map(d => d.name), syncStatus: await chrome.runtime.sendMessage({type:'oj:tag-sync',action:'status'}).catch(() => null) } : null)()",
						awaitPromise: true,
						returnByValue: true,
					})
				)
			);
			const contentResults = evaluations.flatMap(({ result }) =>
				result.value ? [result.value] : []
			);
			expect(contentResults.length).toBeGreaterThan(0);
			for (const result of contentResults) {
				expect(result.storage).not.toContain('synthetic-test-token');
				expect(result.databases).not.toContain('oj-tag-credentials');
				expect(result.syncStatus ?? null).toBeNull();
			}
			await cdp.detach();
			const profilePage = await context.newPage();
			await profilePage.goto(`${HN}/user?id=Alice`);
			online = false;
			await profilePage.getByRole('button', { name: 'Edit tag' }).click();
			const editor = profilePage.getByRole('dialog', { name: 'Edit tag for Alice' });
			await editor.getByRole('textbox', { name: 'Tag' }).fill('Offline label');
			await editor.getByRole('button', { name: 'Save' }).click();
			await expect(listing.locator('.oj-user-tag').first()).toHaveText('Offline label');
			await context.close();
			online = true;
			const restarted = await openBrowser(profile, network);
			({ context } = restarted);
			await routeServer(context);
			const review = await context.newPage();
			await review.goto(`${restarted.extensionUrl}/user-tags-sync.html`);
			await review.getByRole('button', { name: 'Sync now' }).click();
			await expect.poll(() => remote.tag).toBe('Offline label');
			const tab = await context.newPage();
			await tab.goto(`${HN}/news`);
			await expect(tab.locator('.oj-user-tag').first()).toHaveText('Offline label');
			revision += 1;
			remote = { ...remote, color: 'green', revision };
			await review.getByRole('button', { name: 'Sync now' }).click();
			await expect(tab.locator('.oj-user-tag').first()).toHaveClass(
				'oj-user-tag oj-user-tag--green'
			);
			deleted = true;
			revision += 1;
			await review.getByRole('button', { name: 'Sync now' }).click();
			await expect(tab.locator('.oj-user-tag')).toHaveCount(0);

			// Switch servers during a pending upload. The new server must receive only
			// its own credential and a full read before any new review decisions.
			holdUpload = true;
			const beforeSwitch = await context.newPage();
			await beforeSwitch.goto(`${HN}/user?id=Alice`);
			await beforeSwitch.getByRole('button', { name: 'Edit tag' }).click();
			const beforeSwitchEditor = beforeSwitch.getByRole('dialog', {
				name: 'Edit tag for Alice',
			});
			await beforeSwitchEditor
				.getByRole('textbox', { name: 'Tag' })
				.fill('Queued on first server');
			await beforeSwitchEditor.getByRole('button', { name: 'Save' }).click();
			await expect.poll(() => uploadStarted).toBe(true);
			await context.route(`${HN}/v1/tags**`, async (route) => {
				expect(route.request().method()).toBe('GET');
				expect(route.request().headers().authorization).toBe(
					'Bearer second-synthetic-token'
				);
				await route.fulfill({
					headers: { ETag: '"0"' },
					json: { revision: 0, tags: {}, deleted: {} },
				});
			});
			await review.getByLabel('HTTPS server URL').fill(HN);
			await review.getByLabel('Bearer token').fill('second-synthetic-token');
			await review
				.getByRole('button', { name: 'Test connection and enable / reset sync' })
				.click();
			await expect(review.locator('#conflicts')).toContainText('Queued on first server');
			releaseUpload?.();
			await expect(beforeSwitch.locator('.oj-user-tag')).toHaveText('Queued on first server');
		} finally {
			releaseUpload?.();
			await context?.close();
			await rm(profile, { force: true, recursive: true });
		}
	});
});
