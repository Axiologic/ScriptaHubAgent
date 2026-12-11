function accountRoute(action, applicationRoot, currentPage) {
  const root = new URL(applicationRoot), current = new URL(currentPage);
  if (!['http:', 'https:'].includes(root.protocol) || root.username || root.password
    || current.origin !== root.origin || !root.pathname.endsWith('/') || !current.pathname.startsWith(root.pathname)) {
    throw new Error('The account return destination must belong to this application.');
  }
  // No `agent` selector: ScriptaHub signs in through the Router's SSO session,
  // which is the same for every agent on a host. A host bound to another agent
  // (an Explorer host serving this agent's port mount) refuses a different
  // selector with auth_route_context_mismatch.
  const route = new URL('/auth/' + action, root);
  return { root, current, route };
}

export function accountLoginPath(applicationRoot, currentPage) {
  const { current, route } = accountRoute('login', applicationRoot, currentPage);
  route.searchParams.set('returnTo', current.pathname + current.search + current.hash);
  return route.pathname + route.search;
}

export function accountLogoutPath(applicationRoot, currentPage) {
  const { root, current, route } = accountRoute('logout', applicationRoot, currentPage);
  const home = new URL(root.pathname, root.origin);
  const language = current.searchParams.get('lang');
  if (language) home.searchParams.set('lang', language);
  route.searchParams.set('returnTo', home.pathname + home.search);
  route.searchParams.set('cancelTo', current.pathname + current.search + current.hash);
  return route.pathname + route.search;
}
