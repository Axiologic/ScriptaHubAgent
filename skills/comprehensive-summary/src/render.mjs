import { readFileSync } from 'node:fs';
import { escape } from './dom.mjs';
import { wordCount, draftText } from './core.mjs';
const css = readFileSync(
  new URL('../assets/summary.css', import.meta.url),
  'utf8'
);
export function renderSummary(job, draft) {
  const paragraph = p =>
    `<p data-clusters="${escape(
      p.clusterIds.join(' ')
    )}" data-source-units="${escape(p.sourceUnitIds.join(' '))}">${escape(
      p.text
    )}</p>`;
  const sections = draft.sections
    .map(
      s =>
        `<section id="${escape(s.id)}"><h2>${escape(
          s.heading
        )}</h2>${s.paragraphs.map(paragraph).join('')}</section>`
    )
    .join('');
  return `<!doctype html>
<html lang="${escape(job.language)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="summary-generator" content="comprehensivesummary-skill">
<meta name="summary-source-sha256" content="${escape(job.sourceSha256)}">
<meta name="summary-target-words" content="${job.targetWords}">
<meta name="summary-minimum-words" content="${job.minimumWords}">
<meta name="summary-maximum-words" content="${job.maximumWords}">
<meta name="summary-actual-words" content="${wordCount(draftText(draft))}">
<meta name="summary-words-per-minute" content="${job.wordsPerMinute}">
<title>${escape(draft.title)}</title>
<style>${css}</style>
</head>
<body><main>
<article data-summary-body>
<h1>${escape(draft.title)}</h1>
<p class="dek">${escape(draft.dek)}</p>
${sections}
<section id="conclusion">${draft.conclusion.map(paragraph).join('')}</section>
</article>
</main></body></html>
`;
}
