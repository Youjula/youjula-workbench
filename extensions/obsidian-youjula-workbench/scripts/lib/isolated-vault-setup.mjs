import offlineLayout from "../../src/modules/vault/offline-layout.json" with { type: "json" };
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { copyFile, lstat, mkdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { isAbsolute, resolve } from "node:path";
import { assertSafeVaultPaths, pluginRoot as installedRoot } from "./protected-vaults.mjs";

export function assertSafeIsolatedPaths(pluginRoot, vaultDir, profileDir) {
  assertSafeVaultPaths([vaultDir, profileDir], { root: pluginRoot, isolated: true });
}

export async function assertPortFree(port) {
  const p = Number(port);
  assert.ok(Number.isInteger(p) && p > 0 && p < 65536, `非法端口：${port}`);
  await new Promise((resolvePromise, rejectPromise) => {
    const srv = createServer();
    srv.unref();
    srv.on("error", (err) => {
      rejectPromise(Error(`端口 ${p} 已被占用，拒绝复用现有进程：${err.message}`));
    });
    srv.listen(p, "127.0.0.1", () => {
      srv.close(() => resolvePromise());
    });
  });
}

export async function prepareIsolatedVault({
  pluginRoot,
  vaultDir,
  profileDir,
  pluginSourceDir,
  vaultKey = "youjula-e2e-stage5",
  reset = true,
}) {
  if (resolve(pluginRoot) !== resolve(installedRoot)) throw Error("隔离实机目录必须属于当前插件。");
  assertSafeIsolatedPaths(pluginRoot, vaultDir, profileDir);
  if (reset) {
    await rm(vaultDir, { recursive: true, force: true });
    await rm(profileDir, { recursive: true, force: true });
  }
  const configDir = resolve(vaultDir, offlineLayout.defaultConfigDir);
  const pluginDir = resolve(configDir, "plugins/youjula-workbench");
  await mkdir(pluginDir, { recursive: true });
  await mkdir(profileDir, { recursive: true });

  const srcDir = pluginSourceDir ?? resolve(pluginRoot, "dist");
  for (const name of ["main.js", "manifest.json", "styles.css"]) {
    await copyFile(resolve(srcDir, name), resolve(pluginDir, name));
  }

  const writeJson = (target, obj) =>
    writeFile(target, JSON.stringify(obj, null, 2) + "\n", "utf8");

  await writeJson(resolve(configDir, "community-plugins.json"), [
    "youjula-workbench",
  ]);
  await writeJson(resolve(configDir, "core-plugins.json"), {
    "file-explorer": true,
    switcher: true,
    "command-palette": true,
    canvas: true,
    "page-preview": true,
  });
  await writeJson(resolve(configDir, "app.json"), {
    promptDelete: true,
    alwaysUpdateLinks: true,
    readableLineLength: true,
    showUnsupportedFiles: false,
  });
  await writeJson(resolve(configDir, "appearance.json"), {
    theme: "moonstone",
    accentColor: "#4f46e5",
  });
  await writeFile(
    resolve(vaultDir, "WELCOME.md"),
    "# Youjula Workbench Stage 5 Isolated Vault\n\n仅用于隔离实机演练。\n",
    "utf8",
  );

  await writeJson(resolve(profileDir, "obsidian.json"), {
    vaults: {
      [vaultKey]: {
        path: resolve(vaultDir).replaceAll("\\", "/"),
        ts: 0,
        open: true,
      },
    },
    updateDisabled: true,
  });

  return {
    vaultDir: resolve(vaultDir),
    profileDir: resolve(profileDir),
    pluginDir,
  };
}

export async function launchIsolatedObsidian({ profileDir, port, timeoutMs = 25000 }) {
  assertSafeVaultPaths([profileDir], { root: installedRoot, isolated: true });
  const exePath = process.env.OBSIDIAN_EXE || (process.platform === "win32" && process.env.LOCALAPPDATA
    ? resolve(process.env.LOCALAPPDATA, "Programs/Obsidian/Obsidian.exe")
    : null);
  if (!exePath || !isAbsolute(exePath)) throw Error("请通过 OBSIDIAN_EXE 指定 Obsidian 可执行文件的绝对路径。");
  await lstat(exePath);
  await assertPortFree(port);

  const child = spawn(
    exePath,
    [
      `--user-data-dir=${resolve(profileDir)}`,
      `--remote-debugging-port=${port}`,
    ],
    {
      detached: true,
      stdio: "ignore",
      windowsHide: false,
    },
  );
  child.unref();
  const pid = child.pid;
  assert.ok(pid && pid > 0, "Failed to capture spawned Obsidian PID");

  const deadline = Date.now() + timeoutMs;
  const endpoint = `http://127.0.0.1:${port}/json/version`;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(endpoint);
      if (res.ok) {
        return { pid, cdpUrl: `http://127.0.0.1:${port}` };
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 300));
  }
  await stopIsolatedObsidian(pid);
  throw Error(`Timed out waiting for isolated Obsidian CDP on port ${port}`);
}

export async function stopIsolatedObsidian(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return;
  try {
    if (process.platform === "win32") {
      execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
        stdio: "ignore",
      });
    } else {
      process.kill(-pid, "SIGTERM");
    }
  } catch {}
}
