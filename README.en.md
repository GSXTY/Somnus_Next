# Somnus

Somnus is a Windows desktop workbench built on [DSH Desktop](https://github.com/anywhere-labs/deepseek-harness-desktop), tailored to ventilator-related business workflows.

> This project is a derivative of DSH Desktop (MIT, Copyright (c) 2026 Anywhere Labs). The original copyright notice and MIT license text are retained in [LICENSE](LICENSE); provenance and attribution are recorded in [NOTICE](NOTICE).

## Features

- **Account and sign-in**: signs in against the business server, keeps the session, and re-verifies automatically.
- **Sessions and AI tools**: data query, deep analysis, waveform detection.
- **Document library**: personal documents (import, create, delete) and shared documents, with previews for common formats.
- **Feedback workspace**: raw feedback list, AI summaries, filters, and bulk handling.
- **Session management**: archive and delete session records.

## Layout

| Path | Description |
| --- | --- |
| `company/backend/` | Python backend (FastAPI) and data tools |
| `company/plugins-ui/` | Product UI plugins (login, account, documents, feedback, diagnostics, session delete, …) |
| `company/page_design/` | Page designs and shared React components |
| `dsh-desktop-next/` | Electron desktop shell and packaging configuration |
| `dsh-plugin-desktop/`, `dsh-plugin-desktop-beta/` | Upstream desktop plugins |
| `dsh-community-market/`, `dsh-community-fabric/` | Upstream community market |
| `scripts/` | Build and packaging scripts |
| `docs/` | Project documentation |

## Build

Requires Windows, Node 24.22.3 and Yarn 4.

```powershell
corepack yarn install

# Build the product plugins
node scripts/build-plugins.mjs

# Only when the Python backend changed: freeze it
node company/backend/freeze.mjs

# Build the Windows installer
corepack yarn workspace dsh-desktop-next dist:win
```

The artifact lands under `dsh-desktop-next/dist/`.

## License

MIT — see [LICENSE](LICENSE). Upstream attribution is in [NOTICE](NOTICE).
