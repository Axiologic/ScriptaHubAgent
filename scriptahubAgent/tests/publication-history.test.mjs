import test from 'node:test';
import assert from 'node:assert/strict';
import {checkPublicationPackage} from '../publication-policy.mjs';
import {sha256} from '../publication-transfer.mjs';
const id='bk-history',root='books/history';
const json=value=>Buffer.from(JSON.stringify(value));
const history={schemaVersion:1,bookId:id,currentEdition:'edition-1',editions:[{id:'edition-1',files:{en:'en/edition-1.html',fr:'fr/full.html'}}]};
const revisedReaders = {en:{fullContent:'en/edition-2.html'},fr:{fullContent:'fr/full.html'}};
const downloads = Object.fromEntries(Object.keys(revisedReaders).map(language=>[language,'editions/edition-2/'+language+'/book.pdf']));
const downloadBytes = language=>Buffer.from('%PDF-1.7\nEdition 2 '+language);
const newEdition = {id:'edition-2',readers:revisedReaders,pdf:downloads};
function withPdfEvidence(pack, manifest, locate) {
  const files = pack();
  manifest.validation = {requirePdf:true,pdfExports:Object.fromEntries(Object.entries(revisedReaders).map(([language,{fullContent}])=>
    [language,{sourceSha256:sha256(files.get(locate(fullContent))),sha256:sha256(files.get(locate(downloads[language])))}]))};
}
function fixture() {
  const target={collection:'collection.json',root:''},manifest={taskType:'scriptahub.edit',bookId:id,sourceHashes:[]};
  const shared='assets/shared/'+sha256(Buffer.from('French text'))+'.html';
  const document={schemaVersion:2,id,contentDirectory:root,metadata:{id,editions:{en:{book:'en/book.html',fullContent:'en/edition-1.html'},fr:{book:'fr/book.html',fullContent:'fr/full.html'}}},history:structuredClone(history),resources:{'en/edition-1.html':root+'/en/edition-1.html','fr/full.html':shared}};
  const previous={schemaVersion:2,bookCount:1,books:[{id,path:root+'/book.json',sha256:sha256(json(document))}]};
  const next=structuredClone(document);next.metadata.editions.en.fullContent='en/edition-2.html';next.resources['en/edition-2.html']=root+'/en/edition-2.html';next.history.currentEdition='edition-2';next.history.editions.push(structuredClone(newEdition));
  for (const [language,name] of Object.entries(downloads)) {
    next.metadata.editions[language].pdf=name;
    next.resources[name]=root+'/'+name;
  }
  const pack=()=>new Map([['collection.json',json({...previous,books:[{...previous.books[0],sha256:sha256(json(next))}]})],[root+'/book.json',json(next)],
    ...Object.values(next.resources).map(name=>[name,Buffer.from(name===shared?'French text':name)]),
    ...Object.entries(downloads).map(([language,name])=>[root+'/'+name,downloadBytes(language)])]);
  withPdfEvidence(pack,manifest,name=>next.resources[name]);
  return {target,manifest,previous,document,next,pack};
}
  test('An edit retains prior editions and unaffected language/format access',()=>{
    const f=fixture(),check=()=>checkPublicationPackage(f.manifest,f.target,f.pack(),f.previous,f.document);
    assert.doesNotThrow(check);
    f.next.history.editions.shift();assert.throws(check,/cannot remove or rewrite/);
  });
  test('History entries cannot be rewritten or duplicated',()=>{
    const f=fixture(),check=()=>checkPublicationPackage(f.manifest,f.target,f.pack(),f.previous,f.document);
    f.next.history.editions[0].files.en='en/other.html';assert.throws(check,/cannot remove or rewrite/);
    f.next.history=structuredClone(history);f.next.history.editions.push({...history.editions[0]});assert.throws(check,/duplicate/);
  });
  test('An edit cannot silently drop an existing language or format',()=>{
    const f=fixture();delete f.next.metadata.editions.fr;
    assert.throws(()=>checkPublicationPackage(f.manifest,f.target,f.pack(),f.previous,f.document),/cannot remove an existing edition/);
  });
test('Schema 2: old aliases stay immutable, including unchanged shared resources',()=>{
  const f=fixture(),check=()=>checkPublicationPackage(f.manifest,f.target,f.pack(),f.previous,f.document);
  assert.doesNotThrow(check);
  f.next.resources['en/edition-1.html']=root+'/en/edition-2.html';assert.throws(check,/cannot remove or remap/);
  delete f.next.resources['en/edition-1.html'];assert.throws(check,/cannot remove or remap/);
});
test('the previous Git document is mandatory and current edition references remain consistent',()=>{
  const f=fixture();
  assert.throws(()=>checkPublicationPackage(f.manifest,f.target,f.pack(),f.previous),/verified existing edition history/);
  delete f.next.history.currentEdition;assert.throws(()=>checkPublicationPackage(f.manifest,f.target,f.pack(),f.previous,f.document),/current edition reference/);
  f.next.history.currentEdition='missing';assert.throws(()=>checkPublicationPackage(f.manifest,f.target,f.pack(),f.previous,f.document),/missing from its history/);
});

test('normal editions keep the same animation and cannot remove it or point at a different SHF',()=>{
  const f=fixture(), alias='Animation/demo.shf';
  f.document.metadata.animation={page:'Animation/index.html',shf:alias,language:'en',edition:'edition-1'};
  for (const doc of [f.document,f.next]) doc.resources[alias]=root+'/'+alias;
  f.previous.books[0].sha256=sha256(json(f.document));
  const check=()=>checkPublicationPackage(f.manifest,f.target,f.pack(),f.previous,f.document);
  assert.throws(check,/preserve the published animation/);
  f.next.metadata.animation={...f.document.metadata.animation,shf:'Animation/absent.shf'};
  assert.throws(check,/preserve the published animation/);
  f.next.metadata.animation=structuredClone(f.document.metadata.animation);
  check();
});
