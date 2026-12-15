import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { atomicJson, checkApprovedReplacements, insideRun, preparedPackage, readManuscriptEditorial, verifySourceAudit, writeHandoff } from './workflow-checks.mjs';
import { sharedEditorial } from './shared-editorial.mjs';
import { artworkRequirement } from './publication-artwork.mjs';

const roles = ['comprehensive-summary', 'relevant-keywords', 'marketing-summary', 'short-description'];
const steps = new Set(['resume-book','prepare-manuscript', ...roles, 'shared-editorial-analysis',
  'process-content','translate-resources','review-correct','export-book-pdf','validate-final','claim-edit','prepare-animation','apply-edit','prepare-edit-package','export-edition-pdf','validate-edit','submit-edit','publish-result','book-result']);
const terminal = ['completed', 'failed', 'cancelled'];
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
function requireEvidence(condition, message) {
  if (!condition) throw new Error(message);
}

const createBookPredecessor = {
  'prepare-manuscript':'resume-book',
  'comprehensive-summary':'prepare-manuscript',
  'relevant-keywords':'comprehensive-summary',
  'shared-editorial-analysis':'relevant-keywords',
  'marketing-summary':'shared-editorial-analysis',
  'short-description':'marketing-summary',
  'process-content':'short-description',
  'translate-resources':'process-content',
  'export-book-pdf':'review-correct',
  'validate-final':'export-book-pdf',
  'publish-result':'validate-final',
  'book-result':'publish-result',
};
const identityKeys = ['taskId','executionId','runId','bookId'];
const sameIdentity = (task, context) => identityKeys.every(key => task?.[key] && task[key] === context?.[key]);

export async function resumeCreateBookPhase({directory}, call) {
  requireEvidence(/^tasks\/[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(directory || ''), 'Invalid task directory');
  const read = async name => JSON.parse(await fs.readFile(await insideRun(directory + '/run-state/' + name), 'utf8'));
  const {task,processingSettings} = await read('claimed.json');
  const {context} = await read('handoff.json');
  requireEvidence(sameIdentity(task, context) && directory === 'tasks/' + task.taskId, 'Claim and handoff identify different requests');
  const status = await call('scriptahub_task_status', {executionId:task.executionId});
  requireEvidence(status.taskId === task.taskId && status.executionId === task.executionId, 'Service status identifies a different request');
  const processingMode = terminal.includes(status.state) ? 'terminal'
    : status.publicationPending ? 'publication-recovery'
    : status.state === 'stop_requested' ? 'cancel' : 'process';
  requireEvidence(processingMode !== 'process' || status.state === 'running', 'Unexpected service state: ' + status.state);
  const handoff = await writeHandoff({directory,step:'resume-book', context:{
    ...context, task, taskDirectory:directory, claimedPath:directory + '/run-state/claimed.json',
    ...(processingSettings && {processingSettings}), repositories:task.repositories ?? context.repositories ?? [],
    serviceState:status.state, processingMode,
  }});
  const receipt = await completeCreateBookPhase({directory,step:'resume-book'}, async () => status);
  return {handoffPath:handoff.path,completionPath:receipt.path,processingMode};
}

export async function completeCreateBookPhase({directory, step}, call, {checkPredecessor = false} = {}) {
  requireEvidence(steps.has(step), 'Unknown book phase');
  requireEvidence(/^tasks\/[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(directory || ''), 'Invalid task directory');
  const outputs = new Map();
  const artifact = async (file, label, digest) => {
    requireEvidence(typeof file === 'string' && file.startsWith(directory + '/') && !/[\\\0]/.test(file)
      && file.split('/').every(part => part && part !== '.' && part !== '..'), 'Missing or out-of-scope ' + label);
    try {
      const bytes = await fs.readFile(await insideRun(file));
      const fingerprint = sha256(bytes);
      requireEvidence(bytes.length && (digest === undefined || fingerprint === digest), 'Invalid or changed ' + label);
      outputs.set(file, {path:file, size:bytes.length, sha256:fingerprint});
      return bytes;
    } catch (error) {
      if (error.code === 'ENOENT') throw new Error('Missing ' + label);
      throw error;
    }
  };
  const json = async (...args) => JSON.parse(await artifact(...args));
  const handoffPath = directory + '/run-state/handoff.json';
  let handoffBytes = await artifact(handoffPath, 'handoff');
  const {step: savedStep, context: ctx} = JSON.parse(handoffBytes);
  const {task} = await json(directory + '/run-state/claimed.json', 'claim');
  requireEvidence(sameIdentity(task,ctx)
    && directory === 'tasks/' + task.taskId, 'Claim and handoff identify different requests');
  const {executionId, processingMode} = ctx;
  if (checkPredecessor && !['scriptahub.edit','scriptahub.animation'].includes(task.type)) {
    const predecessor = async phase => {
      const file = await insideRun(directory + '/run-state/completed/' + phase + '.json');
      const receipt = JSON.parse(await fs.readFile(file,'utf8'));
      requireEvidence(receipt.step === phase && receipt.status === 'completed' && sameIdentity(task, receipt),
        'Invalid completion receipt for ' + phase);
      return receipt;
    };
    if (step === 'translate-resources' || step === 'review-correct') {
      const editorial = await predecessor('process-content');
      if (step === 'translate-resources') {
        requireEvidence(editorial.nextEdgeId === 'editorial-to-translations', 'Translations were not routed for this request');
      } else if (editorial.nextEdgeId === 'editorial-to-translations') await predecessor('translate-resources');
      else requireEvidence(editorial.nextEdgeId === 'editorial-to-package', 'Package preparation was not routed');
    } else if (createBookPredecessor[step]) await predecessor(createBookPredecessor[step]);
  }
  const exportsNewPdf = ['scriptahub.book-proposal','scriptahub.fork'].includes(task.type);
  const status = await call('scriptahub_task_status', {executionId});
  requireEvidence(status.executionId === executionId && status.taskId === task.taskId, 'Service status identifies a different request');
  const state = status.state;
  const isTerminal = terminal.includes(state);
  const modeMatches = processingMode === 'process' ? state === 'running' && !status.publicationPending
    : processingMode === 'terminal' ? isTerminal
    : processingMode === 'publication-recovery' ? status.publicationPending === true
    : processingMode === 'cancel' && state === 'stop_requested' && !status.publicationPending;
  const publishing = step === 'publish-result' || step === 'submit-edit';
  const finishing = publishing || step === 'book-result';

  const savePackageHandoff = step === 'review-correct' && processingMode === 'process' && task.type === 'scriptahub.manuscript'
    && ['process-content', 'translate-resources'].includes(savedStep);
  if (finishing) {
    requireEvidence(status.publicationQueued || (isTerminal && (state !== 'completed' || (status.publication?.executionId === executionId
      && status.publication.bookId === task.bookId && /^[a-f0-9]{40}$/.test(status.publication.commit)))), 'Publication queue admission or cancellation is still unresolved');
    if (processingMode === 'process') requireEvidence(status.publicationQueued || state === 'completed', status.taskError || 'Publication was not queued');
    if (step === 'book-result') requireEvidence(savedStep === 'book-result', 'Save the single-book result in the handoff');
    if (publishing && processingMode !== 'terminal') requireEvidence(savedStep === step, 'Save the publication queue or terminal result');
  } else {
    requireEvidence(modeMatches, 'The saved processing mode does not match the current service state: ' + state);
    if (step === 'resume-book' || step === 'claim-edit') {
      requireEvidence(savedStep === step, 'Save the service state and processing mode in the handoff');
      if (step === 'claim-edit' && task.type !== 'scriptahub.animation' && processingMode === 'process') await json(directory + '/run-state/edit.json', 'approved edit snapshot');
    }
    else if (processingMode === 'process') {
      requireEvidence(savedStep === step || savePackageHandoff, 'Save the completed ' + step + ' handoff');
      await checkArtifacts();
    }
  }
  requireEvidence(handoffBytes.equals(await artifact(handoffPath, 'handoff')), 'Handoff changed during the completion check');
  if (savePackageHandoff) {
    await writeHandoff({directory, step, context: {
      executionId, runId: task.runId, taskId: task.taskId, bookId: task.bookId,
      readingRoutesInput: directory + '/review/reading-routes-input.json',
    }});
    handoffBytes = await artifact(handoffPath, 'package handoff');
  }
  const nextEdgeId = step === 'claim-edit' ? (task.type === 'scriptahub.animation' ? 'claim-to-animation' : 'claim-to-apply')
    : step === 'process-content' ? (processingMode === 'process' && ctx.translationRequest?.explicit
    && ctx.translationRequest.targets.length ? 'editorial-to-translations' : 'editorial-to-package') : undefined;
  return atomicJson(`${directory}/run-state/completed/${step}.json`, {
    step, status:'completed', taskId:task.taskId, executionId, runId:task.runId, bookId:task.bookId,
    processingMode, serviceState:state, completedAt:new Date().toISOString(),
    artifact: {path: handoffPath, sha256: sha256(handoffBytes)}, nextEdgeId, outputs:[...outputs.values()],
  });

  async function checkArtifacts() {
    if (step === 'prepare-edit-package') {
      await json(directory + '/run-state/edit.json', 'staged edition plan');
      return;
    }
    if (step === 'apply-edit' || step === 'export-edition-pdf') {
      requireEvidence(task.type === 'scriptahub.edit' && ctx.destination, 'Missing the pinned edition destination');
      const {editions} = await json(directory + '/run-state/edit.json', 'edition plan');
      requireEvidence(Array.isArray(editions) && editions.length, 'Missing the edition plan');
      const languages = new Set(editions.map(edition => edition.language));
      requireEvidence(Array.isArray(editions) && editions.length && languages.size === editions.length
        && task.requests.every(request => !request.language || languages.has(request.language)), 'Edition plan must cover each approved request language');
      for (const edition of editions) {
        const {language,baselineHtml,baselineSha256,candidateHtml,candidateSha256,changesPath,changesSha256} = edition;
        requireEvidence([baselineSha256,candidateSha256,changesSha256].every(digest => /^[a-f0-9]{64}$/.test(digest || '')), 'Missing edition asset hashes for ' + language);
        await artifact(baselineHtml, language + ' baseline HTML', baselineSha256);
        await artifact(candidateHtml, language + ' candidate HTML', candidateSha256);
        const changes = await json(changesPath, language + ' change plan', changesSha256);
        checkApprovedReplacements(task.requests,language,changes);
        if (step === 'export-edition-pdf') {
          const receipt = await json(edition.pdfExport, language + ' PDF receipt');
          const reused = receipt.status === 'reused';
          const pdfPath = reused ? receipt.path : edition.pdfPath;
          requireEvidence(pdfPath?.startsWith(directory+'/package/'), 'PDF must be staged inside the package for ' + language);
          const pdf = await artifact(pdfPath, language + ' PDF', receipt.sha256);
          const validSource = reused
            ? !task.editionCover && baselineSha256 === candidateSha256 && /^[a-f0-9]{64}$/.test(receipt.coverSha256 || '')
            : receipt.status === 'exported' && Number.isSafeInteger(receipt.pageCount) && receipt.pageCount > 0;
          requireEvidence(validSource && receipt.sourceSha256 === candidateSha256 && receipt.size === pdf.length
            && /^[a-f0-9]{64}$/.test(receipt.sha256 || '')
            && pdf.subarray(0,5).toString() === '%PDF-', 'PDF receipt differs from the edited edition for ' + language);
          if (reused) await artifact(edition.coverPath, language + ' unchanged cover', receipt.coverSha256);
        }
      }
      if (step === 'export-edition-pdf') {
        const prepared = await preparedPackage(directory,executionId,task.bookId);
        requireEvidence(prepared.pdfRequired === true, 'Verify the draft package with PDF required');
        await artifact(prepared.inventory.path,'draft inventory',prepared.inventory.sha256);
        await artifact(directory+'/run-state/package-check.json','draft package verification');
      }
      return;
    }
    if (step === 'prepare-animation' || step === 'validate-edit') {
      requireEvidence((step === 'prepare-animation') === (task.type === 'scriptahub.animation'), 'Incorrect edit route');
      await checkFinalApproval();
      return;
    }
    const primary = ctx.editorialSource;
    const direct = ctx.manuscriptEditions;
    requireEvidence(primary?.language && (!direct || Object.hasOwn(direct, primary.language)), 'Missing the pinned editorial source');
    if (task.type === 'scriptahub.book-proposal' && task.values?.bookLanguage) {
      requireEvidence(primary.language === task.values.bookLanguage,
        'The original book must use the language selected in the form: ' + task.values.bookLanguage);
    }
    const editions = Object.entries(direct ?? {[primary.language]: primary});
    const languageList = editions.map(([language]) => language);
    for (const [language, source] of editions) {
      requireEvidence(/^[a-f0-9]{64}$/.test(source.sha256), 'Missing source digest for ' + language);
      await artifact(source.path, language + ' source', source.sha256);
      if (task.type === 'scriptahub.manuscript' && step === 'prepare-manuscript') {
        const pdf = await artifact(source.referencePdf ?? ctx.referencePdf, language + ' reference PDF', source.referencePdfSha256);
        requireEvidence(pdf.subarray(0,5).toString() === '%PDF-', 'Invalid reference PDF for ' + language);
      }
      if (step === 'prepare-manuscript') {
        const reference = ctx.sourceAudits?.[language];
        const pdfPath = task.type === 'scriptahub.manuscript' ? source.referencePdf ?? ctx.referencePdf : null;
        const evidence = await verifySourceAudit(directory, source, reference, pdfPath);
        await artifact(reference.path, language + ' source audit', reference.sha256);
        if (evidence.jobPath) await artifact(evidence.jobPath, language + ' source audit job', reference.jobSha256);
      }
      if (roles.includes(step) || ['shared-editorial-analysis','process-content'].includes(step)) {
        const editorial = direct
          ? await readManuscriptEditorial(ctx, directory, language, file => artifact(file, language + ' editorial evidence'))
          : ctx;
        const required = step === 'process-content' ? roles : roles.includes(step) ? [step] : [];
        for (const role of required) {
          const result = editorial?.editorialResults?.[role];
          requireEvidence(result?.skill === role && result.sourceSha256 === source.sha256 && result.sourcePath === source.path
            && /^[a-f0-9]{64}$/.test(result.outputSha256) && /^[a-f0-9]{64}$/.test(result.receiptSha256), 'Missing accepted ' + role + ' for ' + language);
          await artifact(result.output, language + ' ' + role + ' output', result.outputSha256);
          const receipt = await json(result.receipt, language + ' ' + role + ' validation receipt', result.receiptSha256);
          requireEvidence(role === 'relevant-keywords' ? Number.isInteger(receipt.count) && receipt.count > 0 && receipt.keywords?.length === receipt.count
            : receipt.status === 'passed', 'Validation did not pass for ' + language + ' ' + role);
        }
        if (['shared-editorial-analysis','process-content','marketing-summary','short-description'].includes(step)) {
          const result = await sharedEditorial({executionId, directory, ...(direct && {language}), action: step === 'process-content' ? 'verify' : 'status'});
          requireEvidence(['complete','passed'].includes(result.status) && !result.needsHandoff
            && editorial?.sharedEditorialAnalysis?.sha256 === result.evidence?.sha256, 'Shared editorial analysis is incomplete for ' + language);
          await artifact(result.evidence.path, language + ' shared analysis', result.evidence.sha256);
          const projection = result.projections[step];
          if (projection) requireEvidence(!projection.needsValidation && !projection.pendingBatches.length, 'The ' + step + ' is not validated against the current analysis for ' + language);
        }
      }
    }
    if (step === 'process-content') {
      const destination = ctx.destination;
      requireEvidence(ctx.repositories?.includes(destination?.catalogue) && destination?.branch
        && destination.schemaVersion === 2
        && (destination.baseCommit === null || /^[a-f0-9]{40}$/.test(destination.baseCommit)), 'Missing verified publication destination');
      requireEvidence(typeof ctx.translationRequest?.explicit === 'boolean' && Array.isArray(ctx.translationRequest.targets)
        && (ctx.translationRequest.explicit || !ctx.translationRequest.targets.length), 'Missing or inconsistent translation decision');
      if (ctx.translationRequest.targets.length) await json(directory + '/editorial/translation-inputs.json', 'translation inputs');
    }
    if (step === 'translate-resources') {
      const targets = ctx.translationRequest?.targets || [];
      if (targets.length) {
        const {publishedLanguages, omitted} = ctx.translationOutcome ?? {};
        requireEvidence(Array.isArray(publishedLanguages) && Array.isArray(omitted) && languageList.every(language => publishedLanguages.includes(language))
          && targets.every(language => publishedLanguages.includes(language) !== omitted.some(item => item.language === language && item.reason?.trim())),
        'Missing translation outcomes for requested languages');
        await json(directory + '/translations/manifest.json', 'translation manifest');
      }
    }
    if (step === 'review-correct') {
      const inputs = await json(directory + '/review/reading-routes-input.json', 'staged reading inputs');
      const languages = ctx.publicationLanguages ?? languageList;
      requireEvidence(inputs.executionId === executionId && languages.every(language => inputs.editions?.[language]),
        'Staged readings must cover all included languages');
      const collectionFile = directory + '/package/' + inputs.collectionPath;
      const collection = await json(collectionFile, 'staged catalogue');
      const book = collection.books?.find(entry => entry.id === task.bookId);
      const bookPath = collection.schemaVersion === 2 && book?.path && path.posix.dirname(book.path);
      requireEvidence(bookPath?.startsWith('books/'), 'Missing staged book in the catalogue');
      const bookDirectory = path.posix.dirname(collectionFile) + '/' + bookPath;
      const artwork = artworkRequirement(task);
      for (const language of languages) {
        const input = inputs.editions[language];
        requireEvidence(input.fullContent !== input.comprehensiveSummary && input.shortDescription?.trim()
          && Array.isArray(input.aboutBook) && input.aboutBook.some(value => value?.trim()), 'Missing staged reading resources for ' + language);
        const files = [input.fullContent, input.comprehensiveSummary];
        if (artwork.required || input.cover !== undefined || input.thumbnail !== undefined) files.push(input.cover, input.thumbnail ?? input.cover);
        for (const file of files) {
          requireEvidence(typeof file === 'string' && file.split('/').every(part => part && part !== '.' && part !== '..'), 'Invalid staged resource for ' + language);
          const name = bookDirectory + '/' + file;
          await artifact(name, language + ' staged ' + file);
        }

      }
    }
    if (step === 'export-book-pdf') {
      const report = await json(directory + '/run-state/package-check.json', 'package verification');
      requireEvidence(report.ok && report.executionId === executionId && report.bookId === task.bookId && (report.draftOnly === true || (report.fileCount > 0
          && report.readingRoutesChecked === true && (!exportsNewPdf || report.pdfRequired === true)))
        && /^[a-f0-9]{64}$/.test(report.inventory?.sha256 || ''),
        'The staged publication package has no matching draft inventory');
      await json(report.inventory.path, 'draft inventory', report.inventory.sha256);
    }
    if (step === 'validate-final') await checkFinalApproval();
  }

  async function checkFinalApproval() {
    const validation = directory + '/validation/final-report.json';
    const inventory = directory + '/validation/verified-inventory.json';
    const report = await json(validation, 'final validation');
    requireEvidence(report.executionId === executionId && report.runId === task.runId && report.bookId === task.bookId
      && report.publicationPermitted === true && report.audit?.errorFindings === 0 && /^[a-f0-9]{64}$/.test(report.inventorySha256),
    'Missing final publication approval');
    const prepared = await preparedPackage(directory,executionId,task.bookId);
    requireEvidence(prepared.approval?.validation === validation && prepared.approval?.inventory === inventory
      && prepared.inventory.sha256 === report.draftInventorySha256, 'Final approval does not match the current prepared package');
    await artifact(prepared.inventory.path, 'draft inventory', report.draftInventorySha256);
    await artifact(inventory, 'approved inventory', report.inventorySha256);
    const staged = await json(directory + '/run-state/staged-publication.json', 'publication upload receipt');
    requireEvidence(staged.executionId === executionId && staged.inventorySha256 === report.inventorySha256,
      'The publication upload must match the validated inventory');
  }
}
