import {
	readUserTags,
	removeUserTag,
	TAG_COLORS,
	tagColorLabel,
	upsertUserTag,
} from '@/utils/user-tags.ts';
import './user-tags.css';

interface ActiveEditor {
	close: () => void;
	dialog: HTMLDialogElement;
	trigger: HTMLButtonElement;
}

const editors = new WeakMap<Document, ActiveEditor>();

export const isTagEditorOpen = (doc: Document): boolean => {
	const editor = editors.get(doc);
	if (editor && !editor.dialog.isConnected) {
		editor.close();
		return false;
	}
	return !!editor;
};

export const closeTagEditor = (doc: Document, owner?: HTMLElement): void => {
	const editor = editors.get(doc);
	if (editor && (!owner || owner.contains(editor.trigger))) {
		editor.close();
	}
};

const createButton = (doc: Document, text: string, type: 'button' | 'submit' = 'button') => {
	const button = doc.createElement('button');
	button.type = type;
	button.textContent = text;
	return button;
};

const showTagEditor = async (doc: Document, username: string, trigger: HTMLButtonElement) => {
	if (isTagEditorOpen(doc)) {
		return;
	}

	const dialog = doc.createElement('dialog');
	dialog.className = 'oj-tag-editor';
	dialog.setAttribute('aria-labelledby', 'oj-tag-editor-title');
	const title = doc.createElement('h2');
	title.id = 'oj-tag-editor-title';
	title.textContent = `Edit tag for ${username}`;

	const form = doc.createElement('form');
	const fields = doc.createElement('fieldset');
	const tagLabel = doc.createElement('label');
	const text = doc.createElement('textarea');
	text.rows = 3;
	tagLabel.append('Tag', text);

	const colorLabel = doc.createElement('label');
	const select = doc.createElement('select');
	for (const color of TAG_COLORS) {
		const option = doc.createElement('option');
		option.value = color;
		option.textContent = tagColorLabel(color);
		select.append(option);
	}
	colorLabel.append('Colour', select);

	const actions = doc.createElement('div');
	actions.className = 'oj-tag-editor__actions';
	const save = createButton(doc, 'Save', 'submit');
	const remove = createButton(doc, 'Remove');
	const cancel = createButton(doc, 'Cancel');
	const feedback = doc.createElement('p');
	feedback.setAttribute('role', 'status');

	actions.append(save, remove);
	fields.append(tagLabel, colorLabel, actions);
	form.append(fields, cancel, feedback);
	dialog.append(title, form);
	fields.disabled = true;
	remove.disabled = true;
	feedback.textContent = 'Loading user tag…';

	let saving = false;
	const close = () => {
		if (editors.get(doc)?.dialog !== dialog) {
			return;
		}
		editors.delete(doc);
		dialog.close();
		dialog.remove();
		if (trigger.isConnected) {
			trigger.focus();
		}
	};

	const persist = async (change: () => Promise<void>) => {
		fields.disabled = true;
		cancel.disabled = true;
		saving = true;
		feedback.textContent = 'Saving…';
		try {
			await change();
			close();
		} catch (error) {
			feedback.textContent =
				error instanceof Error ? error.message : 'Could not save user tag.';
			fields.disabled = false;
			cancel.disabled = false;
			text.focus();
		} finally {
			saving = false;
		}
	};

	cancel.addEventListener('click', close);
	dialog.addEventListener('keydown', (event) => {
		event.stopPropagation();
	});
	dialog.addEventListener('cancel', (event) => {
		event.preventDefault();
		if (!saving) {
			close();
		}
	});
	form.addEventListener('submit', async (event) => {
		event.preventDefault();
		if (fields.disabled) {
			return;
		}
		const tag = text.value.trim();
		if (!tag) {
			feedback.textContent = 'Enter a tag or use Remove.';
			text.focus();
			return;
		}
		const color = TAG_COLORS.find((value) => value === select.value);
		if (!color) {
			feedback.textContent = 'Choose a tag colour.';
			select.focus();
			return;
		}
		await persist(() => upsertUserTag({ username, tag, color }));
	});
	remove.addEventListener('click', async () => {
		await persist(() => removeUserTag(username));
	});

	editors.set(doc, { dialog, trigger, close });
	doc.body.append(dialog);
	dialog.showModal();

	try {
		const currentTag = (await readUserTags()).get(username);
		if (!dialog.isConnected) {
			return;
		}
		text.value = currentTag?.tag ?? '';
		select.value = currentTag?.color ?? 'theme';
		remove.disabled = !currentTag;
		fields.disabled = false;
		feedback.textContent = '';
		text.focus();
	} catch {
		feedback.textContent = 'Could not read saved user tags.';
	}
};

export const createTagEditorTrigger = (doc: Document, username: string): HTMLButtonElement => {
	const button = createButton(doc, 'Edit tag');
	button.className = 'oj-tag-edit';
	button.addEventListener('click', async () => {
		await showTagEditor(doc, username, button);
	});
	return button;
};
