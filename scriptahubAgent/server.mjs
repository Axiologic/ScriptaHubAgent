import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { spawn } from 'node:child_process';
import { loadSourceConfig, loadPublicationConfig, settingsFile } from './settings.mjs';
import { pipeline } from 'node:stream/promises';
import { activeSite, buildSnapshot, resolveCatalogueForSync, safeRelative, snapshotFingerprint, sourceState } from './sync.mjs';
import { publishedFileUrl, responseText } from './published-content.mjs';
import { renderAnimationPage, renderBookPage, validateContentBook } from './content-v2.mjs';
import { renderLegalPage } from './legal-page.mjs';
import { readBody, readSubmission, saveSubmission, verifyRouterUser } from './submissions.mjs';
import { handleActivity, startActivityDelivery } from './activity-notifications.mjs';
import { startNotificationWorker } from './notifications.mjs';
import { startCycleWorker } from './cycle-worker.mjs';
import { defaultPoints, loadPointsPolicy } from './points-policy.mjs';
import { DashboardStore } from './dashboard-store.mjs';
import { handleDashboard } from './dashboard-http.mjs';
import { callAgent } from './identity.mjs';
import { TaskExecution, startStopWorker } from './task-execution.mjs';
import { createAssetVersions, isVersionedAsset } from './site-asset-versions.mjs';
import { createCatalogueView } from './catalogue-view.mjs';
import { startCatalogueRecommendations } from './catalogue-recommendations.mjs';
import { TaskPublication, catalogueRefreshFile } from './task-publication.mjs';
import { bookDocumentCsp } from './site/reader/book-document-policy.js';

const port = Number(process.env.SCRIPTA_PORT || 3002);
const dataDir = process.env.SCRIPTA_DATA_DIR || path.join(import.meta.dirname, 'data');
const base = '/base-agent-additional-server/scriptahubAgent/3002';
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.ico': 'image/x-icon', '.pdf': 'application/pdf', '.mp3': 'audio/mpeg', '.woff2': 'font/woff2' };
const generationId = /^[0-9a-f-]{36}$/;
// Public pages answer no-cache: browsers and the Router revalidate. no-store stays
// on everything authenticated or private, on audio and video, and on errors.
const PUBLIC_CACHE = 'no-cache';
const PRIVATE_CACHE = 'no-store';
const isMedia = type => /^(?:audio|video)\//i.test(type || '');
const isBookDocument = type => /^(?:text\/html|application\/xhtml\+xml|image\/svg\+xml)(?:;|$)/i.test(type);

// Authenticated routes come from the manifest, so a route added there is covered.
const authenticatedRoutes = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'manifest.json'), 'utf8'))
  .routerAccess.httpRoutes.filter(route => route.access === 'authenticated' && route.path.startsWith(`${base}/`))
  .map(route => route.path.slice(base.length));
export const isAuthenticatedPath = pathname => authenticatedRoutes.some(route =>
  route.endsWith('/*') ? pathname.startsWith(route.slice(0, -1)) : pathname === route);
Object.assign(types, { '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf', '.eot': 'application/vnd.ms-fontobject', '.gif': 'image/gif', '.avif': 'image/avif', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4', '.mp4': 'video/mp4', '.webm': 'video/webm' });

async function pruneSnapshots(dataDir, keep) {
  const directory = path.join(dataDir, 'snapshots');
  for (const entry of await fsp.readdir(directory, { withFileTypes: true })) {
    if (entry.isDirectory() && generationId.test(entry.name) && !keep.has(entry.name)) {
      await fsp.rm(path.join(directory, entry.name), { recursive: true, force: true });
    }
  }
}

function remoteRoutes(siteRoot) {
  let data;
  try { data = JSON.parse(fs.readFileSync(path.join(siteRoot, '..', 'remote-books.json'), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  if (data.schemaVersion !== 2 || !Array.isArray(data.books)) throw new Error('Invalid schema 2 book routes');
  for (const route of data.books) {
    const url = new URL(route.baseUrl);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || !url.pathname.endsWith('/')) throw new Error('Invalid content URL');
    validateContentBook(route.document);
    if (route.document.id !== route.book?.id || route.directory !== `books/${route.book.id}`) throw new Error('Invalid content book route');
  }
  return data.books;
}

async function serveBookResource(req, res, relative, route, target) {
  const controller = new AbortController();
  const disconnected = () => { if (!res.writableEnded) controller.abort(); };
  res.once('close', disconnected);
  try {
    const headers = { 'cache-control': 'no-cache' };
    if (req.headers.range) headers.range = req.headers.range;
    if (req.headers['if-range']) headers['if-range'] = req.headers['if-range'];
    if (req.headers['if-none-match']) headers['if-none-match'] = req.headers['if-none-match'];
    if (req.headers['if-modified-since']) headers['if-modified-since'] = req.headers['if-modified-since'];
    const resourceUrl = publishedFileUrl(route.baseUrl, target);
    const checksum = route.document?.resourceChecksums?.[target];
    if (checksum && resourceUrl.hostname === 'raw.githubusercontent.com') resourceUrl.searchParams.set('version', checksum);
    const upstream = await fetch(resourceUrl, {
      method: req.method, headers, cache: 'no-store', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(60000)]),
    });
    if (!upstream.ok && upstream.status !== 304 && upstream.status !== 416) {
      await upstream.body?.cancel();
      throw Object.assign(new Error('Published book resource is unavailable'), { status: upstream.status === 404 ? 404 : 502 });
    }
    const contentType = types[path.extname(relative).toLowerCase()] || upstream.headers.get('content-type') || 'application/octet-stream';
    const outgoing = {
      'content-type': contentType,
      'cache-control': [200, 304].includes(upstream.status) && !isMedia(contentType) ? PUBLIC_CACHE : PRIVATE_CACHE, 'x-content-type-options': 'nosniff',
      ...(isBookDocument(contentType) && { 'content-security-policy': bookDocumentCsp }),
    };
    for (const name of ['content-range', 'accept-ranges', 'etag', 'last-modified']) {
      if (upstream.headers.has(name)) outgoing[name] = upstream.headers.get(name);
    }
    if (req.method === 'HEAD') { res.writeHead(upstream.status, outgoing); res.end(); return; }
    res.writeHead(upstream.status, outgoing);
    if (upstream.body) await pipeline(Readable.fromWeb(upstream.body), res);
    else res.end();
  } catch (error) {
    if (!error.status) error.status = 502;
    throw error;
  } finally { res.off('close', disconnected); }
}

async function serveContentBook(req, res, relative, route, assets) {
  const inner = relative.slice(route.directory.length + 1), document = route.document;
  let text, type;
  if (inner === 'book.json') {
    text = JSON.stringify(document);
    type = types['.json'];
  } else {
    const language = Object.keys(document.metadata.editions).find(code => document.metadata.editions[code].book === inner);
    if (language) { text = renderBookPage({ ...route.book, keywordWeights: route.keywordWeights }, language, relative, { agent: true }); type = types['.html']; }
    else if (inner === 'Animation/index.html' && document.metadata.animation) { text = renderAnimationPage(route.book, relative, { agent: true }); type = types['.html']; }
  }
  if (text !== undefined) {
    if (type === types['.html']) text = assets.linkVersions(text, relative);
    res.writeHead(200, { 'content-type': type, 'cache-control': PUBLIC_CACHE, 'x-content-type-options': 'nosniff', 'content-length': Buffer.byteLength(text) });
    res.end(req.method === 'HEAD' ? undefined : text);
    return;
  }
  const resource = document.resources[inner];
  if (!resource) { res.writeHead(404, { 'cache-control': 'no-store' }); res.end(); return; }
  await serveBookResource(req, res, relative, route, resource);
}

const cc0 = /^(?:CC0[- ]1\.0(?: Universal)?|https:\/\/creativecommons\.org\/publicdomain\/zero\/1\.0\/?)$/i;
async function loadForkSource(catalogue, routes, bookId, language, editionId) {
  const book = catalogue.find(item => item.id === bookId);
  const route = book && routes.find(item => item.directory === book.directory);
  const currentEdition = book?.currentEdition || book?.animation?.edition || 'edition-1';
  if (!route || currentEdition !== editionId) throw Object.assign(new Error('The source edition changed. Open the book again.'), {status:409});
  const license = book.license || book.licence || route.document?.license || route.document?.licence;
  if (typeof license !== 'string' || !cc0.test(license.trim())) {
    throw Object.assign(new Error('A derived edition requires CC0 1.0 on the source book.'), {status:403});
  }
  const code = [language,'en',...Object.keys(book.editions || {})].find(key => book.editions?.[key]?.fullContent);
  const full = code && book.editions[code].fullContent;
  if (!full) throw Object.assign(new Error('The source edition has no full HTML.'), {status:409});
  const target = route.document.resources[full.slice(route.directory.length + 1)];
  if (!target) throw new Error('The source edition resource is unavailable.');
  const upstream = await fetch(publishedFileUrl(route.baseUrl,target), {cache:'no-store',signal:AbortSignal.timeout(30000)});
  if (!upstream.ok) { await upstream.body?.cancel(); throw Object.assign(new Error('Source edition is unavailable.'), {status:502}); }
  const html = await responseText(upstream, 32 * 1024 * 1024);
  if (!html.trim()) throw new Error('The source edition is empty.');
  return { bytes:Buffer.from(html), source:{bookId,edition:editionId,language:code,
    title:typeof book.title === 'string' ? book.title : book.title?.[code] || book.title?.en || bookId,license:'CC0-1.0'} };
}

export function createSiteServer(siteRoot, { dataDir: submissionDataDir = dataDir, verifyUser = verifyRouterUser,
  configPath, refreshCatalogue, liveSiteRoot = null, manageApprovals = false, isBetaVersion = true, quarantineSubmissions = false,
  applyCredits = args => callAgent('userPersistoAgent', 'credits_apply', args) } = {}) {
  let currentSiteRoot = siteRoot;
  let canonicalRoot = fs.realpathSync(siteRoot);
  let bookRoutes = remoteRoutes(siteRoot);
  const canonicalLiveRoot = liveSiteRoot ? fs.realpathSync(liveSiteRoot) : null;
  let assets = createAssetVersions(canonicalRoot, canonicalLiveRoot);
  let previousAssets;
  const librarian = startCatalogueRecommendations();
  let catalogueGeneration = 0;
  let store;
  const getStore = () => store ||= new DashboardStore(submissionDataDir, { manageApprovals });
  const pointsPolicy = async () => manageApprovals ? loadPointsPolicy(submissionDataDir) : defaultPoints;
  const readCatalogue = root => {
    try { return JSON.parse(fs.readFileSync(path.join(root, 'collection.json'), 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return { books: [] }; throw error; }
  };
  let snapshot = readCatalogue(siteRoot);
  let catalogueResponse = createCatalogueView(snapshot.books || [], snapshot.keywords);
  const catalogue = () => snapshot.books || [];
  const pendingGrants = new Map();
  const rememberMember = async (user, policy, {waitForCredits = false} = {}) => {
    const store = getStore();
    store.remember(user, catalogue(), policy.initialCredits);
    const amount = store.pendingInitialCredits(user.id);
    if (!amount) return;
    let grant = pendingGrants.get(user.id);
    if (!grant) {
      grant = Promise.resolve().then(async () => {
        try {
          await applyCredits({
            userId: user.id.slice(5), operation: 'grant', referenceId: 'scriptahub:initial-credits',
            reason: 'Initial ScriptaHub credits', amount,
          });
          store.confirmInitialCredits(user.id);
          return true;
        } catch {
          return false;
        } finally {
          pendingGrants.delete(user.id);
        }
      });
      pendingGrants.set(user.id, grant);
    }
    if (waitForCredits && !await grant) {
      throw Object.assign(new Error('Initial credits are temporarily unavailable. Try again.'), {status:503});
    }
  };
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      let pathname = url.pathname;
      // The Router forwards both /3002 and /3002/ as /. Use an explicit
      // document URL so relative assets retain the complete public mount.
      const mountRoot = pathname === base || pathname === `${base}/`
        || (pathname === '/' && req.headers['x-forwarded-prefix'] === base);
      if (mountRoot && ['GET','HEAD'].includes(req.method)) {
        res.writeHead(308, {location: `${base}/index.html${url.search}`, 'cache-control': 'no-store'});
        res.end();return;
      }
      const publicMount = pathname.startsWith(`${base}/`) || req.headers['x-forwarded-prefix'] === base ? base : '';
      if (pathname === base) pathname = '/';
      else if (pathname.startsWith(`${base}/`)) pathname = pathname.slice(base.length);
      if (pathname === '/api/notifications') { await handleActivity({req,res,url,verifyUser}); return; }
      if (pathname.startsWith('/api/dashboard')) {
        await handleDashboard({ req, res, url, pathname, verifyUser, getStore, catalogue, pointsPolicy, dataDir: submissionDataDir, configPath, refreshCatalogue, rememberMember, isBetaVersion, publicMount });
        return;
      }
      if (pathname === '/api/submissions' && req.method === 'POST') {
        const body = await readBody(req);
        const user = await verifyUser(req, url, body);
        if (!user) { res.writeHead(401); res.end(); return; }
        const policy = await pointsPolicy();
        await rememberMember(user, policy, {waitForCredits:true});
        const received = await saveSubmission({ body, contentType: req.headers['content-type'], user, dataDir: submissionDataDir, store: getStore(), policy, quarantine: quarantineSubmissions,
          forkSource: (bookId, language, edition) => loadForkSource(catalogue(),bookRoutes,bookId,language,edition) });
        const payload = JSON.stringify(received);
        res.writeHead(202, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload), 'cache-control': 'no-store' });
        res.end(payload);
        return;
      }
      const submissionId = /^\/api\/submissions\/([0-9a-f-]{36})$/i.exec(pathname)?.[1];
      if (submissionId && req.method === 'GET') {
        const user = await verifyUser(req, url, Buffer.alloc(0));
        if (!user) { res.writeHead(401); res.end(); return; }
        const payload = JSON.stringify(await readSubmission({ submissionId, user, dataDir: submissionDataDir, store: getStore() }));
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'private, no-store' });
        res.end(payload);
        return;
      }
      if (!['GET', 'HEAD'].includes(req.method)) { res.writeHead(405); res.end(); return; }
      if (pathname === '/catalogue' && url.searchParams.get('view') === 'recommendations') {
        const query = url.searchParams.get('q');
        if (query === null || query.length > 2000) throw new Error('Invalid library question');
        const results = await librarian.recommend(path.join(currentSiteRoot, 'collection.json'), catalogueGeneration, query.trim(), url.searchParams.get('lang'));
        const result = JSON.stringify({ results });
        res.writeHead(200, { 'content-type': types['.json'], 'cache-control': 'no-store' });
        res.end(req.method === 'HEAD' ? undefined : result);
        return;
      }
      if (pathname === '/catalogue') { catalogueResponse.respond(req, res, url); return; }
      if (pathname === '/health') { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}'); return; }
      if (pathname === '/api/session') {
        const user = await verifyUser(req, url, Buffer.alloc(0));
        if (user && (req.method === 'GET' || (user.emailVerified && getStore().hasCollaboratorInvitations(user)))) {
          await rememberMember(user, await pointsPolicy());
        }
        if (!user || req.method === 'HEAD') {
          res.writeHead(user ? 204 : 401, { 'cache-control': 'private, no-store' });
          res.end();
          return;
        }
        const payload = JSON.stringify({ user: { id: user.id, email: user.email, displayName: user.displayName || '' }, canManageUsers: user.roles?.includes('admin') === true });
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'private, no-store' });
        res.end(payload);
        return;
      }
      if (/^\/(?:create|fork|translate|animation-request|agreement|account)\//.test(pathname) || pathname === '/librarian/feedback.html') {
        if (!await verifyUser(req, url, Buffer.alloc(0))) { res.writeHead(401); res.end(); return; }
      }
      const decoded = decodeURIComponent(pathname);
      if (decoded.includes('%') || decoded.includes('\\') || decoded.includes('\0')) throw new Error('Invalid path');
      const relative = decoded === '/' ? 'index.html' : safeRelative(decoded.slice(1).endsWith('/') ? decoded.slice(1) + 'index.html' : decoded.slice(1));
      if (relative.startsWith('legal/')) {
        const legal = await renderLegalPage(relative, url.searchParams.get('lang'));
        if (legal) {
          const html = assets.linkVersions(legal, relative);
          res.writeHead(200, {
            'content-type': types['.html'], 'cache-control': PUBLIC_CACHE,
            'content-length': Buffer.byteLength(html), 'x-content-type-options': 'nosniff',
          });
          res.end(req.method === 'HEAD' ? undefined : html);
          return;
        }
      }
      const remote = bookRoutes.find(route => relative.startsWith(`${route.directory}/`));
      if (remote) {
        await serveContentBook(req, res, relative, remote, assets);
        return;
      }
      const requestedHash = url.searchParams.get('v');
      const currentAssets = assets;
      if (isVersionedAsset(relative) && /^[a-f0-9]{64}$/.test(requestedHash || '')) {
        const current = currentAssets.asset(relative);
        const version = current?.hash === requestedHash ? current : previousAssets?.asset(relative);
        if (version?.hash !== requestedHash) {
          res.writeHead(410, { 'cache-control': 'no-store' });
          res.end();
          return;
        }
        const headers = {
          'cache-control': isAuthenticatedPath(`/${relative}`) ? PRIVATE_CACHE : 'public, max-age=31536000, immutable',
          'content-type': types[path.extname(relative).toLowerCase()],
          'x-content-type-options': 'nosniff',
          etag: `"${version.hash}"`,
        };
        if (req.headers['if-none-match']?.split(/\s*,\s*/).includes(headers.etag)) {
          res.writeHead(304, headers); res.end(); return;
        }
        res.writeHead(200, { ...headers, 'content-length': version.bytes.length });
        res.end(req.method === 'HEAD' ? undefined : version.bytes);
        return;
      }
      const snapshotRoot = currentSiteRoot;
      let root = canonicalRoot;
      let real = await fsp.realpath(path.join(snapshotRoot, relative)).catch(() => null);
      let servedLive = false;
      if (canonicalLiveRoot && !['collection.js', 'collection.json'].includes(relative) && !relative.startsWith('books/')) {
        const live = await fsp.realpath(path.join(canonicalLiveRoot, relative)).catch(() => null);
        if (live) { real = live; root = canonicalLiveRoot; servedLive = true; }
      }
      if (!real || !real.startsWith(`${root}${path.sep}`)) { res.writeHead(404); res.end(); return; }
      const stat = await fsp.stat(real);
      if (!stat.isFile()) { res.writeHead(404); res.end(); return; }
      const contentType = types[path.extname(real).toLowerCase()] || 'application/octet-stream';
      const revalidated = servedLive || /(?:^|\/)(collection\.js|collection\.json|[^/]+\.html)$/.test(relative);
      const assetHash = currentAssets.asset(relative)?.hash;
      const etag = assetHash && `"${assetHash}"`;
      const cacheControl = relative === 'notification-worker.js' || isMedia(contentType) || isAuthenticatedPath(`/${relative}`) ? PRIVATE_CACHE
        : revalidated || url.searchParams.has('v') ? PUBLIC_CACHE : 'public, max-age=300';
      const headers = { 'content-type': contentType, 'cache-control': cacheControl, 'x-content-type-options': 'nosniff', ...(etag && { etag }) };
      if (etag && req.headers['if-none-match']?.split(/\s*,\s*/).includes(etag)) { res.writeHead(304, headers); res.end(); return; }
      if (contentType === types['.html']) {
        const source = await fsp.readFile(real, 'utf8');
        const html = currentAssets.linkVersions(source, relative);
        res.writeHead(200, { ...headers, 'content-length': Buffer.byteLength(html) });
        res.end(req.method === 'HEAD' ? undefined : html);
        return;
      }
      res.writeHead(200, { ...headers, 'content-length': stat.size });
      if (req.method === 'HEAD') { res.end(); return; }
      fs.createReadStream(real).pipe(res);
    } catch (error) {
      if (res.headersSent) { res.destroy(error); return; }
      res.writeHead(error.status || 400, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify({ error: error.message || 'Invalid request' }));
    }
  });
  server.setSiteRoot = nextRoot => {
    const nextCanonical = fs.realpathSync(nextRoot);
    const nextRoutes = remoteRoutes(nextRoot);
    const nextSnapshot = readCatalogue(nextRoot);
    const nextResponse = createCatalogueView(nextSnapshot.books || [], nextSnapshot.keywords);
    canonicalRoot = nextCanonical;
    currentSiteRoot = nextRoot;
    bookRoutes = nextRoutes;
    snapshot = nextSnapshot;
    catalogueResponse = nextResponse;
    catalogueGeneration++;
    previousAssets = assets;
    assets = createAssetVersions(nextCanonical, canonicalLiveRoot);
  };
  server.getDashboardStore = getStore;
  server.once('close', () => { librarian.close(); store?.close(); });
  return server;
}

export async function main({ onShutdown = async () => {} } = {}) {
  const refresh = new AbortController();
  const configPath = process.env.SCRIPTA_CONFIG || path.join(import.meta.dirname, 'sources.json');
  let site;
  try { site = await activeSite(dataDir); }
  catch (error) {
    site = (await buildSnapshot({ dataDir, config: { schemaVersion: 1, repositories: [] } })).site;
  }
  const server = createSiteServer(site, {
    quarantineSubmissions: true,
    dataDir,
    configPath,
    refreshCatalogue: options => options?.settingsSaved ? refreshSavedSources() : refreshCatalogue(),
    manageApprovals: true,
    isBetaVersion: process.env.SCRIPTA_IS_BETA_VERSION !== 'false',
    liveSiteRoot: process.env.SCRIPTA_DEV_LIVE === '1' ? path.join(import.meta.dirname, 'site') : null,
  });
  server.listen(port, '0.0.0.0', () => console.log(`ScriptaHub on ${port}`));
  const stopNotifications = startNotificationWorker({ dataDir });
  const stopActivity = startActivityDelivery(server.getDashboardStore);
  const stopCycles = startCycleWorker(server.getDashboardStore,()=>loadPointsPolicy(dataDir));
  const publisher = new TaskPublication(new TaskExecution(server.getDashboardStore(),dataDir));
  const stopCancellations = startStopWorker(publisher.service);
  const publicationConfig = () => loadPublicationConfig({configPath,dataDir});
  let publishing;
  const resumePublication = () => {
    if (!publishing) publishing = publisher.resume(publicationConfig)
      .catch(error => console.error(`ScriptaHub publication worker: ${error.message}`))
      .finally(() => { publishing = null; });
  };
  const publicationTimer = setInterval(resumePublication,3000);
  publicationTimer.unref();
  resumePublication();
  let stopping = false;
  let catalogueWatcher;
  let settingsServer;
  const shutdown = async (code = 0) => {
    if (stopping) return;
    stopping = true;
    refresh.abort();
    stopNotifications();
    clearInterval(publicationTimer);
    stopCancellations();
    catalogueWatcher?.close();
    settingsServer?.kill('SIGTERM');
    try { await Promise.all([stopCycles(),stopActivity(),publishing]); await onShutdown(); } catch { code = 1; console.error('Processing supervisor drain failed'); }
    server.close();
    process.exitCode = code;
  };
  process.once('SIGTERM', () => shutdown());
  process.once('SIGINT', () => shutdown());
  const synchronizeCatalogue = async () => {
    try {
      const config = await loadSourceConfig({ configPath, dataDir });
      const {resolved, skipped} = await resolveCatalogueForSync(config, { signal: refresh.signal });
      const fingerprint = await snapshotFingerprint(config);
      const sources = sourceState(resolved);
      const active = JSON.parse(await fsp.readFile(path.join(dataDir, 'active.json'), 'utf8'));
      if (active.fingerprint === fingerprint && active.sources === sources) return {changed:false,skipped};
      const updated = await buildSnapshot({ dataDir, config, resolved, signal: refresh.signal });
      if (!stopping) {
        server.setSiteRoot(updated.site);
        console.log(`ScriptaHub catalogue ready: ${updated.bookCount} books`);
        await pruneSnapshots(dataDir, new Set([active.generation, updated.generation])).catch(error =>
          console.error(`ScriptaHub snapshot cleanup failed: ${error.message}`));
      }
      return {changed:true,skipped};
    } catch (error) {
      if (!stopping) console.error(`Keeping prior ScriptaHub snapshot: ${error.message}`);
      throw Object.assign(new Error('Could not refresh the catalogue from the saved repositories.'),{status:502});
    }
  };
  let runningRefresh, queuedRefresh;
  const refreshCatalogue = () => {
    if (stopping) return Promise.reject(Object.assign(new Error('Catalogue refresh is unavailable.'),{status:503}));
    if (!runningRefresh) {
      runningRefresh = synchronizeCatalogue().finally(() => { runningRefresh = undefined; });
      return runningRefresh;
    }
    // A request received during a refresh may refer to a more recent push.
    const runNext = () => {
      queuedRefresh = undefined;
      return refreshCatalogue();
    };
    queuedRefresh ??= runningRefresh.then(runNext,runNext);
    return queuedRefresh;
  };
  // The dashboard and the file watcher observe the same atomic settings replacement.
  // Wait for that activation once, including when settings came from the MCP tool.
  let savedSources;
  const refreshSavedSources = async () => {
    const {ino, mtimeNs} = await fsp.stat(settingsFile(dataDir), {bigint:true});
    if (savedSources?.ino !== ino || savedSources.mtimeNs !== mtimeNs) {
      savedSources = {ino, mtimeNs, activation:refreshCatalogue()};
    }
    return savedSources.activation;
  };
  const refreshInBackground = () => refreshCatalogue().catch(() => {});
  catalogueWatcher = fs.watch(dataDir, (_event, filename) => {
    if (filename === catalogueRefreshFile) void refreshInBackground();
    if (filename === path.basename(settingsFile(dataDir))) void refreshSavedSources().catch(() => {});
  });
  catalogueWatcher.on('error', error => console.error(`ScriptaHub catalogue watch failed: ${error.message}`));
  // RoboTeam and other MCP callers use the standard Ploinky server.
  if (process.env.PLOINKY_AGENT_ID) {
    settingsServer = spawn(process.execPath, [path.join(process.env.PLOINKY_AGENT_RUNTIME_ROOT || '/Agent', 'server/AgentServer.mjs')], {
      env: { ...process.env, PORT: '7000' }, stdio: 'inherit',
    });
    settingsServer.once('error', error => { console.error(`Settings server failed: ${error.message}`); shutdown(1); });
    settingsServer.once('exit', () => { if (!stopping) shutdown(1); });
  }
  await refreshInBackground();
}

if (process.argv[1] && path.resolve(process.argv[1]) === new URL(import.meta.url).pathname) main().catch(error => { console.error(error); process.exitCode = 1; });
