import { getDarkModePreference } from '@/utils/dark-mode.ts';
import { bindUserTagsTransfer } from './transfer.ts';
import './style.css';

bindUserTagsTransfer(document);
try {
	document.documentElement.style.colorScheme = await getDarkModePreference();
} catch {
	document.documentElement.style.colorScheme = 'light dark';
}
