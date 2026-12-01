// Settings and matching, shared by the page guard, the popup and the settings page. Nothing here draws UI.
//
// Settings have two shapes of site:
//
//   gcp, jenkins   one rule set for the whole site
//                  { projects | urls: [...], off: [...], extra: [...], ignore: [...], skip: [...] }
//   other          one rule set per URL
//                  [{ url, off: [...], extra: [...], ignore: [...], skip: [...] }]
//
//   off      action groups not to guard (see sites.js)
//   extra    more words to guard ("Also guard")
//   ignore   words that make a button safe ("Never guard")
//   skip     exact button labels not to ask about ("Don't ask for this button")

const DEFAULT_CONFIRM_WORD = "prod";
const GCP_HOST = "console.cloud.google.com";
const CONFIG_KEYS = ["confirmWord", ...Object.keys(SITES)];
// The confirm word is personal, so admin policy can only set the sites.
const ADMIN_KEYS = Object.keys(SITES);
const RULE_FIELDS = ["off", "extra", "ignore", "skip"];
const MAX_ENTRIES = 200;
const MAX_ENTRY_LENGTH = 200;
const MAX_CONFIRM_WORD_LENGTH = 40;
const REGEX_ENTRY = /^\/(.+)\/(i?)$/;

// ---- Helpers ----

const normalize = (text) => text.replace(/\s+/g, " ").trim();
const isPlainObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const unique = (values) => [...new Set(values)];
const hasPerUrlRules = (site) => SITES[site].perSite === true;
const emptyRules = () => ({ off: [], extra: [], ignore: [], skip: [] });

function parseUrl(href) {
  try {
    return new URL(href);
  } catch {
    return null;
  }
}

const regexCache = new Map();

// "/deploy-.*-prod/i" → a RegExp, or null if it doesn't compile. Cached because matching runs on every click.
function regexFromEntry(entry) {
  if (!regexCache.has(entry)) {
    const [, source, flags] = REGEX_ENTRY.exec(entry);
    let regex;
    try {
      regex = new RegExp(source, flags);
    } catch {
      regex = null;
    }
    regexCache.set(entry, regex);
  }
  return regexCache.get(entry);
}

// ---- Validation ----
//
// Settings come from three untrusted places: Chrome sync, admin policy and imported files.
// validateSettings() is the one entry point. It walks the settings top-down and keeps what is valid:
//
//   validateSettings        the whole settings object
//   ├ validateSiteList      Other sites: [{ url, off, extra, ignore, skip }]
//   └ validateSiteFields    GCP, Jenkins: { projects | urls, off, extra, ignore, skip }
//     └ validateList        one list, e.g. gcp.projects
//       └ validateEntry     one value, e.g. "acme-prod-123" (URLs go through validateUrlEntry)
//
// Each step reports problems into a shared `errors` list instead of throwing, so one bad
// entry never discards the rest.

function validateSettings(raw) {
  const config = {};
  const errors = [];
  if (!isPlainObject(raw)) {
    return { config, errors: ["Settings must be a JSON object."] };
  }
  for (const key of Object.keys(raw)) {
    if (!CONFIG_KEYS.includes(key)) errors.push(`Unknown setting "${key}" was ignored.`);
  }

  if (Object.hasOwn(raw, "confirmWord")) {
    const word = typeof raw.confirmWord === "string" ? normalize(raw.confirmWord) : "";
    if (word && word.length <= MAX_CONFIRM_WORD_LENGTH) {
      config.confirmWord = word;
    } else {
      errors.push(`confirmWord must be 1–${MAX_CONFIRM_WORD_LENGTH} characters of text.`);
    }
  }

  for (const site of Object.keys(SITES)) {
    if (!Object.hasOwn(raw, site)) continue;
    if (hasPerUrlRules(site)) {
      config[site] = validateSiteList(site, raw[site], errors);
    } else if (isPlainObject(raw[site])) {
      config[site] = validateSiteFields(site, raw[site], [SITES[site].matchField, ...RULE_FIELDS], errors);
    } else {
      errors.push(`"${site}" must be an object.`);
    }
  }
  return { config, errors };
}

function validateSiteList(site, raw, errors) {
  // Early builds stored one shared rule set: { urls, off, extra, ignore }.
  const list = isPlainObject(raw) && Array.isArray(raw.urls)
    ? raw.urls.map((url) => ({ ...raw, url }))
    : raw;
  if (!Array.isArray(list)) {
    errors.push(`"${site}" must be a list of sites.`);
    return [];
  }
  const entries = new Map();
  for (const item of list.slice(0, MAX_ENTRIES)) {
    if (!isPlainObject(item)) {
      errors.push(`"${site}" entries must be objects with a "url".`);
      continue;
    }
    const { value: url, error } = validateEntry(site, "urls", item.url);
    if (error) {
      errors.push(error);
      continue;
    }
    entries.set(url, { url, ...validateSiteFields(site, item, RULE_FIELDS, errors, `${site}[${url}]`) });
  }
  return [...entries.values()];
}

// Keeps only the fields present in `raw`, so a missing admin `off` stays distinguishable from an empty one.
function validateSiteFields(site, raw, fields, errors, path = site) {
  const clean = {};
  for (const field of fields) {
    if (!Object.hasOwn(raw, field)) continue;
    const values = validateList(site, field, raw[field], errors, `${path}.${field}`);
    if (values) clean[field] = values;
  }
  return clean;
}

function validateList(site, field, list, errors, path) {
  if (!Array.isArray(list)) {
    errors.push(`"${path}" must be a list.`);
    return null;
  }
  if (list.length > MAX_ENTRIES) {
    errors.push(`"${path}" has more than ${MAX_ENTRIES} entries; the rest were ignored.`);
  }
  const values = [];
  for (const item of list.slice(0, MAX_ENTRIES)) {
    const { value, error } = validateEntry(site, field, item);
    if (error) errors.push(error);
    else values.push(value);
  }
  return unique(values);
}

// Returns { value } with the cleaned value, or { error } with a message for the user.
function validateEntry(site, field, value) {
  const { name, groups } = SITES[site];
  if (typeof value !== "string" || !value.trim()) {
    return { error: `${name} ${field}: entries must be non-empty text.` };
  }
  const text = value.trim();
  if (text.length > MAX_ENTRY_LENGTH) {
    return { error: `${name} ${field}: "${text.slice(0, 40)}…" is too long.` };
  }
  switch (field) {
    case "projects":
      return /\s/.test(text) ? { error: `Project ID "${text}" can't contain spaces.` } : { value: text };
    case "urls":
      return validateUrlEntry(text);
    case "off":
      return groups.some((group) => group.id === text)
        ? { value: text }
        : { error: `${name}: unknown action group "${text}".` };
    case "extra":
    case "ignore":
    case "skip":
      return { value: normalize(text).toLowerCase() };
    default:
      return { error: `${name}: unknown field "${field}".` };
  }
}

const URL_SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;
// "https:://x", "https:/x", "http//x". Not "jenkins:8080", where the colon starts a port.
const SCHEME_TYPO = /^([a-z]+:+\/*(?!\d)|https?\/)/i;
const REGEX_CHARS = /[\s*^$|()[\]{}\\]/;
// A dotted host, or a single-label intranet host followed by a port or a path.
const HOST_PREFIX = /^([^/:.]+(\.[^/:.]+)+(:\d+)?|[^/:.]+:\d+|[^/:.]+\/)/;

// A URL entry is a prefix (scheme optional) or a /regex/. Common mistakes get a specific message.
function validateUrlEntry(text) {
  if (REGEX_ENTRY.test(text)) {
    return regexFromEntry(text) ? { value: text } : { error: `"${text}" is not a valid regex.` };
  }
  if (URL_SCHEME.test(text)) {
    return parseUrl(text) ? { value: text } : { error: `"${text}" is not a valid URL.` };
  }
  if (SCHEME_TYPO.test(text)) {
    return { error: `"${text}" has a typo in the start. Use https://` };
  }
  if (REGEX_CHARS.test(text)) {
    return { error: `"${text}" looks like a regex. Wrap it in slashes: /${text}/` };
  }
  return HOST_PREFIX.test(text)
    ? { value: text }
    : { error: `"${text}" isn't a URL. Start with the host, like ci.acme.com/job/prod/` };
}

// ----  settings ----
// Pure functions: they take settings objects and return or edit them. No Chrome calls.

const fillRules = (rules = {}) =>
  Object.fromEntries(RULE_FIELDS.map((field) => [field, [...(rules[field] ?? [])]]));

// Every list present (possibly empty), so the rest of the code never checks for missing fields.
function withDefaults(partial) {
  const full = { confirmWord: partial.confirmWord ?? DEFAULT_CONFIRM_WORD };
  for (const site of Object.keys(SITES)) {
    if (hasPerUrlRules(site)) {
      full[site] = (partial[site] ?? []).map((entry) => ({ url: entry.url, ...fillRules(entry) }));
    } else {
      const { matchField } = SITES[site];
      full[site] = { [matchField]: [...(partial[site]?.[matchField] ?? [])], ...fillRules(partial[site]) };
    }
  }
  return full;
}

// Admin lists are added to the user's, and admin `off` replaces the user's.
function mergeSettings(admin, user) {
  const base = withDefaults(user);
  const result = { confirmWord: base.confirmWord };
  for (const site of Object.keys(SITES)) {
    if (hasPerUrlRules(site)) {
      const userEntries = new Map(base[site].map((entry) => [entry.url, entry]));
      const adminEntries = (admin[site] ?? []).map((entry) => {
        const own = userEntries.get(entry.url) ?? emptyRules();
        userEntries.delete(entry.url);
        return { url: entry.url, ...mergeSiteRules(entry, own) };
      });
      result[site] = [...adminEntries, ...userEntries.values()];
    } else {
      const locked = admin[site] ?? {};
      const { matchField } = SITES[site];
      result[site] = {
        [matchField]: unique([...(locked[matchField] ?? []), ...base[site][matchField]]),
        ...mergeSiteRules(locked, base[site]),
      };
    }
  }
  return result;
}

function mergeSiteRules(locked, base) {
  return {
    off: locked.off ?? base.off,
    extra: unique([...(locked.extra ?? []), ...base.extra]),
    ignore: unique([...(locked.ignore ?? []), ...base.ignore]),
    skip: unique([...(locked.skip ?? []), ...base.skip]),
  };
}

// The rule set for `site`. For Other sites it is the entry for the URL `match`, which may not exist.
function findSiteRules(config, site, match) {
  return hasPerUrlRules(site) ? config[site].find((entry) => entry.url === match) : config[site];
}

// Like findSiteRules, but adds a missing Other-sites entry so the caller can edit it.
function ensureSiteRules(config, site, match) {
  let rules = findSiteRules(config, site, match);
  if (!rules) {
    rules = { url: match, ...emptyRules() };
    config[site].push(rules);
  }
  return rules;
}

// ---- Chrome storage ----
// Admin policy lives in chrome.storage.managed (read-only); the user's settings in chrome.storage.sync.

// Returns admin settings, user settings, `effective` (the two merged, what the guard uses),
// and `adminErrors` (parts of the admin policy that were invalid and ignored).
async function loadSettings() {
  const [managed, user] = await Promise.all([
    chrome.storage.managed.get(ADMIN_KEYS).catch(() => ({})),
    loadUserSettings(),
  ]);
  const { config: admin, errors: adminErrors } = validateSettings(managed);
  return { admin, user, effective: mergeSettings(admin, user), adminErrors };
}

async function loadUserSettings() {
  return validateSettings(await chrome.storage.sync.get(CONFIG_KEYS)).config;
}

async function saveUserSettings(config) {
  await chrome.storage.sync.set(withDefaults(validateSettings(config).config));
}

let userEdits = Promise.resolve();

// Edits run one at a time, so quick clicks can't overwrite each other.
function editUserSettings(change) {
  const edit = userEdits.then(async () => {
    const next = withDefaults(await loadUserSettings());
    change(next);
    await saveUserSettings(next);
  });
  userEdits = edit.catch(() => {});
  return edit;
}

function onSettingsChange(callback) {
  chrome.storage.onChanged.addListener((_changes, area) => {
    if (area === "sync" || area === "managed") callback();
  });
}

// ---- Matching ----

// Prefix entries ignore case and, unless the entry has one, the scheme.
function entryMatchesUrl(entry, href) {
  if (REGEX_ENTRY.test(entry)) {
    return regexFromEntry(entry)?.test(href) ?? false;
  }
  const target = entry.includes("://") ? href : href.replace(/^[a-z]+:\/\//i, "");
  return target.toLowerCase().startsWith(entry.toLowerCase());
}

// Is `href` a prod page? Returns { site, match, rules }, where `match` is the project or URL entry
// that matched, or null.
function findProdMatch(config, href) {
  const url = parseUrl(href);
  if (!url) return null;
  if (url.hostname === GCP_HOST) {
    const project = url.searchParams.get("project");
    return project && config.gcp.projects.includes(project) ? { site: "gcp", match: project, rules: config.gcp } : null;
  }
  const jenkins = config.jenkins.urls.find((entry) => entryMatchesUrl(entry, href));
  if (jenkins) return { site: "jenkins", match: jenkins, rules: config.jenkins };
  const other = config.other.find((entry) => entryMatchesUrl(entry.url, href));
  return other ? { site: "other", match: other.url, rules: other } : null;
}

// One regex matching any phrase as whole words, so "build" doesn't match "builds" and
// "shut down" matches any spacing. Works for non-English letters too.
function wholePhraseRegex(phrases) {
  if (phrases.length === 0) return null;
  const alternatives = phrases.map((phrase) => escapeRegex(phrase).replace(/ /g, "\\s+")).join("|");
  return new RegExp(`(?:^|[^\\p{L}\\p{N}_])(?:${alternatives})(?=$|[^\\p{L}\\p{N}_])`, "iu");
}

// Returns (text, name) → true if the click should ask for confirmation. `text` is everything that
// names the button; `name` is its visible label, which is what `skip` matches exactly.
function riskChecker(site, { off, extra, ignore, skip }) {
  const words = SITES[site].groups.filter((group) => !off.includes(group.id)).flatMap((group) => group.words);
  const risky = wholePhraseRegex([...words, ...extra]);
  const safe = wholePhraseRegex([...SITES[site].ignore, ...ignore]);
  return (text, name = text) =>
    Boolean(risky?.test(text) && !safe?.test(text) && !skip.includes(normalize(name).toLowerCase()));
}
