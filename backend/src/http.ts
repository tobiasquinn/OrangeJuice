import { exportUserTagsCsv, MAX_USER_TAG_CSV_CHARS, userTagsFilename } from './csv.ts';
import type { TagStore } from './database.ts';
import {
	ApiError,
	COLORS,
	isRevision,
	MAX_BODY_BYTES,
	normalizeTag,
	normalizeUsername,
	parseRevision,
} from './model.ts';
import { authenticate } from './tokens.ts';
import { transfer } from './transfer.ts';

const TAG_PATH = /^\/v1\/tags\/([^/]+)$/u;
const HEX_DIGEST = /^[0-9a-f]{64}$/u;
const JSON_MEDIA_TYPE = /^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/iu;
const PRIVATE_HEADERS = {
	'Cache-Control': 'private, no-store',
	'X-Content-Type-Options': 'nosniff',
};
const invalidInput = () => new ApiError(400, 'invalid_input', 'Invalid request fields.');
const tooLarge = () => new ApiError(413, 'body_too_large', 'Request body exceeds the byte limit.');

const readJson = async (request: Request): Promise<Record<string, unknown>> => {
	if (Number(request.headers.get('Content-Length')) > MAX_BODY_BYTES) {
		throw tooLarge();
	}
	if (!JSON_MEDIA_TYPE.test(request.headers.get('Content-Type') ?? '')) {
		throw new ApiError(415, 'unsupported_media_type', 'Send a UTF-8 application/json body.');
	}
	const reader = request.body?.getReader();
	if (!reader) {
		throw invalidInput();
	}
	let bytes = new Uint8Array(0);
	let length = 0;
	let done = false;
	try {
		while (!done) {
			const chunk = await reader.read();
			done = chunk.done;
			if (done || !chunk.value) {
				break;
			}
			const nextLength = length + chunk.value.byteLength;
			if (nextLength > MAX_BODY_BYTES) {
				throw tooLarge();
			}
			if (nextLength > bytes.length) {
				const grown = new Uint8Array(
					Math.min(MAX_BODY_BYTES, Math.max(nextLength, bytes.length * 2)),
				);
				grown.set(bytes);
				bytes = grown;
			}
			bytes.set(chunk.value, length);
			length = nextLength;
		}
		const value: unknown = JSON.parse(
			new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length)),
		);
		if (value === null || typeof value !== 'object' || Array.isArray(value)) {
			throw invalidInput();
		}
		return value as Record<string, unknown>;
	} catch (error) {
		if (error instanceof ApiError) {
			throw error;
		}
		throw new ApiError(400, 'invalid_json', 'Invalid UTF-8 or JSON.');
	} finally {
		if (!done) {
			reader.cancel().catch(() => undefined);
		}
		reader.releaseLock();
	}
};

const json = (value: unknown, status = 200, headers?: Record<string, string>) =>
	Response.json(value, { status, headers: { ...PRIVATE_HEADERS, ...headers } });

const requireAuth = (store: TagStore, request: Request) => {
	if (!authenticate(store.db, request.headers.get('Authorization'))) {
		throw new ApiError(401, 'unauthorized', 'A valid bearer token is required.');
	}
};

const usernameFromPath = (segment: string) => {
	try {
		const decoded = decodeURIComponent(segment);
		// Treat separators and control characters consistently even when encoded.
		const username = normalizeUsername(decoded);
		if (username) {
			return username;
		}
	} catch {
		throw invalidInput();
	}
	throw invalidInput();
};

const importTags = async (store: TagStore, request: Request) => {
	const body = await readJson(request);
	requireAuth(store, request);
	const { csv, digest, revision } = body;
	const fields = Object.keys(body).length;
	if (typeof csv !== 'string' || !csv.isWellFormed()) {
		throw invalidInput();
	}
	if (fields === 1) {
		return json(transfer(store, csv));
	}
	if (
		fields !== 3 ||
		typeof digest !== 'string' ||
		!HEX_DIGEST.test(digest) ||
		!isRevision(revision)
	) {
		throw invalidInput();
	}
	return json(transfer(store, csv, { digest, revision }));
};

const writeTag = async (store: TagStore, request: Request, url: URL, segment: string) => {
	const username = usernameFromPath(segment);
	let result: ReturnType<TagStore['write']>;
	if (request.method === 'PUT') {
		const body = await readJson(request);
		requireAuth(store, request);
		const { expectedRevision } = body;
		const tag = normalizeTag(body.tag);
		const color = COLORS.find((candidate) => candidate === body.color);
		if (Object.keys(body).length !== 3 || !tag || !color || !isRevision(expectedRevision)) {
			throw invalidInput();
		}
		result = store.write(username, { tag, color }, expectedRevision);
	} else {
		const revision = parseRevision(url.searchParams.getAll('expectedRevision')[0]);
		if (url.searchParams.size !== 1 || revision === null) {
			throw invalidInput();
		}
		result = store.write(username, null, revision);
	}
	if (result.conflict) {
		return json(
			{
				error: { code: 'revision_conflict', message: 'The current row has a different revision.' },
				current: result.row,
			},
			409,
		);
	}
	return json(result.row);
};

export const createHandler =
	(store: TagStore) =>
	async (request: Request): Promise<Response> => {
		try {
			requireAuth(store, request);
			const url = new URL(request.url);
			const { pathname, search } = url;
			const { method } = request;
			if (method !== 'DELETE' && search) {
				throw invalidInput();
			}
			if (method === 'GET' && pathname === '/v1/tags') {
				const snapshot = store.snapshot();
				const etag = `"${snapshot.revision}"`;
				const validators = request.headers
					.get('If-None-Match')
					?.split(',')
					.map((value) => value.trim());
				if (validators?.some((value) => value === etag || value === `W/${etag}` || value === '*')) {
					return new Response(null, { status: 304, headers: { ...PRIVATE_HEADERS, ETag: etag } });
				}
				return json(snapshot, 200, { ETag: etag });
			}
			if (method === 'GET' && pathname === '/v1/tags/export') {
				const { tags } = store.snapshot();
				const csv = exportUserTagsCsv(
					Object.entries(tags).map(([username, label]) => ({ username, ...label })),
				);
				return new Response(csv, {
					headers: {
						...PRIVATE_HEADERS,
						'Content-Type': 'text/csv; charset=utf-8',
						'Content-Disposition': `attachment; filename="${userTagsFilename(new Date())}"`,
						'X-Harmonic-Importable': String(csv.length <= MAX_USER_TAG_CSV_CHARS),
					},
				});
			}
			if (method === 'POST' && pathname === '/v1/tags/import') {
				return await importTags(store, request);
			}
			const segment = pathname.match(TAG_PATH)?.[1];
			if (segment && (method === 'PUT' || method === 'DELETE')) {
				return await writeTag(store, request, url, segment);
			}
			throw new ApiError(404, 'not_found', 'Unknown route.');
		} catch (error) {
			if (error instanceof ApiError) {
				return json(
					{ error: { code: error.code, message: error.message } },
					error.status,
					error.status === 401 ? { 'WWW-Authenticate': 'Bearer' } : undefined,
				);
			}
			console.error('Tag service operation failed.');
			return json({ error: { code: 'internal_error', message: 'The operation failed.' } }, 500);
		}
	};
