import { i18n } from './i18n/languages.js';
import { activityText, localizedNotice } from './activity-text.js';
import { createNotificationClient } from '/base-agent-additional-server/notificationAgent/3019/client.js';

const controllers = new WeakMap();
const node = (tag, text, className) => {
  const element = document.createElement(tag);
  if (text) element.textContent = text;
  if (className) element.className = className;
  return element;
};

function mount(menu, root, language) {
  const worker = () => 'notification-worker.js?lang=' + encodeURIComponent(language);
  const client = createNotificationClient({ root });
  async function syncPushLanguage() {
    if (!client.canPush()) return;
    try {
      const current = await navigator.serviceWorker.getRegistration(root.href);
      const active = current?.installing || current?.waiting || current?.active;
      if (current?.scope !== root.href || !active) return;
      const script = new URL(active.scriptURL);
      const desired = new URL(worker(), root);
      if (script.pathname === desired.pathname && script.href !== desired.href) {
        await navigator.serviceWorker.register(desired, { scope: root.href });
      }
    } catch { /* Notification preferences remain usable if an update fails. */ }
  }
  void syncPushLanguage();
  const wrapper = node('div', '', 'header-activity');
  const t = key => activityText(language, key);
  const bell = node('button','','header-home site-icon-button');
  bell.type = 'button';
  bell.setAttribute('aria-expanded','false');
  bell.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9m-8 12a2 2 0 0 0 4 0"/></svg>';
  const badge = node('span','','header-activity-count');
  badge.setAttribute('aria-hidden','true');
  badge.hidden = true;
  bell.append(badge);
  const panel = node('section','','header-account-options header-activity-panel');
  panel.id = 'header-activity-' + (document.querySelectorAll('.header-activity-panel').length + 1);
  bell.setAttribute('aria-controls',panel.id);
  panel.hidden = true;
  const title = node('h2');
  const header = node('div','','header-activity-heading');
  const mark = node('button','','button button-quiet button-no-icon');
  mark.type = 'button'; mark.hidden = true;
  const list = node('div','','header-activity-list');
  const status = node('p','','workflow-status');
  status.setAttribute('role','status');
  const push = node('button','','button button-quiet button-no-icon');
  push.type = 'button'; push.hidden = true;
  header.append(title,mark);
  panel.append(header,list,status,push);
  wrapper.append(bell,panel);
  menu.before(wrapper);
  let attached = true, unread = 0, subscribed = false, pushPending = false, revision = 0, deviceRevision = 0;
  let visit;
  function paint() {
    const heading = t("Notifications");
    title.textContent = heading;
    mark.textContent = t("Mark all as read");
    mark.hidden = unread === 0;
    bell.title = heading;
    bell.setAttribute('aria-label', unread ? heading + ' (' + unread + ')' : heading);
    panel.setAttribute('aria-label',heading);
    badge.textContent = unread > 99 ? '99+' : String(unread);
    badge.hidden = !unread;
    push.textContent = subscribed ? t("Disable alerts on this browser") : t("Enable alerts on this browser");
  }
  async function refresh() {
    const requested = ++revision;
    const opened = !panel.hidden;
    try {
      const target = document.documentElement.dataset.notificationTarget;
      if (!target) visit = undefined;
      else if (!document.hidden && visit?.target !== target) {
        const current = { target };
        visit = current;
        current.read = client.readTarget(target).catch(() => {
          if (visit === current) visit = undefined;
        });
      }
      await visit?.read;
      if (!attached || requested !== revision) return;
      const feed = await (opened ? client.list() : client.summary());
      if (!attached || requested !== revision) return;
      unread = feed.unread;
      paint();
      if (!opened || panel.hidden) return;
      list.replaceChildren();
      status.textContent = '';
      for (const notice of feed.items.filter(item => !item.seen)) {
        const item = localizedNotice(notice, language);
        const href = client.localLink(item.href);
        if (!href) continue;
        const entry = node('a','','account-menu-link header-activity-entry');
        entry.href = href;
        entry.dataset.unread = '';
        entry.title = [item.title, item.message !== item.title && item.message].filter(Boolean).join('\n');
        entry.append(node('strong',item.title));
        if (item.message !== item.title) entry.append(node('span',item.message));
        const created = i18n.date(language, item.created, {dateStyle:'short',timeStyle:'medium'});
        if (created) entry.append(node('small', created));
        const open = event => {
          if (event.defaultPrevented || (event.type === 'auxclick' ? event.button !== 1 : event.button !== 0)) return;
          const sameTab = event.type === 'click' && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
          if (sameTab) event.preventDefault();
          revision++;
          const reading = client.read(item.id);
          const remove = () => {
            entry.remove();
            if (!list.childElementCount) list.append(node('p',t("No updates yet.")));
            unread = Math.max(0, unread - 1);
            paint();
          };
          if (sameTab) {
            remove();
            void reading.catch(() => {}).finally(() => location.assign(href));
          } else {
            // Preserve the browser's new-tab navigation before changing the link's DOM.
            void reading.then(() => refresh()).catch(() => { status.textContent = t("Notifications are temporarily unavailable."); });
          }
        };
        entry.addEventListener('click', open);
        entry.addEventListener('auxclick', open);
        list.append(entry);
      }
      if (!list.childElementCount) list.append(node('p',t("No updates yet.")));
    } catch { if (attached && requested === revision && !panel.hidden) status.textContent = t("Notifications are temporarily unavailable."); }
  }
  async function refreshDevice() {
    const requested = ++deviceRevision;
    push.hidden = true;
    if (!client.canPush()) return;
    try {
      const enabled = await client.deviceStatus();
      if (!attached || requested !== deviceRevision) return;
      subscribed = enabled;
      paint();
      push.hidden = false;
    } catch { /* Leave the action hidden until the browser's state is known. */ }
  }
  function toggle(open) {
    panel.hidden = !open;
    bell.setAttribute('aria-expanded',String(open));
    if (open) { void refresh(); void refreshDevice(); }
  }
  bell.onclick = () => toggle(panel.hidden);
  mark.onclick = async () => {
    mark.disabled = true;
    try { await client.read(); await refresh(); }
    catch { status.textContent = t("Notifications are temporarily unavailable."); }
    finally { mark.disabled = false; }
  };
  push.onclick = async () => {
    if (pushPending) return;
    pushPending = push.disabled = true;
    try {
      await (subscribed ? client.disable() : createNotificationClient({ root, worker: worker() }).enable());
      await refreshDevice();
      status.textContent = '';
    } catch { status.textContent = t("Browser alerts could not be changed. Check this site’s permissions."); }
    finally { pushPending = push.disabled = false; }
  };
  const events = new AbortController();
  const options = {signal:events.signal};
  document.addEventListener('click', event => { if (!wrapper.contains(event.target) && !panel.hidden) toggle(false); },options);
  document.addEventListener('keydown', event => { if (event.key === 'Escape' && !panel.hidden) { toggle(false); bell.focus(); } },options);
  window.addEventListener('focus', refresh,options);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void refresh(); },options);
  document.addEventListener('scriptahub:notification-target', refresh,options);
  const logout = menu.querySelector('[data-header-logout]');
  logout?.addEventListener('click', event => {
    if (!client.canPush() || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    void Promise.race([client.disable(), new Promise(resolve => setTimeout(resolve,1500))])
      .catch(() => {}).finally(() => location.assign(logout.href));
  },options);
  const timer = setInterval(() => { if (!document.hidden) void refresh(); },60_000);
  paint();
  void refresh();
  return {
    localize(value) {
      if (language === value) return;
      language = value;
      paint();
      void syncPushLanguage();
      if (!panel.hidden) void refresh();
    },
    close() { attached=false; events.abort(); clearInterval(timer); wrapper.remove(); },
  };
}

export function syncActivityMenu(menu, { root, language, signedIn }) {
  const current = controllers.get(menu);
  if (!signedIn) { current?.close(); controllers.delete(menu); }
  else if (current) current.localize(language);
  else controllers.set(menu,mount(menu,root,language));
}
