import { z } from 'zod';
import {
	labelSchema,
	type Operation,
	rowSchema,
	snapshotSchema,
	usernameSchema,
} from './user-tag-sync-state.ts';

export const serverOrigin = (input: string): string => {
	const url = new URL(input);
	if (
		url.protocol !== 'https:' ||
		url.username ||
		url.password ||
		url.pathname !== '/' ||
		url.search ||
		url.hash
	) {
		throw new Error('Enter an HTTPS server origin without credentials or a path.');
	}
	return url.origin;
};

// Host permissions match hosts, including all ports. Requests still use the exact origin.
export const serverPermission = (origin: string): string =>
	`https://${new URL(serverOrigin(origin)).hostname}/*`;

export class SyncError extends Error {
	readonly permanent: boolean;
	constructor(message: string, permanent = false, options?: ErrorOptions) {
		super(message, options);
		this.permanent = permanent;
	}
}

const readJson = async (response: Response): Promise<unknown> => {
	try {
		return await response.json();
	} catch (cause) {
		// biome-ignore lint/style/useErrorCause: SyncError forwards its third argument to Error.
		throw new SyncError('Server returned malformed JSON.', true, { cause });
	}
};

const conflictResponseSchema = z
	.object({
		error: z.object({ code: z.literal('revision_conflict') }),
		current: rowSchema,
	})
	.transform(({ current }) => current);

export const createTagApi = (
	origin: string,
	token: string,
	signal: AbortSignal,
	transport = fetch
) => {
	const request = async (path: string, init: RequestInit = {}) => {
		const response = await transport(new URL(path, serverOrigin(origin)), {
			...init,
			signal: AbortSignal.any([signal, AbortSignal.timeout(25_000)]),
			redirect: 'error',
			cache: 'no-store',
			credentials: 'omit',
			headers: { Authorization: `Bearer ${token}`, ...init.headers },
		});
		if (response.status === 401) {
			throw new SyncError('Authentication failed. Reconnect with a valid token.', true);
		}
		if (!response.ok && response.status !== 304 && response.status !== 409) {
			throw new SyncError(
				`Server returned HTTP ${response.status}.`,
				response.status < 500 && response.status !== 429
			);
		}
		return response;
	};
	return {
		async snapshot(revision?: number) {
			const response = await request('/v1/tags', {
				headers: revision === undefined ? {} : { 'If-None-Match': `"${revision}"` },
			});
			if (
				response.status === 304 &&
				revision !== undefined &&
				response.headers.get('ETag') === `"${revision}"`
			) {
				return null;
			}
			const parsed = snapshotSchema.safeParse(await readJson(response));
			if (
				response.status !== 200 ||
				!parsed.success ||
				response.headers.get('ETag') !== `"${parsed.data.revision}"` ||
				(revision !== undefined && parsed.data.revision < revision)
			) {
				throw new SyncError(
					'Invalid server snapshot. Check the server or reset after a restore.',
					true
				);
			}
			return parsed.data;
		},
		async push(operation: Operation) {
			if (
				!usernameSchema.safeParse(operation.username).success ||
				(operation.value && !labelSchema.safeParse(operation.value).success)
			) {
				throw new SyncError('A queued tag has invalid server fields.', true);
			}
			const path = `/v1/tags/${encodeURIComponent(operation.username)}`;
			const response = await request(
				operation.value ? path : `${path}?expectedRevision=${operation.base}`,
				operation.value
					? {
							method: 'PUT',
							headers: { 'Content-Type': 'application/json' },
							body: JSON.stringify({
								tag: operation.value.tag,
								color: operation.value.color,
								expectedRevision: operation.base,
							}),
						}
					: { method: 'DELETE' }
			);
			const body = await readJson(response);
			const conflict = response.status === 409;
			const parsed = (conflict ? conflictResponseSchema : rowSchema).safeParse(body);
			if (
				(!conflict && response.status !== 200) ||
				!parsed.success ||
				parsed.data.username !== operation.username ||
				(!conflict &&
					(operation.value
						? parsed.data.state !== 'live' ||
							parsed.data.tag !== operation.value.tag ||
							parsed.data.color !== operation.value.color
						: parsed.data.state === 'live'))
			) {
				throw new SyncError('Invalid server write response.', true);
			}
			return { row: parsed.data, conflict };
		},
	};
};
