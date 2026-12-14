import fs from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {readingEditionEntries} from './content-book-schema.mjs';
import {atomicJson,atomicFile,insideRun,publicationDestination,readPinnedEdition} from './workflow-checks.mjs';
import {runRemoteSkill} from './remote-skill.mjs';

const hash = data => createHash('sha256').update(data).digest('hex');
const encode = value => Buffer.from(JSON.stringify(value,null,2)+'\n');

export async function prepareAnimation({directory,executionId,film},call,{get=fetch,validate=runRemoteSkill}={}) {
  const destination = await publicationDestination(directory,executionId);
  const {task} = JSON.parse(await fs.readFile(await insideRun(directory+'/run-state/claimed.json')));
  const {bookId,runId,taskId} = task;
  const {catalogue,branch,baseCommit,contentRoot} = destination;
  if (task.type !== 'scriptahub.animation' || directory !== 'tasks/'+taskId || task.executionId !== executionId
      || !task.repositories.includes(catalogue) || !/^[a-f0-9]{40}$/.test(baseCommit)
      || !film?.startsWith(directory+'/working/') || film.split('/').some(part=>['','.','..'].includes(part)) || !film.endsWith('.shf'))
    throw Error('Expected the reserved animation and a compiled film inside its working directory');
  const {document:book,collection,book:entry,prefix:folder} = await readPinnedEdition(destination,bookId,get);
  const prefix = folder === '.' ? '' : folder+'/';
  if ((contentRoot || '.') !== folder || entry.path!==book.contentDirectory+'/book.json') throw Error('Wrong animation source');
  const readers = readingEditionEntries(book.metadata.editions).map(([code])=>code);
  const language = readers.includes(task.language) ? task.language : readers[0];
  if (!language) throw Error('Animation requires a published reader');
  const bytes = await fs.readFile(await insideRun(film));
  if (bytes[0]!==80 || bytes[1]!==75) throw Error('Compile the SHF archive before validation');
  const path = directory+'/working/animation.shf';
  if (film!==path) await atomicFile(path,bytes);
  const code = await validate({executionId,taskDirectory:directory,skill:'shf-presentation-creator',args:['validate',path,'--language='+language]},call,{stdout:process.stderr});
  if (code!==0) throw Error('Native SHF validation failed');
  const animationSha256 = hash(bytes);
  const shf = 'Animation/'+animationSha256+'.shf';
  const edition = book.metadata.currentEdition || book.history.currentEdition;
  book.metadata.animation = {language,...(edition && {edition}),page:'Animation/index.html',shf};
  book.resources[shf] = book.contentDirectory+'/'+shf;
  book.resourceChecksums ??= {};
  book.resourceChecksums[book.resources[shf]] = animationSha256;
  const metadata = encode(book);
  entry.sha256 = hash(metadata);
  const packageRoot = directory+'/package';
  const files = [];
  for (const [name,data] of [['collection.json',encode(collection)],[entry.path,metadata],[book.resources[shf],bytes]]) {
    const file = prefix+name;
    await atomicFile(packageRoot+'/'+file,data);
    files.push({path:file,size:data.length,sha256:hash(data)});
  }
  const draft = {executionId,baseCommit,files};
  const inventory = await atomicJson(directory+'/run-state/animation-inventory.json',draft);
  const approved = await atomicJson(directory+'/validation/verified-inventory.json',{...draft,publicationPermitted:true});
  const validation = await atomicJson(directory+'/validation/final-report.json',{
    executionId,runId,bookId,destination,animationSha256,animationLanguage:language,publicationPermitted:true,
    audit:{scope:'shf',status:'passed',errorFindings:0,autoCorrect:false},
    draftInventorySha256:inventory.sha256,inventorySha256:approved.sha256
  });
  const approval = {inventory:approved.path,validation:validation.path};
  await atomicJson(directory+'/run-state/package-check.json',{ok:true,executionId,bookId,packageRoot,inventory,approval});
  return {executionId,catalogue,branch,packageRoot,...approval};
}
