import {translationOutcomeMessage} from './translation-outcome.mjs';
import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { PublicationTransfer, packagePath, sha256, publicationError as fail } from './publication-transfer.mjs';
import { publicationTarget, checkPublicationPackage, previousEditionPaths, verifyCatalogueBranch } from './publication-policy.mjs';
import { publicationGit, writePackageFile, gitObjectId as objectId } from './publication-git.mjs';
import { requireNoActiveProcessing } from './processing-store.mjs';
import { withContentClone, stageContentTree } from './content-clone.mjs';

const leaseMs = 600000;
const retryMs = 3000;
const refName = branch => 'refs/heads/' + branch;
export const catalogueRefreshFile = 'catalogue-refresh.json';

function verifyCommitObject(encoded, tree, parent) {
  if (typeof encoded !== 'string' || encoded.length > 16384 || !/^[a-zA-Z0-9+/]+={0,2}$/.test(encoded)) fail('Invalid publication commit object');
  const bytes = Buffer.from(encoded, 'base64');
  const message = bytes.toString('utf8');
  const boundary = message.indexOf('\n\n');
  const headers = message.slice(0, boundary).split('\n');
  const parents = headers.filter(header => header.startsWith('parent '));
  if (boundary < 0 || headers[0] !== 'tree ' + tree || !isDeepStrictEqual(parents,parent ? ['parent ' + parent] : [])) {
    fail('The commit does not match the validated publication tree and parent');
  }
  return objectId('commit', bytes);
}
class BranchMoved extends Error {}
class PublicationConflict extends Error {}

export class TaskPublication extends PublicationTransfer {
  constructor(service, { gitFactory = publicationGit, workspaceRoot = process.env.WORKSPACE_PATH } = {}) {
    super(service);
    this.gitFactory = gitFactory;
    this.workspaceRoot = workspaceRoot;
  }
  async publish(executor, { executionId, action = 'prepare', tree: requestedTree, commitObject, file, offset, author }, config) {
    if (action === 'list') return this.listQueued(executor);
    if (['enqueue','ready','begin','start-push','rejected','reconcile'].includes(action)) {
      return this.queuedPublication(executor,{executionId,action,commit:requestedTree,author},config);
    }
    const execution = this.service.execution(executor, executionId);
    const row = this.row(executionId);
    if (row?.queued_at != null) {
      if (action === 'confirm') return this.queuedPublication(executor,{executionId,action:'reconcile'},config);
      fail('Use the scheduled publication queue for this execution',409);
    }
    if (action === 'read') return this.readFile(executor, executionId, row, requestedTree, file, offset, config);
    if (row?.receipt) return this.complete(executor, executionId, JSON.parse(row.receipt));
    if (execution.finished_at) return this.service.status(executor, { executionId });
    if (!(execution.state === 'stop_requested' && (row?.commit_id || row?.retry_at != null))) this.running(executor, executionId);
    if (!row) fail('No validated package has been registered', 409);
    if (!['prepare','authorize','confirm'].includes(action)) fail('Invalid publication action');
    if (action === 'authorize' && (!row.tree_id || row.tree_id !== requestedTree)) return this.service.status(executor, {executionId});
    const candidateCommit = action === 'authorize' ? verifyCommitObject(commitObject,row.tree_id,row.commit_base) : null;
    const manifest = JSON.parse(row.manifest);
    const target = publicationTarget(manifest.catalogue, manifest.branch);
    const authorized = config.repositories.includes(manifest.catalogue);
    if (!authorized && row.retry_at === null && !row.commit_id) fail('Publication destination is no longer authorized', 403);
    // Verify a first submission before queuing it. An incomplete upload can still be resumed.
    const readPackage = () => new Map(manifest.files.map(entry => [entry.path, this.bytes(executionId,entry)]));
    const packageBytes = row.retry_at === null && !row.tree_id && !row.commit_id ? readPackage() : null;
    const owner = crypto.randomUUID();
    const key = JSON.stringify([target.remote.toLowerCase(), target.branch]);
    const claim = this.store.transaction(() => {
      const current = this.service.execution(executor,executionId);
      const saved = this.row(executionId);
      if (current.finished_at || saved.receipt) return 'finished';
      if (saved.queued_at !== null) return 'queued';
      requireNoActiveProcessing(this.store, executionId);
      if (!(current.state === 'stop_requested' && (saved.commit_id || saved.retry_at !== null))) this.running(executor,executionId);
      const now = Date.now();
      if (saved.lease_until > now) return 'queued';
      this.store.db.prepare('UPDATE task_publications SET target_key=?,retry_at=COALESCE(retry_at,?) WHERE execution_id=?')
        .run(key, now, executionId);
      const busy = this.store.db.prepare(`SELECT 1 FROM task_publications WHERE target_key=? AND execution_id<>?
        AND lease_until>? LIMIT 1`).get(key,executionId,now);
      if (busy) {
        this.store.db.prepare('UPDATE task_publications SET retry_at=? WHERE execution_id=?').run(now + retryMs,executionId);
        return 'queued';
      }
      this.store.db.prepare('UPDATE task_publications SET lease_owner=?,lease_until=? WHERE execution_id=?')
        .run(owner,now + leaseMs,executionId);
      return 'claimed';
    });
    if (claim === 'finished') {
      const saved = this.row(executionId);
      return saved.receipt ? this.complete(executor,executionId,JSON.parse(saved.receipt)) : this.service.status(executor,{executionId});
    }
    if (claim === 'queued') return this.service.status(executor,{executionId});

    const update = (fields, ...values) => {
      if (this.store.db.prepare(`UPDATE task_publications SET ${fields} WHERE execution_id=? AND lease_owner=?`)
        .run(...values,executionId,owner).changes !== 1) fail('Publication ownership changed',409);
    };
    const clearCommit = () => update('commit_id=NULL,commit_base=NULL,push_state=NULL,tree_id=NULL,commit_object=NULL');
    const defer = () => {
      update('retry_at=?',Date.now() + retryMs);
      return this.service.status(executor,{executionId});
    };
    const stopped = () => this.service.execution(executor,executionId).state === 'stop_requested';
    const finish = message => {
      const state = stopped() ? 'cancelled' : 'failed';
      const detail = state === 'cancelled' ? { result: 'Publication cancelled before a push took effect.' } : { error: message };
      return this.service.finish(executor,{executionId,state,...detail},{publicationOwner:owner});
    };
    const directory = path.join(this.service.dataDir, 'publications', executionId);
    try {
      let saved = this.row(executionId);
      if ((!saved.commit_id || saved.push_state === 'prepared') && (stopped() || !authorized)) {
        clearCommit();
        return finish('Publication destination is no longer authorized');
      }
      requireNoActiveProcessing(this.store, executionId);
      if (!saved.tree_id && !saved.commit_id) {
        if (action !== 'prepare') return this.service.status(executor,{executionId});
        update('lease_until=?',Date.now() + leaseMs);
        await fs.rm(directory, { recursive: true, force: true });
      }
      const runGit = await this.gitFactory(directory);
      const git = async (...args) => {
        update('lease_until=?',Date.now() + leaseMs);
        return runGit(...args);
      };
      const ref = refName(target.branch);
      if (!saved.tree_id && !saved.commit_id) {
        const {tree, head} = await this.prepareTree(git,directory,manifest,target,packageBytes || readPackage(),() => this.running(executor,executionId));
        update("tree_id=?,commit_base=?,push_state='prepared'",tree,head);
        saved = this.row(executionId);
      }

      const commit = saved.commit_id;
      const parent = saved.push_state === null ? manifest.baseCommit : saved.commit_base;
      const confirm = async () => {
        const refs = await git('ls-remote','origin');
        const head = remoteHead(refs,target.branch);
        if (head === commit) return { head, published: true };
        if (!head || head === parent) return { head, refs, published: false, superseded: false };
        const shallow = await fs.stat(path.join(directory,'.git/shallow')).then(() => true,error => {
          if (error.code === 'ENOENT') return false;
          throw error;
        });
        await git('fetch','--filter=blob:none',...(shallow ? ['--unshallow'] : []),'origin',ref);
        const fetched = await git('rev-parse','FETCH_HEAD');
        const present = await git('cat-file','-t',commit).catch(error => {
          if (error.gitExitCode === 128) return '';
          throw error;
        });
        if (present === 'commit' && await ancestor(git,commit,fetched)) return { head: fetched, published: true };
        // Once a competing commit has advanced from our parent, an old normal
        // push cannot take effect. A missing branch or rewrite is inconclusive.
        const superseded = fetched !== parent && (parent === null || await ancestor(git,parent,fetched));
        return { head: fetched, refs, published: false, superseded };
      };
      let confirmed;
      if (saved.push_state === 'prepared') {
        const refs = await git('ls-remote','origin');
        if (remoteHead(refs,target.branch) !== parent || (!parent && refs)) {
          clearCommit();
          if (stopped()) return finish();
          return defer();
        }
        verifyCatalogueBranch(manifest.catalogue,target.branch,refs);
        if (stopped() || !authorized) {
          clearCommit();
          return finish('Publication destination is no longer authorized');
        }
      } else {
        confirmed = await confirm();
        if (!confirmed.published && saved.push_state === 'accepted') return defer();
        if (!confirmed.published && confirmed.superseded) {
          clearCommit();
          if (stopped() || !authorized) return finish('Publication destination is no longer authorized');
          return defer();
        }
        if (!confirmed.published && (confirmed.head !== parent || stopped() || !authorized)) return defer();
      }
      if (!confirmed?.published) {
        if (action === 'confirm') return defer();
        if (!saved.tree_id || (action === 'authorize' && requestedTree !== saved.tree_id)) return defer();
        if (confirmed) {
          verifyCatalogueBranch(manifest.catalogue,target.branch,confirmed.refs);
          if (!confirmed.head && confirmed.refs) return defer();
        }
        if (action === 'prepare') {
          const files = await Promise.all(manifest.files.map(async ({path: name}) => {
            const entry = await fs.stat(path.join(directory,name));
            return {path:name,size:entry.size};
          }));
          return {...this.service.status(executor,{executionId}),
            push: {repository:target.remote, branch:target.branch, tree:saved.tree_id, parent, files,
              ...(commit && {commit, commitObject:saved.commit_object})}};
        }
        if (commit && candidateCommit !== commit) return defer();
        this.store.transaction(() => {
          requireNoActiveProcessing(this.store, executionId);
          this.running(executor,executionId);
          update("commit_id=?,commit_object=?,push_state='attempting',lease_until=?",candidateCommit,commitObject,Date.now() + leaseMs);
        });
        return {...this.service.status(executor,{executionId}),authorizedCommit:candidateCommit};
      }
      const receipt = { executionId, bookId: manifest.bookId, repository: target.remote, branch: target.branch,
        commit, packageDigest: saved.digest, publishedAt: new Date().toISOString() };
      update('receipt=?',JSON.stringify(receipt));
      return this.complete(executor,executionId,receipt);
    } catch (error) {
      const saved = this.row(executionId);
      if (saved.receipt || this.service.execution(executor,executionId).finished_at) throw error;
      const uncertain = saved.commit_id && saved.push_state !== 'prepared';
      if (uncertain || error instanceof BranchMoved || error.status >= 500) return defer();
      if (saved.tree_id || saved.commit_id) clearCommit();
      if (stopped() || error instanceof PublicationConflict || (row.retry_at !== null && error.status >= 400)) return finish(error.message);
      update('retry_at=NULL');
      throw error;
    } finally {
      this.store.db.prepare('UPDATE task_publications SET lease_until=0,lease_owner=NULL WHERE execution_id=? AND lease_owner=?').run(executionId,owner);
    }
  }

  queueRows(executor) {
    return this.store.db.prepare(`SELECT p.*,e.executor_agent_id,t.state FROM task_publications p
      JOIN task_executions e ON e.id=p.execution_id JOIN tasks t ON t.id=e.task_id
      WHERE e.executor_agent_id=? AND e.finished_at IS NULL AND p.queued_at IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM tasks t JOIN intake_holds h ON h.submission_id=t.change_id OR h.submission_id IN (SELECT tc.change_id FROM task_changes tc WHERE tc.task_id=t.id) WHERE t.id=e.task_id)
      ORDER BY p.queued_at,p.rowid`).all(executor);
  }

  listQueued(executor) {
    const pending = this.store.db.prepare(`SELECT p.execution_id FROM task_publications p
      JOIN task_executions e ON e.id=p.execution_id WHERE e.executor_agent_id=? AND e.finished_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM tasks t JOIN intake_holds h ON h.submission_id=t.change_id OR h.submission_id IN (SELECT tc.change_id FROM task_changes tc WHERE tc.task_id=t.id) WHERE t.id=e.task_id)
      AND p.queued_at IS NULL AND (p.retry_at IS NOT NULL OR p.receipt IS NOT NULL)
      ORDER BY p.rowid`).all(executor);
    return {executions:[...pending,...this.queueRows(executor)].map(row => row.execution_id)};
  }

  // Internal admission only. Callers must supply the identity they independently validated.
  enqueueOnly(executor, {executionId, packageDigest, catalogue, branch, author}, config) {
    return this.store.transaction(() => {
      this.running(executor, executionId);
      const row = this.row(executionId);
      if (!row || row.digest !== packageDigest || sha256(row.manifest) !== packageDigest) fail('Publication package changed',409);
      const manifest = JSON.parse(row.manifest);
      if (manifest.executionId !== executionId || manifest.catalogue !== catalogue || manifest.branch !== branch
        || !config.repositories.includes(catalogue)) fail('Publication destination changed',409);
      const target = publicationTarget(catalogue,branch);
      const key = JSON.stringify([target.remote.toLowerCase(),target.branch]);
      if (row.receipt || row.lease_until > Date.now()) fail('Publication is unavailable',409);
      requireNoActiveProcessing(this.store,executionId);
      if (!Array.isArray(manifest.files) || !manifest.files.length) fail('Invalid publication inventory',409);
      const seen = new Set();
      for (const entry of manifest.files) {
        packagePath(entry.path);
        if (seen.has(entry.path) || !Number.isSafeInteger(entry.size) || entry.size < 0 || !/^[a-f0-9]{64}$/.test(entry.sha256 || '')) fail('Invalid publication inventory',409);
        seen.add(entry.path);
        this.bytes(executionId,entry);
      }
      const uploaded = this.store.db.prepare('SELECT DISTINCT file_path FROM task_publication_chunks WHERE execution_id=?').all(executionId);
      if (uploaded.some(({file_path}) => !seen.has(file_path))) fail('Invalid publication inventory',409);
      if (row.queued_at !== null) {
        if (row.target_key !== key) fail('Publication destination changed',409);
        return;
      }
      const db = this.store.db;
      const time = Math.max(Date.now(),(db.prepare('SELECT max(queued_at) AS time FROM task_publications').get().time ?? 0)+1);
      db.prepare('UPDATE task_publications SET queued_at=?,retry_at=?,target_key=?,author=? WHERE execution_id=? AND queued_at IS NULL')
        .run(time,time,key,author ? JSON.stringify(author) : null,executionId);
    });
  }

  async queuedPublication(executor,{executionId,action,commit,author},config) {
    const execution = this.service.execution(executor,executionId);
    let row = this.row(executionId);
    const status = () => this.service.status(executor,{executionId});
    if (row?.receipt) return this.complete(executor,executionId,JSON.parse(row.receipt));
    if (execution.finished_at) return status();
    if (!row) fail('No validated package has been registered',409);
    const manifest = JSON.parse(row.manifest);
    const target = publicationTarget(manifest.catalogue,manifest.branch);
    const authorized = config.repositories.includes(manifest.catalogue);
    const db = this.store.db;
    if (author && (typeof author.name !== 'string' || typeof author.email !== 'string'
      || !author.name.trim() || !author.email.trim() || /[<>\r\n\0]/.test(author.name + author.email))) fail('Configure the robot Git name and email',409);
    if ((action === 'enqueue' || (action === 'ready' && row.retry_at !== null)) && row.queued_at === null) {
      if (execution.state === 'running') {
        if (row.lease_until > Date.now()) return status();
        this.enqueueOnly(executor,{executionId,packageDigest:row.digest,catalogue:manifest.catalogue,branch:manifest.branch,author},config);
      } else {
      this.store.transaction(() => {
        if (!(row.retry_at !== null && execution.state === 'stop_requested')) this.running(executor,executionId);
        if (this.row(executionId).lease_until > Date.now()) return;
        requireNoActiveProcessing(this.store,executionId);
        if (!authorized) fail('Publication destination is no longer authorized',403);
        for (const entry of manifest.files) this.bytes(executionId,entry);
        const time = Math.max(Date.now(),(db.prepare('SELECT max(queued_at) AS time FROM task_publications').get().time ?? 0)+1);
        db.prepare(`UPDATE task_publications SET queued_at=?,retry_at=?,target_key=?,author=? WHERE execution_id=? AND queued_at IS NULL`)
          .run(time,time,JSON.stringify([target.remote.toLowerCase(),target.branch]),author ? JSON.stringify(author) : null,executionId);
      });
      }
      row = this.row(executionId);
      if (row.queued_at === null) return status();
    }
    if (row.queued_at === null) fail('Publication has not been queued',409);
    const queue = () => this.queueRows(executor).filter(item => item.target_key === row.target_key);
    if (action === 'rejected') {
      db.prepare(`UPDATE task_publications SET push_state='prepared' WHERE execution_id=? AND commit_id=?
        AND push_state='attempting' AND receipt IS NULL`).run(executionId,commit);
      return status();
    }
    if (action === 'begin' || action === 'start-push') {
      return this.store.transaction(() => {
        const first = queue().find(item => !item.receipt && item.state === 'running'
          && config.repositories.includes(JSON.parse(item.manifest).catalogue));
        if (!authorized || first?.execution_id !== executionId || first.commit_id !== commit) return status();
        requireNoActiveProcessing(this.store,executionId);
        if (action === 'start-push') {
          db.prepare("UPDATE task_publications SET push_state='attempting' WHERE execution_id=?").run(executionId);
        }
        return {...status(),authorizedCommit:commit,wasAttempting:first.push_state === 'attempting'};
      });
    }

    try {
      const result = await withContentClone(this.workspaceRoot,target.remote,this.gitFactory,async clone => {
        const {git} = clone;
        const refs = await git('ls-remote','origin');
        const head = remoteHead(refs,target.branch);
        if (head) {
          const local = await git('cat-file','-t',head).catch(error => {if (error.gitExitCode === 128) return ''; throw error;});
          if (local !== 'commit') {
            await git('fetch','--no-tags','origin',refName(target.branch));
            if (await git('rev-parse','FETCH_HEAD') !== head) return status();
          }
        }
        const rows = queue();
        let parent = head;
        for (const item of rows) {
          const id = item.execution_id;
          const previous = JSON.parse(item.manifest);
          const targetRef = 'refs/scriptahub/publications/'+id;
          const commitFound = item.commit_id && head && (item.commit_id === head ||
            (await git('cat-file','-t',item.commit_id).catch(error => {if (error.gitExitCode === 128) return ''; throw error;})) === 'commit'
            && await ancestor(git,item.commit_id,head));
          if (item.receipt || (item.push_state === 'attempting' && commitFound)) {
            const receipt = item.receipt ? JSON.parse(item.receipt) : {executionId:id,bookId:previous.bookId,
              repository:target.remote,branch:target.branch,commit:item.commit_id,packageDigest:item.digest,publishedAt:new Date().toISOString()};
            db.prepare('UPDATE task_publications SET receipt=? WHERE execution_id=?').run(JSON.stringify(receipt),id);
            await this.complete(executor,id,receipt);
            await clone.writePublicationRef(id);
            continue;
          }
          const mayStillPublish = item.push_state === 'attempting' && !(head && head !== item.commit_base
            && (item.commit_base === null || await ancestor(git,item.commit_base,head)));
          const withdrawn = item.state === 'stop_requested' || !config.repositories.includes(previous.catalogue);
          // Keep the uncertain receipt check, but let a later normal push compete on the
          // original parent. Only one can advance it; the next remote read settles the stop.
          if (mayStillPublish && withdrawn) continue;
          if (mayStillPublish && item.commit_base !== head) break;
          const abandon = async message => {
            const outcome = item.state === 'stop_requested'
              ? {state:'cancelled',result:'Cancelled before publication.'}
              : {state:'failed',error:message};
            this.service.finish(executor,{executionId:id,...outcome},{abandonQueuedPublication:true});
            await clone.writePublicationRef(id);
          };
          if (withdrawn) {
            await abandon('Publication destination is no longer authorized');
            continue;
          }
          if (action === 'reconcile') break;
          if (!head && refs) {
            await abandon('The destination branch disappeared or does not exist');
            continue;
          }
          verifyCatalogueBranch(previous.catalogue,previous.branch,refs);
          let staged = item.commit_id && item.commit_base === parent
            && await git('rev-parse','--verify',targetRef).catch(error => {if (error.gitExitCode === 128) return ''; throw error;}) === item.commit_id
            ? {commit:item.commit_id,tree:item.tree_id} : null;
          if (!staged) {
            if (mayStillPublish && !item.commit_object) throw Error('The possibly pushed commit is missing from the workspace clone');
            const identity = item.author ? JSON.parse(item.author) : author;
            if (!identity) return {...status(),preparationError:'Configure the robot Git name and email in RoboTeam.'};
            try {
              const packageBytes = new Map(previous.files.map(entry => [entry.path,this.bytes(id,entry)]));
              const {bytes,editable} = await this.verifiedTreeInputs(git,previous,publicationTarget(previous.catalogue,previous.branch),packageBytes,parent);
              const retained = mayStillPublish && item.commit_object
                ? {commit:item.commit_id,object:item.commit_object} : null;
              staged = await stageContentTree(clone,bytes,editable,parent,identity,id,retained);
              if (!staged) throw new PublicationConflict('The publication does not contain any changes');
              // The ref keeps the committed bytes reachable across restarts.
              await clone.writePublicationRef(id,staged.commit);
              db.prepare(`UPDATE task_publications SET commit_id=?,tree_id=?,commit_base=?,commit_object=NULL,push_state=?,author=COALESCE(author,?)
                WHERE execution_id=?`).run(staged.commit,staged.tree,parent,retained ? 'attempting' : 'prepared',JSON.stringify(identity),id);
            } catch (error) {
              if (!(error instanceof PublicationConflict) && !error.status) throw error;
              if (error.status >= 500) throw error;
              await abandon(error.message);
              continue;
            }
          }
          if (action === 'ready') {
            if (id !== executionId || parent !== head) return status();
            return {...status(),push:{repository:target.remote,branch:target.branch,commit:staged.commit,
              checkout:clone.directory,relativeCheckout:clone.relative}};
          }
          parent = staged.commit;
          if (id === executionId) break;
        }
        return status();
      });
      return result ?? status();
    } catch (error) {
      if (action !== 'enqueue') throw error;
      // Queue admission has committed. The publisher will retry local preparation.
      return {...status(),preparationError:error.message};
    }
  }

  async readFile(executor, executionId, row, tree, name, offset, config) {
    this.running(executor, executionId);
    if (!row || !tree || row.tree_id !== tree || row.receipt) fail('Publication tree is unavailable',409);
    const manifest = JSON.parse(row.manifest);
    if (!config.repositories.includes(manifest.catalogue) || !manifest.files.some(file => file.path === name)) {
      fail('Publication file is unavailable',403);
    }
    if (!Number.isSafeInteger(offset) || offset < 0) fail('Invalid publication file offset');
    const file = await fs.open(path.join(this.service.dataDir,'publications',executionId,name), constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const {size} = await file.stat();
      if (offset >= size) fail('Invalid publication file offset');
      const buffer = Buffer.alloc(Math.min(32768, size - offset));
      const {bytesRead} = await file.read(buffer, 0, buffer.length, offset);
      if (this.row(executionId)?.tree_id !== tree || bytesRead !== buffer.length) fail('Publication tree changed',409);
      return {tree, size, offset, data:buffer.toString('base64')};
    } finally { await file.close(); }
  }

  async prepareTree(git,directory,manifest,target,packageBytes,requireRunning) {
    const ref = refName(target.branch);
    await git('init', '--initial-branch=' + target.branch);
    await git('check-ref-format',ref);
    await git('remote', 'add', 'origin', target.remote);
    const refs = await git('ls-remote','origin');
    verifyCatalogueBranch(manifest.catalogue,target.branch,refs);
    const head = remoteHead(refs,target.branch);
    if (!head && (manifest.baseCommit || refs)) throw new PublicationConflict('The destination branch disappeared or does not exist');
    const base = manifest.baseCommit;
    if (head) {
      await git('fetch','--filter=blob:none',...(head === base ? ['--depth=1'] : []),'origin',ref);
      if (await git('rev-parse','FETCH_HEAD') !== head) throw new BranchMoved();
      if (base && head !== base) {
        const baseExists = await git('cat-file','-t',base).catch(error => {
          if (error.gitExitCode === 128) return '';
          throw error;
        });
        if (baseExists !== 'commit' || !await ancestor(git,base,head)) {
          throw new PublicationConflict('The destination branch no longer contains the validated baseline');
        }
      }
    }

    const {bytes,editable} = await this.verifiedTreeInputs(git,manifest,target,packageBytes,head);
    const paths = [...bytes.keys()];
    if (head) {
      // Keep the index, but materialize only the files in the validated package.
      await git('sparse-checkout','init','--no-cone');
      const patterns = paths.map(name => '/' + name.replace(/[\\*?\[\]!#]/g,'\\$&')).join('\n') + '\n';
      await fs.writeFile(path.join(directory,'.git','info','sparse-checkout'),patterns);
      await git('checkout','-B',target.branch,head);
    }
    for (const [name,content] of bytes) {
      requireRunning();
      if (!editable.has(name)) {
        const existing = await fs.lstat(path.join(directory,name)).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
        if (existing && (!existing.isFile() || !(await fs.readFile(path.join(directory,name))).equals(content))) fail('Publication would overwrite an existing resource: ' + name,409);
      }
      await writePackageFile(directory,name,content);
    }
    await git('--literal-pathspecs','add','--',...paths);
    const changed = (await git('diff','--cached','--name-only','-z')).split('\0').filter(Boolean);
    if (changed.some(name => !bytes.has(name))) fail('Publication diff contains unauthorized files');
    if (!changed.length) throw new PublicationConflict('The publication does not contain any changes');
    const tree = await git('write-tree');
    for (const [name,content] of bytes) {
      if (await git('rev-parse',tree + ':' + name) !== objectId('blob', content)) fail('Git attributes changed a validated file: ' + name,409);
    }
    return { tree, head };
  }
  async verifiedTreeInputs(git,manifest,target,packageBytes,head) {
    const base = manifest.baseCommit;
    if (base && base !== head) {
      const type = await git('cat-file','-t',base).catch(error => {if (error.gitExitCode === 128) return ''; throw error;});
      if (!head || type !== 'commit' || !await ancestor(git,base,head)) {
        throw new PublicationConflict('The destination branch no longer contains the validated baseline');
      }
    }
    const read = async (commit, name) => {
      const item = await git('--literal-pathspecs','ls-tree',commit,'--',name);
      if (!/^100[67][0-7]{2} blob /.test(item)) throw new PublicationConflict('Missing or invalid publication metadata: ' + name);
      const value = await git('show',commit + ':' + name);
      try { return JSON.parse(value); }
      catch { throw new PublicationConflict('Invalid publication metadata: ' + name); }
    };
    const original = base ? await read(base,target.collection) : null;
    if (base && (!original || original.schemaVersion !== 2 || !Array.isArray(original.books) || original.books.some(book => !book || typeof book.id !== 'string'))) {
      throw new PublicationConflict('The validated baseline catalogue is invalid');
    }
    const originalBook = original?.books.find(book => book.id === manifest.bookId);
    const editable = new Set([target.collection]);
    let previousDocument;
    if (['scriptahub.edit','scriptahub.animation'].includes(manifest.taskType) && originalBook) {
      const metadata = target.root + packagePath(originalBook.path);
      editable.add(metadata);
      previousDocument = await read(base,metadata);
    }
    const previousBlobs = new Map();
    if (previousDocument) {
      for (const [language, evidence] of Object.entries(manifest.validation?.pdfExports || {})) {
        if (evidence?.reused !== true) continue;
        const originalPaths = previousEditionPaths(previousDocument,target,language);
        for (const name of Object.values(originalPaths).filter(Boolean)) {
          if (previousBlobs.has(name)) continue;
          const item = await git('--literal-pathspecs','ls-tree',base,'--',name);
          const blob = /^100(?:644|755) blob ([a-f0-9]{40})\t/.exec(item)?.[1];
          if (!blob) throw new PublicationConflict('The original edition resource is missing: ' + name);
          previousBlobs.set(name,blob);
        }
      }
    }
    const candidate = checkPublicationPackage(manifest,target,packageBytes,original,previousDocument,previousBlobs);
    const paths = [...packageBytes.keys()];
    let bytes = packageBytes;
    if (head !== base) {
      const latest = await read(head,target.collection);
      if (!latest || latest.schemaVersion !== candidate.schemaVersion || !Array.isArray(latest.books)
        || latest.books.some(book => !book || typeof book.id !== 'string')) {
        throw new PublicationConflict('The remote catalogue schema changed after validation');
      }
      const latestBook = latest.books.find(book => book.id === manifest.bookId);
      if (!isDeepStrictEqual(originalBook,latestBook)) {
        throw new PublicationConflict('The current book or catalogue schema changed after validation');
      }
      const packagePaths = paths.filter(name => name !== target.collection);
      const currentBookPaths = originalBook
        ? [target.root + packagePath(originalBook.path).replace(/\/book\.json$/,'')]
        : [];
      const tree = async commit => commit
        ? git('--literal-pathspecs','ls-tree','-r','-z',commit,'--',...new Set([...packagePaths,...currentBookPaths]))
        : '';
      if (await tree(base) !== await tree(head)) {
        throw new PublicationConflict('The current book or a resource in its publication package changed after validation');
      }
      const updatedBook = candidate.books.find(book => book.id === manifest.bookId);
      const books = latestBook ? latest.books.map(book => book.id === manifest.bookId ? updatedBook : book) : [...latest.books,updatedBook];
      const collection = { ...latest, books, bookCount: books.length };
      bytes = new Map(packageBytes);
      try {
        bytes.set(target.collection,Buffer.from(JSON.stringify(collection,null,2) + '\n'));
        checkPublicationPackage(manifest,target,bytes,latest,previousDocument,previousBlobs);
      } catch (error) {
        throw new PublicationConflict('The updated catalogue is incompatible with the validated publication: ' + error.message);
      }
    }
    return {bytes,editable};
  }

  async complete(executor, executionId, receipt) {
    const status = this.service.status(executor,{executionId});
    if (status.state === 'completed') return { ...status, publication: receipt };
    const warning=translationOutcomeMessage(JSON.parse(this.row(executionId).manifest).validation?.translationOutcome);
    const result = `Published ${receipt.bookId} to ${receipt.repository} (${receipt.branch}), commit ${receipt.commit}.` + (warning ? ` ${warning}` : '');
    // The durable Git receipt remains eligible for reconciliation until the site is notified.
    const signal = path.join(this.service.dataDir,catalogueRefreshFile);
    const temporary = signal + '.' + crypto.randomUUID() + '.tmp';
    try {
      await fs.writeFile(temporary,JSON.stringify({commit:receipt.commit}),{mode:0o600,flag:'wx'});
      await fs.rename(temporary,signal);
    } catch (error) {
      console.error(`ScriptaHub could not signal catalogue refresh: ${error.message}`);
      return this.service.status(executor,{executionId});
    } finally {
      await fs.rm(temporary,{force:true}).catch(error =>
        console.error(`ScriptaHub could not clean up the catalogue refresh signal: ${error.message}`));
    }
    return { ...this.service.finish(executor,{executionId,state:'completed',result}, { publication: true }), publication: receipt };
  }

  async resume(loadConfig, report = console.error) {
    const rows = this.store.db.prepare(`SELECT p.execution_id,e.executor_agent_id,p.target_key,p.receipt FROM task_publications p
      JOIN task_executions e ON e.id=p.execution_id WHERE e.finished_at IS NULL AND p.queued_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM tasks t JOIN intake_holds h ON h.submission_id=t.change_id OR h.submission_id IN (SELECT tc.change_id FROM task_changes tc WHERE tc.task_id=t.id) WHERE t.id=e.task_id)
      AND (p.receipt IS NOT NULL OR p.retry_at<=? OR (p.retry_at IS NULL AND p.commit_id IS NOT NULL)) AND p.lease_until<=?
      ORDER BY p.retry_at,p.execution_id`).all(Date.now(),Date.now());
    if (!rows.length) return;
    let config;
    const targets = new Set();
    const eligible = rows.filter(row => {
      if (row.target_key === null) return true;
      if (targets.has(row.target_key)) return false;
      targets.add(row.target_key);
      return true;
    });
    await Promise.all(eligible.map(async row => {
      try {
        const settings = row.receipt ? null : await (config ??= Promise.resolve().then(loadConfig));
        await this.publish(row.executor_agent_id,{executionId:row.execution_id,action:'confirm'},settings);
      } catch (error) { report(`ScriptaHub publication ${row.execution_id}: ${error.message}`); }
    }));
  }
}

async function ancestor(git, commit, head) {
  try { await git('merge-base','--is-ancestor',commit,head); return true; }
  catch (error) {
    if (error.gitExitCode === 1) return false;
    throw error;
  }
}

function remoteHead(refs, branch) {
  const line = refs.split('\n').find(line => line.split('\t')[1] === refName(branch));
  return line ? line.split('\t')[0] : null;
}
