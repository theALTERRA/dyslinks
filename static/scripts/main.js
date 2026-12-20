// log htmx on dev
// htmx.logAll();

// add text/html accept header to receive html instead of json for the requests
document.body.addEventListener("htmx:configRequest", function (evt) {
  if (evt.detail && evt.detail.headers) {
    evt.detail.headers["Accept"] = "text/html,*/*";
  }
  const triggerEvt = evt.detail && evt.detail.triggeringEvent;
  const triggerTarget = triggerEvt && triggerEvt.target;
  if (triggerTarget && triggerTarget.dataset && triggerTarget.dataset.action === "search-input") {
    resetTableNav();
    clearLinkSelection();
    if (evt.detail.parameters) {
      evt.detail.parameters.skip = "0";
    }
  }
  const reqElt = (evt.detail && evt.detail.elt) || evt.target;
  if (reqElt && reqElt.id === "shortener-form" && evt.detail && evt.detail.parameters) {
    const expireInput = document.getElementById("expire_in");
    const rawExpire = evt.detail.parameters.expire_in;
    if (
      expireInput &&
      expireInput.type === "datetime-local" &&
      typeof rawExpire === "string" &&
      rawExpire.trim()
    ) {
      const parsed = new Date(rawExpire.trim());
      if (Number.isFinite(parsed.getTime())) {
        evt.detail.parameters.expire_in = parsed.toISOString();
      }
    }
  }
});

// screen-reader polite live announcer & top-layer popover toast notification
const supportsPopoverApi = typeof HTMLElement !== "undefined" && Object.hasOwn(HTMLElement.prototype, "popover");
let supportsDisplayTransition;
function canTransitionDisplay() {
  if (supportsDisplayTransition !== undefined) return supportsDisplayTransition;
  if (
    typeof window === "undefined" ||
    !window.CSS ||
    typeof window.CSS.supports !== "function" ||
    !window.CSS.supports("transition-behavior", "allow-discrete") ||
    !document.body ||
    typeof document.createElement !== "function" ||
    typeof getComputedStyle !== "function"
  ) {
    return false;
  }
  const probe = document.createElement("div");
  probe.style.cssText = "transition: display 1s allow-discrete !important; display: block;";
  document.body.appendChild(probe);
  getComputedStyle(probe).display;
  probe.style.display = "none";
  supportsDisplayTransition = getComputedStyle(probe).display === "block";
  probe.remove();
  return supportsDisplayTransition;
}

function supportsTopLayerExit() {
  return Boolean(
    typeof window !== "undefined" &&
    window.CSS &&
    typeof window.CSS.supports === "function" &&
    window.CSS.supports("overlay", "auto") &&
    canTransitionDisplay()
  );
}

let toastTimer = null;
async function hideToast(toast) {
  if (!toast) return;
  if (supportsPopoverApi && typeof toast.hidePopover === "function") {
    try {
      if (toast.matches && !toast.matches(":popover-open")) {
        toast.classList.remove("visible");
        return;
      }
      if (!supportsTopLayerExit() && typeof toast.getAnimations === "function") {
        toast.setAttribute("data-closing", "");
        const animations = toast.getAnimations({ subtree: true });
        if (animations.length > 0) {
          await Promise.race([
            Promise.allSettled(animations.map(function (a) { return a.finished; })),
            new Promise(function (r) { setTimeout(r, 400); })
          ]);
        }
        if (!toast.hasAttribute("data-closing")) return;
        toast.removeAttribute("data-closing");
      }
      if (!toast.matches || toast.matches(":popover-open")) {
        toast.hidePopover();
      }
    } catch (_) {
      // fall through
    }
  }
  toast.classList.remove("visible");
}

function showToast(message) {
  const toast = document.getElementById("app-toast");
  const msgEl = document.getElementById("app-toast-message");
  if (!toast || !msgEl || !message) return;
  msgEl.textContent = message;
  clearTimeout(toastTimer);
  if (toast.removeAttribute) {
    toast.removeAttribute("data-closing");
  }
  if (supportsPopoverApi && typeof toast.showPopover === "function") {
    try {
      // Re-promote popover so it stays above any open <dialog> in the top layer
      if (toast.matches && toast.matches(":popover-open") && typeof toast.hidePopover === "function") {
        toast.hidePopover();
      }
      toast.showPopover();
    } catch (_) {
      toast.classList.add("visible");
    }
  } else {
    toast.classList.add("visible");
  }
  toastTimer = setTimeout(function () {
    hideToast(toast);
  }, 2400);
  announce(message);
}

function announce(message) {
  if (!message) return;
  if (typeof document.ariaNotify === "function") {
    try {
      document.ariaNotify(message);
      return;
    } catch (_) {
      // fall through to live region fallback
    }
  }
  const region = document.getElementById("live-announcer");
  if (!region) return;
  region.textContent = "";
  setTimeout(function () {
    region.textContent = message;
  }, 40);
}

// redirect to homepage (restricted to safe relative same-origin paths)
function isSafeRedirectPath(destination) {
  if (typeof destination !== "string" || !destination.startsWith("/") || /^\/[\\/]/.test(destination)) {
    return false;
  }
  if (
    typeof URL === "function" &&
    typeof window !== "undefined" &&
    window.location &&
    typeof window.location.origin === "string" &&
    window.location.origin !== "null"
  ) {
    try {
      return new URL(destination, window.location.origin).origin === window.location.origin;
    } catch (_) {
      return false;
    }
  }
  return true;
}

function schedulePageRedirect(destination, delay) {
  if (window.__dyslinksRedirecting || !isSafeRedirectPath(destination)) return;
  window.__dyslinksRedirecting = true;
  setTimeout(function () {
    window.location.replace(destination);
  }, delay);
}

document.body.addEventListener("redirectToHomepage", function () {
  schedulePageRedirect("/", 1000);
});

function scheduleRedirects(root) {
  if (!root || window.__dyslinksRedirecting) return;
  const targets = [];
  if (root.matches && root.matches("[data-redirect]")) {
    targets.push(root);
  }
  if (root.querySelectorAll) {
    root.querySelectorAll("[data-redirect]").forEach(function (el) { targets.push(el); });
  }
  targets.forEach(function (el) {
    if (el.dataset.redirectScheduled === "true") return;
    const destination = el.dataset.redirect;
    if (!destination) return;
    el.dataset.redirectScheduled = "true";
    schedulePageRedirect(destination, 1000);
  });
}

// sync password visibility toggle buttons with preserved input types & reset helpers
function syncPasswordToggles(root) {
  const scope = root && root.querySelectorAll ? root : document;
  if (!scope.querySelectorAll) return;
  scope.querySelectorAll(".password-input-wrapper").forEach(function (wrapper) {
    const input = wrapper.querySelector ? wrapper.querySelector("input") : null;
    const toggle = wrapper.querySelector ? wrapper.querySelector(".password-toggle") : null;
    if (!input || !toggle || !toggle.setAttribute) return;
    const showing = input.type === "text";
    toggle.setAttribute("aria-pressed", showing ? "true" : "false");
    toggle.setAttribute("aria-label", showing ? "Hide password" : "Show password");
  });
}

function resetPasswordVisibility(root) {
  const scope = root && root.querySelectorAll ? root : document;
  if (!scope.querySelectorAll) return;
  scope.querySelectorAll(".password-input-wrapper input").forEach(function (input) {
    if (input.type === "text") {
      input.type = "password";
    }
  });
  syncPasswordToggles(scope);
}

function linkFieldErrorId(input, errorId, shown) {
  if (!input || !input.getAttribute || !input.setAttribute) return;
  const ids = (input.getAttribute("aria-describedby") || "")
    .split(/\s+/)
    .filter(function (id) {
      if (!id) return false;
      if (errorId && id === errorId) return false;
      if (!shown && /-error(?:-[\w-]+)?$/.test(id) && typeof document.getElementById === "function" && !document.getElementById(id)) {
        return false;
      }
      return true;
    });
  if (shown && errorId) ids.push(errorId);
  if (ids.length) input.setAttribute("aria-describedby", ids.join(" "));
  else if (input.removeAttribute) input.removeAttribute("aria-describedby");
}

function syncPreservedFieldAria(root) {
  const scope = root && root.querySelectorAll ? root : document;
  if (!scope.querySelectorAll) return;
  const containers = Array.from(scope.querySelectorAll(".field, .target-wrapper"));
  if (scope.matches && scope.matches(".field, .target-wrapper")) {
    containers.unshift(scope);
  }
  containers.forEach(function (container) {
    const hasError = Boolean(container.classList && container.classList.contains("error"));
    const inlineErrorEl = container.querySelector ? container.querySelector("p.error[id]") : null;
    const controls = container.querySelectorAll ? container.querySelectorAll("input, select, textarea") : [];
    controls.forEach(function (control) {
      if (
        control.type === "hidden" ||
        !control.setAttribute ||
        (control.classList && control.classList.contains("toggle-switch")) ||
        (typeof control.hasAttribute === "function" && control.hasAttribute("switch"))
      ) {
        return;
      }
      const dataErrorId = control.dataset ? control.dataset.error : "";
      const linkedErrorEl = inlineErrorEl || (dataErrorId && document.getElementById ? document.getElementById(dataErrorId) : null);
      const errorId = (linkedErrorEl && linkedErrorEl.id) || dataErrorId || (control.dataset ? control.dataset.syncedErrorId : "") || "";
      if (hasError) {
        control.setAttribute("aria-invalid", "true");
        if (errorId) {
          if (control.dataset) control.dataset.syncedErrorId = errorId;
          linkFieldErrorId(control, errorId, true);
        }
      } else {
        if (control.getAttribute && control.getAttribute("aria-invalid") === "true") {
          control.setAttribute("aria-invalid", "false");
        }
        linkFieldErrorId(control, errorId, false);
      }
    });
  });
}

function syncEditRowExpanded(root) {
  const scope = root && root.querySelectorAll ? root : document;
  if (!scope.querySelectorAll) return;
  scope.querySelectorAll("tr.edit").forEach(function (editRow) {
    const prevRow = editRow.previousElementSibling;
    const editBtn = prevRow && prevRow.querySelector ? prevRow.querySelector("[data-action='toggle-edit-row']") : null;
    if (editBtn && editBtn.setAttribute) {
      editBtn.setAttribute("aria-expanded", editRow.classList && editRow.classList.contains("show") ? "true" : "false");
    }
  });
}

// reset form if event is sent from the backend
function resetForm(id) {
  return function () {
    const form = document.getElementById(id);
    if (!form) return;
    form.reset();
    resetPasswordVisibility(form);
    syncPreservedFieldAria(form);
  };
}
document.body.addEventListener("resetChangePasswordForm", resetForm("change-password"));
document.body.addEventListener("resetChangeEmailForm", resetForm("change-email"));
// sync password protection switch, native switch fallback role, & datetime-local min
function syncPasswordProtection(root, shouldFocus) {
  const scope = root && root.querySelectorAll ? root : document;
  const toggleSwitch = (scope.querySelector && scope.querySelector("#password-enabled")) || document.getElementById("password-enabled");
  const pwInput = (scope.querySelector && scope.querySelector("#password")) || document.getElementById("password");
  if (!toggleSwitch) return;
  if (typeof HTMLInputElement !== "undefined" && !("switch" in HTMLInputElement.prototype)) {
    if (toggleSwitch.setAttribute) toggleSwitch.setAttribute("role", "switch");
  }
  if (!pwInput) return;
  const enabled = Boolean(toggleSwitch.checked);
  pwInput.disabled = !enabled;
  const wrapper = pwInput.closest ? pwInput.closest(".password-input-wrapper") : null;
  const eyeBtn = wrapper && wrapper.querySelector ? wrapper.querySelector(".password-toggle") : null;
  if (eyeBtn) {
    eyeBtn.disabled = !enabled;
  }
  if (!enabled) {
    if (pwInput.type === "text") {
      pwInput.type = "password";
    }
    syncPasswordToggles(wrapper || document);
  } else if (shouldFocus && typeof pwInput.focus === "function") {
    pwInput.focus();
  }
}

function formatLocalDatetimeInput(date) {
  const pad = function (n) { return String(n).padStart(2, "0"); };
  return (
    date.getFullYear() +
    "-" +
    pad(date.getMonth() + 1) +
    "-" +
    pad(date.getDate()) +
    "T" +
    pad(date.getHours()) +
    ":" +
    pad(date.getMinutes())
  );
}

function syncExpireMin() {
  const expireEl = document.getElementById("expire_in");
  if (!expireEl || expireEl.type !== "datetime-local" || !expireEl.setAttribute) return;
  const minDate = new Date(Date.now() + 60_000);
  expireEl.setAttribute("min", formatLocalDatetimeInput(minDate));
}

// live custom slug availability check (debounced, abortable, sequence-guarded)
let slugCheckTimer = null;
let slugCheckSeq = 0;
let slugCheckController = null;

function setSlugStatus(state, text) {
  const statusEl = document.getElementById("slug-status");
  if (!statusEl) return;
  const textEl = statusEl.querySelector ? statusEl.querySelector(".slug-status-text") : null;
  if (!state) {
    statusEl.hidden = true;
    if (statusEl.dataset) delete statusEl.dataset.state;
    if (textEl) textEl.textContent = "";
    return;
  }
  statusEl.hidden = false;
  if (statusEl.dataset) statusEl.dataset.state = state;
  if (textEl) textEl.textContent = text || "";
}

function cancelSlugCheck() {
  clearTimeout(slugCheckTimer);
  slugCheckSeq += 1;
  if (slugCheckController && typeof slugCheckController.abort === "function") {
    slugCheckController.abort();
    slugCheckController = null;
  }
}

function scheduleSlugCheck(immediate) {
  const slugInput = document.getElementById("customurl");
  if (!slugInput || !slugInput.dataset || slugInput.dataset.slugCheck !== "true") {
    setSlugStatus(null);
    return;
  }
  const slug = typeof slugInput.value === "string" ? slugInput.value.trim() : "";
  cancelSlugCheck();
  if (!slug) {
    setSlugStatus(null);
    return;
  }
  if (typeof fetch !== "function") return;
  const seq = ++slugCheckSeq;
  const domainEl = document.getElementById("domain");
  const domainVal = domainEl && typeof domainEl.value === "string" ? domainEl.value.trim() : "";

  const runCheck = async function () {
    setSlugStatus("checking", "Checking...");
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    slugCheckController = controller;
    try {
      const params = new URLSearchParams({ customurl: slug });
      if (domainVal) params.set("domain", domainVal);
      const res = await fetch("/api/links/check-slug?" + params.toString(), {
        headers: { Accept: "application/json" },
        ...(controller ? { signal: controller.signal } : {}),
      });
      if (seq !== slugCheckSeq) return;
      if (!res || !res.ok) {
        setSlugStatus(null);
        return;
      }
      const data = await res.json();
      if (seq !== slugCheckSeq) return;
      if (data && data.available) {
        setSlugStatus("available", "Available");
      } else if (data && data.reason === "reserved") {
        setSlugStatus("reserved", "Reserved");
      } else if (data && data.reason === "invalid") {
        setSlugStatus("invalid", "Invalid");
      } else if (data && data.reason === "taken") {
        setSlugStatus("taken", "Taken");
      } else {
        setSlugStatus(null);
      }
    } catch (_) {
      if (seq === slugCheckSeq) {
        setSlugStatus(null);
      }
    } finally {
      if (slugCheckController === controller) {
        slugCheckController = null;
      }
    }
  };

  if (immediate) {
    runCheck();
  } else {
    slugCheckTimer = setTimeout(runCheck, 280);
  }
}

document.body.addEventListener("resetShortenerForm", function () {
  document.getElementById("short-link-ready")?.focus();
  cancelSlugCheck();
  setSlugStatus(null);
  ["target", "customurl", "password", "expire_in", "max_clicks", "description"].forEach(function (id) {
    const el = document.getElementById(id);
    if (el) {
      el.value = "";
      if (id === "password" && el.type === "text") {
        el.type = "password";
      }
      if (el.setAttribute) el.setAttribute("aria-invalid", "false");
      if (el.removeAttribute) el.removeAttribute("aria-describedby");
    }
  });
  const pwSwitch = document.getElementById("password-enabled");
  if (pwSwitch) {
    pwSwitch.checked = false;
  }
  const form = document.getElementById("shortener-form");
  syncPasswordProtection(form || document, false);
  syncPasswordToggles(form || document);
  syncExpireMin();
  const domainEl = document.getElementById("domain");
  const labelVal = document.getElementById("customurl-label-value");
  if (domainEl && labelVal) {
    labelVal.textContent = domainEl.value + "/";
  }
});
document.body.addEventListener("closeAddDomainForm", function () {
  const showBtn = document.querySelector(".show-domain-form");
  if (showBtn) showBtn.classList.remove("hidden");
  const addDomainForm = document.getElementById("add-domain");
  if (addDomainForm) addDomainForm.remove();
});

// get url query params via native URLSearchParams
function getQueryParams() {
  return Object.fromEntries(new URLSearchParams(window.location.search));
}

function formatDateHour(selector) {
  const element = document.querySelector(selector);
  if (!element) return;
  const dateString = element.dataset.date;
  if (!dateString) return;
  const date = new Date(dateString);
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  element.textContent = hours + ":" + minutes;
}

// lazy-load qrcode.min.js only when user opens a QR code dialog (self-hosted, CSP 'self' safe)
const mainScriptVersion = (function () {
  const src = typeof document !== "undefined" && document.currentScript && typeof document.currentScript.src === "string"
    ? document.currentScript.src
    : "";
  const match = src.match(/[?&]v=([^&#]+)/);
  if (!match) return "";
  try {
    return decodeURIComponent(match[1]);
  } catch (_) {
    return match[1];
  }
})();
let qrLibPromise = null;
function loadQRCodeLib() {
  if (typeof QRCode !== "undefined") return Promise.resolve();
  if (qrLibPromise) return qrLibPromise;
  qrLibPromise = new Promise(function (resolve, reject) {
    const script = document.createElement("script");
    script.src = mainScriptVersion
      ? "/libs/qrcode.min.js?v=" + encodeURIComponent(mainScriptVersion)
      : "/libs/qrcode.min.js";
    script.onload = resolve;
    script.onerror = function () {
      qrLibPromise = null;
      reject(new Error("Failed to load QR code library"));
    };
    document.head.appendChild(script);
  });
  return qrLibPromise;
}

let qrRequestSeq = 0;

// draw crisp integer-scaled QR code with a centered dark D. brand logo
function drawQRBrandLogo(ctx, ox, oy, unit, darkColor, dotColor) {
  ctx.fillStyle = darkColor;
  ctx.fillRect(ox, oy, 2 * unit, 10 * unit);
  ctx.fillRect(ox + 2 * unit, oy, 4 * unit, 2 * unit);
  ctx.fillRect(ox + 2 * unit, oy + 8 * unit, 4 * unit, 2 * unit);
  ctx.fillRect(ox + 6 * unit, oy + 2 * unit, 2 * unit, 6 * unit);

  ctx.fillStyle = dotColor;
  ctx.fillRect(ox + 8 * unit, oy + 8 * unit, 2 * unit, 2 * unit);
}

function renderQRCodeWithLogo(qr, qrFrame, altText) {
  if (!qrFrame || typeof qrFrame.querySelector !== "function") return;
  const canvas = qrFrame.querySelector("canvas");
  const img = qrFrame.querySelector("img");
  if (img && altText) {
    img.alt = altText;
  }
  if (!canvas || typeof canvas.getContext !== "function") return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const qrDark = "#09090b";
  const qrLight = "#ffffff";
  const logoDot = "#8b5cf6";

  const model = qr && qr._oQRCode;
  if (model && typeof model.getModuleCount === "function" && typeof model.isDark === "function") {
    const moduleCount = model.getModuleCount();
    const quietZone = 2;
    const totalModules = moduleCount + quietZone * 2;
    const scale = Math.max(4, Math.floor(560 / totalModules));
    const size = totalModules * scale;

    // Odd module cutout centered on the odd QR matrix so no surrounding modules are clipped
    let cutoutModules = moduleCount <= 21 ? 3 : Math.floor(moduleCount * 0.28);
    if (cutoutModules % 2 === 0) cutoutModules -= 1;
    const cutoutStart = (moduleCount - cutoutModules) / 2;
    const cutoutEnd = cutoutStart + cutoutModules;

    canvas.width = size;
    canvas.height = size;

    ctx.fillStyle = qrLight;
    ctx.fillRect(0, 0, size, size);

    ctx.fillStyle = qrDark;
    for (let r = 0; r < moduleCount; r++) {
      for (let c = 0; c < moduleCount; c++) {
        if (r >= cutoutStart && r < cutoutEnd && c >= cutoutStart && c < cutoutEnd) continue;
        if (model.isDark(r, c)) {
          ctx.fillRect((c + quietZone) * scale, (r + quietZone) * scale, scale, scale);
        }
      }
    }

    const cutoutPx = cutoutModules * scale;
    const unit = Math.max(1, Math.floor(cutoutPx / 14));
    const glyphSize = unit * 10;
    const ox = Math.round((size - glyphSize) / 2);
    const oy = Math.round((size - glyphSize) / 2);
    drawQRBrandLogo(ctx, ox, oy, unit, qrDark, logoDot);
  } else {
    const size = Math.min(canvas.width || 0, canvas.height || 0);
    if (size <= 0) return;
    const cutoutPx = Math.round(size * 0.26);
    const cutoutPos = Math.round((size - cutoutPx) / 2);
    ctx.fillStyle = qrLight;
    ctx.fillRect(cutoutPos, cutoutPos, cutoutPx, cutoutPx);

    const unit = Math.max(1, Math.floor(cutoutPx / 14));
    const glyphSize = unit * 10;
    const ox = Math.round((size - glyphSize) / 2);
    const oy = Math.round((size - glyphSize) / 2);
    drawQRBrandLogo(ctx, ox, oy, unit, qrDark, logoDot);
  }

  if (img && typeof canvas.toDataURL === "function") {
    try {
      const dataUrl = canvas.toDataURL("image/png");
      if (dataUrl) {
        img.src = dataUrl;
        img.style.display = "block";
        canvas.style.display = "none";
      }
    } catch (_) {
      // Keep canvas visible if PNG export is unavailable
    }
  }
}

// show QR code in native modal dialog with header, link label, copy & close buttons
async function handleQRCode(element, id) {
  const dialog = document.getElementById(id);
  if (!dialog) return;
  const dialogContent = dialog.querySelector(".content-wrapper");
  if (!dialogContent) return;
  const seq = ++qrRequestSeq;
  openDialog(id, "qrcode");
  dialog.setAttribute("aria-label", "QR Code");
  dialog.removeAttribute("aria-labelledby");

  if (typeof QRCode === "undefined") {
    dialog.classList.add("is-loading");
  }

  try {
    await loadQRCodeLib();
  } catch (_) {
    if (seq !== qrRequestSeq || !dialog.open || !dialog.classList.contains("qrcode")) return;
    dialog.classList.remove("is-loading");
    const errContent = document.createElement("div");
    errContent.className = "content";
    const errP = document.createElement("p");
    errP.className = "error";
    errP.setAttribute("role", "alert");
    errP.textContent = "Could not load QR code generator.";
    const errButtons = document.createElement("div");
    errButtons.className = "buttons";
    const errCloseBtn = document.createElement("button");
    errCloseBtn.type = "button";
    errCloseBtn.dataset.action = "close-dialog";
    errCloseBtn.setAttribute("autofocus", "");
    errCloseBtn.textContent = "Close";
    errButtons.append(errCloseBtn);
    errContent.append(errP, errButtons);
    dialogContent.replaceChildren(errContent);
    if (typeof errCloseBtn.focus === "function") {
      errCloseBtn.focus();
    }
    return;
  }

  if (seq !== qrRequestSeq || !dialog.open || !dialog.classList.contains("qrcode")) return;
  dialog.classList.remove("is-loading");

  const targetUrl = element && element.dataset ? element.dataset.url || "" : "";
  const displayUrl = targetUrl.replace(/^https?:\/\//i, "");

  const content = document.createElement("div");
  content.className = "content";

  const header = document.createElement("div");
  header.className = "qr-header";

  const title = document.createElement("h1");
  title.id = "dialog-title";
  title.textContent = "QR Code";

  const headerCloseBtn = document.createElement("button");
  headerCloseBtn.type = "button";
  headerCloseBtn.className = "qr-close-icon";
  headerCloseBtn.dataset.action = "close-dialog";
  headerCloseBtn.setAttribute("aria-label", "Close QR code dialog");
  headerCloseBtn.innerHTML = '<svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';
  header.append(title, headerCloseBtn);

  const qrFrame = document.createElement("div");
  qrFrame.className = "qr-frame";

  const linkLabel = document.createElement("p");
  linkLabel.className = "qr-link-label";
  linkLabel.textContent = displayUrl || targetUrl;

  const buttons = document.createElement("div");
  buttons.className = "buttons";

  const copyBtn = document.createElement("button");
  copyBtn.type = "button";
  copyBtn.dataset.action = "copy-link";
  copyBtn.dataset.url = targetUrl;
  copyBtn.textContent = "Copy Link";

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "primary";
  closeBtn.dataset.action = "close-dialog";
  closeBtn.textContent = "Done";
  buttons.append(copyBtn, closeBtn);

  content.append(header, qrFrame, linkLabel, buttons);
  dialogContent.replaceChildren(content);
  dialog.setAttribute("aria-labelledby", "dialog-title");
  dialog.removeAttribute("aria-label");

  try {
    const qr = new QRCode(qrFrame, {
      text: targetUrl,
      width: 512,
      height: 512,
      colorDark: "#09090b",
      colorLight: "#ffffff",
      correctLevel: QRCode.CorrectLevel.H
    });
    renderQRCodeWithLogo(qr, qrFrame, "QR code for " + (displayUrl || targetUrl));
  } catch (_) {
    const qrErr = document.createElement("p");
    qrErr.className = "error";
    qrErr.setAttribute("role", "alert");
    qrErr.textContent = "Could not generate QR code for this link.";
    qrFrame.replaceChildren(qrErr);
  }

  if (typeof closeBtn.focus === "function") {
    closeBtn.focus();
  }
}

// copy the link to clipboard (with fallback for non-HTTPS contexts)
async function handleCopyLink(element) {
  const url = element && element.dataset ? element.dataset.url : null;
  if (!url) return false;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    try {
      await navigator.clipboard.writeText(url);
      return true;
    } catch (_) {
      // fall through to textarea copy fallback
    }
  }
  const previousFocus = document.activeElement;
  // Mount inside an open modal <dialog> when triggered from one so the element isn't inert
  const mountRoot = (element && element.closest && element.closest("dialog[open]")) || document.body;
  if (!mountRoot) return false;
  const textarea = document.createElement("textarea");
  textarea.value = url;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  textarea.style.pointerEvents = "none";
  mountRoot.appendChild(textarea);
  try {
    textarea.select();
    return !!document.execCommand("copy");
  } catch (_) {
    return false;
  } finally {
    if (textarea.parentNode) {
      textarea.parentNode.removeChild(textarea);
    }
    if (previousFocus && typeof previousFocus.focus === "function") {
      try {
        previousFocus.focus({ preventScroll: true });
      } catch (_) {
        previousFocus.focus();
      }
    }
  }
}

// copy the link and toggle copy button style + sleek toast notification
async function handleShortURLCopyLink(element) {
  const copied = await handleCopyLink(element);
  if (!copied) return;
  const customToast = element && element.dataset ? element.dataset.toastMessage : "";
  const isSensitive = Boolean(
    (element && element.dataset && element.dataset.sensitive === "true") ||
    (element && element.closest && element.closest("#apikey"))
  );
  const url = element && element.dataset ? element.dataset.url : "";
  const shortLabel = !isSensitive && url ? url.replace(/^https?:\/\//i, "") : "";
  const toastMessage = customToast || (shortLabel && shortLabel.length <= 48 ? "Copied " + shortLabel : "Copied to clipboard");
  showToast(toastMessage);
  const parent = element.parentNode;
  const container = element.closest ? (element.closest("#shorturl, #apikey, .short-link-wrapper, .short-link") || parent) : parent;
  const clipboard = (container && container.querySelector ? container.querySelector(".clipboard") : null)
    || (element.closest ? element.closest(".clipboard") : null);
  if (!clipboard || clipboard.classList.contains("copied")) return;
  clipboard.classList.add("copied");
  setTimeout(function () {
    clipboard.classList.remove("copied");
  }, 1400);
}

// native <dialog> management
function bumpDialogSeq(dialog) {
  if (!dialog) return "";
  if (!dialog.dataset) dialog.dataset = {};
  const nextSeq = String((parseInt(dialog.dataset.dialogSeq || "0", 10) || 0) + 1);
  dialog.dataset.dialogSeq = nextSeq;
  return nextSeq;
}

function clearDialogContent(dialog) {
  const wrapper = dialog && dialog.querySelector ? dialog.querySelector(".content-wrapper") : null;
  if (!wrapper) return;
  if (typeof wrapper.replaceChildren === "function") {
    wrapper.replaceChildren();
  } else {
    wrapper.textContent = "";
  }
}

function isDialogOpen(dialog) {
  return Boolean(dialog && (dialog.open || (dialog.classList && dialog.classList.contains("open"))));
}

function abortPendingDialogRequest(dialog) {
  if (!dialog) return;
  if (dialog.dataset && dialog.dataset.htmxPending === "1") {
    const abortTarget = dialog.__dyslinksPendingElt
      || (dialog.querySelector ? dialog.querySelector(".content-wrapper") : null);
    const pendingXhr = dialog.__dyslinksPendingXhr;
    if (typeof htmx !== "undefined" && htmx.trigger) {
      if (abortTarget) {
        htmx.trigger(abortTarget, "htmx:abort");
      }
      if (dialog !== abortTarget) {
        htmx.trigger(dialog, "htmx:abort");
      }
    }
    if (pendingXhr && typeof pendingXhr.abort === "function" && pendingXhr.readyState !== 0 && pendingXhr.readyState !== 4) {
      pendingXhr.abort();
    }
  }
  dialog.__dyslinksPendingElt = null;
  dialog.__dyslinksPendingXhr = null;
}

function cleanupDialog(dialog) {
  if (!dialog) return;
  abortPendingDialogRequest(dialog);
  bumpDialogSeq(dialog);
  if (dialog.dataset) {
    delete dialog.dataset.htmxPending;
  }
  if ("returnValue" in dialog) {
    dialog.returnValue = "";
  }
  Array.from(dialog.classList).forEach(function (cls) {
    if (cls !== "dialog") dialog.classList.remove(cls);
  });
  dialog.classList.add("dialog");
  if (dialog.removeAttribute) {
    dialog.removeAttribute("aria-labelledby");
    dialog.removeAttribute("aria-label");
  }
  clearDialogContent(dialog);
}

let hideActiveTooltip = function () {};

function openDialog(id, name) {
  const dialog = document.getElementById(id);
  if (!dialog) return;
  hideActiveTooltip();
  abortPendingDialogRequest(dialog);
  clearDialogContent(dialog);
  bumpDialogSeq(dialog);
  dialog.setAttribute("aria-label", "Loading");
  if (name) {
    dialog.classList.add(name);
  }
  if (typeof dialog.showModal === "function") {
    if (!dialog.open) {
      dialog.showModal();
    }
  } else {
    dialog.classList.add("open");
  }
}

function closeDialog(targetDialog) {
  const dialog = targetDialog
    || document.querySelector("dialog.dialog[open]")
    || document.querySelector(".dialog.open")
    || document.querySelector(".dialog");
  if (!dialog) return;
  if (typeof dialog.close === "function" && dialog.open) {
    dialog.close();
  } else {
    cleanupDialog(dialog);
  }
}

function renderDialogError(dialog, message) {
  if (!dialog || !isDialogOpen(dialog)) return;
  const wrapper = dialog.querySelector ? dialog.querySelector(".content-wrapper") : null;
  if (!wrapper || typeof document.createElement !== "function") return;
  const content = document.createElement("div");
  content.className = "content";
  const heading = document.createElement("h1");
  heading.id = "dialog-title";
  heading.className = "visually-hidden";
  heading.textContent = "Notice";
  const alertP = document.createElement("p");
  alertP.className = "error";
  alertP.setAttribute("role", "alert");
  alertP.textContent = message;
  const buttons = document.createElement("div");
  buttons.className = "buttons";
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.dataset.action = "close-dialog";
  closeBtn.setAttribute("autofocus", "");
  closeBtn.textContent = "Close";
  buttons.append(closeBtn);
  content.append(heading, alertP, buttons);
  wrapper.replaceChildren(content);
  if (dialog.setAttribute) {
    dialog.setAttribute("aria-labelledby", "dialog-title");
    dialog.removeAttribute("aria-label");
  }
  if (typeof closeBtn.focus === "function") {
    closeBtn.focus();
  }
}

// Clean up dialog state whenever native dialog closes (Esc, closedby="any", or .close())
document.addEventListener("close", function (event) {
  const target = event.target;
  if (target && target.tagName === "DIALOG" && target.classList && target.classList.contains("dialog")) {
    cleanupDialog(target);
  }
}, true);

// Fallback for browsers without native <dialog closedby="any"> (e.g. Safari)
// Uses pointerdown + pointerup bounding-rect check so text-selection drags onto the backdrop do not dismiss
if (typeof HTMLDialogElement !== "undefined" && !("closedBy" in HTMLDialogElement.prototype)) {
  let pressedOutsideDialog = null;

  function isOutsideDialog(evt, dialog) {
    const r = dialog.getBoundingClientRect();
    return evt.clientX < r.left || evt.clientX > r.right || evt.clientY < r.top || evt.clientY > r.bottom;
  }

  document.addEventListener("pointerdown", function (evt) {
    const target = evt.target;
    if (target && target.tagName === "DIALOG" && target.open && target.getAttribute("closedby") === "any") {
      pressedOutsideDialog = isOutsideDialog(evt, target) ? target : null;
    } else {
      pressedOutsideDialog = null;
    }
  });

  document.addEventListener("pointerup", function (evt) {
    if (pressedOutsideDialog && evt.target === pressedOutsideDialog && pressedOutsideDialog.open && isOutsideDialog(evt, pressedOutsideDialog)) {
      pressedOutsideDialog.close();
    }
    pressedOutsideDialog = null;
  });
}

// Accessible [popover="hint"] tooltip controller (WCAG 1.4.13: dismissible, hoverable, persistent + keyboard focus)
(function initTooltips() {
  if (typeof document.getElementById !== "function") return;
  const tooltip = document.getElementById("app-tooltip");
  if (!tooltip) return;

  const supportsAnchor = typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports("position-area: block-start");
  const supportsPopover = typeof HTMLElement !== "undefined" && Object.hasOwn(HTMLElement.prototype, "popover");

  // Graceful fallback when popover="hint" is unsupported (defaults to manual; ensure Escape dismisses)
  let activeTrigger = null;
  let hideTimer = null;

  function getTriggerAccessibleName(el) {
    const ariaLabel = el.getAttribute("aria-label");
    if (ariaLabel) return ariaLabel.trim();
    return (el.textContent || "").trim();
  }

  function positionFallback(trigger) {
    const rect = trigger.getBoundingClientRect();
    const ttRect = tooltip.getBoundingClientRect();
    const pad = 8;
    const halfW = (ttRect.width || 60) / 2;
    const centerX = rect.left + rect.width / 2;
    const left = Math.min(Math.max(centerX - halfW, pad), window.innerWidth - (ttRect.width || 120) - pad);
    let top = rect.top - (ttRect.height || 28) - 8;
    if (top < pad) {
      top = rect.bottom + 8;
    }
    tooltip.style.right = "auto";
    tooltip.style.bottom = "auto";
    tooltip.style.left = left + "px";
    tooltip.style.top = top + "px";
  }

  function showTooltip(trigger) {
    const text = trigger && trigger.getAttribute ? trigger.getAttribute("data-tooltip") : null;
    if (!text) return;

    clearTimeout(hideTimer);

    if (activeTrigger && activeTrigger !== trigger) {
      if (supportsAnchor) activeTrigger.style.removeProperty("anchor-name");
      if (activeTrigger.getAttribute("aria-describedby") === "app-tooltip") {
        activeTrigger.removeAttribute("aria-describedby");
      }
    }

    activeTrigger = trigger;
    tooltip.textContent = text;

    // Only wire aria-describedby when tooltip adds information beyond the trigger's accessible name
    const name = getTriggerAccessibleName(trigger);
    if (name.toLowerCase() !== text.trim().toLowerCase() && !trigger.hasAttribute("aria-describedby")) {
      trigger.setAttribute("aria-describedby", "app-tooltip");
    }

    if (supportsAnchor) {
      trigger.style.setProperty("anchor-name", "--active-tooltip-anchor");
    }

    if (supportsPopover && typeof tooltip.showPopover === "function") {
      try {
        if (!tooltip.matches(":popover-open")) {
          tooltip.showPopover();
        }
      } catch (_) {
        tooltip.classList.add("visible");
      }
    } else {
      tooltip.classList.add("visible");
    }

    if (!supportsAnchor) {
      positionFallback(trigger);
    }
  }

  function hideTooltip(immediate) {
    clearTimeout(hideTimer);
    const doHide = function () {
      if (activeTrigger) {
        if (supportsAnchor) activeTrigger.style.removeProperty("anchor-name");
        if (activeTrigger.getAttribute("aria-describedby") === "app-tooltip") {
          activeTrigger.removeAttribute("aria-describedby");
        }
        activeTrigger = null;
      }
      if (supportsPopover && typeof tooltip.hidePopover === "function") {
        try {
          if (tooltip.matches(":popover-open")) {
            tooltip.hidePopover();
          }
        } catch (_) {
          // ignore
        }
      }
      tooltip.classList.remove("visible");
    };
    if (immediate) {
      doHide();
    } else {
      hideTimer = setTimeout(doHide, 120);
    }
  }

  document.addEventListener("pointerover", function (evt) {
    if (evt.pointerType === "touch") return;
    if (evt.target === tooltip || (evt.target && evt.target.closest && evt.target.closest("#app-tooltip"))) {
      clearTimeout(hideTimer);
      return;
    }
    const trigger = evt.target && evt.target.closest ? evt.target.closest("[data-tooltip]") : null;
    if (trigger) {
      showTooltip(trigger);
    }
  });

  document.addEventListener("pointerout", function (evt) {
    if (evt.pointerType === "touch") return;
    if (!activeTrigger) return;
    const related = evt.relatedTarget;
    if (related && (related === tooltip || related === activeTrigger || (related.closest && (related.closest("#app-tooltip") || related.closest("[data-tooltip]") === activeTrigger)))) {
      return;
    }
    hideTooltip(false);
  });

  document.addEventListener("focusin", function (evt) {
    const trigger = evt.target && evt.target.closest ? evt.target.closest("[data-tooltip]") : null;
    if (trigger) {
      showTooltip(trigger);
    }
  });

  document.addEventListener("focusout", function () {
    hideTooltip(true);
  });

  document.addEventListener("keydown", function (evt) {
    if (evt.key === "Escape" && activeTrigger) {
      hideTooltip(true);
    }
  });

  hideActiveTooltip = function () {
    hideTooltip(true);
  };

  document.addEventListener("htmx:beforeRequest", function () {
    hideTooltip(true);
  });

  document.addEventListener("htmx:beforeSwap", function () {
    hideTooltip(true);
  });

  document.addEventListener("htmx:afterSwap", function () {
    hideTooltip(true);
  });

  window.addEventListener("dyslinks:themechange", function () {
    if (activeTrigger && activeTrigger.matches && activeTrigger.matches(".theme-toggle")) {
      const updatedText = activeTrigger.getAttribute("data-tooltip");
      if (updatedText) {
        tooltip.textContent = updatedText;
        const name = getTriggerAccessibleName(activeTrigger);
        if (name.toLowerCase() === updatedText.trim().toLowerCase() && activeTrigger.getAttribute("aria-describedby") === "app-tooltip") {
          activeTrigger.removeAttribute("aria-describedby");
        }
      }
    }
  });

  window.addEventListener("scroll", function () {
    if (activeTrigger) hideTooltip(true);
  }, { passive: true, capture: true });
})();

// handle navigation in the table of links
function getLimitButtons() {
  return Array.from(document.querySelectorAll(".table-card .nav .limit button"));
}

function setLimitButtonState(button, isActive) {
  if (button.setAttribute) {
    button.setAttribute("aria-pressed", isActive ? "true" : "false");
  }
  if (button.classList) {
    button.classList.toggle("active", isActive);
  }
}

function setLinksLimit(event) {
  const buttons = getLimitButtons();
  const limitInput = document.querySelector("#limit");
  if (!limitInput || !buttons || !buttons.length) return;
  const button =
    (event && event.currentTarget && event.currentTarget.nodeType === 1 ? event.currentTarget : null) ||
    (event && event.target && event.target.closest ? event.target.closest("button") : null) ||
    (event && event.target);
  if (!button || typeof button.textContent !== "string") return;
  const nextLimit = button.textContent.trim();
  if (!nextLimit || String(limitInput.value).trim() === nextLimit) return;
  limitInput.value = nextLimit;
  const skipInput = document.querySelector("#skip");
  if (skipInput) skipInput.value = 0;
  buttons.forEach(function (b) {
    setLimitButtonState(b, b.textContent.trim() === nextLimit);
  });
  updateLinksNav();
  htmx.trigger("body", "reloadMainTable");
}

function setLinksSkip(event, action) {
  const limitElm = document.querySelector("#limit");
  const totalElm = document.querySelector("#total");
  const skipElm = document.querySelector("#skip");
  if (!limitElm || !totalElm || !skipElm) return;
  const skip = parseInt(skipElm.value, 10) || 0;
  const limit = parseInt(limitElm.value, 10) || 10;
  const total = parseInt(totalElm.value, 10) || 0;
  if (action === "next" && skip + limit >= total) return;
  if (action === "prev" && skip <= 0) return;
  const nextSkip = action === "next" ? skip + limit : Math.max(skip - limit, 0);
  if (nextSkip === skip) return;
  skipElm.value = nextSkip;
  document.querySelectorAll(".pagination .next").forEach(function (elm) {
    elm.disabled = total <= nextSkip + limit;
  });
  document.querySelectorAll(".pagination .prev").forEach(function (elm) {
    elm.disabled = nextSkip <= 0;
  });
  htmx.trigger("body", "reloadMainTable");
}

function syncPaginationFooter(total, skip, limit, hasTotalValue) {
  const badge = document.getElementById("links-total-badge");
  if (badge) {
    if (hasTotalValue) {
      badge.textContent = total.toLocaleString();
      if (badge.classList) badge.classList.remove("hidden");
    } else if (badge.classList) {
      badge.classList.add("hidden");
    }
  }

  const shouldShowFooter = hasTotalValue && total > 0 && (total > 10 || skip > 0 || total > limit);
  document.querySelectorAll(".table-footer").forEach(function (footer) {
    if (footer && footer.classList) {
      footer.classList.toggle("hidden", !shouldShowFooter);
    }
  });

  const infoEl = document.getElementById("pagination-info");
  if (infoEl) {
    if (total > 0) {
      const start = Math.min(skip + 1, total);
      const end = Math.min(skip + limit, total);
      infoEl.textContent = "Showing " + start + "\u2013" + end + " of " + total.toLocaleString();
    } else {
      infoEl.textContent = "";
    }
  }
}

function updateLinksNav() {
  const totalElm = document.querySelector("#total");
  const skipElm = document.querySelector("#skip");
  const limitElm = document.querySelector("#limit");
  if (!totalElm || !skipElm || !limitElm) return;
  const rawTotal = typeof totalElm.value === "string" ? totalElm.value.trim() : String(totalElm.value ?? "");
  const hasTotalValue = rawTotal !== "" && !Number.isNaN(parseInt(rawTotal, 10));
  const parsedTotal = parseInt(rawTotal, 10);
  const parsedSkip = parseInt(skipElm.value, 10);
  const parsedLimit = parseInt(limitElm.value, 10);
  const total = Number.isNaN(parsedTotal) ? 0 : parsedTotal;
  let skip = Number.isNaN(parsedSkip) ? 0 : Math.max(parsedSkip, 0);
  const limit = Number.isNaN(parsedLimit) || parsedLimit <= 0 ? 10 : parsedLimit;

  const limitButtons = getLimitButtons();

  if (total > 0 && skip >= total) {
    skip = Math.max(0, Math.floor((total - 1) / limit) * limit);
    skipElm.value = skip;
    document.querySelectorAll(".pagination .next").forEach(function (elm) {
      elm.disabled = total <= skip + limit;
    });
    document.querySelectorAll(".pagination .prev").forEach(function (elm) {
      elm.disabled = skip <= 0;
    });
    limitButtons.forEach(function (b) {
      setLimitButtonState(b, b.textContent.trim() === String(limit));
    });
    syncPaginationFooter(total, skip, limit, hasTotalValue);
    htmx.trigger("body", "reloadMainTable");
    return;
  }

  if (total === 0 && skip > 0) {
    skip = 0;
    skipElm.value = 0;
  }

  document.querySelectorAll(".pagination .next").forEach(function (elm) {
    elm.disabled = total <= skip + limit;
  });
  document.querySelectorAll(".pagination .prev").forEach(function (elm) {
    elm.disabled = skip <= 0;
  });
  limitButtons.forEach(function (b) {
    setLimitButtonState(b, b.textContent.trim() === String(limit));
  });
  syncPaginationFooter(total, skip, limit, hasTotalValue);
}

function resetTableNav() {
  const totalElm = document.querySelector("#total");
  const skipElm = document.querySelector("#skip");
  const limitElm = document.querySelector("#limit");
  if (!totalElm || !skipElm || !limitElm) return;
  skipElm.value = 0;
  const rawTotal = typeof totalElm.value === "string" ? totalElm.value.trim() : String(totalElm.value ?? "");
  const hasTotalValue = rawTotal !== "" && !Number.isNaN(parseInt(rawTotal, 10));
  const parsedTotal = parseInt(rawTotal, 10);
  const parsedLimit = parseInt(limitElm.value, 10);
  const total = Number.isNaN(parsedTotal) ? 0 : parsedTotal;
  const limit = Number.isNaN(parsedLimit) || parsedLimit <= 0 ? 10 : parsedLimit;
  document.querySelectorAll(".pagination .next").forEach(function (elm) {
    elm.disabled = total <= limit;
  });
  document.querySelectorAll(".pagination .prev").forEach(function (elm) {
    elm.disabled = true;
  });
  syncPaginationFooter(total, 0, limit, hasTotalValue);
}

// Move focus without issuing a request until the user presses Enter or Space.
document.addEventListener("keydown", function (event) {
  const tab = event && event.target;
  if (!tab || tab.getAttribute?.("role") !== "tab" || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const nav = tab.closest ? tab.closest("nav") : null;
  if (!nav) return;
  const tabs = Array.from(nav.children);
  const index = tabs.indexOf(tab);
  if (index === -1 || !tabs.length) return;
  let next;
  switch (event.key) {
    case "ArrowLeft": next = (index + tabs.length - 1) % tabs.length; break;
    case "ArrowRight": next = (index + 1) % tabs.length; break;
    case "Home": next = 0; break;
    case "End": next = tabs.length - 1; break;
    default: return;
  }
  event.preventDefault();
  tabs[next]?.focus();
});

function setTab(event, targetId) {
  const target = targetId
    ? document.getElementById(targetId)
    : (
        (event && event.currentTarget && event.currentTarget.nodeType === 1 ? event.currentTarget : null) ||
        (event && event.target && event.target.closest ? event.target.closest("[role='tab'], a, button") : null) ||
        (event && event.target)
      );
  const nav = target && target.closest ? target.closest("nav") : null;
  if (!nav) return;
  const previousActive = Array.from(nav.children).find(function (tab) {
    return tab.classList && tab.classList.contains("active");
  });
  if (nav.dataset && previousActive && previousActive !== target && previousActive.id) {
    nav.dataset.prevActiveTabId = previousActive.id;
  }
  Array.from(nav.children).forEach(function (tab) {
    tab.tabIndex = -1;
    tab.classList.remove("active");
    if (tab.setAttribute) tab.setAttribute("aria-selected", "false");
  });
  target.tabIndex = 0;
  target.classList.add("active");
  if (target.setAttribute) target.setAttribute("aria-selected", "true");
}

function restorePreviousTab(tableCard) {
  if (!tableCard || !tableCard.querySelector) return;
  const nav = tableCard.querySelector('.category-tab nav[role="tablist"]');
  const prevId = nav && nav.dataset ? nav.dataset.prevActiveTabId : "";
  if (!prevId) return;
  delete nav.dataset.prevActiveTabId;
  setTab(null, prevId);
}

// search clear (visibility of clear button is handled in CSS via :has(input:placeholder-shown))
function clearSearchInput(event) {
  event.preventDefault();
  const button = event.target && event.target.closest ? event.target.closest("button") : null;
  const input = button && button.parentElement ? button.parentElement.querySelector("input") : null;
  if (!input) return;
  input.value = "";
  if (input["htmx-internal-data"]) {
    input["htmx-internal-data"].lastValue = "";
  }
  if (typeof input.focus === "function") input.focus();
  resetTableNav();
  clearLinkSelection();
  htmx.trigger("body", "reloadMainTable");
}

// bulk selection & domain filtering for user links table
const selectedLinkIds = new Set();
let selectAllMatching = false;

function getVisibleLinkCheckboxes() {
  return Array.from(document.querySelectorAll("input.link-select-checkbox"));
}

function getActiveLinkFilters() {
  const domainEl = document.getElementById("filter-domain");
  const searchEl = document.getElementById("search");
  return {
    domain: domainEl && typeof domainEl.value === "string" ? domainEl.value.trim() : "",
    search: searchEl && typeof searchEl.value === "string" ? searchEl.value.trim() : "",
  };
}

function getLinksTotal() {
  const totalElm = document.querySelector("#total");
  const parsed = totalElm ? parseInt(totalElm.value, 10) : 0;
  return Number.isNaN(parsed) || parsed < 0 ? 0 : parsed;
}

function syncSelectAllCheckbox(visibleCount, checkedVisibleCount, allVisibleSelected) {
  const selectAllCheckbox = document.getElementById("select-all-links-checkbox");
  const mobileSelectAllCheckbox = document.getElementById("mobile-select-all-links-checkbox");
  [selectAllCheckbox, mobileSelectAllCheckbox].forEach(function (cb) {
    if (!cb) return;
    cb.disabled = visibleCount === 0;
    cb.checked = allVisibleSelected;
    cb.indeterminate = !allVisibleSelected && checkedVisibleCount > 0;
  });
}

function syncLinkSelectionUI() {
  const selectAllCheckbox = document.getElementById("select-all-links-checkbox");
  const mobileSelectAllCheckbox = document.getElementById("mobile-select-all-links-checkbox");
  const bulkActionBar = document.getElementById("bulk-action-bar");
  const bulkSelectedCount = document.getElementById("bulk-selected-count");
  const bulkDeleteBtn = document.getElementById("bulk-delete-links-btn");
  if (!selectAllCheckbox && !mobileSelectAllCheckbox && !bulkDeleteBtn && !bulkActionBar) return;

  const checkboxes = getVisibleLinkCheckboxes();
  const total = getLinksTotal();
  if (total === 0 || checkboxes.length === 0) {
    selectAllMatching = false;
  }

  let checkedVisibleCount = 0;
  checkboxes.forEach(function (cb) {
    const isChecked = selectAllMatching || selectedLinkIds.has(cb.value);
    cb.checked = isChecked;
    if (isChecked) checkedVisibleCount++;
    const row = cb.closest ? cb.closest("tr") : null;
    if (row && row.classList) {
      row.classList.toggle("selected", isChecked);
    }
  });

  const visibleCount = checkboxes.length;
  const allVisibleSelected = visibleCount > 0 && checkedVisibleCount === visibleCount;
  const selectedCount = selectAllMatching ? total : selectedLinkIds.size;

  syncSelectAllCheckbox(visibleCount, checkedVisibleCount, allVisibleSelected);

  if (bulkActionBar && bulkActionBar.classList) {
    bulkActionBar.classList.toggle("hidden", selectedCount === 0);
  }

  if (bulkSelectedCount) {
    bulkSelectedCount.textContent = selectedCount + " selected";
  }

  if (bulkDeleteBtn) {
    if (bulkDeleteBtn.classList) {
      bulkDeleteBtn.classList.toggle("hidden", selectedCount === 0);
    }
    bulkDeleteBtn.disabled = selectedCount === 0;
    const label = bulkDeleteBtn.querySelector ? bulkDeleteBtn.querySelector(".bulk-delete-label") : null;
    if (label) {
      label.textContent = bulkSelectedCount
        ? "Delete selected"
        : (selectedCount > 0 ? "Delete (" + selectedCount + ")" : "Delete selected");
    }
  }

  const banner = document.getElementById("bulk-select-banner");
  const bannerText = document.getElementById("bulk-select-banner-text");
  const bannerAction = document.getElementById("bulk-select-banner-action");
  if (banner && bannerText && bannerAction) {
    const showBanner = visibleCount > 0 && total > visibleCount && (allVisibleSelected || selectAllMatching);
    if (banner.classList) {
      banner.classList.toggle("hidden", !showBanner);
    }
    if (showBanner) {
      const filters = getActiveLinkFilters();
      let suffix = "";
      if (filters.domain && filters.search) {
        suffix = ' in ' + filters.domain + ' matching "' + filters.search + '"';
      } else if (filters.domain) {
        suffix = " in " + filters.domain;
      } else if (filters.search) {
        suffix = ' matching "' + filters.search + '"';
      }

      if (selectAllMatching) {
        bannerText.textContent = "All " + total + " links" + suffix + " are selected.";
        bannerAction.textContent = "Clear selection";
        bannerAction.dataset.action = "clear-link-selection";
      } else {
        bannerText.textContent = "All " + visibleCount + " links on this page are selected.";
        bannerAction.textContent = "Select all " + total + " links" + suffix;
        bannerAction.dataset.action = "select-all-matching";
      }
    }
  }
}

function clearLinkSelection() {
  selectedLinkIds.clear();
  selectAllMatching = false;
  syncLinkSelectionUI();
}

function toggleSelectLink(checkbox) {
  if (!checkbox || !checkbox.value) return;
  if (selectAllMatching) {
    selectAllMatching = false;
    selectedLinkIds.clear();
    getVisibleLinkCheckboxes().forEach(function (cb) {
      if (cb.checked && cb.value) {
        selectedLinkIds.add(cb.value);
      }
    });
  } else if (checkbox.checked) {
    selectedLinkIds.add(checkbox.value);
  } else {
    selectedLinkIds.delete(checkbox.value);
  }
  syncLinkSelectionUI();
}

function toggleSelectAllLinks(forceChecked) {
  const checkboxes = getVisibleLinkCheckboxes();
  if (!checkboxes.length) return;
  const shouldSelect = typeof forceChecked === "boolean"
    ? forceChecked
    : !(selectAllMatching || checkboxes.every(function (cb) { return selectedLinkIds.has(cb.value); }));

  if (shouldSelect) {
    checkboxes.forEach(function (cb) {
      if (cb.value) selectedLinkIds.add(cb.value);
    });
  } else {
    selectAllMatching = false;
    checkboxes.forEach(function (cb) {
      if (cb.value) selectedLinkIds.delete(cb.value);
    });
  }
  syncLinkSelectionUI();
}

function selectAllMatchingLinks() {
  if (getLinksTotal() <= 0) return;
  selectAllMatching = true;
  getVisibleLinkCheckboxes().forEach(function (cb) {
    if (cb.value) selectedLinkIds.add(cb.value);
  });
  syncLinkSelectionUI();
}

function openBulkDeleteDialog(button) {
  const total = getLinksTotal();
  const count = selectAllMatching ? total : selectedLinkIds.size;
  if (count <= 0) return;

  const filters = getActiveLinkFilters();
  const values = selectAllMatching
    ? { all: "true", domain: filters.domain, search: filters.search }
    : { ids: Array.from(selectedLinkIds) };

  openDialog("link-dialog");
  htmx.ajax("POST", "/confirm-links-delete", {
    target: "#link-dialog .content-wrapper",
    source: button,
    values: values,
  });
}

document.body.addEventListener("clearLinkSelection", function () {
  clearLinkSelection();
});

document.body.addEventListener("linkDeleted", function (evt) {
  const id = evt && evt.detail ? evt.detail.value : null;
  if (id) {
    selectedLinkIds.delete(id);
    syncLinkSelectionUI();
  }
});

// Sync native <details id="advanced-options-details"> state into hidden show_advanced input
document.addEventListener("toggle", function (evt) {
  const target = evt.target;
  if (target && target.id === "advanced-options-details") {
    const hiddenInput = document.getElementById("show-advanced-input");
    if (hiddenInput) {
      hiddenInput.value = target.open ? "1" : "";
    }
    if (target.open) {
      syncExpireMin();
    }
  }
}, true);

// Sync accessible title & autofocus when HTMX swaps content into an open <dialog>
function syncDialogContent(root, skipAutofocus) {
  const dialog = root && root.closest ? root.closest("dialog.dialog") : null;
  if (!dialog) return;
  const heading = dialog.querySelector("#dialog-title, h1, h2");
  if (heading) {
    if (!heading.id) heading.id = "dialog-title";
    dialog.setAttribute("aria-labelledby", heading.id);
    dialog.removeAttribute("aria-label");
  }
  if (!skipAutofocus) {
    const focusTarget = dialog.querySelector("[autofocus]");
    if (focusTarget && typeof focusTarget.focus === "function") {
      focusTarget.focus();
    }
  }
}

const VIEWS_COL_TABLE_SELECTOR = "table.data-table--links, table.data-table--admin-links";
const observedViewsContainers = new Set();
let viewsResizeObserver = null;
let viewsResizePending = false;

function pruneDetachedViewsObservers() {
  if (!viewsResizeObserver) return;
  for (const el of observedViewsContainers) {
    if (el && el.isConnected === false) {
      try {
        if (typeof viewsResizeObserver.unobserve === "function") {
          viewsResizeObserver.unobserve(el);
        }
      } catch {}
      observedViewsContainers.delete(el);
    }
  }
}

function getElementStyle(el) {
  if (!el || typeof window === "undefined" || typeof window.getComputedStyle !== "function") {
    return null;
  }
  try {
    return window.getComputedStyle(el);
  } catch {
    return null;
  }
}

function getElementInlineWidth(el) {
  if (!el) return 0;
  if (typeof el.getBoundingClientRect === "function") {
    const rect = el.getBoundingClientRect();
    if (rect && Number.isFinite(rect.width) && rect.width > 0) return rect.width;
  }
  return Number(el.offsetWidth) || 0;
}

function observeViewsTableContainer(table) {
  if (!table || typeof ResizeObserver !== "function") return;
  pruneDetachedViewsObservers();
  const container = table.closest ? table.closest(".table-scroll") : null;
  const target = container || table;
  if (observedViewsContainers.has(target)) return;
  if (!viewsResizeObserver) {
    viewsResizeObserver = new ResizeObserver(function () {
      if (viewsResizePending) return;
      viewsResizePending = true;
      const schedule = typeof requestAnimationFrame === "function"
        ? requestAnimationFrame
        : function (fn) { return setTimeout(fn, 0); };
      schedule(function () {
        viewsResizePending = false;
        pruneDetachedViewsObservers();
        syncViewsColumnWidths(document);
      });
    });
  }
  try {
    viewsResizeObserver.observe(target);
    observedViewsContainers.add(target);
  } catch {}
}

function syncViewsColumnWidth(table) {
  if (!table || !table.style || typeof table.style.setProperty !== "function") return;
  observeViewsTableContainer(table);

  const thead = table.querySelector ? table.querySelector("thead") : null;
  const theadStyle = getElementStyle(thead);
  if (theadStyle && theadStyle.display === "none") {
    if (typeof table.style.removeProperty === "function") {
      table.style.removeProperty("--views-col-size");
    }
    return;
  }

  const tableWidth = getElementInlineWidth(table) || Number(table.clientWidth) || 0;
  if (tableWidth <= 0) return;

  const rootStyle = getElementStyle(document.documentElement);
  const rootFontSize = (rootStyle && parseFloat(rootStyle.fontSize)) || 16;
  const minColWidth = Math.ceil(6.75 * rootFontSize);

  const cells = table.querySelectorAll ? Array.from(table.querySelectorAll("tbody td.views")) : [];
  if (!cells.length) {
    if (typeof table.style.removeProperty === "function") {
      table.style.removeProperty("--views-col-size");
    }
    return;
  }

  let maxRequired = minColWidth;
  for (let i = 0; i < cells.length; i += 1) {
    const td = cells[i];
    const tdStyle = getElementStyle(td);
    const padX = tdStyle
      ? (parseFloat(tdStyle.paddingLeft) || 0) + (parseFloat(tdStyle.paddingRight) || 0)
      : (1.5 * rootFontSize);

    let contentWidth = 0;
    const badge = td.querySelector ? td.querySelector(".views-badge") : null;
    if (badge) {
      const badgeWidth = getElementInlineWidth(badge);
      const label = badge.querySelector ? badge.querySelector("span") : null;
      const hiddenOverflow = label
        ? Math.max(0, (Number(label.scrollWidth) || 0) - (Number(label.clientWidth) || 0))
        : 0;
      contentWidth = Math.max(contentWidth, badgeWidth + hiddenOverflow);
    }

    const desc = td.querySelector ? td.querySelector(".description") : null;
    if (desc) {
      const descWidth = Math.max(getElementInlineWidth(desc), Number(desc.scrollWidth) || 0);
      contentWidth = Math.max(contentWidth, descWidth);
    }

    if (contentWidth > 0) {
      // +4px safety buffer absorbs subpixel font rounding across display DPR scales
      const required = Math.ceil(contentWidth + padX + 4);
      if (required > maxRequired) maxRequired = required;
    }
  }

  // Protect the flexible Original URL column from collapsing on narrower containers
  let otherFixedWidth = 0;
  const headers = thead && thead.querySelectorAll ? Array.from(thead.querySelectorAll("th")) : [];
  for (let i = 0; i < headers.length; i += 1) {
    const th = headers[i];
    if (th.classList && (th.classList.contains("views") || th.classList.contains("original-url"))) {
      continue;
    }
    otherFixedWidth += getElementInlineWidth(th);
  }

  const minOriginalUrlWidth = Math.min(10 * rootFontSize, Math.max(6.5 * rootFontSize, tableWidth * 0.14));
  const maxColWidth = otherFixedWidth > 0
    ? Math.max(minColWidth, Math.floor(tableWidth - otherFixedWidth - minOriginalUrlWidth))
    : Math.max(minColWidth, Math.floor(tableWidth * 0.32));

  const targetWidth = Math.max(minColWidth, Math.min(maxRequired, maxColWidth));
  if (targetWidth <= minColWidth) {
    if (typeof table.style.removeProperty === "function") {
      table.style.removeProperty("--views-col-size");
    }
    return;
  }

  const nextValue = targetWidth + "px";
  const currentValue = typeof table.style.getPropertyValue === "function"
    ? table.style.getPropertyValue("--views-col-size").trim()
    : "";
  if (currentValue !== nextValue) {
    table.style.setProperty("--views-col-size", nextValue);
  }
}

function syncViewsColumnWidths(root) {
  const scope = root || document;
  const tables = [];
  if (scope && typeof scope.matches === "function" && scope.matches(VIEWS_COL_TABLE_SELECTOR)) {
    tables.push(scope);
  } else if (scope && typeof scope.closest === "function") {
    const ancestorTable = scope.closest(VIEWS_COL_TABLE_SELECTOR);
    if (ancestorTable) tables.push(ancestorTable);
  }
  if (!tables.length && scope && typeof scope.querySelectorAll === "function") {
    const found = scope.querySelectorAll(VIEWS_COL_TABLE_SELECTOR);
    if (found && found.length) {
      for (let i = 0; i < found.length; i += 1) {
        tables.push(found[i]);
      }
    }
  }
  for (let i = 0; i < tables.length; i += 1) {
    syncViewsColumnWidth(tables[i]);
  }
}

updateLinksNav();
syncLinkSelectionUI();
syncPasswordProtection(document, false);
syncExpireMin();
scheduleRedirects(document);
syncViewsColumnWidths(document);

if (document.fonts && document.fonts.ready && typeof document.fonts.ready.then === "function") {
  document.fonts.ready.then(function () {
    syncViewsColumnWidths(document);
  });
}

document.body.addEventListener("htmx:load", function (evt) {
  scheduleRedirects(evt.detail && evt.detail.elt ? evt.detail.elt : document);
});

document.body.addEventListener("htmx:afterSwap", function (evt) {
  const swapped = evt && evt.target ? evt.target : document;
  if (swapped.classList?.contains("table-card") && document.activeElement === document.body) {
    swapped.querySelector('[role="tab"][aria-selected="true"]')?.focus();
  }
  syncPasswordProtection(swapped, false);
  syncPasswordToggles(swapped);
  syncPreservedFieldAria(swapped);
  const customUrlField = document.getElementById("customurl-label");
  if (customUrlField && customUrlField.classList && customUrlField.classList.contains("error")) {
    cancelSlugCheck();
    setSlugStatus(null);
  }
  syncExpireMin();
  syncEditRowExpanded(document);
  scheduleRedirects(swapped);
  syncViewsColumnWidths(swapped);
  if (evt && evt.target) {
    let focusedInvalid = false;
    if (evt.target.querySelector) {
      const firstInvalid = evt.target.querySelector('[aria-invalid="true"]');
      const active = document.activeElement;
      if (firstInvalid && typeof firstInvalid.focus === "function" && (!active || active === document.body || (evt.target.contains && !evt.target.contains(active)))) {
        firstInvalid.focus();
        focusedInvalid = true;
      } else if (firstInvalid) {
        focusedInvalid = true;
      }
    }
    syncDialogContent(evt.target, focusedInvalid);
  }
});

document.body.addEventListener("htmx:oobAfterSwap", function (evt) {
  const swapped = evt && evt.target ? evt.target : document;
  syncViewsColumnWidths(swapped);
});

document.body.addEventListener("htmx:afterSettle", function () {
  updateLinksNav();
  syncLinkSelectionUI();
});

document.body.addEventListener("htmx:beforeRequest", function (evt) {
  const target = evt.target;
  const swapTarget = evt.detail && evt.detail.target ? evt.detail.target : null;
  const targetDialog = swapTarget && swapTarget.closest ? swapTarget.closest("dialog.dialog, .dialog") : null;
  if (targetDialog && evt.detail && evt.detail.xhr) {
    if (!targetDialog.dataset) targetDialog.dataset = {};
    evt.detail.xhr.__dyslinksDialog = targetDialog;
    evt.detail.xhr.__dyslinksDialogSeq = targetDialog.dataset.dialogSeq || "";
    targetDialog.__dyslinksPendingElt = evt.detail.elt || target || swapTarget;
    targetDialog.__dyslinksPendingXhr = evt.detail.xhr;
    targetDialog.dataset.htmxPending = "1";
  }

  if (!target || !target.matches) return;

  if (target.matches("[data-prevent-active-request].active")) {
    evt.preventDefault();
    return;
  }

  if (target.matches("[data-action='toggle-edit-row']")) {
    const tr = evt.detail && evt.detail.target;
    if (!tr) return;
    tr.classList.add("show");
    if (target.setAttribute) target.setAttribute("aria-expanded", "true");
    const existingContent = tr.querySelector(".content");
    if (existingContent) {
      evt.preventDefault();
      tr.classList.remove("show");
      if (target.setAttribute) target.setAttribute("aria-expanded", "false");
      tr.removeChild(existingContent);
    }
  }
});

document.body.addEventListener("htmx:beforeSwap", function (evt) {
  const swapTarget = (evt.detail && evt.detail.target) || evt.target;
  const targetDialog = swapTarget && swapTarget.closest ? swapTarget.closest("dialog.dialog, .dialog") : null;
  if (!targetDialog) return;
  const xhr = evt.detail && evt.detail.xhr;
  const currentSeq = targetDialog.dataset ? (targetDialog.dataset.dialogSeq || "") : "";
  if (!isDialogOpen(targetDialog) || (xhr && xhr.__dyslinksDialogSeq !== undefined && xhr.__dyslinksDialogSeq !== currentSeq)) {
    if (evt.detail) {
      evt.detail.shouldSwap = false;
    }
  }
});

document.body.addEventListener("htmx:afterRequest", function (evt) {
  const xhr = evt.detail && evt.detail.xhr;
  if (xhr && xhr.__dyslinksDialog && xhr.__dyslinksDialog.dataset) {
    const currentSeq = xhr.__dyslinksDialog.dataset.dialogSeq || "";
    if (xhr.__dyslinksDialogSeq === currentSeq) {
      delete xhr.__dyslinksDialog.dataset.htmxPending;
      if (xhr.__dyslinksDialog.__dyslinksPendingXhr === xhr) {
        xhr.__dyslinksDialog.__dyslinksPendingElt = null;
        xhr.__dyslinksDialog.__dyslinksPendingXhr = null;
      }
    }
  }
  const target = evt.target;
  if (target && target.matches && target.matches("[data-hide-on-success]") && evt.detail && evt.detail.successful) {
    target.classList.add("hidden");
  }
});

function handleHtmxRequestError(evt) {
  const detail = evt && evt.detail ? evt.detail : {};
  const elt = detail.elt || evt.target;
  const swapTarget = detail.target || evt.target;
  const xhr = detail.xhr;

  const targetDialog = swapTarget && swapTarget.closest ? swapTarget.closest("dialog.dialog, .dialog") : null;
  if (targetDialog) {
    const currentSeq = targetDialog.dataset ? (targetDialog.dataset.dialogSeq || "") : "";
    const seqMatches = !xhr || xhr.__dyslinksDialogSeq === undefined || xhr.__dyslinksDialogSeq === currentSeq;
    if (isDialogOpen(targetDialog) && seqMatches) {
      renderDialogError(targetDialog, "An error occurred. Please try again.");
    }
    return;
  }

  if (
    (elt && elt.matches && elt.matches("[data-action='toggle-edit-row']")) ||
    (swapTarget && swapTarget.matches && swapTarget.matches("tr.edit"))
  ) {
    const prevBtnRow = elt && elt.closest ? elt.closest("tr") : null;
    const editRow = swapTarget && swapTarget.matches && swapTarget.matches("tr.edit")
      ? swapTarget
      : (prevBtnRow ? prevBtnRow.nextElementSibling : null);
    if (editRow && editRow.classList) {
      editRow.classList.remove("show");
    }
    if (elt && elt.setAttribute) {
      elt.setAttribute("aria-expanded", "false");
    } else {
      syncEditRowExpanded(document);
    }
    showToast("Could not load edit form. Please try again.");
    return;
  }

  if (swapTarget && swapTarget.id === "stats-section") {
    swapTarget.innerHTML =
      '<div class="stats-error">' +
        '<p role="alert">Could not load link statistics. Please try again.</p>' +
        '<div class="stats-back-to-home"><a class="back-to-home" href="/">← Back to homepage</a></div>' +
      "</div>";
    return;
  }

  const tableCard = (swapTarget && swapTarget.closest && swapTarget.closest(".table-card"))
    || (elt && elt.closest && elt.closest(".table-card"));
  if (tableCard) {
    restorePreviousTab(tableCard);
    const loadingRow = tableCard.querySelector && tableCard.querySelector("tbody tr.loading-placeholder");
    if (loadingRow && typeof document.createElement === "function") {
      const tbody = loadingRow.parentElement;
      const colSpan = (loadingRow.querySelector("td") && loadingRow.querySelector("td").getAttribute("colspan")) || "6";
      const errRow = document.createElement("tr");
      const errCell = document.createElement("td");
      errCell.setAttribute("colspan", colSpan);
      errCell.className = "table-empty-cell";
      const errWrap = document.createElement("div");
      errWrap.className = "empty-state";
      const errP = document.createElement("p");
      errP.className = "error";
      errP.setAttribute("role", "alert");
      errP.textContent = "Failed to load data. Please try again.";
      const retryBtn = document.createElement("button");
      retryBtn.type = "button";
      retryBtn.className = "secondary";
      retryBtn.dataset.action = "retry-table";
      retryBtn.textContent = "Retry";
      errWrap.append(errP, retryBtn);
      errCell.append(errWrap);
      errRow.append(errCell);
      if (tbody && typeof tbody.replaceChildren === "function") {
        tbody.replaceChildren(errRow);
      }
    }
    showToast("Failed to load data. Please try again.");
    return;
  }

  showToast("An error occurred. Please try again.");
}

document.body.addEventListener("htmx:responseError", handleHtmxRequestError);
document.body.addEventListener("htmx:sendError", handleHtmxRequestError);

// Delegated event handlers (strict CSP — no inline onclick/onchange/hx-on)
function syncSortHeaders(sortKey, order, triggerButton) {
  const ariaSortValue = order === "asc" ? "ascending" : "descending";
  const thead = (triggerButton && triggerButton.closest ? triggerButton.closest("thead") : null)
    || document.querySelector("#links-data-table thead");
  if (thead && thead.querySelectorAll) {
    thead.querySelectorAll("th[aria-sort]").forEach(function (header) {
      header.removeAttribute("aria-sort");
    });
  }
  const targetButton = triggerButton || (thead && thead.querySelector ? thead.querySelector('button[data-sort="' + sortKey + '"]') : null);
  const th = targetButton && targetButton.closest ? targetButton.closest("th") : null;
  if (th && th.setAttribute) {
    th.setAttribute("aria-sort", ariaSortValue);
  }
  const mobileSort = document.getElementById("mobile-sort-links");
  if (mobileSort) {
    const mobileVal = sortKey + ":" + order;
    if (mobileSort.value !== mobileVal) {
      mobileSort.value = mobileVal;
    }
  }
  return ariaSortValue;
}

function handleSortLinks(button) {
  const sortKey = button && button.dataset ? button.dataset.sort : null;
  const sortInput = document.getElementById("sort");
  const orderInput = document.getElementById("order");
  if (!sortKey || !sortInput || !orderInput) return;

  const currentSort = sortInput.value || "created_at";
  const currentOrder = orderInput.value === "asc" ? "asc" : "desc";
  const nextOrder = currentSort === sortKey
    ? (currentOrder === "desc" ? "asc" : "desc")
    : (sortKey === "created_at" || sortKey === "views" ? "desc" : "asc");

  sortInput.value = sortKey;
  orderInput.value = nextOrder;

  const ariaSortValue = syncSortHeaders(sortKey, nextOrder, button);

  resetTableNav();
  clearLinkSelection();
  announce("Sorted by " + (button.textContent || sortKey).trim() + ", " + ariaSortValue);
  htmx.trigger("body", "reloadMainTable");
}

function handleMobileSortLinks(select) {
  if (!select || typeof select.value !== "string") return;
  const parts = select.value.split(":");
  const sortKey = parts[0];
  const nextOrder = parts[1] === "asc" ? "asc" : "desc";
  const sortInput = document.getElementById("sort");
  const orderInput = document.getElementById("order");
  if (!sortKey || !sortInput || !orderInput) return;

  sortInput.value = sortKey;
  orderInput.value = nextOrder;

  const ariaSortValue = syncSortHeaders(sortKey, nextOrder);
  const selectedLabel = select.options && select.selectedIndex >= 0
    ? select.options[select.selectedIndex].textContent
    : sortKey;

  resetTableNav();
  clearLinkSelection();
  announce("Sorted by " + String(selectedLabel || sortKey).trim() + ", " + ariaSortValue);
  htmx.trigger("body", "reloadMainTable");
}

function clearAllLinkFilters() {
  document.querySelectorAll(".table-toolbar search input[type=search], .table-toolbar search select").forEach(function (control) {
    control.value = "";
    if (control["htmx-internal-data"]) control["htmx-internal-data"].lastValue = "";
  });
  document.getElementById("search")?.focus();
  resetTableNav();
  clearLinkSelection();
  htmx.trigger("body", "reloadMainTable");
}

// Open modal dialogs in capture phase so openDialog() clears stale content and bumps
// dialogSeq BEFORE HTMX's target-phase click listener starts the dialog's request.
document.addEventListener("click", function (event) {
  const el = event.target && event.target.closest ? event.target.closest("[data-action]") : null;
  if (!el || el.disabled || !el.dataset || el.dataset.action !== "open-dialog") return;
  if (el.dataset.dialog) openDialog(el.dataset.dialog);
}, true);

document.addEventListener("click", function (event) {
  const el = event.target && event.target.closest ? event.target.closest("[data-action]") : null;
  if (!el) return;
  const action = el.dataset.action;

  if (action === "focus-shortener") {
    document.getElementById("target")?.focus();
  } else if (action === "copy-link") {
    handleShortURLCopyLink(el);
  } else if (action === "close-dialog") {
    const ownDialog = el.closest ? el.closest("dialog.dialog, .dialog") : null;
    closeDialog(ownDialog);
  } else if (action === "open-qrcode") {
    if (el.dataset.dialog) handleQRCode(el, el.dataset.dialog);
  } else if (action === "cancel-add-domain") {
    const showBtn = document.querySelector(".show-domain-form");
    if (showBtn) showBtn.classList.remove("hidden");
    const addDomainForm = document.querySelector("#add-domain");
    if (addDomainForm) addDomainForm.remove();
  } else if (action === "close-edit-row") {
    const tr = el.closest ? el.closest("tr") : null;
    if (!tr) return;
    tr.classList.remove("show");
    const prevRow = tr.previousElementSibling;
    const editBtn = prevRow && prevRow.querySelector ? prevRow.querySelector("[data-action='toggle-edit-row']") : null;
    if (editBtn) editBtn.setAttribute("aria-expanded", "false");
    const content = tr.querySelector(".content");
    if (content) tr.removeChild(content);
    editBtn?.focus();
  } else if (action === "set-tab") {
    setTab({ currentTarget: el, target: event.target }, el.dataset.tabTarget || undefined);
  } else if (action === "set-limit") {
    if (el.getAttribute && el.getAttribute("aria-pressed") === "true") {
      event.stopPropagation();
      return;
    }
    setLinksLimit({ currentTarget: el, target: event.target });
  } else if (action === "set-skip") {
    setLinksSkip({ currentTarget: el, target: event.target }, el.dataset.direction);
  } else if (action === "sort-links") {
    handleSortLinks(el);
  } else if (action === "clear-search") {
    clearSearchInput(event);
  } else if (action === "clear-all-filters") {
    clearAllLinkFilters();
  } else if (action === "retry-table") {
    htmx.trigger("body", "reloadMainTable");
  } else if (action === "select-all-matching") {
    selectAllMatchingLinks();
  } else if (action === "clear-link-selection") {
    clearLinkSelection();
  } else if (action === "open-bulk-delete") {
    openBulkDeleteDialog(el);
  } else if (action === "toggle-password") {
    const wrapper = el.closest ? el.closest(".password-input-wrapper") : null;
    const input = wrapper ? wrapper.querySelector("input") : null;
    if (!input) return;
    const showing = input.type === "text";
    input.type = showing ? "password" : "text";
    el.setAttribute("aria-pressed", showing ? "false" : "true");
    el.setAttribute("aria-label", showing ? "Show password" : "Hide password");
  }
});

document.body.addEventListener("input", function (event) {
  const el = event.target;
  if (!el) return;
  if (el.id === "customurl") {
    scheduleSlugCheck(false);
  }
});

document.addEventListener("change", function (event) {
  const el = event.target;
  if (!el || !el.dataset) return;
  const action = el.dataset.action;

  if (action === "update-domain-label") {
    const span = document.getElementById("customurl-label-value") || document.querySelector("#customurl-label span");
    if (span) span.textContent = el.value + "/";
    scheduleSlugCheck(true);
  } else if (action === "toggle-password-protection") {
    syncPasswordProtection(document, true);
  } else if (action === "reset-table-nav") {
    resetTableNav();
    htmx.trigger("body", "reloadMainTable");
  } else if (action === "toggle-verification-email") {
    canSendVerificationEmail();
  } else if (action === "toggle-select-link") {
    toggleSelectLink(el);
  } else if (action === "toggle-select-all-links") {
    toggleSelectAllLinks(el.checked);
  } else if (action === "mobile-sort-links") {
    handleMobileSortLinks(el);
  } else if (action === "filter-domain") {
    resetTableNav();
    clearLinkSelection();
    htmx.trigger("body", "reloadMainTable");
  }
});

// create user checkbox control
function canSendVerificationEmail() {
  const verified = document.getElementById("create-user-verified");
  const banned = document.getElementById("create-user-banned");
  const checkbox = document.getElementById("send-email-label");
  if (!verified || !banned || !checkbox) return;
  const canSend = !verified.checked && !banned.checked;
  checkbox.classList.toggle("hidden", !canSend);
  const sendInput = document.getElementById("create-user-send-email");
  if (sendInput) {
    if (!canSend) {
      sendInput.checked = false;
    }
    sendInput.disabled = !canSend;
  }
}
