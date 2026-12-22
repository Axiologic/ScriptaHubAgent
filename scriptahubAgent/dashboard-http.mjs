import fs from 'node:fs/promises';
import { loadPointsPolicy, savePointsPolicy } from './points-policy.mjs';
import { describePointsLedger } from './points-ledger.mjs';
import path from 'node:path';
import crypto from 'node:crypto';
import { decideHold, decideQuarantine, previewQuarantine, quarantineOverview } from './submission-quarantine.mjs';
import { readBody } from './submissions.mjs';
import { verifyRecord } from './record-integrity.mjs';
import { publishedEditionReaders } from './edition-recheck.mjs';
import { loadSourceConfig, saveSourceConfig } from './settings.mjs';

function userAdminError(res, status, code) {
  res.writeHead(status, {'content-type':'application/json','cache-control':'no-store'});
  res.end(JSON.stringify({code}));
}

function userAdminUpstreamError(res, operation, error) {
  const status = error.data?.statusCode ?? error.data?.status ?? error.status ?? error.statusCode;
  const code = error.data?.code ?? error.code;
  let failure;
  if (status === 429) failure = [429,'try_later'];
  else if (code === 'PLOINKY_AGENT_MCP_TIMEOUT' || status === 504) failure = [504,'account_service_timeout'];
  else if ([401,403].includes(status) || ['admin_required','authentication_required','delegation_required','forbidden','AGENT_POLICY_DENIED','ADMIN_REQUIRED'].includes(code)
    || /delegation (?:tool not allowed|expired|target mismatch|source mismatch)/i.test(error.message ?? '')) {
    failure = [403,'account_service_access'];
  } else if (status === 400 || code === -32602) failure = [502,'account_service_rejected'];
  else failure = [503,'account_service_unavailable'];
  console.error('ScriptaHub user administration:', operation, failure[1], Number.isInteger(status) ? status : '');
  userAdminError(res,...failure);
}

function invitationSiteUrl(headers, publicMount) {
  // Ploinky strips client forwarding headers and replaces them with the resolved route.
  const { 'x-forwarded-host': host, 'x-forwarded-proto': scheme, 'x-forwarded-prefix': prefix } = headers;
  if (prefix !== publicMount || typeof host !== 'string'
    || !/^(?:[a-z0-9.-]+|\[[a-f0-9:]+\])(?::\d+)?$/i.test(host)
    || !['http', 'https'].includes(scheme)) return;
  let origin;
  try { origin = new URL(`${scheme}://${host}`); } catch { return; }
  if (scheme === 'http' && !['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname)) return;
  return new URL(`${publicMount}/`, origin).href;
}

export async function handleDashboard({ req, res, url, pathname, verifyUser, getStore, catalogue, pointsPolicy, dataDir, configPath, refreshCatalogue, rememberMember, isBetaVersion, publicMount = '' }) {
  const sourceSettings = pathname === '/api/dashboard/settings/sources';
  const sourceSync = pathname === '/api/dashboard/settings/sources/sync';
  const body = req.method === 'POST' ? await readBody(req, sourceSettings ? 512 * 1024 : 32768) : Buffer.alloc(0);
  const user = await verifyUser(req, url, body);
  if (!user) { res.writeHead(401); res.end(); return; }
  let result;
  if (sourceSettings || sourceSync) {
    if (!user.roles?.includes('admin')) throw Object.assign(new Error('Admin access is required'),{status:403});
    if (sourceSync) {
      if (req.method !== 'POST') { res.writeHead(405,{'allow':'POST'}); res.end(); return; }
      if (!refreshCatalogue) throw Object.assign(new Error('Catalogue refresh is unavailable.'),{status:503});
      result = await refreshCatalogue();
    } else if (req.method === 'GET') {
      const {repositories} = await loadSourceConfig({configPath,dataDir});
      result = {settings:{repositories}};
    } else if (req.method === 'POST') {
      const {repositories} = JSON.parse(body.toString());
      result = await saveSourceConfig({schemaVersion:1,repositories},{dataDir});
      if (refreshCatalogue) {
        try { result.refresh = await refreshCatalogue({settingsSaved:true}); }
        catch { result.refresh = {failed:true}; }
      }
    } else { res.writeHead(405,{'allow':'GET, POST'}); res.end(); return; }
    res.writeHead(200,{'content-type':'application/json','cache-control':'private, no-store'});
    res.end(JSON.stringify(result));
    return;
  }
  if (pathname === '/api/dashboard/points/policy') {
    if (!user.roles?.includes('admin')) {res.writeHead(403);res.end();return;}
    if (req.method === 'GET') result = {points:await loadPointsPolicy(dataDir)};
    else if (req.method === 'POST') result = {points:await savePointsPolicy(dataDir,JSON.parse(body.toString()))};
    else {res.writeHead(405,{'allow':'GET, POST'});res.end();return;}
    res.writeHead(200,{'content-type':'application/json','cache-control':'private, no-store'});
    res.end(JSON.stringify(result));return;
  }
  if (isBetaVersion && ['/api/dashboard/points/offer', '/api/dashboard/points/offer-settings', '/api/dashboard/points/checkout', '/api/dashboard/points/checkout-status'].includes(pathname)) {
    res.writeHead(404, {'cache-control':'no-store'}); res.end(); return;
  }
  const policy = await pointsPolicy();
  const usesCredits = req.method === 'POST' && ['/api/dashboard/editions','/api/dashboard/retry'].includes(pathname);
  await rememberMember(user, policy, {waitForCredits:usesCredits});
  const store = getStore();
  if (pathname === '/api/dashboard/points' || pathname.startsWith('/api/dashboard/points/')) {
    if (!user.userAgentCall) throw Object.assign(new Error('Points service is unavailable.'), {status:503});
    const member = user.id.slice(5);
    const admin = user.roles?.includes('admin');
    if (!admin && ['/api/dashboard/points/users','/api/dashboard/points/grant','/api/dashboard/points/offer-settings'].includes(pathname)) { res.writeHead(403); res.end(); return; }
    if (pathname === '/api/dashboard/points' && req.method === 'GET') {
      const userId = admin && url.searchParams.get('userId') || member;
      const start = Number(url.searchParams.get('start') || 0);
      if (!Number.isSafeInteger(start) || start < 0) throw new Error('Invalid history page.');
      const balance = await user.userAgentCall('userpersisto_credits_balance',{userId,includeExpiring:true});
      const ledger = await user.userAgentCall('userpersisto_credits_ledger',{userId,start,pageSize:25});
      result = {balance,ledger:describePointsLedger(store,ledger,'user:'+userId,catalogue(),url.searchParams.get('lang') || 'en'),admin};
    } else if (pathname === '/api/dashboard/points/offer' && req.method === 'GET') {
      result = await user.userAgentCall('userpersisto_billing_credits_offer',{});
    } else if (pathname === '/api/dashboard/points/offer-settings' && req.method === 'GET' && admin) {
      result = await user.userAgentCall('userpersisto_billing_credit_price_get',{});
    } else if (pathname === '/api/dashboard/points/offer-settings' && req.method === 'POST' && admin) {
      const input = JSON.parse(body.toString());
      if (!input || Object.keys(input).some(key=>!['unitAmountMinor','currency'].includes(key))
        || !Number.isSafeInteger(input.unitAmountMinor) || input.unitAmountMinor < 1 || input.unitAmountMinor > 99999999
        || typeof input.currency !== 'string' || !/^[A-Za-z]{3}$/.test(input.currency)) throw new Error('Invalid points pricing.');
      result = await user.userAgentCall('userpersisto_billing_credit_price_set',{
        unitAmountMinor:input.unitAmountMinor,currency:input.currency.toLowerCase(),
      });
    } else if (pathname === '/api/dashboard/points/users' && req.method === 'GET' && admin) {
      const start = Number(url.searchParams.get('start') || 0);
      if (!Number.isSafeInteger(start) || start < 0) return userAdminError(res,400,'users_page_invalid');
      try {
        result = await user.userAgentCall('userpersisto_delegated_user_list',{search:(url.searchParams.get('search') || '').trim().slice(0,200),start,pageSize:25});
      } catch (error) {
        return userAdminUpstreamError(res,'list users',error);
      }
    } else if (pathname === '/api/dashboard/points/grant' && req.method === 'POST' && admin) {
      let input;
      try { input = JSON.parse(body.toString()); }
      catch { return userAdminError(res,400,'credit_award_invalid'); }
      const { userId, amount, reason, requestId } = input ?? {};
      if (typeof userId !== 'string' || !Number.isSafeInteger(amount) || amount < 1 || amount > 1000000
        || typeof reason !== 'string' || !reason.trim() || reason.length > 500
        || typeof requestId !== 'string' || !/^[0-9a-f-]{36}$/i.test(requestId)) return userAdminError(res,400,'credit_award_invalid');
      try {
        result = await user.userAgentCall('userpersisto_delegated_credits_grant',{userId,amount,reason:reason.trim(),referenceId:'scriptahub:admin:' + requestId});
      } catch (error) {
        return userAdminUpstreamError(res,'award credits',error);
      }
    } else if (pathname === '/api/dashboard/points/checkout-status' && req.method === 'POST') {
      const input = JSON.parse(body.toString());
      if (!input || Object.keys(input).some(key=>key!=='sessionId') || !/^cs_[A-Za-z0-9_]{1,200}$/.test(input.sessionId || '')) throw new Error('Invalid checkout session.');
      result = await user.userAgentCall('userpersisto_billing_checkout_verify',{sessionId:input.sessionId});
    } else if (pathname === '/api/dashboard/points/checkout' && req.method === 'POST') {
      const { requestId, quantity, returnUrl } = JSON.parse(body.toString());
      if (!Number.isSafeInteger(quantity) || quantity<1 || typeof requestId !== 'string' || !/^[0-9a-f-]{36}$/i.test(requestId)) throw new Error('Invalid checkout request.');
      let destination;
      try { destination = new URL(returnUrl); } catch { throw new Error('Invalid checkout return page.'); }
      const mount = publicMount;
      if (!['https:','http:'].includes(destination.protocol) || destination.username || destination.password || destination.hash
        || destination.pathname !== mount + '/account/dashboard.html' || destination.searchParams.get('tab') !== 'points'
        || [...destination.searchParams.keys()].some(key=>!['tab','lang'].includes(key))) throw new Error('Invalid checkout return page.');
      result = await user.userAgentCall('userpersisto_billing_checkout_create',{kind:'credits',uiMode:'elements',quantity,idempotencyKey:requestId,returnUrl:destination.href});
    }
    if (!result) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, {'content-type':'application/json','cache-control':'private, no-store'});
    res.end(JSON.stringify(result)); return;
  }
  if (req.method === 'GET' && pathname === '/api/dashboard/book-context') {
    const book = store.book(url.searchParams.get('bookId'));
    if (book.origin !== 'catalogue' && book.revision === 0 && !store.canRead(book,user)) { res.writeHead(404);res.end();return; }
    result = {bookId:book.id,revision:book.revision,owner:book.owner === user.id,canManageBook:store.canManageBook(book,user)};
  }
  else if (req.method === 'GET' && pathname === '/api/dashboard') {
    const overview = store.overview(user, new Set(catalogue().map(book => book.id)));
    const unfunded = overview.editionCycles.filter(cycle => cycle.phase === 'retryable' && cycle.missing > 0);
    if (unfunded.length) {
      const current = await user.userAgentCall?.('userpersisto_credits_balance',{userId:user.id.slice(5)}).catch(() => null);
      for (const cycle of unfunded) {
        cycle.missing = Number.isSafeInteger(current?.balance) ? Math.max(0, cycle.cost - current.balance) : null;
        if (!cycle.missing) cycle.issue = null;
      }
    }
    result = { ...overview, intake: await quarantineOverview(dataDir, user, store), pointsPolicy: policy, isBetaVersion };
  }
  else if (req.method === 'GET' && pathname === '/api/dashboard/recheck-annotation') {
    const {book,item} = store.annotationForRecheck(user,url.searchParams.get('changeId'),url.searchParams.get('annotationId'));
    result = {bookId:book.id,item};
  }
  else if (req.method === 'GET' && pathname === '/api/dashboard/points-policy') result = policy;
  else if (req.method === 'GET' && pathname === '/api/dashboard/intake-preview') {
    const { searchParams } = url;
    const index = searchParams.get('index');
    result = await previewQuarantine({ dataDir, store, user, submissionId: searchParams.get('submissionId'),
      field: searchParams.get('field'), index: index === null ? NaN : Number(index), unit: Number(searchParams.get('unit') || 0) });
    if (!result) throw Object.assign(Error('The preview is no longer available.'), { status: 404 });
  }
  else if (req.method === 'GET' && /^\/api\/dashboard\/files\/[0-9a-f-]{36}\/\d+$/.test(pathname)) {
    const [, submissionId, index] = pathname.match(/files\/([^/]+)\/(\d+)$/);
    if (store.db.prepare('SELECT 1 FROM intake_holds WHERE submission_id=?').get(submissionId)) { res.writeHead(404); res.end(); return; }
    const change = store.db.prepare('SELECT * FROM changes WHERE id=?').get(submissionId);
    if (!change || (!user.roles?.includes('admin') && change.author !== user.id
      && (!change.book_id || !store.canRead(store.book(change.book_id), user)))) {
      res.writeHead(404); res.end(); return;
    }
    const record = verifyRecord(JSON.parse(await fs.readFile(path.join(dataDir, 'inbox', submissionId, 'record.json'), 'utf8')));
    const file = record.files[Number(index)];
    if (!file || path.basename(file.name) !== file.name) { res.writeHead(404); res.end(); return; }
    const bytes = await fs.readFile(path.join(dataDir, 'inbox', submissionId, file.name));
    if (crypto.createHash('sha256').update(bytes).digest('hex') !== file.sha256) throw new Error('Document integrity check failed');
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file.originalName)}`, 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' });
    res.end(bytes); return;
  } else if (req.method === 'POST') {
    const input = JSON.parse(body.toString());
    if (pathname === '/api/dashboard/intake-review') {
      result = await decideQuarantine({ dataDir, store, policy, user, submissionId: input.submissionId,
        decision: input.decision, reviewId: input.reviewId });
    } else if (pathname === '/api/dashboard/intake-hold') {
      result = await decideHold({ dataDir, store, user, submissionId: input.submissionId, decision: input.decision, holdId: input.holdId });
    } else if (pathname === '/api/dashboard/review') result = store.decide(user, input.changeId, input.decision, input.note, input.annotationDecisions, input.attempt);
    else if (pathname === '/api/dashboard/editions') {
      const {editionCost} = policy;
      if (!store.cycles.read(input.submissionId ?? '') && (input.confirmedCost ?? 0) !== editionCost) throw Object.assign(new Error('The points cost has changed. Review it before continuing.'), {status:409});
      const recheck = store.cycles.read(input.submissionId ?? '') ? undefined
        : await store.editionRecheck(user,input.bookId,publishedEditionReaders);
      result = store.submitEdition(user,input.bookId,input.submissionId,editionCost,policy,recheck);
    }
    else if (pathname === '/api/dashboard/recheck-annotation') {
      const {changeId,annotationId,selection,revision} = input;
      const {book,item} = store.annotationForRecheck(user,changeId,annotationId);
      if (revision !== book.revision) throw Object.assign(new Error('The book has changed. Open the current edition again.'), {status:409});
      const readers = await publishedEditionReaders(store.latestEditionPublication(book.id),book.id,[item.language]);
      result = store.confirmAnnotation(user,changeId,annotationId,{revision,reader:readers.get(item.language),selection});
    }
    else if (pathname === '/api/dashboard/retry') result = store.transaction(() => store.cycles.retry(user,input.cycleId,input.attempt));
    else if (pathname === '/api/dashboard/cancel') { store.cancel(user, input.taskId); result = { ok: true }; }
    else if (pathname === '/api/dashboard/access') {
      result = store.access(user, input.bookId, input.email, input.remove === true, {
        invitationOnly: input.invitationOnly === true, publicSiteUrl: invitationSiteUrl(req.headers, publicMount),
      });
    }
  }
  if (!result) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'private, no-store' });
  res.end(JSON.stringify(result));
}
