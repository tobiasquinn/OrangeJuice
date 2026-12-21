// Extension-origin IndexedDB is inaccessible to content scripts, whose IndexedDB
// belongs to the host page in Chromium and Firefox.
const openCredentials = (): Promise<IDBDatabase> =>
	new Promise((resolve, reject) => {
		const request = indexedDB.open('oj-tag-credentials', 1);
		request.onupgradeneeded = () => request.result.createObjectStore('tokens');
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(new Error('Could not open credential storage.'));
	});

export const accessToken = async (id: string, token?: string): Promise<string | undefined> => {
	const database = await openCredentials();
	try {
		return await new Promise((resolve, reject) => {
			const transaction = database.transaction(
				'tokens',
				token === undefined ? 'readonly' : 'readwrite'
			);
			const store = transaction.objectStore('tokens');
			const request = token === undefined ? store.get(id) : store.put(token, id);
			transaction.oncomplete = () => resolve(token ?? request.result);
			transaction.onabort = () => reject(new Error('Could not access credentials.'));
			transaction.onerror = () => reject(new Error('Could not access credentials.'));
		});
	} finally {
		database.close();
	}
};
