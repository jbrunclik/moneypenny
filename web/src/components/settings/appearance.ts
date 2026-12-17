import { settings } from '../../api/settings';
import { useStore } from '../../state/store';
import { createElement } from '../../utils/dom';
import { CHECK_ICON, THEME_PICTURE, createIconElement } from '../../utils/icons';
import { chatName } from '../../utils/conversation-title';
import {
  areChatTitlesHidden,
  setChatTitlesHidden,
  isSidebarPreviewsEnabled,
  setSidebarPreviewsEnabled,
  getSwipeQuickAction,
  setSwipeQuickAction,
  getTextSize,
  setTextSize,
  TEXT_SIZES,
  type TextSize,
} from '../../utils/preferences';
import { type ColorScheme, getStoredColorScheme, saveColorScheme, applyColorScheme } from '../../utils/theme';
import { updateChatHeaderTitle } from '../ChatHeader';
import { choiceRow, selectInput, switchRow } from '../form-parts';
import { renderConversationsList } from '../Sidebar';
import { toast } from '../Toast';
import { log, settingsGroup } from './shared';

/** Reply languages: the stored value (English name), then how it is shown. */
const LANGUAGE_OPTIONS = [
  ['', 'Automatic'],
  ['Czech', 'Čeština'],
  ['English', 'English'],
  ['German', 'Deutsch'],
  ['Slovak', 'Slovenčina'],
  ['Polish', 'Polski'],
  ['Spanish', 'Español'],
  ['French', 'Français'],
  ['Italian', 'Italiano'],
] as const;

const TEXT_SIZE_LABELS: Record<TextSize, string> = { default: 'Default', large: 'Large', larger: 'Larger' };

const THEMES: readonly [ColorScheme, string][] = [
  ['light', 'Light'],
  ['dark', 'Dark'],
  ['system', 'System'],
];

/** A theme as a small picture of a chat; System shows half of each. */
function themeSample(scheme: ColorScheme, label: string): HTMLButtonElement {
  const picture = (kind: string): HTMLElement => createIconElement(`theme-picture ${kind}`, THEME_PICTURE);
  return createElement(
    'button',
    {
      type: 'button',
      class: 'theme-sample',
      'data-color-scheme': scheme,
      'aria-pressed': String(scheme === getStoredColorScheme()),
    },
    [
      createElement('span', { class: 'theme-art', 'aria-hidden': 'true' }, [
        scheme !== 'dark' && picture('theme-picture-light'),
        scheme !== 'light' && picture(scheme === 'system' ? 'theme-picture-dark theme-picture-half' : 'theme-picture-dark'),
      ]),
      createElement('span', { class: 'theme-label' }, [label, createIconElement('theme-check', CHECK_ICON)]),
    ]
  );
}

function themePicker(): HTMLElement {
  const picker = createElement(
    'div',
    { class: 'theme-samples', role: 'group', 'aria-label': 'Theme' },
    THEMES.map(([scheme, label]) => themeSample(scheme, label))
  );
  picker.addEventListener('click', (e) => {
    const sample = (e.target as HTMLElement).closest<HTMLElement>('.theme-sample');
    const scheme = THEMES.find(([key]) => key === sample?.dataset.colorScheme)?.[0];
    if (!scheme || scheme === getStoredColorScheme()) return;
    saveColorScheme(scheme);
    applyColorScheme(scheme);
    for (const other of picker.querySelectorAll('.theme-sample')) {
      other.setAttribute('aria-pressed', String(other === sample));
    }
  });
  return picker;
}

function textSizeRow(): HTMLElement {
  const select = selectInput({ id: 'text-size' }, TEXT_SIZES.map((size) => [size, TEXT_SIZE_LABELS[size]]), getTextSize());
  select.addEventListener('change', () => {
    const size = TEXT_SIZES.find((s) => s === select.value) ?? 'default';
    setTextSize(size);
    log.info('Text size changed', { size });
  });
  return choiceRow('Text size', 'On this device only', select);
}

/** Saved at once; '' lets the reply follow the language of the question. */
function languageRow(): HTMLElement {
  const saved = (): string => useStore.getState().userSettings?.preferred_language || '';
  const select = selectInput({ id: 'preferred-language' }, LANGUAGE_OPTIONS, saved());
  select.addEventListener('change', () => {
    const value = select.value;
    settings
      .update({ preferred_language: value })
      .then(() => useStore.getState().patchUserSettings({ preferred_language: value }))
      .catch((error: unknown) => {
        log.error('Failed to update preferred language', { error });
        toast.error('Couldn’t save the language. Try again.');
        select.value = saved();
      });
  });
  return choiceRow('Reply language', 'For new replies, agents included', select);
}

function historySwitches(): HTMLElement[] {
  const previews = switchRow(
    'sidebar-previews-enabled',
    isSidebarPreviewsEnabled(),
    'Show message previews',
    'Include the latest message in the sidebar.'
  );
  previews.input.addEventListener('change', () => {
    setSidebarPreviewsEnabled(previews.input.checked);
    renderConversationsList();
  });
  const titles = switchRow(
    'chat-titles-hidden',
    areChatTitlesHidden(),
    'Hide chat titles',
    'Generic names in the sidebar and header, for a screen others can see.'
  );
  const previewsHint = previews.element.querySelector('.field-hint');
  const showPreviewState = (): void => {
    previews.input.disabled = areChatTitlesHidden();
    if (previewsHint) {
      previewsHint.textContent = areChatTitlesHidden()
        ? 'Previews are hidden while chat titles are hidden.'
        : 'Include the latest message in the sidebar.';
    }
  };
  showPreviewState();
  titles.input.addEventListener('change', () => {
    setChatTitlesHidden(titles.input.checked);
    showPreviewState();
    renderConversationsList();
    // The chat behind the settings
    const open = useStore.getState().currentConversation;
    if (open && !open.is_agent) updateChatHeaderTitle(chatName(open));
  });
  const swipe = switchRow(
    'swipe-quick-delete',
    getSwipeQuickAction() === 'delete',
    'Swipe to move to Trash',
    'Instead of to the Archive.'
  );
  swipe.input.addEventListener('change', () => {
    setSwipeQuickAction(swipe.input.checked ? 'delete' : 'archive');
    renderConversationsList();
  });
  return [titles.element, previews.element, swipe.element];
}

export function renderAppearanceSection(): HTMLElement[] {
  return [
    settingsGroup('Theme', [themePicker(), textSizeRow(), languageRow()]),
    settingsGroup('Chat history', historySwitches()),
  ];
}
