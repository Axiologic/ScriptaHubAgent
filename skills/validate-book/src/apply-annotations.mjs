import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { openBrowser } from './browser.mjs';
import { applyReaderAnnotations } from './edition-annotations.mjs';
import { hash, inside } from './storage.mjs';

function replaceReaderText(html, annotations, applyAnnotations) {
  const document = new DOMParser().parseFromString(html, 'text/html');
  const root = document.querySelector('[data-reader-content], article, main, .edition-reading') || document.body;
  applyAnnotations(root,annotations);
  const doctype = document.doctype ? new XMLSerializer().serializeToString(document.doctype) + '\n' : '';
  return doctype + document.documentElement.outerHTML;
}

async function writeCandidate(file, bytes) {
  const temporary = file + '.' + randomUUID() + '.tmp';
  await fs.writeFile(temporary, bytes, {flag:'wx'});
  try {
    await fs.link(temporary, file).catch(async error => {
      if (error.code !== 'EEXIST') throw error;
      const stat = await fs.lstat(file);
      if (!stat.isFile() || !bytes.equals(await fs.readFile(file))) throw Error('Saved edit output differs: ' + path.basename(file));
    });
  } finally { await fs.unlink(temporary); }
}

export async function applyAnnotations(input, {claim, language, baselineSha256, output, changes, chromium}) {
  if (!claim || !language || !output || !changes || !/^[a-f0-9]{64}$/.test(baselineSha256 || '')) {
    throw Error('Provide --claim, --language, --baseline-sha256, --output and --changes');
  }
  const root = await fs.realpath(process.cwd());
  const local = async file => {
    const real = await fs.realpath(file);
    if (!inside(root,real)) throw Error('Edition input is outside the run directory');
    return real;
  };
  const destination = async file => path.join(await local(path.dirname(file)),path.basename(file));
  const [baseline, claimFile, candidateFile, changesFile] = await Promise.all([local(input),local(claim),destination(output),destination(changes)]);
  if (new Set([baseline,claimFile,candidateFile,changesFile]).size !== 4) throw Error('Use separate paths for the baseline, claim and edit outputs');
  const [source, claimBytes] = await Promise.all([fs.readFile(baseline),fs.readFile(claimFile)]);
  if (hash(source) !== baselineSha256) throw Error('Edition baseline hash changed');
  const {task} = JSON.parse(claimBytes);
  if (task?.type !== 'scriptahub.edit' || !Array.isArray(task.requests) || !Number.isSafeInteger(task.baseRevision)) throw Error('Use the claimed edition task');
  const ids = new Set();
  const edits = task.requests.flatMap(request => (request.annotations || []).filter(item => item.language === language).map(item => {
    const {id, quote, start, end, prefix = '', suffix = '', replacement = item.feedback} = item;
    if (!id || ids.has(id) || request.language !== language || request.baseRevision !== task.baseRevision
        || !Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(end) || typeof quote !== 'string'
        || !quote.trim() || end - start !== quote.length || typeof replacement !== 'string' || !replacement.trim()
        || typeof prefix !== 'string' || typeof suffix !== 'string') throw Error('Invalid approved annotation: ' + id);
    ids.add(id);
    return {id, quote, start, end, prefix, suffix, replacement, requestId:request.id};
  }));
  let candidate = source;
  if (edits.length) {
    const browser = await openBrowser(chromium || process.env.VALIDATEBOOK_CHROMIUM || 'chromium');
    try {
      candidate = Buffer.from(await browser.evaluate(`(${replaceReaderText.toString()})(${JSON.stringify(source.toString('utf8'))},${JSON.stringify(edits)},${applyReaderAnnotations.toString()})`));
    } finally { await browser.close(); }
  }
  const plan = Buffer.from(JSON.stringify(edits.map(({id, quote, replacement, prefix, suffix, start, end, requestId}) =>
    ({annotationId:id, before:quote, after:replacement, prefix, suffix, start, end, requestId})), null, 2) + '\n');
  if (hash(await fs.readFile(baseline)) !== baselineSha256 || hash(await fs.readFile(claimFile)) !== hash(claimBytes)) {
    throw Error('Edition inputs changed during editing');
  }
  await writeCandidate(candidateFile, candidate);
  await writeCandidate(changesFile, plan);
  return {status:'applied', language, baselineSha256, candidateSha256:hash(candidate), changesSha256:hash(plan), replacements:edits.length};
}
