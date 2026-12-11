import test from 'node:test';
import assert from 'node:assert/strict';
import { accountLoginPath, accountLogoutPath } from '../site/assets/account-context.js';

test('login returns to the current page with its language and fragment', () => {
  const root = 'http://localhost:8080/base-agent-additional-server/scriptahubAgent/3002/';
  const page = new URL('librarian/index.html?lang=ro#request=dacians', root);
  const login = new URL(accountLoginPath(root, page), root);
  assert.equal(login.pathname, '/auth/login');
  assert.equal(login.searchParams.get('returnTo'), page.pathname + page.search + page.hash);
  const dedicated = new URL(accountLoginPath('https://books.example/', 'https://books.example/index.html'), 'https://books.example');
  assert.equal(dedicated.searchParams.has('agent'), false);
  assert.throws(() => accountLoginPath(root, 'https://other.example/'), /must belong/);
});

test('logout separates the public return from the cancel destination', () => {
  for (const origin of ['https://library.example', 'http://192.0.2.1:8093']) {
    const root = `${origin}/base-agent-additional-server/library/3210/`;
    const page = root + 'account/index.html?lang=ro';
    const logout = new URL(accountLogoutPath(root, page), origin);
    assert.equal(logout.pathname, '/auth/logout');
    assert.equal(logout.searchParams.get('returnTo'), '/base-agent-additional-server/library/3210/?lang=ro');
    assert.equal(logout.searchParams.get('cancelTo'), '/base-agent-additional-server/library/3210/account/index.html?lang=ro');
    assert.equal(logout.origin, origin);
  }
});

test('agent-port mounts send no agent selector, so a host bound to another agent accepts them', () => {
  // explorer-qa.axiologic.dev is bound to `explorer` and serves ScriptaHub under its port mount;
  // the Router answers 400 auth_route_context_mismatch to `agent=scriptahubAgent` there.
  const root = 'https://explorer-qa.axiologic.dev/base-agent-additional-server/scriptahubAgent/3002/';
  const page = root + 'account/index.html?lang=en';
  for (const path of [accountLoginPath(root, page), accountLogoutPath(root, page)]) {
    const route = new URL(path, root);
    assert.equal(route.searchParams.has('agent'), false, path);
    assert.deepEqual([...route.searchParams.keys()].filter(key => !['returnTo', 'cancelTo'].includes(key)), [], path);
  }
});

test('dedicated hosts and custom prefixes do not invent an agent selector or foreign redirect', () => {
  const logout = new URL(accountLogoutPath('https://books.example/library/', 'https://books.example/library/account/?lang=en'), 'https://books.example');
  assert.equal(logout.searchParams.has('agent'), false);
  assert.equal(logout.searchParams.get('returnTo'), '/library/?lang=en');
  assert.throws(() => accountLogoutPath('https://books.example/library/', 'https://evil.example/library/account/'), /must belong/);
  assert.throws(() => accountLogoutPath('https://books.example/library/', 'https://books.example/other/'), /must belong/);
  assert.throws(() => accountLogoutPath('javascript:alert(1)', 'https://books.example/'), /must belong/);
});
