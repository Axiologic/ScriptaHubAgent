importScripts('/base-agent-additional-server/notificationAgent/3019/push-worker.js');
self.installNotificationWorker({
  title: 'ScriptaHub',
  text: 'Open ScriptaHub to check your updates.',
  destination: 'account/dashboard.html?tab=books',
  icon: 'assets/librarian-icon.svg',
});
