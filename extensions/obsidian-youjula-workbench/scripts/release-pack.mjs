import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, win32 } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const repoRoot = resolve(root, "../..");
const skipBuild = process.argv.includes("--skip-build");

const LEAK_RULES = [
  { label: "Windows drive backslash path", re: /(?<![A-Za-z0-9_$])[A-Za-z]:\\/g },
  {
    label: "Windows local/personal directory path",
    re: /(?<![A-Za-z0-9_$/:])[A-Za-z]:[\\/]+(?:Users|Projects|Obsidian[_-]files?|Program Files|AppData|Tools|Documents|Desktop)\b/gi,
  },
  { label: "macOS home directory path", re: /\/Users\/[A-Za-z0-9_.-]+/g },
  { label: "Linux home directory path", re: /\/home\/[A-Za-z0-9_.-]+/g },
  { label: "Vault personal name", re: /Obsidian[_-]files?/gi },
  { label: "Local repo folder name", re: /workbench[-_]rebuild/gi },
  { label: "Isolated .local folder path", re: /\.local[\\/]/gi },
  { label: "Isolated test-vault token", re: /test-vault/gi },
  { label: "Isolated host-profile token", re: /host-profile/gi },
  { label: "Personal numeric handle", re: /\b[a-z]\d{10}\b/gi },
  {
    label: "Dev/CDP/legacy local port",
    re: /(?:127\.0\.0\.1|localhost):(?:19225|19226|19227|5256|5233|8405)\b/g,
  },
  { label: "OpenAI/Anthropic secret key", re: /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}\b/g },
  { label: "GitHub token", re: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g },
  { label: "GitHub fine-grained PAT", re: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g },
  { label: "Google API key", re: /\bAIza[0-9A-Za-z_-]{30,}\b/g },
  { label: "Private key block", re: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g },
  { label: "Hardcoded Bearer token", re: /\bBearer\s+[A-Za-z0-9._-]{16,}\b/g },
  { label: "Hardcoded Basic credential", re: /\bBasic\s+[A-Za-z0-9+/=]{16,}\b/g },
];

function sha256Hex(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

function isStrictlyInside(parentDir, childDir) {
  const rel =
    process.platform === "win32"
      ? win32.relative(parentDir.toLowerCase(), childDir.toLowerCase())
      : relative(parentDir, childDir);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

function tryGit(args) {
  try {
    return execFileSync("git", args, { cwd: repoRoot, encoding: "utf8" }).trim();
  } catch {
    return "";
  }
}

async function readJson(absPath) {
  return JSON.parse(await readFile(absPath, "utf8"));
}

if (!skipBuild) {
  execFileSync(process.execPath, [resolve(here, "build.mjs")], {
    cwd: root,
    stdio: "inherit",
  });
}

const manifest = await readJson(resolve(root, "manifest.json"));
const pkg = await readJson(resolve(root, "package.json"));
const lock = await readJson(resolve(root, "package-lock.json"));
const distDir = resolve(root, "dist");
const distManifest = await readJson(resolve(distDir, "manifest.json"));

const version = manifest.version;
if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version ?? "")) {
  throw Error(`Invalid manifest.json version: ${String(version)}`);
}
if (manifest.id !== "youjula-workbench" || manifest.isDesktopOnly !== true) {
  throw Error("Unexpected manifest.json id or isDesktopOnly flag");
}
if (
  pkg.version !== version ||
  lock.version !== version ||
  lock.packages?.[""]?.version !== version ||
  distManifest.version !== version
) {
  throw Error(
    `Version mismatch across manifest(${version})/package(${pkg.version})/lock(${lock.version}/${lock.packages?.[""]?.version})/dist(${distManifest.version})`,
  );
}

const mainStat = await stat(resolve(distDir, "main.js"));
if (mainStat.size > 2_500_000) {
  throw Error(`dist/main.js exceeds 2,500,000 B ceiling: ${mainStat.size} B`);
}

const artifacts = ["main.js", "styles.css", "manifest.json"];
const scannedFiles = [];
const leakHits = [];

for (const name of artifacts) {
  const buf = await readFile(resolve(distDir, name));
  const text = buf.toString("utf8");
  for (const rule of LEAK_RULES) {
    const matches = text.match(rule.re);
    if (matches && matches.length > 0) {
      leakHits.push({
        file: name,
        rule: rule.label,
        count: matches.length,
      });
    }
  }
  scannedFiles.push({
    name,
    bytes: buf.byteLength,
    sha256: sha256Hex(buf),
    buf,
  });
}

if (leakHits.length > 0) {
  throw Error(
    `Release hygiene scan failed (${leakHits.length} hits): ${JSON.stringify(leakHits)}`,
  );
}

const releaseRoot = resolve(distDir, "release");
const bundleDir = resolve(releaseRoot, `youjula-workbench-v${version}`);
if (!isStrictlyInside(releaseRoot, bundleDir)) {
  throw Error(`Unsafe release target: ${bundleDir}`);
}
await rm(bundleDir, { recursive: true, force: true });

const pluginOutDir = resolve(bundleDir, manifest.id);
await mkdir(pluginOutDir, { recursive: true });

const sumLines = [];
const fileMetadata = {};
for (const item of scannedFiles) {
  const dstPath = resolve(pluginOutDir, item.name);
  await copyFile(resolve(distDir, item.name), dstPath);
  const readBack = await readFile(dstPath);
  const actualSha = sha256Hex(readBack);
  if (readBack.byteLength !== item.bytes || actualSha !== item.sha256) {
    throw Error(`Copied release artifact hash mismatch for ${item.name}`);
  }
  sumLines.push(`${actualSha}  ${manifest.id}/${item.name}`);
  fileMetadata[`${manifest.id}/${item.name}`] = {
    bytes: readBack.byteLength,
    sha256: actualSha,
  };
}

await writeFile(resolve(bundleDir, "SHA256SUMS.txt"), sumLines.join("\n") + "\n", "utf8");

const gitCommit = tryGit(["rev-parse", "--short=12", "HEAD"]) || null;
const gitStatus = tryGit(["status", "--porcelain"]);
const releaseManifest = {
  schemaVersion: 1,
  id: manifest.id,
  name: manifest.name,
  version,
  minAppVersion: manifest.minAppVersion,
  isDesktopOnly: manifest.isDesktopOnly,
  builtAt: new Date().toISOString(),
  gitCommit,
  gitDirty: gitStatus.length > 0,
  hygieneScan: {
    leaks: 0,
    rulesChecked: LEAK_RULES.length,
  },
  files: fileMetadata,
};
await writeFile(
  resolve(bundleDir, "release-manifest.json"),
  JSON.stringify(releaseManifest, null, 2) + "\n",
  "utf8",
);

console.log(
  JSON.stringify(
    {
      status: "PASS",
      version,
      bundleDir: bundleDir.replaceAll("\\", "/"),
      pluginDir: pluginOutDir.replaceAll("\\", "/"),
      gitCommit,
      gitDirty: releaseManifest.gitDirty,
      leaks: 0,
      files: fileMetadata,
    },
    null,
    2,
  ),
);
