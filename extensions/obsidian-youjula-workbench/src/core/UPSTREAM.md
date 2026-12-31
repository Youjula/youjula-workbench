# Upstream Source Incorporation (`src/core/`)

- **Upstream Repository Path**: `workbench/preview/link-preview-integration/`
- **Origin**: This project grew out of an earlier internal prototype. Its history is not part of the public repository.
- **Current source**: The plugin maintains its own copy in `src/core/`. The table below preserves the original file mapping.

## Incorporated Source Files (42 files)

### `shared/` (8 files)
| Upstream Path (`workbench/preview/link-preview-integration/...`) | Core Path (`src/core/...`) |
|---|---|
| `shared/contracts/commands.ts` | `src/core/shared/contracts/commands.ts` |
| `shared/domain/discussion.ts` | `src/core/shared/domain/discussion.ts` |
| `shared/domain/files.ts` | `src/core/shared/domain/files.ts` |
| `shared/domain/frames.ts` | `src/core/shared/domain/frames.ts` |
| `shared/domain/geometry.ts` | `src/core/shared/domain/geometry.ts` |
| `shared/domain/links.ts` | `src/core/shared/domain/links.ts` |
| `shared/domain/model.ts` | `src/core/shared/domain/model.ts` |
| `shared/domain/readableFiles.ts` | `src/core/shared/domain/readableFiles.ts` |

### `frontend/` (33 files)
| Upstream Path (`workbench/preview/link-preview-integration/...`) | Core Path (`src/core/...`) |
|---|---|
| `frontend/adapters/reactflow/Canvas.tsx` | `src/core/frontend/adapters/reactflow/Canvas.tsx` |
| `frontend/adapters/reactflow/NodeControls.tsx` | `src/core/frontend/adapters/reactflow/NodeControls.tsx` |
| `frontend/adapters/reactflow/RelationEdge.tsx` | `src/core/frontend/adapters/reactflow/RelationEdge.tsx` |
| `frontend/adapters/reactflow/canvasKeyboard.ts` | `src/core/frontend/adapters/reactflow/canvasKeyboard.ts` |
| `frontend/adapters/reactflow/internalsBatch.ts` | `src/core/frontend/adapters/reactflow/internalsBatch.ts` |
| `frontend/adapters/reactflow/relationPath.ts` | `src/core/frontend/adapters/reactflow/relationPath.ts` |
| `frontend/application/attachmentReader.ts` | `src/core/frontend/application/attachmentReader.ts` |
| `frontend/application/canvasPreferences.ts` | `src/core/frontend/application/canvasPreferences.ts` |
| `frontend/application/collectionClipboard.ts` | `src/core/frontend/application/collectionClipboard.ts` |
| `frontend/application/context.tsx` | `src/core/frontend/application/context.tsx` |
| `frontend/application/draft.ts` | `src/core/frontend/application/draft.ts` |
| `frontend/application/expandedNode.ts` | `src/core/frontend/application/expandedNode.ts` |
| `frontend/application/linkCardLayout.ts` | `src/core/frontend/application/linkCardLayout.ts` |
| `frontend/application/linkImport.ts` | `src/core/frontend/application/linkImport.ts` |
| `frontend/application/nodeCapabilities.ts` | `src/core/frontend/application/nodeCapabilities.ts` |
| `frontend/application/titleDrafts.ts` | `src/core/frontend/application/titleDrafts.ts` |
| `frontend/application/upload.ts` | `src/core/frontend/application/upload.ts` |
| `frontend/application/workspace.ts` | `src/core/frontend/application/workspace.ts` |
| `frontend/composition/registry.ts` | `src/core/frontend/composition/registry.ts` |
| `frontend/features/DocumentCard.tsx` | `src/core/frontend/features/DocumentCard.tsx` |
| `frontend/features/FrameCard.tsx` | `src/core/frontend/features/FrameCard.tsx` |
| `frontend/features/Home.tsx` | `src/core/frontend/features/Home.tsx` |
| `frontend/features/ImageCard.tsx` | `src/core/frontend/features/ImageCard.tsx` |
| `frontend/features/LinkCard.tsx` | `src/core/frontend/features/LinkCard.tsx` |
| `frontend/features/LinkEntry.tsx` | `src/core/frontend/features/LinkEntry.tsx` |
| `frontend/features/MediaCard.tsx` | `src/core/frontend/features/MediaCard.tsx` |
| `frontend/features/NodeExpansion.tsx` | `src/core/frontend/features/NodeExpansion.tsx` |
| `frontend/features/NodePreview.tsx` | `src/core/frontend/features/NodePreview.tsx` |
| `frontend/features/NoteCard.tsx` | `src/core/frontend/features/NoteCard.tsx` |
| `frontend/features/ReadonlyTextCard.tsx` | `src/core/frontend/features/ReadonlyTextCard.tsx` |
| `frontend/features/example.ts` | `src/core/frontend/features/example.ts` |
| `frontend/features/nodes/NodeShell.tsx` | `src/core/frontend/features/nodes/NodeShell.tsx` |
| `frontend/shell/pointer.ts` | `src/core/frontend/shell/pointer.ts` |

### `server/` (1 file)
| Upstream Path (`workbench/preview/link-preview-integration/...`) | Core Path (`src/core/...`) |
|---|---|
| `server/link-card/parse.mjs` | `src/core/link-card/parse.mjs` (+ `src/core/link-card/parse.d.mts`) |

## Incorporated Pre-Scoped CSS (7 files)

All 7 upstream stylesheets were pre-scoped under `.youjula-workbench-root` (skipping `@keyframes`) using the PostCSS scoping rules from the legacy `buildScopedCss()` pipeline, with `position: fixed;` converted to `position: absolute;` in `cards.css` and `shell.css`.

*(Slimming pass: `frontend/application/draftJournal.ts` and `frontend/styles/draft-recovery.css` were removed because the plugin never attaches the browser-`localStorage` draft journal; vault-backed persistence is the sole draft store.)*

| Upstream Path | Core Path (`src/core/styles/...`) |
|---|---|
| `node_modules/@xyflow/react/dist/style.css` | `src/core/styles/xyflow-scoped.css` (retains MIT attribution header) |
| `frontend/styles/tokens.css` | `src/core/styles/tokens.css` |
| `frontend/styles/cards.css` | `src/core/styles/cards.css` |
| `frontend/styles/media-doc.css` | `src/core/styles/media-doc.css` |
| `frontend/styles/shell.css` | `src/core/styles/shell.css` |
| `frontend/styles/home.css` | `src/core/styles/home.css` |
| `frontend/styles/canvas-settings.css` | `src/core/styles/canvas-settings.css` |

## New Plugin-Owned Files in `src/core/`
- `src/core/frontend/application/viewportHost.ts` — Formal `ViewportHost` interface and `isViewportHost` type guard.
- `src/core/link-card/parse.d.mts` — TypeScript declaration file for `parse.mjs` (`moduleResolution: "Bundler"`).
