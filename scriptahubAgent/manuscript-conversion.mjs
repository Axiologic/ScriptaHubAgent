import path from 'node:path';
import { parseArgs } from 'node:util';

export function wordConversion(request, taskId, inputs, outputs) {
  if (request.skill !== 'doc2pdf' || request.args[0] !== 'convert') return null;
  let input, output;
  try {
    const { values, positionals } = parseArgs({
      args: request.args.slice(1), allowPositionals: true,
      options: { output: { type: 'string' }, profile: { type: 'string' },
        overwrite: { type: 'boolean' }, 'keep-qa-artifacts': { type: 'boolean' }, json: { type: 'boolean' } },
    });
    if (positionals.length !== 1 || !/\.docx?$/i.test(positionals[0])) return null;
    [input] = positionals;
    output = values.output || input.replace(/\.docx?$/i, '.pdf');
    if (!/\.pdf$/i.test(output)) return null;
  } catch { return null; }
  const prefix = request.virtualCwd + '/tasks/' + taskId + '/';
  const relative = name => {
    const absolute = path.posix.resolve(request.virtualCwd, name);
    return absolute.startsWith(prefix) ? absolute.slice(prefix.length) : null;
  };
  const inputPath = relative(input), outputPath = relative(output);
  const source = inputs.find(file => file.path === inputPath);
  const pdf = outputs.find(file => file.path === outputPath);
  return source && pdf ? { sourceSha256: source.sha256, pdfSha256: pdf.sha256 } : null;
}

export function manuscriptPdfHashes(db, executionId, files) {
  const sources = files.filter(file => file.role !== 'cover');
  const originals = sources.filter(file => /\.pdf$/i.test(file.originalName)).map(file => file.sha256);
  const word = new Set(sources.filter(file => /\.docx?$/i.test(file.originalName)).map(file => file.sha256));
  if (word.size) {
    for (const { manuscript_conversion } of db.prepare(`SELECT manuscript_conversion FROM task_processing_jobs
      WHERE execution_id=? AND state='succeeded' AND exit_code=0 AND manuscript_conversion IS NOT NULL`).all(executionId)) {
      const { sourceSha256, pdfSha256 } = JSON.parse(manuscript_conversion);
      if (word.has(sourceSha256)) originals.push(pdfSha256);
    }
  }
  return [...new Set(originals)].sort();
}
