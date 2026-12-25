import { i18n } from './languages.js';
import { accountLabels, loginLabels } from './locales/common.js';
import { providerMessages } from './locales/provider.js';
import { dashboardText } from '../dashboard-copy.js';

const translate = i18n.dictionary(providerMessages);
const frames = new WeakMap();

// The embedded provider emits English sentences, without message IDs.
export function providerText(language, key) {
  if (language === 'en') return key;
  if (key === 'My Account') return accountLabels[language];
  if (key === 'Sign in') return loginLabels[language][0];
  if (key === 'Sign out') return loginLabels[language][1];
  const t = (id, values) => translate(language, id, values);
  const length = key.match(/^Use at (least|most) (\d+) characters\.$/);
  if (length) return t('Use at ' + length[1] + ' {count} characters.', {count:length[2]});
  const passkeys = key.match(/^(\d+) passkeys? configured\.$/);
  if (passkeys) return t('Configured passkeys: {count}', {count:passkeys[1]});
  const attempts = key.match(/^That code did not match\. (\d+) attempts? left\.$/);
  if (attempts) return t('That code did not match.') + ' ' + t('Remaining attempts: {count}', {count:attempts[1]});
  const wait = key.match(/^Too many attempts\. Wait (\d+) s and try again\.$/);
  if (wait) return t('Too many attempts.') + ' ' + t('Try again in {count} s.', {count:wait[1]});
  if (key === 'Too many attempts. Wait and try again.') return t('Too many attempts.') + ' ' + t('Wait and try again.');
  const contact = key.match(/^This account has no verified sign-in email\. Its contact address (.+) is not verified and cannot be used to sign in\.$/);
  if (contact) return t('The address {email} is unverified and cannot be used to sign in.', {email:contact[1]});
  const email = key.match(/^(?:We sent a code to (\S+)\.|We tried to send a code to (\S+)\. If it does not arrive, request a new one\.|(\S+) is now your verified sign-in email\.)$/);
  if (email) {
    const address = email[1] || email[2] || email[3];
    return t(key.replace(address, '{email}'), {email:address});
  }
  const value = t(key);
  return value === key ? dashboardText(language, key) : value;
}

// Only the same-origin account page is passed here. Keep form inputs, profile
// values, setup codes and arbitrary provider content outside the translation scope.
export function localizeProvider(doc, language) {
  const shell = doc.querySelector('.account-shell');
  if (!shell) return;
  let frame = frames.get(shell);
  if (!frame) {
    const originals = new WeakMap();
    function update() {
      const t = key => providerText(frame.language, key);
      for (const control of shell.querySelectorAll('h1,h2,h3,label,button,option,legend,summary,.optional,.detail-label,.card-description,.page-heading-copy p,.account-sign-out,#account-login,#account-status,#account-methods,#account-enrollment p')) {
        for (const node of control.childNodes) {
          if (node.nodeType !== 3 || !node.data.trim()) continue;
          const previous = originals.get(node);
          const source = previous?.result === node.data ? previous.source : node.data;
          const key = source.trim();
          const text = control.id === 'account-methods' ? key.split(' · ').map(t).join(' · ') : t(key);
          const result = source.replace(key, () => text);
          originals.set(node, {source, result});
          if (node.data !== result) node.data = result;
        }
      }
    }
    frame = {update};
    frames.set(shell, frame);
    new MutationObserver(update).observe(shell, {subtree:true, childList:true, characterData:true});
  }
  if (frame.language !== language) {
    frame.language = language;
    doc.documentElement.lang = language;
    frame.update();
  }
}
