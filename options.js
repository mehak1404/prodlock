// The settings page. render() draws the whole page from the stored settings, and draws it again
// whenever they change.

const app = document.getElementById("app");
const openAdvanced = new Set();

const MATCH_FIELD_TEXT = {
  gcp: {
    title: "Prod project IDs",
    hint: "The project=… value in console URLs.",
    placeholder: "acme-prod-123",
  },
  jenkins: {
    title: "Prod URLs",
    hint: "A URL prefix like ci.acme.com/job/prod/, or a regex like /deploy-.*-prod/.",
    placeholder: "https://ci.acme.com/job/prod/",
  },
};

// ---- Building blocks ----

function section(title, description, ...body) {
  return h("section", { className: "card" },
    h("div", { className: "stack" },
      h("h2", { textContent: title }),
      description && h("p", { className: "muted", textContent: description }),
    ),
    ...body,
  );
}

const lockBadge = () => h("span", { className: "lock", title: "Set by your organization", textContent: "🔒" });

// A scope is one rule set: a whole site (GCP, Jenkins) or one entry under Other sites.
function scopeOf(site, match, rules, locked) {
  return {
    site,
    rules,
    locked: locked ?? {},
    key: match ? `${site} ${match}` : site,
    edit: (change) => editUserSettings((user) => change(ensureSiteRules(user, site, match))),
  };
}

function addField({ site, field, placeholder, label, buttonText = "Add", onAdd }) {
  const error = h("p", { className: "error" });
  const input = h("input", { type: "text", placeholder, "aria-label": label });
  const add = () => {
    const { value, error: message } = validateEntry(site, field, input.value);
    if (message) error.textContent = message;
    else onAdd(value);
  };
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") add();
  });
  return [h("div", { className: "row" }, input, h("button", { textContent: buttonText, onclick: add })), error];
}

function listEditor({ site, field, title, hint, placeholder, items, locked = [], edit }) {
  const remove = (item) => edit((rules) => {
    rules[field] = rules[field].filter((entry) => entry !== item);
  });
  return h("div", { className: "stack" },
    h("h3", { textContent: title }),
    hint && h("p", { className: "muted", textContent: hint }),
    items.length > 0
      ? h("ul", { className: "chips" }, items.map((item) => h("li", { className: "chip" },
        h("span", { textContent: item }),
        locked.includes(item)
          ? lockBadge()
          : h("button", { textContent: "×", title: `Remove ${item}`, "aria-label": `Remove ${item}`, onclick: () => remove(item) }),
      )))
      : h("p", { className: "muted", textContent: "None yet." }),
    ...addField({ site, field, placeholder, label: title, onAdd: (value) => edit((rules) => rules[field].push(value)) }),
  );
}

function toggles({ site, rules, locked, edit }) {
  const offLocked = locked.off !== undefined;
  const setGuarded = (id, guarded) => edit((own) => {
    own.off = guarded ? own.off.filter((entry) => entry !== id) : [...own.off, id];
  });
  return h("div", { className: "stack" },
    h("h3", { textContent: "Guard these actions" }),
    h("div", { className: "toggles" }, SITES[site].groups.map((group) => h("label", { className: "toggle", title: group.words.join(", ") },
      h("input", {
        type: "checkbox",
        checked: !rules.off.includes(group.id),
        disabled: offLocked,
        onchange: (event) => setGuarded(group.id, event.target.checked),
      }),
      group.label,
    ))),
    offLocked && h("p", { className: "muted" }, lockBadge(), " Set by your organization."),
  );
}

// The page is redrawn on every change, so remember which Advanced boxes are open.
function advanced({ site, rules, locked, key, edit }) {
  return h("details", {
    open: openAdvanced.has(key),
    ontoggle: (event) => (event.target.open ? openAdvanced.add(key) : openAdvanced.delete(key)),
  },
    h("summary", { textContent: "Advanced" }),
    h("div", { className: "card" },
      listEditor({
        site,
        field: "extra",
        title: "Also guard",
        hint: "More words or phrases to guard here.",
        placeholder: "failover",
        items: rules.extra,
        locked: locked.extra,
        edit,
      }),
      listEditor({
        site,
        field: "ignore",
        title: "Never guard",
        hint: `Buttons containing these are never guarded. Built in: ${SITES[site].ignore.join(", ")}.`,
        placeholder: "view logs",
        items: rules.ignore,
        locked: locked.ignore,
        edit,
      }),
      listEditor({
        site,
        field: "skip",
        title: "Skipped buttons",
        hint: "Buttons with exactly this label are never guarded. Added by \u201cDon't ask for this button\u201d.",
        placeholder: "edit labels",
        items: rules.skip,
        locked: locked.skip,
        edit,
      }),
    ),
  );
}

// ---- Page sections, in page order ----

function header() {
  return h("header", {},
    h("h1", { textContent: "ProdLock" }),
    h("p", { className: "muted", textContent: "A red banner and a typed confirmation before risky clicks on production." }),
  );
}

function managedNotice(adminErrors) {
  return h("div", { className: "notice stack" },
    h("p", { textContent: "🔒 Some settings are managed by your organization and can't be changed here." }),
    adminErrors.length > 0 && h("p", { textContent: "Parts of the organization policy were invalid and ignored:" }),
    adminErrors.length > 0 && h("ul", {}, adminErrors.map((error) => h("li", { textContent: error }))),
  );
}

function gettingStarted() {
  return section("Get started", null,
    h("ol", { className: "steps" },
      h("li", { textContent: "Open a production page: a Google Cloud console project, Jenkins, or any other prod tool." }),
      h("li", { textContent: "Click the ProdLock icon in the toolbar." }),
      h("li", { textContent: "Click Mark as prod. That's it: every risky action is guarded by default." }),
    ),
  );
}

function siteSection(site, admin, effective) {
  const { name, matchField } = SITES[site];
  const scope = scopeOf(site, undefined, effective[site], admin[site]);
  return section(name, null,
    listEditor({
      site,
      field: matchField,
      ...MATCH_FIELD_TEXT[site],
      items: effective[site][matchField],
      locked: admin[site]?.[matchField],
      edit: scope.edit,
    }),
    toggles(scope),
    advanced(scope),
  );
}

function otherSection(admin, effective) {
  return section(SITES.other.name, "Any other prod tool, like a deploy dashboard. Each site has its own settings. Use a URL prefix or a /regex/.",
    effective.other.map((entry) => otherSiteCard(entry, admin)),
    ...addField({
      site: "other",
      field: "urls",
      placeholder: "https://deploy.acme.com/",
      label: "Add a site",
      buttonText: "Add site",
      onAdd: (url) => editUserSettings((user) => ensureSiteRules(user, "other", url)),
    }),
  );
}

function otherSiteCard(entry, admin) {
  const locked = admin.other?.find((candidate) => candidate.url === entry.url);
  const scope = scopeOf("other", entry.url, entry, locked);
  const remove = () => editUserSettings((user) => {
    user.other = user.other.filter((candidate) => candidate.url !== entry.url);
  });
  return h("div", { className: "site-rule" },
    h("div", { className: "row" },
      h("span", { className: "value grow", textContent: entry.url }),
      locked ? lockBadge() : h("button", { className: "link", textContent: "Remove", onclick: remove }),
    ),
    toggles(scope),
    advanced(scope),
  );
}

function confirmWordSection(effective) {
  const error = h("p", { className: "error" });
  const input = h("input", { type: "text", value: effective.confirmWord, maxLength: MAX_CONFIRM_WORD_LENGTH, "aria-label": "Confirm word" });
  input.addEventListener("change", () => {
    const { config } = validateSettings({ confirmWord: input.value });
    if (!config.confirmWord) {
      error.textContent = `Enter 1–${MAX_CONFIRM_WORD_LENGTH} characters.`;
      return;
    }
    editUserSettings((user) => {
      user.confirmWord = config.confirmWord;
    });
  });
  return section("Confirm word", "Typed to confirm a guarded click.",
    h("div", { className: "row" }, input),
    error,
  );
}

function recentSection(recent, effective) {
  // Skip clicks on sites that were removed since.
  const entries = recent.filter(({ site, match }) => SITES[site] && findSiteRules(effective, site, match));
  return section("Recent clicks on prod", "Buttons you clicked on prod pages, so you can guard or skip them. Kept on this computer only.",
    entries.length > 0
      ? h("ul", { className: "recent" }, entries.map((entry) => recentRow(entry, effective)))
      : h("p", { className: "muted", textContent: "Nothing yet." }),
    entries.length > 0 && h("div", {}, h("button", { className: "link", textContent: "Clear list", onclick: () => chrome.storage.local.remove("recent") })),
  );
}

function recentRow({ site, match, label }, effective) {
  const word = normalize(label).toLowerCase();
  const rules = findSiteRules(effective, site, match);
  const { edit } = scopeOf(site, match, rules);
  const status = rules.extra.includes(word) ? "extra" : rules.skip.includes(word) ? "skip" : null;
  const actions = status
    ? [
      h("span", { className: `tag ${status}`, textContent: status === "extra" ? "Guarded" : "Skipped" }),
      h("button", { className: "link", textContent: "Undo", onclick: () => edit((own) => {
        own[status] = own[status].filter((value) => value !== word);
      }) }),
    ]
    : [
      h("button", { textContent: "Guard", onclick: () => edit((own) => own.extra.push(label)) }),
      h("button", { textContent: "Skip", onclick: () => edit((own) => own.skip.push(label)) }),
    ];
  return h("li", {},
    h("div", { className: "what" },
      h("span", { className: "label", textContent: label, title: label }),
      h("span", { className: "site", textContent: siteLabel(site, match), title: match ?? "" }),
    ),
    ...actions,
  );
}

function siteLabel(site, match) {
  return hasPerUrlRules(site) ? parseUrl(match)?.host ?? match : SITES[site].name;
}

// Export and import live in share.js.
function shareSection() {
  const file = h("input", { type: "file", accept: ".json,application/json", hidden: true });
  file.addEventListener("change", () => {
    const [selected] = file.files;
    file.value = "";
    if (selected) previewImport(selected);
  });
  return section("Share with your team", "Export your settings as a file, or import one a teammate shared. Importing replaces your own settings; organization settings stay.",
    h("div", { className: "row" },
      h("button", { textContent: "Export", onclick: exportSettings }),
      h("button", { textContent: "Import…", onclick: () => file.click() }),
      file,
    ),
  );
}

// ---- Render ----

async function render() {
  const [{ admin, effective, adminErrors }, { recent = [] }] = await Promise.all([
    loadSettings(),
    chrome.storage.local.get("recent"),
  ]);
  const managed = Object.keys(admin).length > 0 || adminErrors.length > 0;
  const empty = !effective.gcp.projects.length && !effective.jenkins.urls.length && !effective.other.length;
  const sections = [
    header(),
    managed && managedNotice(adminErrors),
    empty && gettingStarted(),
    siteSection("gcp", admin, effective),
    siteSection("jenkins", admin, effective),
    otherSection(admin, effective),
    confirmWordSection(effective),
    recentSection(recent, effective),
    shareSection(),
  ];
  app.replaceChildren(...sections.filter(Boolean));
}

onSettingsChange(render);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.recent) render();
});
render();
