import { lstat, mkdir, readdir, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  assertNotProductionVault,
  createSafeNodeVaultPort,
  loadVaultBackupModule,
  realpathNearest,
} from "./lib/node-vault-port.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");

const CLI_SCHEMA = {
  export: {
    flags: new Set(["vault", "out", "config-dir", "plugin-id"]),
    booleans: new Set(["no-sanitize", "allow-production-vault"]),
  },
  verify: {
    flags: new Set(["in"]),
    booleans: new Set(["allow-production-vault"]),
  },
  restore: {
    flags: new Set(["in", "vault"]),
    booleans: new Set(["overwrite-managed", "overwrite-external", "allow-production-vault"]),
  },
};

function parseCliArgs(argv) {
  const [command, ...rest] = argv;
  const schema = CLI_SCHEMA[command];
  if (!schema) {
    throw Error(
      "用法: node scripts/vault-backup.mjs <export|verify|restore> [--vault <dir>] [--out <dir>] [--in <dir>]",
    );
  }
  const flags = new Map();
  const booleans = new Set();
  for (let i = 0; i < rest.length; i++) {
    const token = rest[i];
    if (!token.startsWith("--")) {
      throw Error(`未知位置参数：${token}`);
    }
    const key = token.slice(2);
    const next = rest[i + 1];
    if (schema.flags.has(key)) {
      if (next === undefined || next.startsWith("--")) {
        throw Error(`参数 --${key} 缺少值`);
      }
      flags.set(key, next);
      i++;
    } else if (schema.booleans.has(key)) {
      if (next !== undefined && !next.startsWith("--")) {
        throw Error(`布尔参数 --${key} 不接受值：${next}`);
      }
      booleans.add(key);
    } else {
      throw Error(`子命令 ${command} 不支持参数：--${key}`);
    }
  }
  return { command, flags, booleans };
}

function requireFlag(flags, name) {
  const val = flags.get(name);
  if (!val || !val.trim()) {
    throw Error(`缺少必要参数：--${name}`);
  }
  return resolve(val);
}

async function assertEmptyOrFreshBackupDir(outDir) {
  await realpathNearest(outDir);
  try {
    const st = await lstat(outDir);
    if (st.isSymbolicLink()) {
      throw Error(`备份输出目录不可为符号链接：${outDir}`);
    }
    const items = await readdir(outDir);
    if (items.length > 0) {
      throw Error(`备份输出目录非空，拒绝混写旧备份：${outDir}`);
    }
  } catch (err) {
    if (err && err.code === "ENOENT") {
      await mkdir(outDir, { recursive: true });
      return;
    }
    throw err;
  }
}

async function readPluginVersion() {
  const raw = await readFile(resolve(root, "manifest.json"), "utf8");
  const parsed = JSON.parse(raw);
  return typeof parsed.version === "string" && parsed.version.trim()
    ? parsed.version.trim()
    : "1.0.0";
}

export async function runVaultBackupCli(argv) {
  const { command, flags, booleans } = parseCliArgs(argv);
  const allowProd = booleans.has("allow-production-vault");
  const mod = await loadVaultBackupModule(root);

  if (command === "export") {
    const vaultDir = requireFlag(flags, "vault");
    const outDir = requireFlag(flags, "out");
    await assertNotProductionVault([vaultDir, outDir], allowProd);
    await assertEmptyOrFreshBackupDir(outDir);

    const sourcePort = await createSafeNodeVaultPort(vaultDir);
    const backupPort = await createSafeNodeVaultPort(outDir);
    const res = await mod.exportWorkbenchBackup(sourcePort, backupPort, {
      configDir: flags.get("config-dir") || ".obsidian",
      pluginId: flags.get("plugin-id") || "youjula-workbench",
      pluginVersion: await readPluginVersion(),
      sanitizeDataJson: !booleans.has("no-sanitize"),
    });
    return {
      command: "export",
      vaultDir: vaultDir.replaceAll("\\", "/"),
      outDir: outDir.replaceAll("\\", "/"),
      fileCount: res.fileCount,
      totalBytes: res.totalBytes,
      redactedFields: res.redactedFields,
      missingExternalFiles: res.missingExternalFiles,
    };
  }

  if (command === "verify") {
    const inDir = requireFlag(flags, "in");
    await assertNotProductionVault(inDir, allowProd);
    const backupPort = await createSafeNodeVaultPort(inDir);
    const res = await mod.verifyWorkbenchBackup(backupPort);
    return {
      command: "verify",
      inDir: inDir.replaceAll("\\", "/"),
      verifiedFiles: res.verifiedFiles,
      totalBytes: res.totalBytes,
      attachmentCount: res.attachmentCount,
      pluginVersion: res.manifest.pluginVersion,
      dataJsonSanitized: res.manifest.dataJsonSanitized,
    };
  }

  if (command === "restore") {
    const inDir = requireFlag(flags, "in");
    const vaultDir = requireFlag(flags, "vault");
    await assertNotProductionVault([vaultDir, inDir], allowProd);

    const backupPort = await createSafeNodeVaultPort(inDir);
    const targetPort = await createSafeNodeVaultPort(vaultDir, {
      createIfMissing: true,
    });
    const res = await mod.restoreWorkbenchBackup(backupPort, targetPort, {
      overwriteManaged: booleans.has("overwrite-managed"),
      overwriteExternal: booleans.has("overwrite-external"),
    });
    return {
      command: "restore",
      inDir: inDir.replaceAll("\\", "/"),
      vaultDir: vaultDir.replaceAll("\\", "/"),
      writtenCount: res.writtenFiles.length,
      skippedIdenticalCount: res.skippedIdentical.length,
      skippedProtectedExternal: res.skippedProtectedExternal,
      totalBytesWritten: res.totalBytesWritten,
    };
  }

  throw Error(
    "用法: node scripts/vault-backup.mjs <export|verify|restore> [--vault <dir>] [--out <dir>] [--in <dir>]",
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  runVaultBackupCli(process.argv.slice(2))
    .then((summary) => {
      console.log(JSON.stringify(summary, null, 2));
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
}
