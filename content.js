// Runs in every page and frame. It guards risky clicks on prod pages, shows the PRODUCTION banner,
// and tells the popup whether the page is Jenkins. Startup is at the bottom of the file.

const CLICKABLE = 'button, a, input[type="submit"], input[type="button"], [role="button"], [role="menuitem"], [role="option"]';
const LABEL_ATTRIBUTES = ["aria-label", "title", "tooltip", "data-tooltip", "cfctooltip"];
const NAVIGATION_LINK = 'a[href]:not([role="button"], [role="menuitem"])';
const RECENT_LIMIT = 30;
const BANNER_HEIGHT = 36;

// ---- Styles ----

// page.css is attached to each shadow root as a stylesheet, so it never touches the page itself.
const pageStyles = fetch(chrome.runtime.getURL("page.css"))
  .then((response) => response.text())
  .then((css) => {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    return sheet;
  });

function shadowRootFor(host) {
  const root = host.attachShadow({ mode: "closed" });
  pageStyles.then((sheet) => {
    root.adoptedStyleSheets = [sheet];
  });
  return root;
}

// ---- Settings ----

let config = null;
let checkers = new Map();

async function refreshConfig() {
  ({ effective: config } = await loadSettings());
  checkers = new Map();
  updateBanner();
}

function isRisky(prod, { text, display }) {
  const key = `${prod.site} ${prod.match}`;
  if (!checkers.has(key)) checkers.set(key, riskChecker(prod.site, prod.rules));
  return checkers.get(key)(text, display);
}

// The tab's URL, also from inside an iframe. Cross-origin frames can't read it and use their own.
function pageUrl() {
  try {
    return window.top.location.href;
  } catch {
    return location.href;
  }
}

// ---- Click guard ----

let replaying = null;

function guardClick(event) {
  if (!config) return;
  const el = clickableFrom(event);
  if (!el || el === replaying) return;

  const prod = findProdMatch(config, pageUrl());
  if (!prod || (!SITES[prod.site].guardLinks && el.matches(NAVIGATION_LINK))) return;
  const label = labelOf(el);
  if (!label.text) return;

  remember(prod, label.display);
  if (!isRisky(prod, label)) return;

  event.preventDefault();
  event.stopImmediatePropagation();
  showConfirm(prod, label.display, () => replayClick(el));
}

// guardClick lets this click through.
function replayClick(el) {
  replaying = el;
  try {
    el.click();
  } finally {
    replaying = null;
  }
}

function clickableFrom(event) {
  const path = event.composedPath();
  if (path.some((node) => node.localName?.startsWith("prodlock-"))) return null;
  return path.find((node) => node instanceof Element && node.matches(CLICKABLE)) ?? null;
}

// Everything that names the element, so icon-only buttons are recognised too.
function labelOf(el) {
  const parts = [
    el.innerText,
    el.tagName === "INPUT" ? el.value : "",
    ...LABEL_ATTRIBUTES.map((name) => el.getAttribute(name)),
    labelledBy(el),
    el.querySelector("svg title")?.textContent,
  ]
    .map((part) => normalize(part ?? "").slice(0, MAX_ENTRY_LENGTH))
    .filter(Boolean);
  return { display: (parts[0] ?? "").slice(0, 80), text: unique(parts).join(" | ") };
}

function labelledBy(el) {
  const ids = el.getAttribute("aria-labelledby")?.split(/\s+/) ?? [];
  return ids.map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
}

let recentWrites = Promise.resolve();

// Writes are queued so quick clicks don't overwrite each other.
function remember({ site, match }, label) {
  recentWrites = recentWrites.then(async () => {
    const { recent = [] } = await chrome.storage.local.get("recent");
    const others = recent.filter((entry) => entry.site !== site || entry.match !== match || entry.label !== label);
    await chrome.storage.local.set({ recent: [{ site, match, label }, ...others].slice(0, RECENT_LIMIT) });
  }).catch(() => {
    // The extension was reloaded and this page still runs the old script.
  });
}

// ---- Confirm dialog ----

function showConfirm(prod, label, onConfirm) {
  const word = config.confirmWord;
  const where = prod.site === "gcp" ? `Google Cloud project ${prod.match}` : new URL(pageUrl()).host;

  const input = h("input", { type: "text", id: "confirm", autocomplete: "off", spellcheck: false });
  const confirmButton = h("button", { type: "submit", className: "danger", disabled: true, textContent: "Run on production" });
  const form = h("form", {},
    h("p", { className: "clicked", textContent: label }),
    h("p", { className: "where", textContent: where }),
    h("label", { htmlFor: "confirm" }, "Type ", h("code", { textContent: word }), " to continue"),
    input,
    h("div", { className: "actions" },
      h("button", { type: "button", className: "skip", textContent: "Don't ask for this button", onclick: skip }),
      h("button", { type: "button", className: "cancel", textContent: "Cancel", onclick: close }),
      confirmButton,
    ),
  );
  const dialog = h("dialog", {}, h("header", { textContent: "You are on production" }), form);
  // A closed shadow root keeps the page's CSS and scripts away from the dialog.
  const host = h("prodlock-confirm");
  shadowRootFor(host).append(dialog);

  input.addEventListener("input", () => {
    confirmButton.disabled = input.value.trim().toLowerCase() !== word.toLowerCase();
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (confirmButton.disabled) return;
    close();
    onConfirm();
  });
  // Keep the page's keyboard shortcuts from firing while the user types.
  for (const type of ["keydown", "keyup", "keypress"]) {
    host.addEventListener(type, (event) => event.stopPropagation());
  }
  // Escape closes the dialog without going through close().
  dialog.addEventListener("close", () => host.remove());

  function close() {
    dialog.close();
    host.remove();
  }

  function skip() {
    close();
    editUserSettings((user) => ensureSiteRules(user, prod.site, prod.match).skip.push(label));
  }

  document.documentElement.append(host);
  dialog.showModal();
  input.focus();
}

// ---- Banner (top frame only) ----

let banner = null;
const shifted = new Map();

function createBanner() {
  const host = h("prodlock-banner");
  const match = h("span", { className: "match" });
  host.style.setProperty("--banner-height", `${BANNER_HEIGHT}px`);
  shadowRootFor(host).append(
    h("span", { className: "icon" }),
    "PRODUCTION",
    match,
    h("div", { className: "frame" }),
  );
  return { host, match };
}

function updateBanner() {
  if (!banner) return;
  const prod = config && findProdMatch(config, location.href);
  if (prod) showBanner(prod.site === "gcp" ? prod.match : "");
  else hideBanner();
}

// Pushes the page down so the banner sits above the site's own header.
function showBanner(match) {
  const root = document.documentElement;
  banner.match.textContent = match;
  if (!banner.host.isConnected) root.append(banner.host);
  root.style.setProperty("margin-top", `${BANNER_HEIGHT}px`, "important");
  root.style.setProperty("height", `calc(100% - ${BANNER_HEIGHT}px)`, "important");
  // Some pages (like Google Cloud) set min-height: 100%, which would keep them full height and
  // push their bottom 36px off-screen.
  root.style.setProperty("min-height", `calc(100% - ${BANNER_HEIGHT}px)`, "important");
  shiftTopElements();
}

function hideBanner() {
  if (!banner.host.isConnected) return;
  banner.host.remove();
  document.documentElement.style.removeProperty("margin-top");
  document.documentElement.style.removeProperty("height");
  document.documentElement.style.removeProperty("min-height");
  for (const [el, top] of shifted) {
    if (top) el.style.setProperty("top", top);
    else el.style.removeProperty("top");
  }
  shifted.clear();
}

// Fixed or sticky headers pinned to the top would sit under the banner, so move them down.
function shiftTopElements() {
  const width = document.documentElement.clientWidth;
  const points = [0.1, 0.5, 0.9].flatMap((share) => [[width * share, BANNER_HEIGHT / 2], [width * share, BANNER_HEIGHT + 2]]);
  for (const [x, y] of points) {
    for (const el of document.elementsFromPoint(x, y)) {
      if (shifted.has(el)) continue;
      const { position, top } = getComputedStyle(el);
      if ((position === "fixed" || position === "sticky") && top === "0px") {
        shifted.set(el, el.style.getPropertyValue("top"));
        el.style.setProperty("top", `${BANNER_HEIGHT}px`, "important");
      }
    }
  }
}

// ---- Jenkins detection ----
function answerPopup(message, _sender, sendResponse) {
  if (message === "isJenkins") sendResponse(document.querySelector("[data-rooturl]") !== null);
}

// ---- Startup ----

window.addEventListener("click", guardClick, true);
chrome.runtime.onMessage.addListener(answerPopup);
onSettingsChange(refreshConfig);

// The banner waits for its styles so it never shows unstyled.
if (window === window.top) {
  pageStyles.then(() => {
    banner = createBanner();
    updateBanner();
    // Recheck every second: single-page apps change the URL without reloading this script,
    // and headers that render late still need moving below the banner.
    setInterval(updateBanner, 1000);
  });
}

refreshConfig();
