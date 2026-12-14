import { paths } from '@/utils/paths.ts';

export const USER_TAG_LABEL_CLASS = 'oj-user-tag';

export const userTagProfileId = (href: string, base = paths.base): string | undefined => {
	try {
		const url = new URL(href, base);
		if (url.origin !== paths.base || url.username || url.password || url.pathname !== '/user') {
			return;
		}

		const ids = url.searchParams.getAll('id');
		return ids.length === 1 ? ids[0]?.trim() || undefined : undefined;
	} catch {
		return undefined;
	}
};

export const authorTagUsername = (anchor: HTMLAnchorElement): string | undefined => {
	const href = anchor.getAttribute('href');
	if (!href?.trim()) {
		return;
	}
	const base = anchor.ownerDocument.URL.startsWith(`${paths.base}/`)
		? anchor.baseURI
		: paths.base;
	return userTagProfileId(href, base);
};
