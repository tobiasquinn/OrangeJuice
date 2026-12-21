import { browser } from '#imports';
import { createTagApi, SyncError, serverOrigin, serverPermission } from './user-tag-api.ts';
import { accessToken } from './user-tag-credentials.ts';
import {
	absent,
	labelSchema,
	type Operation,
	type ServerRow,
	type Snapshot,
	type SyncLink,
	type SyncRecord,
	snapshotRows,
	usernameSchema,
} from './user-tag-sync-state.ts';
import {
	createUserTagWriter,
	readTagRecord,
	registerUserTagWriter,
	type UserTag,
} from './user-tags.ts';

const ALARM = 'oj-tag-sync';
const sameRow = (first: ServerRow, second: ServerRow): boolean =>
	first.username === second.username &&
	first.revision === second.revision &&
	first.state === second.state &&
	(first.state !== 'live' ||
		(second.state === 'live' && first.tag === second.tag && first.color === second.color));

const matches = (local: UserTag | undefined, row: ServerRow) =>
	row.state === 'live' ? local?.tag === row.tag && local.color === row.color : !local;

const applyRow = (record: SyncRecord, row: ServerRow) => {
	record.tags = record.tags.filter((tag) => tag.username !== row.username);
	if (row.state === 'live') {
		record.tags.push({ username: row.username, tag: row.tag, color: row.color });
	}
};

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: Reconcile exact keys with local edits and reviewed server values.
export const applySnapshot = (record: SyncRecord, snapshot: Snapshot) => {
	const { link } = record;
	if (!link) {
		return;
	}
	const rows = new Map(snapshotRows(snapshot).map((row) => [row.username, row]));
	const locals = new Map(record.tags.map((tag) => [tag.username, tag]));
	const pending = new Set(link.queue.map((op) => op.username));
	const conflicts = new Map(link.conflicts.map((item) => [item.server.username, item]));
	const keys = new Set([...rows.keys(), ...locals.keys(), ...pending, ...conflicts.keys()]);
	for (const username of keys) {
		const row = rows.get(username) ?? absent(username);
		const local = locals.get(username);
		const conflict = conflicts.get(username);
		if (link.reviewing && matches(local, row)) {
			pending.delete(username);
			conflicts.delete(username);
			continue;
		}
		const requiresReview = link.reviewing && (local || pending.has(username));
		if (conflict || requiresReview) {
			if (!(conflict && sameRow(conflict.server, row))) {
				conflicts.set(username, { id: crypto.randomUUID(), server: row });
			}
			continue;
		}
		if (pending.has(username)) {
			continue;
		}
		if (row.state === 'live') {
			locals.set(username, { username, tag: row.tag, color: row.color });
		} else if (row.state === 'deleted') {
			locals.delete(username);
		}
	}
	record.tags = [...locals.values()];
	link.queue = link.queue.filter((op) => pending.has(op.username));
	link.conflicts = [...conflicts.values()];
	link.bases = [...rows.values()];
	link.snapshot = snapshot;
	link.reviewing = false;
	link.lastSuccess = Date.now();
	link.error = null;
};

export const acknowledgeOperation = (
	link: SyncLink,
	operation: Operation,
	row: ServerRow,
	conflict: boolean
) => {
	if (!link.queue.some((item) => item.id === operation.id)) {
		return;
	}
	if (conflict) {
		link.conflicts.push({ id: crypto.randomUUID(), server: row });
		return;
	}
	link.bases = link.bases.filter((base) => base.username !== row.username);
	link.bases.push(row);
	link.queue = link.queue.filter((item) => item.id !== operation.id);
	for (const successor of link.queue) {
		if (successor.username === row.username) {
			successor.base = row.revision;
		}
	}
};

export const registerTagSync = () => {
	let controller: AbortController | undefined;
	let configurationController: AbortController | undefined;
	let running = false;
	let requested = false;
	let configuring = false;
	let failures = 0;
	let lastRun = 0;
	let retryAt = 0;
	const writer = createUserTagWriter(() => trigger());
	registerUserTagWriter(writer);

	const updateLink = async (
		id: string,
		change: (record: SyncRecord, link: NonNullable<SyncRecord['link']>) => void
	) => {
		await writer.update((record) => {
			if (record.link?.id !== id || !record.link.enabled || controller?.signal.aborted) {
				return false;
			}
			change(record, record.link);
		});
	};

	// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: Keep the sync lifecycle and failure handling together.
	const run = async () => {
		const { link } = await readTagRecord();
		if (configuring || !link?.enabled || link.paused) {
			return;
		}
		controller = new AbortController();
		try {
			if (
				!(await browser.permissions.contains({ origins: [serverPermission(link.origin)] }))
			) {
				throw new SyncError(
					'Server permission was removed. Reconnect to grant access.',
					true
				);
			}
			const token = await accessToken(link.id);
			if (!token) {
				throw new SyncError('Token missing. Reconnect to the server.', true);
			}
			const api = createTagApi(link.origin, token, controller.signal);
			if (link.reviewing) {
				const snapshot = await api.snapshot();
				if (snapshot) {
					await updateLink(link.id, (record) => applySnapshot(record, snapshot));
				}
				return;
			}
			while (!controller.signal.aborted) {
				// biome-ignore lint/performance/noAwaitInLoops: Operations must complete serially.
				const current = (await readTagRecord()).link;
				if (current?.id !== link.id || !current.enabled) {
					return;
				}
				const op = current.queue.find(
					(item) => !current.conflicts.some((c) => c.server.username === item.username)
				);
				if (!op) {
					break;
				}
				const { row, conflict } = await api.push(op);
				await updateLink(link.id, (_record, state) =>
					acknowledgeOperation(state, op, row, conflict)
				);
			}
			const snapshot = await api.snapshot(link.snapshot?.revision);
			await updateLink(link.id, (record, state) => {
				if (snapshot) {
					applySnapshot(record, snapshot);
				}
				state.lastSuccess = Date.now();
				state.error = null;
			});
			failures = 0;
			retryAt = 0;
		} catch (error) {
			if (controller.signal.aborted) {
				return;
			}
			const permanent = error instanceof SyncError && error.permanent;
			await updateLink(link.id, (_record, state) => {
				state.error =
					error instanceof SyncError
						? error.message
						: 'Sync failed. Check the connection and try again.';
				state.paused = permanent;
			});
			if (!permanent) {
				failures += 1;
				const delay = Math.min(60 * 2 ** Math.min(failures - 1, 4), 900);
				retryAt = Date.now() + delay * 1000;
				await browser.alarms.create(ALARM, {
					delayInMinutes: delay / 60,
					periodInMinutes: 1,
				});
			}
		}
	};

	function trigger(force = false) {
		if (!force && Date.now() < retryAt) {
			return;
		}
		requested = true;
		if (running || configuring) {
			return;
		}
		running = true;
		void (async () => {
			try {
				while (requested && !configuring) {
					requested = false;
					lastRun = Date.now();
					// biome-ignore lint/performance/noAwaitInLoops: Operations must complete serially.
					await run();
				}
			} finally {
				running = false;
			}
		})().catch(() => undefined);
	}

	const refresh = async () => {
		const { link } = await readTagRecord();
		if (!link?.enabled || link.paused) {
			return;
		}
		if (
			link.queue.some(
				(op) => !link.conflicts.some((c) => c.server.username === op.username)
			) ||
			(Date.now() - lastRun >= 60_000 &&
				(await browser.tabs.query({ active: true, url: 'https://news.ycombinator.com/*' }))
					.length)
		) {
			trigger();
		}
	};
	const schedule = async () => {
		if ((await readTagRecord()).link?.enabled) {
			await browser.alarms.create(ALARM, { periodInMinutes: 1 });
			trigger();
		}
	};
	browser.alarms.onAlarm.addListener((alarm) => {
		if (alarm.name === ALARM) {
			void refresh().catch(() => undefined);
		}
	});
	browser.tabs.onActivated.addListener(() => void refresh().catch(() => undefined));
	browser.tabs.onUpdated.addListener((_id, change) => {
		if (change.url?.startsWith('https://news.ycombinator.com/')) {
			void refresh().catch(() => undefined);
		}
	});
	browser.permissions.onRemoved.addListener(() => {
		controller?.abort();
		configurationController?.abort();
		trigger(true);
	});
	browser.runtime.onStartup.addListener(() => void schedule().catch(() => undefined));
	void schedule().catch(() => undefined);

	// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: Each command validates and commits its own state transition.
	const configure = async (message: Record<string, unknown>, signal?: AbortSignal) => {
		switch (message.action) {
			case 'status':
				return await readTagRecord();
			case 'test':
			case 'connect': {
				if (
					typeof message.origin !== 'string' ||
					typeof message.token !== 'string' ||
					!message.token.trim()
				) {
					throw new Error('Enter a server and token.');
				}
				const origin = serverOrigin(message.origin);
				if (
					!(await browser.permissions.contains({ origins: [serverPermission(origin)] }))
				) {
					throw new Error('Server access was denied.');
				}
				controller?.abort();
				const snapshot = await createTagApi(
					origin,
					message.token,
					signal ?? new AbortController().signal
				).snapshot();
				signal?.throwIfAborted();
				if (!snapshot) {
					throw new Error('Expected a complete snapshot.');
				}
				if (message.action === 'test') {
					return await readTagRecord();
				}
				controller?.abort();
				const id = crypto.randomUUID();
				await accessToken(id, message.token);
				await writer.update((record) => {
					signal?.throwIfAborted();
					const old = record.link;
					if (
						record.tags.some(
							(tag) =>
								!(
									usernameSchema.safeParse(tag.username).success &&
									labelSchema.safeParse(tag).success
								)
						)
					) {
						throw new SyncError(
							'Some local tags have invalid server fields. Edit them before connecting.',
							true
						);
					}
					if (old && old.origin !== origin) {
						record.archived ??= [];
						record.archived.push({ ...old, enabled: false });
					}
					record.link = {
						id,
						origin,
						enabled: true,
						reviewing: true,
						snapshot: null,
						bases: [],
						queue: old?.origin === origin ? old.queue : [],
						conflicts: old?.origin === origin ? old.conflicts : [],
						lastSuccess: null,
						error: null,
						paused: false,
					};
					applySnapshot(record, snapshot);
				});
				retryAt = 0;
				await schedule();
				break;
			}
			case 'disable':
				controller?.abort();
				await writer.update((record) => {
					if (record.link) {
						record.link.enabled = false;
					}
				});
				await browser.alarms.clear(ALARM);
				break;
			case 'sync':
				trigger(true);
				break;
			case 'resolve': {
				const { link: reviewed } = await readTagRecord();
				if (!reviewed?.enabled) {
					throw new Error('Sync is disabled.');
				}
				if (
					!(await browser.permissions.contains({
						origins: [serverPermission(reviewed.origin)],
					}))
				) {
					throw new SyncError('Server access was removed.', true);
				}
				const credential = await accessToken(reviewed.id);
				if (!credential) {
					throw new Error('Token missing.');
				}
				const fresh = await createTagApi(
					reviewed.origin,
					credential,
					signal ?? new AbortController().signal
				).snapshot();
				signal?.throwIfAborted();
				if (fresh) {
					await writer.update((record) => {
						if (record.link?.id !== reviewed.id) {
							return false;
						}
						const rows = new Map(snapshotRows(fresh).map((row) => [row.username, row]));
						for (const conflict of record.link.conflicts) {
							const row =
								rows.get(conflict.server.username) ??
								absent(conflict.server.username);
							if (!sameRow(row, conflict.server)) {
								conflict.id = crypto.randomUUID();
								conflict.server = row;
							}
						}
					});
				}
				await writer.update((record) => {
					const { link } = record;
					const conflict = link?.conflicts.find((item) => item.id === message.id);
					if (
						!(link?.enabled && conflict) ||
						(message.choice !== 'mine' && message.choice !== 'server')
					) {
						throw new SyncError('Review changed. Refresh and review again.', true);
					}
					const { server } = conflict;
					const { username } = server;
					link.queue = link.queue.filter((op) => op.username !== username);
					link.conflicts = link.conflicts.filter((item) => item.id !== conflict.id);
					if (message.choice === 'server') {
						link.bases = link.bases.filter((row) => row.username !== username);
						link.bases.push(server);
						applyRow(record, server);
					} else {
						link.queue.push({
							id: crypto.randomUUID(),
							username,
							base: server.revision,
							value: record.tags.find((tag) => tag.username === username) ?? null,
						});
					}
				});
				trigger(true);
				break;
			}
			default:
				throw new Error('Unknown sync command.');
		}
		return await readTagRecord();
	};

	let configuration = Promise.resolve();
	browser.runtime.onMessage.addListener((message: unknown, sender, respond) => {
		if (
			sender.id !== browser.runtime.id ||
			sender.url !== browser.runtime.getURL('/user-tags-sync.html') ||
			!message ||
			typeof message !== 'object' ||
			!('type' in message) ||
			message.type !== 'oj:tag-sync'
		) {
			return;
		}
		if ('action' in message && (message.action === 'disable' || message.action === 'connect')) {
			controller?.abort();
			configurationController?.abort();
		}
		const result = configuration.then(async () => {
			if ('action' in message && message.action !== 'status' && message.action !== 'sync') {
				configuring = true;
				controller?.abort();
				configurationController = new AbortController();
				try {
					return await configure(
						message as Record<string, unknown>,
						configurationController.signal
					);
				} finally {
					configuring = false;
					configurationController = undefined;
					trigger(true);
				}
			}
			return await configure(message as Record<string, unknown>);
		});
		configuration = result.then(
			() => undefined,
			() => undefined
		);
		result.then(
			(record) => respond({ record }),
			(error: unknown) =>
				respond({
					error:
						error instanceof SyncError
							? error.message
							: 'Sync command failed. Check settings or refresh the review.',
				})
		);
		return true;
	});
};
