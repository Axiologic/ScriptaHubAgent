import { controlText, nextTheme, themeTitle } from './i18n/controls.js';
import { languages as supported, selectedLanguage, saveLanguage } from './i18n/languages.js';
import { discoveryTitles, featuredBookLabels, featuredNextLabels, featuredPreviousLabels, librarianSectionLabels, librarianMissionPrompt, copy, cloudInstruction, cloudPreviewInstruction, cloudCloseLabel, homeLoadingLabels, emptyShelfLabels, clearFilterLabels } from './i18n/locales/site.js';
import { homeLabels, createLabels, allBooksLabels, legalFooterLabels, loginLabels, accountLabels, errorLabels as homeErrorLabels, moreLabels } from './i18n/locales/common.js';
(() => {
  "use strict";

  import(new URL("notifications.js", import.meta.url));
  import(new URL("book-covers.js", import.meta.url));

  const scriptUrl = import.meta.url;
  const loadCatalogue = (view, params, signal) => import(new URL("catalogue-client.js", scriptUrl)).then(client => client.catalogue(view, params, signal));
  const staticCollection = globalThis.SCRIPTA_COLLECTION;
  const bookContext = document.getElementById("book-context");
  const currentBook = bookContext ? JSON.parse(bookContext.textContent) :
    staticCollection?.books?.find(book => book.id === document.body.dataset.bookId);

  const supportedLanguages = supported.map(code => {
    const name = new Intl.DisplayNames([code], { type: "language" }).of(code);
    return { code, name: name.charAt(0).toLocaleUpperCase(code) + name.slice(1) };
  });
  const siteRootUrl = new URL("../", scriptUrl);
  globalThis.ScriptaSiteLanguages = supportedLanguages;
  let headerSignedIn = null;
  const siteScaleKey = "scripta-site-scale-v2";
  const siteThemeKey = "scripta-site-theme";
  const headerIcon = name => {
    const shapes = {
      home: '<path d="m3 10 9-7 9 7M5 9v12h5v-7h4v7h5V9"/>',
      books: '<path d="M3 4h4v16H3zM9 4h4v16H9zM15 5l4-1 4 15-4 1z"/>',
      plus: '<path d="M12 5v14M5 12h14"/>',
      account: '<circle cx="12" cy="8" r="3.5"/><path d="M5 21v-2a7 7 0 0 1 14 0v2"/>',
      sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19M5 19l1.4-1.4M17.6 6.4 19 5"/>',
      moon: '<path d="M20.5 13a8.5 8.5 0 0 1-9.5-9.5A8.5 8.5 0 1 0 20.5 13Z"/>',
    };
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${shapes[name]}</svg>`;
  };
  function arrangeHeader(tools, language) {
    const header = tools.closest('.site-header');
    header.classList.add('header-unified');
    let navigation = tools.querySelector('.header-navigation');
    if (!navigation) { navigation = document.createElement('nav'); navigation.className = 'header-navigation'; tools.prepend(navigation); }
    navigation.setAttribute('aria-label', homeLabels[language]);
    for (const [selector, icon, label] of [
      ['[data-home-link]', 'home', homeLabels[language]],
      ['[data-all-books-link]', 'books', allBooksLabels[language]],
    ]) {
      const link = tools.querySelector(selector);
      link.innerHTML = headerIcon(icon) + `<span class="sr-only">${label}</span>`;
      link.title = label;
      link.setAttribute('aria-label', label);
      navigation.append(link);
    }
    tools.querySelector('[data-header-librarian]')?.remove();
    let preferences = tools.querySelector('.header-preferences');
    if (!preferences) { preferences = document.createElement('div'); preferences.className = 'header-preferences'; tools.append(preferences); }
    let textSize = preferences.querySelector('.header-text-size');
    if (!textSize) {
      textSize = document.createElement('div'); textSize.className = 'header-text-size';
      const toggle = document.createElement('button'); toggle.type = 'button'; toggle.className = 'header-text-toggle';
      toggle.textContent = 'Aa';
      toggle.setAttribute('aria-expanded', 'false');
      textSize.append(toggle, tools.querySelector('.site-scale')); preferences.append(textSize);
    }
    const sizeToggle = textSize.querySelector('.header-text-toggle');
    sizeToggle.title = controlText(language, 'Text size');
    for (const [selector,key] of [
      ['.header-text-toggle','Text size'], ['.site-scale','Text size'],
      ['[data-site-smaller]','Decrease text size'], ['[data-site-larger]','Increase text size'],
      ['[data-site-size]','Reset text size'], ['[data-language-select]','Language'],
    ]) tools.querySelector(selector)?.setAttribute('aria-label', controlText(language, key));
    const label = tools.querySelector('.language-picker .sr-only');
    if (label) label.textContent = controlText(language, 'Language');
    if (!sizeToggle.onclick) {
      const panel = textSize.querySelector('.site-scale');
      panel.id ||= `header-text-size-${document.querySelectorAll('.header-text-size').length}`;
      sizeToggle.setAttribute('aria-controls', panel.id);
      sizeToggle.onclick = () => {
        const open = sizeToggle.getAttribute('aria-expanded') !== 'true';
        sizeToggle.setAttribute('aria-expanded', String(open));
        textSize.classList.toggle('is-open', open);
      };
      const close = () => { sizeToggle.setAttribute('aria-expanded', 'false'); textSize.classList.remove('is-open'); };
      document.addEventListener('click', event => { if (!textSize.contains(event.target)) close(); });
      textSize.addEventListener('keydown', event => { if (event.key === 'Escape') { close(); sizeToggle.focus(); } });
    }
    preferences.append(tools.querySelector('.theme-switcher'), tools.querySelector('.language-picker'));
    let actions = tools.querySelector('.header-actions');
    if (!actions) { actions = document.createElement('div'); actions.className = 'header-actions'; tools.append(actions); }
    const create = tools.querySelector('[data-create-link]');
    create.innerHTML = headerIcon('plus') + `<span>${createLabels[language]}</span>`;
    const account = tools.querySelector('[data-account-link]');
    actions.append(create, account.closest('.header-account-menu'));
    tools.append(navigation, preferences, actions);
  }
  const boundedSiteScale = value => Number.isFinite(Number(value)) ? Math.max(.8, Math.min(1.5, Number(value))) : 1;
  const savedSiteScale = () => {
    try { return boundedSiteScale(localStorage.getItem(siteScaleKey) ?? 1); } catch { return 1; }
  };
  const applySiteScale = (value, persist = false) => {
    const scale = boundedSiteScale(value);
    document.documentElement.style.setProperty("--site-scale", scale.toFixed(2));
    document.documentElement.dataset.largeText = String(scale >= 1.25);
    document.querySelectorAll("[data-site-size]").forEach((node) => { node.textContent = `${Math.round(scale * 100)}%`; });
    document.querySelectorAll("[data-site-smaller]").forEach(node => { node.disabled = scale <= .8; });
    document.querySelectorAll("[data-site-larger]").forEach(node => { node.disabled = scale >= 1.5; });
    if (persist) try { localStorage.setItem(siteScaleKey, scale.toFixed(2)); } catch { /* Storage is optional. */ }
    requestAnimationFrame(() => document.dispatchEvent(new CustomEvent("scriptahub:scalechange", { detail: { scale } })));
  };
  const setupSiteScale = () => {
    applySiteScale(savedSiteScale());
    document.querySelectorAll("[data-site-smaller]").forEach((button) => { button.onclick = () => applySiteScale(savedSiteScale() - .05, true); });
    document.querySelectorAll("[data-site-larger]").forEach((button) => { button.onclick = () => applySiteScale(savedSiteScale() + .05, true); });
    document.querySelectorAll("[data-site-size]").forEach((button) => { button.onclick = () => applySiteScale(1, true); });
  };
  const storedTheme = () => {
    try { const theme=localStorage.getItem(siteThemeKey); return ["light","orange","nord","dark","dark-orange"].includes(theme)?theme:"light"; } catch { return "light"; }
  };
  const ensureThemeToggle = () => {
    document.querySelectorAll(".theme-switcher").forEach((control) => {
      control.removeAttribute("role");
      control.removeAttribute("aria-label");
      if (control.querySelector("[data-theme-toggle]")) return;
      control.innerHTML = '<button type="button" data-theme-toggle></button>';
    });
  };
  const applyTheme = (theme, persist = false) => {
    const selected = ["light","orange","nord","dark","dark-orange"].includes(theme) ? theme : "light";
    document.documentElement.dataset.theme = selected;
    document.querySelectorAll("[data-theme-toggle]").forEach((button) => {
      button.innerHTML = headerIcon(selected.startsWith("dark") ? "moon" : "sun");
      button.title = themeTitle(document.documentElement.lang, selected);
      button.setAttribute("aria-label", button.title);
      button.removeAttribute("aria-pressed");
      button.dataset.themeCurrent = selected;
    });
    document.querySelectorAll('.brand-icon,link[rel="icon"][type="image/svg+xml"]').forEach(node=>{
      const key=node.tagName==='IMG'?'src':'href';
      if(!node.dataset.baseIcon)node.dataset.baseIcon=node[key];
      node[key]=['orange','nord','dark-orange'].includes(selected)?new URL(`assets/librarian-icon-${selected==='dark-orange'?'orange':selected}.svg`,siteRootUrl).href:node.dataset.baseIcon;
    });
    if (persist) {
      try { localStorage.setItem(siteThemeKey, selected); if(!selected.startsWith("dark"))localStorage.setItem("scripta-site-light-theme",selected);else localStorage.setItem("scripta-site-dark-theme",selected); } catch { /* Storage may be unavailable. */ }
    }
  };
  // Generated headers already carry these elements; runtime-created shells use the same navigation.
  const ensureHeaderBranding = () => {
    for(const header of document.querySelectorAll('.site-header')){
      const wordmark=header.querySelector('.wordmark');
      if(wordmark&&!wordmark.querySelector('.brand-icon')){
        const icon=document.createElement('img');icon.className='brand-icon';icon.alt='';
        icon.src=new URL('assets/librarian-icon.svg',siteRootUrl).href;wordmark.prepend(icon);
      }
      const tools = header.querySelector('.header-tools');
      if (tools && !tools.querySelector('.site-scale')) tools.insertAdjacentHTML('beforeend', '<div class="site-scale" aria-label="Site text size"><button type="button" data-site-smaller aria-label="Decrease site size">A−</button><button type="button" data-site-size aria-label="Reset site size">100%</button><button type="button" data-site-larger aria-label="Increase site size">A+</button></div>');
      if (tools && !tools.querySelector('.theme-switcher')) tools.insertAdjacentHTML('beforeend', '<div class="theme-switcher"><button type="button" data-theme-toggle></button></div>');
      if (tools && !tools.querySelector('.language-picker')) tools.insertAdjacentHTML('beforeend', '<label class="language-picker"><span class="sr-only">Language</span><select data-language-select aria-label="Language"></select></label>');
      const create=header.querySelector('[data-create-link]');
      if(create&&!header.querySelector('[data-home-link]')){
        const home=document.createElement('a');home.className='header-home';home.dataset.homeLink='';
        home.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 10.5 12 3l9 7.5M5.5 9v11h5v-6h3v6h5V9"/></svg><span>Home</span>';
        create.before(home);
      }
    }
  };
  const setupTheme = () => {
    ensureThemeToggle();
    applyTheme(storedTheme());
    document.querySelectorAll("[data-theme-toggle]").forEach((button) => {
      button.addEventListener("click", () => applyTheme(nextTheme(document.documentElement.dataset.theme), true));
    });
  };
  const displayKeyword = (value) => String(value).split(" ").map((word) => word ? word[0].toLocaleUpperCase() + word.slice(1) : word).join(" ");
  const escape = (value) => String(value).replace(/[&<>'"]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" })[character]);
  const isBookPage = () => document.body.dataset.bookPage === "true";
  const isAppPage = () => document.body.dataset.appPage === "true";
  const assetPath = (path) => path;
  const keywordSearchHref = (keyword, language) => {
    const params = new URLSearchParams({ lang: language, keyword: keyword.id });
    return `index.html?${params.toString()}`;
  };
  const languageName = (language) => supportedLanguages.find((item) => item.code === language)?.name || language;

  function replaceText(selector, value, htmlValue = false) {
    const node = document.querySelector(selector);
    if (!node) return;
    if (htmlValue) node.innerHTML = value;
    else node.textContent = value;
  }

  function syncHeaderAccount(menu, language) {
    const login = menu.querySelector('.header-login');
    const logout = menu.querySelector('[data-header-logout]');
    const toggle = menu.querySelector('button');
    const panel = menu.querySelector('.header-account-options');
    const labels = loginLabels;
    const [loginLabel, logoutLabel] = labels[language] || labels.en;
    login.textContent = loginLabel;
    logout.textContent = logoutLabel;
    menu.dataset.accountLanguage = language;
    menu.classList.toggle("is-pending", headerSignedIn === null);
    login.hidden = headerSignedIn !== false;
    toggle.hidden = headerSignedIn !== true;
    if (!headerSignedIn) {
      panel.hidden = true;
      toggle.setAttribute('aria-expanded', 'false');
    }
    if (headerSignedIn !== null) {
      import(new URL('assets/activity-notifications.js', siteRootUrl)).then(({ syncActivityMenu }) => {
        if (menu.isConnected) syncActivityMenu(menu, { root: siteRootUrl, language: menu.dataset.accountLanguage, signedIn: headerSignedIn });
      }).catch(() => {});
    }
  }

  async function refreshHeaderSession() {
    const response = await fetch(new URL('api/session', siteRootUrl), {
      method: 'HEAD', credentials: 'same-origin', cache: 'no-store', redirect: 'manual',
    }).catch(() => null);
    headerSignedIn = response?.status === 204;
    for (const menu of document.querySelectorAll('.header-account-menu')) {
      syncHeaderAccount(menu, menu.dataset.accountLanguage);
    }
    const collaboratorLink = document.querySelector("[data-book-contributors][data-manage-book-collaborators]");
    if (collaboratorLink) {
      collaboratorLink.hidden = true;
      if (headerSignedIn) {
        const {revealCollaboratorManagement} = await import(new URL("assets/book-collaborators.js", siteRootUrl));
        await revealCollaboratorManagement(collaboratorLink, siteRootUrl, document.body.dataset.bookId, selectedLanguage());
      }
    }
  }

  function localizeGlobalHeader(language) {
    for (const button of document.querySelectorAll('[data-theme-toggle]')) {
      button.title = themeTitle(language, document.documentElement.dataset.theme);
      button.setAttribute('aria-label', button.title);
    }
    document.querySelectorAll('.site-header .header-tools').forEach(tools => {
      let link = tools.querySelector('[data-account-link]');
      if (!link) {
        link = document.createElement('a');
        link.dataset.accountLink = '';
        link.className = 'header-home header-account';
        link.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="4"></circle><path d="M4 21v-2a8 8 0 0 1 16 0v2"></path></svg>'; 
        tools.append(link);
      }
      const accountLabel = accountLabels[language] || accountLabels.en;
      link.setAttribute('aria-label', accountLabel);
      link.title = accountLabel;
      link.href = new URL(`account/index.html?lang=${language}`, siteRootUrl).href;
      let menu = tools.querySelector('.header-account-menu');
      if (!menu?.querySelector('nav')) {
        menu ||= document.createElement('div');
        menu.className = 'header-account-menu';
        const toggle = document.createElement('button');
        toggle.type = 'button';
        toggle.className = 'header-home header-account site-icon-button';
        toggle.setAttribute('aria-expanded', 'false');
        toggle.innerHTML = headerIcon('account');
        const panel = document.createElement('nav');
        panel.className = 'header-account-options';
        panel.id = `header-account-options-${document.querySelectorAll('.header-account-menu').length}`;
        panel.hidden = true;
        toggle.setAttribute('aria-controls', panel.id);
        tools.append(menu);
        const login = menu.querySelector('.header-login') || document.createElement('a');
        login.className = 'header-login';
        const logout = document.createElement('a');
        logout.dataset.headerLogout = '';
        logout.className = 'account-menu-link';
        menu.replaceChildren(toggle, panel, login);
        panel.append(link, logout);
        import(new URL('assets/account-context.js', siteRootUrl)).then(({ accountLoginPath, accountLogoutPath }) => {
          function updateReturnPaths() {
            login.href = accountLoginPath(siteRootUrl, location.href);
            logout.href = accountLogoutPath(siteRootUrl, location.href);
          }
          updateReturnPaths();
          menu.addEventListener('focusin', updateReturnPaths);
          menu.addEventListener('click', updateReturnPaths);
          addEventListener('popstate', updateReturnPaths);
        });
        const close = () => { panel.hidden = true; toggle.setAttribute('aria-expanded', 'false'); };
        toggle.addEventListener('click', () => {
          panel.hidden = !panel.hidden;
          toggle.setAttribute('aria-expanded', String(!panel.hidden));
        });
        panel.addEventListener('click', event => { if (event.target.closest('a[href]')) close(); });
        document.addEventListener('click', event => { if (!menu.contains(event.target)) close(); });
        menu.addEventListener('keydown', event => {
          if (event.key === 'Escape') { close(); toggle.focus(); }
        });
      }
      menu.querySelector('button').setAttribute('aria-label', accountLabel);
      menu.querySelector('button').title = accountLabel;
      menu.querySelector('nav').setAttribute('aria-label', accountLabel);
      syncHeaderAccount(menu, language);
      link.className = 'account-menu-link';
      link.textContent = accountLabel;
      let dashboard = tools.querySelector('[data-dashboard-link]');
      if (!dashboard) {
        dashboard = document.createElement('a');
        dashboard.dataset.dashboardLink = '';
        dashboard.className = 'account-menu-link';
        link.before(dashboard);
      }
      dashboard.textContent = controlText(language, 'Dashboard');
      dashboard.href = new URL(`account/dashboard.html?lang=${language}`, siteRootUrl).href;
      for (const item of [link, dashboard]) {
        if (new URL(item.href).pathname === location.pathname) item.setAttribute('aria-current', 'page');
        else item.removeAttribute('aria-current');
      }
    });
    document.querySelectorAll("[data-home-link], .site-header .wordmark").forEach((link) => {
      link.href = new URL(`index.html?lang=${language}`, siteRootUrl).href;
      if (link.hasAttribute("data-home-link")) {
        const label = homeLabels[language] || homeLabels.en;
        link.querySelector("span").textContent = label;
        link.setAttribute("aria-label", label);
        link.title = label;
        if (document.body.dataset.homePage === "true") link.setAttribute("aria-current", "page");
      }
    });
    document.querySelectorAll("[data-create-link]").forEach((link) => {
      link.textContent = createLabels[language];
      link.setAttribute("aria-label", createLabels[language]);
      link.title = createLabels[language];
      const url = new URL(link.getAttribute("href"), location.href);
      url.searchParams.set("lang", language);
      link.href = url.href;
    });
    document.querySelectorAll(".site-header .header-tools").forEach((tools) => {
      let link = tools.querySelector("[data-all-books-link]");
      if (!link) {
        link = document.createElement("a");
        link.className = "header-all-books";
        link.dataset.allBooksLink = "";
        tools.querySelector("[data-create-link]")?.insertAdjacentElement("afterend", link);
      }
      link.textContent = allBooksLabels[language];
      link.href = new URL(`all-books/index.html?lang=${language}`, siteRootUrl).href;
      if (document.body.dataset.allBooksPage === "true") link.setAttribute("aria-current", "page");
    });
    document.querySelectorAll('.site-header .header-tools').forEach(tools => arrangeHeader(tools, language));
    const footerWords = legalFooterLabels[language];
    Object.entries(footerWords).forEach(([key, label]) => {
      document.querySelectorAll(`[data-footer-${key}]`).forEach((link) => { link.textContent = label; });
    });
    document.querySelectorAll("[data-legal-link]").forEach((link) => {
      const url = new URL(link.getAttribute("href"), location.href);
      url.searchParams.set("lang", language);
      link.href = url.href;
    });
  }

  function setupMissionBookTooltips(container) {
    let tooltip = document.querySelector("[data-mission-book-tooltip]");
    if (!tooltip) {
      tooltip = document.createElement("div");
      tooltip.className = "mission-book-tooltip";
      tooltip.dataset.missionBookTooltip = "";
      tooltip.setAttribute("role", "dialog");
      tooltip.hidden = true;
      tooltip.innerHTML = '<strong data-tooltip-title></strong><p data-tooltip-description data-text-show></p><a data-tooltip-link></a>';
      document.body.append(tooltip);
    }
    tooltip.hidden = true;
    if (container.dataset.tooltipBound) return;
    container.dataset.tooltipBound = "true";

    let activeIcon = null;
    let hideTimer = 0;
    const cancelHide = () => {
      if (!hideTimer) return;
      clearTimeout(hideTimer);
      hideTimer = 0;
    };
    const hide = () => {
      cancelHide();
      activeIcon?.classList.remove("has-open-tooltip");
      activeIcon = null;
      tooltip.hidden = true;
      ScriptaBookView.unmount(tooltip);
    };
    const scheduleHide = () => {
      cancelHide();
      hideTimer = setTimeout(hide, 180);
    };
    const place = (icon) => {
      if (tooltip.hidden || !icon?.isConnected) return;
      const padding = 12;
      const gap = 11;
      const anchor = icon.getBoundingClientRect();
      const bounds = tooltip.getBoundingClientRect();
      let left = anchor.left + anchor.width / 2 - bounds.width / 2;
      let top = anchor.top - bounds.height - gap;
      if (top < padding) top = anchor.bottom + gap;
      tooltip.style.left = `${Math.max(padding, Math.min(left, window.innerWidth - bounds.width - padding))}px`;
      tooltip.style.top = `${Math.max(padding, Math.min(top, window.innerHeight - bounds.height - padding))}px`;
    };
    const show = (icon) => {
      if (!icon || !container.contains(icon)) return;
      cancelHide();
      activeIcon?.classList.remove("has-open-tooltip");
      activeIcon = icon;
      activeIcon.classList.add("has-open-tooltip");
      ScriptaBookView.unmount(tooltip);
      tooltip.querySelector("[data-tooltip-title]").textContent = icon.dataset.bookTitle;
      tooltip.querySelector("[data-tooltip-description]").textContent = icon.dataset.bookDescription;
      const link = tooltip.querySelector("[data-tooltip-link]");
      link.textContent = icon.dataset.bookAction;
      link.href = icon.href;
      tooltip.setAttribute("aria-label", icon.dataset.bookTitle);
      tooltip.hidden = false;
      ScriptaBookView.mount(tooltip);
      place(icon);
    };
    container.addEventListener("pointerover", (event) => {
      const icon = event.target.closest("[data-mission-book]");
      if (!icon || icon === activeIcon) return;
      show(icon);
    });
    container.addEventListener("pointerout", (event) => {
      if (!activeIcon || activeIcon.contains(event.relatedTarget) || tooltip.contains(event.relatedTarget)) return;
      scheduleHide();
    });
    container.addEventListener("focusin", (event) => show(event.target.closest("[data-mission-book]")));
    container.addEventListener("focusout", (event) => {
      if (activeIcon?.contains(event.relatedTarget) || tooltip.contains(event.relatedTarget)) return;
      scheduleHide();
    });
    tooltip.addEventListener("pointerenter", cancelHide);
    tooltip.addEventListener("pointerleave", scheduleHide);
    tooltip.addEventListener("focusin", cancelHide);
    tooltip.addEventListener("focusout", (event) => { if (!tooltip.contains(event.relatedTarget)) scheduleHide(); });
    window.addEventListener("blur", hide);
    window.addEventListener("scroll", hide, { passive: true });
    window.addEventListener("resize", () => place(activeIcon), { passive: true });
    document.addEventListener("keydown", (event) => { if (event.key === "Escape") hide(); });
  }

  function missionBookIconMarkup(book, language, index) {
    const data = ScriptaBookView.model(book, language);
    return `<a class="mission-book-icon" href="${escape(data.href)}" aria-label="${escape(`${data.details}: ${data.title}`)}" data-mission-book data-book-id="${escape(data.id)}" data-book-title="${escape(data.title)}" data-book-description="${escape(data.description)}" data-book-action="${escape(data.details)}" style="--book-tilt:${((index % 7) - 3) * .42}deg"><img data-book-cover ${data.thumbnail ? `src="${escape(data.thumbnail)}"` : ""} alt="" loading="lazy" decoding="async"></a>`;
  }

  function setupMissionBookStrip(container, language, details, books, nextCursor) {
    container._disposeMissionStrip?.();
    const pool = [...books];
    let loadingBatch;
    const strip = container.closest(".home-feature-strip");
    if (!pool.length) {
      container._disposeMissionStrip = null;
      container.hidden = true;
      strip?.classList.add("is-empty");
      strip?.querySelector("[data-featured-card-link]")?.remove();
      if (details) details.innerHTML = `<p>${escape(emptyShelfLabels[language])}</p>`;
      return;
    }
    container.hidden = false;
    strip?.classList.remove("is-empty");
    const pending = new Set();
    let poolIndex = Math.floor(Math.random() * pool.length);
    let slotCount = 0;
    let replacementSlot = 0;
    let visibleBooks = [];
    let disposed = false;
    let featuredShow = null;

    const renderDetails = (book) => {
      if (!details) return;
      [featuredShow] = ScriptaBookView.render(details, book, { variant: "featured", language, kicker: featuredBookLabels[language] });
      if (strip) {
        let link = strip.querySelector("[data-featured-card-link]");
        if (!link) {
          link = document.createElement("a");
          link.dataset.featuredCardLink = "";
          link.className = "featured-card-link";
          // Existing title and View Book links provide keyboard navigation.
          link.tabIndex = -1;
          link.setAttribute("aria-hidden", "true");
          strip.append(link);
        }
        link.href = ScriptaBookView.model(book, language).href;
      }
    };

    const syncFeaturedCardHeight = () => {
      if (!details) return;
      ScriptaBookView.alignCover(container, details.parentElement);
    };

    const nextBook = (excluded = new Set()) => {
      for (let attempt = 0; attempt < pool.length; attempt += 1) {
        const book = pool[poolIndex % pool.length];
        poolIndex += 1;
        if (!excluded.has(book.id)) return book;
      }
      return pool[poolIndex++ % pool.length];
    };
    const renderSlots = () => {
      const availableWidth = Math.max(220, container.clientWidth);
      const featuredCover = container.classList.contains("mission-featured-cover");
      const stacked = globalThis.matchMedia?.("(max-width: 860px)").matches;
      const cloud = document.querySelector("[data-keyword-cloud]");
      const missionCopy = document.querySelector("[data-mission-copy]");
      const availableHeight = !stacked && cloud && missionCopy
        ? cloud.getBoundingClientRect().bottom - missionCopy.getBoundingClientRect().bottom - 8
        : 100;
      // Let the covers consume the real vertical room left by the copy. This
      // is especially important at smaller site scales: fewer, legible books
      // are preferable to many tiny icons above a large empty area.
      const coverHeight = featuredCover ? availableWidth * 1.5 : Math.max(96, Math.min(190, availableHeight - 8));
      const coverWidth = coverHeight * 2 / 3;
      container.style.setProperty("--mission-book-height", `${coverHeight.toFixed(1)}px`);
      container.style.setProperty("--mission-book-width", `${coverWidth.toFixed(1)}px`);
      container.style.setProperty("--mission-strip-height", `${(coverHeight + 8).toFixed(1)}px`);
      const desiredCount = featuredCover ? 1 : Math.max(3, Math.floor((availableWidth - 24 + 9) / (coverWidth + 9)));
      if (desiredCount === slotCount && container.firstElementChild) {
        syncFeaturedCardHeight();
        return;
      }
      slotCount = desiredCount;
      document.querySelector("[data-mission-book-tooltip]")?.setAttribute("hidden", "");
      visibleBooks = visibleBooks.slice(0, slotCount);
      const excluded = new Set(visibleBooks.map((book) => book.id));
      while (visibleBooks.length < slotCount) {
        const book = nextBook(excluded);
        visibleBooks.push(book);
        excluded.add(book.id);
      }
      container.innerHTML = `<div class="mission-book-set">${visibleBooks.map((book, index) => missionBookIconMarkup(book, language, index)).join("")}</div>`;
      if (details && visibleBooks[0]) renderDetails(visibleBooks[0]);
      syncFeaturedCardHeight();
    };
    const replaceIcon = async (icon, direction = 1) => {
      const slotIndex = [...container.querySelectorAll("[data-mission-book]")].indexOf(icon);
      if (slotIndex < 0 || pool.length < 2) return;
      if (direction > 0 && pool.indexOf(visibleBooks[slotIndex]) === pool.length - 1 && nextCursor !== null) {
        if (loadingBatch) return;
        loadingBatch = loadCatalogue("home", { lang: language, cursor: nextCursor });
        try {
          const batch = await loadingBatch;
          if (disposed || !icon.isConnected || icon.classList.contains("is-leaving")) return;
          const ids = new Set(pool.map(book => book.id));
          pool.push(...batch.books.filter(book => !ids.has(book.id)));
          nextCursor = batch.next;
        } catch (error) {
          if (error.status === 409) {
            nextCursor = null;
            if (!disposed && selectedLanguage() === language) void renderHome(language);
            return;
          }
        }
        finally { loadingBatch = undefined; }
      }
      const replacement = details
        ? pool[(pool.indexOf(visibleBooks[slotIndex]) + direction + pool.length) % pool.length]
        : nextBook(new Set(visibleBooks.map(book => book.id)));
      icon.classList.add("is-leaving");
      details?.classList.add("is-card-leaving");
      const swapTimer = setTimeout(() => {
        pending.delete(swapTimer);
        if (disposed || !icon.isConnected) return;
        const replacementMarkup = document.createElement("template");
        replacementMarkup.innerHTML = missionBookIconMarkup(replacement, language, Math.floor(Math.random() * 7));
        const fresh = replacementMarkup.content.firstElementChild;
        icon.dataset.bookId = fresh.dataset.bookId;
        icon.dataset.bookTitle = fresh.dataset.bookTitle;
        icon.dataset.bookDescription = fresh.dataset.bookDescription;
        icon.dataset.bookAction = fresh.dataset.bookAction;
        icon.href = fresh.href;
        icon.setAttribute("aria-label", fresh.getAttribute("aria-label"));
        icon.style.cssText = fresh.style.cssText;
        icon.querySelector("img").src = fresh.querySelector("img").src;
        icon.classList.remove("is-leaving");
        icon.classList.add("is-entering");
        visibleBooks[slotIndex] = replacement;
        if (details?.isConnected) {
          renderDetails(replacement);
          details.classList.remove("is-card-leaving");
          details.classList.add("is-card-entering");
          const cardTimer = setTimeout(() => {
            pending.delete(cardTimer);
            details.classList.remove("is-card-entering");
          }, 480);
          pending.add(cardTimer);
        }
        const arriveTimer = setTimeout(() => {
          pending.delete(arriveTimer);
          icon.classList.remove("is-entering");
        }, 420);
        pending.add(arriveTimer);
      }, 220);
      pending.add(swapTimer);
    };
    const replaceNext = () => {
      if (disposed || document.hidden || (details && (!featuredShow?.completed || !featuredShow.visible || (details.closest(".home-feature-strip") || details).matches(":hover, :focus-within")))) return;
      const icons = [...container.querySelectorAll("[data-mission-book]")];
      for (let attempt = 0; attempt < icons.length; attempt += 1) {
        const icon = icons[replacementSlot % icons.length];
        replacementSlot = (replacementSlot + 1) % icons.length;
        if (icon.matches(":hover, :focus-within") || icon.classList.contains("has-open-tooltip") || icon.classList.contains("is-leaving")) continue;
        replaceIcon(icon);
        return;
      }
    };

    const controls = [];
    if (details && strip && pool.length > 1) {
      strip.classList.add("has-featured-navigation");
      for (const [position, direction, labels, chevron] of [
        ["previous", -1, featuredPreviousLabels, "m14 6-6 6 6 6"],
        ["next", 1, featuredNextLabels, "m10 6 6 6-6 6"],
      ]) {
        const button = document.createElement("button");
        button.type = "button";
        button.setAttribute(`data-featured-${position}`, "");
        button.className = `featured-carousel-control featured-carousel-${position}`;
        button.title = labels[language];
        button.setAttribute("aria-label", button.title);
        button.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${chevron}"/></svg>`;
        button.addEventListener("click", () => {
          const icon = container.querySelector("[data-mission-book]:not(.is-leaving)");
          if (icon) replaceIcon(icon, direction);
        });
        strip.append(button);
        controls.push(button);
      }
    }
    renderSlots();
    const observer = globalThis.ResizeObserver ? new ResizeObserver(renderSlots) : null;
    observer?.observe(container);
    const missionLayout = container.closest(".discovery-mission");
    if (missionLayout) observer?.observe(missionLayout);
    if (details) observer?.observe(details);
    document.addEventListener("scriptahub:scalechange", renderSlots);
    const interval = setInterval(replaceNext, details ? 250 : 6200);
    container._disposeMissionStrip = () => {
      disposed = true;
      if (details) ScriptaBookView.unmount(details);
      controls.forEach(button => button.remove());
      strip?.classList.remove("has-featured-navigation");
      clearInterval(interval);
      pending.forEach(clearTimeout);
      observer?.disconnect();
      document.removeEventListener("scriptahub:scalechange", renderSlots);
    };
    setupMissionBookTooltips(container);
  }

  function setLanguagePicker(language) {
    for (const select of document.querySelectorAll("[data-language-select]")) {
      select.innerHTML = supportedLanguages.map(({ code, name }) => `<option value="${code}"${code === language ? " selected" : ""}>${escape(name)}</option>`).join("");
      select.onchange = () => setLanguage(select.value);
    }
  }

  function setLanguage(language) {
    saveLanguage(language);
    const url = new URL(location.href);
    url.searchParams.set("lang", language);
    if (document.body.dataset.workflowPage === 'legal') {
      location.assign(url.href);
      return;
    }
    history.replaceState({}, "", url);
    if (isAppPage()) {
      document.documentElement.lang = language;
      localizeGlobalHeader(language);
      setLanguagePicker(language);
      document.dispatchEvent(new CustomEvent("scriptahub:language", { detail: { language } }));
      return;
    }
    renderHome(language);
  }

  function bookCard(book, language) {
    return ScriptaBookView.markup(book, { language });
  }

  function moreResults(container, language, next, load) {
    if (next === null) return;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "button button-quiet keyword-more";
    button.textContent = moreLabels[language];
    button.onclick = async () => {
      button.disabled = true;
      try { await load(next); button.remove(); }
      catch { button.disabled = false; }
    };
    container.append(button);
  }

  let keywordRequest;
  async function renderKeywordSelection(keywordId, language, { updateHistory = false, scroll = false } = {}) {
    const browser = document.querySelector("[data-keyword-browser]");
    if (!browser) return;
    if (updateHistory) {
      const url = new URL(location.href);
      url.searchParams.set("lang", language);
      url.searchParams.set("keyword", keywordId);
      url.searchParams.delete("q");
      history.pushState({}, "", url);
    }
    const query = keywordId ? "" : new URL(location.href).searchParams.get("q") || "";
    const view = keywordId ? "keyword" : "search";
    keywordRequest?.abort();
    const request = keywordRequest = new AbortController();
    const words = copy[language];
    const results = browser.querySelector("[data-keyword-results]");
    const clear = browser.querySelector("[data-keyword-clear]");
    if (globalThis.textShow) ScriptaBookView.unmount(results);
    browser.hidden = true;
    results.replaceChildren();
    document.title = `ScriptaHub · ${words.libraryTitle}`;
    if (!keywordId && !query) return;

    const getPage = cursor => loadCatalogue(view, { lang: language, keyword: keywordId, q: query, cursor }, request.signal);
    try {
      const first = await getPage();
      if (request.signal.aborted || (keywordId && !first.keyword)) return;
      const heading = first.keyword ? displayKeyword(first.keyword.label) : query;
      replaceText("[data-keyword-kicker]", first.keyword ? words.keyword : words.search);
      replaceText("[data-keyword-title]", heading);
      replaceText("[data-keyword-count]", words.booksTagged(first.total));
      clear.textContent = clearFilterLabels[language];
      const appendPage = data => {
        if (request.signal.aborted) return;
        results.insertAdjacentHTML("beforeend", data.books.map(book => bookCard(book, language)).join(""));
        ScriptaBookView.mount(results);
        moreResults(results, language, data.next, async cursor => {
          try { appendPage(await getPage(cursor)); }
          catch (error) {
            if (request.signal.aborted) return;
            if (error.status === 409) await renderKeywordSelection(keywordId, language);
            else throw error;
          }
        });
      };
      appendPage(first);
      if (!first.total) results.textContent = words.searchEmpty;
      browser.hidden = false;
      document.title = `${heading} · ScriptaHub`;
      clear.onclick = () => {
        const url = new URL(location.href);
        url.searchParams.delete("keyword");
        url.searchParams.delete("q");
        history.pushState({}, "", url);
        void renderKeywordSelection(null, language);
      };
      if (scroll) requestAnimationFrame(() => browser.scrollIntoView({ behavior: "smooth", block: "start" }));
    } catch (error) {
      if (!request.signal.aborted) console.error(error);
    }
  }

  function setupCardNavigation() {
    if (document.documentElement.dataset.cardNavigationBound) return;
    document.documentElement.dataset.cardNavigationBound = "true";
    document.addEventListener("click", (event) => {
      const animation = event.target.closest("a[data-animation-link]");
      if (animation && event.isTrusted && !event.defaultPrevented && event.button === 0 &&
          !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey &&
          !animation.hasAttribute("download") && (!animation.target || animation.target === "_self") &&
          document.visibilityState === "visible") {
        const destination = new URL(animation.href);
        const film = currentBook?.animation &&
          new URL(currentBook.animation.page, siteRootUrl).pathname === destination.pathname;
        if (film && destination.origin === location.origin) {
          try {
            const token = crypto.randomUUID();
            destination.hash = "";
            sessionStorage.setItem("scriptahub:animation-start", JSON.stringify({
              token, href: destination.href, createdAt: Date.now()
            }));
            destination.hash = "start=" + token;
            event.preventDefault();
            location.assign(destination.href);
          } catch { /* Storage restrictions retain ordinary navigation and Play. */ }
          return;
        }
      }
      const card = event.target.closest(".book-card[data-book-url]");
      if (!card || event.defaultPrevented || event.target.closest("a, button, input, select, textarea, label")) return;
      location.assign(card.dataset.bookUrl);
    });
    document.addEventListener("keydown", (event) => {
      if ((event.key !== "Enter" && event.key !== " ") || !event.target.matches(".book-card[data-book-url]")) return;
      event.preventDefault();
      location.assign(event.target.dataset.bookUrl);
    });
  }

  function setupBookHeroAlignment() {
    const hero = document.querySelector(".book-hero");
    const cover = hero?.querySelector(".cover-link");
    const details = hero?.querySelector(".book-details");
    if (!hero || !cover || !details) return;
    const sync = () => ScriptaBookView.alignCover(cover, hero);
    const observer = globalThis.ResizeObserver ? new ResizeObserver(sync) : null;
    observer?.observe(cover);
    window.addEventListener("resize", sync, { passive: true });
    document.addEventListener("scriptahub:scalechange", sync);
    sync();
  }

  function setupCoverPreview(language) {
    const trigger = document.querySelector("[data-cover-preview]");
    if (!trigger) return;
    const dialog = document.createElement("dialog");
    dialog.className = "site-dialog cover-preview";
    dialog.setAttribute("aria-label", trigger.getAttribute("aria-label"));
    const close = document.createElement("button");
    close.type = "button";
    close.className = "site-icon-button site-dialog-close site-dialog-close-overlay";
    close.setAttribute("aria-label", cloudCloseLabel[language]);
    const artwork = trigger.querySelector("img").cloneNode();
    dialog.append(close, artwork);
    document.body.append(dialog);
    trigger.setAttribute("aria-haspopup", "dialog");
    trigger.addEventListener("click", () => {
      dialog.showModal();
      document.body.classList.add("cover-preview-open");
      close.focus();
    });
    close.addEventListener("click", () => dialog.close());
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) dialog.close();
    });
    dialog.addEventListener("close", () => {
      document.body.classList.remove("cover-preview-open");
      trigger.focus({ preventScroll: true });
    });
  }

  function renderCloud(language, keywords) {
    const cloud = document.querySelector("[data-keyword-cloud]");
    if (!cloud) return;
    if (!keywords.length) { cloud.hidden = true; return; }
    cloud.hidden = false;
    // The landing-page cloud intentionally uses the exact interactive component
    // embedded in every book page.  Keep this small fallback below only for a
    // locally opened page where the component script failed to load.
    const sharedCloud = globalThis.ScriptaKeywordCloud;
    if (sharedCloud?.mount) {
      const words = keywords.map((keyword) => ({
        ...keyword,
        href: keywordSearchHref(keyword, language),
      }));
      sharedCloud.mount(cloud, words, {
        ariaLabel: copy[language].discoverTitle,
        instruction: cloudPreviewInstruction[language],
        modalInstruction: cloudInstruction[language],
        closeLabel: cloudCloseLabel[language],
        showInstruction: false,
        onSelect: (keyword) => renderKeywordSelection(keyword.id, language, { updateHistory: true, scroll: true }),
      });
      return;
    }
    if (cloud._dispose) cloud._dispose();
    const words = keywords.map((keyword) => ({ ...keyword, label: displayKeyword(keyword.label), href: keywordSearchHref(keyword, language) }));
    const maximum = Math.max(...words.map((item) => item.count));
    const priorInstruction = cloud.nextElementSibling;
    if (priorInstruction?.classList.contains("cloud-instruction")) priorInstruction.remove();
    cloud.innerHTML = `<canvas tabindex="0" aria-label="${escape(copy[language].discoverTitle)}"></canvas><nav class="sr-only">${words.map((keyword) => `<a href="${escape(keyword.href)}">${escape(keyword.label)}</a>`).join("")}</nav>`;
    const canvas = cloud.querySelector("canvas");
    const context = canvas.getContext("2d");
    const random = (index, salt) => {
      const value = Math.sin((index + 1) * 127.1 + salt * 311.7) * 43758.5453123;
      return value - Math.floor(value);
    };
    const nodes = words.map((keyword, index) => {
      return { keyword, x: random(index, 1) * 2 - 1, y: random(index, 2) * 2 - 1, z: random(index, 3) * 2 - 1 };
    });
    let rotationX = -.18;
    let rotationY = .45;
    let velocityX = 0;
    let velocityY = .0022;
    let zoom = 1;
    let active = false;
    let dragDistance = 0;
    let lastX = 0;
    let lastY = 0;
    let hits = [];
    let frame = 0;

    const resize = () => {
      const bounds = canvas.getBoundingClientRect();
      const density = Math.min(globalThis.devicePixelRatio || 1, 2);
      canvas.width = Math.max(1, Math.round(bounds.width * density));
      canvas.height = Math.max(1, Math.round(bounds.height * density));
      context.setTransform(density, 0, 0, density, 0, 0);
    };
    const rotate = (node) => {
      const cosY = Math.cos(rotationY), sinY = Math.sin(rotationY);
      const cosX = Math.cos(rotationX), sinX = Math.sin(rotationX);
      const x = node.x * cosY - node.z * sinY;
      const z = node.x * sinY + node.z * cosY;
      return { x, y: node.y * cosX - z * sinX, z: node.y * sinX + z * cosX };
    };
    const draw = () => {
      const bounds = canvas.getBoundingClientRect();
      const spreadX = bounds.width * .47 * zoom;
      const spreadY = bounds.height * .43 * zoom;
      const centreX = bounds.width / 2;
      const centreY = bounds.height / 2;
      context.clearRect(0, 0, bounds.width, bounds.height);
      context.save();
      context.translate(centreX, centreY);
      const projected = nodes.map((node) => ({ ...node, point: rotate(node) })).sort((left, right) => left.point.z - right.point.z);
      hits = [];
      projected.forEach((node) => {
        const depth = .44 + (node.point.z + 1) * .34;
        const x = node.point.x * spreadX;
        const y = node.point.y * spreadY;
        const importance = .75 + (node.keyword.count / maximum) * 1.55;
        const size = (8.2 + importance * 3.4) * depth;
        const hue = 128 + Math.round((node.point.z + 1) * 36) + (node.keyword.count % 4) * 13;
        context.globalAlpha = .31 + depth * .67;
        context.font = `${Math.round(size)}px Inter, ui-sans-serif, system-ui, sans-serif`;
        context.textAlign = "center";
        context.textBaseline = "middle";
        context.fillStyle = `hsl(${hue} 76% ${58 + depth * 21}%)`;
        context.shadowColor = `hsla(${hue} 90% 64% / .66)`;
        context.shadowBlur = 11 * depth;
        context.fillText(node.keyword.label, x, y);
        const measured = context.measureText(node.keyword.label).width;
        hits.push({ x: centreX + x, y: centreY + y, width: measured, height: size * 1.38, keyword: node.keyword, depth });
      });
      context.restore();
    };
    const animate = () => {
      if (!active) {
        rotationX += velocityX;
        rotationY += velocityY;
        velocityX *= .94;
        velocityY = Math.abs(velocityY) < .0022 ? .0022 : velocityY * .94;
      }
      draw();
      frame = requestAnimationFrame(animate);
    };
    const pointerPosition = (event) => ({ x: event.clientX, y: event.clientY });
    canvas.addEventListener("pointerdown", (event) => {
      active = true; dragDistance = 0;
      ({ x: lastX, y: lastY } = pointerPosition(event));
      canvas.setPointerCapture(event.pointerId);
    });
    canvas.addEventListener("pointermove", (event) => {
      if (!active) return;
      const point = pointerPosition(event);
      const dx = point.x - lastX, dy = point.y - lastY;
      dragDistance += Math.abs(dx) + Math.abs(dy);
      rotationY += dx * .008; rotationX += dy * .008;
      velocityY = dx * .0012; velocityX = dy * .0012;
      lastX = point.x; lastY = point.y;
    });
    const release = (event) => {
      active = false;
      if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    };
    canvas.addEventListener("pointerup", release);
    canvas.addEventListener("pointercancel", release);
    canvas.addEventListener("click", (event) => {
      if (dragDistance > 8) return;
      const bounds = canvas.getBoundingClientRect();
      const x = event.clientX - bounds.left, y = event.clientY - bounds.top;
      const hit = hits.filter((item) => Math.abs(x - item.x) <= item.width / 2 && Math.abs(y - item.y) <= item.height / 2).sort((a, b) => b.depth - a.depth)[0];
      if (hit) renderKeywordSelection(hit.keyword.id, language, { updateHistory: true, scroll: true });
    });
    canvas.addEventListener("wheel", (event) => {
      event.preventDefault();
      zoom = Math.max(.7, Math.min(1.55, zoom - Math.sign(event.deltaY) * .08));
    }, { passive: false });
    canvas.addEventListener("keydown", (event) => {
      if (event.key === "ArrowLeft") rotationY -= .14;
      else if (event.key === "ArrowRight") rotationY += .14;
      else if (event.key === "ArrowUp") rotationX -= .14;
      else if (event.key === "ArrowDown") rotationX += .14;
      else if (event.key === "+" || event.key === "=") zoom = Math.min(1.55, zoom + .08);
      else if (event.key === "-") zoom = Math.max(.7, zoom - .08);
      else return;
      event.preventDefault();
    });
    const observer = new ResizeObserver(resize);
    observer.observe(cloud);
    resize(); animate();
    cloud._dispose = () => { cancelAnimationFrame(frame); observer.disconnect(); };
  }

  let homeRequest;

  async function renderHome(language) {
    homeRequest?.abort();
    const request = homeRequest = new AbortController();
    const words = copy[language];
    document.documentElement.lang = language;
    localizeGlobalHeader(language);
    replaceText("[data-home-loading-text]", homeLoadingLabels[language]);
    document.title = `ScriptaHub · ${words.libraryTitle}`;
    replaceText("[data-hero-kicker]", words.heroKicker);
    replaceText("[data-hero-title]", words.heroTitle, true);
    globalThis.ScriptaHomeLibrarian?.localize(language);
    const missionBooks = document.querySelector("[data-mission-books]");
    const featuredBook = document.querySelector("[data-featured-book]");
    replaceText("[data-discover-kicker]", words.discoverKicker); replaceText("[data-discover-title]", discoveryTitles[language]); replaceText("[data-search-label]", words.search);
    replaceText("[data-library-kicker]", librarianSectionLabels[language].kicker); replaceText("[data-library-title]", librarianSectionLabels[language].title);
    replaceText("[data-library-lead]", librarianMissionPrompt[language]);
    setLanguagePicker(language);
    const keyword = new URL(location.href).searchParams.get("keyword");
    void renderKeywordSelection(keyword, language, { scroll: Boolean(keyword) });
    const panel = missionBooks?.closest(".home-feature-strip");
    const loader = document.querySelector("[data-home-loading]");
    try {
      const data = await loadCatalogue("home", { lang: language }, request.signal);
      if (request.signal.aborted) return;
      renderCloud(language, data.keywords);
      if (missionBooks) setupMissionBookStrip(missionBooks, language, featuredBook, data.books, data.next);
      if (loader) loader.hidden = true;
      panel?.setAttribute("aria-busy", "false");
    } catch (error) {
      if (request.signal.aborted) return;
      console.error(error);
      if (loader) {
        loader.textContent = homeErrorLabels[language];
        loader.hidden = false;
      }
      panel?.setAttribute("aria-busy", "false");
    }
  }

  function setupBookReading(language) {
    const book = currentBook;
    const reading = globalThis.ScriptaReading;
    if (!book || !reading) return;
    for (const link of document.querySelectorAll("[data-reading-format]")) {
      const url = reading.readingUrl(book, language, link.dataset.readingFormat, language, siteRootUrl);
      if (url) link.href = url.href;
      else { link.removeAttribute("href"); link.setAttribute("aria-disabled", "true"); }
      link.textContent = link.dataset.readingLabel;
    }
    const pdf = document.querySelector("[data-download-pdf]");
    const pdfPath = book.editions[reading.editionLanguage(book, language, "pdf")]?.pdf;
    if (pdf && pdfPath) pdf.href = new URL(pdfPath, siteRootUrl).href;
  }

  const language = selectedLanguage();
  if (document.body.dataset.workflowPage === 'legal' && document.documentElement.lang !== language) {
    // Direct links may not carry the reader's saved language to the server.
    const url = new URL(location.href);
    url.searchParams.set('lang', language);
    location.replace(url.href);
    return;
  }
  ensureHeaderBranding();
  setupTheme();
  setupSiteScale();
  setupCardNavigation();
  if (isBookPage()) { ScriptaBookView.page(currentBook, language); localizeGlobalHeader(language); setupBookHeroAlignment(); setupBookReading(language); setupCoverPreview(language); }
  else if (isAppPage()) { document.documentElement.lang = language; localizeGlobalHeader(language); setLanguagePicker(language); }
  else if (document.body.dataset.homePage) void renderHome(language);
  if (document.querySelector('.header-account-menu')) {
    void refreshHeaderSession();
    addEventListener('pageshow', event => { if (event.persisted) void refreshHeaderSession(); });
  }
  if (document.body.dataset.homePage) addEventListener("popstate", () => renderKeywordSelection(new URL(location.href).searchParams.get("keyword"), selectedLanguage()));
})();
