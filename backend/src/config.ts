import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export const databasePath = () => process.env.TAG_DB_PATH ?? './data/tags.sqlite';

export const prepareDataDirectory = (path: string) => {
	process.umask(0o077);
	mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
};
