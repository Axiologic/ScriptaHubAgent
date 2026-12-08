import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {compareEdition,expectedEditionText,newLayoutFindings} from '../src/edition-regression.mjs';
import {fileHash} from '../src/storage.mjs';

test('approved replacements preserve every character outside uniquely anchored passages',()=>{
  assert.equal(expectedEditionText('Start old phrase. End',[{before:'old phrase',after:'new phrase'}]),'Start new phrase. End');
  assert.equal(expectedEditionText('A same. B same. End',[{before:'same.',after:'changed.',prefix:'B',suffix:'End'}]),'A same. B changed. End');
  assert.throws(()=>expectedEditionText('same same',[{before:'same',after:'new'}]),/ambiguous/);
  assert.throws(()=>expectedEditionText('Start middle end',[{before:'Start middle',after:'new'},{before:'middle end',after:'new'}]),/overlap/);
  assert.equal(expectedEditionText('A\n\tB'), 'A B');
  assert.notEqual(expectedEditionText('Exact — wording'),expectedEditionText('Exact - wording'));
});
test('the audit accepts a combined set of more than 50 approved changes',()=>{
  const changes = Array.from({length:80}, (_,index) => ({
    before:`Original item [${index}].`, after:`Revised item [${index}].`,
  }));
  assert.equal(expectedEditionText(changes.map(item=>item.before).join(' '),changes),changes.map(item=>item.after).join(' '));
});
test('general changes protect only the approved occurrence after whitespace and Unicode normalization', () => {
  const raw = '  First\nCafe\u0301. Second Café. ';
  const start = raw.indexOf('Cafe');
  const ranges = [{start, end: start + 'Cafe\u0301'.length}];
  assert.throws(() => expectedEditionText(raw,[{before:'Café', after:'tea', prefix:'First'}],ranges),
    /General edit overlaps an approved annotation/);
  assert.equal(expectedEditionText(raw,[{before:'Café', after:'tea', prefix:'Second'}],ranges),
    'First Café. Second tea.');
});
test('existing defects are warnings, while worsening and additional occurrences block',()=>{
  const finding={category:'clipped_content',subjects:['passage'],extent:.1};
  assert.equal(newLayoutFindings([finding],[finding]).regressions.length,0);
  assert.equal(newLayoutFindings([finding],[{...finding,extent:.4}]).regressions.length,1);
  assert.equal(newLayoutFindings([finding],[finding,finding]).regressions.length,1);
  assert.equal(newLayoutFindings([finding],[finding]).existing[0].severity,'warning');
});

test('a five-column timeline fits the 390px reader and staged layout without changing the source',
  {skip: !process.env.VALIDATEBOOK_TEST_CHROMIUM, timeout: 30000}, async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'reader-timeline-')));
  t.after(() => fs.rm(root, {recursive: true, force: true}));
  const baseline = path.join(root, 'authored.html');
  const candidate = path.join(root, 'staged.html');
  const readerCss = fileURLToPath(new URL('../../../scriptahubAgent/site/reader/reader.css', import.meta.url));
  const table = `<table><caption>Working timeline of 14 August 1998</caption>
    <thead><tr><th>Time</th><th>Clara’s recollection</th><th>Lena’s statement</th><th>Photographic evidence</th><th>Reconstructed sequence</th></tr></thead>
    <tbody><tr><td>About 7:15</td><td>Three people arrived at the dock.</td><td>Three of them walked together.</td><td>The photograph shows the boathouse.</td><td>Contemporaneous testimony offers independent corroboration.</td></tr>
    <tr><td>About 7:35</td><td>Their disagreement started quietly.</td><td>Clara left the dock.</td><td>The jacket remained on the bench.</td><td>The reconstruction distinguishes chronology from interpretation.</td></tr></tbody></table>`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body><main data-reader-content><h1>Timeline</h1>${table}</main></body></html>`;
  await fs.writeFile(baseline, html);
  const staged = html.replace('</head>', '<style>@media(max-width:650px){table{width:100%;table-layout:fixed}th,td,caption{overflow-wrap:anywhere}}</style></head>');
  await fs.writeFile(candidate, staged);
  const originalHash = await fileHash(baseline);
  const stagedHash = await fileHash(candidate);
  const result = await compareEdition(baseline, {
    candidate, root, readerCss, chromium: process.env.VALIDATEBOOK_TEST_CHROMIUM, jobDir: path.join(root, 'audit')
  });
  assert.deepEqual(result.measurements.find(item => item.width === 390 && item.presentation === 'reader'),
    {width: 390, presentation: 'reader', baselineFindings: 0, newFindings: 0}, JSON.stringify(result.existing));
  assert.ok(result.measurements.find(item => item.width === 390 && item.presentation === 'standalone').baselineFindings > 0);
  assert.equal(result.errorFindings, 0, JSON.stringify(result.findings));
  assert.equal(result.existingFindings, 0, JSON.stringify(result.existing));
  assert.equal(await fileHash(baseline), originalHash);
  assert.equal(await fileHash(candidate), stagedHash);
});

test('native edit checks accept a table change and reject lost text, images and new display damage',
  {skip:!process.env.VALIDATEBOOK_TEST_CHROMIUM,timeout:180000},async t=>{
  const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'edition-regression-')));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const baseline=path.join(root,'baseline.html'),candidate=path.join(root,'edited.html');
  const readerCss=fileURLToPath(new URL('../../../scriptahubAgent/site/reader/reader.css',import.meta.url));
  const pixel='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a5u8AAAAASUVORK5CYII=';
  const table='<table><tr><th>Investment Decision</th><th>Proposed Position</th></tr></table>';
  const html=(passage,extra='')=>`<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body><article style="position:relative"><h1>Edition check</h1><p>Retain this exact narrative.</p>${passage}<p style="display:none">An existing hidden note.</p><img src="${pixel}" alt="Existing image" width="24" height="24">${extra}</article></body></html>`;
  const original=html('<p>Investment Decision Proposed Position</p>');await fs.writeFile(baseline,original);
  const digest=await fileHash(baseline);let n=0;
  const run=async text=>{await fs.writeFile(candidate,text);const before=await fileHash(candidate);const result=await compareEdition(baseline,{candidate,root,readerCss,chromium:process.env.VALIDATEBOOK_TEST_CHROMIUM,jobDir:path.join(root,'job-'+n++)});assert.equal(await fileHash(baseline),digest);assert.equal(await fileHash(candidate),before);return result;};
  const accepted=await run(html(table));assert.equal(accepted.errorFindings,0);assert.equal(accepted.scope,'edition_layout_regression');assert.ok(accepted.existingFindings>0);assert.equal(accepted.measurements.length,6);
  const lost=await run(html(table).replace('Retain this exact narrative.','Retain narrative.'));assert.ok(lost.findings.some(f=>f.category==='unapproved_text_change'));
  const image=await run(html(table).replace(/<img[^>]+>/,''));assert.ok(image.findings.some(f=>f.category==='image_content_changed'));
  const replacement='data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><rect width="1" height="1" fill="red"/></svg>');
  const overwritten=await run(html(table).replace(pixel,replacement));assert.ok(overwritten.findings.some(f=>f.category==='image_content_changed'));
  const hidden=await run(html(table).replace('<p>Retain this exact narrative.</p>','<p style="display:none">Retain this exact narrative.</p>'));assert.ok(hidden.findings.some(f=>f.category==='hidden_content'));
  const clipped=await run(html(table).replace('<p>Retain this exact narrative.</p>','<p style="width:5px;height:5px;overflow:hidden">Retain this exact narrative.</p>'));assert.ok(clipped.findings.some(f=>f.category==='clipped_content'));
  const lines=await run(html(table).replace('<p>Retain this exact narrative.</p>','<p style="width:60px;line-height:1px">Retain this exact narrative.</p>'));assert.ok(lines.findings.some(f=>f.category==='text_overlap'));
  const overlap=await run(html(table).replace(`alt="Existing image"`,`style="position:absolute;left:0;top:0;width:150px;height:60px" alt="Existing image"`));assert.ok(overlap.findings.some(f=>f.category==='text_image_overlap'));
  const changes=path.join(root,'changes.json');await fs.writeFile(changes,JSON.stringify([{before:'Retain this exact narrative.',after:'Approved new narrative.'}]));
  await fs.writeFile(candidate,original.replace('Retain this exact narrative.','Approved new narrative.'));
  const approved=await compareEdition(baseline,{candidate,root,readerCss,changes,chromium:process.env.VALIDATEBOOK_TEST_CHROMIUM,jobDir:path.join(root,'approved')});assert.equal(approved.errorFindings,0);
});

test('reader audit detects locked and nested vertical scrolling and accepts horizontal table scrolling',
  {skip:!process.env.VALIDATEBOOK_TEST_CHROMIUM,timeout:30000}, async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'edition-scroll-')));
  t.after(() => fs.rm(root, {recursive:true,force:true}));
  const baseline = path.join(root, 'baseline.html');
  const candidate = path.join(root, 'candidate.html');
  const readerCss = fileURLToPath(new URL('../../../scriptahubAgent/site/reader/reader.css', import.meta.url));
  const narrative = '<p>A chapter with enough text to exceed a fixed reading panel.</p>'.repeat(10);
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
    <style>#table-scroll{overflow-x:auto} #table-scroll table{min-width:680px}</style>
    </head><body><main data-reader-content id="chapters">
    ${narrative}<div id="table-scroll"><table><tr><th>Title</th></tr><tr><td>June</td></tr></table></div>
    </main></body></html>`;
  const panel = html.replace('</head>', '<style>#chapters{height:120px;overflow-y:auto}</style></head>');
  const run = name => compareEdition(baseline, {
    candidate, root, readerCss, chromium:process.env.VALIDATEBOOK_TEST_CHROMIUM, jobDir:path.join(root, name)
  });
  const scroll = finding => finding.category === 'nested_vertical_scroll';
  await fs.writeFile(baseline, panel);
  await fs.writeFile(candidate, panel);
  const generated = await run('generated');
  assert(generated.existing.some(finding => scroll(finding) && finding.location === '#chapters'));

  await fs.writeFile(baseline, html);
  const edit = await run('edit');
  assert(edit.findings.some(finding => scroll(finding) && finding.location === '#chapters'));

  const longBook = html.replace(narrative, narrative.repeat(10));
  const lockedBook = longBook.replace('</head>', '<style>html{overflow-y:hidden}@media(max-width:650px){html{overflow-y:visible}body{overflow:hidden}}</style></head>');
  await fs.writeFile(baseline, lockedBook);
  await fs.writeFile(candidate, lockedBook);
  const locked = await run('locked');
  const lock = finding => finding.category === 'locked_vertical_scroll';
  assert(locked.existing.some(finding => lock(finding) && finding.location === 'html'));
  assert(locked.existing.some(finding => lock(finding) && finding.location === 'body' && finding.width === 390));

  await fs.writeFile(baseline, longBook);
  await fs.writeFile(candidate, longBook);
  const fixed = await run('fixed');
  assert(![...fixed.existing,...fixed.findings].some(finding => scroll(finding) || lock(finding)));
});

test('the edition audit binds fonts loaded by imported stylesheets to their bytes',
  {skip:!process.env.VALIDATEBOOK_TEST_CHROMIUM,timeout:30000}, async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'edition-font-')));
  t.after(() => fs.rm(root, {recursive:true,force:true}));
  const baseline = path.join(root, 'baseline.html'), candidate = path.join(root, 'candidate.html');
  const font = path.join(root, 'assets/book.ttf');
  const readerCss = fileURLToPath(new URL('../../../scriptahubAgent/site/reader/reader.css', import.meta.url));
  await fs.mkdir(path.join(root, 'assets'));
  await fs.copyFile(new URL('../assets/fonts/EBGaramond-Regular.ttf', import.meta.url), font);
  await fs.writeFile(path.join(root, 'book.css'), '@import "assets/font.css"; html{font-family:EditionFont,serif}');
  await fs.writeFile(path.join(root, 'assets/font.css'), '@font-face{font-family:EditionFont;src:url(book.ttf)}');
  const html = '<!doctype html><html lang="en"><head><link rel="stylesheet" href="book.css"></head>' +
    '<body><main data-reader-content><h1>Title</h1><p>The chapter text uses the book font.</p></main></body></html>';
  await fs.writeFile(baseline, html);
  await fs.writeFile(candidate, html);
  const audit = await compareEdition(baseline, {
    candidate, root, readerCss, chromium:process.env.VALIDATEBOOK_TEST_CHROMIUM, jobDir:path.join(root, 'audit')
  });
  assert.equal(audit.status, 'passed', JSON.stringify([...audit.findings,...audit.existing]));
  assert(audit.inputs.some(input => input.file === path.join(root, 'assets/font.css')));
  assert.deepEqual(audit.inputs.find(input => input.file === font), {file:font,sha256:await fileHash(font)});
});

test('generated audit requires passive HTML and every local CSS dependency',
  {skip:!process.env.VALIDATEBOOK_TEST_CHROMIUM,timeout:30000}, async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'edition-generated-policy-')));
  t.after(() => fs.rm(root, {recursive:true,force:true}));
  const baseline = path.join(root, 'baseline.html'), candidate = path.join(root, 'candidate.html');
  const css = path.join(root, 'book.css'), appendix = path.join(root, 'appendix.css');
  const readerCss = fileURLToPath(new URL('../../../scriptahubAgent/site/reader/reader.css', import.meta.url));
  const html = '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Book</title>' +
    '<style data-scriptahub-book-typography>html{text-align:justify}</style><link rel="stylesheet" href="book.css"></head>' +
    '<body><main data-reader-content><h1 class="book-title">Book</h1><p>Chapter prose.</p></main></body></html>';
  const run = name => compareEdition(baseline, {
    candidate, root, readerCss, generated:true, chromium:process.env.VALIDATEBOOK_TEST_CHROMIUM, jobDir:path.join(root, name)
  });
  await fs.writeFile(baseline, html);
  await fs.writeFile(candidate, html.replace('</main>', '<script>void 0</script></main>'));
  await fs.writeFile(css, 'p {color:#333}');
  await assert.rejects(run('active'), /disallowed element: script/);

  await fs.writeFile(candidate, html);
  await fs.writeFile(css, '@import "appendix.css" (min-width:5000px);');
  await assert.rejects(run('missing'), /missing a CSS resource:.*appendix\.css/);

  await fs.writeFile(appendix, String.raw`p {background-image:u\72l("https://example.invalid/fixture.png")}`);
  await assert.rejects(run('remote'), /requires a local resource/);

  await fs.writeFile(appendix, 'p {color:#333}');
  const audit = await run('passive');
  assert.equal(audit.status, 'passed');
  assert.deepEqual(audit.generatedHtml.resources, [
    {file:css,sha256:await fileHash(css)}, {file:appendix,sha256:await fileHash(appendix)}
  ]);
});
