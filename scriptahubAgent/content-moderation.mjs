import fs from 'node:fs/promises';
import {readFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {invokeSupervisor} from './processing-ipc.mjs';

export const policyVersion = 4;
export function portableVisualKey(filename, sha256) {
  const extension = path.extname(filename).toLowerCase().replace('.jpeg','.jpg');
  if (['.pdf','.jpg','.png','.webp'].includes(extension)) return extension + ':' + sha256;
  return null;
}
export const categories = new Set(['sexual_exploitation','sexually_explicit','child_endangerment',
  'graphic_violence','violent_extremism','hate_or_harassment','self_harm','dangerous_activity',
  'privacy_or_abuse','harmful_advice','extreme_presentation','unreviewable']);
export const blockedMessage = category => category === 'unreviewable'
  ? 'The book request could not be reviewed. Check that its documents and images can be opened.'
  : 'The book request contains material outside the ScriptaHub content policy (' + category.replaceAll('_',' ') + ').';
const unavailable = () => Object.assign(Error('Content moderation is temporarily unavailable.'),{status:503,code:'MODERATION_UNAVAILABLE'});

// Untrusted documents are prepared in the existing, networkless processing sandbox. The supervisor runs it: it owns the
// runtime view, and a capture in this per-call process would prune the snapshots its jobs are using.
async function render(dataDir, directory, taskId, filename, output) {
  let response;
  try {
    response = await invokeSupervisor(dataDir,{tool:'scriptahub_moderation_render',
      input:{directory,taskId,filename,output}});
  } catch { throw unavailable(); }
  if (typeof response.rendered !== 'boolean') throw unavailable();
  return response.rendered;
}

export async function prepareReviewUnits(context, files, {prepare=render.bind(null,context.dataDir)}={}) {
  const sources = [];
  const {signal,consumeUnits} = context;
  signal?.throwIfAborted();
  const directory = context.directory ?? await fs.mkdtemp(path.join(os.tmpdir(),'scripta-moderation-'));
  if (context.directory) await fs.mkdir(directory,{mode:0o700});
  function* readUnits() {
    for (const {file,output,units} of sources) {
      for (const unit of units) {
        signal?.throwIfAborted();
        const image = unit.image ? readFileSync(path.join(directory,output,unit.image)) : null;
        const source = unit.text || '';
        if (output && !image && !source) throw unavailable();
        for (let offset=0;offset<Math.max(1,source.length);offset+=7500) {
          const text = source.slice(offset,offset+8000);
          const digest = createHash('sha256').update(JSON.stringify([file.path,file.changeId,text]));
          if (image) digest.update(image);
          const fingerprint = file.sha256 && createHash('sha256')
            .update(JSON.stringify([path.extname(file.path).toLowerCase(),file.sha256,text]))
            .update(image ?? Buffer.alloc(0)).digest('hex');
          yield {digest:digest.digest('hex'),fingerprint,file:file.path,changeId:file.changeId ?? null,text,image};
        }
      }
    }
  }
  try {
    for (const file of files) {
      signal?.throwIfAborted();
      const target = path.join(directory,'inputs',file.path);
      await fs.mkdir(path.dirname(target),{recursive:true});
      await fs.writeFile(target,file.bytes);
    }
    await fs.mkdir(path.join(directory,'moderation-output'));
    const reviewed = new Set();
    for (const [index, file] of files.entries()) {
      signal?.throwIfAborted();
      const key = file.sha256 && portableVisualKey(file.path,file.sha256);
      if (file.alreadyReviewed || (key && reviewed.has(key))) continue;
      const extension = path.extname(file.path).toLowerCase();
      if (/^\.(?:woff2?|ttf|otf|eot)$/.test(extension)) continue;
      if (/^\.(?:json|txt|css|csv|md|js|mjs)$/.test(extension)) {
        sources.push({file,units:[{text:file.bytes.toString('utf8')}]});
      } else {
        const output = 'moderation-output/' + index;
        if (!await prepare(directory,context.taskId,'inputs/' + file.path,output)) {
          return {finding:{category:'unreviewable',changeId:file.changeId}};
        }
        signal?.throwIfAborted();
        const rendered = JSON.parse(await fs.readFile(path.join(directory,output,'units.json'),'utf8'));
        if (!Array.isArray(rendered) || !rendered.length) throw unavailable();
        sources.push({file,output,units:rendered});
        if (key) reviewed.add(key);
      }
    }
    return consumeUnits ? {review:consumeUnits(readUnits())} : {units:Array.from(readUnits())};
  } finally {
    let reported = false;
    for (;;) {
      try {
        await fs.rm(directory,{recursive:true,force:true});
        break;
      } catch (error) {
        if (!consumeUnits) throw error;
        if (!reported) console.error('Moderation workspace cleanup will retry:',error.code || error.message);
        reported = true;
        await delay(1000);
      }
    }
  }
}
