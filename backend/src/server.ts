import { databasePath, prepareDataDirectory } from './config.ts';
import { openDatabase, TagStore } from './database.ts';
import { createHandler } from './http.ts';
import { MAX_BODY_BYTES } from './model.ts';

try {
	const path = databasePath();
	const port = Number(process.env.TAG_PORT ?? '8080');
	if (!Number.isInteger(port) || port < 1 || port > 65535) {
		throw new Error('Invalid port.');
	}
	prepareDataDirectory(path);
	const db = openDatabase(path);
	const server = Bun.serve({
		hostname: process.env.TAG_HOST ?? '127.0.0.1',
		port,
		maxRequestBodySize: MAX_BODY_BYTES,
		fetch: createHandler(new TagStore(db)),
	});
	const shutdown = async () => {
		await server.stop();
		db.close();
	};
	process.once('SIGINT', shutdown);
	process.once('SIGTERM', shutdown);
	console.info('Tag service listening.');
} catch {
	console.error('Tag service startup failed.');
	process.exitCode = 1;
}
