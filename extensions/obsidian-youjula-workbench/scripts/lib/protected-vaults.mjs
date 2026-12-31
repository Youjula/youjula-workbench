import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, parse, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const pluginRoot = fileURLToPath(new URL("../../", import.meta.url));

export function isWithinDir(parent, target) {
  const rel = relative(parent, target);
  return rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel);
}

function overlap(a, b) {
  return isWithinDir(a, b) || isWithinDir(b, a);
}

export function assertDistinctBackupOutput(vaultDir, backupOutDir, isolated = false) {
  if (overlap(vaultDir, backupOutDir)) {
    throw Error(isolated ? "隔离目录不可重叠。" : "备份输出目录不可与 Vault 目录重叠。");
  }
}

function configError() {
  return Error("无法读取受保护目录列表。请检查 .local/protected-vaults.json 和 YJ_PROTECTED_VAULT 中的绝对路径。");
}

// The configuration is private to this installation. Never probe a configured
// vault to find out whether it exists, or include its path in diagnostics.
function protectedVaults(local) {
  const config = resolve(local, "protected-vaults.json");
  let entries = [];
  try {
    for (const entry of [local, config]) {
      if (lstatSync(entry, { throwIfNoEntry: false })?.isSymbolicLink()) throw configError();
    }
    entries = JSON.parse(readFileSync(config, "utf8").replace(/^\uFEFF/, ""));
  } catch (err) {
    if (err.code !== "ENOENT") throw configError();
  }
  if (!Array.isArray(entries)) throw configError();
  if (process.env.YJ_PROTECTED_VAULT) entries.push(process.env.YJ_PROTECTED_VAULT);
  return entries.map((entry) => {
    if (typeof entry !== "string" || !isAbsolute(entry) || entry.includes("\0")) throw configError();
    return resolve(entry);
  });
}

// Reject an intermediate junction before following it to a child. Canonicalize
// the existing prefix so a missing output and its real parent receive one policy.
function canonicalTarget(target) {
  const root = parse(target).root;
  const parts = target.slice(root.length).split(sep).filter(Boolean);
  let current = root;
  for (let i = 0; i < parts.length; i++) {
    const next = resolve(current, parts[i]);
    const stat = lstatSync(next, { throwIfNoEntry: false });
    if (!stat) return resolve(realpathSync.native(current), ...parts.slice(i));
    if (stat.isSymbolicLink()) throw Error("安全拦截：路径包含符号链接或 Junction。");
    current = next;
  }
  return realpathSync.native(current);
}

export function assertSafeVaultPaths(paths, { root = pluginRoot, isolated = false, allowProduction = false } = {}) {
  const local = resolve(root, ".local");
  const targets = paths.map((target) => resolve(target));
  const guards = protectedVaults(local);
  const canary = ["host-profile", "test-vault", "protected-vaults.json"].map((name) => resolve(local, name));
  const check = (target) => {
    const inLocal = isWithinDir(local, target) && !isWithinDir(target, local);
    if (isolated && (!inLocal || canary.some((dir) => overlap(dir, target)))) {
      throw Error("安全拦截：隔离实机路径必须在插件 .local 子目录内，且不可触碰受保护目录。");
    }
    if (allowProduction && !isolated) return;
    if (guards.some((dir) => overlap(dir, target))) {
      throw Error("安全拦截：禁止操作正式主库、其子目录或祖先目录。");
    }
    const fixture = relative(tmpdir(), target).split(sep)[0];
    const temporary = !isWithinDir(target, local) && /^yj-backup-restore-test-[a-zA-Z0-9]{6}$/.test(fixture);
    if (!isolated && !guards.length && !inLocal && !temporary) {
      throw Error("尚未配置正式主库保护。请先配置受保护目录，或确认路径后显式使用 --allow-production-vault。");
    }
  };

  // Check every argument before querying any of the supplied directories.
  targets.forEach(check);
  const canonical = targets.map(canonicalTarget);
  canonical.forEach(check);
  if (targets.length === 2) {
    assertDistinctBackupOutput(...targets, isolated);
    assertDistinctBackupOutput(...canonical, isolated);
  }
}
