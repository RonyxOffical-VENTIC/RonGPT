# RonGPT

A self-hosted AI workspace: chat, documents, tables, artifacts, projects and files, with a guided installer and an admin dashboard.

**Developed by Ronyx · Powered by Magic Services**

No AI models, providers or API keys come preconfigured. After installation, an administrator connects providers and adds models under **Settings → AI**. Until then everything except AI features works, and the AI features explain that a provider is needed. RonGPT never shows simulated responses.

---

## Quick start

Requirements: **Node.js 22.13 or newer** (Node 24 recommended).

```bash
npm install
npm run build
npm start
```

The server prints a **setup key** on first start (also saved to `data/setup-token.txt`). Open `http://localhost:3000`, enter the key, and follow the installer.

For development with hot reload (API on :3000, UI on :5173):

```bash
npm run dev
```

Run the tests:

```bash
npm test
```

## Windows: installers and desktop app

```bash
npm run desktop:build
```

This produces two installers in `build/release/`:

| File | Purpose |
|---|---|
| `server/Server-Activation-RonGPT-Setup-<version>.exe` | Installs **Server Activation RonGPT** on the server PC. It contains Node.js, the RonGPT server and web client, and the desktop-app installer. The control panel starts/stops the server, shows its addresses and setup key, and handles the port, data folder, autostart with Windows, logs, installer reset and updates. |
| `client/RonGPT-Setup-<version>.exe` | Installs the **RonGPT** desktop app on workstations. It connects to the server and updates itself from it. Workstations can also download it from `http://<server>:<port>/download`. |

The default server address for the desktop app is set in `package.json` under `rongpt.defaultServerUrl` (currently `http://5.175.221.205:3100`). The server app uses port **3100** by default.

**Updates**
- *Desktop apps* update automatically from the RonGPT server (`/updates/client`). When you install a new Server Activation version, it ships the matching desktop app, and workstations pick it up.
- *Server Activation RonGPT* updates from the address entered in its settings ("Update address"). To publish an update, raise `version` in `package.json`, run `npm run desktop:build`, and upload `Server-Activation-RonGPT-Setup-<version>.exe`, its `.blockmap` and `latest.yml` from `build/release/server/` to that address.

The installers are not code-signed, so Windows SmartScreen shows a warning on first install ("More info → Run anyway"). A code-signing certificate removes this warning.

## Language

The interface is available in **German (default)** and **English**. The installer has a language switch, and the workspace default is set during installation. Each user can change their interface language under Settings → General. Server messages follow the user's language. Translations live in `shared/i18n/de.js`, and `npm test` checks that every text has a German translation.

## Installer

The wizard has eight steps. Every check and action runs on the server and reports what actually happened.

1. **Welcome.** Requires the one-time setup key, so only someone with server access can install.
2. **Requirements.** Checks the Node version, crypto support, packages, database drivers, writable directories, free disk space, memory, client build, environment, HTTPS and outbound DNS. You can't continue while a critical check fails.
3. **Environment.** App name, URL, environment, port and storage location (validated and write-tested).
4. **Database.** SQLite, PostgreSQL or MySQL/MariaDB with a real connection test (`SELECT 1` plus a create/drop probe). It can create a missing database if the credentials allow it.
5. **Administrator.** Password policy enforced; hashed with scrypt.
6. **Configuration.** Language, theme, timezone, registration, upload limit and privacy options.
7. **Installation.** Streams real progress: directories, secrets, connection, migrations, admin account, settings, lock.
8. **Complete.** Summary, sign-in and admin links.

After success the installer is **locked** (`data/install.lock`), and every installer endpoint returns 403. To reinstall, stop the server and run the reset on the host:

```bash
npm run installer:reset
```

This removes `install.lock` and `config.json` but keeps your database and files. Pass `--purge-sqlite` to also delete a SQLite database.

## Connecting AI

**Settings → AI** (or **Admin → AI providers**):

1. **Add provider.** Pick the API protocol:
   - **OpenAI-compatible:** any endpoint implementing Chat Completions (hosted APIs, gateways, local servers). Paths, timeout and custom headers are configurable.
   - **Anthropic Messages API:** endpoints implementing that protocol.
2. **Test.** Calls the provider's model-listing endpoint and shows the identifiers it reports. Click one to prefill a model.
3. **Add models.** Set the display name, the exact identifier, context window, max output tokens, temperature, an optional endpoint override and capabilities.
4. **Test a model.** Sends a minimal real prompt and records the actual result.

API keys and custom headers are encrypted with AES-256-GCM and are never sent to the browser. Capabilities are metadata you control. RonGPT uses **Vision** to decide whether to send images, and never claims a capability on a model's behalf.

To support another protocol, add an adapter in `server/ai/adapters/` that implements `testConnection()` and `streamChat()`, then register it in `server/ai/registry.js`.

## Features

- **Chat:** streaming replies, stop, regenerate, edit-and-resubmit, copy, feedback, Markdown, syntax highlighting, tables, KaTeX math, attachments (drag/drop/paste), a per-chat model picker, pin/rename/archive/delete, and Markdown export.
- **Artifacts:** HTML, React (JSX/TSX), SVG, Markdown and code, with live preview, split view, device widths, templates, version history with restore, and download. Previews run in an `<iframe sandbox="allow-scripts">` with an opaque origin and a CSP that forbids network access, so artifact code can't reach your session or the API.
- **Documents:** full-screen rich-text editor (headings, lists, quotes, links, tables, code blocks, undo/redo), outline, word/character count, autosave, focus mode, import (MD/TXT/HTML), export (MD/HTML/TXT/print to PDF) and AI actions (rewrite, summarize, expand, shorten, improve, translate, explain, continue).
- **Tables:** virtualized grid, keyboard navigation, range selection, copy/paste with other spreadsheets, sort, filter, search, column types and resizing, undo/redo, CSV/TSV import, CSV/TSV/JSON/Markdown export, and AI analysis and transformation.
- **Projects:** a description, instructions (added to every project chat), and their own chats, documents, tables, files and artifacts. Readable project files are included as knowledge in project chats.
- **Files:** upload, drag/drop, preview (images, PDF, text), download, rename, move, re-extract, storage overview, and attach to chat. Text, Markdown, CSV, JSON, HTML and source code are read for AI context. PDF/DOCX/XLSX are stored but marked as *not readable*, because no parser is installed. Executables are blocked.
- **Search:** global search across all content, with filters, a command palette (Ctrl K) and recent searches.
- **Settings:** general, AI, personalization, chats, projects, documents, files, privacy (export, deletion), security (password, sessions), account and about.
- **Admin:** overview with live counts, database, storage, system and installation status; users (create, roles, disable, reset links, revoke sessions, delete); a role and permission matrix; AI providers; configuration; security policy; and audit and system logs.

## Security

- Passwords hashed with scrypt (N=32768); timing-safe comparison
- HttpOnly, SameSite=Lax session cookies (Secure over HTTPS); sliding expiry; "remember me"
- Double-submit CSRF token on all state-changing requests
- Rate limiting on sign-in, registration, password reset and the installer
- Server-side permission checks on every route; data scoped to its owner
- Strict CSP, `nosniff`, frame and referrer policies; sanitized Markdown (DOMPurify)
- Uploads: size limit, blocked executables, server-generated file names, downloads served as attachments; only raster images and PDFs are served inline
- Secrets encrypted at rest; master key in `data/secret.key` or `RONGPT_SECRET`
- Installer protected by a setup key and locked after installation

**Password reset:** this installation doesn't send email. A "forgot password" request is recorded in the audit log, and an administrator creates a one-time reset link under **Admin → Users**.

## Deployment notes

- Set `NODE_ENV=production` and serve over HTTPS behind a reverse proxy. Set `RONGPT_TRUST_PROXY=true` when you do.
- Back up the data directory (`config.json`, `secret.key`, uploads, and the SQLite database if used). Without `secret.key` (or the same `RONGPT_SECRET`), stored API keys can't be decrypted.
- Environment overrides are listed in `.env.example`.

## Project layout

```
server/            Express API
  index.js         entry point (installer mode → application mode)
  installer/       requirement checks and installation routes
  db/              adapter (SQLite/PostgreSQL/MySQL), schema, migrations
  ai/              provider registry, protocol adapters, context building
  routes/          auth, conversations, providers, workspace, files, search, admin, ai
  sandbox.js       isolated artifact runtime
client/            React + Vite UI
scripts/           dev runner, installer reset
tests/             node:test suite
```

The interface is currently in English. The language setting controls date and number formatting, and the response-language preference controls the language of AI replies.
