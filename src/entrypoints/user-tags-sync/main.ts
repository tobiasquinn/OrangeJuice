import { browser } from '#imports';
import lStorage from '@/utils/local-storage.ts';
import { serverOrigin, serverPermission } from '@/utils/user-tag-api.ts';
import { type SyncRecord, syncRecordSchema } from '@/utils/user-tag-sync-state.ts';
import { decodeRecord, USER_TAGS_STORAGE_KEY } from '@/utils/user-tags.ts';
import './style.css';

const required = <T extends Element>(selector: string): T => {
	const element = document.querySelector<T>(selector);
	if (!element) {
		throw new Error('Missing sync control.');
	}
	return element;
};

const origin = required<HTMLInputElement>('#origin');
const token = required<HTMLInputElement>('#token');
const form = required<HTMLFormElement>('#connect');
const status = required<HTMLElement>('#status');
const connectionStatus = required<HTMLElement>('#connection-status');
const error = required<HTMLElement>('#error');
const conflicts = required<HTMLElement>('#conflicts');
const disable = required<HTMLButtonElement>('#disable');
const sync = required<HTMLButtonElement>('#sync');
const refresh = required<HTMLButtonElement>('#refresh');

const command = async (action: string, fields: Record<string, unknown> = {}) => {
	const response = await browser.runtime.sendMessage({ type: 'oj:tag-sync', action, ...fields });
	if (response.error) {
		throw new Error(response.error);
	}
	return syncRecordSchema.parse(response.record);
};

let reviewSignature = '';
const render = (record: SyncRecord) => {
	const { link } = record;
	if (!origin.value && link) {
		origin.value = link.origin;
	}
	disable.disabled = !link?.enabled;
	sync.disabled = !link?.enabled;
	status.textContent = link
		? `${link.enabled ? 'Enabled' : 'Disabled'} · ${link.queue.length} pending · ${link.conflicts.length} awaiting review · Last success: ${link.lastSuccess ? new Date(link.lastSuccess).toLocaleString() : 'Never'}`
		: 'Sync is disabled.';
	error.textContent = link?.error ?? '';
	const nextSignature = JSON.stringify([link?.enabled, link?.conflicts]);
	if (reviewSignature === nextSignature) {
		return;
	}
	reviewSignature = nextSignature;
	conflicts.replaceChildren();
	for (const conflict of link?.conflicts ?? []) {
		const local = record.tags.find((tag) => tag.username === conflict.server.username);
		const item = document.createElement('fieldset');
		const legend = document.createElement('legend');
		legend.textContent = conflict.server.username;
		const detail = document.createElement('p');
		detail.textContent = `Mine: ${local ? `${local.tag} (${local.color})` : 'Deleted'}\nServer: ${conflict.server.state === 'live' ? `${conflict.server.tag} (${conflict.server.color})` : conflict.server.state}`;
		item.append(legend, detail);
		for (const [choice, caption] of [
			['mine', 'Keep mine'],
			['server', 'Use server'],
		] as const) {
			const button = document.createElement('button');
			button.type = 'button';
			button.textContent = caption;
			button.disabled = !link?.enabled;
			button.addEventListener(
				'click',
				() => void perform(() => command('resolve', { id: conflict.id, choice }))
			);
			item.append(button);
		}
		conflicts.append(item);
	}
};

const perform = async (task: () => Promise<SyncRecord>) => {
	try {
		render(await task());
	} catch (cause) {
		error.textContent = cause instanceof Error ? cause.message : 'Sync action failed.';
	}
};

form.addEventListener('submit', (event) => {
	event.preventDefault();
	connectionStatus.textContent = '';
	const action =
		event.submitter instanceof HTMLButtonElement && event.submitter.value === 'test'
			? 'test'
			: 'connect';
	void perform(async () => {
		const server = serverOrigin(origin.value);
		if (!(await browser.permissions.request({ origins: [serverPermission(server)] }))) {
			throw new Error('Server access denied. Grant access to enable sync.');
		}
		try {
			const record = await command(action, { origin: server, token: token.value });
			if (action === 'test') {
				connectionStatus.textContent = 'Connection succeeded.';
			}
			return record;
		} finally {
			if (action === 'connect') {
				token.value = '';
			}
		}
	});
});
disable.addEventListener('click', () => void perform(() => command('disable')));
sync.addEventListener('click', () => void perform(() => command('sync')));
refresh.addEventListener('click', () => void perform(() => command('status')));
const unwatch = lStorage.watch<unknown>(USER_TAGS_STORAGE_KEY, (stored) => {
	try {
		render(decodeRecord(stored));
	} catch {
		error.textContent = 'Could not read saved sync state.';
	}
});
window.addEventListener('pagehide', unwatch, { once: true });
void perform(() => command('status'));
