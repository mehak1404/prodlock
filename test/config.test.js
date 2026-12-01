// Run with: node --test
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

// A stand-in for chrome.storage. Reads and writes wait a tick, like the real async API.
const storage = { sync: {}, managed: {} };
const tick = () => new Promise((resolve) => setTimeout(resolve));
const area = (name) => ({
  get: async () => {
    await tick();
    return structuredClone(storage[name]);
  },
  set: async (values) => {
    await tick();
    Object.assign(storage[name], structuredClone(values));
  },
});
const chrome = { storage: { sync: area("sync"), managed: area("managed") } };

// The extension files are classic scripts that share globals, so load them into one context.
const context = vm.createContext({ URL, chrome, structuredClone, setTimeout });
for (const file of ["sites.js", "config.js"]) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", file), "utf8"), context);
}
const {
  validateSettings, mergeSettings, withDefaults, findSiteRules, ensureSiteRules,
  findProdMatch, riskChecker, validateEntry, loadSettings, editUserSettings,
} = vm.runInContext(
  `({ validateSettings, mergeSettings, withDefaults, findSiteRules, ensureSiteRules,
      findProdMatch, riskChecker, validateEntry, loadSettings, editUserSettings })`,
  context,
);
// Objects from the vm context have a different prototype, so compare plain copies.
const plain = (value) => JSON.parse(JSON.stringify(value));

test("validateSettings cleans values and reports what it dropped", () => {
  const { config, errors } = validateSettings({
    confirmWord: "  ship  it ",
    unknown: 1,
    gcp: { projects: ["acme-prod", "bad id", "acme-prod"], off: ["ssh", "nope"], extra: ["  Fail   Over "] },
    jenkins: { urls: ["/(unclosed/", "/deploy-.*-prod/i", "ci.acme.com/job/prod/"] },
  });
  assert.equal(config.confirmWord, "ship it");
  assert.deepEqual(plain(config.gcp), { projects: ["acme-prod"], off: ["ssh"], extra: ["fail over"] });
  assert.deepEqual(plain(config.jenkins.urls), ["/deploy-.*-prod/i", "ci.acme.com/job/prod/"]);
  assert.equal(errors.length, 4);
});

test("URL entries accept prefixes and regexes, and explain common mistakes", () => {
  const accepted = [
    "ci.acme.com/job/prod/", "https://ci.acme.com/", "acme.in/", "10.0.0.5/job",
    "jenkins:8080/x", "jenkins/job/", "localhost:8080", "http://[::1]:8080/", "/deploy-.*-prod/",
  ];
  for (const url of accepted) assert.equal(validateEntry("jenkins", "urls", url).value, url, url);

  const rejected = {
    "https:://acme.in/": /typo/,
    "http//acme.in/": /typo/,
    "$": /Wrap it in slashes/,
    "deploy-.*-prod": /Wrap it in slashes/,
    "jenkins": /isn't a URL/,
    "/(/": /not a valid regex/,
  };
  for (const [url, message] of Object.entries(rejected)) {
    assert.match(validateEntry("jenkins", "urls", url).error, message, url);
  }
});

test("admin settings are added to the user's, and lock off", () => {
  const merged = mergeSettings(
    { gcp: { projects: ["admin-prod"], off: [] } },
    { gcp: { projects: ["user-prod"], off: ["ssh"] } },
  );
  assert.deepEqual(plain(merged.gcp.projects), ["admin-prod", "user-prod"]);
  assert.deepEqual(plain(merged.gcp.off), []);
});

test("findProdMatch finds GCP projects, Jenkins URLs and other sites", () => {
  const config = mergeSettings({}, {
    gcp: { projects: ["acme-prod"] },
    jenkins: { urls: ["ci.acme.com/job/prod/", "/deploy-.*-prod/i"] },
    other: [{ url: "https://deploy.acme.com/" }],
  });
  const site = (href) => findProdMatch(config, href)?.site ?? null;
  assert.equal(site("https://console.cloud.google.com/compute?project=acme-prod"), "gcp");
  assert.equal(site("https://console.cloud.google.com/compute?project=acme-staging"), null);
  assert.equal(site("https://ci.acme.com/job/prod/job/api/12/"), "jenkins");
  assert.equal(site("https://ci.acme.com/job/staging/"), null);
  assert.equal(site("https://ci.acme.io/job/DEPLOY-api-PROD/"), "jenkins");
  assert.equal(site("https://deploy.acme.com/apps/1"), "other");
  assert.equal(site("not a url"), null);
});

test("riskChecker matches whole words and respects ignore and off", () => {
  const config = mergeSettings({}, { gcp: { off: ["drain"], extra: ["a.b (x)"] } });
  const gcp = riskChecker("gcp", config.gcp);
  const jenkins = riskChecker("jenkins", config.jenkins);
  assert.equal(gcp("Delete"), true);
  assert.equal(gcp("Shut   down"), true);
  assert.equal(gcp("Remove filter"), false);
  assert.equal(gcp("Remove xx filter"), false);
  assert.equal(gcp("Clear all filters"), false);
  assert.equal(gcp("Remove principal"), true);
  assert.equal(gcp("Last updated"), false);
  assert.equal(gcp("Drain"), false);
  assert.equal(gcp("a.b (x)"), true);
  assert.equal(jenkins("Build Now"), true);
  assert.equal(jenkins("Build History"), false);
  assert.equal(jenkins("Runs"), false);
});

test("the confirm word is the user's own, else prod, and admin policy can't set it", async () => {
  assert.equal(mergeSettings({}, { confirmWord: "mine" }).confirmWord, "mine");
  assert.equal(mergeSettings({}, {}).confirmWord, "prod");

  storage.sync = {};
  storage.managed = { confirmWord: "ship it", gcp: { projects: ["acme-prod"] } };
  const { effective } = await loadSettings();
  assert.equal(effective.confirmWord, "prod");
});

test("skip matches the exact button label, ignore matches any label containing the words", () => {
  const config = mergeSettings({}, { gcp: { skip: ["edit"], ignore: ["remove filter"] } });
  const gcp = riskChecker("gcp", config.gcp);
  assert.equal(gcp("Edit"), false);
  assert.equal(gcp("  EDIT "), false);
  assert.equal(gcp("Edit principal"), true);
  assert.equal(gcp("Edit labels | Edit labels for this VM", "Edit labels"), true);
  assert.equal(gcp("Remove filter: zone"), false);
});

test("other sites keep separate rules per URL", () => {
  const admin = validateSettings({ other: [{ url: "https://deploy.acme.com/", off: [], extra: ["promote"] }] }).config;
  const user = validateSettings({
    other: [
      { url: "https://deploy.acme.com/", off: ["deploy"], extra: ["join"] },
      { url: "https://admin.acme.com/", extra: ["close"] },
    ],
  }).config;
  const config = mergeSettings(admin, user);
  assert.deepEqual(plain(config.other[0]), { url: "https://deploy.acme.com/", off: [], extra: ["promote", "join"], ignore: [], skip: [] });

  const isRisky = (href, label) => riskChecker("other", findProdMatch(config, href).rules)(label);
  assert.equal(isRisky("https://deploy.acme.com/a", "Deploy"), true);
  assert.equal(isRisky("https://admin.acme.com/a", "Close"), true);
  assert.equal(isRisky("https://deploy.acme.com/a", "Close"), false);
});

test("findSiteRules looks up rules without creating entries", () => {
  const config = withDefaults(validateSettings({ other: [{ url: "https://admin.acme.com/" }] }).config);
  assert.equal(findSiteRules(config, "gcp"), config.gcp);
  assert.equal(findSiteRules(config, "other", "https://admin.acme.com/"), config.other[0]);
  assert.equal(findSiteRules(config, "other", "https://missing.acme.com/"), undefined);
  assert.equal(config.other.length, 1);
});

test("ensureSiteRules returns an existing site entry or creates one", () => {
  const config = withDefaults(validateSettings({ other: [{ url: "https://admin.acme.com/" }] }).config);
  ensureSiteRules(config, "other", "https://admin.acme.com/").ignore.push("close");
  ensureSiteRules(config, "other", "https://new.acme.com/").ignore.push("x");
  assert.deepEqual(plain(config.other.map((entry) => [entry.url, entry.ignore])), [
    ["https://admin.acme.com/", ["close"]],
    ["https://new.acme.com/", ["x"]],
  ]);
});

test("the old shared Other-sites format migrates to one entry per URL", () => {
  const { config } = validateSettings({ other: { urls: ["https://a.acme.com/", "https://b.acme.com/"], extra: ["join"], off: ["save"] } });
  assert.deepEqual(plain(config.other), [
    { url: "https://a.acme.com/", off: ["save"], extra: ["join"] },
    { url: "https://b.acme.com/", off: ["save"], extra: ["join"] },
  ]);
});

test("quick edits in a row all keep their changes", async () => {
  storage.sync = {};
  storage.managed = {};
  await Promise.all([
    editUserSettings((user) => user.gcp.projects.push("first")),
    editUserSettings((user) => user.gcp.projects.push("second")),
    editUserSettings((user) => user.gcp.off.push("ssh")),
  ]);
  const { user } = await loadSettings();
  assert.deepEqual(plain(user.gcp.projects), ["first", "second"]);
  assert.deepEqual(plain(user.gcp.off), ["ssh"]);
});

test("loadSettings reports invalid admin policy instead of hiding it", async () => {
  storage.sync = {};
  storage.managed = { gcp: { projects: ["acme-prod"], off: ["nope"] }, typo: true };
  const { effective, adminErrors } = await loadSettings();
  assert.deepEqual(plain(effective.gcp.projects), ["acme-prod"]);
  assert.equal(adminErrors.length, 2);
});
