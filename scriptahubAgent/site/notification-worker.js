importScripts('/base-agent-additional-server/notificationAgent/3019/push-worker.js');
const language = new URL(self.location.href).searchParams.get('lang') || self.navigator.language.split('-')[0];
importScripts('./assets/i18n/locales/push.js');
self.installNotificationWorker({
  title: 'ScriptaHub',
  text: self.scriptaPushMessages[language] || self.scriptaPushMessages.en,
  destination: 'account/dashboard.html?tab=books',
  icon: 'assets/librarian-icon.svg',
});
