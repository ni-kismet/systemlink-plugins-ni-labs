# @ni-kismet/systemlink-plugins-ni-labs

This repository is a source repo for NI Labs plugins that are distributed through the Plugin Manager for SystemLink catalog.

It is set up to:

- build one or more plugin payloads from this repo
- package each plugin as a `.nipkg` with embedded Plugin Manager metadata
- publish the reviewed `.nipkg` as a GitHub release asset in this repo
- dispatch a thin submission manifest to `ni-kismet/systemlink-plugin-manager`

## Repository layout

```text
.
├── .github/workflows/publish-to-plugin-manager.yml
├── plugins/
│   ├── atml-file-manager/
│   │   ├── nipkg.config.json
│   │   ├── package.json
│   │   └── webapp/
│   ├── ni-labs-asset-calibration-alarms-notification/
│   │   ├── notebook/
│   │   ├── nipkg.config.json
│   │   └── package.json
│   ├── ni-labs-welcome/
│   │   ├── app/
│   │   ├── nipkg.config.json
│   │   └── package.json
│   ├── node-license-management/
│   │   ├── src/
│   │   ├── nipkg.config.json
│   │   └── package.json
│   └── work-item-kanban-board-webapp/
│       ├── app/
│       ├── nipkg.config.json
│       └── package.json
└── scripts/
    ├── build-plugin-package.mjs
    ├── build-plugin-payload.mjs
    ├── create-submission-manifest.mjs
    ├── list-plugins.mjs
    └── verify-plugin-package.mjs
```

## How publishing works

Each plugin lives under `plugins/<plugin-name>/` and must provide:

- a plugin payload directory such as `app/` for webapps or `notebook/` for notebooks
- a `package.json` with at least a `build` script
- a `nipkg.config.json` containing the package metadata that will be embedded into the `.nipkg`

Each plugin package script should also verify the generated archive before publication so malformed `.nipkg` files are caught locally and in CI.

The `xbPlugin` value in `nipkg.config.json` identifies the Plugin Manager resource type. For example:

- `webapp` packages a browser application payload
- `notebook` packages one or more `.ipynb` files and exposes them as installable notebook content

The GitHub Actions workflow:

1. discovers plugins from `plugins/*/nipkg.config.json`
2. builds and packages the selected plugin(s)
3. computes a thin submission manifest with `schemaVersion`, `nipkgFile`, `sha256`, `sourceRepo`, `releaseTag`, and `sourceCommit`
4. uploads the `.nipkg` to a GitHub release in this repo
5. sends a `repository_dispatch` event to `ni-kismet/systemlink-plugin-manager`

## Required secret

Create a classic PAT with `repo` scope and store it in this repository as:

- `PLUGIN_MANAGER_DISPATCH_TOKEN`

That token is used only to dispatch the submission event to the app-store repository.

## Local development

Install dependencies at the repo root:

Use Node.js 24 or newer and npm 11.19.1 (also pinned in the publishing workflow).
Angular and its NI wrapper libraries stay on their compatible Angular 20 release
lines; the lockfile includes their latest compatible security patches.

```bash
npm ci
```

Build all plugins:

```bash
npm run build
```

Package all plugins:

```bash
npm run package
```

Build the thin submission manifest for a plugin:

```bash
npm run submission-manifest --workspace @ni-kismet/ni-labs-welcome
```

## Adding a new plugin

1. Copy a similar plugin under `plugins/` that matches your payload type
2. Update that plugin's `package.json`
3. Update `nipkg.config.json` with the real package metadata
4. Replace the contents of the payload directory such as `app/` or `notebook/`
5. Commit the change and merge it into `main`. The workflow builds and submits
   each changed plugin. Each updated plugin must have a new version in
   `nipkg.config.json` and a release tag that does not already exist. A missing
   version bump stops the entire run. Deleted plugins are ignored. Changes
   outside `plugins/` do not trigger publication.

You can also push a tag matching `<package>-v<version>` to publish a single
plugin release, or run the `Publish to Plugin Manager` workflow manually. If an
automatic run creates a release but submission fails, submit that existing
release manually instead of rerunning the automatic job.

To submit an existing release without rebuilding a plugin in this repository, run the
same workflow manually with `release_tag` set. The release must contain exactly one
CycloneDX SBOM (`*.cyclonedx.json`) and one SPDX SBOM (`*.spdx.json`) in addition to
the `.nipkg`. The workflow downloads the only `.nipkg` asset from that release,
verifies its SHA256, and dispatches the submission PR. Releases with multiple `.nipkg`
assets are rejected because a single SBOM pair cannot reliably identify which package
it describes. You can also provide the 40-character build commit as `source_commit`
for provenance.

## Tag convention

Per-plugin release tags use this format:

```text
<package-name>-v<semver>
```

For example:

```text
ni-labs-welcome-v0.1.0
```

The workflow filters plugins by that tag automatically on tag pushes.
