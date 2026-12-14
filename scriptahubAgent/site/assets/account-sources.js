import { showToast } from './notifications.js';

export async function mountSources(host, api) {
  const ro = document.documentElement.lang === 'ro';
  const t = (en, romanian) => ro ? romanian : en;
  const el = (tag, text, props = {}) => Object.assign(document.createElement(tag), {textContent:text,...props});
  const button = (label, type = 'button') => el('button',label,{
    type,className:'button button-no-icon' + (type === 'button' ? ' button-quiet' : ''),
  });
  const section = el('section','');
  const list = el('ul','',{className:'account-source-list'});
  const add = button(t('Add repository','Adaugă repo'));
  add.setAttribute('aria-haspopup','dialog');
  const sync = button(t('Refresh catalogue from repositories','Actualizează catalogul din repo-uri'));
  const syncHelp = el('p',t('Load new books and editions from the saved repositories.',
    'Încarcă acum cărțile noi și edițiile actualizate din repo-urile salvate.'),{className:'account-policy-help',id:'account-sources-sync-help'});
  sync.setAttribute('aria-describedby',syncHelp.id);
  const heading = el('h2',t('Catalogue sources','Sursele catalogului'),{id:'account-sources-title'});
  const header = el('div','',{className:'account-sources-heading'});
  const headerActions = el('div','',{className:'account-sources-heading-actions'});
  headerActions.append(add,sync);
  header.append(heading,headerActions);
  section.setAttribute('aria-labelledby',heading.id);
  const empty = el('p',t('No repositories configured.','Nu ai configurat niciun repo.'),{className:'account-policy-help'});
  const dialog = el('dialog','',{className:'site-dialog'});
  dialog.setAttribute('aria-labelledby','account-source-dialog-title');
  section.append(header,syncHelp,list,empty,dialog);

  let {settings:saved} = await api('/settings/sources');
  function render() {
    list.replaceChildren(...saved.repositories.map((url,index) => {
      const row = el('li','');
      const address = el('span',url,{className:'account-source-address',dir:'ltr'});
      const actions = el('div','',{className:'account-source-row-actions'});
      const edit = button(t('Edit','Editează'));
      edit.setAttribute('aria-haspopup','dialog');
      edit.addEventListener('click',() => openEditor('edit',index));
      const remove = button(t('Remove','Elimină'));
      remove.setAttribute('aria-haspopup','dialog');
      remove.addEventListener('click',() => openEditor('remove',index));
      actions.append(edit,remove);
      row.append(address,actions);
      return row;
    }));
    empty.hidden = saved.repositories.length > 0;
  }

  function openEditor(action, index) {
    const adding = action === 'add';
    const removing = action === 'remove';
    const current = saved.repositories[index];
    const title = adding ? t('Add repository','Adaugă repo')
      : removing ? t('Remove repository','Elimină repo-ul') : t('Edit repository','Editează repo-ul');
    const dialogHeader = el('header','',{className:'site-dialog-header'});
    const close = el('button','',{type:'button',className:'site-icon-button site-dialog-close'});
    close.setAttribute('aria-label',t('Close','Închide'));
    close.addEventListener('click',() => dialog.close());
    dialogHeader.append(el('h2',title,{id:'account-source-dialog-title'}),close);
    const form = el('form','',{className:'site-dialog-body account-source-dialog-form'});
    const input = el('input','',{type:'url',required:true,maxLength:4096,value:current ?? '',
      placeholder:'https://github.com/ScriptaHub/fiction'});
    if (removing) {
      form.append(el('p',t('Remove this repository from the catalogue sources?',
        'Elimini acest repo din sursele catalogului?')),
      el('p',current,{className:'account-source-address',dir:'ltr'}));
    } else {
      const field = el('label','',{className:'form-field'});
      field.append(el('span',t('Repository URL','Adresa repo-ului')),input);
      const help = el('p',t('Paste the GitHub repository link. ScriptaHub will load the list of books from that repository.',
        'Lipește linkul către repo-ul de pe GitHub. ScriptaHub va încărca de acolo lista de cărți.'),
      {className:'account-policy-help',id:'account-source-url-help'});
      input.setAttribute('aria-describedby',help.id);
      form.append(field,help);
    }
    const error = el('p','',{className:'workflow-status error',hidden:true});
    error.setAttribute('role','alert');
    const actions = el('div','',{className:'site-dialog-actions'});
    const cancel = button(t('Cancel','Renunță'));
    cancel.addEventListener('click',() => dialog.close());
    const submit = button(adding ? t('Add repository','Adaugă repo')
      : removing ? t('Remove','Elimină') : t('Save','Salvează'),'submit');
    const label = el('span',submit.textContent,{className:'account-source-submit-label'});
    const spinner = el('span','',{className:'account-spinner',hidden:true});
    spinner.setAttribute('aria-hidden','true');
    submit.classList.add('account-source-submit');
    submit.replaceChildren(label,spinner);
    const status = el('p','',{className:'sr-only'});
    status.setAttribute('role','status');
    actions.append(cancel,submit);
    form.append(error,actions);
    dialog.replaceChildren(dialogHeader,form,status);

    function setPending(pending) {
      input.disabled = close.disabled = cancel.disabled = submit.disabled = pending;
      spinner.hidden = !pending;
      if (pending) form.setAttribute('aria-busy','true');
      else form.removeAttribute('aria-busy');
      status.textContent = pending ? t('Saving repository settings…','Se salvează setările repo-ului…') : '';
    }

    dialog.oncancel = event => { if (submit.disabled) event.preventDefault(); };
    form.addEventListener('submit',async event => {
      event.preventDefault();
      if (submit.disabled) return;
      const repositories = [...saved.repositories];
      if (adding) repositories.push(input.value.trim());
      else if (removing) repositories.splice(index,1);
      else repositories[index] = input.value.trim();

      setPending(true);
      error.hidden = true;
      let refresh;
      try {
        ({settings:saved, refresh} = await api('/settings/sources',{repositories}));
      } catch (failure) {
        setPending(false);
        error.textContent = failure.message;
        error.hidden = false;
        (removing ? submit : input).focus();
        return;
      }
      dialog.close();
      setPending(false);
      render();
      (list.children[index]?.querySelector('button') || add).focus();
      if (refresh?.failed || refresh?.skipped) {
        showToast(t('Settings saved. Some repositories could not be loaded. Refresh the catalogue.',
          'Setările au fost salvate. Unele repo-uri nu au putut fi încărcate. Actualizează catalogul.'),'error');
      } else {
        showToast(t('Settings saved. The catalogue has been refreshed.','Setările au fost salvate. Catalogul a fost actualizat.'),'success');
      }
    });
    dialog.showModal();
    (removing ? cancel : input).focus();
  }

  add.addEventListener('click',() => openEditor('add'));
  sync.addEventListener('click',async () => {
    if (sync.disabled) return;
    const controls = [add,sync,...list.querySelectorAll('button')];
    for (const control of controls) control.disabled = true;
    section.setAttribute('aria-busy','true');
    try {
      const {changed, skipped} = await api('/settings/sources/sync',{});
      if (skipped) {
        showToast(t('Some repositories could not be loaded. The catalogue shows the sources that responded.',
          'Unele repo-uri nu au putut fi încărcate. Catalogul afișează sursele care au putut fi citite.'),'info');
      } else {
        showToast(changed
          ? t('The catalogue has been refreshed.','Catalogul a fost actualizat.')
          : t('The catalogue is already up to date.','Catalogul este deja la zi.'),'success');
      }
    } catch (error) {
      showToast(t('Could not refresh the catalogue from the saved repositories.',
        'Catalogul nu a putut fi actualizat din repo-urile salvate.'),'error');
    } finally {
      for (const control of controls) control.disabled = false;
      section.removeAttribute('aria-busy');
    }
  });

  render();
  host.replaceChildren(section);
}
