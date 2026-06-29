<div align="center">

# সমকলন · Somokolon

**A bilingual (বাংলা + English), offline-first desktop ERP for retail shops.**

Point of sale, inventory ledger, purchasing, customers & suppliers, daily reports, and local backups — packaged as a single self-contained installer per operating system.

[![Electron](https://img.shields.io/badge/Electron-2C2E3B?logo=electron&logoColor=9FEAF9)](https://www.electronjs.org/)
[![React](https://img.shields.io/badge/React_19-20232A?logo=react&logoColor=61DAFB)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript_5-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![SQLite](https://img.shields.io/badge/SQLite-003B57?logo=sqlite&logoColor=white)](https://www.sqlite.org/)
[![Prisma](https://img.shields.io/badge/Prisma_6-2D3748?logo=prisma&logoColor=white)](https://www.prisma.io/)
[![Offline first](https://img.shields.io/badge/Offline-first-0B6E4F)](#offline-first)

</div>

---

## Overview

**Somokolon (সমকলন)** is a desktop ERP built for a single Bangladeshi retail shop running on a single computer — the cashier's workstation. The entire interface is bilingual: switch between **বাংলা** and **English** at any time from the top bar, and every screen, label, and button follows along. Money is shown in Bangladeshi Taka (৳).

Everything the app needs ships inside the installer. You install it, launch it, create the first Admin account on the first-run screen, and start ringing up sales. There is no database server to configure, no internet connection required, and no cloud account.

## Features

- **Point of sale** — typeahead product search (no barcode scanner required, with scanner support as a fallback), split payments (cash / card / mobile), per-line discounts, customer attach, and keyboard-first checkout (F1–F9 shortcuts).
- **Inventory ledger** — `inventory_movements` is the source of truth; on-hand quantity is always the sum of its deltas. Manual stock adjustments are audited.
- **Purchasing** — record stock received from suppliers; each purchase commits atomically with its line items, inventory movements, and journal entry.
- **Customers & suppliers** — searchable, paginated directories with purchase history.
- **Reports** — daily and monthly sales, low-stock, and top-selling, each exportable to CSV and PDF.
- **Backups & recovery** — automatic daily snapshots via SQLite `VACUUM INTO`, manual backup-on-demand, and a guided restore + journal-replay flow.
- **Roles** — Admin and Cashier, enforced by a server-side RBAC matrix on every IPC channel.
- **Receipts** — ESC/POS thermal printing with HTML and PDF fallbacks, so a jammed printer never costs you a sale.

## Bilingual interface

Somokolon ships with full **Bangla** and **English** translations. The language toggle lives in the top bar (and on the login/setup screens) and your choice is remembered between sessions. The default language is Bangla. Bangla text renders with system-bundled fonts (Nirmala UI on Windows, Noto/Hind Siliguri elsewhere), so the app stays fully offline — no web fonts, no CDN.

## Offline-first

Every module operates fully offline. There are no outbound network calls for license checks, telemetry, updates, or feature gates. The target machine does **not** need any of the following:

- No Node.js installation — the Electron runtime is bundled.
- No Prisma CLI, SQLite CLI, or ODBC drivers — the engine and client ship inside the app.
- No system services or background daemons.
- No internet connection.

A supported desktop OS with enough disk space for the installer and the database is all it takes.

## Quickstart

1. Download the installer for your OS from the [Releases](https://github.com/shahriar-ahmed-seam/Somokolon-ERP/releases) page.
2. Run the installer (see the per-OS notes below if your OS shows an "unverified publisher" warning).
3. Launch the app. The first launch shows a brief migration screen, then the **Initial Admin Setup** screen.
4. Create your first Admin account (username + password), then log in.
5. You're on the home screen, with POS one click away.

## Per-OS install instructions

V1 builds are unsigned, so each OS shows a one-time warning you have to approve. After the first approval, subsequent launches do not prompt.

### Windows (`.exe`, NSIS)

1. Download `Somokolon-<version>-win-x64.exe`.
2. Double-click the installer.
3. **SmartScreen:** Windows may show "Windows protected your PC". Click **More info → Run anyway**.
4. Pick an install directory in the wizard and click **Install**.
5. Launch from the Start menu or desktop shortcut.

### macOS (`.dmg`)

1. Download `Somokolon-<version>-mac-x64.dmg` (Intel) or `Somokolon-<version>-mac-arm64.dmg` (Apple Silicon).
2. Double-click the `.dmg` to mount it.
3. Drag **Somokolon** into **Applications**.
4. **Gatekeeper:** open **System Settings → Privacy & Security**, find "Somokolon was blocked…", and click **Open Anyway**, then confirm with your password.

### Linux (`.AppImage`)

1. Download `Somokolon-<version>-linux-x64.AppImage`.
2. Make it executable: `chmod +x "Somokolon-<version>-linux-x64.AppImage"`
3. Run it: `./"Somokolon-<version>-linux-x64.AppImage"`

## First-run flow

1. The app creates `<userData>/shop.db` from the seeded template inside the installer — no database location, port, or credentials are requested.
2. A migration screen runs `prisma migrate deploy` (fast on a fresh install; the screen exists so future upgrades can report progress). Feature modules stay gated until migrations finish.
3. Because no users exist yet, the app routes to **Initial Admin Setup**. Create the first Admin here.
4. After creating the Admin, log in with those credentials.

Every later launch skips the template copy, runs the idempotent `prisma migrate deploy`, runs `PRAGMA integrity_check`, and routes straight to login.

## Where data lives

All persistent data lives under the OS-standard per-user data directory (`app.getPath('userData')`). Nothing is written to system directories.

| OS      | `<userData>` resolves to                          |
| ------- | ------------------------------------------------- |
| Windows | `%APPDATA%\Somokolon\`                            |
| macOS   | `~/Library/Application Support/Somokolon/`        |
| Linux   | `~/.config/Somokolon/`                            |

Inside `<userData>`:

- `shop.db` — the SQLite database (WAL mode, so `shop.db-wal` / `shop.db-shm` may sit alongside it; don't delete those).
- `backups/` — daily and manual snapshots named `shop-YYYY-MM-DD.db` (14 most recent kept by default).
- `receipts/` — PDF receipts written when ESC/POS and HTML printing both fail, named `INV-XXXXXX.pdf`.
- `logs/` — main-process logs.

Uninstalling preserves `<userData>` by default; reinstalling on top of it keeps your data intact.

## Backups & restore

Backups use SQLite `VACUUM INTO`, producing a fully consistent copy while writers stay open.

- **Automatic** — a snapshot on first launch each day, plus a configurable daily snapshot; retention keeps the 14 most recent (`Setting backup.retentionDays`).
- **Manual** — **Backups → Backup now** writes a fresh snapshot.
- **Restore** — **Backups → Restore**, pick a snapshot, confirm. The app copies it over `shop.db`, reopens the database, replays journal entries newer than the snapshot, and reloads. The previous database is kept as a safety copy before the swap.

Snapshots are standalone SQLite files — copy them to external storage for off-machine backups.

## Printer configuration

Receipts print through a three-stage chain: **ESC/POS** (USB / serial / network) → **HTML** (Electron `webContents.print()`) → **PDF** (`<userData>/receipts/INV-XXXXXX.pdf`).

Configure under **Printer settings** (Admin only): choose the connection kind, enter the target (USB device/printer name, serial port like `COM3`, or `host:port` like `192.168.1.50:9100`), and click **Test print**. Printing happens after the sale is committed, so an offline printer never costs a sale.

## Troubleshooting

- **Printer offline / test print fails** — verify power and connection, confirm the kind and target, ping network printers first, and check `<userData>/logs/`. The latest receipt may already be a PDF in `<userData>/receipts/`.
- **`integrity_check` failure on launch** — the app blocks the main window and offers recovery. Choose **Restore from latest snapshot** (recommended), or **Cancel** to inspect `shop.db` manually. If the latest snapshot also fails, copy an older one from `<userData>/backups/` over `<userData>/shop.db` while the app is closed.
- **Migration failure** — the app shows the migration name and error and offers the same recovery flow; restoring from the latest snapshot usually resolves it.
- **Setup screen reappears** — it only shows when no Admin exists. If it returns, `shop.db` was likely replaced or wiped; restore from a snapshot before creating a new Admin.

## For developers

### Prerequisites

- Node.js 20 LTS (see `.nvmrc`), npm 10+
- Native build tools (VS Build Tools on Windows, Xcode CLT on macOS, `build-essential` on Linux)

### Clone, install, develop

```bash
git clone https://github.com/shahriar-ahmed-seam/Somokolon-ERP.git somokolon-erp
cd somokolon-erp
npm install
npm run dev
```

### Common tasks

```bash
npm run typecheck         # type-check main, preload, renderer
npm run lint              # ESLint
npm run build             # dist/main, dist/preload, dist/renderer
npm run prisma:seed       # seed roles + default settings
npm run db:template       # rebuild resources/shop.db.template

npm test                  # unit + integration + property + e2e
npm run test:unit         # Vitest unit
npm run test:integration  # Vitest integration (real SQLite via Prisma)
npm run test:property     # Vitest + fast-check property suite
npm run test:e2e          # Playwright against the packaged app

npm run dist:win          # Windows NSIS .exe   (output in release/)
npm run dist:mac          # macOS DMG (x64 + arm64)
npm run dist:linux        # Linux AppImage
npm run build:full        # typecheck + lint + unit + build + dist
```

Because `better-sqlite3` is a native module, each installer must be produced on its target OS so the bundled binary matches the runtime ABI.

## Architecture

Full specifications live under `.kiro/specs/core-retail-erp/` (`requirements.md`, `design.md`, `tasks.md`). The four decisions everything hangs from:

1. **Single-writer main process** — the renderer never touches SQLite directly; every call goes through a typed IPC contract with auth, RBAC, and audit middleware.
2. **One transaction per business operation** — sales and purchases each commit as one Prisma `$transaction` covering parent row, line items, payments, inventory movements, and journal entry.
3. **Ledger-of-record for inventory** — `inventory_movements` is the truth; `inventory.on_hand` is a cache that equals the sum of deltas at every commit boundary.
4. **Append-only journals** — `journal_entries` and `audit_logs` are written but never updated or deleted. Recovery is "restore latest snapshot, replay journal forward."

### Tech stack

Electron · React 19 · TypeScript 5 · Vite / electron-vite · SQLite (WAL) via Prisma 6 + better-sqlite3 · Vitest + fast-check + Playwright · ESLint + Prettier · electron-builder.

## License

TBD.

---

<div align="center">
<sub>সমকলন · Somokolon — built for the Bangladeshi retail counter.</sub>
</div>

<!--
GitHub repository description:
সমকলন · Somokolon — a bilingual (Bangla + English), offline-first desktop retail ERP for Bangladeshi shops. POS, inventory ledger, purchasing, reports, and local backups in one self-contained installer.

GitHub topics / tags:
erp, retail, point-of-sale, pos, inventory-management, electron, react, typescript, sqlite, prisma, bangladesh, bangla, bilingual, offline-first, desktop-app, small-business
-->
