# Youjula Workbench Obsidian Plugin (`AGENTS.md`)

Source map and dependency rules. See [the contributor guide](../../CONTRIBUTING.md) before running checks.

## 1. Task Routing Table

| Task Area | Target / Doc | Notes |
|---|---|---|
| Canvas UI, paste, unsorted & trash drawers | `src/modules/canvas/` | UI via `index.ts`; pure logic via `model.ts` |
| Timeline view, heatmap, daily notes | `src/modules/timeline/` | Service/UI via `index.ts`; pure model via `model.ts` |
| AI Console, C4 tabs, discussions | `src/modules/console/` | UI/context via `index.ts`; services/models via `model.ts` |
| Vault store, backup/restore, trash/undo | `src/modules/vault/` | Pure TS; sole entrypoint `src/modules/vault/index.ts` |
| Link preview scraping & SSRF guard | `src/modules/link-preview/` | Pure TS (zero `cheerio`); sole entrypoint `src/modules/link-preview/index.ts` |
| Shared canvas engine & domain model | `src/core/` | Read `src/core/UPSTREAM.md` & `src/core/PATCHES.md`; keep `// yj-patch:` exact |
| Host bridge, ItemView, Douyin/HTTP fetcher | `src/app/` & `src/main.ts` | Sole `app` entrypoint `src/app/index.ts` |
| Pure host runtime & settings schema | `src/shared/` | Zero `obsidian`/React imports; sole entrypoint `src/shared/index.ts` |
| Visual tokens, colors, layout rules | [DESIGN.md](DESIGN.md) | Single source of truth for UI visuals (`v2.3`); read before UI/CSS work |
| Install, cold backup, upgrade, Stable/Canary | [INSTALL-AND-RELEASE.md](docs/INSTALL-AND-RELEASE.md) | Dual-track release, backup/restore CLI, rollback & uninstall guide |

## 2. Architecture Boundaries (Enforced by `npm run check-arch`)

- **5-Layer Rank DAG** (downward only): `main (4)` -> `app (3)` -> `modules (2)` -> `core (1)` -> `shared (0)` (`obsidian` imports allowed only in `main` & `app`).
- **Module DAG** (`src/modules/`): `canvas` -> `timeline`, `console`, `vault` | `timeline` -> `vault` | `console` -> `vault` | `vault` & `link-preview` are leaves.
- **Controlled Entrypoints**: Cross-layer/cross-module imports must use `index.ts`, `model.ts`, `src/core/domain.ts`, or `src/core/link-card.ts`.
- **Pure-Logic Closure**: `src/core/domain.ts`, `src/core/link-card.ts`, `src/shared/index.ts`, `src/modules/vault/index.ts`, `src/modules/link-preview/index.ts`, and module `model.ts` must never transitively import `.tsx`, `react`, `react-dom`, `obsidian`, `@xyflow/react`, or `lucide-react`.
- **Hard Ratchets**: Zero banned heavy deps (`cheerio`, `react-markdown`, `pdfjs-dist`, `puppeteer`, `playwright`, `playwright-core`, `mermaid`, `dagre`, `elkjs`); zero new TS/TSX > 500 lines & legacy ceilings never grow; `// yj-patch:` exact match; `dist/main.js <= 2,500,000 B` (warn > `2,000,000 B`).
- **CSS & `.gitignore` Hygiene**: Assemble CSS only through `src/styles/index.css` (20 `@import`s); zero `.css` imports from TS/TSX; scope selectors under `.youjula-*`, `.yj-*`, or `.workspace-leaf-content[data-type="youjula-*"]`. Under `src/`, never create dirs named `data`, `attachments`, `backup`, `backups`, `dist`, `browser-profile`, `node_modules` or files matching `*secret*`, `*credential*`, `.env*`.

## 开发约定

- **快测**：`node --test tests/{target}.test.mjs`
- **重测**：`npm run verify-all && npm run verify-backup-restore`
- **门禁**：`npm run typecheck && npm test && npm run build && npm run check-arch && npm run release-pack`
- **高风险**：`src/modules/vault/**`、`src/core/frontend/application/workspace.ts`、`src/core/frontend/adapters/reactflow/Canvas.tsx`、`src/core/shared/contracts/commands.ts`、`src/modules/link-preview/**`、`src/modules/console/ai-provider.ts`、`src/modules/timeline/timeline-vault-io.ts`、`src/app/workbench-view.ts`、`scripts/vault-backup.mjs`、`scripts/release-pack.mjs`

Use disposable test vaults for desktop automation. Keep all local data and credentials out of version control.
