import path from 'node:path';
import { DashboardStore } from '../dashboard-store.mjs';
import { processQuarantine } from '../submission-quarantine.mjs';
import { loadPointsPolicy } from '../points-policy.mjs';

let store;
try {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 16384) throw Error('Invalid intake request');
    chunks.push(chunk);
  }
  const envelope = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  const grant = envelope.metadata?.invocation;
  const executor = 'agent:AchillesIDE/roboTeamAgent';
  if (grant?.actor?.kind !== 'agent' || grant.actor.id !== executor || grant.sub !== executor
      || grant.usr || grant.user || grant.delegation || envelope.metadata.user) {
    throw Error('RoboTeam service access required');
  }
  const { workflowId, queue, inspect, after } = envelope.input ?? envelope.arguments ?? {};
  if (workflowId !== queue) throw Error('Workflow does not own this intake queue');
  const dataDir = process.env.SCRIPTA_DATA_DIR || path.resolve(import.meta.dirname, '../data');
  store = new DashboardStore(dataDir, { manageApprovals: true });
  const policy = await loadPointsPolicy(dataDir);
  process.stdout.write(JSON.stringify(await processQuarantine({ dataDir, store, policy, queue, inspect, after: after ?? null })));
} catch {
  process.stdout.write(JSON.stringify({ state: 'unavailable' }));
} finally { store?.close(); }
