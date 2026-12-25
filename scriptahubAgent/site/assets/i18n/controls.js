import { i18n } from './languages.js';
import { controls } from './locales/controls.js';

export const controlText = i18n.dictionary(controls);
const themes = { light:'Light Green', orange:'Light Orange', nord:'Light Linen', dark:'Dark Green', 'dark-orange':'Dark Orange' };
const order = Object.keys(themes);
export const nextTheme = current => order[(order.indexOf(current) + 1) % order.length];

export function themeTitle(language, current) {
  const next = controlText(language, themes[nextTheme(current)]);
  return controlText(language, themes[current]) + ' · ' + controlText(language, 'Switch to {theme}', {theme:next});
}
