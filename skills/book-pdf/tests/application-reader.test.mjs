import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {openBrowser} from '../../validate-book/src/browser.mjs';
import {navigate} from '../../validate-book/src/layout-browser.mjs';
import {applyApplicationReaderStyle} from '../../validate-book/src/application-reader-style.mjs';

const execute = promisify(execFile);
const chromium = process.env.VALIDATEBOOK_TEST_CHROMIUM;
test('PDF export resolves the application stylesheet while preserving local book styles and HTML', {skip:!chromium}, async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'imported-reader-pdf-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const relative='package/books/example/editions/2/en/full.html', input=path.join(root,relative);
  const html=`<!doctype html><html lang="en"><head><meta charset="utf-8">
    <link rel="stylesheet" href="../../../../../../../../../reader/standalone.css?v=1">
    <link rel="stylesheet" href="book.css"><title>Imported reader</title></head>
    <body><main><h1>Imported reader</h1><p>The chapter keeps its own text.</p></main></body></html>`;
  await fs.mkdir(path.dirname(input),{recursive:true});
  await fs.writeFile(input,html);
  await fs.writeFile(path.join(path.dirname(input),'book.css'),'p { color: rgb(0, 0, 128); }');
  const browser=await openBrowser(chromium);
  try {
    await navigate(browser,input);
    await applyApplicationReaderStyle(browser,relative);
    assert.deepEqual(await browser.evaluate(`(() => {
      const style = getComputedStyle(document.querySelector('p'));
      return [style.textAlign,style.color];
    })()`),['justify','rgb(0, 0, 128)']);
  } finally {await browser.close();}
  const cli=fileURLToPath(new URL('../scripts/book-pdf.mjs',import.meta.url));
  const {stdout}=await execute(process.execPath,[cli,'export',relative,'--output','book.pdf','--language','en'],
    {cwd:root,env:{...process.env,VALIDATEBOOK_CHROMIUM:chromium}});
  assert.equal(JSON.parse(stdout).status,'exported');
  assert.equal((await fs.readFile(path.join(root,'book.pdf'))).subarray(0,5).toString(),'%PDF-');
  assert.equal(await fs.readFile(input,'utf8'),html);
});
