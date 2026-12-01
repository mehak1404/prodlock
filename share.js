const importDialog = document.getElementById("import-dialog");

const FIELD_LABELS = {
  projects: "prod projects",
  urls: "prod URLs",
  extra: "also guard",
  ignore: "never guard",
  skip: "skipped buttons",
};

async function exportSettings() {
  const { user } = await loadSettings();
  const blob = new Blob([JSON.stringify(withDefaults(user), null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  h("a", { href: url, download: "prodlock.json" }).click();
  setTimeout(() => URL.revokeObjectURL(url));
}

async function previewImport(file) {
  let raw;
  try {
    raw = JSON.parse(await file.text());
  } catch {
    showImportDialog({ title: "Can't import this file", errors: ["It isn't valid JSON."] });
    return;
  }
  if (!isPlainObject(raw)) {
    showImportDialog({ title: "Can't import this file", errors: ["Settings must be a JSON object."] });
    return;
  }
  const { config, errors } = validateSettings(raw);
  const next = withDefaults(config);
  const { user } = await loadSettings();
  showImportDialog({
    title: "Import these settings?",
    changes: describeChanges(withDefaults(user), next),
    errors,
    onConfirm: () => saveUserSettings(next),
  });
}

function showImportDialog({ title, changes = [], errors = [], onConfirm }) {
  importDialog.replaceChildren(
    h("div", { className: "stack" },
      h("h2", { textContent: title }),
      changes.length > 0 && h("ul", {}, changes.map(({ text, warn }) => h("li", { className: warn ? "warn" : "", textContent: text }))),
      onConfirm && changes.length === 0 && h("p", { className: "muted", textContent: "This file matches your current settings." }),
      errors.length > 0 && h("div", { className: "stack" },
        h("p", { className: "muted", textContent: "Skipped:" }),
        h("ul", { className: "muted" }, errors.map((error) => h("li", { textContent: error }))),
      ),
      h("div", { className: "row end" },
        h("button", { textContent: onConfirm ? "Cancel" : "Close", onclick: () => importDialog.close() }),
        onConfirm && h("button", {
          className: "primary",
          textContent: "Replace my settings",
          onclick: async () => {
            await onConfirm();
            importDialog.close();
          },
        }),
      ),
    ),
  );
  importDialog.showModal();
}


// Each change is { text, warn }. `warn` marks changes that make guarding weaker; they show in red.

function describeChanges(current, next) {
  const changes = [];
  if (current.confirmWord !== next.confirmWord) {
    changes.push({ text: `Confirm word: "${current.confirmWord}" → "${next.confirmWord}"` });
  }
  for (const [site, { name, matchField }] of Object.entries(SITES)) {
    if (!hasPerUrlRules(site)) {
      describeList(changes, name, matchField, current[site][matchField], next[site][matchField]);
      describeRules(changes, site, name, current[site], next[site]);
      continue;
    }
    const before = new Map(current[site].map((entry) => [entry.url, entry]));
    for (const entry of next[site]) {
      if (before.has(entry.url)) describeRules(changes, site, `${name} ${entry.url}`, before.get(entry.url), entry);
      else changes.push({ text: `${name}: adds ${entry.url}` });
      before.delete(entry.url);
    }
    for (const url of before.keys()) changes.push({ text: `${name}: removes ${url}`, warn: true });
  }
  return changes;
}

function describeRules(changes, site, label, current, next) {
  const groupLabel = (id) => SITES[site].groups.find((group) => group.id === id).label;
  const stopped = difference(current.off, next.off);
  const started = difference(next.off, current.off);
  if (stopped.length) changes.push({ text: `${label}: stops guarding ${stopped.map(groupLabel).join(", ")}`, warn: true });
  if (started.length) changes.push({ text: `${label}: starts guarding ${started.map(groupLabel).join(", ")}` });
  describeList(changes, label, "extra", current.extra, next.extra);
  describeList(changes, label, "ignore", current.ignore, next.ignore);
  describeList(changes, label, "skip", current.skip, next.skip);
}

function describeList(changes, label, field, current, next) {
  const added = difference(current, next);
  const removed = difference(next, current);
  const weakens = field === "ignore" || field === "skip";
  if (added.length) changes.push({ text: `${label} ${FIELD_LABELS[field]}: adds ${added.join(", ")}`, warn: weakens });
  if (removed.length) changes.push({ text: `${label} ${FIELD_LABELS[field]}: removes ${removed.join(", ")}`, warn: !weakens });
}

// Values in `to` that are not in `from`.
function difference(from, to) {
  return to.filter((value) => !from.includes(value));
}
