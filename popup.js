const app = document.getElementById("app");

function decode(segment) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

// ---- Scopes: how much of a site "Mark as prod" covers ----

// Offers the whole server plus each folder/job level in a Jenkins URL like /job/a/job/b/42/.
function jenkinsScopes(url) {
  const parts = url.pathname.split("/").filter(Boolean);
  const firstJob = parts.indexOf("job");
  let path = firstJob > 0 ? `/${parts.slice(0, firstJob).join("/")}` : "";
  const scopes = [{ label: "Whole server", value: `${url.origin}${path}/` }];
  if (firstJob === -1) return scopes;

  const names = [];
  for (let i = firstJob; parts[i] === "job" && parts[i + 1]; i += 2) {
    names.push(decode(parts[i + 1]));
    path += `/job/${parts[i + 1]}`;
    scopes.push({ label: names.join(" › "), value: `${url.origin}${path}/` });
  }
  return scopes;
}

function siteScopes(url) {
  const scopes = [{ label: "Whole site", value: `${url.origin}/` }];
  if (url.pathname !== "/") scopes.push({ label: "This page only", value: url.origin + url.pathname });
  return scopes;
}

// ---- Settings helpers ----

function isAdminUrl(admin, prod) {
  return prod.site === "jenkins"
    ? Boolean(admin.jenkins?.urls?.includes(prod.match))
    : Boolean(admin.other?.some((entry) => entry.url === prod.match));
}

function unmarkUrl(user, href) {
  user.jenkins.urls = user.jenkins.urls.filter((entry) => !entryMatchesUrl(entry, href));
  user.other = user.other.filter((entry) => !entryMatchesUrl(entry.url, href));
}

// ---- Building blocks ----

function card(title, value, ...body) {
  return h("div", { className: "card" },
    h("h3", { textContent: title }),
    h("p", { className: "value", textContent: value }),
    ...body,
  );
}

function markedState(locked, unmark) {
  return h("div", { className: "stack" },
    h("span", { className: "status", textContent: "Marked as prod" }),
    locked
      ? h("p", { className: "muted", textContent: "🔒 Set by your organization." })
      : h("div", {}, h("button", { textContent: "Unmark", onclick: () => editUserSettings(unmark) })),
  );
}

function unmarkedState(mark, ...choices) {
  return h("div", { className: "stack" },
    h("span", { className: "status safe", textContent: "Not marked as prod" }),
    ...choices,
    h("button", { className: "primary", textContent: "Mark as prod", onclick: () => editUserSettings(mark) }),
  );
}

function scopePicker(site, url, scopes, selected, save) {
  const mark = (user) => save(user, app.querySelector('input[name="scope"]:checked').value);
  return card(SITES[site].name, url.host + url.pathname, unmarkedState(mark,
    scopes.map((scope) => h("label", { className: "choice", title: scope.value },
      h("input", { type: "radio", name: "scope", value: scope.value, checked: scope === selected }),
      scope.label,
    )),
  ));
}

// ---- Views ----

function gcpView(url, admin, effective) {
  const project = url.searchParams.get("project");
  if (!project) {
    return h("p", { className: "muted", textContent: "Open a project in the console to mark it as prod." });
  }
  const state = effective.gcp.projects.includes(project)
    ? markedState(admin.gcp?.projects?.includes(project), (user) => {
      user.gcp.projects = user.gcp.projects.filter((entry) => entry !== project);
    })
    : unmarkedState((user) => user.gcp.projects.push(project));
  return card("Google Cloud project", project, state);
}

function markedUrlView(prod, url, admin) {
  return card(SITES[prod.site].name, url.host + url.pathname,
    markedState(isAdminUrl(admin, prod), (user) => unmarkUrl(user, url.href)));
}

function jenkinsView(url) {
  const scopes = jenkinsScopes(url);
  return scopePicker("jenkins", url, scopes, scopes[1] ?? scopes[0], (user, value) => user.jenkins.urls.push(value));
}

function otherSiteView(url) {
  const scopes = siteScopes(url);
  return scopePicker("other", url, scopes, scopes[0], (user, value) => ensureSiteRules(user, "other", value));
}

function statusView(url, isJenkins, admin, effective) {
  if (!url || !["http:", "https:"].includes(url.protocol)) {
    return h("p", { className: "muted", textContent: "ProdLock doesn't run on this page." });
  }
  if (url.hostname === GCP_HOST) return gcpView(url, admin, effective);
  const prod = findProdMatch(effective, url.href);
  if (prod) return markedUrlView(prod, url, admin);
  return isJenkins ? jenkinsView(url) : otherSiteView(url);
}

async function isJenkinsTab(tab) {
  try {
    return (await chrome.tabs.sendMessage(tab.id, "isJenkins", { frameId: 0 })) === true;
  } catch {
    return false;
  }
}

async function render() {
  const [[tab], { admin, effective }] = await Promise.all([
    chrome.tabs.query({ active: true, currentWindow: true }),
    loadSettings(),
  ]);
  const isJenkins = tab ? await isJenkinsTab(tab) : false;
  app.replaceChildren(
    h("h1", { textContent: "ProdLock" }),
    statusView(parseUrl(tab?.url), isJenkins, admin, effective),
    h("div", {}, h("button", { className: "link", textContent: "All settings", onclick: () => chrome.runtime.openOptionsPage() })),
  );
}

onSettingsChange(render);
render();
