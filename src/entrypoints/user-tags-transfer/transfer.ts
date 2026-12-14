import { mergeUserTags, readUserTags } from '@/utils/user-tags.ts';
import {
	exportUserTagsCsv,
	MAX_USER_TAG_CSV_CHARS,
	parseUserTagsCsv,
	userTagsFilename,
} from '@/utils/user-tags-csv.ts';

const MAX_UTF8_BYTES = MAX_USER_TAG_CSV_CHARS * 3 + 3;
const TOO_LARGE = 'The CSV exceeds Harmonic’s import limit.';
const DOWNLOAD_REVOKE_MS = 1000;

const counted = (count: number, singular: string, plural = `${singular}s`): string =>
	`${count} ${count === 1 ? singular : plural}`;

const readCsvFile = async (file: File): Promise<string> => {
	if (file.size > MAX_UTF8_BYTES) {
		throw new Error(TOO_LARGE);
	}
	try {
		const bytes = await file.arrayBuffer();
		// Keep the BOM for the decoded limit check. The parser strips it before reading records.
		return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
	} catch (cause) {
		throw new Error('Could not read the CSV as UTF-8.', { cause });
	}
};

const setupImport = (
	fileInput: HTMLInputElement,
	actions: HTMLElement,
	confirm: HTMLButtonElement,
	cancel: HTMLButtonElement,
	status: HTMLElement
) => {
	let preview: ReturnType<typeof parseUserTagsCsv> | undefined;
	let selection = 0;

	fileInput.addEventListener('change', async () => {
		selection += 1;
		const current = selection;
		preview = undefined;
		actions.hidden = true;
		const file = fileInput.files?.[0];
		status.textContent = file ? 'Reading CSV…' : '';
		if (!file) {
			return;
		}

		try {
			const parsed = parseUserTagsCsv(await readCsvFile(file));
			const existing = await readUserTags();
			if (current !== selection) {
				return;
			}
			const overwrites = parsed.tags.filter(({ username }) => existing.has(username)).length;
			const additions = parsed.tags.length - overwrites;
			status.textContent = `${counted(additions, 'addition')} · ${counted(overwrites, 'overwrite')} · ${counted(parsed.duplicates, 'duplicate')} · ${counted(parsed.skipped, 'skipped row')}`;
			preview = parsed;
			actions.hidden = false;
		} catch (error) {
			if (current === selection) {
				status.textContent =
					error instanceof Error ? error.message : 'Could not read the CSV.';
			}
		}
	});

	cancel.addEventListener('click', () => {
		selection += 1;
		preview = undefined;
		fileInput.value = '';
		actions.hidden = true;
		status.textContent = 'Import cancelled.';
		fileInput.focus();
	});

	confirm.addEventListener('click', async () => {
		if (!preview || confirm.disabled) {
			return;
		}
		const { tags } = preview;
		fileInput.disabled = true;
		confirm.disabled = true;
		cancel.disabled = true;
		status.textContent = 'Importing tags…';
		try {
			await mergeUserTags(tags);
			preview = undefined;
			actions.hidden = true;
			fileInput.value = '';
			status.textContent = `Imported ${counted(tags.length, 'user tag')}.`;
		} catch (error) {
			status.textContent =
				error instanceof Error ? error.message : 'Could not import user tags.';
		} finally {
			fileInput.disabled = false;
			confirm.disabled = false;
			cancel.disabled = false;
			if (actions.hidden) {
				fileInput.focus();
			} else {
				confirm.focus();
			}
		}
	});
};

const setupExport = (doc: Document, button: HTMLButtonElement, status: HTMLElement) => {
	button.addEventListener('click', async () => {
		button.disabled = true;
		try {
			const tags = await readUserTags();
			const csv = exportUserTagsCsv(tags.values());
			const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
			const link = doc.createElement('a');
			link.href = url;
			link.download = userTagsFilename(new Date());
			try {
				doc.body.append(link);
				link.click();
			} finally {
				link.remove();
				doc.defaultView?.setTimeout(() => URL.revokeObjectURL(url), DOWNLOAD_REVOKE_MS);
			}
			status.textContent =
				csv.length > MAX_USER_TAG_CSV_CHARS
					? `Download requested. ${TOO_LARGE}`
					: 'Download requested.';
		} catch (error) {
			status.textContent =
				error instanceof Error ? error.message : 'Could not export user tags.';
		} finally {
			button.disabled = false;
		}
	});
};

export const bindUserTagsTransfer = (doc: Document): void => {
	const fileInput = doc.querySelector<HTMLInputElement>('#tags-file');
	const actions = doc.querySelector<HTMLElement>('#import-actions');
	const confirm = doc.querySelector<HTMLButtonElement>('#confirm-import');
	const cancel = doc.querySelector<HTMLButtonElement>('#cancel-import');
	const importStatus = doc.querySelector<HTMLElement>('#import-status');
	const exportButton = doc.querySelector<HTMLButtonElement>('#export-tags');
	const exportStatus = doc.querySelector<HTMLElement>('#export-status');
	if (
		!(fileInput && actions && confirm && cancel && importStatus && exportButton && exportStatus)
	) {
		throw new Error('User tag transfer controls are missing.');
	}
	setupImport(fileInput, actions, confirm, cancel, importStatus);
	setupExport(doc, exportButton, exportStatus);
};
