import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { cp, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const desktopRoot = resolve(here, "..");
const srcTauriDir = resolve(desktopRoot, "src-tauri");

// 1. Build fresh frontend bundle & icons
await import("./build.mjs");

const pkg = JSON.parse(await readFile(resolve(desktopRoot, "package.json"), "utf8"));
const version = pkg.version;
const distDir = resolve(desktopRoot, "dist");
const icoPath = resolve(srcTauriDir, "icons/icon.ico");

// 2. Compile ultra-lean Tauri v2 native executable (LTO + opt-level="z" + strip)
const cargoCandidates = [
  process.env.CARGO,
  resolve(homedir(), ".cargo/bin/cargo.exe"),
  "cargo",
].filter(Boolean);
const cargoExe = cargoCandidates.find((c) => c === "cargo" || existsSync(c));

const cargoEnv = { ...process.env };
const xwinDir = resolve(desktopRoot, ".local/xwin");
const localBinDir = resolve(desktopRoot, ".local/toolchain/bin");
const sdkToolsX64Dir = resolve(
  desktopRoot,
  ".local/toolchain/sdk-store-tools/unpacked/Windows Kits/10/bin/10.0.26100.0/x64",
);
const msvcBinDir = resolve(
  desktopRoot,
  ".local/toolchain/msvc-14.44/Contents/VC/Tools/MSVC/14.44.35207/bin/Hostx64/x64",
);
if (existsSync(resolve(xwinDir, "sdk/lib/um/x86_64"))) {
  const rustcExe = resolve(homedir(), ".cargo/bin/rustc.exe");
  const sysrootRun = existsSync(rustcExe)
    ? spawnSync(rustcExe, ["--print", "sysroot"], { encoding: "utf8" })
    : null;
  const sysroot = sysrootRun?.status === 0 ? sysrootRun.stdout.trim() : "";
  const sysrootBin = sysroot
    ? resolve(sysroot, "lib/rustlib/x86_64-pc-windows-msvc/bin")
    : "";
  const sysrootGccLd = sysrootBin ? resolve(sysrootBin, "gcc-ld") : "";

  const pathSep = process.platform === "win32" ? ";" : ":";
  const cargoBin = resolve(homedir(), ".cargo/bin");
  const pathKey = Object.keys(cargoEnv).find((k) => k.toLowerCase() === "path") ?? "Path";
  cargoEnv[pathKey] = [
    existsSync(sdkToolsX64Dir) ? sdkToolsX64Dir : "",
    localBinDir,
    existsSync(msvcBinDir) ? msvcBinDir : "",
    sysrootGccLd,
    sysrootBin,
    cargoBin,
    cargoEnv[pathKey] ?? "",
  ]
    .filter(Boolean)
    .join(pathSep);
  if (existsSync(resolve(msvcBinDir, "cl.exe"))) {
    cargoEnv.CC = resolve(msvcBinDir, "cl.exe");
    cargoEnv.CXX = resolve(msvcBinDir, "cl.exe");
    cargoEnv.AR = resolve(msvcBinDir, "lib.exe");
  }
  cargoEnv.CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_LINKER = "rust-lld.exe";
  cargoEnv.RC = existsSync(resolve(sdkToolsX64Dir, "rc.exe"))
    ? resolve(sdkToolsX64Dir, "rc.exe")
    : resolve(localBinDir, "rc.exe");
  cargoEnv.LIB = [
    resolve(xwinDir, "crt/lib/x86_64"),
    resolve(xwinDir, "sdk/lib/um/x86_64"),
    resolve(xwinDir, "sdk/lib/ucrt/x86_64"),
  ].join(";");
  cargoEnv.INCLUDE = [
    resolve(xwinDir, "crt/include"),
    resolve(xwinDir, "sdk/include/ucrt"),
    resolve(xwinDir, "sdk/include/um"),
    resolve(xwinDir, "sdk/include/shared"),
  ].join(";");
}

if (process.argv.includes("--with-cargo-test")) {
  console.log("Running native Tauri v2 Rust unit tests (cargo test --release)...");
  const testRun = spawnSync(cargoExe, ["test", "--release"], {
    cwd: srcTauriDir,
    env: cargoEnv,
    stdio: "inherit",
  });
  if (testRun.status !== 0) {
    throw Error(`cargo test --release failed with exit code ${testRun.status}`);
  }
}

console.log("Compiling native Tauri v2 Rust shell (cargo build --release)...");
const cargoRun = spawnSync(cargoExe, ["build", "--release"], {
  cwd: srcTauriDir,
  env: cargoEnv,
  stdio: "inherit",
});
if (cargoRun.status !== 0) {
  throw Error(`cargo build --release failed with exit code ${cargoRun.status}`);
}

const builtBin = resolve(srcTauriDir, "target/release/youjula-workbench-desktop.exe");
if (!existsSync(builtBin)) {
  throw Error(`Expected compiled Tauri binary at ${builtBin}`);
}

// 3. Stage portable single-exe folder
const releaseBase = resolve(desktopRoot, "dist/release");
const folderName = `Youjula-Workbench-v${version}-win-x64`;
const outDir = resolve(releaseBase, folderName);
await rm(outDir, { recursive: true, force: true });
await mkdir(outDir, { recursive: true });

const targetExe = resolve(outDir, "Youjula Workbench.exe");
await cp(builtBin, targetExe);
await cp(resolve(distDir, "LICENSE"), resolve(outDir, "LICENSE.txt"));
await cp(resolve(distDir, "THIRD_PARTY_NOTICES.txt"), resolve(outDir, "THIRD_PARTY_NOTICES.txt"));

// 4. Build single-file Windows NSIS Setup Wizard (LZMA solid compression, currentUser)
const makensisCandidates = [
  process.env.MAKENSIS,
  "C:\\Program Files (x86)\\NSIS\\makensis.exe",
  "C:\\Program Files\\NSIS\\makensis.exe",
  resolve(
    homedir(),
    "AppData/Local/electron-builder/Cache/nsis-3.0.4.1/nsis-3.0.4.1-1mx3n/Bin/makensis.exe",
  ),
].filter(Boolean);
const makensisExe = makensisCandidates.find((p) => existsSync(p));
if (!makensisExe) {
  throw Error("Could not find makensis.exe to package single-file Windows Setup installer.");
}

const installerName = `Youjula-Workbench-Setup-${version}-x64.exe`;
const setupExePath = resolve(releaseBase, installerName);
await rm(setupExePath, { force: true });

const exeStat = await stat(targetExe);
const estimatedKb = Math.max(1024, Math.ceil(exeStat.size / 1024));
const nsiPath = resolve(releaseBase, ".installer.nsi");

const escNsis = (p) => p.replaceAll("/", "\\");
const nsiScript = `Unicode True
SetCompressor /SOLID lzma
SetCompressorDictSize 32

!include "MUI2.nsh"
!include "FileFunc.nsh"

Name "Youjula Workbench"
OutFile "${escNsis(setupExePath)}"
InstallDir "$LOCALAPPDATA\\Programs\\Youjula Workbench"
InstallDirRegKey HKCU "Software\\Youjula\\Workbench" "InstallDir"
RequestExecutionLevel user
BrandingText "Youjula Workbench v${version}"

VIProductVersion "${version}.0"
VIAddVersionKey "ProductName" "Youjula Workbench"
VIAddVersionKey "CompanyName" "Youjula"
VIAddVersionKey "FileDescription" "Youjula Workbench Setup (Tauri Native)"
VIAddVersionKey "FileVersion" "${version}"
VIAddVersionKey "ProductVersion" "${version}"
VIAddVersionKey "LegalCopyright" "MIT License (c) Youjula"

!define MUI_ICON "${escNsis(icoPath)}"
!define MUI_UNICON "${escNsis(icoPath)}"
!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN "$INSTDIR\\Youjula Workbench.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Launch Youjula Workbench"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "SimpChinese"
!insertmacro MUI_LANGUAGE "English"

Section "Install"
  SetOutPath "$INSTDIR"
  File "${escNsis(targetExe)}"
  File "${escNsis(resolve(outDir, "LICENSE.txt"))}"
  File "${escNsis(resolve(outDir, "THIRD_PARTY_NOTICES.txt"))}"

  WriteRegStr HKCU "Software\\Youjula\\Workbench" "InstallDir" "$INSTDIR"
  WriteUninstaller "$INSTDIR\\Uninstall Youjula Workbench.exe"

  CreateDirectory "$SMPROGRAMS\\Youjula Workbench"
  CreateShortcut "$SMPROGRAMS\\Youjula Workbench\\Youjula Workbench.lnk" "$INSTDIR\\Youjula Workbench.exe" "" "$INSTDIR\\Youjula Workbench.exe" 0
  CreateShortcut "$DESKTOP\\Youjula Workbench.lnk" "$INSTDIR\\Youjula Workbench.exe" "" "$INSTDIR\\Youjula Workbench.exe" 0

  WriteRegStr HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\YoujulaWorkbench" "DisplayName" "Youjula Workbench"
  WriteRegStr HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\YoujulaWorkbench" "DisplayVersion" "${version}"
  WriteRegStr HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\YoujulaWorkbench" "Publisher" "Youjula"
  WriteRegStr HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\YoujulaWorkbench" "DisplayIcon" "$INSTDIR\\Youjula Workbench.exe"
  WriteRegStr HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\YoujulaWorkbench" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\YoujulaWorkbench" "UninstallString" "$\\"$INSTDIR\\Uninstall Youjula Workbench.exe$\\""
  WriteRegDWORD HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\YoujulaWorkbench" "NoModify" 1
  WriteRegDWORD HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\YoujulaWorkbench" "NoRepair" 1
  WriteRegDWORD HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\YoujulaWorkbench" "EstimatedSize" ${estimatedKb}
SectionEnd

Section "Uninstall"
  Delete "$DESKTOP\\Youjula Workbench.lnk"
  Delete "$SMPROGRAMS\\Youjula Workbench\\Youjula Workbench.lnk"
  RMDir "$SMPROGRAMS\\Youjula Workbench"

  Delete "$INSTDIR\\Youjula Workbench.exe"
  Delete "$INSTDIR\\LICENSE.txt"
  Delete "$INSTDIR\\THIRD_PARTY_NOTICES.txt"
  Delete "$INSTDIR\\Uninstall Youjula Workbench.exe"
  RMDir "$INSTDIR"

  DeleteRegKey HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\YoujulaWorkbench"
  DeleteRegKey HKCU "Software\\Youjula\\Workbench"
SectionEnd
`;

await writeFile(nsiPath, "\ufeff" + nsiScript, "utf8");
const nsisRun = spawnSync(makensisExe, ["/V2", nsiPath], {
  cwd: releaseBase,
  encoding: "utf8",
});
await rm(nsiPath, { force: true });

if (nsisRun.status !== 0 || !existsSync(setupExePath)) {
  throw Error(
    `NSIS installer build failed (exit ${nsisRun.status}):\n${nsisRun.stdout ?? ""}\n${nsisRun.stderr ?? ""}`,
  );
}

async function sha256File(absPath) {
  const buf = await readFile(absPath);
  return createHash("sha256").update(buf).digest("hex");
}

const exeHash = await sha256File(targetExe);
const setupHash = await sha256File(setupExePath);
const setupBytes = (await stat(setupExePath)).size;
const rootEntries = await readdir(outDir);

const sumsText = [
  `${setupHash}  ${installerName}`,
  `${exeHash}  ${folderName}/Youjula Workbench.exe`,
  "",
].join("\n");
await writeFile(resolve(releaseBase, "SHA256SUMS.txt"), sumsText, "utf8");
await writeFile(resolve(outDir, "SHA256SUMS.txt"), sumsText, "utf8");

console.log(
  JSON.stringify(
    {
      shell: "tauri-v2-native",
      version,
      setupInstaller: setupExePath,
      setupBytes,
      setupMB: Number((setupBytes / (1024 * 1024)).toFixed(2)),
      setupSha256: setupHash,
      portableDir: outDir,
      executable: targetExe,
      exeBytes: exeStat.size,
      exeMB: Number((exeStat.size / (1024 * 1024)).toFixed(2)),
      filesCount: rootEntries.length,
    },
    null,
    2,
  ),
);
