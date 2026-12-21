import { z } from 'zod';

export const TAG_COLORS = ['theme', 'red', 'orange', 'green', 'blue', 'purple'] as const;
const invalidUsername = /[/\\\p{Cc}\p{Cs}]/u;
export const usernameSchema = z.string().min(1).max(256).refine((value) =>
	value === value.trim() && value !== '.' && value !== '..' && !invalidUsername.test(value));
export const labelSchema = z.object({
	tag: z.string().min(1).max(524288).refine((value) =>
		value === value.trim() && value.isWellFormed() && !value.includes('\0')),
	color: z.enum(TAG_COLORS),
});
export const revisionSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const rowSchema = z.discriminatedUnion('state', [
	labelSchema.extend({ username: usernameSchema, revision: revisionSchema.positive(), state: z.literal('live') }),
	z.object({ username: usernameSchema, revision: revisionSchema.positive(), state: z.literal('deleted') }),
	z.object({ username: usernameSchema, revision: z.literal(0), state: z.literal('absent') }),
]);
export type ServerRow = z.infer<typeof rowSchema>;
export const snapshotSchema = z.object({
	revision: revisionSchema,
	tags: z.record(usernameSchema, labelSchema.extend({ revision: revisionSchema.positive() })),
	deleted: z.record(usernameSchema, revisionSchema.positive()),
}).refine(({ revision, tags, deleted }) =>
	Object.entries(tags).every(([key, row]) => row.revision <= revision && !Object.hasOwn(deleted, key)) &&
	Object.values(deleted).every((value) => value <= revision));

const localTagSchema = z.object({
	username: z.string().trim().min(1),
	tag: z.string().trim().min(1),
	color: z.enum(TAG_COLORS),
});
export const operationSchema = z.object({
	id: z.string().min(1),
	username: z.string().min(1),
	value: localTagSchema.nullable(),
	base: revisionSchema,
}).refine((op) => !op.value || op.value.username === op.username);
const conflictSchema = z.object({
	id: z.string().min(1),
	server: rowSchema,
});
export const syncRecordSchema = z.object({
	version: z.literal(2),
	tags: z.array(localTagSchema),
	link: z.object({
		id: z.string().min(1),
		origin: z.url(),
		enabled: z.boolean(),
		reviewing: z.boolean(),
		snapshot: snapshotSchema.nullable(),
		bases: z.array(rowSchema),
		queue: z.array(operationSchema),
		conflicts: z.array(conflictSchema),
		lastSuccess: z.number().nullable(),
		error: z.string().nullable(),
		paused: z.boolean(),
	}).nullable(),
}).refine(({ tags, link }) => new Set(tags.map((tag) => tag.username)).size === tags.length &&
	(!link || (new Set(link.bases.map((row) => row.username)).size === link.bases.length &&
	new Set(link.queue.map((op) => op.id)).size === link.queue.length &&
	new Set(link.conflicts.map((conflict) => conflict.server.username)).size === link.conflicts.length)));
export type SyncRecord = z.infer<typeof syncRecordSchema>;
export type SyncLink = NonNullable<SyncRecord['link']>;
export type Snapshot = z.infer<typeof snapshotSchema>;
export type Operation = z.infer<typeof operationSchema>;

export const snapshotRows = (snapshot: Snapshot): ServerRow[] => [
	...Object.entries(snapshot.tags).map(([username, row]) => ({ ...row, username, state: 'live' as const })),
	...Object.entries(snapshot.deleted).map(([username, revision]) => ({ username, revision, state: 'deleted' as const })),
];

export const absent = (username: string): ServerRow => ({ username, revision: 0, state: 'absent' });
