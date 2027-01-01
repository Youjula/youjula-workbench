import offlineLayout from "../../src/modules/vault/offline-layout.json" with { type: "json" };
import assert from "node:assert/strict";
import { basename, resolve } from "node:path";

/**
 * Device-pixel snapping tolerance for computed border/outline widths. On
 * fractional DPI (125%/150%/175%) Chromium floors widths to whole device
 * pixels, so `1px` reads `0.666667px` at 150% and `2px` reads `1.6px` at 125%
 * (`1.71429px` at 175%); the ranges still reject a
 * `2px` border jump and a missing (`0px`) selection outline.
 */
export const CSS_1PX_RANGE = Object.freeze([0.5, 1.15]);
export const CSS_2PX_RANGE = Object.freeze([1.5, 2.2]);

/** Parse a computed `NNpx` width; `NaN` for empty / non-numeric values. */
export function parseCssPx(raw) {
  return Number.parseFloat(String(raw ?? ""));
}

export function assertCssPxWithin(raw, [min, max], message) {
  const px = parseCssPx(raw);
  assert.ok(Number.isFinite(px) && px >= min && px <= max, `${message} (expected ${min}..${max}px)`);
}

/**
 * Resolve CDP endpoint, isolated Vault paths, and evidence directory.
 * Defaults preserve `.local/test-vault` + `127.0.0.1:19225`, while supporting
 * `YJ_CDP_PORT`, `YJ_TEST_VAULT`, `YJ_EVIDENCE_DIR`, and `YJ_M3_SHOT_DIR`.
 */
export function resolveCdpConfig(root, evidenceSubdir = "") {
  const port = (process.env.YJ_CDP_PORT || "19225").trim();
  const vaultDir = resolve(root, process.env.YJ_TEST_VAULT || ".local/test-vault");
  const pluginDir = resolve(vaultDir, offlineLayout.defaultConfigDir, "plugins/youjula-workbench");
  const evidenceDir = resolve(
    root,
    process.env.YJ_EVIDENCE_DIR ||
      (evidenceSubdir ? `.local/evidence/${evidenceSubdir}` : ".local/evidence"),
  );
  return {
    port,
    cdpUrl: `http://127.0.0.1:${port}`,
    vaultDir,
    expectedVault: vaultDir.replaceAll("\\", "/"),
    vaultName: basename(vaultDir),
    evidenceDir,
    m3ShotDir: process.env.YJ_M3_SHOT_DIR ? resolve(process.env.YJ_M3_SHOT_DIR) : "",
    statePath: resolve(pluginDir, "state.json"),
    dataJsonPath: resolve(pluginDir, "data.json"),
    legacyStatePath: resolve(vaultDir, offlineLayout.legacyStatePath),
    boardsNotesDir: resolve(vaultDir, "Youjula Workbench/画板"),
    boardNotesDir: resolve(vaultDir, "Youjula Workbench/画板/示例工作台 · 链接卡与画布"),
    trashBoardNotesDir: resolve(vaultDir, "Youjula Workbench/回收站/示例工作台 · 链接卡与画布"),
    attachmentsDir: resolve(vaultDir, "Youjula Workbench/attachments"),
    dailyRootDir: resolve(vaultDir, "Youjula Workbench/日常"),
    discussionsDir: resolve(pluginDir, "discussions"),
    agentOutputDir: resolve(vaultDir, "Youjula Workbench/Agent产出"),
  };
}

/**
 * Audit unclipped `.react-flow__handle` geometry and uniform selection borders
 * across EVERY rendered `.react-flow__node` on the active canvas.
 */
export async function auditCanvasNodeHandlesAndSelection(page, expectedKinds = []) {
  const audit = await page.evaluate(() => {
    const nodes = [...document.querySelectorAll(".youjula-workbench-root .react-flow__node")];
    return nodes.map((node) => {
      const card = node.querySelector(".card");
      const sbTile = node.querySelector(".yj-sb-tile");
      const cardCs = card ? getComputedStyle(card) : null;
      const tileCs = sbTile ? getComputedStyle(sbTile) : null;
      const cardRect = card?.getBoundingClientRect() ?? null;
      const leftEl = card?.querySelector('.react-flow__handle[data-handlepos="left"]');
      const rightEl = card?.querySelector('.react-flow__handle[data-handlepos="right"]');
      const leftRect = leftEl?.getBoundingClientRect() ?? null;
      const rightRect = rightEl?.getBoundingClientRect() ?? null;
      const leftCs = leftEl ? getComputedStyle(leftEl) : null;
      const classes = card ? [...card.classList] : [];
      const kind = classes.find((c) => c !== "card" && c !== "selected") || "unknown";
      return {
        id: node.getAttribute("data-id") || "",
        kind,
        selected: node.classList.contains("selected"),
        overflow: cardCs?.overflow ?? "",
        overflowX: cardCs?.overflowX ?? "",
        overflowY: cardCs?.overflowY ?? "",
        cardOutlineWidth: cardCs?.outlineWidth ?? "",
        cardOutlineStyle: cardCs?.outlineStyle ?? "",
        tileBorderTopWidth: tileCs?.borderTopWidth ?? "",
        tileOutlineWidth: tileCs?.outlineWidth ?? "",
        tileOutlineStyle: tileCs?.outlineStyle ?? "",
        cardRect: cardRect
          ? { x: cardRect.x, right: cardRect.right, width: cardRect.width, height: cardRect.height }
          : null,
        leftHandle: leftRect
          ? { x: leftRect.x, width: leftRect.width, zIndex: leftCs?.zIndex ?? "" }
          : null,
        rightHandle: rightRect ? { right: rightRect.right, width: rightRect.width } : null,
      };
    });
  });

  assert.ok(audit.length > 0, "Expected >= 1 rendered canvas node for handle audit");
  const seenKinds = new Set();
  for (const item of audit) {
    seenKinds.add(item.kind);
    assert.notEqual(item.overflow, "hidden", `Node ${item.id} (${item.kind}) must not clip handles with overflow: hidden`);
    assert.notEqual(item.overflow, "clip", `Node ${item.id} (${item.kind}) must not clip handles with overflow: clip`);
    assert.notEqual(item.overflowX, "hidden", `Node ${item.id} (${item.kind}) overflow-x must not be hidden`);
    assert.notEqual(item.overflowY, "hidden", `Node ${item.id} (${item.kind}) overflow-y must not be hidden`);

    if (item.kind !== "frame") {
      assert.ok(item.cardRect, `Missing .card rect for ${item.id} (${item.kind})`);
      assert.ok(
        item.leftHandle && item.leftHandle.width >= 6 && item.leftHandle.x < item.cardRect.x + 2,
        `Clipped or missing left handle on ${item.id} (${item.kind}): handle=${JSON.stringify(item.leftHandle)} card=${JSON.stringify(item.cardRect)}`,
      );
      assert.ok(
        item.rightHandle &&
          item.rightHandle.width >= 6 &&
          item.rightHandle.right > item.cardRect.right - 2,
        `Clipped or missing right handle on ${item.id} (${item.kind}): handle=${JSON.stringify(item.rightHandle)} card=${JSON.stringify(item.cardRect)}`,
      );
      assert.ok(
        Number(item.leftHandle.zIndex) >= 5,
        `Expected .react-flow__handle z-index >= 5 on ${item.id} (${item.kind}), got ${item.leftHandle.zIndex}`,
      );
    }

    if (item.selected) {
      if (item.kind === "subboard") {
        assertCssPxWithin(
          item.tileBorderTopWidth,
          CSS_1PX_RANGE,
          `Selected sub-board tile border must stay 1px (no layout jump), got ${item.tileBorderTopWidth}`,
        );
        assertCssPxWithin(
          item.tileOutlineWidth,
          CSS_2PX_RANGE,
          `Selected sub-board tile outline must match 2px .card.selected, got ${item.tileOutlineWidth}`,
        );
      } else if (item.kind !== "frame") {
        assertCssPxWithin(
          item.cardOutlineWidth,
          CSS_2PX_RANGE,
          `Selected ${item.kind} card outline must be 2px, got ${item.cardOutlineWidth}`,
        );
      }
    }
  }

  for (const expected of expectedKinds) {
    assert.ok(
      seenKinds.has(expected),
      `Expected canvas node kind '${expected}' during universal handle audit; saw [${[...seenKinds].join(", ")}]`,
    );
  }
  return { count: audit.length, kinds: [...seenKinds], items: audit };
}

/**
 * Verify `.node-dialog[data-expand-kind]` sizing fits inside `.youjula-workbench-root`
 * without overflow and renders a slim <= 52px header.
 */
export async function assertExpandedDialogGeometry(page, expectedKind) {
  const m = await page.evaluate((kind) => {
    const rootEl = document.querySelector(".youjula-workbench-root");
    const dlg = rootEl?.querySelector(`.node-dialog[data-expand-kind="${kind}"]`);
    const header = dlg?.querySelector(":scope > header");
    const rootRect = rootEl?.getBoundingClientRect();
    const dlgRect = dlg?.getBoundingClientRect();
    const headerRect = header?.getBoundingClientRect();
    return {
      found: Boolean(dlg),
      expandKind: dlg?.getAttribute("data-expand-kind") ?? "",
      expandFormat: dlg?.getAttribute("data-expand-format") ?? "",
      rootWidth: rootRect?.width ?? 0,
      rootHeight: rootRect?.height ?? 0,
      width: dlgRect?.width ?? 0,
      height: dlgRect?.height ?? 0,
      left: dlgRect?.left ?? 0,
      top: dlgRect?.top ?? 0,
      right: dlgRect?.right ?? 0,
      bottom: dlgRect?.bottom ?? 0,
      rootLeft: rootRect?.left ?? 0,
      rootTop: rootRect?.top ?? 0,
      rootRight: rootRect?.right ?? 0,
      rootBottom: rootRect?.bottom ?? 0,
      headerHeight: headerRect?.height ?? 0,
    };
  }, expectedKind);

  assert.equal(m.found, true, `Expected .node-dialog[data-expand-kind="${expectedKind}"]`);
  assert.ok(m.width > 0 && m.height > 0, `Expected non-zero dialog dimensions for ${expectedKind}`);
  assert.ok(
    m.left >= m.rootLeft + 8 &&
      m.right <= m.rootRight - 8 &&
      m.top >= m.rootTop + 8 &&
      m.bottom <= m.rootBottom - 8,
    `Expanded dialog (${expectedKind}) overflows root container: ${JSON.stringify(m)}`,
  );
  assert.ok(
    m.headerHeight > 0 && m.headerHeight <= 52,
    `Expected slim <= 52px dialog header on ${expectedKind}, got ${m.headerHeight}`,
  );
  return m;
}

/**
 * Wait for Obsidian plugin trust prompt / command readiness and dismiss any leftover modals.
 */
export async function ensurePluginReadyAndDismissModals(
  page,
  commandId = "youjula-workbench:open-workbench",
) {
  const trustLabels = [
    "信任仓库作者并启用插件",
    "Trust author and enable plugins",
    "开启第三方插件",
    "Turn on community plugins",
  ];
  let clickedTrustPrompt = false;
  const trustDeadline = Date.now() + 18000;
  while (Date.now() < trustDeadline) {
    const hasCommand = await page.evaluate(
      (cid) => Boolean(window.app?.commands?.commands?.[cid]),
      commandId,
    );
    if (hasCommand) break;
    let clicked = false;
    for (const label of trustLabels) {
      const btn = page.getByRole("button", { name: label, exact: true });
      if ((await btn.count()) > 0 && (await btn.first().isVisible())) {
        await btn.first().click();
        clickedTrustPrompt = true;
        clicked = true;
        await page.waitForTimeout(400);
        break;
      }
    }
    if (!clicked) {
      await page.waitForTimeout(150);
    }
  }

  await page.waitForFunction(
    (cid) => Boolean(window.app?.commands?.commands?.[cid]),
    commandId,
    { timeout: 15000 },
  );

  if (clickedTrustPrompt) {
    const modalDeadline = Date.now() + 1500;
    while (Date.now() < modalDeadline) {
      const closeBtn = page.locator(".modal-container .modal-close-button");
      if ((await closeBtn.count()) > 0 && (await closeBtn.first().isVisible())) {
        await closeBtn.first().click();
        await page.waitForTimeout(200);
        break;
      }
      await page.waitForTimeout(100);
    }
  }
  for (let i = 0; i < 4; i++) {
    const closeBtn = page.locator(".modal-container .modal-close-button");
    if ((await closeBtn.count()) > 0 && (await closeBtn.first().isVisible())) {
      await closeBtn.first().click();
      await page.waitForTimeout(200);
    } else {
      break;
    }
  }
}
