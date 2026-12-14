import type { ContentScriptContext } from '#imports';
import { closeTagEditor, createTagEditorTrigger } from '@/components/user/user-tag-editor.ts';
import {
	authorTagUsername,
	USER_TAG_LABEL_CLASS,
	userTagProfileId,
} from '@/components/user/user-tag-identity.ts';
import { paths } from '@/utils/paths.ts';
import type { ComponentFeature } from '@/utils/types.ts';
import { readTagDisplay, TAG_DISPLAY_KEYS, watchTagDisplay } from '@/utils/user-tag-preferences.ts';
import { readUserTags, type UserTag, watchUserTags } from '@/utils/user-tags.ts';

const AUTHOR_SELECTOR = 'a.hnuser, :is(.comhead, .subtext, .subline) > a[href*="user?"]';
const cleanups = new WeakMap<Document, () => void>();

export const renderUserTags = async (
	ctx: Pick<ContentScriptContext, 'onInvalidated'>,
	doc: Document
): Promise<void> => {
	cleanups.get(doc)?.();

	const view = doc.defaultView;
	if (!view) {
		return;
	}

	const profileUsername = userTagProfileId(doc.URL);
	const profileCell = profileUsername
		? Array.from(doc.querySelectorAll('tr')).find(
				(row) => row.cells[0]?.textContent.trim() === 'user:'
			)?.cells[1]
		: undefined;
	const profileButton =
		profileUsername && profileCell ? createTagEditorTrigger(doc, profileUsername) : undefined;
	if (profileButton) {
		profileCell?.append(profileButton);
	}

	let tags: ReadonlyMap<string, UserTag> = new Map();
	let visible = false;
	let initialized = false;
	let colors = true;
	let active = true;
	const authors = new Map<HTMLAnchorElement, string>();
	const labels = new Map<HTMLElement, HTMLSpanElement>();

	const removeLabel = (target: HTMLElement) => {
		labels.get(target)?.remove();
		labels.delete(target);
	};

	const paint = (target: HTMLElement, username: string) => {
		const tag = initialized && visible ? tags.get(username) : undefined;
		if (!(tag && target.isConnected)) {
			removeLabel(target);
			return;
		}

		const label = labels.get(target) ?? doc.createElement('span');
		const className = colors
			? `${USER_TAG_LABEL_CLASS} ${USER_TAG_LABEL_CLASS}--${tag.color}`
			: USER_TAG_LABEL_CLASS;
		if (label.className !== className) {
			label.className = className;
		}
		if (label.textContent !== tag.tag) {
			label.textContent = tag.tag;
		}
		labels.set(target, label);
		if (target === profileCell) {
			if (label.nextSibling !== profileButton) {
				profileButton?.before(label);
			}
		} else if (target.nextSibling !== label) {
			target.after(label);
		}
	};

	const repaint = () => {
		for (const [anchor, username] of authors) {
			paint(anchor, username);
		}
		if (profileCell && profileUsername) {
			paint(profileCell, profileUsername);
		}
	};

	const track = (anchor: HTMLAnchorElement) => {
		const username =
			anchor.isConnected && anchor.matches(AUTHOR_SELECTOR) && !profileCell?.contains(anchor)
				? authorTagUsername(anchor)
				: undefined;
		if (username) {
			authors.set(anchor, username);
			paint(anchor, username);
		} else {
			authors.delete(anchor);
			removeLabel(anchor);
		}
	};

	const collectAuthors = (root: Node, batch: Set<HTMLAnchorElement>) => {
		if (!(root instanceof view.Element) || root.classList.contains(USER_TAG_LABEL_CLASS)) {
			return;
		}
		if (
			root instanceof view.HTMLAnchorElement &&
			(root.matches(AUTHOR_SELECTOR) || authors.has(root))
		) {
			batch.add(root);
		}
		for (const anchor of root.querySelectorAll<HTMLAnchorElement>(AUTHOR_SELECTOR)) {
			batch.add(anchor);
		}
	};

	for (const anchor of doc.querySelectorAll<HTMLAnchorElement>(AUTHOR_SELECTOR)) {
		track(anchor);
	}

	const observer = new view.MutationObserver((records) => {
		const batch = new Set<HTMLAnchorElement>();
		for (const record of records) {
			if (record.type === 'attributes') {
				const { target } = record;
				if (
					target instanceof view.HTMLAnchorElement &&
					(target.matches(AUTHOR_SELECTOR) || authors.has(target))
				) {
					batch.add(target);
				}
				continue;
			}
			for (const node of record.addedNodes) {
				collectAuthors(node, batch);
			}
			for (const node of record.removedNodes) {
				collectAuthors(node, batch);
			}
		}
		for (const anchor of batch) {
			track(anchor);
		}
	});
	observer.observe(doc.body, {
		attributeFilter: ['href', 'class'],
		childList: true,
		subtree: true,
	});

	let tagsChanged = false;
	const unwatchTags = watchUserTags((update) => {
		tagsChanged = true;
		if ('tags' in update) {
			({ tags } = update);
			repaint();
		}
	});

	const observeDisplay = (
		key: (typeof TAG_DISPLAY_KEYS)[keyof typeof TAG_DISPLAY_KEYS],
		set: (enabled: boolean) => void
	) => {
		let changed = false;
		const unwatch = watchTagDisplay(key, (enabled) => {
			changed = true;
			set(enabled);
			repaint();
		});
		const ready = readTagDisplay(key).then((enabled) => {
			if (active && !changed) {
				set(enabled);
			}
		});
		return { unwatch, ready };
	};
	const visibility = observeDisplay(TAG_DISPLAY_KEYS.labels, (enabled) => {
		visible = enabled;
	});
	const appearance = observeDisplay(TAG_DISPLAY_KEYS.colors, (enabled) => {
		colors = enabled;
	});

	const cleanup = () => {
		if (!active) {
			return;
		}
		active = false;
		observer.disconnect();
		unwatchTags();
		visibility.unwatch();
		appearance.unwatch();
		closeTagEditor(doc);
		profileButton?.remove();
		for (const label of labels.values()) {
			label.remove();
		}
		authors.clear();
		labels.clear();
		cleanups.delete(doc);
	};

	cleanups.set(doc, cleanup);
	ctx.onInvalidated(cleanup);

	await Promise.allSettled([
		visibility.ready,
		appearance.ready,
		readUserTags().then((stored) => {
			if (active && !tagsChanged) {
				tags = stored;
			}
		}),
	]);
	if (active) {
		initialized = true;
		repaint();
	}
};

export const userTags: ComponentFeature = {
	id: 'user-tags',
	loginRequired: false,
	main: async (ctx) => {
		await renderUserTags(ctx, document);
	},
	matches: [`${paths.base}/*`],
	runAt: 'document_end',
};
