import { i18n, selectedLanguage } from './languages.js';
import { playerMessages } from './locales/player.js';

const translate = i18n.dictionary(playerMessages);
export function localizePlayer(language = selectedLanguage()) {
  const Player = customElements.get('shf-player');
  if (!Player) return;
  Player.translate = key => translate(language, key);
  for (const player of document.querySelectorAll('shf-player')) player.localize();
  const open = document.querySelector('[data-open-film]');
  if (open) open.setAttribute('aria-label', Player.translate('Open film'));
}
