const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function createClassList(initial = []) {
  const set = new Set(initial);
  return {
    add(...names) {
      names.forEach((n) => set.add(n));
    },
    remove(...names) {
      names.forEach((n) => set.delete(n));
    },
    contains(name) {
      return set.has(name);
    },
    toggle(name, force) {
      if (force === undefined) {
        if (set.has(name)) {
          set.delete(name);
          return false;
        }
        set.add(name);
        return true;
      }
      if (force) set.add(name);
      else set.delete(name);
      return force;
    },
    [Symbol.iterator]() {
      return set[Symbol.iterator]();
    },
    get length() {
      return set.size;
    },
  };
}

function createElement({
  tagName,
  id = "",
  type = "",
  textContent = "",
  dataset = {},
  classes = [],
  attrs = {},
  value = "",
  disabled = false,
  checked = false,
  indeterminate = false,
  parentNode = null,
  children = [],
}) {
  const attributes = new Map(Object.entries(attrs));
  let popoverOpen = false;
  const el = {
    nodeType: 1,
    tagName: tagName.toUpperCase(),
    id,
    type,
    textContent,
    dataset,
    classList: createClassList(classes),
    value,
    disabled,
    checked,
    indeterminate,
    open: false,
    parentNode,
    get parentElement() {
      return this.parentNode;
    },
    children,
    previousElementSibling: null,
    popoverShowCount: 0,
    popoverHideCount: 0,
    focused: false,
    get className() {
      return Array.from(this.classList).join(" ");
    },
    set className(val) {
      for (const cls of Array.from(this.classList)) {
        this.classList.remove(cls);
      }
      String(val || "")
        .split(/\s+/)
        .filter(Boolean)
        .forEach((cls) => this.classList.add(cls));
    },
    focus() {
      this.focused = true;
    },
    append(...nodes) {
      for (const node of nodes) {
        if (node && typeof node === "object") {
          node.parentNode = this;
        }
        this.children.push(node);
      }
    },
    contains(node) {
      let cur = node;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    },
    setAttribute(name, val) {
      attributes.set(name, String(val));
    },
    getAttribute(name) {
      return attributes.has(name) ? attributes.get(name) : null;
    },
    hasAttribute(name) {
      return attributes.has(name);
    },
    removeAttribute(name) {
      attributes.delete(name);
    },
    replaceChildren(...nodes) {
      nodes.forEach((n) => {
        if (n && typeof n === "object") n.parentNode = this;
      });
      this.children = [...nodes];
      this.textContent = nodes.map((n) => (typeof n === "string" ? n : n.textContent || "")).join("");
    },
    showModal() {
      this.open = true;
    },
    close() {
      this.open = false;
    },
    showPopover() {
      popoverOpen = true;
      this.popoverShowCount += 1;
    },
    hidePopover() {
      popoverOpen = false;
      this.popoverHideCount += 1;
    },
    matches(selector) {
      if (selector === ":popover-open") return popoverOpen;
      if (selector === "[data-action]") return Boolean(this.dataset && this.dataset.action);
      if (selector === "[data-action='toggle-edit-row']") return Boolean(this.dataset && this.dataset.action === "toggle-edit-row");
      if (selector === "button") return this.tagName === "BUTTON";
      if (selector === "canvas") return this.tagName === "CANVAS";
      if (selector === "img") return this.tagName === "IMG";
      if (selector === "a") return this.tagName === "A";
      if (selector === "nav") return this.tagName === "NAV";
      if (selector === "tr") return this.tagName === "TR";
      if (selector === "tr.edit") return this.tagName === "TR" && this.classList.contains("edit");
      if (selector === "th") return this.tagName === "TH";
      if (selector === "thead") return this.tagName === "THEAD";
      if (selector === "th[aria-sort]") return this.tagName === "TH" && this.hasAttribute("aria-sort");
      if (selector === "input") return this.tagName === "INPUT";
      if (selector === "input, select, textarea") {
        return this.tagName === "INPUT" || this.tagName === "SELECT" || this.tagName === "TEXTAREA";
      }
      if (selector === ".password-input-wrapper") return this.classList.contains("password-input-wrapper");
      if (selector === ".password-toggle") return this.classList.contains("password-toggle");
      if (selector === ".password-input-wrapper input") {
        return this.tagName === "INPUT" && Boolean(this.parentNode && this.parentNode.classList.contains("password-input-wrapper"));
      }
      if (selector === ".field, .target-wrapper") {
        return this.classList.contains("field") || this.classList.contains("target-wrapper");
      }
      if (selector === "p.error[id]") {
        return this.tagName === "P" && this.classList.contains("error") && Boolean(this.id);
      }
      if (selector === "p.error") {
        return this.tagName === "P" && this.classList.contains("error");
      }
      if (selector === '[aria-invalid="true"]') return this.getAttribute("aria-invalid") === "true";
      if (selector === "#apikey") return this.id === "apikey";
      if (selector === "#shorturl, #apikey, .short-link-wrapper, .short-link") {
        return this.id === "shorturl" || this.id === "apikey" || this.classList.contains("short-link-wrapper") || this.classList.contains("short-link");
      }
      if (selector === ".clipboard") return this.classList.contains("clipboard");
      if (selector === "[role='tab'], a, button") {
        return this.getAttribute("role") === "tab" || this.tagName === "A" || this.tagName === "BUTTON";
      }
      if (selector === ".bulk-delete-label") return this.classList.contains("bulk-delete-label");
      if (selector === ".content-wrapper") return this.classList.contains("content-wrapper");
      if (selector === "dialog.dialog, .dialog") {
        return (this.tagName === "DIALOG" && this.classList.contains("dialog")) || this.classList.contains("dialog");
      }
      if (selector === "dialog.dialog") return this.tagName === "DIALOG" && this.classList.contains("dialog");
      if (selector === ".dialog") return this.classList.contains("dialog");
      const sortBtnMatch = selector.match(/^button\[data-sort="([^"]+)"\]$/);
      if (sortBtnMatch) {
        return this.tagName === "BUTTON" && Boolean(this.dataset && this.dataset.sort === sortBtnMatch[1]);
      }
      return false;
    },
    querySelector(selector) {
      for (const child of this.children) {
        if (child.matches(selector)) return child;
        const found = child.querySelector ? child.querySelector(selector) : null;
        if (found) return found;
      }
      return null;
    },
    querySelectorAll(selector) {
      const results = [];
      for (const child of this.children) {
        if (child.matches(selector)) results.push(child);
        if (child.querySelectorAll) results.push(...child.querySelectorAll(selector));
      }
      return results;
    },
    closest(selector) {
      let cur = this;
      while (cur && cur.nodeType === 1) {
        if (cur.matches(selector)) return cur;
        cur = cur.parentNode;
      }
      return null;
    },
  };
  children.forEach((c) => {
    c.parentNode = el;
  });
  return el;
}

function loadMainScript(options = {}) {
  const listeners = { document: {}, documentCapture: {}, documentBubble: {}, body: {}, window: {} };
  const htmxTriggers = [];
  const htmxAjaxCalls = [];

  const totalInput = createElement({ tagName: "input", id: "total", value: String(options.total ?? 23) });
  const limitInput = createElement({ tagName: "input", id: "limit", value: "10" });
  const skipInput = createElement({ tagName: "input", id: "skip", value: String(options.skip ?? 10) });
  const sortInput = createElement({ tagName: "input", id: "sort", value: "created_at" });
  const orderInput = createElement({ tagName: "input", id: "order", value: "desc" });

  // Single bottom pagination footer
  const footNav = {
    btn10: createElement({ tagName: "button", textContent: "10", classes: ["active"], attrs: { "aria-pressed": "true" }, dataset: { action: "set-limit" } }),
    btn20: createElement({ tagName: "button", textContent: "20", attrs: { "aria-pressed": "false" }, dataset: { action: "set-limit" } }),
    btn50: createElement({ tagName: "button", textContent: "50", attrs: { "aria-pressed": "false" }, dataset: { action: "set-limit" } }),
    prev: createElement({ tagName: "button", dataset: { action: "set-skip", direction: "prev" }, disabled: false }),
    next: createElement({ tagName: "button", dataset: { action: "set-skip", direction: "next" }, disabled: false }),
  };

  const tableFooter = createElement({ tagName: "div", classes: ["table-footer", "hidden"] });
  const paginationInfo = createElement({ tagName: "span", id: "pagination-info" });
  const totalBadge = createElement({ tagName: "span", id: "links-total-badge", classes: ["hidden"] });

  const limitButtons = [footNav.btn10, footNav.btn20, footNav.btn50];
  const prevButtons = [footNav.prev];
  const nextButtons = [footNav.next];

  // Sortable headers
  const sortCreatedBtn = createElement({ tagName: "button", textContent: "Created at", dataset: { action: "sort-links", sort: "created_at" } });
  const sortViewsBtn = createElement({ tagName: "button", textContent: "Views", dataset: { action: "sort-links", sort: "views" } });
  const sortUrlBtn = createElement({ tagName: "button", textContent: "Original URL", dataset: { action: "sort-links", sort: "target" } });
  const thCreated = createElement({ tagName: "th", attrs: { "aria-sort": "descending" }, children: [sortCreatedBtn] });
  const thViews = createElement({ tagName: "th", children: [sortViewsBtn] });
  const thUrl = createElement({ tagName: "th", children: [sortUrlBtn] });
  const thead = createElement({ tagName: "thead", children: [createElement({ tagName: "tr", children: [thUrl, thViews, thCreated] })] });

  const tabLinks = createElement({ tagName: "button", id: "tab-links", attrs: { role: "tab", "aria-selected": "true" }, dataset: { action: "set-tab" }, classes: ["active"] });
  const tabUsers = createElement({ tagName: "button", id: "tab-users", attrs: { role: "tab", "aria-selected": "false" }, dataset: { action: "set-tab" } });
  const tabDomains = createElement({ tagName: "button", id: "tab-domains", attrs: { role: "tab", "aria-selected": "false" }, dataset: { action: "set-tab" } });
  const tabNav = createElement({ tagName: "nav", children: [tabLinks, tabUsers, tabDomains] });

  const searchInput = createElement({ tagName: "input", id: "search", value: "" });
  const filterDomainSelect = createElement({ tagName: "select", id: "filter-domain", value: "", dataset: { action: "filter-domain" } });
  const mobileSortSelect = createElement({
    tagName: "select",
    id: "mobile-sort-links",
    value: "created_at:desc",
    dataset: { action: "mobile-sort-links" },
  });
  mobileSortSelect.options = [
    { value: "created_at:desc", textContent: "Newest" },
    { value: "created_at:asc", textContent: "Oldest" },
    { value: "views:desc", textContent: "Most views" },
    { value: "target:asc", textContent: "URL A–Z" },
  ];
  mobileSortSelect.selectedIndex = 0;
  const selectAllCheckbox = createElement({ tagName: "input", id: "select-all-links-checkbox", dataset: { action: "toggle-select-all-links" }, disabled: true });
  const mobileSelectAllCheckbox = createElement({ tagName: "input", id: "mobile-select-all-links-checkbox", dataset: { action: "toggle-select-all-links" }, disabled: true });
  const bulkSelectedCount = createElement({ tagName: "span", id: "bulk-selected-count", textContent: "0 selected" });
  const bulkDeleteLabel = createElement({ tagName: "span", textContent: "Delete selected", classes: ["bulk-delete-label"] });
  const bulkDeleteBtn = createElement({ tagName: "button", id: "bulk-delete-links-btn", classes: ["hidden"], dataset: { action: "open-bulk-delete" }, children: [bulkDeleteLabel] });
  const bulkActionBar = createElement({ tagName: "div", id: "bulk-action-bar", classes: ["hidden"], children: [bulkSelectedCount, bulkDeleteBtn] });
  const bannerText = createElement({ tagName: "span", id: "bulk-select-banner-text" });
  const bannerAction = createElement({ tagName: "button", id: "bulk-select-banner-action", dataset: { action: "select-all-matching" } });
  const banner = createElement({ tagName: "div", id: "bulk-select-banner", classes: ["hidden"], children: [bannerText, bannerAction] });
  const linkDialogContentWrapper = createElement({ tagName: "div", classes: ["content-wrapper"] });
  const linkDialog = createElement({
    tagName: "dialog",
    id: "link-dialog",
    classes: ["dialog"],
    attrs: { closedby: "any" },
    children: [linkDialogContentWrapper],
  });
  const appendedScripts = [];
  const appToastMessage = createElement({ tagName: "span", id: "app-toast-message" });
  const appToast = createElement({ tagName: "div", id: "app-toast", classes: ["app-toast"], attrs: { popover: "manual" }, children: [appToastMessage] });
  const liveAnnouncer = createElement({ tagName: "div", id: "live-announcer" });
  const copiedTexts = [];
  const ariaNotified = [];
  const extraById = options.extraById || {};
  const extraQueryAll = options.extraQueryAll || {};

  let linkCheckboxes = [];
  function setVisibleLinkIds(ids) {
    linkCheckboxes = ids.map((uuid) => {
      const cb = createElement({ tagName: "input", value: uuid, classes: ["link-select-checkbox"], dataset: { action: "toggle-select-link" } });
      createElement({ tagName: "tr", id: `tr-${uuid}`, children: [cb] });
      return cb;
    });
  }
  if (options.visibleLinkIds) {
    setVisibleLinkIds(options.visibleLinkIds);
  }

  const byId = {
    total: totalInput,
    limit: limitInput,
    skip: skipInput,
    sort: sortInput,
    order: orderInput,
    search: searchInput,
    "filter-domain": filterDomainSelect,
    "mobile-sort-links": mobileSortSelect,
    "select-all-links-checkbox": selectAllCheckbox,
    "mobile-select-all-links-checkbox": mobileSelectAllCheckbox,
    "bulk-action-bar": bulkActionBar,
    "bulk-selected-count": bulkSelectedCount,
    "bulk-delete-links-btn": bulkDeleteBtn,
    "bulk-select-banner": banner,
    "bulk-select-banner-text": bannerText,
    "bulk-select-banner-action": bannerAction,
    "link-dialog": linkDialog,
    "app-toast": appToast,
    "app-toast-message": appToastMessage,
    "live-announcer": liveAnnouncer,
    "links-total-badge": totalBadge,
    "pagination-info": paginationInfo,
    "tab-links": tabLinks,
    "tab-users": tabUsers,
    "tab-domains": tabDomains,
    ...extraById,
  };

  const doc = {
    nodeType: 9,
    textContent: null,
    activeElement: null,
    head: {
      appendChild(el) {
        appendedScripts.push(el);
        return el;
      },
    },
    body: {
      addEventListener(type, fn) {
        (listeners.body[type] ||= []).push(fn);
      },
    },
    createElement(tagName) {
      return createElement({ tagName });
    },
    ...(options.supportsAriaNotify ? {
      ariaNotify(msg) {
        ariaNotified.push(msg);
      },
    } : {}),
    addEventListener(type, fn, opts) {
      (listeners.document[type] ||= []).push(fn);
      const isCapture = opts === true || Boolean(opts && typeof opts === "object" && opts.capture);
      if (isCapture) {
        (listeners.documentCapture[type] ||= []).push(fn);
      } else {
        (listeners.documentBubble[type] ||= []).push(fn);
      }
    },
    getElementById(id) {
      return byId[id] || null;
    },
    querySelector(selector) {
      if (selector === "#total") return totalInput;
      if (selector === "#limit") return limitInput;
      if (selector === "#skip") return skipInput;
      if (selector === "#links-data-table thead") return thead;
      if (selector === "dialog.dialog[open]") return linkDialog.open ? linkDialog : null;
      if (selector === ".dialog.open") return linkDialog.classList.contains("open") ? linkDialog : null;
      if (selector === ".dialog") return linkDialog;
      return null;
    },
    querySelectorAll(selector) {
      if (extraQueryAll[selector]) return extraQueryAll[selector];
      if (selector === ".table-card .nav .limit button" || selector === "table .nav .limit button") return limitButtons;
      if (selector === ".pagination .prev") return prevButtons;
      if (selector === ".pagination .next") return nextButtons;
      if (selector === ".table-footer") return [tableFooter];
      if (selector === "input.link-select-checkbox") return linkCheckboxes;
      return [];
    },
  };

  const win = {
    addEventListener(type, fn) {
      (listeners.window[type] ||= []).push(fn);
    },
    location: { search: options.search || "", replace() {} },
    ...(options.getComputedStyle ? { getComputedStyle: options.getComputedStyle } : {}),
  };

  function FakeHTMLElement() {}
  if (options.supportsPopover) {
    Object.defineProperty(FakeHTMLElement.prototype, "popover", { value: null, configurable: true });
  }

  const context = vm.createContext({
    document: doc,
    window: win,
    ...(options.supportsPopover ? { HTMLElement: FakeHTMLElement } : {}),
    ...(options.ResizeObserver ? { ResizeObserver: options.ResizeObserver } : {}),
    ...(options.requestAnimationFrame ? { requestAnimationFrame: options.requestAnimationFrame } : {}),
    navigator: {
      clipboard: {
        async writeText(text) {
          copiedTexts.push(text);
        },
      },
    },
    URLSearchParams,
    htmx: {
      defineExtension() {},
      trigger(target, eventName) {
        htmxTriggers.push({ target, eventName });
      },
      ajax(method, url, opts) {
        htmxAjaxCalls.push({ method, url, opts });
      },
    },
    setTimeout,
    clearTimeout,
  });

  const source = fs.readFileSync(path.resolve(__dirname, "../../static/scripts/main.js"), "utf8");
  vm.runInContext(source, context);

  return {
    context,
    doc,
    listeners,
    htmxTriggers,
    htmxAjaxCalls,
    copiedTexts,
    ariaNotified,
    appToast,
    appToastMessage,
    liveAnnouncer,
    totalInput,
    limitInput,
    skipInput,
    sortInput,
    orderInput,
    searchInput,
    filterDomainSelect,
    mobileSortSelect,
    selectAllCheckbox,
    mobileSelectAllCheckbox,
    bulkActionBar,
    bulkSelectedCount,
    bulkDeleteBtn,
    bulkDeleteLabel,
    banner,
    bannerText,
    bannerAction,
    linkDialog,
    linkDialogContentWrapper,
    appendedScripts,
    tableFooter,
    paginationInfo,
    totalBadge,
    thead,
    thCreated,
    thViews,
    thUrl,
    sortCreatedBtn,
    sortViewsBtn,
    sortUrlBtn,
    getLinkCheckboxes: () => linkCheckboxes,
    setVisibleLinkIds,
    footNav,
    tabLinks,
    tabUsers,
    tabDomains,
    tabNav,
  };
}

test("delegated set-limit click updates #limit, resets #skip, toggles aria-pressed, and updates bottom pagination footer", () => {
  const env = loadMainScript();

  const dispatchDocumentClick = (target) => {
    const evt = { target, currentTarget: env.doc, preventDefault() {}, stopPropagation() {} };
    for (const fn of env.listeners.document.click) {
      fn(evt);
    }
  };

  // Footer is visible for total=23
  assert.equal(env.tableFooter.classList.contains("hidden"), false);
  assert.equal(env.totalBadge.textContent, "23");
  assert.equal(env.paginationInfo.textContent, "Showing 11\u201320 of 23");

  // Click "20" (total=23 -> next still enabled, prev disabled because skip resets to 0)
  dispatchDocumentClick(env.footNav.btn20);
  assert.equal(env.limitInput.value, "20");
  assert.equal(env.skipInput.value, 0);
  assert.equal(env.footNav.btn10.getAttribute("aria-pressed"), "false");
  assert.equal(env.footNav.btn20.getAttribute("aria-pressed"), "true");
  assert.equal(env.footNav.btn20.classList.contains("active"), true);
  assert.equal(env.footNav.btn50.getAttribute("aria-pressed"), "false");
  assert.equal(env.footNav.prev.disabled, true);
  assert.equal(env.footNav.next.disabled, false);
  assert.equal(env.paginationInfo.textContent, "Showing 1\u201320 of 23");

  // Click "50" (total=23 <= 50 -> next becomes disabled)
  dispatchDocumentClick(env.footNav.btn50);
  assert.equal(env.limitInput.value, "50");
  assert.equal(env.skipInput.value, 0);
  assert.equal(env.footNav.btn10.getAttribute("aria-pressed"), "false");
  assert.equal(env.footNav.btn20.getAttribute("aria-pressed"), "false");
  assert.equal(env.footNav.btn50.getAttribute("aria-pressed"), "true");
  assert.equal(env.footNav.prev.disabled, true);
  assert.equal(env.footNav.next.disabled, true);

  // Click "10" back (total=23 > 10 -> next re-enabled)
  dispatchDocumentClick(env.footNav.btn10);
  assert.equal(env.limitInput.value, "10");
  assert.equal(env.skipInput.value, 0);
  assert.equal(env.footNav.btn10.getAttribute("aria-pressed"), "true");
  assert.equal(env.footNav.btn50.getAttribute("aria-pressed"), "false");
  assert.equal(env.footNav.next.disabled, false);
});

test("bottom pagination footer hides automatically when there are no links or only one page", () => {
  const emptyEnv = loadMainScript({ total: 0, skip: 0 });
  assert.equal(emptyEnv.tableFooter.classList.contains("hidden"), true);
  assert.equal(emptyEnv.totalBadge.textContent, "0");

  const singlePageEnv = loadMainScript({ total: 7, skip: 0 });
  assert.equal(singlePageEnv.tableFooter.classList.contains("hidden"), true);
  assert.equal(singlePageEnv.totalBadge.textContent, "7");
});

test("sortable table headers update aria-sort on active <th> only and trigger reloadMainTable", () => {
  const env = loadMainScript({ total: 15, skip: 10 });

  const dispatchClick = (target) => {
    const evt = { target, currentTarget: env.doc, preventDefault() {}, stopPropagation() {} };
    for (const fn of env.listeners.document.click) fn(evt);
  };

  // Click active Created at -> toggles desc to asc
  dispatchClick(env.sortCreatedBtn);
  assert.equal(env.sortInput.value, "created_at");
  assert.equal(env.orderInput.value, "asc");
  assert.equal(env.thCreated.getAttribute("aria-sort"), "ascending");
  assert.equal(env.thViews.hasAttribute("aria-sort"), false);
  assert.equal(env.skipInput.value, 0);
  assert.equal(env.htmxTriggers.some((t) => t.eventName === "reloadMainTable"), true);

  // Click Views -> moves aria-sort to Views (descending by default for numeric metrics)
  dispatchClick(env.sortViewsBtn);
  assert.equal(env.sortInput.value, "views");
  assert.equal(env.orderInput.value, "desc");
  assert.equal(env.thViews.getAttribute("aria-sort"), "descending");
  assert.equal(env.thCreated.hasAttribute("aria-sort"), false);

  // Click Original URL -> moves aria-sort to Original URL (ascending by default for text)
  dispatchClick(env.sortUrlBtn);
  assert.equal(env.sortInput.value, "target");
  assert.equal(env.orderInput.value, "asc");
  assert.equal(env.thUrl.getAttribute("aria-sort"), "ascending");
  assert.equal(env.thViews.hasAttribute("aria-sort"), false);
});

test("delegated set-tab click switches active tab and aria-selected when event.currentTarget is document", () => {
  const env = loadMainScript();

  const evt = { target: env.tabDomains, currentTarget: env.doc, preventDefault() {}, stopPropagation() {} };
  for (const fn of env.listeners.document.click) {
    fn(evt);
  }

  assert.equal(env.tabLinks.classList.contains("active"), false);
  assert.equal(env.tabLinks.getAttribute("aria-selected"), "false");
  assert.equal(env.tabDomains.classList.contains("active"), true);
  assert.equal(env.tabDomains.getAttribute("aria-selected"), "true");
});

test("getQueryParams uses URLSearchParams and preserves '=' inside parameter values", () => {
  const env = loadMainScript({ search: "?id=abc-123&token=aGVsbG8==" });
  const params = env.context.getQueryParams();
  assert.equal(params.id, "abc-123");
  assert.equal(params.token, "aGVsbG8==");
});

test("bulk link selection via header checkbox, contextual action bar, domain filter reset, and native dialog open work", () => {
  const env = loadMainScript({
    total: 5,
    skip: 0,
    visibleLinkIds: ["id-1", "id-2", "id-3"],
  });

  const dispatchClick = (target) => {
    const evt = { target, currentTarget: env.doc, preventDefault() {}, stopPropagation() {} };
    for (const fn of env.listeners.document.click) fn(evt);
  };
  const dispatchChange = (target) => {
    const evt = { target, currentTarget: env.doc, preventDefault() {} };
    for (const fn of env.listeners.document.change) fn(evt);
  };
  const dispatchBodyEvent = (type, detail = {}) => {
    for (const fn of env.listeners.body[type] || []) fn({ detail });
  };

  // Initially 0 selected -> contextual bar hidden
  assert.equal(env.selectAllCheckbox.disabled, false);
  assert.equal(env.bulkActionBar.classList.contains("hidden"), true);
  assert.equal(env.bulkDeleteBtn.classList.contains("hidden"), true);
  assert.equal(env.banner.classList.contains("hidden"), true);

  // Select single link -> indeterminate header checkbox, contextual bulk action bar visible with count 1
  const [cb1, cb2, cb3] = env.getLinkCheckboxes();
  cb1.checked = true;
  dispatchChange(cb1);
  assert.equal(env.selectAllCheckbox.indeterminate, true);
  assert.equal(env.selectAllCheckbox.checked, false);
  assert.equal(env.bulkActionBar.classList.contains("hidden"), false);
  assert.equal(env.bulkSelectedCount.textContent, "1 selected");
  assert.equal(env.bulkDeleteBtn.classList.contains("hidden"), false);
  assert.equal(cb1.parentNode.classList.contains("selected"), true);

  // Toggle header select-all checkbox -> selects all 3 visible links and shows banner (total=5 > visible=3)
  env.selectAllCheckbox.checked = true;
  dispatchChange(env.selectAllCheckbox);
  assert.equal(cb1.checked, true);
  assert.equal(cb2.checked, true);
  assert.equal(cb3.checked, true);
  assert.equal(env.selectAllCheckbox.checked, true);
  assert.equal(env.selectAllCheckbox.indeterminate, false);
  assert.equal(env.bulkSelectedCount.textContent, "3 selected");
  assert.equal(env.banner.classList.contains("hidden"), false);
  assert.match(env.bannerAction.textContent, /Select all 5 links/);

  // Filter by domain -> clears selection, resets skip to 0, triggers reloadMainTable
  env.filterDomainSelect.value = "dysto.cc";
  dispatchChange(env.filterDomainSelect);
  assert.equal(env.skipInput.value, 0);
  assert.equal(env.bulkActionBar.classList.contains("hidden"), true);
  assert.equal(env.bulkDeleteBtn.classList.contains("hidden"), true);
  assert.equal(env.banner.classList.contains("hidden"), true);
  assert.equal(env.htmxTriggers.some((t) => t.eventName === "reloadMainTable"), true);

  // Simulate filtered reload returning 2 visible links out of 4 matching in dysto.cc
  env.totalInput.value = "4";
  env.setVisibleLinkIds(["dysto-1", "dysto-2"]);
  dispatchBodyEvent("htmx:afterSettle");

  // Select all visible via header checkbox -> only selects the 2 filtered links, banner scopes to dysto.cc
  env.selectAllCheckbox.checked = true;
  dispatchChange(env.selectAllCheckbox);
  assert.equal(env.bulkSelectedCount.textContent, "2 selected");
  assert.equal(env.banner.classList.contains("hidden"), false);
  assert.equal(env.bannerAction.textContent, "Select all 4 links in dysto.cc");

  // Click "Select all 4 links in dysto.cc" -> opens bulk delete via native <dialog>.showModal()
  dispatchClick(env.bannerAction);
  assert.equal(env.bulkSelectedCount.textContent, "4 selected");
  dispatchClick(env.bulkDeleteBtn);
  assert.equal(env.linkDialog.open, true);
  assert.equal(env.htmxAjaxCalls.length, 1);
  assert.equal(env.htmxAjaxCalls[0].url, "/confirm-links-delete");
  assert.deepEqual(JSON.parse(JSON.stringify(env.htmxAjaxCalls[0].opts.values)), {
    all: "true",
    domain: "dysto.cc",
    search: "",
  });

  // Unchecking one row drops selectAllMatching and keeps only the remaining visible row selected
  const [d1, d2] = env.getLinkCheckboxes();
  d1.checked = false;
  dispatchChange(d1);
  assert.equal(env.bulkSelectedCount.textContent, "1 selected");
  assert.equal(d2.checked, true);

  // Opening bulk delete now sends explicit ids array with only ["dysto-2"]
  dispatchClick(env.bulkDeleteBtn);
  assert.equal(env.htmxAjaxCalls.length, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(env.htmxAjaxCalls[1].opts.values)), { ids: ["dysto-2"] });

  // clearLinkSelection event clears everything
  dispatchBodyEvent("clearLinkSelection");
  assert.equal(env.bulkActionBar.classList.contains("hidden"), true);
  assert.equal(env.bulkDeleteBtn.classList.contains("hidden"), true);
  assert.equal(d2.checked, false);
});

test("copying API key never leaks raw secret in toast and top-layer popover re-promotes above modals", async () => {
  const env = loadMainScript({ supportsPopover: true, supportsAriaNotify: true });
  const rawSecret = "34Rezh9MQEiIyE9iUHLc9McNOmqzRLmEta29JxKy";
  const copyBtn = createElement({
    tagName: "button",
    dataset: {
      action: "copy-link",
      url: rawSecret,
      sensitive: "true",
      toastMessage: "Copied API key",
    },
  });
  createElement({ tagName: "div", id: "apikey", children: [copyBtn] });

  await env.context.handleShortURLCopyLink(copyBtn);
  assert.deepEqual(env.copiedTexts, [rawSecret]);
  assert.equal(env.appToastMessage.textContent, "Copied API key");
  assert.doesNotMatch(env.appToastMessage.textContent, /34Rezh9/);
  assert.deepEqual(env.ariaNotified, ["Copied API key"]);
  assert.equal(env.appToast.popoverShowCount, 1);

  // Calling showToast again while open hides & re-shows to re-promote above any newly opened <dialog>
  const linkBtn = createElement({
    tagName: "button",
    dataset: { action: "copy-link", url: "http://localhost:3000/demo" },
  });
  await env.context.handleShortURLCopyLink(linkBtn);
  assert.equal(env.appToastMessage.textContent, "Copied localhost:3000/demo");
  assert.equal(env.appToast.popoverHideCount, 1);
  assert.equal(env.appToast.popoverShowCount, 2);
});

test("htmx:afterSwap resyncs preserved password toggles, validation ARIA attributes, edit row aria-expanded, and resetShortenerForm", () => {
  const pwInput = createElement({
    tagName: "input",
    id: "password",
    type: "text",
    value: "short",
    attrs: { "hx-preserve": "true" },
  });
  const pwToggle = createElement({
    tagName: "button",
    classes: ["password-toggle"],
    attrs: { "aria-pressed": "false", "aria-label": "Show password" },
  });
  const pwWrapper = createElement({
    tagName: "div",
    classes: ["password-input-wrapper"],
    children: [pwInput, pwToggle],
  });
  const pwError = createElement({
    tagName: "p",
    id: "password-error",
    classes: ["error"],
    textContent: "Password length must be between 6 and 64.",
  });
  const field = createElement({
    tagName: "div",
    classes: ["field", "error"],
    children: [pwWrapper, pwError],
  });
  const form = createElement({
    tagName: "form",
    id: "shortener-form",
    children: [field],
  });

  // Simulate an open edit row whose preceding link row was OOB-swapped with aria-expanded="false"
  const editBtn = createElement({
    tagName: "button",
    dataset: { action: "toggle-edit-row" },
    attrs: { "aria-expanded": "false" },
  });
  const linkRow = createElement({ tagName: "tr", id: "tr-1", children: [editBtn] });
  const editRow = createElement({ tagName: "tr", classes: ["edit", "show"] });
  editRow.previousElementSibling = linkRow;

  const env = loadMainScript({
    extraById: {
      password: pwInput,
      "password-error": pwError,
      "shortener-form": form,
    },
    extraQueryAll: {
      "tr.edit": [editRow],
    },
  });

  // Dispatch htmx:afterSwap on form -> toggle resyncs to Hide password, input gets aria-invalid + aria-describedby, editBtn gets aria-expanded=true
  for (const fn of env.listeners.body["htmx:afterSwap"] || []) {
    fn({ target: form });
  }
  assert.equal(pwToggle.getAttribute("aria-pressed"), "true");
  assert.equal(pwToggle.getAttribute("aria-label"), "Hide password");
  assert.equal(pwInput.getAttribute("aria-invalid"), "true");
  assert.equal(pwInput.getAttribute("aria-describedby"), "password-error");
  assert.equal(pwInput.focused, true);
  assert.equal(editBtn.getAttribute("aria-expanded"), "true");

  // Error cleared on subsequent swap -> aria-invalid becomes false and aria-describedby is removed
  field.classList.remove("error");
  field.children = [pwWrapper];
  for (const fn of env.listeners.body["htmx:afterSwap"] || []) {
    fn({ target: form });
  }
  assert.equal(pwInput.getAttribute("aria-invalid"), "false");
  assert.equal(pwInput.getAttribute("aria-describedby"), null);

  // resetShortenerForm resets password type back to "password" and toggle back to Show password
  for (const fn of env.listeners.body.resetShortenerForm || []) {
    fn({});
  }
  assert.equal(pwInput.value, "");
  assert.equal(pwInput.type, "password");
  assert.equal(pwToggle.getAttribute("aria-pressed"), "false");
  assert.equal(pwToggle.getAttribute("aria-label"), "Show password");
});

test("selected table row highlight uses opaque tokens without column-seam right-fade overlays", () => {
  const css = fs.readFileSync(path.resolve(__dirname, "../../static/css/styles.css"), "utf8");
  const selectedTokenMatches = css.match(/--table-tr-selected(?:-hover)?-bg-color:\s*[^;]+;/g) || [];
  assert.ok(selectedTokenMatches.length >= 6, "expected light, dark, and light-dark selected row tokens");
  for (const decl of selectedTokenMatches) {
    assert.doesNotMatch(decl, /rgba\(/i, `selected row background token should be opaque: ${decl}`);
  }
  assert.doesNotMatch(css, /td\.right-fade::after/, "should not overlay pseudo-element fades across table columns");
  assert.match(css, /table\.data-table tbody tr\.selected:hover\s*\{[^}]*--table-tr-selected-hover-bg-color/);
});

test("admin select filter with data-action=reset-table-nav resets #skip to 0 and triggers reloadMainTable", () => {
  const env = loadMainScript({ total: 40, skip: 20 });
  const adminSelect = createElement({
    tagName: "select",
    id: "admin-filter-banned",
    value: "true",
    dataset: { action: "reset-table-nav" },
  });

  assert.equal(env.skipInput.value, "20");
  assert.equal(env.htmxTriggers.length, 0);

  for (const fn of env.listeners.document.change) {
    fn({ target: adminSelect, currentTarget: env.doc, preventDefault() {} });
  }

  assert.equal(env.skipInput.value, 0);
  assert.equal(env.footNav.prev.disabled, true);
  assert.equal(env.footNav.next.disabled, false);
  assert.equal(
    env.htmxTriggers.filter((t) => t.target === "body" && t.eventName === "reloadMainTable").length,
    1
  );
});

test("clearSearchInput clears input value, resets htmx-internal-data.lastValue, resets nav, and triggers reloadMainTable", () => {
  const env = loadMainScript({ total: 30, skip: 10 });
  const searchBox = createElement({ tagName: "input", id: "admin-search", value: "example" });
  searchBox["htmx-internal-data"] = { lastValue: "example" };
  const clearBtn = createElement({ tagName: "button", dataset: { action: "clear-search" } });
  createElement({ tagName: "div", classes: ["search-input-wrapper"], children: [searchBox, clearBtn] });

  let prevented = false;
  for (const fn of env.listeners.document.click) {
    fn({
      target: clearBtn,
      currentTarget: env.doc,
      preventDefault() {
        prevented = true;
      },
      stopPropagation() {},
    });
  }

  assert.equal(prevented, true);
  assert.equal(searchBox.value, "");
  assert.equal(searchBox["htmx-internal-data"].lastValue, "");
  assert.equal(searchBox.focused, true);
  assert.equal(env.skipInput.value, 0);
  assert.equal(
    env.htmxTriggers.some((t) => t.target === "body" && t.eventName === "reloadMainTable"),
    true
  );
});

test("mobile sort and mobile select-all checkbox stay synced with #sort/#order and #select-all-links-checkbox", () => {
  const env = loadMainScript({
    total: 5,
    skip: 10,
    visibleLinkIds: ["m-1", "m-2", "m-3"],
  });

  const dispatchClick = (target) => {
    const evt = { target, currentTarget: env.doc, preventDefault() {}, stopPropagation() {} };
    for (const fn of env.listeners.document.click) fn(evt);
  };
  const dispatchChange = (target) => {
    const evt = { target, currentTarget: env.doc, preventDefault() {} };
    for (const fn of env.listeners.document.change) fn(evt);
  };

  // Changing mobile sort select updates #sort, #order, desktop th[aria-sort], resets #skip, and reloads
  env.mobileSortSelect.value = "views:desc";
  env.mobileSortSelect.selectedIndex = 2;
  dispatchChange(env.mobileSortSelect);
  assert.equal(env.sortInput.value, "views");
  assert.equal(env.orderInput.value, "desc");
  assert.equal(env.thViews.getAttribute("aria-sort"), "descending");
  assert.equal(env.thCreated.hasAttribute("aria-sort"), false);
  assert.equal(env.skipInput.value, 0);
  assert.equal(env.htmxTriggers.some((t) => t.eventName === "reloadMainTable"), true);

  // Clicking desktop sort button syncs mobileSortSelect.value back
  dispatchClick(env.sortUrlBtn);
  assert.equal(env.sortInput.value, "target");
  assert.equal(env.orderInput.value, "asc");
  assert.equal(env.mobileSortSelect.value, "target:asc");

  // Single link selection makes BOTH desktop and mobile select-all checkboxes indeterminate
  const [cb1, cb2, cb3] = env.getLinkCheckboxes();
  cb1.checked = true;
  dispatchChange(cb1);
  assert.equal(env.selectAllCheckbox.disabled, false);
  assert.equal(env.mobileSelectAllCheckbox.disabled, false);
  assert.equal(env.selectAllCheckbox.indeterminate, true);
  assert.equal(env.mobileSelectAllCheckbox.indeterminate, true);
  assert.equal(env.mobileSelectAllCheckbox.checked, false);

  // Checking mobile select-all checks all visible links and syncs desktop select-all
  env.mobileSelectAllCheckbox.checked = true;
  dispatchChange(env.mobileSelectAllCheckbox);
  assert.equal(cb1.checked, true);
  assert.equal(cb2.checked, true);
  assert.equal(cb3.checked, true);
  assert.equal(env.selectAllCheckbox.checked, true);
  assert.equal(env.selectAllCheckbox.indeterminate, false);
  assert.equal(env.mobileSelectAllCheckbox.checked, true);
  assert.equal(env.mobileSelectAllCheckbox.indeterminate, false);

  // Unchecking desktop select-all unchecks mobile select-all too
  env.selectAllCheckbox.checked = false;
  dispatchChange(env.selectAllCheckbox);
  assert.equal(env.mobileSelectAllCheckbox.checked, false);
  assert.equal(env.mobileSelectAllCheckbox.indeterminate, false);
  assert.equal(cb1.checked, false);
});

test("setLinksLimit skips redundant reloadMainTable when clicking an already-active limit button", () => {
  const env = loadMainScript({ total: 23, skip: 10 });

  let stopped = false;
  const dispatchClick = (target) => {
    stopped = false;
    const evt = {
      target,
      currentTarget: env.doc,
      preventDefault() {},
      stopPropagation() {
        stopped = true;
      },
    };
    for (const fn of env.listeners.document.click) fn(evt);
  };

  // Click already-active "10" button -> delegated handler returns early, no reloadMainTable
  dispatchClick(env.footNav.btn10);
  assert.equal(stopped, true);
  assert.equal(env.htmxTriggers.length, 0);
  assert.equal(env.skipInput.value, "10");

  // Direct call to setLinksLimit with current limit also skips reloadMainTable
  env.context.setLinksLimit({ currentTarget: env.footNav.btn10, target: env.footNav.btn10 });
  assert.equal(env.htmxTriggers.length, 0);

  // Click "20" -> triggers reloadMainTable once
  dispatchClick(env.footNav.btn20);
  assert.equal(env.limitInput.value, "20");
  assert.equal(env.htmxTriggers.filter((t) => t.eventName === "reloadMainTable").length, 1);

  // Clicking "20" again does not trigger a second reloadMainTable
  dispatchClick(env.footNav.btn20);
  assert.equal(env.htmxTriggers.filter((t) => t.eventName === "reloadMainTable").length, 1);
});

test("handleQRCode guards against dialog close/mode change during lazy load and renders accessible error fallback Close button", async () => {
  // 1. Abort guard when dialog closes before loadQRCodeLib resolves
  const envClose = loadMainScript();
  let qrCtorCount = 0;
  function FakeQRCode() {
    qrCtorCount += 1;
  }
  FakeQRCode.CorrectLevel = { H: 2 };

  const qrTrigger = createElement({
    tagName: "button",
    dataset: { action: "open-qrcode", dialog: "link-dialog", url: "http://localhost:3000/abc" },
  });

  const pendingClose = envClose.context.handleQRCode(qrTrigger, "link-dialog");
  assert.equal(envClose.linkDialog.open, true);
  assert.equal(envClose.linkDialog.classList.contains("qrcode"), true);
  assert.equal(envClose.linkDialog.classList.contains("is-loading"), true);
  assert.equal(envClose.appendedScripts.length, 1);

  // Close the dialog before script finishes loading
  envClose.linkDialog.close();
  for (const fn of envClose.listeners.document.close || []) {
    fn({ target: envClose.linkDialog });
  }
  envClose.context.QRCode = FakeQRCode;
  envClose.appendedScripts[0].onload();
  await pendingClose;

  assert.equal(qrCtorCount, 0);
  assert.equal(envClose.linkDialog.open, false);
  assert.equal(envClose.linkDialogContentWrapper.children.length, 0);

  // 2. Abort guard when dialog mode changes before loadQRCodeLib resolves
  const envMode = loadMainScript();
  let modeQrCount = 0;
  function FakeQRCode2() {
    modeQrCount += 1;
  }
  FakeQRCode2.CorrectLevel = { H: 2 };

  const pendingMode = envMode.context.handleQRCode(qrTrigger, "link-dialog");
  assert.equal(envMode.appendedScripts.length, 1);

  // Simulate another dialog mode replacing content before QR script resolves
  envMode.linkDialog.classList.remove("qrcode");
  const otherContent = createElement({ tagName: "div", textContent: "Delete confirmation" });
  envMode.linkDialogContentWrapper.replaceChildren(otherContent);
  envMode.context.QRCode = FakeQRCode2;
  envMode.appendedScripts[0].onload();
  await pendingMode;

  assert.equal(modeQrCount, 0);
  assert.equal(envMode.linkDialogContentWrapper.textContent, "Delete confirmation");

  // 3. Error fallback renders role="alert" error and focused Close button (data-action="close-dialog")
  const envErr = loadMainScript();
  const pendingErr = envErr.context.handleQRCode(qrTrigger, "link-dialog");
  assert.equal(envErr.appendedScripts.length, 1);
  envErr.appendedScripts[0].onerror();
  await pendingErr;

  assert.equal(envErr.linkDialog.classList.contains("is-loading"), false);
  const errAlert = envErr.linkDialogContentWrapper.querySelector("p.error");
  assert.ok(errAlert, "Expected error paragraph in QR error fallback");
  assert.equal(errAlert.getAttribute("role"), "alert");
  assert.match(errAlert.textContent, /Could not load QR code generator\./);
  const closeBtn = envErr.linkDialogContentWrapper.querySelector("button");
  assert.ok(closeBtn, "Expected Close button in QR error fallback");
  assert.equal(closeBtn.dataset.action, "close-dialog");
  assert.equal(closeBtn.textContent, "Close");
  assert.equal(closeBtn.focused, true);

  // Clicking the fallback Close button closes the dialog via delegated handler
  for (const fn of envErr.listeners.document.click) {
    fn({ target: closeBtn, currentTarget: envErr.doc, preventDefault() {}, stopPropagation() {} });
  }
  assert.equal(envErr.linkDialog.open, false);
});

test("handleQRCode draws centered dark D. brand logo with module-aligned cutout and square frame styles", async () => {
  const env = loadMainScript();
  const fillOps = [];
  const canvas = createElement({ tagName: "canvas" });
  canvas.width = 512;
  canvas.height = 512;
  canvas.style = {};
  canvas.getContext = () => ({
    fillStyle: "",
    fillRect(x, y, w, h) {
      fillOps.push({ fillStyle: this.fillStyle, x, y, w, h });
    },
  });
  canvas.toDataURL = (mime) => {
    assert.equal(mime, "image/png");
    return "data:image/png;base64,MOCK_QR_WITH_LOGO";
  };

  const img = createElement({ tagName: "img" });
  img.style = { display: "none" };
  img.src = "";
  img.alt = "";

  const N = 29;
  function MockQRCode(container) {
    container.append(canvas, img);
    this._oQRCode = {
      getModuleCount: () => N,
      isDark: () => true,
    };
  }
  MockQRCode.CorrectLevel = { H: 2 };
  env.context.QRCode = MockQRCode;

  const qrTrigger = createElement({
    tagName: "button",
    dataset: { action: "open-qrcode", dialog: "link-dialog", url: "https://dysto.cc/speed" },
  });

  await env.context.handleQRCode(qrTrigger, "link-dialog");

  // White background fill + modules (skipping 7x7 center cutout on 29x29) + 4 dark D rects + 1 purple dot
  const quiet = 2;
  const total = N + quiet * 2;
  const scale = Math.floor(560 / total);
  const expectedSize = total * scale;
  assert.equal(canvas.width, expectedSize);
  assert.equal(canvas.height, expectedSize);

  const bgFill = fillOps[0];
  assert.equal(bgFill.fillStyle, "#ffffff");
  assert.equal(bgFill.w, expectedSize);
  assert.equal(bgFill.h, expectedSize);

  const dotFills = fillOps.filter((op) => op.fillStyle === "#8b5cf6");
  assert.equal(dotFills.length, 1, "Expected purple logo dot rect");

  // Confirm 4 dark D rects exist after the QR module fills (29*29 - 7*7 = 792 module rects)
  const darkFills = fillOps.filter((op) => op.fillStyle === "#09090b");
  assert.equal(darkFills.length, N * N - 7 * 7 + 4);

  // Confirm logo dot and D stem sit centered inside the QR cutout
  const dot = dotFills[0];
  assert.equal(dot.w, dot.h);
  assert.ok(dot.x > expectedSize * 0.45 && dot.x + dot.w < expectedSize * 0.65);
  assert.ok(dot.y > expectedSize * 0.45 && dot.y + dot.h < expectedSize * 0.65);

  // Confirm <img> was synced immediately with PNG data URL and accessible alt
  assert.equal(img.src, "data:image/png;base64,MOCK_QR_WITH_LOGO");
  assert.equal(img.alt, "QR code for dysto.cc/speed");
  assert.equal(img.style.display, "block");
  assert.equal(canvas.style.display, "none");

  // Verify square QR preview frame CSS rules
  const css = fs.readFileSync(path.join(__dirname, "..", "..", "static", "css", "styles.css"), "utf8");
  assert.match(css, /dialog\.dialog\.qrcode\s+\.qr-frame\s*\{[^}]*aspect-ratio:\s*1/s);
  assert.match(css, /dialog\.dialog\.qrcode\s+\.qr-frame\s*>\s*img,\s*dialog\.dialog\.qrcode\s+\.qr-frame\s*>\s*canvas\s*\{[^}]*inline-size:\s*100%/s);
});

test("open-dialog runs in capture phase before HTMX target click so dialog requests are not aborted or dropped", () => {
  const adminDialogWrapper = createElement({ tagName: "div", classes: ["content-wrapper"] });
  const adminDialog = createElement({
    tagName: "dialog",
    id: "admin-table-dialog",
    classes: ["dialog"],
    attrs: { closedby: "any" },
    children: [adminDialogWrapper],
  });
  adminDialog.returnValue = "stale";

  const env = loadMainScript({
    extraById: { "admin-table-dialog": adminDialog },
  });

  // Seed stale content from a prior dialog view
  adminDialogWrapper.replaceChildren(createElement({ tagName: "p", textContent: "Previous content" }));

  const createUserBtn = createElement({
    tagName: "button",
    dataset: { action: "open-dialog", dialog: "admin-table-dialog" },
    attrs: { "hx-get": "/create-user", "hx-sync": "#admin-table-dialog:replace" },
  });
  const btnIconSpan = createElement({ tagName: "span", parentNode: createUserBtn });

  const clickEvt = { target: btnIconSpan, currentTarget: env.doc, preventDefault() {}, stopPropagation() {} };

  // Phase 1 (Capture): document capture listeners run BEFORE HTMX target listener on <button>
  assert.ok((env.listeners.documentCapture.click || []).length >= 1, "Expected capture-phase click listener for open-dialog");
  for (const fn of env.listeners.documentCapture.click || []) fn(clickEvt);

  assert.equal(adminDialog.open, true);
  assert.equal(adminDialogWrapper.children.length, 0);
  const openedSeq = adminDialog.dataset.dialogSeq;
  assert.ok(openedSeq, "Expected dialogSeq to be bumped in capture phase");

  // Phase 2 (Target / HTMX): HTMX starts GET /create-user and fires htmx:beforeRequest
  let xhrAborted = false;
  const xhr = { readyState: 1, abort() { xhrAborted = true; } };
  for (const fn of env.listeners.body["htmx:beforeRequest"] || []) {
    fn({ target: createUserBtn, detail: { elt: createUserBtn, target: adminDialogWrapper, xhr } });
  }
  assert.equal(xhr.__dyslinksDialogSeq, openedSeq);
  assert.equal(adminDialog.dataset.htmxPending, "1");

  // Phase 3 (Bubble): document bubble listeners run AFTER HTMX; must NOT reopen, abort, or bump dialogSeq
  for (const fn of env.listeners.documentBubble.click || []) fn(clickEvt);

  assert.equal(xhrAborted, false);
  assert.equal(env.htmxTriggers.some((t) => t.eventName === "htmx:abort"), false);
  assert.equal(adminDialog.dataset.dialogSeq, openedSeq);

  // Response arrives: htmx:beforeSwap must allow swap and htmx:afterRequest clears htmxPending
  const swapEvt = { target: adminDialogWrapper, detail: { target: adminDialogWrapper, xhr, shouldSwap: true } };
  for (const fn of env.listeners.body["htmx:beforeSwap"] || []) fn(swapEvt);
  assert.equal(swapEvt.detail.shouldSwap, true);

  for (const fn of env.listeners.body["htmx:afterRequest"] || []) {
    fn({ target: createUserBtn, detail: { xhr, successful: true } });
  }
  assert.equal(adminDialog.dataset.htmxPending, undefined);

  // Closing the dialog while a second request is in flight aborts trigger + sync dialog, resets returnValue, and blocks late swap
  const addDomainBtn = createElement({
    tagName: "button",
    dataset: { action: "open-dialog", dialog: "admin-table-dialog" },
    attrs: { "hx-get": "/add-domain", "hx-sync": "#admin-table-dialog:replace" },
  });
  let xhr2Aborted = false;
  const xhr2 = { readyState: 1, abort() { xhr2Aborted = true; } };
  for (const fn of env.listeners.body["htmx:beforeRequest"] || []) {
    fn({ target: addDomainBtn, detail: { elt: addDomainBtn, target: adminDialogWrapper, xhr: xhr2 } });
  }

  adminDialog.close();
  for (const fn of env.listeners.document.close || []) fn({ target: adminDialog });

  assert.equal(adminDialog.returnValue, "");
  assert.equal(env.htmxTriggers.some((t) => t.target === addDomainBtn && t.eventName === "htmx:abort"), true);
  assert.equal(env.htmxTriggers.some((t) => t.target === adminDialog && t.eventName === "htmx:abort"), true);
  assert.equal(xhr2Aborted, true);

  const lateSwapEvt = { target: adminDialogWrapper, detail: { target: adminDialogWrapper, xhr: xhr2, shouldSwap: true } };
  for (const fn of env.listeners.body["htmx:beforeSwap"] || []) fn(lateSwapEvt);
  assert.equal(lateSwapEvt.detail.shouldSwap, false);

  // Disabled open-dialog button must not open the dialog
  const disabledBtn = createElement({
    tagName: "button",
    disabled: true,
    dataset: { action: "open-dialog", dialog: "admin-table-dialog" },
  });
  for (const fn of env.listeners.documentCapture.click || []) {
    fn({ target: disabledBtn, currentTarget: env.doc, preventDefault() {}, stopPropagation() {} });
  }
  assert.equal(adminDialog.open, false);
});

test("password protection switch toggles password input, datetime-local converts to UTC ISO, and slug check updates status", async () => {
  const pwSwitch = createElement({
    tagName: "input",
    id: "password-enabled",
    type: "checkbox",
    checked: false,
    dataset: { action: "toggle-password-protection" },
  });
  const pwInput = createElement({
    tagName: "input",
    id: "password",
    type: "password",
    disabled: true,
    value: "",
  });
  const pwToggle = createElement({
    tagName: "button",
    classes: ["password-toggle"],
    disabled: true,
    attrs: { "aria-pressed": "false", "aria-label": "Show password" },
  });
  createElement({
    tagName: "div",
    classes: ["password-input-wrapper"],
    children: [pwInput, pwToggle],
  });
  const expireInput = createElement({
    tagName: "input",
    id: "expire_in",
    type: "datetime-local",
    value: "2027-01-15T10:30",
  });
  const maxClicksInput = createElement({
    tagName: "input",
    id: "max_clicks",
    type: "text",
    value: "50",
  });
  const domainSelect = createElement({
    tagName: "select",
    id: "domain",
    value: "dysto.cc",
    dataset: { action: "update-domain-label" },
  });
  const prefixSpan = createElement({
    tagName: "span",
    id: "customurl-label-value",
    textContent: "dysto.cc/",
  });
  const slugInput = createElement({
    tagName: "input",
    id: "customurl",
    type: "text",
    value: "my-link",
    dataset: { slugCheck: "true" },
  });
  const slugStatusText = createElement({
    tagName: "span",
    classes: ["slug-status-text"],
  });
  const slugStatus = createElement({
    tagName: "span",
    id: "slug-status",
    classes: ["slug-status"],
    children: [slugStatusText],
  });
  slugStatus.hidden = true;
  slugStatusText.matches = (sel) => sel === ".slug-status-text";

  const shortenerForm = createElement({ tagName: "form", id: "shortener-form" });

  const env = loadMainScript({
    extraById: {
      "password-enabled": pwSwitch,
      password: pwInput,
      expire_in: expireInput,
      max_clicks: maxClicksInput,
      domain: domainSelect,
      "customurl-label-value": prefixSpan,
      customurl: slugInput,
      "slug-status": slugStatus,
      "shortener-form": shortenerForm,
    },
  });

  // Switch initially off -> password input & toggle disabled; expire_in gets min attribute
  assert.equal(pwInput.disabled, true);
  assert.equal(pwToggle.disabled, true);
  assert.match(expireInput.getAttribute("min") || "", /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);

  // Toggle switch ON -> enables and focuses password input & enables eye toggle
  pwSwitch.checked = true;
  for (const fn of env.listeners.document.change) {
    fn({ target: pwSwitch, currentTarget: env.doc, preventDefault() {} });
  }
  assert.equal(pwInput.disabled, false);
  assert.equal(pwToggle.disabled, false);
  assert.equal(pwInput.focused, true);

  // htmx:configRequest on #shortener-form converts local datetime-local expire_in to UTC ISO
  const reqDetail = {
    elt: shortenerForm,
    headers: {},
    parameters: { expire_in: "2027-01-15T10:30" },
  };
  for (const fn of env.listeners.body["htmx:configRequest"] || []) {
    fn({ target: shortenerForm, detail: reqDetail });
  }
  assert.equal(reqDetail.parameters.expire_in, new Date("2027-01-15T10:30").toISOString());

  // Mock fetch for slug availability check triggered by domain change
  env.context.fetch = async (url) => {
    assert.match(url, /\/api\/links\/check-slug\?customurl=my-link&domain=short\.example\.com/);
    return {
      ok: true,
      async json() {
        return { available: true, reason: "available" };
      },
    };
  };
  domainSelect.value = "short.example.com";
  for (const fn of env.listeners.document.change) {
    fn({ target: domainSelect, currentTarget: env.doc, preventDefault() {} });
  }
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(prefixSpan.textContent, "short.example.com/");
  assert.equal(slugStatus.hidden, false);
  assert.equal(slugStatus.dataset.state, "available");
  assert.equal(slugStatusText.textContent, "Available");

  // resetShortenerForm clears max_clicks, expire_in, slug status, and turns password switch off
  for (const fn of env.listeners.body.resetShortenerForm || []) {
    fn({});
  }
  assert.equal(pwSwitch.checked, false);
  assert.equal(pwInput.disabled, true);
  assert.equal(maxClicksInput.value, "");
  assert.equal(expireInput.value, "");
  assert.equal(slugStatus.hidden, true);
});

test("views column dynamically adjusts width for high click limits, clamps on narrow containers, and resets when unneeded", () => {
  const css = fs.readFileSync(path.resolve(__dirname, "../../static/css/styles.css"), "utf8");
  assert.match(css, /table\.data-table\s+\.views\s*\{[^}]*inline-size:\s*var\(--views-col-size,\s*6\.75rem\)/);
  assert.match(css, /\.views-badge\s*\{[^}]*max-inline-size:\s*100%/s);
  assert.match(css, /\.views-badge\s*>\s*span\s*\{[^}]*min-inline-size:\s*0;[^}]*overflow:\s*hidden;[^}]*text-overflow:\s*ellipsis;/s);

  const trHbs = fs.readFileSync(path.resolve(__dirname, "../../server/views/partials/links/tr.hbs"), "utf8");
  const adminTrHbs = fs.readFileSync(path.resolve(__dirname, "../../server/views/partials/admin/links/tr.hbs"), "utf8");
  assert.match(trHbs, /<span class="views-badge" title="\{\{visit_count\}\}\{\{#if max_clicks_formatted\}\} \/ \{\{max_clicks_formatted\}\}\{\{\/if\}\}">/);
  assert.match(adminTrHbs, /<span class="views-badge" title="\{\{visit_count\}\}\{\{#if max_clicks_formatted\}\} \/ \{\{max_clicks_formatted\}\}\{\{\/if\}\}">/);

  const styleVars = new Map();
  let tableWidth = 1040;
  let theadDisplay = "table-header-group";
  let badgeWidth = 84;
  let labelClientWidth = 48;
  let labelScrollWidth = 72; // e.g. "7 / 10,000" initially clipped by 24px
  let headerWidths = { select: 48, url: 296, short: 218, views: 108, created: 146, actions: 224 };

  const makeHeader = (cls, key) => {
    const th = createElement({ tagName: "th", classes: [cls] });
    th.getBoundingClientRect = () => ({ width: headerWidths[key] });
    return th;
  };
  const headers = [
    makeHeader("select-col", "select"),
    makeHeader("original-url", "url"),
    makeHeader("short-link", "short"),
    makeHeader("views", "views"),
    makeHeader("created-at", "created"),
    makeHeader("actions", "actions"),
  ];
  const tableThead = createElement({ tagName: "thead" });
  tableThead.querySelectorAll = (sel) => (sel === "th" ? headers : []);

  const labelSpan = createElement({ tagName: "span", textContent: "7 / 10,000" });
  Object.defineProperty(labelSpan, "clientWidth", { get: () => labelClientWidth });
  Object.defineProperty(labelSpan, "scrollWidth", { get: () => labelScrollWidth });

  const badge = createElement({ tagName: "span", classes: ["views-badge"] });
  badge.getBoundingClientRect = () => ({ width: badgeWidth });
  badge.querySelector = (sel) => (sel === "span" ? labelSpan : null);

  const tdViews = createElement({ tagName: "td", classes: ["views"] });
  tdViews.querySelector = (sel) => (sel === ".views-badge" ? badge : null);

  const tr = createElement({ tagName: "tr" });
  const scrollWrap = createElement({ tagName: "div", classes: ["table-scroll"] });

  const table = createElement({ tagName: "table", classes: ["data-table", "data-table--links"] });
  table.style = {
    setProperty(name, val) { styleVars.set(name, String(val)); },
    getPropertyValue(name) { return styleVars.get(name) || ""; },
    removeProperty(name) { styleVars.delete(name); },
  };
  table.getBoundingClientRect = () => ({ width: tableWidth });
  table.matches = (sel) => sel === "table.data-table--links, table.data-table--admin-links";
  table.closest = (sel) => (sel === ".table-scroll" ? scrollWrap : null);
  table.querySelector = (sel) => (sel === "thead" ? tableThead : null);
  table.querySelectorAll = (sel) => (sel === "tbody td.views" ? [tdViews] : []);

  tr.closest = (sel) => (sel === "table.data-table--links, table.data-table--admin-links" ? table : null);

  let resizeCallback = null;
  const observed = [];
  class FakeResizeObserver {
    constructor(cb) { resizeCallback = cb; }
    observe(el) { observed.push(el); }
  }

  const env = loadMainScript({
    extraQueryAll: {
      "table.data-table--links, table.data-table--admin-links": [table],
    },
    getComputedStyle(el) {
      if (el === tableThead) return { display: theadDisplay };
      if (el === tdViews) return { paddingLeft: "12px", paddingRight: "12px" };
      return { fontSize: "16px" };
    },
    ResizeObserver: FakeResizeObserver,
    requestAnimationFrame(fn) {
      fn();
      return 1;
    },
  });

  // Initial sync expands column to fit badge (84 + (72 - 48) = 108) + 24px padding + 4px buffer = 136px
  assert.equal(styleVars.get("--views-col-size"), "136px");
  assert.deepEqual(observed, [scrollWrap]);

  // OOB row update with huge click limit (e.g. "7 / 2,147,483,647") expands further
  badgeWidth = 108;
  labelClientWidth = 72;
  labelScrollWidth = 132; // +60px overflow -> 168 + 24 + 4 = 196px
  for (const fn of env.listeners.body["htmx:oobAfterSwap"] || []) {
    fn({ target: tr });
  }
  assert.equal(styleVars.get("--views-col-size"), "196px");

  // Narrower desktop container clamps --views-col-size so Original URL keeps readable minimum space
  tableWidth = 760;
  headerWidths = { select: 48, url: 120, short: 144, views: 196, created: 99, actions: 224 };
  // Available = 760 - (48 + 144 + 99 + 224) - max(104, 760*0.14=106.4) = 245 - 106.4 = 138px
  badgeWidth = 168;
  labelClientWidth = 132;
  labelScrollWidth = 132;
  resizeCallback();
  assert.equal(styleVars.get("--views-col-size"), "138px");

  // Mobile stacked layout (thead display: none) removes --views-col-size override
  theadDisplay = "none";
  resizeCallback();
  assert.equal(styleVars.has("--views-col-size"), false);

  // Back to desktop with small views ("7") removes --views-col-size so default 6.75rem applies
  theadDisplay = "table-header-group";
  tableWidth = 1040;
  headerWidths = { select: 48, url: 296, short: 218, views: 108, created: 146, actions: 224 };
  badgeWidth = 44;
  labelClientWidth = 8;
  labelScrollWidth = 8;
  for (const fn of env.listeners.body["htmx:afterSwap"] || []) {
    fn({ target: table });
  }
  assert.equal(styleVars.has("--views-col-size"), false);
});

test("shortener success focuses the confirmation and Shorten another keeps a new draft", () => {
  const heading = createElement({ tagName: "h1" });
  const target = createElement({ tagName: "input", value: "https://old.example" });
  const env = loadMainScript({ extraById: { target, "short-link-ready": heading } });
  for (const reset of env.listeners.body.resetShortenerForm) reset();
  assert.equal(heading.focused, true);
  assert.equal(target.value, "");
  target.value = "https://draft.example";
  const button = createElement({ tagName: "button", dataset: { action: "focus-shortener" } });
  for (const click of env.listeners.document.click) click({ target: button });
  assert.equal(target.focused, true);
  assert.equal(target.value, "https://draft.example");
});

test("admin arrow keys wrap focus without changing the active resource until activation", () => {
  const env = loadMainScript();
  const move = (target, key, next) => {
    let prevented = false;
    for (const keydown of env.listeners.document.keydown) {
      keydown({ target, key, preventDefault() { prevented = true; } });
    }
    assert.equal(prevented, true);
    assert.equal(next.focused, true);
    next.focused = false;
  };
  move(env.tabLinks, "ArrowLeft", env.tabDomains);
  move(env.tabDomains, "ArrowRight", env.tabLinks);
  move(env.tabUsers, "Home", env.tabLinks);
  move(env.tabUsers, "End", env.tabDomains);
  assert.equal(env.tabLinks.getAttribute("aria-selected"), "true");
  assert.equal(env.htmxTriggers.length, 0);
  for (const click of env.listeners.document.click) click({ target: env.tabUsers });
  assert.deepEqual(env.tabNav.children.map(tab => tab.tabIndex), [-1, 0, -1]);
});

test("clear filters resets all toolbar searches and selects, preserving sort and returning focus", () => {
  const controls = [];
  const env = loadMainScript({
    extraQueryAll: { ".table-toolbar search input[type=search], .table-toolbar search select": controls },
  });
  const owner = createElement({ tagName: "input", value: "owner" });
  owner["htmx-internal-data"] = { lastValue: "owner" };
  controls.push(env.searchInput, env.filterDomainSelect, owner);
  env.filterDomainSelect.value = "example.com";
  env.skipInput.value = "10";
  env.sortInput.value = "views";
  const button = createElement({ tagName: "button", dataset: { action: "clear-all-filters" } });
  for (const click of env.listeners.document.click) click({ target: button });
  assert.ok(controls.every(control => control.value === ""));
  assert.equal(owner["htmx-internal-data"].lastValue, "");
  assert.equal(env.skipInput.value, 0);
  assert.equal(env.sortInput.value, "views");
  assert.equal(env.searchInput.focused, true);
  assert.equal(env.htmxTriggers.at(-1).eventName, "reloadMainTable");
});

test("chart disclosures switch between empty and populated periods without interpreting labels as markup", () => {
  const { context, doc } = loadMainScript();
  const canvas = createElement({ tagName: "canvas", dataset: {
    day: "[]", week: JSON.stringify([{ name: "<example>[dot]org", value: 9 }]),
  } });
  const box = createElement({ tagName: "div", children: [canvas] });
  box.after = panel => {
    box.nextElementSibling = panel;
    panel.replaceWith = box.after;
  };
  doc.querySelector = selector => selector === "canvas.referrers" ? canvas : null;
  vm.runInContext(fs.readFileSync(path.resolve(__dirname, "../../static/scripts/stats.js"), "utf8"), context);
  context.renderChartDetails("day");
  assert.equal(box.hidden, true);
  assert.match(box.nextElementSibling.textContent, /No data/);
  context.renderChartDetails("week");
  assert.equal(box.nextElementSibling.tagName, "DETAILS");
  assert.equal(box.nextElementSibling.open, true, "data is open when Chart.js is unavailable");
  assert.deepEqual(box.nextElementSibling.children[1].children.map(item => item.textContent), ["<example>.org", "9"]);
  context.renderChartDetails("day");
  assert.equal(box.nextElementSibling.tagName, "P");
});

test("stats country list includes all regions beyond the first eight and clears stale data", () => {
  const list = createElement({ tagName: "div" });
  const { context } = loadMainScript({ extraById: { "map-countries-list": list } });
  vm.runInContext(fs.readFileSync(path.resolve(__dirname, "../../static/scripts/stats.js"), "utf8"), context);
  context.renderMapCountriesList(Array.from({ length: 10 }, (_, i) => ({ name: "c" + i, value: i + 1 })), {});
  assert.equal(list.children.length, 9);
  assert.equal(list.children[0].children[1].textContent, "10");
  assert.equal(list.children[8].tagName, "DETAILS");
  assert.equal(list.children[8].children.length, 3);
  context.renderMapCountriesList([], {});
  assert.equal(list.children.length, 1);
  assert.match(list.children[0].textContent, /No country visits/);
});

function renderView(name, data) {
  const hbs = require("hbs").create();
  hbs.registerHelper("ifEquals", function (a, b, options) {
    return a === b ? options.fn(this) : options.inverse(this);
  });
  hbs.registerHelper("json", value => JSON.stringify(value));
  const viewsDir = path.join(__dirname, "../views");
  const partialsDir = path.join(viewsDir, "partials");
  const registerDir = (dir, prefix = "") => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        registerDir(fullPath, prefix ? `${prefix}/${entry.name}` : entry.name);
      } else if (entry.name.endsWith(".hbs")) {
        const partialName = (prefix ? `${prefix}/` : "") + entry.name.slice(0, -4);
        hbs.registerPartial(partialName, fs.readFileSync(fullPath, "utf8"));
      }
    }
  };
  registerDir(partialsDir);
  return hbs.compile(fs.readFileSync(path.join(viewsDir, name + ".hbs"), "utf8"))(data);
}

test("header marks only the current route and footer identifies the terms page", () => {
  const header = renderView("partials/header", { user: {}, isAdmin: true, current_path: "/settings" });
  assert.match(header, /href="\/settings" aria-current="page"/);
  assert.equal(header.match(/aria-current/g).length, 1);
  const footer = renderView("partials/footer", { report_email: true, current_path: "/terms" });
  assert.match(footer, /href="\/terms" aria-current="page"/);
  assert.equal(footer.match(/aria-current/g).length, 1);
});

test("destination links require the HTTP flag in both URL information and statistics", () => {
  for (const view of ["url_info", "partials/stats"]) {
    const render = (target, is_http_target) => {
      const data = { target, is_http_target };
      return renderView(view, view === "url_info" ? data : { link: data });
    };
    const plain = render("custom:example<test>", false);
    assert.match(plain, /custom:example&lt;test&gt;/);
    assert.doesNotMatch(plain, /href="custom:/);
    assert.match(render("https://example.org", true), /href="https:\/\/example.org" target="_blank" rel="noopener noreferrer"/);
  }
});

test("shared link editor keeps the visibility toggle scoped and drops preserved passwords after saving", () => {
  const data = { id: "abc", password: "never-render-this" };
  const fields = renderView("partials/links/edit_fields", data);
  assert.doesNotMatch(fields, /never-render-this/);
  assert.match(fields, /id="edit-password-abc"[^>]+hx-preserve="true"/);
  assert.match(fields, /type="button" class="password-toggle" data-action="toggle-password"/);
  const saved = renderView("partials/links/edit_fields", { ...data, success: true });
  assert.doesNotMatch(saved, /id="edit-password-abc"[^>]+hx-preserve/);
  const input = createElement({ tagName: "input", type: "password" });
  const button = createElement({ tagName: "button", dataset: { action: "toggle-password" } });
  createElement({ tagName: "div", classes: ["password-input-wrapper"], children: [input, button] });
  const env = loadMainScript();
  for (const click of env.listeners.document.click) click({ target: button });
  assert.equal(input.type, "text");
  assert.equal(button.getAttribute("aria-pressed"), "true");
});

test("locals.config normalizes current_path to lowercase without trailing slash for aria-current", () => {
  const mod = { exports: {} };
  const source = fs.readFileSync(path.resolve(__dirname, "../handlers/locals.handler.js"), "utf8");
  const fakeRequire = (id) => {
    if (id === "../../package.json") return { version: "0.0.0" };
    if (id === "../queries") return {};
    if (id === "../env") return {};
    if (id === "../utils") {
      return {
        DEFAULT_HOST: "localhost:3000",
        DEFAULT_DOMAIN_CLEAN: "localhost:3000",
        getSiteURL: () => "https://localhost:3000",
        getRequestHost: () => ({ host: "localhost:3000" }),
        getCustomCSSFileNames: () => [],
      };
    }
    throw new Error("Unexpected require: " + id);
  };
  vm.runInNewContext(source, { module: mod, exports: mod.exports, require: fakeRequire });

  for (const [reqPath, expected] of [
    ["/Settings/", "/settings"],
    ["/ADMIN", "/admin"],
    ["/Terms", "/terms"],
    ["/", "/"],
    ["", "/"],
  ]) {
    const res = { locals: {} };
    let nextCalled = false;
    mod.exports.config({ path: reqPath }, res, () => { nextCalled = true; });
    assert.equal(nextCalled, true);
    assert.equal(res.locals.current_path, expected);
  }
});

test("login form omits empty .auth-links divider when mail and signup are disabled", () => {
  const privateLogin = renderView("partials/auth/form", {
    disallow_login_form: false,
    mail_enabled: false,
    disallow_registration: true,
  });
  assert.doesNotMatch(privateLogin, /class="auth-links"/);

  const resetOnly = renderView("partials/auth/form", {
    disallow_login_form: false,
    mail_enabled: true,
    disallow_registration: true,
  });
  assert.match(resetOnly, /class="auth-links"/);
  assert.match(resetOnly, /href="\/reset-password"/);

  const signupOnly = renderView("partials/auth/form", {
    disallow_login_form: false,
    mail_enabled: false,
    disallow_registration: false,
  });
  assert.match(signupOnly, /class="auth-links"/);
  assert.match(signupOnly, /href="\/signup"/);
});

test("settings API key states, DNS tooltips, and edit field hint ordering stay consistent", () => {
  const activeKey = renderView("partials/settings/apikey", { user: { apikey: true } });
  assert.match(activeKey, /class="key-state key-state--active">Active</);
  const inactiveKey = renderView("partials/settings/apikey", { user: { apikey: false } });
  assert.match(inactiveKey, /class="key-state key-state--inactive">No key</);

  const domainIndex = fs.readFileSync(path.resolve(__dirname, "../views/partials/settings/domain/index.hbs"), "utf8");
  assert.match(domainIndex, /data-tooltip="Copy IP address"/);
  assert.match(domainIndex, /data-tooltip="Copy CNAME"/);

  const fields = renderView("partials/links/edit_fields", { id: "row1" });
  const wrapperIdx = fields.indexOf('class="password-input-wrapper"');
  const hintIdx = fields.indexOf('id="edit-password-hint-row1"');
  assert.ok(wrapperIdx !== -1 && hintIdx > wrapperIdx, "password hint should follow .password-input-wrapper in DOM order");
});

test("styles scope form request SVG hiding, avoid double composite focus rings, and keep filter options opaque", () => {
  const css = fs.readFileSync(path.resolve(__dirname, "../../static/css/styles.css"), "utf8");
  assert.match(css, /form#change-password\.htmx-request button\[type="submit"\] svg/);
  assert.match(css, /#protected form\.htmx-request button\[type="submit"\] svg/);
  assert.doesNotMatch(css, /form#change-password\.htmx-request svg\s*\{/);
  assert.doesNotMatch(css, /#protected form\.htmx-request svg\s*\{/);

  assert.match(css, /:where\(a, button, input:not\(#target\):not\(#customurl\), select, textarea, summary, \[tabindex="0"\]\):focus-visible/);
  assert.match(css, /\.shortener form \.target-bar:has\(input#target:focus-visible\),\s*\.slug-input-wrapper:has\(input:focus-visible\)/);
  assert.match(css, /\.table-toolbar search select option\s*\{[^}]*background-color:\s*var\(--surface-elevated\);[^}]*color:\s*var\(--text-color\);/s);
});

test("stats.js handles missing matchMedia, sets per-chart reduced motion, resizes on period switch, and guards missing referrer names", () => {
  const makeCanvas = (dataset) => {
    const c = createElement({ tagName: "canvas", dataset });
    c.getContext = () => ({
      createLinearGradient() {
        return { addColorStop() {} };
      },
    });
    return c;
  };
  const visitsCanvas = makeCanvas({ day: JSON.stringify([1, 2]), week: JSON.stringify([0, 3]) });
  const refCanvas = makeCanvas({ day: JSON.stringify([{ value: 4 }]), week: JSON.stringify([{ name: "site[dot]org", value: 5 }]) });
  const browsersCanvas = makeCanvas({ day: JSON.stringify([{ name: "chrome", value: 2 }]), week: "[]" });
  const osCanvas = makeCanvas({ day: JSON.stringify([{ name: "linux", value: 2 }]), week: "[]" });

  const makeBox = (canvas) => {
    const box = createElement({ tagName: "div", children: [canvas] });
    box.after = (panel) => {
      box.nextElementSibling = panel;
      panel.replaceWith = box.after;
    };
    return box;
  };
  const visitsBox = makeBox(visitsCanvas);
  const refBox = makeBox(refCanvas);
  makeBox(browsersCanvas);
  makeBox(osCanvas);

  const env = loadMainScript();
  env.doc.documentElement = createElement({ tagName: "html" });
  env.doc.querySelector = (sel) => {
    if (sel === "canvas.visits") return visitsCanvas;
    if (sel === "canvas.referrers") return refCanvas;
    if (sel === "canvas.browsers") return browsersCanvas;
    if (sel === "canvas.os") return osCanvas;
    return null;
  };
  env.doc.querySelectorAll = (sel) => {
    if (sel === "#stats .stats-period [data-period]" || sel === "#stats .stats-nav .nav") return [];
    return [];
  };

  const createdCharts = [];
  const callLog = [];
  function MockChart(canvas, config) {
    this.canvas = canvas;
    this.config = config;
    this.data = config.data;
    this.options = config.options;
    this.resize = () => callLog.push({ canvas: canvas.dataset ? "chart" : "", op: "resize" });
    this.update = (mode) => callLog.push({ canvas: canvas.dataset ? "chart" : "", op: "update:" + mode });
    this.destroy = () => {};
    createdCharts.push(this);
  }
  MockChart.defaults = { font: {} };
  env.context.Chart = MockChart;

  vm.runInContext(fs.readFileSync(path.resolve(__dirname, "../../static/scripts/stats.js"), "utf8"), env.context);

  // 1. Works without window.matchMedia and handles missing referrer name in renderChartDetails
  env.context.createCharts();
  assert.equal(createdCharts.length, 4);
  assert.equal(visitsBox.hidden, false);
  assert.deepEqual(refBox.nextElementSibling.children[1].children.map(el => el.textContent), ["", "4"]);

  // 2. Reduced motion sets animation: false per chart without mutating Chart.defaults.animation
  env.context.window.matchMedia = () => ({ matches: true });
  createdCharts.length = 0;
  env.context.createCharts();
  assert.equal(MockChart.defaults.animation, undefined);
  assert.ok(createdCharts.every(c => c.options.animation === false));

  // 3. updateChartsPeriod resizes before updating
  callLog.length = 0;
  env.context.updateChartsPeriod("week");
  assert.equal(callLog.length, 8);
  for (let i = 0; i < callLog.length; i += 2) {
    assert.equal(callLog[i].op, "resize");
    assert.equal(callLog[i + 1].op, "update:none");
  }
});
