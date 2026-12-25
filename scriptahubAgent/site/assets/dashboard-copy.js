import { dashboardMessages } from './i18n/locales/dashboard.js';
import { languages as dashboardLanguages, i18n, currentLanguage as accountLanguage } from './i18n/languages.js';
export { dashboardMessages };
export { dashboardLanguages };
export const contributionFieldLabels = {
  instructions:'Instructions', prompt:'Instructions', description:'Description',
  titles:'Title', title:'Title', target:'Target language', format:'Format', note:'Notes',
  request:'Request', expectations:'Expectations', audience:'Audience', purpose:'Purpose',
  scope:'Scope', structure:'Structure', viewpoints:'Viewpoints to include', qualityCriteria:'Quality criteria',
  sourceEdition:'Source edition', coverStyle:'Cover style', coverPalette:'Cover colors',
  coverComposition:'Cover composition', coverDescription:'Cover description',
};
const translate = i18n.dictionary(dashboardMessages);
export function dashboardText(language, key, values = {}) {
  // Existing requests and backend responses can still carry the old wording.
  let messageKey = key;
  if (key === 'Insufficient points.') messageKey = 'Insufficient credits.';
  if (key === 'The points cost has changed. Review it before continuing.') messageKey = 'The credit cost has changed. Review it before continuing.';
  return translate(language, messageKey, values);
}

export { accountLanguage };
export const accountText = (key, values) => dashboardText(accountLanguage(), key, values);
