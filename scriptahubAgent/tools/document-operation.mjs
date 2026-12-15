import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DashboardStore } from '../dashboard-store.mjs';
import { requireExecutor } from '../task-execution.mjs';
import { documentTool, runDocumentOperation } from '../document-operation.mjs';

let store;
try {
  let size = 0;
  const chunks = [];
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 600000) throw Error();
    chunks.push(chunk);
  }
  const envelope = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  const runtime = process.env.PLOINKY_AGENT_RUNTIME_ROOT || '/Agent';
  const { authInfoFromInvocation } = await import(pathToFileURL(path.join(runtime, 'lib/invocation-auth.mjs')).href);
  const subject = requireExecutor(authInfoFromInvocation(envelope.metadata?.invocation || {}), documentTool);
  if (envelope.metadata?.user) throw Error();
  const dataDir = process.env.SCRIPTA_DATA_DIR || path.resolve(import.meta.dirname, '../data');
  store = new DashboardStore(dataDir);
  const input = envelope.input ?? envelope.arguments;
  process.stdout.write(JSON.stringify(await runDocumentOperation({ store, dataDir, subject, input })));
} catch {
  process.stdout.write(JSON.stringify({ error: 'Document operation refused', status: 403 }));
  process.exitCode = 1;
} finally { store?.close(); }
