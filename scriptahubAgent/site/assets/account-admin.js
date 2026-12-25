import { accountText as t } from './dashboard-copy.js';
import { createPricingFields } from './account-pricing.js?v=stripe-units-1';
import { pointsApi } from './account-points.js?v=credit-release-1';

export async function mountAdministration(host, api = pointsApi, {creditPurchasesEnabled = false} = {}) {
  const el=(tag,text,props={})=>Object.assign(document.createElement(tag),{textContent:text,...props});
  const form=el('form','',{className:'account-settings-form'});
  const status=el('p',t("Loading credit settings…"),{role:'status'});
  const fields=new Map();
  const groups=[
    [t("New users"),[
      ['initialCredits',t("Initial credits")],
    ],t("Granted once when a user first uses ScriptaHub. To grant more credits to a specific user, open the Users tab.")],
    [t("Contribution rewards"),[
      ['bookReward',t("Published manuscript reward")],
      ['correctionReward',t("Correction reward per collaborator and published edition")],
    ],t("Rewards are awarded only after publication. All accepted corrections from one collaborator in an edition receive one reward.")],
    [t("Processing costs in credits"),[
      ['editionCost',t("New edition cost")],
      ['promptBookCost',t("AI book generation cost")],
      ['forkCost',t("Derived book cost")],
      ['animationCost',t("Animation suggestion cost")],
    ]],
    [t("Expiration and notifications"),[
      ['rewardValidityDays',t("Reward validity in days (0: no expiration)")],
      ['firstNoticeDays',t("First reminder, days before expiration (0: disabled)")],
      ['lastNoticeDays',t("Last reminder, days before expiration (0: disabled)")],
    ]],
  ];
  for(const [title,definitions,note] of groups){
    const group=el('fieldset','');group.append(el('legend',title));
    for(const [name,caption] of definitions){
      const label=el('label',''),input=el('input','',{type:'number',min:0,max:name.endsWith('Days')?3650:1000000,step:1,required:true});
      input.name=name;fields.set(name,input);label.append(el('span',caption),input);group.append(label);
    }
    if(note)group.append(el('p',note,{className:'account-policy-help'}));
    form.append(group);
  }
  const pricing=creditPurchasesEnabled ? createPricingFields() : null;
  if(pricing)form.append(pricing.group);
  const submit=el('button',t("Save"),{type:'submit',className:'button button-quiet',disabled:true});
  const reset=el('button',t("Reset"),{type:'button',className:'button button-quiet button-no-icon account-settings-reset',disabled:true});
  const resetIcon=document.createElementNS('http://www.w3.org/2000/svg','svg');
  for(const [name,value] of Object.entries({viewBox:'0 0 24 24',fill:'none',stroke:'currentColor','stroke-width':'1.8','stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true',focusable:'false'}))resetIcon.setAttribute(name,value);
  const resetPath=document.createElementNS(resetIcon.namespaceURI,'path');
  resetPath.setAttribute('d','M3 10a9 9 0 1 1 2.9 8.1M3 4v6h6');resetIcon.append(resetPath);reset.prepend(resetIcon);
  const actions=el('div','',{className:'account-settings-actions'});actions.append(reset,submit);form.append(actions);
  host.replaceChildren(form,status);
  const controls=[...fields.values(),...(pricing?.controls || []),submit,reset];
  const edited=new Set();let pending=false,loading=true,savedPolicy=null,savedPricing=null;
  for(const [name,input] of fields)input.oninput=()=>edited.add(name);
  const applyPolicy=(points,preserveEdits=false)=>{for(const [name,input] of fields)if(!preserveEdits || !edited.has(name))input.value=points?.[name] ?? '';};
  const equal=(a,b)=>a && Object.keys(b).every(key=>a[key]===b[key]);
  reset.onclick=()=>{
    if(pending || loading || (!pricing && !savedPolicy))return;
    applyPolicy(savedPolicy);pricing?.apply(savedPricing || {});edited.clear();status.textContent='';
  };
  form.onsubmit=async event=>{
    event.preventDefault();if(pending || loading || (!pricing && !savedPolicy) || !form.reportValidity())return;
    const points=Object.fromEntries([...fields].map(([name,input])=>[name,input.valueAsNumber]));
    if(points.firstNoticeDays && points.lastNoticeDays>points.firstNoticeDays){
      status.textContent=t("The first reminder must be at least as early as the last one.");return;
    }
    const price=pricing?.read();if(pricing && !price)return;
    pending=true;controls.forEach(input=>{input.disabled=true;});status.textContent='';let priceSaved=false;
    try {
      if(price && !equal(savedPricing,price)) {
        await api('/offer-settings',price);savedPricing={...price};priceSaved=true;
        document.dispatchEvent(new CustomEvent('scriptahub:points-pricing'));
      }
      if(!equal(savedPolicy,points)) {
        const result=await api('/policy',points);savedPolicy={...result.points};
        document.dispatchEvent(new CustomEvent('scriptahub:points-policy'));
      }
      applyPolicy(savedPolicy);pricing?.apply(savedPricing);edited.clear();
      status.textContent=t("Settings saved.");
    } catch(error) {
      status.textContent=priceSaved
        ? t("The price was saved, but the credit rules were not. Your edits are kept; save again to finish.")
        : error.message;
    } finally {pending=false;controls.forEach(input=>{input.disabled=false;});}
  };
  const reads=[api('/policy')];
  if(pricing)reads.push(api('/offer-settings'));
  const results=await Promise.allSettled(reads);
  if(results[0].status==='fulfilled'){savedPolicy={...results[0].value.points};applyPolicy(savedPolicy,true);}
  if(results[1]?.status==='fulfilled'){savedPricing={...results[1].value};pricing.apply(savedPricing,{preserveEdits:true});}
  status.textContent=results.some(result=>result.status==='rejected')
    ? t("Some settings could not be loaded. Enter all required values to save, or refresh the page to try loading again.") : '';
  loading=false;submit.disabled=reset.disabled=!pricing && !savedPolicy;
}
