import { parseUserTagsCsv } from './csv.ts';
import type { TagStore } from './database.ts';
import { ApiError, matchesLabel, type Row, type Tag } from './model.ts';
import { sha256 } from './tokens.ts';

type Confirmation = { digest: string; revision: number };
type Conflict = {
	kind: 'overwrite' | 'recreate';
	current: Row;
	incoming: Tag;
};

export const transfer = (store: TagStore, csv: string, confirmation?: Confirmation) => {
	const parsed = parseUserTagsCsv(csv);
	const transaction = store.db.transaction(() => {
		const revision = store.revision();
		const digest = sha256(JSON.stringify([revision, csv]));
		if (confirmation && (revision !== confirmation.revision || digest !== confirmation.digest)) {
			throw new ApiError(409, 'stale_preview', 'Preview the same CSV again before confirming.');
		}
		const counts = {
			additions: 0,
			unchanged: 0,
			overwrites: 0,
			recreations: 0,
			duplicates: parsed.duplicates,
			invalid: parsed.invalid,
			colorDefaults: parsed.colorDefaults,
		};
		const conflicts: Conflict[] = [];

		for (const incoming of parsed.tags) {
			const current = store.current(incoming.username);
			if (matchesLabel(current, incoming)) {
				counts.unchanged += 1;
				continue;
			}
			switch (current.state) {
				case 'absent':
					counts.additions += 1;
					break;
				case 'deleted':
					counts.recreations += 1;
					conflicts.push({ kind: 'recreate', current, incoming });
					break;
				case 'live':
					counts.overwrites += 1;
					conflicts.push({ kind: 'overwrite', current, incoming });
					break;
			}
			if (confirmation) {
				store.save(incoming.username, incoming);
			}
		}
		if (confirmation) {
			return { revision: store.revision(), counts };
		}
		return { revision, digest, counts, conflicts };
	});
	return confirmation ? transaction.immediate() : transaction.deferred();
};
