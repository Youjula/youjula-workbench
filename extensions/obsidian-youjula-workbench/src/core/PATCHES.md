# Baked Upstream Patches (`src/core/`)

This document records all **34 active patch rules** (38 file replacements across 9 active upstream files) originally applied at bundle time by `scripts/build.mjs`, plus Batch 0b, Phase 3A, Phase 3B, Phase 3C, Phase 3D, Natural UX Ergonomics, Performance Optimization, Phase 2 Stress/Slimming, Phase 3 UX Polish, Phase 4 Link Preview, Wave 0/1/2A Sub-Board adjustments, Live Frame + TODO Sync extensions, Embedded File Inline Edit + Universal Media Formats, DocumentCard Micro-Preview + Compact Card, UI Declutter, Sub-Board Deletion Lifecycle, State Decoupling, Boundary Hardening & Home Cleanup, Perf-100x Hot-Path Optimization, Slimming Consolidation, v1.0.1 Security & Invariant Hardening, v1.0.1 Desktop Acceptance Fixes, v1.0.1 Round 2 Gesture Release Fix, and v1.0.2 Plan A Link Card Speed, and M1 NoteCard Markdown Tables & C1 Project Cockpit Zone, and M2 Cockpit Inline CRUD, and M2 Semi-Auto Cockpit Digest, and M2.5 Vault Inbox, Fast Rule-Based Pre-Extract & Drift/Conflict Hints, and Atomic Cards Duplicate Contract, and Form 1 AI Morphing Capsule, DAW Take Layers, Vellum Slot & Group Frame AI Actions, and P0 Local CJK-BM25F Global Search & Clean Workbench Identity, and P1 Deterministic Spatial-Topological Artifact Convergence, Direct Raw Attachment Paths in External AI Bundle, Optional Example Boards, and Canvas GPU & Graph Cache Hot-Path Acceleration (**337** total `// yj-patch:` annotations in `src/core/`). Every patch site in `src/core/` is annotated with `// yj-patch: <label>` on the nearest TypeScript statement above the patch.

## 1. Active Build-Time Patches Baked Into `src/core/` (34 Rules)

| # | Label | File | Reason |
|---|---|---|---|
| 1 | `application/workspace.ts:fetch` | `src/core/frontend/application/workspace.ts` | Route `fetch()` through `hostFetch()` to dispatch `/api/*` requests to Obsidian `VaultStore` instead of browser network. |
| 2 | `application/attachmentReader.ts:fetch` | `src/core/frontend/application/attachmentReader.ts` | Route attachment `fetch()` through `hostFetch()` to read attachments from the local Obsidian vault. |
| 3 | `features/LinkCard.tsx:fetch` | `src/core/frontend/features/LinkCard.tsx` | (Superseded in Section 9 by `LinkCard:sharedPreviewCache` routing gallery and cover previews through shared `acquirePreviewObjectUrl` / `releasePreviewObjectUrl`.) |
| 4 | `features/DocumentCard.tsx:fetch` | `src/core/frontend/features/DocumentCard.tsx` | (Superseded in Section 8 by `DocumentCard:dropDocxXmlAndHoistMd`; `/api/attachments/:id/preview?format=docx-text` replaced by honest DOCX fallback to drop `@xmldom/xmldom`.) |
| 5 | `LinkCard:readHeightMargin` | `src/core/frontend/features/LinkCard.tsx` | Use `Math.ceil(natural.current.scrollHeight + footer.current.offsetHeight + 8)` to prevent sub-pixel vertical clipping on link cards inside Obsidian panes. |
| 6 | `linkImport:fitUnavailableToo` | `src/core/frontend/application/linkImport.ts` | Allow auto-sizing newly imported link cards even when link status settles as `"unavailable"`. |
| 7 | `linkImport:watchUnavailableVersion` | `src/core/frontend/application/linkImport.ts` | Track `owner.version` on `"unavailable"` link status so `fitNewLink` can settle unavailable cards. |
| 8 | `linkImport:hasPendingLinkAutoSize` | `src/core/frontend/application/linkImport.ts` | Export `hasPendingLinkAutoSize(w, nodes)` so `Canvas` disables viewport virtualization while newly imported links await auto-fit measurement. |
| 9 | `linkImport:notifyOnSameHeightAutoFit` | `src/core/frontend/application/linkImport.ts` | Call `w.notify()` when auto-fit height equals existing `placement.h` so pending UI state clears. |
| 10 | `DocumentCard:workerSrc` | `src/core/frontend/features/DocumentCard.tsx` | (Superseded in Section 9 by `DocumentCard:dropReactMarkdownAndPdfStub`; `react-pdf-stub.tsx` removed in favor of honest download fallback.) |
| 11 | `Canvas:importHasPendingLinkAutoSize` | `src/core/frontend/adapters/reactflow/Canvas.tsx` | Import `hasPendingLinkAutoSize` alongside `cancelLinkAutoSize`. |
| 12 | `Canvas:DataNodeSig` | `src/core/frontend/adapters/reactflow/Canvas.tsx` | Add `nodeSig?: string` to Flow node `Data` for memoized node equality checks. |
| 13 | `Canvas:CardNodeMemoOpen` | `src/core/frontend/adapters/reactflow/Canvas.tsx` | Wrap `CardNode` `memo(...)` opening with custom comparator argument. |
| 14 | `Canvas:CardNodeMemoClose` | `src/core/frontend/adapters/reactflow/Canvas.tsx` | Add `CardNode` memo comparator skipping redundant re-renders when selection, pending status, `nodeSig`, and card content fields are unchanged. |
| 15 | `Canvas:FrameNodeMemo` | `src/core/frontend/adapters/reactflow/Canvas.tsx` | Add `FrameNode` memo comparator keyed on `selected`, `nodeSig`, `title`, `frame`, and `frameResize`. |
| 16 | `Canvas:keyboardValidateDeps` | `src/core/frontend/adapters/reactflow/Canvas.tsx` | Add explicit dependency array `[keyboard, w.active, w.state, w.screen, w.writable, w.busy, w.selected]` to `keyboard.validate()` effect to avoid running on every render. |
| 17 | `Canvas:regionHelpers` | `src/core/frontend/adapters/reactflow/Canvas.tsx` | Add `data-yj-zoom-tier` (`far`/`mid`/`near`) and `data-yj-moving` DOM attribute helpers on `.canvas-region` for CSS zoom-tier styling without React re-renders. |
| 18 | `Canvas:menuHostResize` | `src/core/frontend/adapters/reactflow/Canvas.tsx` | Subscribe context menu positioning to `subscribeHostResize` in addition to `window` resize (Obsidian split pane resizes). |
| 19 | `Canvas:setNodesLookup` | `src/core/frontend/adapters/reactflow/Canvas.tsx` | Replace O(N^2) `w.cards.find` inside `setNodes` with an O(1) `Map` lookup (`cardById`) and preserve existing React Flow `measured` dimensions so `nodesInitialized` stays true for `fitView()`. |
| 20 | `Canvas:worldPositionMap` | `src/core/frontend/adapters/reactflow/Canvas.tsx` | Replace O(N^2) `worldPosition` scans with memoized `Map` lookup `resolveWorldPos`. |
| 21 | `Canvas:previewDragDedup` | `src/core/frontend/adapters/reactflow/Canvas.tsx` | Deduplicate `setFeedback` calls during drag using `feedbackSig` to avoid redundant React state updates. |
| 22 | `Canvas:displayNodeSig` | `src/core/frontend/adapters/reactflow/Canvas.tsx` | Compute `nodeSig` on each `display` node for `CardNode`/`FrameNode` memo comparison. |
| 23 | `Canvas:onlyRenderVisibleElements` | `src/core/frontend/adapters/reactflow/Canvas.tsx` | Enable `onlyRenderVisibleElements` for boards with `> 180` nodes when no pending link or pending auto-size needs offscreen DOM measurement. |
| 24 | `Canvas:LinkCard` | `src/core/frontend/adapters/reactflow/Canvas.tsx` | (Superseded in Section 9 by `LinkCard:foldObsidianL1Toolbar`; `LinkCard` renders L1 toolbar/drawer directly when `ToolsHost !== InlineToolsHost`.) |
| 25 | `Canvas:MiniMapPortal` | `src/core/frontend/adapters/reactflow/Canvas.tsx` | Portal `MiniMap` into `hostPortalRoot()` instead of `document.body` so Obsidian scoping and pane containment apply. |
| 26 | `Canvas:MiniMapPosition` | `src/core/frontend/adapters/reactflow/Canvas.tsx` | Change `MiniMap` style `position: "fixed"` to `"absolute"` to stay inside the Obsidian pane. |
| 27 | `Canvas:innerWidth` | `src/core/frontend/adapters/reactflow/Canvas.tsx` | Use `hostClientRight()` instead of `window.innerWidth` for context menu clamping inside Obsidian splits. |
| 28 | `Canvas:innerHeight` | `src/core/frontend/adapters/reactflow/Canvas.tsx` | Use `hostClientBottom()` instead of `window.innerHeight` for context menu clamping inside Obsidian splits. |
| 29 | `Canvas:OpenObsidianNoteMenu` | `src/core/frontend/adapters/reactflow/Canvas.tsx` | Add "打开 Obsidian 笔记" item to canvas context menu calling `hostOpenSourceNote(c.sourceId)`. |
| 30 | `Canvas:onInitViewport` | `src/core/frontend/adapters/reactflow/Canvas.tsx` | Initialize uncontrolled React Flow viewport and zoom tier attribute on `onInit`. |
| 31 | `Canvas:syncViewportEffect` | `src/core/frontend/adapters/reactflow/Canvas.tsx` | Sync React Flow viewport imperatively when `active` or `ViewportHost.viewportSyncNonce` changes. |
| 32 | `Canvas:uncontrolledViewportPerf` | `src/core/frontend/adapters/reactflow/Canvas.tsx` | Switch `<ReactFlow>` from controlled `viewport` to uncontrolled `defaultViewport` + `onMoveStart`/`onMove`/`onMoveEnd` calling `ViewportHost.previewViewportSilent(v)` to avoid pan/zoom flicker. |
| 33 | `features/LinkEntry.tsx:DialogPortal` | `src/core/frontend/features/LinkEntry.tsx` | Mount Radix `<Dialog.Portal container={hostPortalRoot()}>` inside `.youjula-workbench-root`. |
| 34 | `features/NodeExpansion.tsx:DialogPortal` | `src/core/frontend/features/NodeExpansion.tsx` | Mount Radix `<Dialog.Portal container={hostPortalRoot()}>` inside `.youjula-workbench-root`. |
| 35 | `NodeControls:innerWidth` | `src/core/frontend/adapters/reactflow/NodeControls.tsx` | Replace `window.innerWidth` / `innerWidth` with `hostClientRight()` (subsequently absorbed into `NodeControls:clampAndOffscreen`). |
| 36 | `NodeControls:innerHeight` | `src/core/frontend/adapters/reactflow/NodeControls.tsx` | Replace `window.innerHeight` / `innerHeight` with `hostClientBottom()` (subsequently absorbed into `NodeControls:clampAndOffscreen`). |
| 37 | `NodeControls:canvasFocus` | `src/core/frontend/adapters/reactflow/NodeControls.tsx` | Scope `.canvas` focus lookup to `hostPortalRoot().querySelector(...)` instead of `document`. |
| 38 | `NodeControls:clampAndOffscreen` | `src/core/frontend/adapters/reactflow/NodeControls.tsx` | Clamp `LinkToolsHost` to `.canvas` bounds, hide when offscreen (unless editing), and subscribe to `subscribeHostResize` and `ViewportHost.subscribeViewport`. |

*(Note: Rules 1–4 share the single `fetch` regex rule in legacy `build.mjs`, and rules 33–34 share the `DialogPortal` rule; thus 34 static rules = 38 file-level rule applications. Legacy dead rules for `application/linkPreviewStream.ts` and `shell/Console.tsx` were excluded as neither file is in the plugin compilation closure.)*

## 2. Batch 0b Incorporation & `tsc --strict` Adjustments

- **`Home:removeCssSideEffect`** (`src/core/frontend/features/Home.tsx`): Removed `import "../styles/home.css";` (pre-scoped `src/core/styles/home.css` is bundled via `scripts/build.mjs` CSS pipeline).
- **`DocumentCard:reactPdfStub`** (`src/core/frontend/features/DocumentCard.tsx` + `src/core/frontend/features/react-pdf-stub.tsx`): Replaced `"react-pdf"` import with `./react-pdf-stub.tsx` *(superseded in Section 9 by `DocumentCard:dropReactMarkdownAndPdfStub`; `react-pdf-stub.tsx` deleted)*.
- **`parse.d.mts`** (`src/core/link-card/parse.d.mts` + `tsconfig.json`): Created sibling `.d.mts` declaration for `parse.mjs` under TypeScript `moduleResolution: "Bundler"`, added `"src/**/*.d.mts"` to `tsconfig.json` `include`, and removed `src/services/link-card-parse.d.ts`.
- **Omitted invalid `card.citation` check in `Canvas:CardNodeMemoClose`**: Removed `prev.data.card.citation === next.data.card.citation` (`Card` in `model.ts` has no `citation` property; `nodeSig` already covers `resolvedVersionId` and `versionId`/`title`/`text` are checked).
- **Formalized `ViewportHost`** (`src/core/frontend/application/viewportHost.ts`, `Canvas.tsx`, `NodeControls.tsx`, `src/app/AppBridge.tsx`): Replaced duck-typed casts (`"previewViewportSilent" in w`, `subscribeViewport?.`, `(w as { viewportSyncNonce?: number })`) with `isViewportHost(w)` and `ObsidianWorkspace extends Workspace implements ViewportHost`.

## 3. Phase 3A Plugin Extensions (11 Annotations)

| # | Label | File | Reason |
|---|---|---|---|
| 1 | `model:LayerCategory` | `src/core/shared/domain/model.ts` | Define `LayerCategory` (`note`/`link`/`media`/`citation`/`frame`/`cast`), `LAYER_CATEGORIES`, `defaultVisibleLayers()`, and pure `resolveLayerCategory(kind)`. |
| 2 | `model:projectNullGuard` | `src/core/shared/domain/model.ts` | Guard missing source/version lookups in `project()` so purged `.trash` history entries cannot crash rendering on `undo`. |
| 3 | `commands:trashReasonType` | `src/core/shared/contracts/commands.ts` | Extend `layout.patch` action with optional `trashReason?: "delete" \| "stash" \| "ungroup" \| "revert"`. |
| 4 | `commands:trashReasonValidate` | `src/core/shared/contracts/commands.ts` | Whitelist-validate `layout.patch.trashReason` enum values in `validateCommand()`. |
| 5 | `workspace:ungroupNoTrash` | `src/core/frontend/application/workspace.ts` | Pass `{ trashReason: "ungroup" }` from `ungroupSelection()` so ungrouping never sends frames to Trash. |
| 6 | `workspace:removeTrashOption` | `src/core/frontend/application/workspace.ts` | Allow callers to pass `{ trashReason }` into `remove()` and default explicit deletes to `"delete"`. |
| 7 | `Canvas:LayerCategoryOptions` | `src/core/frontend/adapters/reactflow/Canvas.tsx` | Switch `CanvasOptions` from binary `cast`/`notes` flags to `layers: Record<LayerCategory, boolean>`. |
| 8 | `Canvas:menuIgnoreNewControls` | `src/core/frontend/adapters/reactflow/Canvas.tsx` | Ignore context menu triggers inside Phase 3A left spine, library, trash capsule/drawer, and fixed top-right inbox chrome. |
| 9 | `Canvas:externalDropCancel` | `src/core/frontend/adapters/reactflow/Canvas.tsx` | Honor `externalDropCancelRef` in `beginDrag`/`finishDrag` so cards dropped onto Trash or 待整理 do not commit a corner move. |
| 10 | `Canvas:layerVisibilityAndProtection` | `src/core/frontend/adapters/reactflow/Canvas.tsx` | Compute edge/node dimming via `resolveLayerCategory`, disabling edge selection/reconnection/double-click delete at 0% ghost opacity. |
| 11 | `Canvas:clearHiddenLayerSelection` | `src/core/frontend/adapters/reactflow/Canvas.tsx` | Automatically deselect cards whose layer category was hidden so floating toolbars and Delete hotkeys never target hidden nodes. |

## 4. Phase 3B Plugin Extensions (14 Annotations)

| # | Label | File | Reason |
|---|---|---|---|
| 1 | `model:frameLayout` | `src/core/shared/domain/model.ts` | Extend `Placement.frame` with optional `layout?: "free" \| "column"`. |
| 2 | `frames:columnLayout` | `src/core/shared/domain/frames.ts` | Add `COLUMN_LAYOUT`, `computeColumnStackLayout`, `applyColumnReflow`, and column-aware `fitFrame`. |
| 3 | `commands:frameLayoutValidate` | `src/core/shared/contracts/commands.ts` | Whitelist-validate `Placement.frame.layout` (`"free"` \| `"column"`) in `validateCommand()`. |
| 4 | `collectionClipboard:frameLayout` | `src/core/frontend/application/collectionClipboard.ts` | Allow copying and pasting `Placement.frame.layout` in collection clipboard validation. |
| 5 | `nodeCapabilities:checklist` | `src/core/frontend/application/nodeCapabilities.ts` | Register editable `checklist` card capability (`mode: "body"`, `minWidth: 220`, `minHeight: 140`). |
| 6 | `workspace:checklistTitleAndColumn` | `src/core/frontend/application/workspace.ts` | Support renaming editable `note`/`checklist` notes via `source.update`, flush dirty body drafts before title saves, and reflow columns across create/remove/group/fit/duplicate. |
| 7 | `features/ChecklistCard.tsx:checklist` | `src/core/frontend/features/ChecklistCard.tsx` | Implement interactive Markdown checklist card with progress counter, keyboard add/delete focus safety, title edit, and readonly snapshot guard. |
| 8 | `registry:checklist` | `src/core/frontend/composition/registry.ts` | Register `ChecklistCard` under `sourceTypes.checklist`. |
| 9 | `FrameCard:columnHeader` | `src/core/frontend/features/FrameCard.tsx` | Render column header icon, member count badge, `+` tail card button, and empty-column drop hint. |
| 10 | `NodeExpansion:checklist` | `src/core/frontend/features/NodeExpansion.tsx` | Enable interactive `ChecklistCard` editing and title flush inside the expanded node dialog. |
| 11 | `NodePreview:checklistAndColumn` | `src/core/frontend/features/NodePreview.tsx` | Render summarized checklist preview items and column frame badge in copy previews. |
| 12 | `Canvas:columnReflowAndMenu` | `src/core/frontend/adapters/reactflow/Canvas.tsx` | Trigger column auto-reflow on drag/resize end, expose member count & draft generation in `nodeSig`, and add 待办清单 / 分栏列 to context menu. |
| 13 | `canvasKeyboard:columnReflow` | `src/core/frontend/adapters/reactflow/canvasKeyboard.ts` | Reflow affected columns after keyboard arrow movement settles. |
| 14 | `NodeControls:columnMemberResize` | `src/core/frontend/adapters/reactflow/NodeControls.tsx` | Reflow parent column and clamp inner width when resizing a member card inside a column. |

## 5. Phase 3D Plugin Extensions (7 Annotations)

| # | Label | File | Reason |
|---|---|---|---|
| 1 | `commands:cardsCreateType` | `src/core/shared/contracts/commands.ts` | Add atomic `cards.create` action union member for multi-note AI answer splitting with 1-step Undo/Redo. |
| 2 | `commands:cardsCreateValidate` | `src/core/shared/contracts/commands.ts` | Validate `cards.create` batch bounds, duplicate source/placement IDs, and placement geometry. |
| 3 | `workspace:cardsCreateHistory` | `src/core/frontend/application/workspace.ts` | Record committed `cards.create` commands on the Undo/Redo history stack. |
| 4 | `nodeCapabilities:quoteAction` | `src/core/frontend/application/nodeCapabilities.ts` | Enable `"quote"` action when a quote callback is provided and drop unimplemented `"ai"` placeholder button from `cardActions`. |
| 5 | `NodeControls:quoteAction` | `src/core/frontend/adapters/reactflow/NodeControls.tsx` | Wire optional `onQuoteCard` callback into `actionContext`, `dispatchNodeAction`, and single-card toolbar buttons. |
| 6 | `Canvas:quoteCardContext` | `src/core/frontend/adapters/reactflow/Canvas.tsx` | Provide `QuoteCardContext` from `CanvasProps.onQuoteCard` into `CardNode` controls without importing `modules/`. |
| 7 | `workspace:cardsCreateExpected` | `src/core/frontend/application/workspace.ts` | Include expected board revision for `cards.create` in `Workspace.expected()` so AI note exports pass revision validation on non-zero board revisions. |

## 6. Phase 3C Plugin Extensions (8 Annotations)

| # | Label | File | Reason |
|---|---|---|---|
| 1 | `domain:noteRichText` | `src/core/shared/domain/noteRichText.ts` | Add pure sanitized Markdown -> rich HTML parser supporting `==highlight==`, safe color swatches, task lists, headings, code, and links. |
| 2 | `domain:noteRichTextSerialize` | `src/core/shared/domain/noteRichTextSerialize.ts` | Add deterministic TipTap JSON AST -> Markdown serializer emitting standard Markdown, Obsidian `==highlight==`, and whitelisted color HTML. |
| 3 | `features/NoteFormatToolbar.tsx:richToolbar` | `src/core/frontend/features/NoteFormatToolbar.tsx` | Add unscaled left-edge vertical formatting toolbar with viewport/dock collision flip and inline dialog mode. |
| 4 | `features/NoteFormatPopovers.tsx:richPopovers` | `src/core/frontend/features/NoteFormatPopovers.tsx` | Add Text style (paragraph/headings/colors/highlights) and Link URL popovers attached to `NoteFormatToolbar`. |
| 5 | `features/NoteRichEditor.tsx:tiptapEditor` | `src/core/frontend/features/NoteRichEditor.tsx` | Add lazy-mounted TipTap v3 rich text editor with zero-dirty-churn baseline check and focus-safe blur/Escape persistence. |
| 6 | `features/NoteCard.tsx:wysiwyg` | `src/core/frontend/features/NoteCard.tsx` | Render lightweight sanitized rich HTML in view mode and mount lazy TipTap editor in `edit-body` mode. |
| 7 | `NodeExpansion:richNote` | `src/core/frontend/features/NodeExpansion.tsx` | Render inline rich toolbar editor for expanded editable notes and sanitized rich HTML for readonly expanded notes. |
| 8 | `NodeControls:hideTopToolbarInEditBody` | `src/core/frontend/adapters/reactflow/NodeControls.tsx` | Hide card top `NodeToolbar` while `mode === "edit-body"` so rich text formatting stays unobstructed. |

## 7. Natural UX & Multimodal Ergonomics Extensions (11 Annotations)

| # | Label | File | Reason |
|---|---|---|---|
| 1 | `attachmentReader:copyImage` | `src/core/frontend/application/attachmentReader.ts` | Decode image preview bytes via offscreen canvas to PNG and write image data cleanly to Electron/Chromium clipboard. |
| 2 | `application/clipboard.ts:sharedCopyHelpers` | `src/core/frontend/application/clipboard.ts` | Provide shared `plainTextFromMarkdown` and `writeClipboardText` helpers for `NodeExpansion` and `Canvas` without duplicating copy logic. |
| 3 | `NoteFormatToolbar:dialogPortalPopover` | `src/core/frontend/features/NoteFormatToolbar.tsx` | Portal formatting style and link popovers outside `.node-dialog` into `hostPortalRoot()` anchored left/right so rich text content is never obscured. |
| 4 | `NoteRichEditor:multiToolbarQuery` | `src/core/frontend/features/NoteRichEditor.tsx` | Query all `[data-yj-note-toolbar]` roots on blur/selection checks so interacting with portaled popovers does not exit edit mode. |
| 5 | `ImageCard:expandedZoomPanCopy` | `src/core/frontend/features/ImageCard.tsx` | Support wheel zoom (`0.5–3`), drag-to-pan, double-click 200% zoom toggle, PNG clipboard copy, and original download when expanded. |
| 6 | `nodeCapabilities:inlineAiAction` | `src/core/frontend/application/nodeCapabilities.ts` | Register `"ai"` (`让 AI 处理 (Ctrl+K)`) primary toolbar action enabled whenever `onOpenInlineAi` is provided. |
| 7 | `NodeControls:inlineAiAction` | `src/core/frontend/adapters/reactflow/NodeControls.tsx` | Pass `hasLeftEdge`/`hasRightEdge` handle state and bidirectional wiring props, and dispatch inline AI callback from card toolbar. |
| 8 | `Canvas:inlineAiContext` | `src/core/frontend/adapters/reactflow/Canvas.tsx` | Provide `InlineAiContext` into card/frame controls and handle `Ctrl+K`/`Cmd+K` shortcut on selected canvas items. |
| 9 | `Canvas:magneticWiringAndHandles` | `src/core/frontend/adapters/reactflow/Canvas.tsx` | Enable `ConnectionMode.Loose`, normalize left/right handle wiring, support whole-node magnetic drop targets, and track connected handle sides in `nodeSig`. |
| 10 | `Canvas:twoTierContextMenu` | `src/core/frontend/adapters/reactflow/Canvas.tsx` | Split canvas pane background menu (create note/checklist/link/column) from node/selection menu (copy URL/markdown/image, AI process, quote, group, delete) with zero emojis. |
| 11 | `Canvas:dropChatNote` | `src/core/frontend/adapters/reactflow/Canvas.tsx` | Accept `application/x-youjula-chat-note` drops from Console chat cards and commit an undoable Note card at the drop coordinates. |

## 8. Performance Optimization Extensions (22 New Annotations; Net +21 vs Prior 93)

| # | Label | File | Reason |
|---|---|---|---|
| 1 | `NodeExpansion:memoContextAndHtml` | `src/core/frontend/features/NodeExpansion.tsx` | Wrap `ExpansionContext` callback in `useCallback` and memoize `markdownToRichHtml` in readonly view. |
| 2 | `NodeShell:memoModeContext` | `src/core/frontend/features/nodes/NodeShell.tsx` | Memoize `ModeContext.Provider` value object across renders with identical mode/editable state. |
| 3 | `RelationEdge:memoAndDirectPrefs` | `src/core/frontend/adapters/reactflow/RelationEdge.tsx` | Wrap `RelationEdge` in `memo` and read `data.path` / `data.stroke` directly without `JSON.stringify`. |
| 4 | `Canvas:memoNoSelectedBypass` | `src/core/frontend/adapters/reactflow/Canvas.tsx` | Remove unconditional `if (next.selected) return false` bypass in `CardNode` and `FrameNode` comparators (2 sites). |
| 5 | `Canvas:memoExportAndMiniMap` | `src/core/frontend/adapters/reactflow/Canvas.tsx` | Wrap exported `Canvas` in `memo` and hoist `MiniMap` `nodeColor` / style / click props (2 sites). |
| 6 | `Canvas:rafMagneticHitTest` | `src/core/frontend/adapters/reactflow/Canvas.tsx` | Replace unthrottled `elementsFromPoint()` during wiring with rAF flow-coord hit-testing plus `blur`/`pointercancel` cleanup. |
| 7 | `Canvas:hoistedSelectionSummary` | `src/core/frontend/adapters/reactflow/Canvas.tsx` | Precompute `selectedSet`, `selectedRelSet`, `selectionSummary`, and `memberCountByFrame` once per render. |
| 8 | `NodeControls:lazyActionsAndSet` | `src/core/frontend/adapters/reactflow/NodeControls.tsx` | Gate `resolveNodeActions` behind toolbar visibility and use O(1) `selectionSummary` / `Set` lookups. |
| 9 | `NodeControls:rafClampNoReflow` | `src/core/frontend/adapters/reactflow/NodeControls.tsx` | Coalesce `LinkToolsHost` viewport clamping with rAF and `offsetRef` tracking to avoid double-reflow transform resets. |
| 10 | `NoteRichEditor:debouncedEditAndMemo` | `src/core/frontend/features/NoteRichEditor.tsx` | Memoize initial TipTap HTML & extensions, remove duplicate `selectionUpdate` sync, and debounce `w.edit` by 180ms with blur/Escape/unmount flush. |
| 11 | `noteRichText:avoidSlicePerChar` | `src/core/shared/domain/noteRichText.ts` | Replace per-char `raw.slice(i)` inside `parseInlineMarkdown` with sticky regexes and batched text runs. |
| 12 | `LinkCard:sharedResizeObserverAndPerf` | `src/core/frontend/features/LinkCard.tsx` | Share one module-level `ResizeObserver`, gate `watchLink` interval to pending work, chunk base64 conversion, and add `decoding="async"`. |
| 13 | `linkImport:idleZeroInterval` | `src/core/frontend/application/linkImport.ts` | Export `hasWatchableLinkWork` and stop running polling intervals on idle `LinkCard` instances. |
| 14 | `ImageCard:directPanAndAsyncImg` | `src/core/frontend/features/ImageCard.tsx` | Mutate `imgRef.current.style.transform` directly during expanded-image pan and commit `setPan` on `pointerup`/`pointercancel`, with `decoding="async"`. |
| 15 | `frames:presortedFrameTarget` | `src/core/shared/domain/frames.ts` | Pre-sort candidate frames once across `copyPositions` and `frameDrag` loops. |
| 16 | `workspace:peekTitleDraft` | `src/core/frontend/application/workspace.ts` | Add allocation-free read-only `peekTitleDraft(card)` without triggering `structuredClone`. |
| 17 | `workspace:skipIdleScheduleSaves` | `src/core/frontend/application/workspace.ts` | Skip scheduling `setTimeout(0)` + extra `notify()` inside `scheduleSaves()` when no body/title/view saves are pending. |
| 18 | `FrameCard:peekTitleAndMemberCount` | `src/core/frontend/features/FrameCard.tsx` | Switch passive title reads to `w.peekTitleDraft(card)` and consume precomputed `memberCount` from `FrameNode`. |
| 19 | `ChecklistCard:peekTitleDraft` | `src/core/frontend/features/ChecklistCard.tsx` | Switch passive title state reads from `w.titleDraft(card)` to `w.peekTitleDraft(card)` *(superseded in Section 10 by `EditableCardTitle:sharedTitleRename`)*. |
| 20 | `LinkCard:peekTitleDraft` | `src/core/frontend/features/LinkCard.tsx` | Switch passive title state reads from `w.titleDraft(card)` to `w.peekTitleDraft(card)`. |
| 21 | `registry:pruneUnusedPages` | `src/core/frontend/composition/registry.ts` | Remove unreferenced `Assets` / `Projects` `Page` imports from `consoleTabs`. |
| 22 | `DocumentCard:dropDocxXmlAndHoistMd` | `src/core/frontend/features/DocumentCard.tsx` | Replace dead `docxText` / `@xmldom/xmldom` branch with clean fallback and hoist `ReactMarkdown` config constants *(superseded in Section 9 by `DocumentCard:dropReactMarkdownAndPdfStub`)*. |

## 9. Phase 1 & Phase 2 Stress-Hardening & Weight Slimming Extensions (12 New Annotations; Net +7 vs Prior 114)

| # | Label | File | Reason |
|---|---|---|---|
| 1 | `link-card/parse.mjs:nativeDomParserNoCheerio` | `src/core/link-card/parse.mjs` | Replace `cheerio` (374 KB) with a pure-JS single-pass HTML head/entity scanner (originally native `DOMParser` in Chromium; since v1.0.2 the zero-DOM scanner runs everywhere, see Section 27). |
| 2 | `ImageCard:sharedPreviewCache` | `src/core/frontend/features/ImageCard.tsx` | Route `ImageReader` image loading through ref-counted LRU `acquirePreviewObjectUrl` / `releasePreviewObjectUrl` with `bypassNegativeCache` on manual retry. |
| 3 | `LinkCard:sharedPreviewCache` | `src/core/frontend/features/LinkCard.tsx` | Route `GalleryImage` and link cover previews through shared `acquirePreviewObjectUrl` / `releasePreviewObjectUrl`. |
| 4 | `LinkCard:foldObsidianL1Toolbar` | `src/core/frontend/features/LinkCard.tsx` | Fold Obsidian L1 pill bar, inline description editor, note opener, and details drawer directly into `LinkCard` when `ToolsHost !== InlineToolsHost`, deleting `ObsidianLinkCard` wrapper and CSS order hacks. |
| 5 | `NoteRichEditor:leadingDirtyFlush` | `src/core/frontend/features/NoteRichEditor.tsx` | Synchronously flush the first edit on a clean note before starting the 180ms trailing debounce so rapid Escape/pane-close never loses edits. |
| 6 | `noteRichText:depthGuard` | `src/core/shared/domain/noteRichText.ts` | Cap inline tag, blockquote, and nested list recursion at `MAX_PARSE_DEPTH = 32` to prevent stack overflow on pathological inputs. |
| 7 | `Canvas:unselectedNoBusyBust` | `src/core/frontend/adapters/reactflow/Canvas.tsx` | Include `w.busy` and `w.gestureWritable` in `nodeSig` only when selected or dirty so idle cards avoid double memo bust per command. |
| 8 | `DocumentCard:dropReactMarkdownAndPdfStub` | `src/core/frontend/features/DocumentCard.tsx` | Replace `react-markdown`, `rehype-sanitize`, and `react-pdf-stub` with `markdownToRichHtml` + honest PDF download fallback. |
| 9 | `workspace:directUploadAttachment` | `src/core/frontend/application/workspace.ts` | Add `Workspace.uploadAttachment(bytes, name)` interface/fallback over chunked base64 API, overridden by `ObsidianWorkspace` for direct binary writes. |
| 10 | `workspace:historyCapAndPrunedUndo` | `src/core/frontend/application/workspace.ts` | Cap client `history`/`redoIds` at 70 (below 80-entry store ledger) and recover cleanly when undo hits an evicted ledger ID without locking `canNavigate()`. |
| 11 | `workspace:pruneShadowedWebMethods` | `src/core/frontend/application/workspace.ts` | Guard `answer.excerpt` against null `journal`, remove 5 unused standalone web methods (`restoreAnswerOutput`, `insertAnswerExcerpt`, `insertExcerpt`, `acquireEditLock`, `restoreDrafts`), and detach `init()` web locks. |
| 12 | `upload:directUploadAttachment` | `src/core/frontend/application/upload.ts` | Route `Upload.resume` through `w.uploadAttachment` when present with chunked `btoa` fallback. |

## 10. Phase 3 UX Polish Extensions (8 New Annotations; Net +7 vs Prior 121)

| # | Label | File | Reason |
|---|---|---|---|
| 1 | `workspace:allCardTitleEdit` | `src/core/frontend/application/workspace.ts` | Allow `editTitle` across all non-snapshot source-backed card kinds while keeping `versionId` snapshots read-only. |
| 2 | `features/EditableCardTitle.tsx:sharedTitleRename` | `src/core/frontend/features/EditableCardTitle.tsx` | Extract shared inline title rename component (double-click & hover pencil trigger, Enter/blur save, Escape cancel). |
| 3 | `features/NoteCard.tsx:editableTitles` | `src/core/frontend/features/NoteCard.tsx` | Enable inline `EditableCardTitle` on `NoteCard`, `CastCard`, and `CitationCard`. |
| 4 | `ImageCard:editableTitle` | `src/core/frontend/features/ImageCard.tsx` | Enable inline `EditableCardTitle` in `ImageCard` header. |
| 5 | `DocumentCard:editableTitle` | `src/core/frontend/features/DocumentCard.tsx` | Enable inline `EditableCardTitle` in `DocumentCard` header. |
| 6 | `features/MediaCard.tsx:editableTitle` | `src/core/frontend/features/MediaCard.tsx` | Enable inline `EditableCardTitle` in `MediaCard` header. |
| 7 | `features/ReadonlyTextCard.tsx:editableTitle` | `src/core/frontend/features/ReadonlyTextCard.tsx` | Enable inline `EditableCardTitle` in `ReadonlyTextCard` header. |
| 8 | `NodeControls:singleSelectHiddenResizeHandles` | `src/core/frontend/adapters/reactflow/NodeControls.tsx` | Hide per-node resize controls during multi-selection (`selectedCount !== 1`) while keeping transparent hit targets on single selection. |

## 11. Phase 4 Link Preview & Share-Text Extensions (5 New Annotations; Net +5 vs Prior 128)

| # | Label | File | Reason |
|---|---|---|---|
| 1 | `links:sharedLinkShareText` | `src/core/shared/domain/links.ts` | Restrict `sharedLink()` to RFC-3986 ASCII URL tokens and trim trailing punctuation/unmatched closing brackets so glued CJK share copy extracts cleanly. |
| 2 | `LinkEntry:shareTextPaste` | `src/core/frontend/features/LinkEntry.tsx` | Switch the LinkEntry input from `type="url"` to `type="text"` and extract URLs via `sharedLink()` so full Douyin/Xiaohongshu share texts work in the modal too. |
| 3 | `linkImport:manualForceRefresh` | `src/core/frontend/application/linkImport.ts` | Pass `force: true` to `/api/link-preview` only when `reconcile === "manual"` so fresh pastes still hit the 10-minute success cache while manual refresh bypasses it. |
| 4 | `linkImport:isLinkRefreshing` | `src/core/frontend/application/linkImport.ts` | Export `isLinkRefreshing(w, sourceId)` and notify mounted subscribers when `refreshLink` enters/leaves in-flight requests so newly pasted link cards show active loading instead of failure state. |
| 5 | `LinkCard:liveRefreshingState` | `src/core/frontend/features/LinkCard.tsx` | Read `isLinkRefreshing(w, card.sourceId)` alongside local loading state so actively fetching link cards display "正在获取预览…" rather than an initial unavailable error banner. |

## 12. Wave 0 & Wave 1 Sub-Board Foundation Extensions (8 New Annotations; Net +8 vs Prior 133)

| # | Label | File | Reason |
|---|---|---|---|
| 1 | `NoteRichEditor:explicitTiptapAndSafeLink` | `src/core/frontend/features/NoteRichEditor.tsx` | Replace `@tiptap/starter-kit`, `@tiptap/extension-link` (`linkifyjs`), `Dropcursor`, and `Gapcursor` with explicit single TipTap extension packages plus lightweight `SafeLink` mark (`-30.6 KB` bundle savings). |
| 2 | `domain:subboards` | `src/core/shared/domain/subboards.ts` | Add cycle-safe nested sub-board tree helpers, depth/path constants, icon/accent/cover presets, `isSourcePlacement`, pre-order `buildBoardTreeItems`, and pure `buildSubboardPackAction` marquee pack planner. |
| 3 | `model:subboardTypes` | `src/core/shared/domain/model.ts` | Extend `Board`, `Placement` (`subBoardId`), `Card` (`subBoardStats`), `LayerCategory` (7th `"subboard"` layer), and `project()` projection for compact sub-board portals. |
| 4 | `contracts:subboardCommands` | `src/core/shared/contracts/subboardCommands.ts` | Define and validate `subboard.create`, `board.update`, and `subboard.pack` actions plus `validateSubboardPlacement` invariants. |
| 5 | `commands:subboardActions` | `src/core/shared/contracts/commands.ts` | Integrate `SubboardAction` into `Action` union, route sub-board validation, reject `subBoardId` in text/excerpt batch commands, and validate sub-board placements in `layout.patch`. |
| 6 | `collectionClipboard:skipSubboards` | `src/core/frontend/application/collectionClipboard.ts` | Exclude sub-board portals (`p.subBoardId`) from clipboard capture and Frame duplicate collections so portals cannot accidentally clone. |
| 7 | `workspace:subboardTitleRename` | `src/core/frontend/application/workspace.ts` | Route inline title renames on sub-board portals to `board.rename` against child board revision without allocating body drafts. |
| 8 | `workspace:subboardExpectedAndHistory` | `src/core/frontend/application/workspace.ts` | Declare `board:*` revisions in `expected()` for sub-board actions, add sub-board actions to Undo history, and handle `SUBBOARD_UNDO_BLOCKED:` cleanly without poisoning `rejectedDrafts`. |

## 13. Wave 2A Sub-Board Canvas Card, Capabilities & Appearance UI (10 New Annotations; Net +10 vs Prior 141)

| # | Label | File | Reason |
|---|---|---|---|
| 1 | `EditableCardTitle:renameOnDoubleClick` | `src/core/frontend/features/EditableCardTitle.tsx` | Allow disabling double-click inline rename on compact sub-board tiles (`renameOnDoubleClick={false}`) so double-clicking anywhere on the tile drills into the sub-board while pencil icon still renames. |
| 2 | `features/SubBoardCard.tsx:subboardTile` | `src/core/frontend/features/SubBoardCard.tsx` | Compact `204x128` sub-board tile with Icon Mode (8 icons × 7 accents), Cover Mode (`full` & `framed`), attachment preview lifecycle, double-click drill-in, and pencil title rename. |
| 3 | `features/SubBoardAppearancePopover.tsx:sideAppearancePopover` | `src/core/frontend/features/SubBoardAppearancePopover.tsx` | Side-docked 4-direction auto-placing draggable appearance popover (`图标配色 \| 封面背景`) with preset covers, `<= 8 MiB` local cover upload via `w.uploadAttachment`, and multi-pane portal isolation (`anchorEl`). |
| 4 | `frames:skipSubboardInCopyPositions` | `src/core/shared/domain/frames.ts` | Exclude sub-board portal placements (`!p.subBoardId`) from `copyPositions()` during Alt+drag copy even when contained in a selected frame. |
| 5 | `nodeCapabilities:subboard` | `src/core/frontend/application/nodeCapabilities.ts` | Define `"subboard"` node capabilities (`180x112` min, `"open-subboard"`, `"subboard-appearance"`, `"remove"`), missing-board guards, and `canEditNode` checks. |
| 6 | `registry:subboard` | `src/core/frontend/composition/registry.ts` | Export `portalTypes` registering `SubBoardCard` for `"subboard"` and include it in `validateDefinitions`. |
| 7 | `NodePreview:subboard` | `src/core/frontend/features/NodePreview.tsx` | Add `"subboard"` preview case in `NodePreview`. |
| 8 | `Home:filterRootBoards` | `src/core/frontend/features/Home.tsx` | Filter `RecentProjects` to root boards (`!b.parentBoardId`) so nested sub-boards do not clutter the top-level project switcher. |
| 9 | `NodeControls:subboardActions` | `src/core/frontend/adapters/reactflow/NodeControls.tsx` | Wire `"open-subboard"` and `"subboard-appearance"` actions, active toolbar button highlight (`yj-tb-active`), and Column Frame fixed height (`112–180px`) for `"subboard"` members. |
| 10 | `Canvas:subboardSupport` | `src/core/frontend/adapters/reactflow/Canvas.tsx` | Wire `portalTypes` presenter, `SubBoardAppearanceContext` & popover lifecycle, Alt+drag preview guard, Column resize constraints, `nodeSig` subboard stats, depth-guarded pane menu `"子画板"` creation, sub-board node menu actions, and multi-select `"打包为子画板"` menu item. |

## 14. Live Frame, Bidirectional TODO Sync & Agent Copy Extensions (16 New Annotations; Net +16 vs Prior 151)

| # | Label | File | Reason |
|---|---|---|---|
| 1 | `model:liveFrameLayer` | `src/core/shared/domain/model.ts` | Explicitly classify `"live-frame"` cards under the `"note"` content layer filter. |
| 2 | `features/LiveFrameCard.tsx:liveFrame` | `src/core/frontend/features/LiveFrameCard.tsx` | Universal Vault-bound live artifact card coordinating `1.5 MB` stat size guard, placeholder empty state, hover-revealed actions, persistent `AI 已更新` / `✓ 收到` / `↶ 退回上一版` strip, opt-in HTML interaction toggle, and `交给外部 AI`. |
| 3 | `ChecklistCard:progressBarAndSyncRevert` | `src/core/frontend/features/ChecklistCard.tsx` | Add `3px` completion progress bar, true external disk sync detection (`subscribeHostExternalSourceSync` + 1-click `回退`), and header `交给外部 AI` action with `Send` icon without polluting Undo history. |
| 4 | `registry:liveFrame` | `src/core/frontend/composition/registry.ts` | Register `LiveFrameCard` as `"live-frame"` presenter in `sourceTypes`. |
| 5 | `nodeCapabilities:copyAgentAndLiveFrame` | `src/core/frontend/application/nodeCapabilities.ts` | Add `"copy-agent"` (`"交给外部 AI"`) node action and `"live-frame"` node capability definition (`300x220` min). |
| 6 | `NodeControls:copyAgentAction` | `src/core/frontend/adapters/reactflow/NodeControls.tsx` | Wire `"copy-agent"` toolbar button (`Send` icon) and `dispatchNodeAction` handler. |
| 7 | `NodePreview:liveFrame` | `src/core/frontend/features/NodePreview.tsx` | Add `"live-frame"` Alt+drag preview rendering displaying bound format and path. |
| 8 | `NodeExpansion:liveFrame` | `src/core/frontend/features/NodeExpansion.tsx` | Render `<LiveFrameCard card={card} expanded />` with `"打开原文件"` header action in the full-screen modal. |
| 9 | `workspace:liveFrameDefaultSize` | `src/core/frontend/application/workspace.ts` | Use `440x340` default placement dimensions when creating `"live-frame"` cards. |
| 10 | `Canvas:copyAgentContext` | `src/core/frontend/adapters/reactflow/Canvas.tsx` | Add `CopyForAgentContext`, forward `onCopyForAgent` to `NodeControls`, and add `"交给外部 AI"` + `"嵌入文件"` labels/actions to the card context menu. |
| 11 | `workspace:invalidateHistoryForSources` | `src/core/frontend/application/workspace.ts` | Prune stale `history` / `redoIds` / `historySources` entries when `VaultStore` commits an out-of-band `source.external-sync` update so `Ctrl+Z` never throws revision conflicts. |
| 12 | `workspace:createCardReturn` | `src/core/frontend/application/workspace.ts` | Guard `busy` in `createCard` and return `Promise<boolean>` indicating whether `layout.patch` actually committed. |
| 13 | `features/LiveFrameBody.tsx:liveFrameBody` | `src/core/frontend/features/LiveFrameBody.tsx` | Extracted body presenter for `LiveFrameCard` (`.md` detached-stage `MarkdownRenderer` + `.internal-link` handler, `.svg` blob `<img>` with error fallback, sandboxed `.html` `<iframe>` with `referrerPolicy`, locked HTML click hint, `.txt` pre, placeholder waiting state, and size/missing fallbacks). |
| 14 | `canvasPreferences:defaultSnapOffAndCurve` | `src/core/frontend/application/canvasPreferences.ts` | Default snap-to-grid (`snap`) to `false` and default edge routing (`path`) to `"CURVE"`. |
| 15 | `features/useLiveFrameSync.ts:liveFrameSync` | `src/core/frontend/features/useLiveFrameSync.ts` | Extracted session-level live-file sync hook integrating `live-session-store` baseline warming, back-to-back snapshot preservation, `✓ 收到` acknowledgement, `↶ 退回上一版`, and relative update timestamps. |
| 16 | `application/agentBundlePreview.ts:bundlePreview` | `src/core/frontend/application/agentBundlePreview.ts` | Toggle `.yj-agent-bundle-preview` on target + 1-hop relation neighbor nodes while hovering "交给外部 AI" without React node re-renders. |

## 15. Embedded File In-Place Edit, NoteCard Sync & Universal Media Formats (7 New Annotations; Net +7 vs Prior 167)

| # | Label | File | Reason |
|---|---|---|---|
| 1 | `features/useLiveFrameInlineEdit.ts:inlineSourceEdit` | `src/core/frontend/features/useLiveFrameInlineEdit.ts` | Add in-place raw Markdown/text source quick-edit hook for `.md`/`.txt` embedded files without injecting plugin frontmatter or card markers (wired in `LiveFrameCard.tsx` and `LiveFrameBody.tsx`). |
| 2 | `features/NoteCard.tsx:externalSyncAndAgentCopy` | `src/core/frontend/features/NoteCard.tsx` | Add `subscribeHostExternalSourceSync` update banner with 1-click `退回上一版` / `收到`, plus hover-revealed `交给外部 AI` bundle action matching `LiveFrameCard`. |
| 3 | `domain:universalMediaFormats` | `src/core/shared/domain/files.ts` | Raise `MAX_FILE_BYTES` to `32 MiB`, export `IMAGE_FILE_ACCEPT` / `MEDIA_DOC_FILE_ACCEPT`, and add raster signatures (`gif`, `avif`, `bmp`, `ico`) while keeping SVG/HTML excluded. |
| 4 | `readableFiles:universalMediaAndDocs` | `src/core/shared/domain/readableFiles.ts` | Detect `mov`, `m4v`, `aac`, `ogv`, `opus`, `json`, `csv`, `tsv`, `yaml`, `yml`, and relaxed 4KB-tail `pdf` files cleanly. |
| 5 | `workspace:universalMediaLimit` | `src/core/frontend/application/workspace.ts` | Align `Workspace.importFile()` size validation with `MAX_FILE_BYTES` (`32 MiB`). |
| 6 | `features/MediaCard.tsx:movShimAndFormatBadge` | `src/core/frontend/features/MediaCard.tsx` | Map `video/quicktime` `.mov` playback blobs to `video/mp4` for Chromium `<video>` support and display per-format header badges. |
| 7 | `DocumentCard:nativePdfAndDataPreview` | `src/core/frontend/features/DocumentCard.tsx` | Add native `blob:` PDF `<iframe>` preview (with graceful viewer fallback), bounded CSV/TSV table preview, formatted JSON preview, double-click expand, and format/size summary. |

## 16. DocumentCard Micro-Preview & Compact Card Upgrade (3 New Annotations; Net +3 vs Prior 174)

| # | Label | File | Reason |
|---|---|---|---|
| 1 | `domain:documentMicroPreview` | `src/core/shared/domain/documentPreview.ts` | Classify document formats into `micro-preview` (CSV/TSV/JSON/MD/YAML/TXT) vs `compact` (PDF/DOCX), extract bounded in-card summaries, and compute adaptive initial card sizes (`340x224` vs `340x100`). |
| 2 | `upload:documentAdaptiveSize` | `src/core/frontend/application/upload.ts` | Use `defaultDocumentPlacementSize()` on newly imported document cards so PDF/DOCX spawn as compact horizontal cards (`340x100`) while text/data files spawn at `340x224`. |
| 3 | `DocumentCard:microPreviewAndCompactCard` | `src/core/frontend/features/DocumentCard.tsx` (+ `DocumentReader.tsx`) | Render LRU-cached in-card micro-previews (`<= 512 KiB`) with `展开`/`下载` actions for structured/text documents, compact horizontal cards for PDF (`预览`/`下载`) and DOCX (`下载原件`), and extract `DocumentReader.tsx` under the 500-line budget. |

## 17. Lightweight UI Declutter (2 New Annotations; Net +2 vs Prior 177)

| # | Label | File | Reason |
|---|---|---|---|
| 1 | `Canvas:hideLegacyCastMenuItem` | `src/core/frontend/adapters/reactflow/Canvas.tsx` | Remove legacy `"角色"` (`cast`) creation entry from blank-canvas context menu while keeping legacy `cast` card rendering compatible. |
| 2 | `model:defaultPanelCollapsed` | `src/core/shared/domain/model.ts` | Default `defaultPanel()` to `collapsed: true` and `mode: "right"` (matching `settings.ts` `defaultDock: "right"`) so Obsidian Workbench keeps the AI sidebar collapsed until opened and avoids defaulting to a floating overlay over the left rail. |

> Note: Existing `registry:pruneUnusedPages` (`src/core/frontend/composition/registry.ts`) also hides the unused `"lab"` (`实验室 · 规划中`) placeholder tab from `consoleTabs`.

## 18. Sub-Board Deletion Lifecycle & Visibility Extensions (2 New Annotations; Net +2 vs Prior 179)

| # | Label | File | Reason |
|---|---|---|---|
| 1 | `domain:subboardLifecycle` | `src/core/shared/domain/subboardLifecycle.ts` | Add `visibleBoardTreeItems`, `summarizeSubBoardSubtree`, `buildRecreatePortalPlacement`, and `actionTouchedBoardIds` pure helpers for two-stage sub-board deletion visibility, subtree impact counts, portal recreation, and history pruning. |
| 2 | `workspace:boardDeleteLifecycle` | `src/core/frontend/application/workspace.ts` | Wire `deleteBoard`, `emptyTrash`, `recreateSubBoardPortal`, `board.delete` expected revisions, `historyBoards` tracking, and safe active-board fallback on board deletion. |

## 19. Adversarial Parser & Stability Hardening (1 New Annotation; Net +1 vs Prior 181)

| # | Label | File | Reason |
|---|---|---|---|
| 1 | `noteRichText:linearUnclosedGuard` | `src/core/shared/domain/noteRichText.ts` | Replace per-call `RegExp` allocation in `findMatchingTagClose` with pre-checked linear `indexOf` scanning and add per-line unclosed delimiter bailout flags in `parseInlineMarkdown` to prevent `O(N^2)` CPU stalls. |

## 20. State Decoupling & Fine-Grained Selectors (18 New Annotations; Net +18 vs Prior 182)

| # | Label | File | Reason |
|---|---|---|---|
| 1 | `application/context.tsx:handleAndSelector` | `src/core/frontend/application/context.tsx` | Add `useWorkspaceHandle()`, `useWorkspaceSelector()`, `shallowEqual()`, and pure `peekCardDraft()` while preserving `useWorkspace()`. |
| 2 | `core/index.ts:exportWorkspaceSelector` | `src/core/index.ts` | Re-export `useWorkspaceHandle`, `useWorkspaceSelector`, `shallowEqual`, and `peekCardDraft`. |
| 3 | `features/EditableCardTitle.tsx:selectorDecouple` | `src/core/frontend/features/EditableCardTitle.tsx` | Migrate from full `useWorkspace()` to handle + flattened primitive `writable`/title-draft selector. |
| 4 | `features/NoteCard.tsx:selectorDecouple` | `src/core/frontend/features/NoteCard.tsx` | Migrate from full `useWorkspace()` to handle + per-card `peekCardDraft` selector. |
| 5 | `features/NoteRichEditor.tsx:selectorDecouple` | `src/core/frontend/features/NoteRichEditor.tsx` | Migrate from full `useWorkspace()` to handle + `{ writable, draftValue }` selector. |
| 6 | `ChecklistCard:selectorDecouple` | `src/core/frontend/features/ChecklistCard.tsx` | Migrate to handle + `writable`/`peekCardDraft` selector with on-demand `w.subscribe` retry for deferred auto-height. |
| 7 | `LinkCard:selectorDecouple` | `src/core/frontend/features/LinkCard.tsx` | Migrate to handle + flat primitive link/title/selection/column selector with on-demand deferred column-fit retry. |
| 8 | `ImageCard:selectorDecouple` | `src/core/frontend/features/ImageCard.tsx` | Migrate `ImageReader` to handle + `w.token` selector. |
| 9 | `features/MediaCard.tsx:selectorDecouple` | `src/core/frontend/features/MediaCard.tsx` | Migrate `MediaReader` to handle + `w.token` selector. |
| 10 | `DocumentCard:selectorDecouple` | `src/core/frontend/features/DocumentCard.tsx` | Migrate `DocumentCard` to handle + `w.token` selector. |
| 11 | `DocumentReader:selectorDecouple` | `src/core/frontend/features/DocumentReader.tsx` | Migrate `DocumentReader` to handle + `w.token` selector. |
| 12 | `features/SubBoardCard.tsx:selectorDecouple` | `src/core/frontend/features/SubBoardCard.tsx` | Migrate `SubBoardCard` from raw `useContext(WorkspaceContext)` to handle + `w.token` selector. |
| 13 | `features/LiveFrameCard.tsx:selectorDecouple` | `src/core/frontend/features/LiveFrameCard.tsx` | Migrate `LiveFrameCard` to handle + `{ isSelected, writable }` selector. |
| 14 | `FrameCard:selectorDecouple` | `src/core/frontend/features/FrameCard.tsx` | Migrate `FrameCard` to handle + `{ writable, titleValue, memberCount, busy }` (column-only `busy`) selector. |
| 15 | `NodeControls:handleOnly` | `src/core/frontend/adapters/reactflow/NodeControls.tsx` | Migrate `LinkToolsHost` to zero-subscription `useWorkspaceHandle()`. |
| 16 | `NoteFormatToolbar:handleOnly` | `src/core/frontend/features/NoteFormatToolbar.tsx` | Migrate `NoteFormatToolbar` to zero-subscription `useWorkspaceHandle()`. |
| 17 | `NodeExpansion:selectorDecouple` | `src/core/frontend/features/NodeExpansion.tsx` | Subscribe only when expanded (`id === null ? -1 : ws.version()`), preventing idle re-renders. |
| 18 | `Canvas:structuralMetaCompare` | `src/core/frontend/adapters/reactflow/Canvas.tsx` | Prevent `structuredClone` reference churn in `file`/`link`/`subBoardStats`/`frame` from busting `CardNode`/`FrameNode` `memo()`. |

## 21. Boundary Hardening & Home Cleanup (3 New Annotations; Net +3 vs Prior 200)

| # | Label | File | Reason |
|---|---|---|---|
| 1 | `upload:raceHardening` | `src/core/frontend/application/upload.ts` | Serialize `Upload.resume()` per `UploadPort`, enforce pre/post-await write-lock & board-existence preconditions, short-circuit already-committed sources/placements, and preserve `blocked` flags. |
| 2 | `viewportHost:getHostRoot` | `src/core/frontend/application/viewportHost.ts` | Add optional `getHostRoot()` on `ViewportHost` so Frame-0 portals and dialogs resolve the pane's `.youjula-workbench-root` before local refs attach. |
| 3 | `Home:hideUnwiredControls` | `src/core/frontend/features/Home.tsx` | Remove disabled unimplemented controls (`导入 · 未接入`, `中文`, `剧本工坊`, `.home-import` dropzone) from `HomeProjects` and `Home`. |

## 22. Perf-100x Hot-Path Optimization (9 New Annotations; Net +9 vs Prior 203)

Pure algorithmic/allocation fixes measured by `scripts/bench-v1.mjs` (interleaved `--ab` mode); every case's output digest is identical to v1.0.0.

| # | Label | File | Reason |
|---|---|---|---|
| 1 | `frames:groupedColumnReflow` | `src/core/shared/domain/frames.ts` | `applyColumnReflow` groups members of affected columns in one pass instead of re-spreading/filtering every placement per column (O(C·P) → O(P)); stable-sort tiebreak order preserved. |
| 2 | `frames:fitFrameSinglePass` | `src/core/shared/domain/frames.ts` | `fitFrame` computes member bounds in one loop instead of four `Math.min/max(...spread)` passes (also removes the argument-count limit). |
| 3 | `frames:linearFrameTarget` | `src/core/shared/domain/frames.ts` | `frameTarget` picks the containing frame with the greatest id (`localeCompare`, earliest index on ties) in one O(F) pass instead of filter+sort per call — same result as the stable descending sort + `find`. |
| 4 | `model:projectIndexedStats` | `src/core/shared/domain/model.ts` | `project()` indexes only the board's needed sources/versions and counts sub-board stats in a single placements pass instead of one full-snapshot scan per portal (O(portals·P) → O(P)); last-wins/first-wins lookup semantics kept. |
| 5 | `subboards:subBoardStatsFrom` | `src/core/shared/domain/subboards.ts` | Extract `subBoardStatsFrom(board, cards, subs)` so `computeSubBoardStats` and batched `project()` build identical stats objects. |
| 6 | `commands:canonicalShapeCache` | `src/core/shared/contracts/commands.ts` | `canonical()` caches the `localeCompare` key order and JSON-quoted key prefixes per object key-shape (bounded, 2048 shapes); output is byte-identical so persisted ledger fingerprints stay valid. |
| 7 | `noteRichText:singlePassEscape` | `src/core/shared/domain/noteRichText.ts` | `escapeHtml` uses a no-op fast path and a single-pass replace instead of five chained `replaceAll` calls (identical output, `&` handled once). |
| 8 | `noteRichText:lazyRawLower` | `src/core/shared/domain/noteRichText.ts` | `parseInlineMarkdown` lowers `raw` only when a `<span`/`<mark`/`<u>` branch needs it; the eager per-recursion `toLowerCase()` hit a V8 optimized-code cliff (4.1 s → ~30 ms on a 136 KB adversarial note). |
| 9 | `Canvas:gestureBeforeMap` | `src/core/frontend/adapters/reactflow/Canvas.tsx` | `leavingFrames` looks up pre-gesture placements through a first-wins id `Map` built once per render instead of `gesture.placements.find` per feedback item on every drag frame (O(dragged·P) → O(P)). |

## 23. Slimming Consolidation (1 New Annotation; Net +1 vs Prior 212)

| # | Label | File | Reason |
|---|---|---|---|
| 1 | `features/agentHandoff.tsx:sharedAgentHandoff` | `src/core/frontend/features/agentHandoff.tsx` | Consolidate the duplicated "交给外部 AI" copy/preview button, transient copied flag, and external-sync pulse timer previously inlined in `NoteCard`, `ChecklistCard`, `LiveFrameCard`, and `useLiveFrameSync`. Also removed the never-attached browser `DraftJournal` (`draftJournal.ts`) from `workspace.ts`; it carried no `// yj-patch:` annotations. |

## 24. v1.0.1 Security & Invariant Hardening (5 New Annotations; Net +5 vs Prior 213)

| # | Label | File | Reason |
|---|---|---|---|
| 1 | `noteRichText:asciiLowerAndGuard` | `src/core/shared/domain/noteRichText.ts` | Use length-preserving ASCII lowercasing (`asciiLower`) + `gt >= closeStart` guard so `U+0130` cannot drift index or loop infinitely, reject `/\`/backslash relative hrefs, and handle `\u2028`/`\u2029` lines uniformly. |
| 2 | `liveFrame:vaultPathIdempotentAndHidden` | `src/core/shared/domain/liveFrame.ts` | Strip leading/trailing whitespace and slashes together for idempotency and block `.`-prefixed hidden root segments (e.g., `.obsidian/`). |
| 3 | `frames:waterFillBreakOnBound` | `src/core/shared/domain/frames.ts` | Recompute water-filling remaining height immediately after locking any bound and reconcile residual rounding across the full constrained pool. |
| 4 | `linkImport:preserveTruncatedHost` | `src/core/frontend/application/linkImport.ts` | Preserve existing title when fallback placeholder matches truncated 200-char hostname. |
| 5 | `commands:frameNoSubBoard` | `src/core/shared/contracts/commands.ts` | Reject hybrid frame placements carrying `subBoardId`. |

## 25. v1.0.1 Desktop Acceptance Fixes (10 New Annotations; Net +10 vs Prior 218)

Fixes for the desktop acceptance defects on columns (drag z-order, checklist scrollbar on column entry, in-column re-ordering, column widening overlap). `Canvas.tsx` sheds the frame-resize controller into `columnFrameResize.ts` to stay under its legacy ceiling.

| # | Label | File | Reason |
|---|---|---|---|
| 1 | `columnPolicy:canvasNodeZLadder` | `src/core/shared/domain/columnPolicy.ts` | Bounded React Flow node z ladder (`frames <= 19`, `cards 20`, dragging `30` < node toolbar `35` < `--yj-z-hud`); frame ties fall back to the identical projection DOM order. |
| 2 | `columnPolicy:dropSlotAndFixedHeight` | `src/core/shared/domain/columnPolicy.ts` | `columnDropSlot` / `resolveColumnDrop`: direction-aware edge-vs-midpoint slot for in-column moves (top edge up, bottom edge down), centre for entering cards, explicit restack so the `(y,id)` sort reproduces the slot; dropped members take their content-fixed height. |
| 3 | `columnPolicy:pushRightNeighbors` | `src/core/shared/domain/columnPolicy.ts` | `pushColumnNeighbors`: widening a column chain-pushes vertically overlapping right-hand frames (+members) rightward keeping `min(24px, original gap)`; continuous and rightward-only. |
| 4 | `domain:columnPolicy` | `src/core/domain.ts` | Re-export the column policy helpers through the pure domain entrypoint. |
| 5 | `columnMembers:fixedHeight` | `src/core/frontend/application/columnMembers.ts` | `columnMemberFixedHeight(w, p)`: checklist `computeChecklistHeight(draft)`, compact document `100`, sub-board clamp `112..180` (same rules as column resize constraints / `fitFrame`). |
| 6 | `columnFrameResize:extractedController` | `src/core/frontend/adapters/reactflow/columnFrameResize.ts` | Frame/column resize controller moved out of `Canvas.tsx`; `settleColumnResize` feeds live preview (`onResize`) and the single committed `layout.patch` (`onResizeEnd`) with the same pushed neighbours, so 1 Undo step restores width and neighbours. |
| 7 | `Canvas:frameResizeModule` | `src/core/frontend/adapters/reactflow/Canvas.tsx` | Use `createFrameResize(w, internals, setNodes, resize)` instead of the inline controller. |
| 8 | `Canvas:boundedNodeZLadder` | `src/core/frontend/adapters/reactflow/Canvas.tsx` | Project node `zIndex` via `canvasNodeZIndex`; `.react-flow__node-card.dragging` is lifted by `obsidian-host.css` (`--yj-z-node-drag`). |
| 9 | `Canvas:columnDropSlotAndFixedHeight` | `src/core/frontend/adapters/reactflow/Canvas.tsx` | `finishDrag` runs `resolveColumnDrop` (slot + fixed heights) before `applyColumnReflow` inside the same `layoutGesture`. |
| 10 | `ChecklistCard:columnMountFit` | `src/core/frontend/features/ChecklistCard.tsx` | On mount / column entry, fit a column-member checklist to its content height once (no-op when within 2px, so no write loop). |

## 26. v1.0.1 Round 2 Gesture Release Fix (3 New Annotations; Net +3 vs Prior 228)

Desktop acceptance round 2: a card dragged into a column was released over a static `<audio controls>`; Chromium's native media controls (and `<iframe>`) swallow `pointerup`/`mouseup` even at window capture, so React Flow's `d3-drag` never ended. While any canvas gesture is live the container carries `data-yj-gesture-active="true"` and `obsidian-host.css` sets `pointer-events: none` on `audio`/`video`/`iframe` inside `.react-flow__nodes` (also whenever a `.react-flow__node.dragging` exists). The modules-layer `useCanvasDragDrop` marks `.canvas-region` the same way for external/cross-region drags (no core marker).

| # | Label | File | Reason |
|---|---|---|---|
| 1 | `columnFrameResize:gestureActiveAttr` | `src/core/frontend/adapters/reactflow/columnFrameResize.ts` | `GESTURE_ACTIVE_ATTR` + `setGestureActive(el, active)` shared helper (null-safe set/remove of `data-yj-gesture-active`). |
| 2 | `columnFrameResize:gestureActiveCallback` | `src/core/frontend/adapters/reactflow/columnFrameResize.ts` | `createFrameResize(..., onGestureActive?)`: `true` on `start` (even when the session is refused), `false` at the top of `end` (covers stale epoch/board, column, free-frame and deferred link branches) and again in the rAF settle only while that session still owns `resize.current`. |
| 3 | `Canvas:gestureActiveAttr` | `src/core/frontend/adapters/reactflow/Canvas.tsx` | Node drag lifecycle mirrors the flag on `.canvas`: `beginDrag` sets it, `finishDrag` / Escape cancel clear it, the unmount cleanup clears it; frame resize passes `setGestureActive(container.current, on)`. Net `Canvas.tsx` line count unchanged-or-lower (ceiling 2319). |

## 27. v1.0.2 Plan A Link Card Speed (5 New Annotations; Net +5 vs Prior 231)

Paste-to-card latency work. The existing `link-card/parse.mjs:nativeDomParserNoCheerio` site is extended in place (no new marker): `extractHtmlHeadSignals` no longer builds a `DOMParser` tree on the UI main thread and always runs `scanHtmlHeadSignals`, whose tight loops use `charCodeAt` ASCII checks (non-ASCII falls back to the original `/\s/` test) and which stops at the first top-level `</head>` once `<head>` produced metas/`<title>` and no later `ld+json` exists.

| # | Label | File | Reason |
|---|---|---|---|
| 1 | `linkCardLayout:eventDrivenHeightWait` | `src/core/frontend/application/linkCardLayout.ts` | `waitForLinkCardHeight(element, isReady, readSync, version, maxWaitMs = 1500)`: measure immediately when no image is pending; otherwise wait on pending `<img>` `load`/`error`, a `MutationObserver` (`data-image-pending` / `data-link-version` / `data-link-pending` / `src`) and an rAF coalescer, bounded by `maxWaitMs`, cleaning up every listener/observer/timer. Detached, version-mismatched or `data-link-geometry-active` cards resolve `undefined`. |
| 2 | `LinkCard:eventDrivenReadHeight` | `src/core/frontend/features/LinkCard.tsx` | `readHeight` delegates to `waitForLinkCardHeight` instead of fixed `15 × 100ms` polling (net `LinkCard.tsx` lines lower; ceiling 989). |
| 3 | `linkImport:preflightLinkPreview` | `src/core/frontend/application/linkImport.ts` | `preflightLinkPreview(w, url)` validates `singleLink` and fires `w.api("link-preview", { url })` (errors swallowed); the pending promise is handed once to the import's first non-manual `refreshLink` so a partial (uncached) result is not fetched twice. |
| 4 | `linkImport:watchLinkInterval120` | `src/core/frontend/application/linkImport.ts` | `watchLink` default `interval` 500 → 120 ms; `idleZeroInterval` self-stop unchanged. |
| 5 | `workspace:preflightLinkPreview` | `src/core/frontend/application/workspace.ts` | `importLink` calls `preflightLinkPreview(this, job.url)` right after `new LinkImport(...)` succeeds and before `job.resume`, so the network fetch overlaps `source.create` + `layout.patch` persistence (net `workspace.ts` lines unchanged; ceiling 1956). |

## 28. M1 NoteCard Markdown Tables & C1 Single-Source Project Cockpit Zone (11 New Annotations; Net +11 vs Prior 236)

Adds native GFM Markdown table rendering with lossless source-edit fallback to `NoteCard`, and lands the M0.5-confirmed C1 Project Cockpit Zone (`*_项目态势.md`) as a backward-compatible `view: "cockpit"` mode on `live-frame` with pure CSS auto-reflow inline track expansion (zero popup modals, zero Undo pollution, zero legacy line-ceiling growth).

| # | Label | File | Reason |
|---|---|---|---|
| 1 | `domain:noteRichTable` | `src/core/shared/domain/noteRichTable.ts` | Pure linear-time GFM pipe table detector (`hasMarkdownTable`), alignment parser, and class-aligned HTML renderer (`yj-ta-left/center/right`, zero inline `style` attributes for XSS property test compliance). |
| 2 | `noteRichText:markdownTables` | `src/core/shared/domain/noteRichText.ts` | Hook `parseTableBlock` and 2-line lookahead `isBlockStartLine(lines, idx)` into `markdownToRichHtml` while keeping `noteRichText.ts` below its 582-line ceiling. |
| 3 | `features/NoteMarkdownSourceEditor.tsx:tableSourceEditor` | `src/core/frontend/features/NoteMarkdownSourceEditor.tsx` | Lossless Markdown source editor for table-containing notes (leading dirty flush, debounced persistence, conditional Escape handling for `NodeExpansion` dialogs). |
| 4 | `features/NoteCard.tsx:tableSourceFallback` | `src/core/frontend/features/NoteCard.tsx` | Mount-latched mode selection in `NoteEditor` routing table notes to `NoteMarkdownSourceEditor` without mid-typing editor swaps. |
| 5 | `NoteRichEditor:externalTableGuard` | `src/core/frontend/features/NoteRichEditor.tsx` | Auto-upgrade from TipTap to lossless source mode when an external disk sync introduces a Markdown table while editing. |
| 6 | `domain:cockpitMarkdown` | `src/core/shared/domain/cockpitMarkdown.ts` | Pure parser for single-source `*_项目态势.md` (4 generic sections: `## 行动`, `## 推进项`, `## 管线`, `## 指标`), CRLF-preserving in-place action/step checkbox togglers, starter template, and external AI sync rules. |
| 7 | `liveFrame:cockpitViewConfig` | `src/core/shared/domain/liveFrame.ts` | Optional `view?: "cockpit" \| "document"` on `LiveFrameConfig` (auto-defaults to `"cockpit"` for `*_项目态势.md`), `isCockpitLiveFrame`, and cockpit sync contract injection in `buildAgentCopyPrompt`. |
| 8 | `features/CockpitCard.tsx:cockpitZone` | `src/core/frontend/features/CockpitCard.tsx` | C1 Project Cockpit shell with serialized optimistic checkbox write queue, `useUpdateNodeInternals` handle sync, hover-revealed actions, and live-file sync strip. |
| 9 | `features/CockpitBody.tsx:cockpitBody` | `src/core/frontend/features/CockpitBody.tsx` | Extracted C1 Project Cockpit body presenter (P0/P1/P2 action checklist, inline multi-expand tracks with center hairline step grid & source quote, bottom pipeline/KPI strip, and unstructured fallback). |
| 10 | `features/LiveFrameCard.tsx:cockpitViewSwitch` | `src/core/frontend/features/LiveFrameCard.tsx` | Route `view === "cockpit"` live-frames to `CockpitCard`, expose 1-click `控台 ↔ 原文` view switch, and pass `renderMd: !isCockpitView` into `useLiveFrameSync`. |
| 11 | `application/cockpitNodeLayout.ts:cockpitLayout` | `src/core/frontend/application/cockpitNodeLayout.ts` | Pure layout helpers for `defaultCardPlacementSize` (`868×620` cockpit), top-level auto-height `FlowNode` projection (omitting fixed `height` while preserving `measured`), live visible height for edge ports, and horizontal-only `NodeResizeControl` bounds (shrinking `Canvas.tsx` and `workspace.ts` below ceilings). |

## 29. Cockpit Inline CRUD (2 New Annotations; Net +2 vs Prior 247)

Replaces the collapsed raw-text Cockpit source editor with lossless CRLF/LF-preserving structured inline CRUD for `*_项目态势.md`, keeping quote source suffixes intact and zero Undo pollution.

| # | Label | File | Reason |
|---|---|---|---|
| 1 | `domain:cockpitEditor` | `src/core/shared/domain/cockpitEditor.ts` | Pure CRLF/LF-preserving CRUD helpers for `## 行动`, `## 推进项`, child steps, quotes (preserving `—— 来源` suffix), `## 管线`, and `## 指标`, with pipe/newline sanitization, `\t`/space indent preservation, score/explicit-`segs` sync, and canonical missing-section insertion. |
| 2 | `features/CockpitInlineEditors.tsx:cockpitInlineEditors` | `src/core/frontend/features/CockpitInlineEditors.tsx` | Hairline inline editor inputs/textareas and 2-click `InlineConfirmDeleteButton` with `nodrag nopan nowheel`, IME `isComposing` guard, capture-phase `Escape` cancel, and Lucide-only icons for `CockpitBody`. |

## 30. Semi-Auto Cockpit Digest (1 New Annotation; Net +1 vs Prior 249)

Adds pure-TS secret redaction, JSONL/text/Markdown normalization, strict prompt building, deterministic verbatim quote verification, and target-shift-safe multi-op proposal application for `*_项目态势.md`, paired with the Console-reusing review modal in `src/modules/canvas/`.

| # | Label | File | Reason |
|---|---|---|---|
| 1 | `domain:cockpitDigest` | `src/core/shared/domain/cockpitDigest.ts` | Pure-TS digest ingest (`redactDigestSecrets`, `normalizeDigestSource`), prompt builder (`buildCockpitDigestPrompt`), strict schema & verbatim quote verifier (`parseAndVerifyDigestProposals`), and sequential target-shift-safe `cockpitEditor.ts` applier (`applyDigestProposals`) preserving CRLF/LF, `—— 来源`, and unknown sections. |

## 31. M2.5 Vault Inbox, Fast Pre-Extract & Drift/Conflict Hints (3 New Annotations; Net +3 vs Prior 250)

Adds deterministic KPI drift, mixed placeholder, and proposal conflict detectors, a pluggable Jev-style decision/classification contract with a zero-LLM rule-based scorer, and the extracted `CockpitHeader` carrying a quiet Vault-internal inbox unread badge.

| # | Label | File | Reason |
|---|---|---|---|
| 1 | `domain:cockpitSignals` | `src/core/shared/domain/cockpitSignals.ts` | Pure-TS deterministic detectors (`detectPendingKpiDrift`, `detectMixedPlaceholders`, `detectProposalConflicts`) flagging stale open-count KPIs, mixed starter placeholders with real entries, and conflicting digest proposals. |
| 2 | `domain:cockpitDecision` | `src/core/shared/domain/cockpitDecision.ts` | Pure pluggable `CockpitDecisionClassifier` contract, verbatim candidate slicer (`extractDecisionCandidates`), zero-LLM Chinese/English rule scorer (`classifyCandidatesRuleBased`), and quote-verified proposal converter (`decisionCandidatesToProposals`). |
| 3 | `features/CockpitHeader.tsx:cockpitHeader` | `src/core/frontend/features/CockpitHeader.tsx` | Header and external-sync strip extracted out of `CockpitCard.tsx`, displaying a quiet unread badge driven by `data-yj-cockpit-inbox-unread` / `yj:cockpit-inbox-count` without importing `src/modules/`. |

## 32. Atomic Cards Duplicate Contract (1 New Annotation; Net +1 vs Prior 253)

Adds the atomic `cards.duplicate` action so duplicating or pasting `note`/`checklist` cards clones independent sources in 1 Undo/Redo step while media/link cards share their original source and column members stay inside their column with automatic reflow.

| # | Label | File | Reason |
|---|---|---|---|
| 1 | `commands:cardsDuplicate` | `src/core/shared/contracts/commands.ts` | Add atomic `cards.duplicate` action union member and validator delegating placement/relation checks to `layout.patch` validation. |

## 33. Form 1 AI Morphing Capsule, DAW Take Layers, Vellum Slot & Group Frame AI Actions (5 New Annotations; Net +5 vs Prior 254)

Extends `cards.create` for atomic 1-step `Ctrl+Z` creation of spawned `note`/`checklist`/`live-frame` cards together with connecting relations or replaced pasted cards, adds session DAW `v2/v1` Take layering & pasted Markdown split switches inside the `30px` node toolbar (zero face badges at rest), tags pending external-AI placeholder cards for translucent vellum tracing-paper styling, and adds hover/selected group-level AI quick actions on Group Frame headers.

| # | Label | File | Reason |
|---|---|---|---|
| 1 | `application/aiTakes.ts:aiTakeLayers` | `src/core/frontend/application/aiTakes.ts` | Session reactive store for DAW `v2/v1` non-destructive AI rewrites, pasted multi-section Markdown split drafts, and DOM-only `920ms` top-edge shimmer triggers. |
| 2 | `commands:cardsCreateRelationsAndLiveFrame` | `src/core/shared/contracts/commands.ts` | Allow `"live-frame"` items, optional `relations`, and optional `removePlacements` in `cards.create` so spawned cards, edges, vellum slots, and paste-splits commit in 1 Undo step. |
| 3 | `NodeControls:takeAndSplitToolbar` | `src/core/frontend/adapters/reactflow/NodeControls.tsx` | Expose quiet `原稿 / AI版` and `拆为 N 卡` pills inside the `30px` single-selection `NodeToolbar` while extracting `LinkToolsHost` into `LinkToolsHost.tsx`. |
| 4 | `LiveFrameCard:vellumPlaceholderAttr` | `src/core/frontend/features/LiveFrameCard.tsx` | Toggle `data-placeholder-waiting` on `.card.live-frame` when waiting for external AI file delivery so vellum CSS applies without `:has()`. |
| 5 | `FrameCard:groupAiQuickActions` | `src/core/frontend/features/FrameCard.tsx` | Expose hover/selected `汇总本组` and `整组派外部` header quick actions on non-column Group Frames (`memberCount > 0`) via bubbling `yj:frame-ai-action` without violating the `core -> modules` DAG. |

## 34. P0 Local CJK-BM25F Global Search & Clean Workbench Identity (5 New Annotations; Net +5 vs Prior 259)

Adds a zero-dependency pure-TS CJK Unigram/Bigram + English Stem BM25F full-text search and calm resurfacing engine across all board cards, unplaced orphan sources, and standalone attachments, exposes `centerOn` on `CanvasHandle` for cross-board fly-to navigation, and removes residual `CineAI Studio` / `Cast` prototype onboarding strings.

| # | Label | File | Reason |
|---|---|---|---|
| 1 | `domain:bm25Search` | `src/core/shared/domain/bm25Search.ts` | Pure-TS CJK unigram/bigram + English stem BM25F inverted index, query-centered snippet extractor, unplaced orphan detector, and gated board-context old-card resurfacing. |
| 2 | `domain:exportBm25Search` | `src/core/domain.ts` | Re-export `bm25Search.ts` through the pure domain entrypoint for both `canvas` and `console` modules. |
| 3 | `Canvas:centerOnHandle` | `src/core/frontend/adapters/reactflow/Canvas.tsx` | Expose `centerOn(fx, fy, zoom?)` on `CanvasHandle` via React Flow `setCenter` without increasing `Canvas.tsx` line count. |
| 4 | `Home:workbenchIdentityCopy` | `src/core/frontend/features/Home.tsx` | Replace legacy `CineAI Studio` / `专业生成式影视创作工作台` / hardcoded light-theme footer with `Youjula Workbench` local-first identity copy. Link to the same optional example as the canvas. |
| 5 | `example:workbenchStarterCards` | `src/core/frontend/features/example.ts` | Open or create the editable lunar podcast board on request. First launch stays blank. |

## 35. P1 Deterministic Spatial-Topological Artifact Convergence (2 New Annotations; Net +2 vs Prior 264)

Adds a zero-LLM deterministic spatial-topological Markdown compiler turning selected canvas cards, frames, causal edges, and footnotes into publishable or Agent-ready Markdown deliverables (`100%` verbatim fidelity, `0` latency), wired to Group Frame headers and the 36px multi-selection capsule.

| # | Label | File | Reason |
|---|---|---|---|
| 1 | `domain:artifactConvergence` | `src/core/shared/domain/artifactConvergence.ts` | Pure-TS frame clustering, Kahn DAG topological sort with `(y-band 80px, x)` reading-order tie-breaker, checklist/link footnote formatting, and hydrated embedded-doc inlining. |
| 2 | `domain:exportArtifactConvergence` | `src/core/domain.ts` | Re-export `compileSpatialArtifactMarkdown` and types through the pure domain entrypoint. |

## 36. Direct Raw Attachment Paths & Task Prompt in External AI Bundle (2 New Annotations; Net +2 vs Prior 266)

Emits direct Vault-relative and machine-absolute binary attachment file paths (`attachments/<id>.<ext>`) in `buildAgentCopyPrompt` so external CLI/Agent tools can directly read PDFs, DOCX files, images, videos, and audio files without indirection.

| # | Label | File | Reason |
|---|---|---|---|
| 1 | `liveFrame:attachmentAbsPath` | `src/core/shared/domain/liveFrame.ts` | Optional `resolveAttachmentPath` in `BuildAgentCopyInput` emitting `附件原件路径` and `附件本机绝对路径` for media and document cards. |
| 2 | `liveFrame:externalTaskPrompt` | `src/core/shared/domain/liveFrame.ts` | Optional `taskPrompt` emitting `### 本次任务要求` when dispatching external AI with a typed inline requirement, plus dual sync rules when live-frames and managed notes coexist. |

## Optional podcast board (4 new annotations)

| # | Label | File | Reason |
|---|---|---|---|
| 1 | `commands:exampleBoard` | `src/core/shared/contracts/commands.ts` | An optional local cover ID opts board creation into a template in one transaction. A cover without an example key retains the original podcast behavior. |
| 2 | `commands:exampleCoverValidation` | `src/core/shared/contracts/commands.ts` | Validate the cover identity before the executor resolves the attachment. |
| 3 | `model:exampleIdentity` | `src/core/shared/domain/model.ts` | Mark the template without reserving a title or reusing old board and discussion IDs. |
| 4 | `workspace:exampleRetry` | `src/core/frontend/application/workspace.ts` | A rejected template has no user draft. Keep navigation and retries available after a known rejection. |

## Optional example boards (4 new annotations)

| # | Label | File | Reason |
|---|---|---|---|
| 1 | `domain:exampleCatalog` | `src/core/shared/domain/examples.ts` | Define the five board identities and their labels for both desktop and browser pickers. |
| 2 | `domain:exportExampleCatalog` | `src/core/domain.ts` | Export the same pure catalogue through both core entrypoints. |
| 3 | `commands:validateExampleKey` | `src/core/shared/contracts/commands.ts` | Reject unknown templates and explicit keys without a cover. |
| 4 | `example:latestChoice` | `src/core/frontend/features/example.ts` | Reopen by template identity, coalesce repeat requests, and ignore stale choices during cover rendering. |

## Interface and example localization (48 new annotations)

| # | Label | File | Reason |
|---|---|---|---|
| 1 | `uiLanguage:attachmentReader` | `src/core/frontend/application/attachmentReader.ts` | Resolve interface labels using the shared bilingual catalogue. |
| 2 | `uiLanguage:collectionClipboard` | `src/core/frontend/application/collectionClipboard.ts` | Resolve interface labels using the shared bilingual catalogue. |
| 3 | `uiLanguage:linkImport` | `src/core/frontend/application/linkImport.ts` | Resolve interface labels using the shared bilingual catalogue. |
| 4 | `uiLanguage:nodeCapabilities` | `src/core/frontend/application/nodeCapabilities.ts` | Resolve interface labels using the shared bilingual catalogue. |
| 5 | `uiLanguage:titleDrafts` | `src/core/frontend/application/titleDrafts.ts` | Resolve interface labels using the shared bilingual catalogue. |
| 6 | `uiLanguage:upload` | `src/core/frontend/application/upload.ts` | Resolve interface labels using the shared bilingual catalogue. |
| 7 | `uiLanguage:workspace` | `src/core/frontend/application/workspace.ts` | Resolve interface labels using the shared bilingual catalogue. |
| 8 | `uiLanguage:registry` | `src/core/frontend/composition/registry.ts` | Resolve interface labels using the shared bilingual catalogue. |
| 9 | `uiLanguage:agentHandoff` | `src/core/frontend/features/agentHandoff.tsx` | Resolve interface labels using the shared bilingual catalogue. |
| 10 | `uiLanguage:CardPreviewPrimitives` | `src/core/frontend/features/CardPreviewPrimitives.tsx` | Resolve interface labels using the shared bilingual catalogue. |
| 11 | `uiLanguage:ChecklistCard` | `src/core/frontend/features/ChecklistCard.tsx` | Resolve interface labels using the shared bilingual catalogue. |
| 12 | `uiLanguage:CockpitBody` | `src/core/frontend/features/CockpitBody.tsx` | Resolve interface labels using the shared bilingual catalogue. |
| 13 | `uiLanguage:CockpitCard` | `src/core/frontend/features/CockpitCard.tsx` | Resolve interface labels using the shared bilingual catalogue. |
| 14 | `uiLanguage:CockpitHeader` | `src/core/frontend/features/CockpitHeader.tsx` | Resolve interface labels using the shared bilingual catalogue. |
| 15 | `uiLanguage:CockpitInlineEditors` | `src/core/frontend/features/CockpitInlineEditors.tsx` | Resolve interface labels using the shared bilingual catalogue. |
| 16 | `uiLanguage:DocumentCard` | `src/core/frontend/features/DocumentCard.tsx` | Resolve interface labels using the shared bilingual catalogue. |
| 17 | `uiLanguage:DocumentReader` | `src/core/frontend/features/DocumentReader.tsx` | Resolve interface labels using the shared bilingual catalogue. |
| 18 | `uiLanguage:EditableCardTitle` | `src/core/frontend/features/EditableCardTitle.tsx` | Resolve interface labels using the shared bilingual catalogue. |
| 19 | `uiLanguage:FrameCard` | `src/core/frontend/features/FrameCard.tsx` | Resolve interface labels using the shared bilingual catalogue. |
| 20 | `uiLanguage:Home` | `src/core/frontend/features/Home.tsx` | Resolve interface labels using the shared bilingual catalogue. |
| 21 | `uiLanguage:ImageCard` | `src/core/frontend/features/ImageCard.tsx` | Resolve interface labels using the shared bilingual catalogue. |
| 22 | `uiLanguage:LinkCard` | `src/core/frontend/features/LinkCard.tsx` | Resolve interface labels using the shared bilingual catalogue. |
| 23 | `uiLanguage:LinkEntry` | `src/core/frontend/features/LinkEntry.tsx` | Resolve interface labels using the shared bilingual catalogue. |
| 24 | `uiLanguage:LiveFrameBody` | `src/core/frontend/features/LiveFrameBody.tsx` | Resolve interface labels using the shared bilingual catalogue. |
| 25 | `uiLanguage:LiveFrameCard` | `src/core/frontend/features/LiveFrameCard.tsx` | Resolve interface labels using the shared bilingual catalogue. |
| 26 | `uiLanguage:MediaCard` | `src/core/frontend/features/MediaCard.tsx` | Resolve interface labels using the shared bilingual catalogue. |
| 27 | `uiLanguage:NodeExpansion` | `src/core/frontend/features/NodeExpansion.tsx` | Resolve interface labels using the shared bilingual catalogue. |
| 28 | `uiLanguage:NodePreview` | `src/core/frontend/features/NodePreview.tsx` | Resolve interface labels using the shared bilingual catalogue. |
| 29 | `uiLanguage:NoteCard` | `src/core/frontend/features/NoteCard.tsx` | Resolve interface labels using the shared bilingual catalogue. |
| 30 | `uiLanguage:NoteFormatPopovers` | `src/core/frontend/features/NoteFormatPopovers.tsx` | Resolve interface labels using the shared bilingual catalogue. |
| 31 | `uiLanguage:NoteFormatToolbar` | `src/core/frontend/features/NoteFormatToolbar.tsx` | Resolve interface labels using the shared bilingual catalogue. |
| 32 | `uiLanguage:NoteMarkdownSourceEditor` | `src/core/frontend/features/NoteMarkdownSourceEditor.tsx` | Resolve interface labels using the shared bilingual catalogue. |
| 33 | `uiLanguage:NoteRichEditor` | `src/core/frontend/features/NoteRichEditor.tsx` | Resolve interface labels using the shared bilingual catalogue. |
| 34 | `uiLanguage:ReadonlyTextCard` | `src/core/frontend/features/ReadonlyTextCard.tsx` | Resolve interface labels using the shared bilingual catalogue. |
| 35 | `uiLanguage:SubBoardAppearancePopover` | `src/core/frontend/features/SubBoardAppearancePopover.tsx` | Resolve interface labels using the shared bilingual catalogue. |
| 36 | `uiLanguage:SubBoardCard` | `src/core/frontend/features/SubBoardCard.tsx` | Resolve interface labels using the shared bilingual catalogue. |
| 37 | `uiLanguage:useLiveFrameInlineEdit` | `src/core/frontend/features/useLiveFrameInlineEdit.ts` | Resolve interface labels using the shared bilingual catalogue. |
| 38 | `uiLanguage:Canvas` | `src/core/frontend/adapters/reactflow/Canvas.tsx` | Resolve interface labels using the shared bilingual catalogue. |
| 39 | `uiLanguage:MediaResizeHandles` | `src/core/frontend/adapters/reactflow/MediaResizeHandles.tsx` | Resolve interface labels using the shared bilingual catalogue. |
| 40 | `uiLanguage:NodeControls` | `src/core/frontend/adapters/reactflow/NodeControls.tsx` | Resolve interface labels using the shared bilingual catalogue. |
| 41 | `uiLanguage:NodeTakeToolbarItems` | `src/core/frontend/adapters/reactflow/NodeTakeToolbarItems.tsx` | Resolve interface labels using the shared bilingual catalogue. |
| 42 | `uiLanguage:NodeShell` | `src/core/frontend/features/nodes/NodeShell.tsx` | Resolve interface labels using the shared bilingual catalogue. |
| 43 | `commands:validateExampleLanguage` | `src/core/shared/contracts/commands.ts` | Only English examples may carry an explicit language variant. |
| 44 | `example:languageIdentity` | `src/core/frontend/features/example.ts` | Open a separate copy per language without changing saved cards. |
| 45 | `uiLanguage:artifactConvergence` | `src/core/shared/domain/artifactConvergence.ts` | Localize generated headings and fallback labels. |
| 46 | `uiLanguage:bm25Search` | `src/core/shared/domain/bm25Search.ts` | Localize generated headings and fallback labels. |
| 47 | `uiLanguage:subboards` | `src/core/shared/domain/subboards.ts` | Localize generated headings and fallback labels. |
| 48 | `uiLanguage:model` | `src/core/shared/domain/model.ts` | Localize generated headings and fallback labels. |

## Window-aware rendering and interaction styles (9 new annotations)

| # | Label | File | Reason |
|---|---|---|---|
| 1 | `Canvas:dragPresentation` | `src/core/frontend/adapters/reactflow/Canvas.tsx` | Reflect active drags on the canvas and let scoped styles set the node layer and tray opacity. |
| 2 | `Canvas:desktopInlineAiAction` | `src/core/frontend/adapters/reactflow/Canvas.tsx` | Identify the inline AI action independently of its icon or label. |
| 3 | `NodeControls:nodeActionId` | `src/core/frontend/adapters/reactflow/NodeControls.tsx` | Share action identifiers between toolbar and menu controls. |
| 4 | `attachmentReader:ownerDocument` | `src/core/frontend/application/attachmentReader.ts` | Create video, download and image conversion elements in the host document. |
| 5 | `workspace:downloadDocument` | `src/core/frontend/application/workspace.ts` | Create the draft export link in the board’s document. |
| 6 | `CockpitBody:tableLayout` | `src/core/frontend/features/CockpitBody.tsx` | Mark table previews for full-width reading without a descendant selector. |
| 7 | `LinkCard:desktopRefreshAction` | `src/core/frontend/features/LinkCard.tsx` | Mark both link refresh controls for hosts without live previews. |
| 8 | `NoteRichEditor:highlightForeground` | `src/core/frontend/features/NoteRichEditor.tsx` | Preserve the editor highlight background and let the theme choose readable ink. |
| 9 | `useLiveFrameSync:detachedPreview` | `src/core/frontend/features/useLiveFrameSync.ts` | Create preview and fallback nodes in their embedding pane. |

## Canvas GPU dot-grid & incremental node/edge reference caching (4 new annotations)

| # | Label | File | Reason |
|---|---|---|---|
| 1 | `canvasPerf:gpuGridAndGraphCache` | `src/core/frontend/adapters/reactflow/canvasPerf.tsx` | Add GPU-translated periodic dot-grid background, board summary cache, and O(1) per-node/per-edge fast-path reference memoization so stationary nodes skip `@xyflow/system` `adoptUserNodes` and `nodeSig` work. |
| 2 | `Canvas:useGraphCacheAndGpuGrid` | `src/core/frontend/adapters/reactflow/Canvas.tsx` | Wire `CanvasGraphMemoCache`, `GpuDotBackground`, mid-drag boundary-port stabilization, wheel `onMoveEnd` settle coalescing, and `onlyRenderVisibleElements` hysteresis into `FlowCanvas`. |
| 3 | `NoteFormatToolbar:rafViewportCoalesce` | `src/core/frontend/features/NoteFormatToolbar.tsx` | Coalesce viewport and resize reposition callbacks via `requestAnimationFrame` to avoid synchronous mid-pan forced reflows. |
| 4 | `NodeControls:hideToolbarWhileDragging` | `src/core/frontend/adapters/reactflow/NodeControls.tsx` | Suspend floating frosted-glass `NodeToolbar` and resize handles during active node drag to eliminate moving backdrop-blur readbacks and portal reflows. |
