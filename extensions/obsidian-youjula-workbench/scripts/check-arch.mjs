import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, posix, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const srcRoot = resolve(root, "src");

const LAYER_RANK = {
  main: 4,
  app: 3,
  modules: 2,
  core: 1,
  shared: 0,
};

const MODULE_DEPS = {
  canvas: new Set(["timeline", "console", "vault"]),
  timeline: new Set(["vault"]),
  console: new Set(["vault"]),
  vault: new Set(),
  "link-preview": new Set(),
};

const CONTROLLED_ENTRYPOINTS = {
  shared: new Set(["src/shared/index.ts"]),
  core: new Set(["src/core/domain.ts", "src/core/link-card.ts", "src/core/index.ts"]),
  "modules/vault": new Set(["src/modules/vault/index.ts"]),
  "modules/link-preview": new Set(["src/modules/link-preview/index.ts"]),
  "modules/timeline": new Set(["src/modules/timeline/model.ts", "src/modules/timeline/index.ts"]),
  "modules/console": new Set(["src/modules/console/model.ts", "src/modules/console/index.ts"]),
  "modules/canvas": new Set(["src/modules/canvas/model.ts", "src/modules/canvas/index.ts"]),
  app: new Set(["src/app/index.ts"]),
};

// Batch 2: temporary whitelists cleared (zero exemptions)
const TEMP_WHITELIST = [];

const FORBIDDEN_GITIGNORE_DIRS = new Set([
  "data",
  "attachments",
  "backup",
  "backups",
  "dist",
  "browser-profile",
  "node_modules",
]);

const FORBIDDEN_FILENAME_PATTERNS = [
  { label: "*secret*", test: (name) => /secret/i.test(name) },
  { label: "*credential*", test: (name) => /credential/i.test(name) },
  { label: ".env*", test: (name) => /^\.env/i.test(name) },
];

const FORBIDDEN_CROSS_PROJECT_TOKENS = [
  ["workbench", "preview", "link-preview-integration"].join("/"),
  "obsidian-youjula-" + "canvas",
];

const PURE_LOGIC_ENTRYPOINTS = [
  "src/core/domain.ts",
  "src/core/link-card.ts",
  "src/shared/index.ts",
  "src/modules/vault/index.ts",
  "src/modules/link-preview/index.ts",
  "src/modules/timeline/model.ts",
  "src/modules/console/model.ts",
  "src/modules/canvas/model.ts",
];

const PURE_LOGIC_FORBIDDEN_PACKAGES = new Set([
  "react",
  "react-dom",
  "obsidian",
  "@xyflow/react",
  "lucide-react",
]);

const BANNED_HEAVY_DEPS = new Set([
  "cheerio",
  "react-markdown",
  "pdfjs-dist",
  "puppeteer",
  "playwright",
  "playwright-core",
  "mermaid",
  "dagre",
  "elkjs",
]);

const LEGACY_OVER_500_CEILINGS = new Map([
  ["src/core/frontend/adapters/reactflow/Canvas.tsx", 2284],
  ["src/core/frontend/adapters/reactflow/NodeControls.tsx", 538],
  ["src/core/frontend/application/workspace.ts", 1944],
  ["src/core/frontend/features/LinkCard.tsx", 973],
  ["src/core/shared/domain/noteRichText.ts", 578],
  ["src/modules/link-preview/link-preview.ts", 669],
  ["src/modules/vault/vault-store.ts", 793],
]);

const CSS_WARN_LINES = 750;
const CSS_IMPORTANT_TOTAL_CEILING = 40;
const CSS_IMPORTANT_NON_RM_CEILING = 31;
const CSS_HAS_SELECTOR_CEILING = 17;

const ALLOWED_CSS_SELECTOR_RE =
  /^(\.youjula-[\w-]+|\.yj-[\w-]+|\.workspace-leaf-content\[data-type="youjula-[\w-]+"\])/;
const LEADING_HOST_PREFIX_RE =
  /^(?:body|\.theme-dark|\.theme-light)(?=[.\s#:[\]>+~]|$)\s*(?:[>+~]\s*)?/;

const errors = [];
const warnings = [];
const matchedWhitelistCounts = new Map(TEMP_WHITELIST.map((_, i) => [i, 0]));

function toRel(absPath) {
  return relative(root, absPath).replaceAll("\\", "/");
}

function walkDir(dir, onEntry) {
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const abs = resolve(dir, ent.name);
    onEntry(abs, ent);
    if (ent.isDirectory()) {
      walkDir(abs, onEntry);
    }
  }
}

function collectFiles(dir, exts) {
  const out = [];
  if (!existsSync(dir)) return out;
  walkDir(dir, (abs, ent) => {
    if (ent.isFile() && exts.includes(extname(ent.name).toLowerCase())) {
      out.push(abs);
    }
  });
  return out.sort();
}

function classifySrcFile(relPath) {
  if (relPath === "src/main.ts") {
    return { rank: LAYER_RANK.main, layer: "main", moduleName: null, scopeKey: "main" };
  }
  const parts = relPath.split("/");
  if (parts[0] !== "src") return null;
  const top = parts[1];
  if (top === "app") {
    return { rank: LAYER_RANK.app, layer: "app", moduleName: null, scopeKey: "app" };
  }
  if (top === "modules" && parts.length >= 4) {
    const mod = parts[2];
    return { rank: LAYER_RANK.modules, layer: "modules", moduleName: mod, scopeKey: `modules/${mod}` };
  }
  if (top === "core") {
    return { rank: LAYER_RANK.core, layer: "core", moduleName: null, scopeKey: "core" };
  }
  if (top === "shared") {
    return { rank: LAYER_RANK.shared, layer: "shared", moduleName: null, scopeKey: "shared" };
  }
  return null;
}

function resolveImportTarget(fromRel, specifier) {
  if (!specifier.startsWith(".")) return null;
  const fromDir = posix.dirname(fromRel);
  const rawJoined = posix.normalize(posix.join(fromDir, specifier));
  const candidates = [
    rawJoined,
    `${rawJoined}.ts`,
    `${rawJoined}.tsx`,
    `${rawJoined}.mts`,
    `${rawJoined}.mjs`,
    `${rawJoined}.d.ts`,
    `${rawJoined}.d.mts`,
    `${rawJoined}/index.ts`,
    `${rawJoined}/index.tsx`,
  ];
  for (const cand of candidates) {
    const abs = resolve(root, cand);
    if (existsSync(abs) && statSync(abs).isFile()) {
      return cand;
    }
  }
  return rawJoined;
}

function isNamedBindingsAllTypeOnly(namedBindings) {
  if (!namedBindings) return false;
  if (ts.isNamespaceImport(namedBindings) || ts.isNamespaceExport(namedBindings)) {
    return false;
  }
  if (ts.isNamedImports(namedBindings) || ts.isNamedExports(namedBindings)) {
    return namedBindings.elements.length > 0 && namedBindings.elements.every((el) => el.isTypeOnly);
  }
  return false;
}

function extractEdges(fileRel, sourceText) {
  const kind =
    fileRel.endsWith(".tsx") ? ts.ScriptKind.TSX :
    fileRel.endsWith(".ts") || fileRel.endsWith(".mts") ? ts.ScriptKind.TS :
    ts.ScriptKind.JS;
  const sf = ts.createSourceFile(fileRel, sourceText, ts.ScriptTarget.ES2023, true, kind);
  const edges = [];

  function visit(node) {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const spec = node.moduleSpecifier.text;
      const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
      const ic = node.importClause;
      const isTypeOnly = Boolean(
        ic &&
          (ic.isTypeOnly ||
            (!ic.name && ic.namedBindings && isNamedBindingsAllTypeOnly(ic.namedBindings))),
      );
      edges.push({ spec, line, isTypeOnly, isSideEffect: !ic });
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const spec = node.moduleSpecifier.text;
      const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
      const isTypeOnly = Boolean(
        node.isTypeOnly ||
          (node.exportClause &&
            ts.isNamedExports(node.exportClause) &&
            isNamedBindingsAllTypeOnly(node.exportClause)),
      );
      edges.push({ spec, line, isTypeOnly, isSideEffect: false });
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length >= 1 &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      const spec = node.arguments[0].text;
      const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
      edges.push({ spec, line, isTypeOnly: false, isSideEffect: false });
    }
    ts.forEachChild(node, visit);
  }

  visit(sf);
  return { sf, edges };
}

function findMatchingWhitelist(fromRel, toRel, isTypeOnly) {
  for (let i = 0; i < TEMP_WHITELIST.length; i++) {
    const w = TEMP_WHITELIST[i];
    if (w.from === fromRel && w.to === toRel) {
      if (w.typeOnlyRequired && !isTypeOnly) {
        return -1;
      }
      matchedWhitelistCounts.set(i, (matchedWhitelistCounts.get(i) ?? 0) + 1);
      return i;
    }
  }
  return -1;
}

// ============================================================================
// Check 4: .gitignore forbidden dirs & filenames in src/
// ============================================================================
walkDir(srcRoot, (abs, ent) => {
  const rel = toRel(abs);
  if (ent.isDirectory()) {
    if (FORBIDDEN_GITIGNORE_DIRS.has(ent.name.toLowerCase())) {
      errors.push(`[Rule 4: .gitignore Dir] Forbidden directory name under src/: ${rel}`);
    }
  } else if (ent.isFile()) {
    for (const pat of FORBIDDEN_FILENAME_PATTERNS) {
      if (pat.test(ent.name)) {
        errors.push(`[Rule 4: .gitignore Filename] Forbidden filename (${pat.label}) under src/: ${rel}`);
      }
    }
  }
});

// ============================================================================
// Check 1, 2, 5, 6(TS CSS ban), 7(Pure-logic) across src/
// ============================================================================
const codeFiles = collectFiles(srcRoot, [".ts", ".tsx", ".mts", ".mjs"]);
const parsedCache = new Map();

for (const abs of codeFiles) {
  const rel = toRel(abs);
  const content = readFileSync(abs, "utf8");
  const { sf, edges } = extractEdges(rel, content);
  parsedCache.set(rel, { content, sf, edges });

  // TS/TSX > 500 lines ratchet (legacy ceilings never increase; new/expanded/over-ceiling files fail)
  if (rel.endsWith(".ts") || rel.endsWith(".tsx")) {
    const lineCount = content.split(/\r?\n/).length;
    if (lineCount > 500) {
      const ceiling = LEGACY_OVER_500_CEILINGS.get(rel);
      if (ceiling === undefined) {
        errors.push(`[Rule 5: File Size Budget] New/expanded TS/TSX > 500 lines: ${rel} (${lineCount} lines)`);
      } else if (lineCount > ceiling) {
        errors.push(`[Rule 5: Legacy Ceiling Ratchet] ${rel} grew to ${lineCount} lines (> ceiling ${ceiling})`);
      } else if (lineCount < ceiling) {
        warnings.push(`[Budget: Legacy Ceiling Can Ratchet Down] ${rel}: ${lineCount} lines (< ceiling ${ceiling})`);
      } else {
        warnings.push(`[Budget: TS/TSX > 500 lines] ${rel}: ${lineCount} lines (ceiling ${ceiling})`);
      }
    }
  }

  const fromMeta = classifySrcFile(rel);
  if (!fromMeta) {
    errors.push(`[Rule 1: Layer] File outside recognized src/ layer structure: ${rel}`);
    continue;
  }
  if (fromMeta.layer === "modules" && !(fromMeta.moduleName in MODULE_DEPS)) {
    errors.push(`[Rule 1: Module] Unknown module '${fromMeta.moduleName}' for ${rel}`);
    continue;
  }

  for (const edge of edges) {
    // Forbid CSS side-effect / module imports in TS/TSX
    if (edge.spec.toLowerCase().endsWith(".css")) {
      errors.push(`[Rule 6: TS CSS Ban] ${rel}:${edge.line} imports CSS directly ('${edge.spec}')`);
      continue;
    }

    if (!edge.spec.startsWith(".")) {
      const pkgName = pkgNameOf(edge.spec);
      if (pkgName === "obsidian" && fromMeta.rank < LAYER_RANK.app) {
        errors.push(`[Rule 1: Host Isolation] ${rel}:${edge.line} imports 'obsidian' below app/main layer (${fromMeta.layer})`);
      }
      if (!edge.isTypeOnly) {
        if (BANNED_HEAVY_DEPS.has(pkgName)) {
          errors.push(`[Rule 8: Banned Heavy Dep] ${rel}:${edge.line} imports banned dependency '${pkgName}'`);
        }
      }
      continue;
    }
    const targetRel = resolveImportTarget(rel, edge.spec);
    const toMeta = classifySrcFile(targetRel);
    if (!toMeta) {
      errors.push(`[Rule 1: Layer] ${rel}:${edge.line} imports unrecognized target '${targetRel}'`);
      continue;
    }

    const crossesLayer = fromMeta.layer !== toMeta.layer;
    const crossesModule =
      fromMeta.layer === "modules" &&
      toMeta.layer === "modules" &&
      fromMeta.moduleName !== toMeta.moduleName;

    if (!crossesLayer && !crossesModule) {
      continue;
    }

    if (findMatchingWhitelist(rel, targetRel, edge.isTypeOnly) >= 0) {
      continue;
    }

    // Rule 1: Layer Rank DAG
    if (fromMeta.rank < toMeta.rank) {
      errors.push(
        `[Rule 1: Layer DAG] ${rel}:${edge.line} (${fromMeta.layer}[${fromMeta.rank}]) -> ${targetRel} (${toMeta.layer}[${toMeta.rank}])`,
      );
    }

    // Rule 1: Module DAG
    if (crossesModule) {
      const allowedTargets = MODULE_DEPS[fromMeta.moduleName];
      if (!allowedTargets || !allowedTargets.has(toMeta.moduleName)) {
        errors.push(
          `[Rule 1: Module DAG] ${rel}:${edge.line} (modules/${fromMeta.moduleName}) -> ${targetRel} (modules/${toMeta.moduleName})`,
        );
      }
    }

    // Rule 2: Controlled Entrypoints
    const allowedEntries = CONTROLLED_ENTRYPOINTS[toMeta.scopeKey];
    if (!allowedEntries || !allowedEntries.has(targetRel)) {
      errors.push(
        `[Rule 2: Controlled Entrypoint] ${rel}:${edge.line} bypasses controlled entrypoint of ${toMeta.scopeKey}: '${targetRel}'`,
      );
    }
  }
}

// Rule 7: Pure-logic entrypoint recursive runtime dependency walk & Rule 8 package.json check
function pkgNameOf(spec) {
  if (spec.startsWith("@")) {
    const parts = spec.split("/");
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : spec;
  }
  return spec.split("/")[0];
}

const pkgJson = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));
for (const dep of Object.keys(pkgJson.dependencies ?? {})) {
  if (BANNED_HEAVY_DEPS.has(dep)) {
    errors.push(`[Rule 8: Banned Heavy Dep] package.json dependencies must not include '${dep}'`);
  }
}

for (const entry of PURE_LOGIC_ENTRYPOINTS) {
  if (!parsedCache.has(entry)) {
    errors.push(`[Rule 7: Pure Logic] Missing entrypoint: ${entry}`);
    continue;
  }
  const visited = new Set();
  const stack = [{ file: entry, chain: [entry] }];

  while (stack.length > 0) {
    const { file, chain } = stack.pop();
    if (visited.has(file)) continue;
    visited.add(file);

    if (file.endsWith(".tsx")) {
      errors.push(
        `[Rule 7: Pure Logic] ${entry} transitively reaches .tsx file: ${chain.join(" -> ")}`,
      );
      continue;
    }

    const parsed = parsedCache.get(file);
    if (!parsed) {
      // Check if it is a .d.ts / .d.mts declaration file (skip)
      continue;
    }

    for (const edge of parsed.edges) {
      if (edge.isTypeOnly) continue; // Runtime dependency walk ignores type-only imports/exports

      if (!edge.spec.startsWith(".")) {
        const pkg = pkgNameOf(edge.spec);
        if (PURE_LOGIC_FORBIDDEN_PACKAGES.has(pkg)) {
          errors.push(
            `[Rule 7: Pure Logic] ${entry} transitively imports forbidden package '${pkg}' via ${chain.join(" -> ")} (line ${edge.line})`,
          );
        }
        continue;
      }

      const nextRel = resolveImportTarget(file, edge.spec);
      if (nextRel.endsWith(".tsx")) {
        errors.push(
          `[Rule 7: Pure Logic] ${entry} transitively imports .tsx '${nextRel}' via ${chain.join(" -> ")} (line ${edge.line})`,
        );
        continue;
      }
      if (!visited.has(nextRel)) {
        stack.push({ file: nextRel, chain: [...chain, nextRel] });
      }
    }
  }
}

// ============================================================================
// Check 3: Zero cross-project leftover paths (non-comment code)
// ============================================================================
const scanTargets = [
  ...collectFiles(resolve(root, "src"), [".ts", ".tsx", ".mts", ".mjs", ".css"]),
  ...collectFiles(resolve(root, "scripts"), [".ts", ".tsx", ".mts", ".mjs", ".js"]),
  ...collectFiles(resolve(root, "tests"), [".ts", ".tsx", ".mts", ".mjs", ".js"]),
  resolve(root, "tsconfig.json"),
];

function stripCssComments(text) {
  let out = "";
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (!inSingle && !inDouble && ch === "/" && next === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) {
        if (text[i] === "\n") out += "\n";
        i++;
      }
      i++;
      continue;
    }
    if (ch === "\\" && (inSingle || inDouble) && i + 1 < text.length) {
      out += ch + next;
      i++;
      continue;
    }
    if (!inDouble && ch === "'") inSingle = !inSingle;
    else if (!inSingle && ch === '"') inDouble = !inDouble;
    out += ch;
  }
  return out;
}

function stripJsCommentsPreserveLines(text, isTsx) {
  const scanner = ts.createScanner(
    ts.ScriptTarget.ES2023,
    false,
    isTsx ? ts.LanguageVariant.JSX : ts.LanguageVariant.Standard,
    text,
  );
  let out = "";
  let lastEnd = 0;
  let tok = scanner.scan();
  while (tok !== ts.SyntaxKind.EndOfFileToken) {
    const start = scanner.getTokenStart();
    const end = scanner.getTokenEnd();
    if (
      tok === ts.SyntaxKind.SingleLineCommentTrivia ||
      tok === ts.SyntaxKind.MultiLineCommentTrivia
    ) {
      out += text.slice(lastEnd, start);
      const commentSlice = text.slice(start, end);
      out += commentSlice.replace(/[^\r\n]/g, " ");
      lastEnd = end;
    }
    tok = scanner.scan();
  }
  out += text.slice(lastEnd);
  return out;
}

for (const abs of scanTargets) {
  if (!existsSync(abs)) continue;
  const rel = toRel(abs);
  const raw = readFileSync(abs, "utf8");
  const stripped = rel.endsWith(".css")
    ? stripCssComments(raw)
    : stripJsCommentsPreserveLines(raw, rel.endsWith(".tsx"));
  const lines = stripped.split(/\r?\n/);
  lines.forEach((lineText, idx) => {
    for (const token of FORBIDDEN_CROSS_PROJECT_TOKENS) {
      if (lineText.includes(token)) {
        errors.push(`[Rule 3: Cross-Project Path] ${rel}:${idx + 1} references '${token}'`);
      }
    }
  });
}

// ============================================================================
// Check 6: CSS scoping + @import boundary check across src/**/*.css
// ============================================================================
function splitTopLevelSelectors(header) {
  const parts = [];
  let cur = "";
  let parenDepth = 0;
  let bracketDepth = 0;
  let inSingle = false;
  let inDouble = false;

  for (let i = 0; i < header.length; i++) {
    const ch = header[i];
    if (ch === "\\" && i + 1 < header.length) {
      cur += ch + header[i + 1];
      i++;
      continue;
    }
    if (!inDouble && ch === "'") inSingle = !inSingle;
    else if (!inSingle && ch === '"') inDouble = !inDouble;
    else if (!inSingle && !inDouble) {
      if (ch === "(") parenDepth++;
      else if (ch === ")") parenDepth = Math.max(0, parenDepth - 1);
      else if (ch === "[") bracketDepth++;
      else if (ch === "]") bracketDepth = Math.max(0, bracketDepth - 1);
      else if (ch === "," && parenDepth === 0 && bracketDepth === 0) {
        parts.push(cur.trim());
        cur = "";
        continue;
      }
    }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

function validateSelectorScope(rel, line, rawSelector) {
  let s = rawSelector.trim();
  while (LEADING_HOST_PREFIX_RE.test(s)) {
    const next = s.replace(LEADING_HOST_PREFIX_RE, "").trim();
    if (next === s) break;
    s = next;
  }
  if (!s || !ALLOWED_CSS_SELECTOR_RE.test(s)) {
    errors.push(
      `[Rule 6: CSS Scope] ${rel}:${line} unscoped selector '${rawSelector}' (after prefix strip: '${s}')`,
    );
  }
}

function findMatchingBrace(css, openIdx) {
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

const cssVarDefs = new Set();
const cssVarUses = [];
let cssImportantTotal = 0;
let cssImportantNonRm = 0;
let cssHasCount = 0;

function checkCssRules(rel, cssText, baseOffset, fullText, inReducedMotion = false) {
  let i = 0;
  const len = cssText.length;
  let inSingle = false;
  let inDouble = false;

  const lineAt = (localOffset) => {
    const absOffset = baseOffset + localOffset;
    let lines = 1;
    for (let k = 0; k < absOffset && k < fullText.length; k++) {
      if (fullText[k] === "\n") lines++;
    }
    return lines;
  };

  while (i < len) {
    // Skip whitespace
    while (i < len && /\s/.test(cssText[i])) i++;
    if (i >= len) break;

    const headerStart = i;
    let braceIdx = -1;
    let semiIdx = -1;
    inSingle = false;
    inDouble = false;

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
      const stmt = cssText.slice(headerStart, semiIdx).trim();
      if (/^@import\b/i.test(stmt)) {
        const m = /@import\s+(?:url\(\s*)?(?:"([^"]+)"|'([^']+)')/i.exec(stmt);
        const importSpec = m?.[1] ?? m?.[2] ?? "";
        if (rel !== "src/styles/index.css") {
          if (!importSpec.startsWith("./")) {
            errors.push(
              `[Rule 6: CSS @import] ${rel}:${lineAt(headerStart)} cross-module/cross-dir @import forbidden ('${importSpec}')`,
            );
          } else {
            const targetRel = posix.normalize(posix.join(posix.dirname(rel), importSpec));
            const fromMeta = classifySrcFile(rel);
            const toMeta = classifySrcFile(targetRel);
            if (
              !fromMeta ||
              !toMeta ||
              fromMeta.scopeKey !== toMeta.scopeKey
            ) {
              errors.push(
                `[Rule 6: CSS @import] ${rel}:${lineAt(headerStart)} @import escapes module/dir boundary ('${importSpec}')`,
              );
            }
          }
        }
      }
      i = semiIdx + 1;
      continue;
    }

    if (braceIdx < 0) break;

    const header = cssText.slice(headerStart, braceIdx).trim();
    const closeIdx = findMatchingBrace(cssText, braceIdx);
    const body = cssText.slice(braceIdx + 1, closeIdx);
    const line = lineAt(headerStart);

    if (header.startsWith("@")) {
      const lower = header.toLowerCase();
      if (
        lower.startsWith("@keyframes") ||
        lower.startsWith("@-webkit-keyframes") ||
        lower.startsWith("@font-face") ||
        lower.startsWith("@page") ||
        lower.startsWith("@property")
      ) {
        // Skip block body
      } else if (
        lower.startsWith("@media") ||
        lower.startsWith("@container") ||
        lower.startsWith("@supports") ||
        lower.startsWith("@layer")
      ) {
        const nextInReducedMotion = inReducedMotion || /prefers-reduced-motion/i.test(header);
        checkCssRules(rel, body, baseOffset + braceIdx + 1, fullText, nextInReducedMotion);
      } else {
        errors.push(`[Rule 6: CSS At-Rule] ${rel}:${line} unsupported at-rule '${header}'`);
      }
    } else if (header) {
      const selectors = splitTopLevelSelectors(header);
      for (const sel of selectors) {
        validateSelectorScope(rel, line, sel);
        const hasMatches = sel.match(/:has\(/gi);
        if (hasMatches) cssHasCount += hasMatches.length;
      }
      const impMatches = body.match(/!important\b/gi);
      if (impMatches) {
        cssImportantTotal += impMatches.length;
        if (!inReducedMotion) cssImportantNonRm += impMatches.length;
      }
    }

    i = closeIdx + 1;
  }
}

// Collect dynamic --yj-* custom properties set from TS/TSX (e.g. style.setProperty or inline style objects)
for (const [rel, entry] of parsedCache) {
  const strippedTs = stripJsCommentsPreserveLines(entry.content, rel.endsWith(".tsx"));
  for (const m of strippedTs.matchAll(/["'`](--yj-[a-z0-9-]+)["'`]\s*[:=,]/gi)) {
    cssVarDefs.add(m[1]);
  }
}

const cssFiles = collectFiles(srcRoot, [".css"]);
for (const abs of cssFiles) {
  const rel = toRel(abs);
  const raw = readFileSync(abs, "utf8");
  const lineCount = raw.split(/\r?\n/).length;
  if (lineCount > CSS_WARN_LINES) {
    warnings.push(`[Budget: CSS > ${CSS_WARN_LINES} lines] ${rel}: ${lineCount} lines`);
  }
  const cleanCss = stripCssComments(raw);
  checkCssRules(rel, cleanCss, 0, cleanCss, false);
  const cssLines = cleanCss.split(/\r?\n/);
  cssLines.forEach((lineText, idx) => {
    for (const m of lineText.matchAll(/(--yj-[a-z0-9-]+)\s*:/gi)) {
      cssVarDefs.add(m[1]);
    }
    for (const m of lineText.matchAll(/var\(\s*(--yj-[a-z0-9-]+)/gi)) {
      cssVarUses.push({ rel, line: idx + 1, name: m[1] });
    }
  });
}

for (const use of cssVarUses) {
  if (!cssVarDefs.has(use.name)) {
    errors.push(
      `[Rule 6: Undefined CSS Token] ${use.rel}:${use.line} references undefined variable '${use.name}'`,
    );
  }
}
if (cssImportantTotal > CSS_IMPORTANT_TOTAL_CEILING) {
  errors.push(
    `[Rule 6: CSS !important Ratchet] Total !important count ${cssImportantTotal} exceeds ceiling ${CSS_IMPORTANT_TOTAL_CEILING}`,
  );
}
if (cssImportantNonRm > CSS_IMPORTANT_NON_RM_CEILING) {
  errors.push(
    `[Rule 6: CSS !important Ratchet] Non-reduced-motion !important count ${cssImportantNonRm} exceeds ceiling ${CSS_IMPORTANT_NON_RM_CEILING}`,
  );
}
if (cssHasCount > CSS_HAS_SELECTOR_CEILING) {
  errors.push(
    `[Rule 6: CSS :has() Ratchet] :has() selector count ${cssHasCount} exceeds ceiling ${CSS_HAS_SELECTOR_CEILING}`,
  );
}

// Ratchet audit: stale or graduated entries in LEGACY_OVER_500_CEILINGS fail so the whitelist can only shrink
for (const [rel, ceiling] of LEGACY_OVER_500_CEILINGS) {
  const entry = parsedCache.get(rel);
  if (!entry) {
    errors.push(`[Rule 5: Stale Legacy Ceiling] ${rel} (ceiling ${ceiling}) no longer exists`);
    continue;
  }
  const actualLines = entry.content.split(/\r?\n/).length;
  if (actualLines <= 500) {
    errors.push(`[Rule 5: Graduated Legacy File] ${rel} is now ${actualLines} lines (<= 500); remove it from LEGACY_OVER_500_CEILINGS`);
  }
}

// ============================================================================
// Soft Warning: // yj-patch: count in src/core/ vs PATCHES.md
// ============================================================================
const coreCodeFiles = collectFiles(resolve(srcRoot, "core"), [".ts", ".tsx", ".mts", ".mjs"]);
let patchMarkerCount = 0;
for (const abs of coreCodeFiles) {
  const raw = readFileSync(abs, "utf8");
  const matches = raw.match(/\/\/\s*yj-patch:/g);
  if (matches) patchMarkerCount += matches.length;
}
const patchesMdPath = resolve(srcRoot, "core/PATCHES.md");
let expectedPatchCount = 40;
if (existsSync(patchesMdPath)) {
  const patchesMd = readFileSync(patchesMdPath, "utf8");
  const m = /\*\*(\d+)\*\*\s+total\s+`\/\/\s*yj-patch:`/.exec(patchesMd);
  if (m) expectedPatchCount = Number(m[1]);
}
if (patchMarkerCount !== expectedPatchCount) {
  errors.push(
    `[Patch Audit] src/core/ has ${patchMarkerCount} '// yj-patch:' annotations (!== ${expectedPatchCount} documented in src/core/PATCHES.md)`,
  );
}

// ============================================================================
// Check 9: Bundle Size Gate (dist/main.js)
// ============================================================================
const distMainPath = resolve(root, "dist/main.js");
let distMainBytes = null;
if (existsSync(distMainPath)) {
  distMainBytes = statSync(distMainPath).size;
  if (distMainBytes > 2_500_000) {
    errors.push(`[Rule 9: Bundle Budget] dist/main.js exceeds 2,500,000 B ceiling (${distMainBytes} B)`);
  } else if (distMainBytes > 2_000_000) {
    warnings.push(`[Budget: Bundle > 2.0MB] dist/main.js is ${distMainBytes} B (> 2,000,000 B)`);
  }
}

// ============================================================================
// Report
// ============================================================================
console.log("=== Youjula Workbench Architecture Check ===");
console.log(
  `Scanned: ${codeFiles.length} code files, ${cssFiles.length} CSS files (!important ${cssImportantTotal}/${CSS_IMPORTANT_TOTAL_CEILING}, ${cssImportantNonRm}/${CSS_IMPORTANT_NON_RM_CEILING} non-RM; :has() ${cssHasCount}/${CSS_HAS_SELECTOR_CEILING}), ${PURE_LOGIC_ENTRYPOINTS.length} pure-logic entrypoints, ${patchMarkerCount}/${expectedPatchCount} // yj-patch: markers${distMainBytes !== null ? `, dist/main.js ${distMainBytes} B` : ""}.`,
);
if (TEMP_WHITELIST.length > 0) {
  console.log(`Registered temporary whitelists (${TEMP_WHITELIST.length}):`);
  TEMP_WHITELIST.forEach((w, idx) => {
    console.log(
      `  [${idx + 1}] ${w.from} -> ${w.to} (matched ${matchedWhitelistCounts.get(idx) ?? 0}x) — ${w.reason}`,
    );
  });
} else {
  console.log("Registered temporary whitelists: [] (zero whitelist mode)");
}

if (warnings.length > 0) {
  console.log(`\nWarnings (${warnings.length}, non-blocking):`);
  for (const w of warnings) {
    console.log(`  WARN  ${w}`);
  }
}

if (errors.length > 0) {
  console.error(`\nViolations (${errors.length}, BLOCKING):`);
  for (const e of errors) {
    console.error(`  FAIL  ${e}`);
  }
  process.exit(1);
}

console.log("\nPASS: 0 architecture violations.");
