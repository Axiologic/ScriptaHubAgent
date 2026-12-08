import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { completeCreateBookPhase } from '../scripts/create-book-completion.mjs';
import { atomicJson, writeHandoff } from '../scripts/workflow-checks.mjs';

test('phase completion persists an identified handoff before the next phase reads it, without a runtime token', async t => {
  const previous = process.cwd();
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'book-handoff-'));
  process.chdir(root);
  t.after(async () => {
    process.chdir(previous);
    await fs.rm(root, {recursive:true, force:true});
  });
  const directory = 'tasks/one';
  const task = {taskId:'one', executionId:'execution-one', runId:'run-one', bookId:'book-one'};
  await atomicJson(directory + '/run-state/claimed.json', {task});
  const context = {...task, processingMode:'process', serviceState:'running'};
  const handoff = await writeHandoff({directory, step:'resume-book', context});
  const call = () => ({...task, state:'running'});
  const result = await completeCreateBookPhase({directory, step:'resume-book'}, call);
  assert.equal(result.path, directory + '/run-state/completed/resume-book.json');
  const receipt = JSON.parse(await fs.readFile(result.path));
  assert.equal(receipt.status, 'completed');
  for (const [key, value] of Object.entries(task)) assert.equal(receipt[key], value);
  assert.equal(receipt.processingMode, 'process');
  assert.deepEqual(receipt.artifact, {path:directory + '/run-state/handoff.json', sha256:handoff.sha256});
  assert.equal(JSON.parse(await fs.readFile(receipt.artifact.path)).context.serviceState, 'running');
  assert.ok(receipt.outputs.some(output => output.path === receipt.artifact.path && output.sha256 === receipt.artifact.sha256));

  const moderate = () => completeCreateBookPhase({directory, step:'moderate-submission'},
    tool => tool === 'scriptahub_task_moderate' ? {status:'passed'} : call());
  await assert.rejects(moderate, /Save the completed moderation handoff/);
  await writeHandoff({directory, step:'moderate-submission', context});
  const moderation = await moderate();
  assert.equal(JSON.parse(await fs.readFile(moderation.path)).step, 'moderate-submission');

  // Non-processing phases forward the same durable context without fabricating book artifacts.
  await writeHandoff({directory, step:'resume-book', context:{...context, processingMode:'cancel'}});
  const skipped = await completeCreateBookPhase({directory, step:'process-content'}, () => ({...task, state:'stop_requested'}));
  const forwarded = JSON.parse(await fs.readFile(skipped.path));
  assert.equal(forwarded.nextEdgeId, 'editorial-to-package');
  assert.equal(forwarded.processingMode, 'cancel');
  assert.equal(forwarded.status, 'completed');
});

test('edit entry, staging and publication save their own phase files', async t => {
  const previous = process.cwd();
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'edit-handoff-'));
  process.chdir(root);
  t.after(async () => {
    process.chdir(previous);
    await fs.rm(root, {recursive:true, force:true});
  });
  const directory = 'tasks/one';
  const task = {taskId:'one', executionId:'execution-one', runId:'run-one', bookId:'book-one', type:'scriptahub.edit'};
  const context = {...task, processingMode:'process'};
  await atomicJson(directory + '/run-state/claimed.json', {task});
  let state = 'running';
  const call = () => ({...task, state, publication:{executionId:task.executionId, bookId:task.bookId, commit:'a'.repeat(40)}});
  await writeHandoff({directory, step:'claim-edit', context});
  await assert.rejects(completeCreateBookPhase({directory, step:'claim-edit'}, call), /Missing approved edit snapshot/);
  await atomicJson(directory + '/run-state/edit.json', {requests:[]});
  for (const step of ['claim-edit', 'prepare-edit-package', 'submit-edit']) {
    await writeHandoff({directory, step, context});
    if (step === 'submit-edit') {
      await assert.rejects(completeCreateBookPhase({directory, step}, call), /still unresolved/);
      await assert.rejects(fs.access(directory + '/run-state/completed/' + step + '.json'), {code:'ENOENT'});
      state = 'completed';
    }
    const result = await completeCreateBookPhase({directory, step}, call);
    assert.equal(result.path, directory + '/run-state/completed/' + step + '.json');
    assert.equal(JSON.parse(await fs.readFile(result.path)).step, step);
  }
});

test('an unresolved publication does not issue a completion file', async t => {
  const previous = process.cwd();
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'book-completion-'));
  process.chdir(root);
  t.after(async () => {
    process.chdir(previous);
    await fs.rm(root, {recursive:true, force:true});
  });
  const directory = 'tasks/one', step = 'publish-result';
  const task = {taskId:'one', executionId:'execution-one', runId:'run-one', bookId:'book-one'};
  await atomicJson(directory + '/run-state/claimed.json', {task});
  await writeHandoff({directory, step:'validate-final', context:{...task, processingMode:'process'}});
  const call = (tool, input) => {
    if (tool === 'scriptahub_task_status') return {...task, state:'running'};
    assert.equal(tool, 'scriptahub_task_moderate');
    assert.deepEqual(input, {executionId:task.executionId, stage:'package', action:'status'});
    return {status:'pending', completedUnits:66};
  };
  await assert.rejects(completeCreateBookPhase({directory, step}, call), /still unresolved/);
  await assert.rejects(fs.stat(directory + '/run-state/completed/' + step + '.json'), {code:'ENOENT'});
});

test('final edition validation needs a moderation verdict for its exact inventory', async t => {
  const previous = process.cwd();
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'edition-completion-'));
  process.chdir(root);
  t.after(async () => {
    process.chdir(previous);
    await fs.rm(root, {recursive:true, force:true});
  });
  const directory = 'tasks/one', step = 'validate-edit';
  const task = {taskId:'one', executionId:'execution-one', runId:'run-one', bookId:'book-one'};
  await atomicJson(directory + '/run-state/claimed.json', {task});
  const context = {...task, processingMode:'process'};
  await writeHandoff({directory, step:'prepare-edit-package', context});
  const draft = await atomicJson(directory + '/run-state/draft-inventory.json',{files:['original']});
  const inventory = await atomicJson(directory + '/validation/verified-inventory.json', {});
  const validation = await atomicJson(directory + '/validation/final-report.json', {
    ...task, publicationPermitted:true, audit:{errorFindings:0}, draftInventorySha256:draft.sha256, inventorySha256:inventory.sha256
  });
  const prepared = {...task,ok:true,inventory:draft};
  const checkPath = directory + '/run-state/package-check.json';
  await atomicJson(checkPath,{...prepared,approval:{inventory:inventory.path,validation:validation.path}});
  let status = {status:'pending',completedUnits:3};
  const check = () => completeCreateBookPhase({directory, step},
    tool => tool === 'scriptahub_task_moderate' ? status : {...task,state:'running'});
  await assert.rejects(check, /Save the completed validate-edit handoff/);
  await writeHandoff({directory, step, context});
  await assert.rejects(check, /matching moderation verdict/);
  status = {status:'passed',inventorySha256:'a'.repeat(64)};
  await assert.rejects(check, /matching moderation verdict/);
  status.inventorySha256 = inventory.sha256;
  assert.equal((await check()).path,directory+'/run-state/completed/'+step+'.json');
  const replacement = await atomicJson(draft.path,{files:['replacement']});
  await assert.rejects(check,/draft inventory changed/);
  await atomicJson(checkPath,{...prepared,inventory:replacement});
  await assert.rejects(check,/does not match the current prepared package/);
});

test('multilingual summary requires the accepted output and passing receipt for every source', async t => {
  const previous = process.cwd();
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'book-completion-'));
  process.chdir(root);
  t.after(async () => {
    process.chdir(previous);
    await fs.rm(root, {recursive:true, force:true});
  });
  const step = 'comprehensive-summary', directory = 'tasks/one';
  const task = {taskId:'one', executionId:'execution-one', runId:'run-one', bookId:'book-one'};
  const call = async (tool, input) => tool === 'scriptahub_task_moderate' ? {status:input.file ? 'passed' : 'idle'} : {...task, state:'running'};
  const write = async (file, value) => {
    const name = directory + '/' + file;
    await fs.mkdir(path.dirname(name), {recursive:true});
    await fs.writeFile(name, value);
    return {path:name, sha256:createHash('sha256').update(value).digest('hex')};
  };
  await atomicJson(directory + '/run-state/claimed.json', {task});
  const sources = Object.fromEntries(await Promise.all(['en','ro'].map(async language => [
    language, {...await write('sources/' + language + '.html', language), language,
      referencePdf:directory + '/sources/' + language + '.pdf', referencePdfSha256:'a'.repeat(64)},
  ])));
  const ctx = {...task, processingMode:'process', editorialSource:sources.en, manuscriptEditions:sources, manuscriptEditorial:{}};
  const save = () => writeHandoff({directory, step, context:ctx});
  const check = () => completeCreateBookPhase({directory, step}, call);
  const addResult = async language => {
    const output = await write('editorial/' + language + '.html', 'summary ' + language);
    const receipt = await atomicJson(directory + '/editorial/' + language + '.json', {status:'passed'});
    ctx.manuscriptEditorial[language] = {editorialResults:{[step]:{
      skill:step, sourcePath:sources[language].path, sourceSha256:sources[language].sha256,
      output:output.path, outputSha256:output.sha256, receipt:receipt.path, receiptSha256:receipt.sha256,
    }}};
  };
  await addResult('en');
  await save();
  await assert.rejects(check, /Missing accepted comprehensive-summary for ro/);
  await assert.rejects(fs.access(directory + '/run-state/completed/' + step + '.json'), {code:'ENOENT'});
  await addResult('ro');
  await save();
  await check();
  await fs.writeFile(directory + '/editorial/ro.html', 'changed');
  await assert.rejects(check, /changed ro comprehensive-summary output/);

  task.type = 'scriptahub.manuscript';
  await atomicJson(directory + '/run-state/claimed.json', {task});
  const bookDirectory = 'package/books/book-one';
  const routes = {executionId: task.executionId, collectionPath: 'collection.json', editions: {}};
  for (const [language, source] of Object.entries(sources)) {
    const pdf = '%PDF-' + language;
    source.referencePdfSha256 = createHash('sha256').update(pdf).digest('hex');
    await write(bookDirectory + '/' + language + '/book.pdf', pdf);
    await write(bookDirectory + '/' + language + '/full.html', language);
    await write(bookDirectory + '/' + language + '/summary.html', 'summary ' + language);
    await write(bookDirectory + '/' + language + '/cover.svg', '<svg/>');
    routes.editions[language] = {
      fullContent: language + '/full.html', comprehensiveSummary: language + '/summary.html',
      shortDescription: language, aboutBook: [language], cover: language + '/cover.svg',
    };
  }
  const handoffPath = directory + '/run-state/handoff.json';
  // This is a separate fixture handoff with its own pinned PDF digests.
  await atomicJson(handoffPath, {step: 'process-content', context: ctx});
  await atomicJson(directory + '/package/collection.json', {
    schemaVersion: 2, books: [{id: task.bookId, path: 'books/book-one/book.json'}],
  });
  const review = () => completeCreateBookPhase({
    directory, step: 'review-correct',
  }, call);
  await assert.rejects(review, /Missing staged reading inputs/);
  await atomicJson(directory + '/review/reading-routes-input.json', routes);
  await write(bookDirectory + '/ro/book.pdf', '%PDF-changed');
  await assert.rejects(review, /changed ro staged PDF/);
  assert.equal(JSON.parse(await fs.readFile(handoffPath, 'utf8')).step, 'process-content');
  await write(bookDirectory + '/ro/book.pdf', '%PDF-ro');
  await review();
  const saved = JSON.parse(await fs.readFile(handoffPath, 'utf8'));
  assert.equal(saved.step, 'review-correct');
  assert.equal(saved.context.readingRoutesInput, directory + '/review/reading-routes-input.json');
  await review();

  task.type = 'scriptahub.book-proposal';
  const draft = {...await write('sources/generated.html', '<main>The book</main>'), language:'en'};
  const baseline = await write('sources/layout-baseline.html', '<main>The book</main>');
  await atomicJson(directory + '/run-state/claimed.json', {task});
  const draftContext = {...task, processingMode:'process', editorialSource:draft};
  await atomicJson(handoffPath, {step:'prepare-manuscript', context:draftContext});
  const completeDraft = () => completeCreateBookPhase({
    directory, step: 'prepare-manuscript',
  }, call);
  await assert.rejects(completeDraft, /Missing source audit for en/);
  task.values = {bookLanguage:'fr'};
  await atomicJson(directory + '/run-state/claimed.json', {task});
  await assert.rejects(completeDraft, /must use the language selected in the form: fr/);
  task.values.bookLanguage = 'en';
  await atomicJson(directory + '/run-state/claimed.json', {task});
  const candidate = {file: await fs.realpath(draft.path), sha256:draft.sha256};
  const report = await atomicJson(directory + '/validation/source-layout/en/report.json', {
    scope:'edition_layout_regression', status:'passed', autoCorrect:false, approvedChanges:0, generatedHtml:{resources:[]},
    findings:[], errorFindings:0, existingFindings:0,
    baseline:{file:await fs.realpath(baseline.path), sha256:baseline.sha256}, candidate, inputs:[candidate],
  });
  draftContext.sourceAudits = {en:report};
  await atomicJson(handoffPath, {step:'prepare-manuscript', context:draftContext});
  await completeDraft();
  await write('sources/generated.html', '<main>Changed after audit</main>');
  await assert.rejects(completeDraft, /changed en source/);
});
