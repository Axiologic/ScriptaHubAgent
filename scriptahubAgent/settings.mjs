import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { resolveSources, buildSnapshot } from './sync.mjs';
import { parseSourceUrl } from './published-content.mjs';

export const SUMMARY_READING_MINUTES = 10;
function sourceSettings(config) {
  const { syncIntervalSeconds, summaryReadingMinutes, publication, ...settings } = config;
  return settings;
}

export function settingsFile(dataDir = process.env.SCRIPTA_DATA_DIR || path.join(import.meta.dirname, 'data')) {
  return path.join(dataDir, 'sources.json');
}
export async function loadSourceConfig({ configPath = process.env.SCRIPTA_CONFIG || path.join(import.meta.dirname, 'sources.json'), dataDir } = {}) {
  let config;
  try { config = sourceSettings(JSON.parse(await fs.readFile(settingsFile(dataDir), 'utf8'))); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    config = sourceSettings(JSON.parse(await fs.readFile(configPath, 'utf8')));
  }
  return config;
}
export function validateSourceConfig(config) {
  if (!config || config.schemaVersion !== 1 || !Array.isArray(config.repositories) || config.repositories.length > 100) throw new Error('Provide up to 100 repository or catalogue URLs');
  for (const value of config.repositories) {
    if (typeof value !== 'string' || value.length > 4096) throw new Error('Each source must be a URL');
    parseSourceUrl(value);
  }
  return { schemaVersion: 1, repositories: [...config.repositories] };
}
export async function loadPublicationConfig({ configPath, dataDir = path.dirname(settingsFile()) } = {}) {
  const config = validateSourceConfig(await loadSourceConfig({ configPath, dataDir }));
  if (!config.repositories.length) return config;
  const active = await fs.readFile(path.join(dataDir, 'active.json'), 'utf8').then(JSON.parse).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return {};
  });
  const catalogues = new Map(active.repositoryCatalogues);
  const repositories = config.repositories.flatMap(value => {
    const catalogue = catalogues.get(value);
    if (!catalogue) return [];
    return [parseSourceUrl(value).repository ? catalogue : value];
  });
  if (!repositories.length) {
    throw Object.assign(new Error('Refresh the catalogue to resolve the configured repositories.'), { status: 503 });
  }
  return { ...config, repositories };
}

export async function saveSourceConfig(config, { dataDir, resolve = resolveSources } = {}) {
  const validated = validateSourceConfig(config);
  const resolved = await resolve(validated);
  // Build in a disposable directory to check duplicate identities, paths and metadata
  // before replacing settings. The running server owns activation of its snapshot.
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'scriptahub-settings-'));
  let bookCount;
  try { ({ bookCount } = await buildSnapshot({ config: validated, resolved, dataDir: temporary })); }
  finally { await fs.rm(temporary, { recursive: true, force: true }); }
  const file = settingsFile(dataDir);
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const staging = file + '.' + crypto.randomUUID() + '.tmp';
  try {
    await fs.writeFile(staging, JSON.stringify(sourceSettings(validated), null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    await fs.rename(staging, file);
  } finally { await fs.rm(staging, { force: true }); }
  return { settings:validated, bookCount };
}
export function assertSettingsAdmin(authInfo) {
  if (!Array.isArray(authInfo?.user?.roles) || !authInfo.user.roles.includes('admin')) throw new Error('Admin access is required');
}
