import { i18n } from './i18n/languages.js';
import { accountText as t, accountLanguage } from './dashboard-copy.js';
import { mountPoints, pointsApi } from './account-points.js?v=users-errors-1';
import { newSubmissionId } from './submission-policy.js';

const el = (tag, text, props = {}) => Object.assign(document.createElement(tag), {textContent:text, ...props});
const button = key => el('button', t(key), {type:'button',className:'button button-quiet'});
const personName = user => user.displayName || user.username || user.email || t("Unnamed account");
const roles = user => (user.roles || []).map(role => role === 'admin' ? t("Administrator") : role === 'user' || role === 'selfRegistered' ? t("Member") : role).join(' · ');
const date = value => i18n.date(accountLanguage(), value, {dateStyle:'medium'}) || '—';

function errorMessage(error, action) {
  if (error.status === 401) return t("Your session has expired. Sign in again.");
  if (error.code === 'account_service_access') return t("The account service did not authorize this action. Ask a platform administrator to check the access settings.");
  if (error.status === 403) return t("This action requires administrator access.");
  if (error.status === 429) return t("There were too many requests. Wait a moment and try again.");
  if (error.status === 504) return t("The account service took too long to respond. Try again.");
  if (error.code === 'users_page_invalid') return t("This page of users is invalid. Search again.");
  if (error.code === 'credit_award_invalid') return t("Enter a valid number of credits and a reason.");
  if (error.code === 'account_service_rejected' || error.status === 400) return action === 'list'
    ? t("The account service rejected the request for the user list. If it keeps happening, contact an administrator.")
    : t("The account service rejected the credit award. If it keeps happening, contact an administrator.");
  return action === 'list'
    ? t("The user list could not be loaded. Try searching again.")
    : t("The credit award could not be confirmed. Try again.");
}

export async function mountUsers(host) {
  const listView = el('div',''), detailView = el('div','',{hidden:true});
  const searchForm = el('form','',{className:'account-user-search'});
  const label = el('label',t("Find a user"));
  const search = el('input','',{type:'search',maxLength:200,placeholder:t("Email or name")});
  label.append(search);
  const find = button("Search");find.type='submit';searchForm.append(label,find);
  const status = el('p','',{role:'status',className:'account-users-status'});
  const columns = el('div','',{className:'account-user-columns',hidden:true});
  columns.setAttribute('aria-hidden','true');
  columns.append(el('span',t("Name and email")),el('span',t("Role")),el('span',t("Joined")));
  const list = el('ul','',{className:'account-user-list'});
  const pages = el('nav','',{className:'account-user-pages'});pages.setAttribute('aria-label',t("Users pages"));
  listView.append(el('h2',t("Users and credit awards")),searchForm,status,columns,list,pages);host.replaceChildren(listView,detailView);
  let request = 0, timer;

  async function showDetails(user, item) {
    listView.hidden=true;detailView.hidden=false;
    const back = button("Back to users");
    back.onclick=()=>{detailView.hidden=true;listView.hidden=false;(item.isConnected ? item : search).focus();};
    const heading = el('h2',personName(user));heading.tabIndex=-1;
    const header = el('header','',{className:'account-user-detail-header'});
    header.append(heading,back);
    const facts = el('dl','',{className:'account-user-facts'});
    for (const [name,value] of [[t("Email"),user.email],[t("Role"),roles(user)],[t("Joined"),date(user.createdAt)]]) {
      const row=el('div','');row.append(el('dt',name),el('dd',value || '—'));facts.append(row);
    }
    const balance = el('div','',{className:'account-user-points'});
    const grantForm = el('form','',{className:'account-user-grant'});
    const amount = el('input','',{type:'number',min:1,max:1000000,step:1,required:true});
    const reason = el('input','',{type:'text',maxLength:500,required:true});
    const field = (caption,input) => {const label=el('label',caption);label.append(input);return label;};
    const grant = button("Grant credits");grant.type='submit';grant.disabled=true;
    const grantStatus = el('p','',{role:'status'});
    const actions = el('div','',{className:'account-settings-actions'});
    actions.append(grantStatus,grant);
    grantForm.append(field(t("Credits"),amount),field(t("Reason"),reason),actions);
    const award = el('section','',{className:'account-user-award'});
    award.append(el('h3',t("Award credits")),grantForm);
    detailView.replaceChildren(header,facts,award,balance);
    heading.focus();
    let requestId, pending=false;
    grantForm.oninput=()=>{if(!pending)requestId=undefined;};
    grantForm.onsubmit=async event=>{
      event.preventDefault();if(pending || !grantForm.reportValidity())return;
      requestId ||= newSubmissionId();pending=true;grant.disabled=amount.disabled=reason.disabled=true;grantStatus.textContent='';
      try {
        await pointsApi('/grant',{userId:user.id,amount:amount.valueAsNumber,reason:reason.value,requestId});
        await points.refresh();
        grantStatus.textContent=t("Credits awarded.");
        amount.value=reason.value='';requestId=undefined;
      } catch(error) {grantStatus.textContent=errorMessage(error,'grant');}
      finally {pending=false;grant.disabled=amount.disabled=reason.disabled=false;}
    };
    // The personal points view has its own state and is never switched to this user.
    const points = await mountPoints(balance,{userId:user.id});
    grant.disabled=false;
  }

  async function load(start=0) {
    const token=++request;
    status.textContent=t("Loading users…");list.setAttribute('aria-busy','true');
    try {
      const result=await pointsApi('/users?'+new URLSearchParams({search:search.value.trim(),start}));
      if(token!==request)return;
      list.replaceChildren();pages.replaceChildren();
      columns.hidden=!result.users.length;
      for(const user of result.users){
        const row=el('li',''), item=el('button','',{type:'button',className:'account-user-item'});
        const identity=el('span','',{className:'account-user-identity'});
        const name=personName(user);
        identity.append(el('strong',name));
        if (user.email && user.email !== name) identity.append(el('span',user.email));
        const role=el('span',roles(user) || '—',{className:'account-user-role'});
        const joined=el('span','',{className:'account-user-date'});
        joined.append(el('span',t("Joined: "),{className:'sr-only'}), date(user.createdAt));
        item.append(identity,role,joined);
        item.onclick=()=>void showDetails(user,item);
        row.append(item);list.append(row);
      }
      const total=result.totalCount ?? result.users.length;
      status.textContent=result.users.length ? t("{first}–{last} of {total} users", {first: start+1, last: start+result.users.length, total}) : t("No matching users.");
      const previous=button("Previous"),next=button("Next");
      previous.onclick=()=>void load(Math.max(0,start-25));next.onclick=()=>void load(start+25);
      if(start)pages.append(previous);if(start+result.users.length<total)pages.append(next);
    }catch(error){if(token===request){columns.hidden=true;list.replaceChildren();pages.replaceChildren();status.textContent=errorMessage(error,'list');}}
    finally{if(token===request)list.removeAttribute('aria-busy');}
  }
  searchForm.onsubmit=event=>{event.preventDefault();clearTimeout(timer);void load();};
  search.oninput=()=>{clearTimeout(timer);++request;timer=setTimeout(()=>void load(),250);};
  await load();
}
