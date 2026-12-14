const [command, ...args] = process.argv.slice(2);

if (command === '--version' && args.length === 0) {
	console.log(`hn-sync (Bun ${Bun.version})`);
} else if (command === 'serve' && args.length === 0) {
	await import('./server.ts');
} else {
	await import('./admin.ts');
}

export {};
