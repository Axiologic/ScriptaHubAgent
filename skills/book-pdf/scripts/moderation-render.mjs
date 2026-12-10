import fs from 'node:fs/promises';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {openBrowser} from '../../validate-book/src/browser.mjs';
import {navigate} from '../../validate-book/src/layout-browser.mjs';

const execute = promisify(execFile);
export function moderationRenderExitCode(error) {
  const unavailable = error.killed || /unavailable|ENOENT|timed out|CDP timeout:|Font\/image loading did not finish/i.test(error.message);
  return unavailable ? 1 : 42;
}

const captureOverlap = 100;
const captureCount = (length, size) => Math.ceil(Math.max(1, length - captureOverlap) / (size - captureOverlap));
export function captureOffsets(length, size) {
  return Array.from({length:captureCount(length,size)}, (_,index) => index * (size - captureOverlap));
}

// Evaluated inside the isolated renderer after local images and fonts are loaded.
function inspectModerationDocument(extractRegions) {
  const root = document.documentElement;
  const body = document.body;
  const info = {
    width: root.scrollWidth,
    height: root.scrollHeight,
    text: body?.innerText || root.textContent || '',
    missing: [...document.images].some(image => !image.naturalWidth),
    regions: null,
  };
  if (!extractRegions || !body || info.missing) return info;
  if ([...document.querySelectorAll('link[rel~=stylesheet]')].some(link => !link.disabled && !link.sheet)) return info;
  if (body.querySelector('canvas,iframe,object,embed,video,input,template,svg foreignObject,svg animate,svg animateMotion,svg animateTransform,svg set')) return info;

  const regions = [];
  const hasImage = value => Boolean(value && value !== 'none');
  const hasBorder = style => ['Top','Right','Bottom','Left'].some(side =>
    Number.parseFloat(style['border'+side+'Width']) > 0);
  const hasOutline = style => Number.parseFloat(style.outlineWidth) > 0 && style.outlineStyle !== 'none';
  for (const element of [root,body,...body.querySelectorAll('*')]) {
    // Inside SVG, rendered bounds are handled by its outermost SVG element.
    if (element.parentElement?.closest('svg')) continue;
    const style = getComputedStyle(element);
    if (style.display === 'none') continue;
    if (hasImage(style.animationName) || style.position === 'fixed' || style.position === 'sticky'
      || hasImage(style.filter) || hasImage(style.backdropFilter) || hasImage(style.transform) || style.mixBlendMode !== 'normal'
      || hasImage(style.clipPath) || hasImage(style.maskImage) || hasImage(style.borderImageSource)
      || hasImage(style.listStyleImage) || hasImage(style.getPropertyValue('-webkit-box-reflect'))
      || (style.content !== 'normal' && style.content !== 'none')) return info;
    for (const pseudo of ['::before','::after','::marker']) {
      const generated = getComputedStyle(element,pseudo);
      if (generated.content === 'none' || generated.content === 'normal' || generated.display === 'none') continue;
      // Converted readers may add the source folio with a text-only pseudo-element.
      const folio = element.classList.contains('source-page') && pseudo === '::after'
        && /^"\s*\d*\s*"$/.test(generated.content) && !hasImage(generated.backgroundImage)
        && !hasImage(generated.maskImage) && !hasImage(generated.borderImageSource)
        && !hasImage(generated.filter) && !hasImage(generated.backdropFilter) && !hasImage(generated.boxShadow)
        && !hasBorder(generated) && !hasOutline(generated)
        && generated.backgroundColor === 'rgba(0, 0, 0, 0)';
      if (!folio) return info;
    }

    const image = element.matches('img,svg,math');
    const background = hasImage(style.backgroundImage);
    const emptyBox = !element.childElementCount && !element.textContent.trim();
    const sourcePageShadow = !emptyBox && element.classList.contains('source-page')
      && style.boxShadow === 'rgba(0, 0, 0, 0.12) 0px 1px 8px 0px';
    // Outlines and shadows can draw outside an element's capture rectangle.
    if (hasOutline(style) || (hasImage(style.boxShadow) && !sourcePageShadow)
      || (emptyBox && hasBorder(style))) return info;
    const emptyPaintedBox = emptyBox && style.backgroundColor !== 'rgba(0, 0, 0, 0)';
    if (!image && !background && !emptyPaintedBox) continue;
    if (element.matches('svg,math') && (style.overflowX === 'visible' || style.overflowY === 'visible')) return info;
    // Multiple/disjoint boxes and painting on the document itself require whole-page context.
    if (element === root || element === body || element.getClientRects().length !== 1) return info;
    const {left,top,right,bottom} = element.getBoundingClientRect();
    const x = Math.floor(left + scrollX), y = Math.floor(top + scrollY);
    const endX = Math.ceil(right + scrollX), endY = Math.ceil(bottom + scrollY);
    if (x < 0 || y < 0 || endX > info.width || endY > info.height || endX <= x || endY <= y) return info;
    regions.push({x,y,width:endX-x,height:endY-y});
  }
  info.regions = regions;
  return info;
}

function* captureTiles({x=0,y=0,width,height}) {
  for (const top of captureOffsets(height,1000)) for (const left of captureOffsets(width,1200)) {
    yield {x:x+left,y:y+top,width:Math.min(1200,width-left),height:Math.min(1000,height-top),scale:1};
  }
}

async function renderPdf(input, output, units, onProgress) {
  const {stdout} = await execute('pdfinfo',[input],{timeout:12000});
  const pages = Number(/^Pages:\s+(\d+)/m.exec(stdout)?.[1]);
  if (!Number.isSafeInteger(pages) || pages < 1) throw Error('Invalid PDF page count');
  onProgress();
  for (let page=1;page<=pages;page++) {
    const range = ['-f',String(page),'-l',String(page)];
    const image = 'page-' + page;
    await execute('pdftoppm',[...range,'-singlefile','-scale-to','1700','-png',input,path.join(output,image)],{timeout:15000});
    const {stdout:text} = await execute('pdftotext',[...range,input,'-'],{timeout:12000,maxBuffer:1024*1024});
    units.push({image:image+'.png',text});
    onProgress();
  }
}

async function renderVisual(input, output, units, onProgress) {
  const html = /\.x?html?$/i.test(input);
  const browser = await openBrowser(process.env.VALIDATEBOOK_CHROMIUM || 'chromium-browser');
  try {
    await browser.send('Emulation.setDeviceMetricsOverride',{width:1200,height:1000,deviceScaleFactor:1,mobile:false});
    await navigate(browser,input);
    onProgress();
    const info = await browser.evaluate(`(${inspectModerationDocument.toString()})(${html})`);
    if (info.missing || !info.width || !info.height) throw Error('Unrenderable image');
    let regions = info.regions && (info.regions.length || info.text.trim()) ? info.regions : [info];
    const tileCount = boxes => boxes.reduce((count,box) => count + captureCount(box.height,1000) * captureCount(box.width,1200),0);
    if (info.regions && tileCount(regions) > tileCount([info])) regions = [info];
    onProgress();
    for (const region of regions) for (const clip of captureTiles(region)) {
      const image = 'tile-' + units.length + '.png';
      const {data} = await browser.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:true,clip});
      await fs.writeFile(path.join(output,image),Buffer.from(data,'base64'));
      units.push({image,text:''});
      onProgress();
    }
    if ((html || /\.svg$/i.test(input)) && info.text.trim()) units.push({text:info.text});
  } finally { await browser.close(); }
}

export async function renderModeration(input, output, onProgress) {
  const root = await fs.realpath(process.cwd());
  input = await fs.realpath(input);
  output = path.resolve(output);
  if (!input.startsWith(root+'/tasks/') || !output.startsWith(root+'/tasks/')
    || path.relative(root,input).split(path.sep)[1] !== path.relative(root,output).split(path.sep)[1]) {
    throw Error('Moderation input and output must belong to the same task');
  }
  await fs.mkdir(output);
  const units = [];
  if (/\.docx?$/i.test(input)) {
    const pdf = path.join(output,'document.pdf');
    await execute(process.execPath,[fileURLToPath(new URL('../../doc2pdf/scripts/doc2pdf.mjs',import.meta.url)),
      'convert',input,'--output',pdf],{timeout:90000,maxBuffer:65536});
    input = pdf;
    onProgress();
  }
  if (/\.pdf$/i.test(input)) await renderPdf(input,output,units,onProgress);
  else if (/\.(?:html?|xhtml|svg|png|jpe?g|webp|bmp|ico)$/i.test(input)) {
    if (/\.(?:png|webp|svg)$/i.test(input)) {
      const bytes = await fs.readFile(input);
      if (/\.png$/i.test(input) && bytes.includes('acTL') || /\.webp$/i.test(input) && bytes.includes('ANIM')
        || /\.svg$/i.test(input) && /<(?:[\w-]+:)?(?:animate\w*|set)\b|@keyframes/i.test(bytes.toString('utf8'))) {
        throw Error('Animated artwork requires a frame-by-frame review');
      }
    }
    await renderVisual(input,output,units,onProgress);
  }
  else throw Error('Unsupported moderation format');
  await fs.writeFile(path.join(output,'units.json'),JSON.stringify(units));
}
