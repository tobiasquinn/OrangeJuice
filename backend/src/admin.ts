import { backup, inspectBackup } from './backup.ts';
import { databasePath, prepareDataDirectory } from './config.ts';
import { openDatabase } from './database.ts';
import { issueToken, revokeToken } from './tokens.ts';

const USAGE =
	'Commands: issue-token | list-tokens | revoke-token ID | backup DESTINATION | inspect-backup FILE';
const [command, argument, ...extra] = process.argv.slice(2);

const run = () => {
	if (command === 'inspect-backup' && argument) {
		console.log(JSON.stringify(inspectBackup(argument)));
		return;
	}
	const path = databasePath();
	prepareDataDirectory(path);
	const db = openDatabase(path, command === 'issue-token');
	try {
		switch (command) {
			case 'issue-token':
				console.log(JSON.stringify(issueToken(db)));
				break;
			case 'list-tokens':
				console.log(
					JSON.stringify(
						db.query('SELECT id, created_at, revoked_at FROM tokens ORDER BY created_at, id').all(),
					),
				);
				break;
			case 'revoke-token':
				if (!argument || !revokeToken(db, argument)) {
					throw new Error('Unknown token ID.');
				}
				console.log('Token revoked.');
				break;
			case 'backup':
				if (argument) {
					console.log(JSON.stringify(backup(db, argument)));
				}
				break;
			default:
				throw new Error(USAGE);
		}
	} finally {
		db.close();
	}
};

const requiresArgument =
	command === 'revoke-token' || command === 'backup' || command === 'inspect-backup';

if (
	extra.length ||
	!(requiresArgument
		? argument
		: (command === 'issue-token' || command === 'list-tokens') && !argument)
) {
	console.error(USAGE);
	process.exitCode = 1;
} else {
	try {
		run();
	} catch {
		console.error('Administrative command failed. Check the database, token ID or backup path.');
		process.exitCode = 1;
	}
}
