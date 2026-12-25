import { t } from './status-copy.js';
(() => {
  const root=document.querySelector('[data-voice-status]');
  if(!root)return;
  function render(){
  const data=window.SCRIPTA_VOICE_MIGRATION_STATUS;
  if(!data){root.textContent=t("No presentation data yet.");return;}
  const runtimeUnavailable=(data.entries||[]).some(entry=>String(entry.publicationError||'').includes('shf-presentation-creator/runtime/shf-core.js'));
  const queryBefore=root.querySelector('[data-status-search]')?.value||'';
  const focusSearch=document.activeElement===root.querySelector('[data-status-search]');
  const openTitles=new Set([...root.querySelectorAll('details[open]')].map(details=>details.closest('article').dataset.statusBook));
  const labels={'publication-invalid':runtimeUnavailable?t('SHF runtime missing'):t('Invalid SHF archive. Rebuild and republish.'),'qwen-complete':t("Current script published with Qwen voice"),'rendering':t("Generating voice"),'pending-piper':t("Previous Piper recording"),'needs-render':t("Voice generation pending"),'needs-rerender':t("Update Qwen recording"),'untracked':t("Missing project")};
  const reviews={reviewed:t("Script independently reviewed"),'independent-review-pending':t("Rewritten draft awaiting independent review"),'rewrite-pending':t("Editorial rewrite needed")};
  const order=['publication-invalid','qwen-complete','rendering','needs-rerender','pending-piper','needs-render','untracked'];
  const escape=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  const duration=ms=>`${Math.floor(ms/60000)}:${String(Math.round(ms/1000)%60).padStart(2,'0')}`;
  const link=(url,label)=>`<a href="${escape(url)}" target="_blank" rel="noopener noreferrer">${escape(label)}</a>`;
  const planText=value=>typeof value==='string'?value:Array.isArray(value)?value.map(planText).join(' '):value&&typeof value==='object'?Object.entries(value).map(([key,text])=>`${key}: ${planText(text)}`).join(' '):'';
  const stageLabel = code => {
    const labels = {
      text: 'Text', animation: 'Animation', voice: 'Voice', done: 'Done', pending: 'Pending',
      failed: 'Needs attention', interrupted: 'Needs attention', 'review-required': 'Needs review',
      reviewing: 'Needs review', running: 'In progress now', rewriting: 'In progress now',
      built: 'Animations created', generated: 'Voices generated',
    };
    return reviews[code] || (Object.hasOwn(labels, code) ? t(labels[code]) : code);
  };
  const article=entry=>{
    const review=entry.editorialReview;
    const stages=entry.stages||{};
    const failed=(entry.status==='publication-invalid'&&!runtimeUnavailable)||Object.values(stages).some(stage=>['failed','interrupted','review-required'].includes(stage.status));
    const done=stages.animation?.status==='done'&&stages.voice?.status==='done';
    const checking=entry.status==='qwen-complete'||['built','reviewing'].includes(stages.animation?.status)||stages.voice?.status==='generated';
    const state=entry.active?'active':failed?'failed':done?'done':checking?'review':'pending';
    const stateLabel={active:t('In progress now'),failed:t("Needs attention"),done:t("Done"),review:t("Needs review"),pending:t('Pending')}[state];
    const currentSteps=Object.entries(stages).filter(([,stage])=>['running','reviewing','rewriting'].includes(stage.status)).map(([name])=>stageLabel(name));
    const remaining = entry.status === 'publication-invalid'
      ? t(runtimeUnavailable ? 'SHF tools unavailable. Archives are unverified. Book conversion continues.' : 'Invalid SHF archive. Rebuild and republish.')
      : entry.status === 'qwen-complete' ? t('Review audio and visuals separately.')
      : (entry.editorialStatus === 'reviewed' ? '' : t('Finish script review.') + ' ') +
        t('Adapt graphics, record narration, adjust timing, then rebuild and check all three themes.');
    return `<article data-status-book="${escape(entry.title.toLowerCase())}" data-work-state="${state}">
      <div><h3>${link(entry.bookPage,entry.title)} <span class="status-indicator status-indicator-${state}"><span aria-hidden="true">${entry.active?'●':done?'✓':failed?'!':'○'}</span> ${stateLabel}${entry.active&&currentSteps.length?` · ${escape(currentSteps.join(' + '))}`:''}</span></h3>
        <p class="status-stages">${t('Text')}: ${escape(stageLabel(entry.stages?.text?.status||entry.editorialStatus))} · ${t('Animation')}: ${escape(stageLabel(entry.stages?.animation?.status||'pending'))} · ${t('Voice')}: ${escape(stageLabel(entry.stages?.voice?.status||'pending'))}</p>
        ${Object.entries(stages).filter(([,stage])=>['failed','interrupted','review-required'].includes(stage.status)&&stage.note).map(([name,stage])=>`<p class="status-note"><strong>${escape(stageLabel(name))}:</strong> ${escape(stage.note)}</p>`).join('')}
        <p>${escape(reviews[entry.editorialStatus]||t("Review pending"))} · ${entry.scriptWords||0} ${t('Words')} · ${t('Target 1–2 min, maximum 2 min')}</p>
        <p>${t('Published voice')}: ${escape(entry.publishedVoice||entry.voice||t("Unknown voice"))} · ${duration(entry.durationMs||0)}.</p>
        <p>${t('Planned voice')}: ${escape(entry.plannedVoice||t("Not set, voice generation unavailable"))}.</p>
      </div>
      <div class="status-actions">${link(entry.bookPage,t('Book'))}${entry.animationPage?link(entry.animationPage,t("Published animation")):''}</div>
      <details${openTitles.has(entry.title.toLowerCase())?' open':''}><summary>${t('Narration and film plan')}</summary>
        ${review?.hook?`<p class="status-hook"><strong>${t('Opening hook')}:</strong> ${escape(review.hook)}</p>`:''}
        ${review?.distinctiveContribution?`<p><strong>${t('Distinctive idea')}:</strong> ${escape(planText(review.distinctiveContribution))}</p>`:''}
        <h4>${t('Exact narration')}</h4>
        ${(entry.script||[]).map(scene=>{
          const plan=entry.visualPlan?.scenes?.find(item=>item.sceneId===scene.id);
          return `<section class="status-scene"><h5>${escape(scene.title)}</h5>
            ${plan?`<p><strong>${t('On screen')}:</strong> ${escape(planText(plan.composition))}</p>`:''}
            <ol>${scene.lines.map((line,index)=>{
              const intent=review?.independentReview?.sentenceIntentions?.find(item=>item.sceneId===scene.id&&item.line===index+1);
              const cue=plan?.cues?.find(item=>item.line===index+1);
              return `<li><p class="status-spoken">${escape(line)}</p><dl class="status-direction">
                <div><dt>${t('Purpose')}</dt><dd>${escape(planText(intent?.purpose)||t('Final review pending'))}</dd></div>
                <div><dt>${t('Viewer response')}</dt><dd>${escape(planText(intent?.viewerResponse)||t('Final review pending'))}</dd></div>
                <div><dt>${t('Voice')}</dt><dd>${escape(scene.emotions?.[index]||t('Pending'))} · ${t('Intensity')} ${Math.round((scene.intensities?.[index]||0)*100)}% · ${t('Pause')} ${((scene.pausesMs?.[index]||0)/1000).toFixed(1)} s</dd></div>
                <div><dt>${t('Exact TTS direction')}</dt><dd>${escape(scene.voiceDirections?.[index]||t('Pending'))}</dd></div>
                <div><dt>${t('Visual cue')}</dt><dd>${escape(planText(cue?.visualAction)||t('Detailed visual plan pending'))}</dd></div>
              </dl></li>`;
            }).join('')}</ol>
            ${plan?`<p><strong>${t('Keep')}:</strong> ${escape(planText(plan.keep)||t('None'))}<br><strong>${t('Remove')}:</strong> ${escape(planText(plan.remove)||t('None'))}<br><strong>${t('Add or change')}:</strong> ${escape(planText(plan.addOrChange)||t('None'))}</p>`:''}
          </section>`;
        }).join('')}
        <h4>${t('Proposed visual plan')}</h4>
        <p>${escape(planText(review?.visualPlan)||t('Detailed visual plan pending'))}</p>
        <p>${entry.presentationPlan?.scenes||0} ${t('Selected scenes')} · ${entry.presentationPlan?.beats||0} ${t('Narration sentences')}. ${t('Audio determines the final duration.')}</p>
        ${entry.visualPlan?.checks?`<p><strong>${t('Checks before completion')}:</strong> ${escape(planText(entry.visualPlan.checks))}</p>`:''}
        <h4>${t('Remaining work')}</h4><p>${escape(remaining)}</p>
      </details>
    </article>`;
  };
  const c=data.editorialCounts||{};
  const active=data.entries.filter(entry=>entry.active);
  const finished=data.entries.filter(entry=>entry.status==='qwen-complete'&&entry.animationCompleted&&entry.voiceGenerated);
  const finishedTable=`<section class="status-group status-finished" data-finished-films><h2>${t('Completed and published films')} <small>${finished.length}</small></h2><p class="status-note">${t('Verified animation and new voice published.')}</p>${finished.length?`<div class="status-table-scroll"><table><thead><tr><th scope="col">${t('Book')}</th><th scope="col">${t('Duration')}</th><th scope="col">${t('Voice')}</th><th scope="col">${t('Links')}</th></tr></thead><tbody>${finished.map(entry=>`<tr data-status-book="${escape(entry.title.toLowerCase())}"><th scope="row">${link(entry.bookPage,entry.title)}</th><td>${duration(entry.durationMs)}</td><td>${escape(entry.publishedVoiceId||entry.publishedVoice||entry.voice)}</td><td><div class="status-actions">${link(entry.animationPage,t("Watch film"))}${link(entry.bookPage,t('Book'))}</div></td></tr>`).join('')}</tbody></table></div>`:'<p>' + t('No completed films yet.') + '</p>'}</section>`;
  const gate = runtimeUnavailable ? t('SHF tools unavailable. Archives are unverified. Book conversion continues.')
    : data.productionPause?.paused ? t('Presentations paused by the editor. Progress saved. Resume on request.') : '';
  root.innerHTML=`${gate ? `<p class="status-gate">${escape(gate)}</p>` : ''}
    <p class="status-updated">${t('Updated')}: ${new Date(data.updatedAt).toLocaleString(document.documentElement.lang)} · ${t('Checked every minute')} · ${t('Book presentations')}</p>
    <p class="status-gate">${data.conversionGate==='plans-reviewed' ? t('Scripts and visual plans ready. Voice and film tracked separately.') : `${t('Visual plans ready')}: ${data.visualPlans||0}/${data.entries.length} · ${t('Voice production awaits script and plan review.')}`}</p>
    <div class="status-counts"><div><strong>${active.length}</strong><span>${t('In progress now')}</span></div><div><strong>${data.entries.length}</strong><span>${t('Presentations tracked')}</span></div><div><strong>${c.reviewed||0}</strong><span>${t('Reviewed texts')}</span></div><div data-production-count="animations"><strong>${data.productionCounts?.animations||0}</strong><span>${t('Animations created')}</span><small>${t('Visuals checked')}</small></div><div data-production-count="voices"><strong>${data.productionCounts?.voices||0}</strong><span>${t('Voices generated')}</span><small>${t('Current script recorded')}</small></div><div data-production-count="published"><strong>${data.productionCounts?.published??data.counts?.['qwen-complete']??0}</strong><span>${t('New films published')}</span><small>${t('Voice and animation packaged')}</small></div><div data-production-count="publication-invalid"><strong>${data.productionCounts?.publicationInvalid??data.counts?.['publication-invalid']??0}</strong><span>${runtimeUnavailable?t("Unverified archives"):t("Invalid SHF archives")}</span><small>${runtimeUnavailable?t("SHF runtime missing"):t("Rebuild required")}</small></div></div>
    <label class="status-search">${t('Search presentations')}<input type="search" placeholder="${t('Book title')}" data-status-search></label>
    ${active.length?`<section class="status-group status-active"><h2>${t('In progress now')} <small>${active.length}</small></h2><div class="status-list">${active.map(article).join('')}</div></section>`:'<p class="status-idle">' + t('No book is being processed.') + '</p>'}
    ${finishedTable}
    ${order.map(key=>{const entries=data.entries.filter(entry=>entry.status===key&&!entry.active);return entries.length?`<section class="status-group"><h2>${labels[key]} <small>${entries.length}</small></h2><div class="status-list">${entries.map(article).join('')}</div></section>`:'';}).join('')}`;
  root.querySelector('[data-status-search]').addEventListener('input',event=>{
    const query=event.target.value.toLowerCase().trim();
    root.querySelectorAll('[data-status-book]').forEach(article=>{article.hidden=!article.dataset.statusBook.includes(query);});
    root.querySelectorAll('.status-group').forEach(group=>{group.hidden=![...group.querySelectorAll('[data-status-book]')].some(article=>!article.hidden)&&!(group.hasAttribute('data-finished-films')&&!finished.length&&!query);});
  });
  const search=root.querySelector('[data-status-search]');search.value=queryBefore;search.dispatchEvent(new Event('input'));
  if(focusSearch)search.focus({preventScroll:true});
  }
  render();
  let refreshing=false;
  const refresh=()=>{
    if(refreshing)return;
    refreshing=true;
    const script=document.createElement('script');
    script.src=`assets/voice-migration-status.js?t=${Date.now()}`;
    script.onload=()=>{refreshing=false;script.remove();render();};
    script.onerror=()=>{refreshing=false;script.remove();};
    document.head.append(script);
  };
  setInterval(refresh,60000);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh();});
})();
