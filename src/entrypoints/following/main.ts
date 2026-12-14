import type { ContentScriptContext } from '#imports';
import { renderFollowingPage } from '@/components/follow/index.ts';
import { showUserInfoOnHover } from '@/components/user/show-user-info-hover.ts';
import { renderUserTags } from '@/components/user/user-tags.ts';
import { enableDarkMode } from '@/utils/dark-mode.ts';
import { USERNAME_STORAGE_KEY } from '@/utils/dom.ts';
import lStorage from '@/utils/local-storage.ts';
import '../router.content/global.css';

const pageContext = {
	onInvalidated: (cleanup: () => void) => {
		window.addEventListener('pagehide', cleanup, { once: true });
	},
} as unknown as ContentScriptContext;

const currentUsername = (await lStorage.getItem<string>(USERNAME_STORAGE_KEY)) ?? undefined;

document.title = 'Following';
await enableDarkMode();
await renderFollowingPage(pageContext, document, {
	currentUsername,
	includeNavEnhancements: true,
});
showUserInfoOnHover(pageContext, document, currentUsername);
await renderUserTags(pageContext, document);
window.addEventListener('pageshow', (event) => {
	if (event.persisted) {
		showUserInfoOnHover(pageContext, document, currentUsername);
		void renderUserTags(pageContext, document);
	}
});
