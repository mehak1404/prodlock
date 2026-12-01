# ProdLock

A Chrome extension that stops you from clicking the wrong thing on production.

On a prod page you get a red **PRODUCTION** banner. Before a risky click (delete, restart, deploy, build…) you have to type `prod` to continue.

Works with the Google Cloud console, Jenkins, and any other site you add.

## Install

1. Clone or download this repo.
2. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and pick the folder.

## Use it

1. Open a prod page: a Google Cloud project, a Jenkins job, or a deploy dashboard.
2. Click the ProdLock icon in the toolbar, then **Mark as prod**.

That's all. Every risky action is guarded by default.

## Fine-tuning

Open **Settings** from the toolbar icon.

- **Guard these actions:** turn groups like Delete or Deploy on or off.
- **Also guard:** extra words to guard, e.g. `failover`.
- **Never guard:** buttons containing these words are never guarded, e.g. `view logs`.
- **Skipped buttons:** buttons with exactly this label are never guarded. "Don't ask for this button" adds here.
- **Recent clicks:** the buttons you clicked on prod, with one-click Guard or Skip.

Prod URLs can be a prefix (`ci.acme.com/job/prod/`) or a regex in slashes (`/deploy-.*-prod/`).

## Share with your team

**Export** your settings to a file. Teammates **Import** it, see what will change, and confirm.

Settings file format:

```json
{
  "confirmWord": "prod",
  "gcp": { "projects": ["acme-prod-123"], "off": ["ssh"], "extra": ["failover"] },
  "jenkins": { "urls": ["https://ci.acme.com/job/prod/"] },
  "other": [{ "url": "https://deploy.acme.com/", "skip": ["view logs"] }]
}
```

Every field is optional. Each site can have `off`, `extra`, `ignore` and `skip`. The `off` group names are listed in `sites.js`.

## Push settings to a whole company

IT can push the same JSON (without `confirmWord`, which stays personal) through Chrome policy. Pushed entries show a 🔒 and can't be removed by users.

- **Google Admin console:** Devices → Chrome → Apps & extensions → ProdLock → *Policy for extensions*. Wrap each top-level key in `{"Value": …}`:
  ```json
  { "gcp": { "Value": { "projects": ["acme-prod-123"] } } }
  ```
- **Windows, macOS, Linux:** set it as the extension's `3rdparty` policy (registry, MDM profile, or `/etc/opt/chrome/policies/managed/`).

Check `chrome://policy` to see that it arrived. Anything invalid in the policy is listed on the Settings page.

## Privacy

Nothing is collected or sent anywhere. Settings stay in your Chrome profile. See [PRIVACY.md](PRIVACY.md).

The extension runs on all sites because your prod URLs could be anywhere.

## Limits

ProdLock is a safety net, not access control. Keep your IAM and Jenkins permissions.

It won't catch:

- `gcloud`, `kubectl` or API calls
- buttons whose text isn't in the word lists, or UIs in other languages (add words with **Also guard**)
- apps that act on mouse-down instead of click, and Cloud Shell

## Development

Plain JavaScript, no build step, no dependencies. Run the tests with Node 18+:

```sh
node --test
```

## License

MIT. See [LICENSE](LICENSE).
