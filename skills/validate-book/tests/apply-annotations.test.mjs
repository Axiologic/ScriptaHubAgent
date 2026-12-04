import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {applyAnnotations} from '../src/apply-annotations.mjs';
import {compareEdition} from '../src/edition-regression.mjs';
import {hash} from '../src/storage.mjs';
import { fileURLToPath } from 'node:url';

test('native editing applies an approved literal across inline elements and preserves the other language',
  {skip:!process.env.VALIDATEBOOK_TEST_CHROMIUM}, async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(),'approved-edit-'));
    const cwd = process.cwd();
    t.after(async () => {process.chdir(cwd);await fs.rm(root,{recursive:true,force:true});});
    process.chdir(root);
    const html = '<!doctype html><meta charset="utf-8"><main><nav>Skip menu</nav><p>Start <em>old</em> phrase. End.</p><img src="plate.webp" alt=""></main>';
    const claim = {task:{type:'scriptahub.edit',baseRevision:0,requests:[{id:'request-1',language:'en',baseRevision:0,annotations:[
      {id:'annotation-1',language:'en',start:6,end:16,quote:'old phrase',prefix:'Start ',suffix:'. End.',replacement:'Lorem ipsum dolor est <test>'},
    ]}]}};
    await fs.writeFile('baseline.html',html);
    await fs.writeFile('claimed.json',JSON.stringify(claim));
    const options = {claim:'claimed.json',baselineSha256:hash(html),language:'en',output:'candidate.html',
      changes:'changes.json',chromium:process.env.VALIDATEBOOK_TEST_CHROMIUM};
    const first = await applyAnnotations('baseline.html',options);
    assert.deepEqual(await applyAnnotations('baseline.html',options),first);
    assert.equal(first.replacements,1);
    assert.match(await fs.readFile(options.output,'utf8'), /<nav>Skip menu<\/nav><p>Start <em>Lorem ipsum dolor est &lt;test&gt;<\/em>\. End\.<\/p><img src="plate.webp"/);
    assert.deepEqual(JSON.parse(await fs.readFile(options.changes,'utf8')),[
      {annotationId:'annotation-1',requestId:'request-1',before:'old phrase',after:'Lorem ipsum dolor est <test>',prefix:'Start ',suffix:'. End.',start:6,end:16},
    ]);
    assert.equal(await fs.readFile('baseline.html','utf8'),html);
    await applyAnnotations('baseline.html',{...options,language:'ro',output:'ro.html',changes:'ro.json'});
    assert.equal(await fs.readFile('ro.html','utf8'),html);
    claim.task.requests[0].annotations[0].prefix = 'Stale';
    await fs.writeFile('claimed.json',JSON.stringify(claim));
    await assert.rejects(applyAnnotations('baseline.html',{...options,output:'stale.html'}),/differs from the baseline/);
    await assert.rejects(fs.stat('stale.html'),{code:'ENOENT'});
  });

test('the edition audit uses the exact anchors across paragraphs before projecting the display text',
  {skip:!process.env.VALIDATEBOOK_TEST_CHROMIUM}, async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(),'audit-approved-edit-'));
    const cwd = process.cwd();
    t.after(async () => {process.chdir(cwd);await fs.rm(root,{recursive:true,force:true});});
    process.chdir(root);
    const prefix = 'First paragraph.', quote = 'Old wording', suffix = ' stays here.Third paragraph.';
    const html = '<!doctype html><meta charset="utf-8"><main data-reader-content><p>'+prefix+'</p><p>'+quote+
      ' stays here.</p><p>Third paragraph.</p></main>';
    const annotation = {id:'annotation-1',language:'en',quote,prefix,suffix,start:prefix.length,
      end:prefix.length+quote.length,replacement:'New wording'};
    await fs.writeFile('baseline.html',html);
    await fs.writeFile('claimed.json',JSON.stringify({task:{type:'scriptahub.edit',baseRevision:0,requests:[
      {id:'request-1',language:'en',baseRevision:0,annotations:[annotation]},
    ]}}));
    const options = {claim:'claimed.json',baselineSha256:hash(html),language:'en',output:'candidate.html',
      changes:'changes.json',chromium:process.env.VALIDATEBOOK_TEST_CHROMIUM};
    await applyAnnotations('baseline.html',options);
    const candidate = await fs.readFile(options.output,'utf8');
    const changes = JSON.parse(await fs.readFile(options.changes,'utf8'));
    changes.push({before:'stays here.',after:'is revised.',prefix:'New wording'});
    await fs.writeFile(options.changes,JSON.stringify(changes));
    await fs.writeFile(options.output,candidate.replace('stays here.','is revised.'));
    const auditOptions = {candidate:options.output,changes:options.changes,chromium:options.chromium,
      readerCss:fileURLToPath(new URL('../../../scriptahubAgent/site/reader/reader.css',import.meta.url))};
    const audit = await compareEdition('baseline.html',auditOptions);
    assert.equal(audit.errorFindings,0,JSON.stringify(audit.findings));
    await fs.writeFile(options.output,candidate.replace('Third paragraph.','Unapproved paragraph.'));
    const damaged = await compareEdition('baseline.html',auditOptions);
    assert.ok(damaged.findings.some(finding=>finding.category==='reader_content_change'));
    changes.push({before:'New wording',after:'Unauthorized wording'});
    await fs.writeFile(options.changes,JSON.stringify(changes));
    await fs.writeFile(options.output,candidate.replace('stays here.','is revised.').replace('New wording','Unauthorized wording'));
    await assert.rejects(compareEdition('baseline.html',auditOptions),/General edit overlaps an approved annotation/);
  });
