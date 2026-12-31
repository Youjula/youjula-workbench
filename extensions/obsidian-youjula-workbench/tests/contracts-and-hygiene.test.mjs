import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const srcRoot = resolve(root, "src");

function walkCodeFiles(dir, exts = [".ts", ".tsx", ".mts", ".mjs"]) {
  const out = [];
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const abs = resolve(dir, ent.name);
    if (ent.isDirectory()) {
      out.push(...walkCodeFiles(abs, exts));
    } else if (ent.isFile() && exts.some((ext) => ent.name.endsWith(ext))) {
      out.push(abs);
    }
  }
  return out;
}

test("every non-creation Action type declares revision expectations in Workspace.expected()", () => {
  const commandsPath = resolve(srcRoot, "core/shared/contracts/commands.ts");
  const commandsSrc = readFileSync(commandsPath, "utf8");
  const commandsSf = ts.createSourceFile(commandsPath, commandsSrc, ts.ScriptTarget.ES2023, true);

  const actionTypes = new Set();
  function collectActions(node) {
    if (ts.isTypeAliasDeclaration(node) && node.name.text === "Action" && ts.isUnionTypeNode(node.type)) {
      for (const member of node.type.types) {
        if (!ts.isTypeLiteralNode(member)) continue;
        for (const prop of member.members) {
          if (
            ts.isPropertySignature(prop) &&
            prop.name &&
            ts.isIdentifier(prop.name) &&
            prop.name.text === "type" &&
            prop.type &&
            ts.isLiteralTypeNode(prop.type) &&
            ts.isStringLiteral(prop.type.literal)
          ) {
            actionTypes.add(prop.type.literal.text);
          }
        }
      }
    }
    ts.forEachChild(node, collectActions);
  }
  collectActions(commandsSf);
  assert.ok(actionTypes.size >= 8, `Expected >= 8 Action union types, found ${actionTypes.size}`);

  const workspacePath = resolve(srcRoot, "core/frontend/application/workspace.ts");
  const workspaceSrc = readFileSync(workspacePath, "utf8");
  const workspaceSf = ts.createSourceFile(workspacePath, workspaceSrc, ts.ScriptTarget.ES2023, true);

  const expectedHandled = new Set();
  function collectExpected(node) {
    if (
      ts.isMethodDeclaration(node) &&
      node.name &&
      ts.isIdentifier(node.name) &&
      node.name.text === "expected"
    ) {
      function scanBody(inner) {
        if (ts.isStringLiteral(inner) && actionTypes.has(inner.text)) {
          expectedHandled.add(inner.text);
        }
        ts.forEachChild(inner, scanBody);
      }
      if (node.body) scanBody(node.body);
    }
    ts.forEachChild(node, collectExpected);
  }
  collectExpected(workspaceSf);

  // board.create & source.create allocate new entity IDs (no prior revision); undo supplies ledger expected map directly.
  const exemptActions = new Set(["board.create", "source.create", "undo"]);
  const missing = [...actionTypes].filter((t) => !exemptActions.has(t) && !expectedHandled.has(t));
  assert.deepEqual(
    missing,
    [],
    `Actions missing revision preconditions in Workspace.expected(): ${missing.join(", ")}`,
  );
});

test("UI code and strings contain zero banned decorative emojis (Lucide icons only)", () => {
  const bannedEmojis = ["📌", "📍", "🔗", "📝", "📅", "☀️", "🌙", "✅", "⛔", "✨", "🤖", "🎯", "👀"];
  const files = walkCodeFiles(srcRoot);
  const violations = [];

  for (const abs of files) {
    const raw = readFileSync(abs, "utf8");
    const sf = ts.createSourceFile(
      abs,
      raw,
      ts.ScriptTarget.ES2023,
      true,
      abs.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
    function scan(node) {
      if (
        ts.isStringLiteral(node) ||
        ts.isNoSubstitutionTemplateLiteral(node) ||
        ts.isTemplateHead(node) ||
        ts.isTemplateMiddle(node) ||
        ts.isTemplateTail(node) ||
        ts.isJsxText(node)
      ) {
        const hits = bannedEmojis.filter((em) => node.text.includes(em));
        if (hits.length > 0) {
          const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
          violations.push(`${relative(root, abs)}:${line} (${hits.join(",")})`);
        }
      }
      ts.forEachChild(node, scan);
    }
    scan(sf);
  }

  assert.deepEqual(
    violations,
    [],
    `Forbidden decorative UI emojis found (use lucide-react instead): ${violations.join("; ")}`,
  );
});

test("all test files in tests/ are registered in package.json npm test script (zero orphan tests)", () => {
  const pkg = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));
  const testCmd = pkg.scripts?.test ?? "";
  const diskTests = readdirSync(resolve(root, "tests"))
    .filter((f) => f.endsWith(".test.mjs"))
    .sort();
  const missing = diskTests.filter((f) => !testCmd.includes(`tests/${f}`));
  assert.deepEqual(missing, [], `Orphan test files missing from package.json scripts.test: ${missing.join(", ")}`);
});

test("ConsoleChatTab export buttons stay decoupled from global w.busy and build.mjs guards test-vault sync", () => {
  const chatTab = readFileSync(resolve(srcRoot, "modules/console/ConsoleChatTab.tsx"), "utf8");
  assert.equal(/\bbusy\s*:/.test(chatTab), false, "ConsoleChatTab must use local `exporting` rather than global `w.busy`");

  const pkg = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));
  assert.match(pkg.scripts?.["sync-test"] ?? "", /build\.mjs --sync-test/);

  const buildJs = readFileSync(resolve(root, "scripts/build.mjs"), "utf8");
  assert.match(buildJs, /\.local\/test-vault/);
  assert.match(buildJs, /sha256/i);
});

test("floating glass HUD surfaces never toggle backdrop-filter: none during pan/zoom moving state", () => {
  const movingBlurOffRe = /data-yj-moving[\s\S]{0,400}backdrop-filter\s*:\s*none/i;
  for (const abs of walkCodeFiles(srcRoot, [".css"])) {
    const relCss = relative(root, abs).replaceAll("\\", "/");
    const css = readFileSync(abs, "utf8");
    assert.equal(
      movingBlurOffRe.test(css),
      false,
      `${relCss} must keep static lightweight glass instead of toggling backdrop-filter: none during pan/zoom`,
    );
  }
});

test("PASTE_PROTECTED_SELECTOR references only live .yj-* classes rendered in src/", () => {
  const viewPath = resolve(srcRoot, "app/workbench-view.ts");
  const viewSrc = readFileSync(viewPath, "utf8");
  const sf = ts.createSourceFile(viewPath, viewSrc, ts.ScriptTarget.ES2023, true);
  let selectorValue = "";
  function findSelector(node) {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === "PASTE_PROTECTED_SELECTOR" &&
      node.initializer &&
      ts.isStringLiteralLike(node.initializer)
    ) {
      selectorValue = node.initializer.text;
    }
    ts.forEachChild(node, findSelector);
  }
  findSelector(sf);
  assert.ok(selectorValue.length > 0, "PASTE_PROTECTED_SELECTOR string literal must exist");

  const yjClasses = [...new Set(selectorValue.match(/\.yj-[\w-]+/g) ?? [])];
  assert.ok(yjClasses.length >= 4, "Expected live .yj-* overlay classes in PASTE_PROTECTED_SELECTOR");

  const otherSourceText = walkCodeFiles(srcRoot, [".ts", ".tsx"])
    .filter((abs) => abs !== viewPath)
    .map((abs) => readFileSync(abs, "utf8"))
    .join("\n");

  for (const cls of yjClasses) {
    const bare = cls.slice(1);
    assert.ok(
      otherSourceText.includes(bare),
      `PASTE_PROTECTED_SELECTOR references missing/dead class '${cls}' not found in any TSX/TS source`,
    );
  }
});

test("every concrete src/ file path referenced in AGENTS.md and src/core/UPSTREAM.md exists on disk", () => {
  for (const docRel of ["AGENTS.md", "src/core/UPSTREAM.md"]) {
    const raw = readFileSync(resolve(root, docRel), "utf8");
    const matches = [...raw.matchAll(/`(src\/[^`\s]+)`/g)].map((m) => m[1]);
    assert.ok(matches.length > 0, `Expected src/ path references in ${docRel}`);
    for (const refPath of matches) {
      if (
        refPath.includes("*") ||
        refPath.includes("{") ||
        refPath.includes("...") ||
        refPath.endsWith("/")
      ) {
        continue;
      }
      assert.ok(
        existsSync(resolve(root, refPath)),
        `${docRel} references non-existent file '${refPath}'`,
      );
    }
  }
});

test("nodeCapabilities registers explicit definitions for every registry type without compatibility fallback", () => {
  const regSrc = readFileSync(resolve(srcRoot, "core/frontend/composition/registry.ts"), "utf8");
  const capSrc = readFileSync(resolve(srcRoot, "core/frontend/application/nodeCapabilities.ts"), "utf8");
  const regSf = ts.createSourceFile("registry.ts", regSrc, ts.ScriptTarget.ES2023, true);
  const capSf = ts.createSourceFile("nodeCapabilities.ts", capSrc, ts.ScriptTarget.ES2023, true);

  const registeredKinds = new Set();
  function collectRegistryKinds(node) {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      (node.name.text === "sourceTypes" ||
        node.name.text === "containerTypes" ||
        node.name.text === "portalTypes") &&
      node.initializer &&
      ts.isObjectLiteralExpression(node.initializer)
    ) {
      for (const prop of node.initializer.properties) {
        if (ts.isPropertyAssignment(prop)) {
          const keyName = ts.isIdentifier(prop.name)
            ? prop.name.text
            : ts.isStringLiteral(prop.name)
              ? prop.name.text
              : null;
          if (keyName) registeredKinds.add(keyName);
        }
      }
    }
    ts.forEachChild(node, collectRegistryKinds);
  }
  collectRegistryKinds(regSf);

  const definedKinds = new Set();
  function collectDefinedKinds(node) {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === "definitions" &&
      node.initializer &&
      ts.isObjectLiteralExpression(node.initializer)
    ) {
      for (const prop of node.initializer.properties) {
        if (ts.isPropertyAssignment(prop)) {
          const keyName = ts.isIdentifier(prop.name)
            ? prop.name.text
            : ts.isStringLiteral(prop.name)
              ? prop.name.text
              : null;
          if (keyName) definedKinds.add(keyName);
        }
      }
    }
    ts.forEachChild(node, collectDefinedKinds);
  }
  collectDefinedKinds(capSf);

  const missing = [...registeredKinds].filter((k) => !definedKinds.has(k));
  assert.deepEqual(
    missing,
    [],
    `Registry node kinds missing explicit nodeCapabilities definitions: ${missing.join(", ")}`,
  );
});

test("cards.css stays <= 800 lines, .card.document does not clip handles, and --yj-z-* tokens exist", () => {
  const cardsLines = readFileSync(resolve(srcRoot, "core/styles/cards.css"), "utf8").split(/\r?\n/).length;
  assert.ok(cardsLines <= 800, `cards.css must stay <= 800 lines, got ${cardsLines}`);

  const mediaDocCss = readFileSync(resolve(srcRoot, "core/styles/media-doc.css"), "utf8");
  const docCardBlock = /\.card\.document\s*\{([^}]*)\}/.exec(mediaDocCss);
  assert.ok(docCardBlock, "Expected .card.document rule in media-doc.css");
  assert.match(docCardBlock[1], /overflow\s*:\s*visible/);

  const tokensCss = readFileSync(resolve(srcRoot, "styles/youjula-tokens.css"), "utf8");
  for (const token of [
    "--yj-z-hud",
    "--yj-z-tray-bg",
    "--yj-z-console-bg",
    "--yj-z-tray-fg",
    "--yj-z-console-fg",
    "--yj-z-dialog-overlay",
    "--yj-z-dialog",
    "--yj-z-popover",
    "--yj-z-toast",
    "--yj-z-drag-ghost",
  ]) {
    assert.ok(tokensCss.includes(`${token}:`), `Missing ${token} in src/styles/youjula-tokens.css`);
  }

  const hostCss = readFileSync(resolve(srcRoot, "styles/obsidian-host.css"), "utf8");
  const dialogLinkTools = /\.youjula-workbench-root\s+\.node-dialog\s*>\s*\.link-tools\s*\{([^}]*)\}/.exec(hostCss);
  assert.ok(dialogLinkTools, "Expected .node-dialog > .link-tools override in obsidian-host.css");
  assert.match(dialogLinkTools[1], /width\s*:\s*auto/);
  assert.match(dialogLinkTools[1], /max-width\s*:\s*calc\(100%\s*-\s*32px\)/);
  assert.match(dialogLinkTools[1], /overflow\s*:\s*auto/);

  const darkCss = readFileSync(resolve(srcRoot, "styles/obsidian-dark.css"), "utf8");
  assert.match(
    darkCss,
    /\.theme-dark\s+\.youjula-workbench-root\s+\.yj-img-action-btn\.primary:hover:not\(:disabled\)\s*\{/,
  );
});

function stripCssComments(css) {
  let out = "";
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < css.length; i++) {
    const ch = css[i];
    if (ch === "\\" && i + 1 < css.length) {
      out += ch + css[i + 1];
      i++;
      continue;
    }
    if (!inDouble && ch === "'") inSingle = !inSingle;
    else if (!inSingle && ch === '"') inDouble = !inDouble;
    else if (!inSingle && !inDouble && ch === "/" && css[i + 1] === "*") {
      const end = css.indexOf("*/", i + 2);
      const slice = end === -1 ? css.slice(i) : css.slice(i, end + 2);
      out += slice.replace(/[^\n]/g, " ");
      if (end === -1) break;
      i = end + 1;
      continue;
    }
    out += ch;
  }
  return out;
}

function findMatchingCssBrace(css, openIdx) {
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  for (let i = openIdx; i < css.length; i++) {
    const ch = css[i];
    if (ch === "\\" && i + 1 < css.length) {
      i++;
      continue;
    }
    if (!inDouble && ch === "'") inSingle = !inSingle;
    else if (!inSingle && ch === '"') inDouble = !inDouble;
    else if (!inSingle && !inDouble) {
      if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        if (depth === 0) return i;
      }
    }
  }
  return css.length - 1;
}

function splitCssTopLevel(text, delimiter) {
  const parts = [];
  let cur = "";
  let parenDepth = 0;
  let bracketDepth = 0;
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\\" && i + 1 < text.length) {
      cur += ch + text[i + 1];
      i++;
      continue;
    }
    if (!inDouble && ch === "'") inSingle = !inSingle;
    else if (!inSingle && ch === '"') inDouble = !inDouble;
    else if (!inSingle && !inDouble) {
      if (ch === "(") parenDepth++;
      else if (ch === ")" && parenDepth > 0) parenDepth--;
      else if (ch === "[") bracketDepth++;
      else if (ch === "]" && bracketDepth > 0) bracketDepth--;
      else if (parenDepth === 0 && bracketDepth === 0 && ch === delimiter) {
        if (cur.trim()) parts.push(cur.trim());
        cur = "";
        continue;
      }
    }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

function extractCssRuleBlocks(cssText, baseOffset = 0, fullText = cssText) {
  const rules = [];
  let i = 0;
  const len = cssText.length;
  const lineAt = (localOffset) => {
    const abs = baseOffset + localOffset;
    let line = 1;
    for (let k = 0; k < abs && k < fullText.length; k++) {
      if (fullText[k] === "\n") line++;
    }
    return line;
  };
  while (i < len) {
    while (i < len && /\s/.test(cssText[i])) i++;
    if (i >= len) break;
    const headerStart = i;
    let braceIdx = -1;
    let semiIdx = -1;
    let inSingle = false;
    let inDouble = false;
    while (i < len) {
      const ch = cssText[i];
      if (ch === "\\" && i + 1 < len) {
        i += 2;
        continue;
      }
      if (!inDouble && ch === "'") inSingle = !inSingle;
      else if (!inSingle && ch === '"') inDouble = !inDouble;
      else if (!inSingle && !inDouble) {
        if (ch === "{") {
          braceIdx = i;
          break;
        }
        if (ch === ";") {
          semiIdx = i;
          break;
        }
      }
      i++;
    }
    if (semiIdx >= 0 && (braceIdx < 0 || semiIdx < braceIdx)) {
      i = semiIdx + 1;
      continue;
    }
    if (braceIdx < 0) break;
    const header = cssText.slice(headerStart, braceIdx).trim();
    const closeIdx = findMatchingCssBrace(cssText, braceIdx);
    const body = cssText.slice(braceIdx + 1, closeIdx);
    const line = lineAt(headerStart);
    if (header.startsWith("@")) {
      const lower = header.toLowerCase();
      if (
        lower.startsWith("@media") ||
        lower.startsWith("@container") ||
        lower.startsWith("@supports") ||
        lower.startsWith("@layer")
      ) {
        rules.push(...extractCssRuleBlocks(body, baseOffset + braceIdx + 1, fullText));
      }
    } else if (header) {
      rules.push({
        line,
        selectors: splitCssTopLevel(header, ","),
        declarations: splitCssTopLevel(body, ";")
          .map((d) => {
            const colon = d.indexOf(":");
            if (colon < 0) return null;
            return {
              prop: d.slice(0, colon).trim().toLowerCase(),
              value: d.slice(colon + 1).trim(),
            };
          })
          .filter(Boolean),
      });
    }
    i = closeIdx + 1;
  }
  return rules;
}

function getLastSelectorCompound(selector) {
  let last = "";
  let parenDepth = 0;
  let bracketDepth = 0;
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i];
    if (ch === "\\" && i + 1 < selector.length) {
      last += ch + selector[i + 1];
      i++;
      continue;
    }
    if (!inDouble && ch === "'") inSingle = !inSingle;
    else if (!inSingle && ch === '"') inDouble = !inDouble;
    else if (!inSingle && !inDouble) {
      if (ch === "(") parenDepth++;
      else if (ch === ")" && parenDepth > 0) parenDepth--;
      else if (ch === "[") bracketDepth++;
      else if (ch === "]" && bracketDepth > 0) bracketDepth--;
      else if (parenDepth === 0 && bracketDepth === 0 && /[\s>+~]/.test(ch)) {
        last = "";
        continue;
      }
    }
    last += ch;
  }
  return last.trim();
}

test("R2 P1: brace-parsed .card root selectors never clip connection handles with overflow hidden/clip", () => {
  const cardRootRe = /(?:^|\.)card(?:\.[a-z0-9_-]+|\[[^\]]+\]|(?<!:):[a-z0-9_-]+(?:\([^)]*\))?)*$/i;
  const clipRe = /\b(?:hidden|clip)\b/i;
  const violations = [];

  for (const abs of walkCodeFiles(srcRoot, [".css"])) {
    const relCss = relative(root, abs).replaceAll("\\", "/");
    const clean = stripCssComments(readFileSync(abs, "utf8"));
    for (const rule of extractCssRuleBlocks(clean)) {
      const cardSelectors = rule.selectors.filter((sel) => {
        const last = getLastSelectorCompound(sel);
        return last.includes(".card") && cardRootRe.test(last);
      });
      if (cardSelectors.length === 0) continue;
      for (const decl of rule.declarations) {
        if (
          (decl.prop === "overflow" || decl.prop === "overflow-x" || decl.prop === "overflow-y") &&
          clipRe.test(decl.value)
        ) {
          violations.push(
            `${relCss}:${rule.line} [${cardSelectors.join(", ")}] sets ${decl.prop}: ${decl.value}`,
          );
        }
      }
    }
  }

  assert.deepEqual(
    violations,
    [],
    `Root .card / .card.<kind> rules must not clip handles with overflow hidden/clip: ${violations.join("; ")}`,
  );
});

test("R2 P1: registry.ts sourceTypes/containerTypes/portalTypes stay covered by unsorted-card-vm.ts parity sets", () => {
  const regPath = resolve(srcRoot, "core/frontend/composition/registry.ts");
  const regSf = ts.createSourceFile(regPath, readFileSync(regPath, "utf8"), ts.ScriptTarget.ES2023, true);
  const vmPath = resolve(srcRoot, "modules/canvas/unsorted-card-vm.ts");
  const vmSf = ts.createSourceFile(vmPath, readFileSync(vmPath, "utf8"), ts.ScriptTarget.ES2023, true);

  const registryMaps = {
    sourceTypes: new Set(),
    containerTypes: new Set(),
    portalTypes: new Set(),
  };
  function collectRegistry(node) {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      Object.hasOwn(registryMaps, node.name.text) &&
      node.initializer &&
      ts.isObjectLiteralExpression(node.initializer)
    ) {
      const target = registryMaps[node.name.text];
      for (const prop of node.initializer.properties) {
        if (ts.isPropertyAssignment(prop)) {
          const key = ts.isIdentifier(prop.name)
            ? prop.name.text
            : ts.isStringLiteral(prop.name)
              ? prop.name.text
              : null;
          if (key) target.add(key);
        }
      }
    }
    ts.forEachChild(node, collectRegistry);
  }
  collectRegistry(regSf);

  const vmSets = {
    KNOWN_UNSORTED_CARD_KINDS: new Set(),
    EXCLUDED_UNSORTED_KINDS: new Set(),
  };
  function collectVmSets(node) {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      Object.hasOwn(vmSets, node.name.text) &&
      node.initializer &&
      ts.isNewExpression(node.initializer) &&
      node.initializer.arguments?.[0] &&
      ts.isArrayLiteralExpression(node.initializer.arguments[0])
    ) {
      const target = vmSets[node.name.text];
      for (const el of node.initializer.arguments[0].elements) {
        if (ts.isStringLiteralLike(el)) target.add(el.text);
      }
    }
    ts.forEachChild(node, collectVmSets);
  }
  collectVmSets(vmSf);

  assert.ok(registryMaps.sourceTypes.size >= 10, "Expected >= 10 registry sourceTypes");
  assert.ok(vmSets.KNOWN_UNSORTED_CARD_KINDS.size >= 10, "Expected >= 10 KNOWN_UNSORTED_CARD_KINDS");

  const covered = new Set([...vmSets.KNOWN_UNSORTED_CARD_KINDS, ...vmSets.EXCLUDED_UNSORTED_KINDS]);
  const missingSourceKinds = [...registryMaps.sourceTypes].filter((k) => !covered.has(k));
  assert.deepEqual(
    missingSourceKinds,
    [],
    `registry.ts sourceTypes missing from KNOWN_UNSORTED_CARD_KINDS ∪ EXCLUDED_UNSORTED_KINDS: ${missingSourceKinds.join(", ")}`,
  );

  const nonSourceKinds = [...registryMaps.containerTypes, ...registryMaps.portalTypes];
  const missingExclusions = nonSourceKinds.filter((k) => !vmSets.EXCLUDED_UNSORTED_KINDS.has(k));
  assert.deepEqual(
    missingExclusions,
    [],
    `containerTypes/portalTypes missing from EXCLUDED_UNSORTED_KINDS: ${missingExclusions.join(", ")}`,
  );
});

test("R2 P1: tiered --yj-z-* ladder is defined in youjula-tokens.css with zero rogue raw z-index > 50", () => {
  const tokensCss = stripCssComments(readFileSync(resolve(srcRoot, "styles/youjula-tokens.css"), "utf8"));
  const definedTokens = new Map();
  for (const m of tokensCss.matchAll(/(--yj-z-[a-z0-9-]+)\s*:\s*(\d+)\s*;/gi)) {
    definedTokens.set(m[1], Number(m[2]));
  }
  const expectedLadder = [
    ["--yj-z-hud", 48],
    ["--yj-z-tray-bg", 55],
    ["--yj-z-drawer", 60],
    ["--yj-z-picker", 65],
    ["--yj-z-console-bg", 68],
    ["--yj-z-popover-rich", 70],
    ["--yj-z-tray-fg", 74],
    ["--yj-z-console-fg", 74],
    ["--yj-z-menu", 80],
    ["--yj-z-dialog-overlay", 90],
    ["--yj-z-dialog", 91],
    ["--yj-z-banner", 100],
    ["--yj-z-popover", 120],
    ["--yj-z-subboard-pop", 130],
    ["--yj-z-inline-ai-pill", 152],
    ["--yj-z-inline-ai", 155],
    ["--yj-z-toast", 160],
    ["--yj-z-modal", 220],
    ["--yj-z-drag-ghost", 500],
  ];
  for (const [token, expectedVal] of expectedLadder) {
    assert.equal(
      definedTokens.get(token),
      expectedVal,
      `Expected ${token}: ${expectedVal} in src/styles/youjula-tokens.css`,
    );
  }

  // Intentional React Flow internal/copy-preview drag layers matching @xyflow/react's 1001 stacking plane.
  const allowedRawHighZSelectors = new Set([
    ".youjula-workbench-root svg.react-flow__connectionline",
    ".youjula-workbench-root .copy-preview",
  ]);
  const violations = [];

  for (const abs of walkCodeFiles(srcRoot, [".css"])) {
    const relCss = relative(root, abs).replaceAll("\\", "/");
    const clean = stripCssComments(readFileSync(abs, "utf8"));
    for (const rule of extractCssRuleBlocks(clean)) {
      for (const decl of rule.declarations) {
        if (decl.prop !== "z-index") continue;
        const varMatch = /var\(\s*(--yj-z-[a-z0-9-]+)/i.exec(decl.value);
        if (varMatch) {
          if (!definedTokens.has(varMatch[1])) {
            violations.push(`${relCss}:${rule.line} references undefined token ${varMatch[1]}`);
          }
          continue;
        }
        const numMatch = /^(-?\d+)(?:\s*!important)?$/i.exec(decl.value);
        if (!numMatch) continue;
        const num = Number(numMatch[1]);
        if (num <= 50) continue;
        const allAllowed = rule.selectors.every((s) => allowedRawHighZSelectors.has(s));
        if (!allAllowed) {
          violations.push(
            `${relCss}:${rule.line} [${rule.selectors.join(", ")}] uses raw z-index: ${num} > 50 instead of var(--yj-z-*)`,
          );
        }
      }
    }
  }

  assert.deepEqual(
    violations,
    [],
    `Found raw hardcoded z-index > 50 outside --yj-z-* tokens: ${violations.join("; ")}`,
  );
});

test("React components/hooks never call mutating Workspace methods directly during render", () => {
  const mutatorMethods = new Set([
    "canNavigate",
    "notify",
    "fail",
    "openBoard",
    "goHome",
    "switchBoard",
    "deleteBoard",
    "recreateSubBoardPortal",
    "createBoard",
    "editTitle",
    "cancelTitle",
    "saveTitle",
    "edit",
    "saveSource",
    "createCard",
    "createFrame",
    "remove",
    "duplicate",
    "emptyTrash",
  ]);
  const renderTransparentCallees = new Set([
    "map",
    "filter",
    "some",
    "every",
    "find",
    "findIndex",
    "flatMap",
    "reduce",
    "reduceRight",
    "forEach",
    "sort",
    "useMemo",
  ]);
  const unwrapRecvName = (expr) => {
    let cur = expr;
    while (cur && (ts.isNonNullExpression(cur) || ts.isParenthesizedExpression(cur) || ts.isAsExpression(cur))) {
      cur = cur.expression;
    }
    if (!cur) return "";
    if (ts.isIdentifier(cur)) return cur.text;
    if (ts.isPropertyAccessExpression(cur)) return cur.name.text;
    return "";
  };
  const enclosingFunctionName = (fn) => {
    if (ts.isFunctionDeclaration(fn) && fn.name) return fn.name.text;
    if (ts.isFunctionExpression(fn) && fn.name) return fn.name.text;
    let p = fn.parent;
    while (p && ts.isCallExpression(p)) p = p.parent;
    if (p && ts.isVariableDeclaration(p) && ts.isIdentifier(p.name)) return p.name.text;
    return "";
  };
  const isRenderTransparentCallback = (fn) => {
    const p = fn.parent;
    if (!p || !ts.isCallExpression(p) || !p.arguments.includes(fn)) return false;
    const callee = p.expression;
    const name = ts.isIdentifier(callee)
      ? callee.text
      : ts.isPropertyAccessExpression(callee)
        ? callee.name.text
        : "";
    return renderTransparentCallees.has(name);
  };
  const isComponentOrHookName = (name) => /^(?:[A-Z][A-Za-z0-9_]*|use[A-Z][A-Za-z0-9_]*)$/.test(name);

  const violations = [];
  for (const abs of walkCodeFiles(srcRoot, [".tsx"])) {
    const raw = readFileSync(abs, "utf8");
    const sf = ts.createSourceFile(abs, raw, ts.ScriptTarget.ES2023, true, ts.ScriptKind.TSX);
    function scan(node) {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        const methodName = node.expression.name.text;
        const recvName = unwrapRecvName(node.expression.expression);
        if (mutatorMethods.has(methodName) && (recvName === "w" || recvName === "workspace")) {
          let cur = node.parent;
          let ownerName = "(top-level)";
          while (cur) {
            if (
              ts.isFunctionDeclaration(cur) ||
              ts.isFunctionExpression(cur) ||
              ts.isArrowFunction(cur) ||
              ts.isMethodDeclaration(cur)
            ) {
              if (!isRenderTransparentCallback(cur)) {
                ownerName = enclosingFunctionName(cur);
                break;
              }
            }
            cur = cur.parent;
          }
          if (!cur || isComponentOrHookName(ownerName)) {
            const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
            violations.push(`${relative(root, abs)}:${line} ${recvName}.${methodName}() inside ${ownerName}`);
          }
        }
      }
      ts.forEachChild(node, scan);
    }
    scan(sf);
  }

  assert.deepEqual(
    violations,
    [],
    `Imperative Workspace mutator called synchronously during React render: ${violations.join("; ")}`,
  );
});

test("check-arch enforces strict per-file >500-line LEGACY_OVER_500_CEILINGS ratchet with no graduated or over-ceiling entries", () => {
  const checkArchPath = resolve(root, "scripts/check-arch.mjs");
  const checkArchSrc = readFileSync(checkArchPath, "utf8");
  assert.doesNotMatch(checkArchSrc, /\bLEGACY_OVER_500_TS\b/);
  assert.match(checkArchSrc, /LEGACY_OVER_500_CEILINGS\s*=\s*new Map/);
  assert.match(checkArchSrc, /Rule 5: Legacy Ceiling Ratchet/);
  assert.match(checkArchSrc, /Rule 5: Stale Legacy Ceiling/);
  assert.match(checkArchSrc, /Rule 5: Graduated Legacy File/);

  const sf = ts.createSourceFile(checkArchPath, checkArchSrc, ts.ScriptTarget.ES2023, true);
  const ceilings = new Map();
  function visit(node) {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === "LEGACY_OVER_500_CEILINGS" &&
      node.initializer &&
      ts.isNewExpression(node.initializer)
    ) {
      const arr = node.initializer.arguments?.[0];
      if (arr && ts.isArrayLiteralExpression(arr)) {
        for (const el of arr.elements) {
          if (
            ts.isArrayLiteralExpression(el) &&
            el.elements.length === 2 &&
            ts.isStringLiteral(el.elements[0]) &&
            ts.isNumericLiteral(el.elements[1])
          ) {
            ceilings.set(el.elements[0].text, Number(el.elements[1].text));
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sf);

  assert.ok(ceilings.size > 0, "Expected LEGACY_OVER_500_CEILINGS entries");
  assert.equal(ceilings.has("src/modules/console/ConsoleProjectsTab.tsx"), false);

  for (const [rel, ceiling] of ceilings) {
    const abs = resolve(root, rel);
    assert.equal(existsSync(abs), true, `Stale LEGACY_OVER_500_CEILINGS entry: ${rel}`);
    const actualLines = readFileSync(abs, "utf8").split(/\r?\n/).length;
    assert.ok(actualLines > 500, `Graduated file still in LEGACY_OVER_500_CEILINGS: ${rel} (${actualLines} lines)`);
    assert.ok(actualLines <= ceiling, `${rel} exceeded ceiling: ${actualLines} > ${ceiling}`);
  }

  for (const abs of walkCodeFiles(srcRoot, [".ts", ".tsx"])) {
    const rel = relative(root, abs).replaceAll("\\", "/");
    const lineCount = readFileSync(abs, "utf8").split(/\r?\n/).length;
    if (lineCount > 500) {
      assert.ok(ceilings.has(rel), `Unregistered >500L file: ${rel} (${lineCount} lines)`);
    }
  }
});

test("manifest.json, package.json, and package-lock.json share an identical semver version", () => {
  const manifest = JSON.parse(readFileSync(resolve(root, "manifest.json"), "utf8"));
  const pkg = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));
  const lock = JSON.parse(readFileSync(resolve(root, "package-lock.json"), "utf8"));
  assert.match(manifest.version ?? "", /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/);
  assert.equal(pkg.version, manifest.version, "package.json version must match manifest.json");
  assert.equal(lock.version, manifest.version, "package-lock.json version must match manifest.json");
  assert.equal(
    lock.packages?.[""]?.version,
    manifest.version,
    'package-lock.json packages[""].version must match manifest.json',
  );
});

test("canvas-subboard.css suppresses outer .card.subboard.selected outline to prevent double rings", () => {
  const clean = stripCssComments(
    readFileSync(resolve(srcRoot, "modules/canvas/canvas-subboard.css"), "utf8"),
  );
  const matchingRules = extractCssRuleBlocks(clean).filter((rule) =>
    rule.selectors.some((sel) => /\.card\.subboard\.selected\b/.test(sel)),
  );
  assert.ok(matchingRules.length > 0, "Expected a .card.subboard.selected rule in canvas-subboard.css");
  const suppressesOutline = matchingRules.some((rule) =>
    rule.declarations.some(
      (d) => d.prop === "outline" && /^(?:none|0)(?:\s|$)/i.test(d.value.trim()),
    ),
  );
  assert.equal(
    suppressesOutline,
    true,
    "Expected .card.subboard.selected rule in canvas-subboard.css to declare outline: none (or 0)",
  );
});

test("checklist-column.css wraps .yj-column-member card base selector in :where() so it never out-specifies .card.selected", () => {
  const clean = stripCssComments(
    readFileSync(resolve(srcRoot, "core/styles/checklist-column.css"), "utf8"),
  );
  const boxProps = new Set(["border", "border-color", "border-radius", "box-shadow", "outline"]);
  const memberCardRules = extractCssRuleBlocks(clean).filter(
    (rule) =>
      rule.selectors.some((sel) => /\.yj-column-member\b/.test(sel) && /\.card\b/.test(sel)) &&
      rule.declarations.some((d) => boxProps.has(d.prop)),
  );
  assert.ok(memberCardRules.length > 0, "Expected .yj-column-member .card border/radius rules in checklist-column.css");
  for (const rule of memberCardRules) {
    for (const sel of rule.selectors) {
      if (!/\.yj-column-member\b/.test(sel) || !/\.card\b/.test(sel)) continue;
      assert.match(
        sel,
        /:where\([^)]*\.yj-column-member\b/,
        `checklist-column.css:${rule.line} selector '${sel}' must wrap .yj-column-member inside :where() so it does not out-specify .card.selected`,
      );
    }
  }
});
