import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {prepareReviewUnits} from '../content-moderation.mjs';
import {captureOffsets} from '../../skills/book-pdf/scripts/moderation-render.mjs';

const execute=promisify(execFile);
const pdf=fileURLToPath(new URL('../../skills/pdf2html/tests/fixtures/semantic.pdf',import.meta.url));
const script=fileURLToPath(new URL('../../skills/book-pdf/scripts/book-pdf.mjs',import.meta.url));
const context={taskId:'book-request',stage:'submission'};

test('HTML moderation covers every axis without a redundant final strip', () => {
  assert.deepEqual(captureOffsets(1185,1200),[0]);
  assert.deepEqual(captureOffsets(1201,1200),[0,1100]);
  assert.deepEqual(captureOffsets(1900,1000),[0,900]);
  assert.deepEqual(captureOffsets(1901,1000),[0,900,1800]);
});

const chromium = process.env.VALIDATEBOOK_TEST_CHROMIUM;
test('HTML moderation uses text, visual regions, or page captures as appropriate',
  {skip:!chromium,timeout:50_000}, async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'moderation-html-')));
    t.after(()=>fs.rm(root,{recursive:true,force:true}));
    const task = path.join(root,'tasks',context.taskId);
    await fs.mkdir(task,{recursive:true});
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="48" height="32"><rect width="48" height="32" fill="blue"/></svg>';
    await fs.writeFile(path.join(task,'illustration.svg'),svg);
    const text = '<p>Text for moderation.</p>'.repeat(120);
    const render = async (label,html) => {
      const input = path.join(task,label+'.html');
      const output = path.join(task,label);
      await fs.writeFile(input,'<!doctype html>'+html);
      await execute(process.execPath,[script,'moderation-render',input,'--output',output],
        {cwd:root,env:{...process.env,VALIDATEBOOK_CHROMIUM:chromium}});
      const units = JSON.parse(await fs.readFile(path.join(output,'units.json'),'utf8'));
      const sizes = [];
      for (const {image} of units.filter(unit=>unit.image)) {
        const png = await fs.readFile(path.join(output,image));
        sizes.push([png.readUInt32BE(16),png.readUInt32BE(20)]);
      }
      assert.match(units.find(unit=>unit.text).text,/Text for moderation/);
      return sizes;
    };
    assert.deepEqual(await render('text',`<style>.source-page{box-shadow:0 1px 8px rgba(0,0,0,.12)}
      .source-page::after{content:attr(data-page-label)}</style>
      <main class="source-page" data-page-label="27">${text}</main>`),[]);
    assert.deepEqual(await render('art',`<img src="illustration.svg">${svg}
      <div style="width:48px;height:32px;background-image:url(illustration.svg)"></div>${text}`),
      [[48,32],[48,32],[48,32]]);
    const full = await render('ambiguous',`<style>article::before{content:"Rendered overlay";position:absolute}</style><article>${text}</article>`);
    assert.ok(full.length > 1);
    assert.ok(full[0][0] >= 1100);
    for (const [label,style] of [
      ['border','border:18px solid #2574a9;border-radius:60%'],
      ['shadow','box-shadow:100px 0 0 #e36a30'],
    ]) {
      const cssArt = await render(label,`<div style="width:160px;height:110px;${style}"></div>${text}`);
      assert.ok(cssArt.length > 1 && cssArt[0][0] >= 1100, label+' artwork uses page captures');
    }
  });

test('a real PDF produces readable text and PNG units for the robot',async t=>{
  try { await execute('pdfinfo',['-v']); await execute('pdftoppm',['-v']); await execute('pdftotext',['-v']); }
  catch { t.skip('requires Poppler'); return; }
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'moderation-test-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const folder=path.join(root,'tasks',context.taskId);
  await fs.mkdir(folder,{recursive:true});
  const result=await prepareReviewUnits(context,[{path:'attachment.pdf',bytes:await fs.readFile(pdf),changeId:'correct-id'}],{
    prepare:async (source,_task,input,output)=>{
      await fs.mkdir(path.dirname(path.join(folder,input)),{recursive:true});
      await fs.mkdir(path.dirname(path.join(folder,output)),{recursive:true});
      await fs.copyFile(path.join(source,input),path.join(folder,input));
      await execute(process.execPath,[script,'moderation-render',path.join(folder,input),'--output',path.join(folder,output)],{cwd:root});
      await fs.rename(path.join(folder,output),path.join(source,output));
      return true;
    },
  });
  assert.ok(result.units.length);
  for (const item of result.units) {
    assert.equal(item.changeId,'correct-id');
    assert.match(item.digest,/^[a-f0-9]{64}$/);
    assert.equal(item.image.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
  }
});
