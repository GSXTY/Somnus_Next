# Somnus

Somnus is a Windows desktop workbench for ventilator-related business workflows, built on DSH Next Desktop, combining AI sessions, local documents, read-only business queries, team feedback, and waveform analysis.

## Build from source

Requirements: Windows, Node 24.22.3, Yarn 4 (enabled through corepack), Git, Python 3.13 (only when freezing the backend).

```powershell
git clone --recurse-submodules https://github.com/GSXTY/Somnus_Next.git
cd Somnus_Next
corepack yarn install

# Build the product plugins
node scripts/build-plugins.mjs

# First build or when the Python backend changed: freeze it (needs Python 3.13 and PyInstaller)
node company/backend/freeze.mjs

# Build the Windows installer
corepack yarn workspace dsh-desktop-next dist:win
```

The artifact lands under `dsh-desktop-next/dist/`.

## Download and use

Accounts and shared services are provided by your administrator. Sign-in state, sessions, and documents are stored locally; do not commit production credentials, personal configuration, raw chat logs, or feedback data.

## Features

- **Account and sign-in**: signs in against the business server, keeps the session, and re-verifies automatically.
- **Sessions and AI tools**: data query, deep analysis, waveform detection.
- **Document library**: personal documents (import, create, delete) and shared documents, with previews for common formats.
- **Feedback workspace**: raw feedback list, AI summaries, filters, and bulk handling.
- **Session management**: archive and delete session records.

## Layout

| Area | Source location |
| --- | --- |
| Electron desktop shell and packaging | `dsh-desktop-next/` |
| Python backend and data tools | `company/backend/` |
| Product UI plugins | `company/plugins-ui/` |
| Page designs and shared components | `company/page_design/` |
| Build and packaging scripts | `scripts/` |
| Upstream DSH Next workspaces | `dsh-plugin-desktop*/`, `dsh-community-*`, `vendor/` |

## License and provenance

MIT — see [LICENSE](LICENSE). This project is a derivative of DSH Desktop (MIT, Copyright (c) 2026 Anywhere Labs); provenance is recorded in [NOTICE](NOTICE).
