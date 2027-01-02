import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const desktopRoot = resolve(here, "..");
const repoRoot = resolve(desktopRoot, "..");
const pluginRoot = resolve(repoRoot, "extensions/obsidian-youjula-workbench");

const requireFromPlugin = createRequire(resolve(pluginRoot, "package.json"));
const { chromium } = requireFromPlugin("playwright-core");

const SIZES = [16, 24, 32, 48, 64, 128, 256];

function packPngsIntoIco(frames) {
  const count = frames.length;
  const headerSize = 6 + count * 16;
  const totalBytes = headerSize + frames.reduce((sum, f) => sum + f.png.byteLength, 0);
  const out = Buffer.alloc(totalBytes);

  out.writeUInt16LE(0, 0); // Reserved = 0
  out.writeUInt16LE(1, 2); // Type = 1 (ICO)
  out.writeUInt16LE(count, 4);

  let dataOffset = headerSize;
  for (let i = 0; i < count; i++) {
    const { size, png } = frames[i];
    const entryOffset = 6 + i * 16;
    out.writeUInt8(size >= 256 ? 0 : size, entryOffset + 0);
    out.writeUInt8(size >= 256 ? 0 : size, entryOffset + 1);
    out.writeUInt8(0, entryOffset + 2);
    out.writeUInt8(0, entryOffset + 3);
    out.writeUInt16LE(1, entryOffset + 4);
    out.writeUInt16LE(32, entryOffset + 6);
    out.writeUInt32LE(png.byteLength, entryOffset + 8);
    out.writeUInt32LE(dataOffset, entryOffset + 12);
    png.copy(out, dataOffset);
    dataOffset += png.byteLength;
  }
  return out;
}

export async function generateDesktopIcons() {
  const svgText = await readFile(resolve(pluginRoot, "demo/icon.svg"), "utf8");
  const svgDataUrl = `data:image/svg+xml;base64,${Buffer.from(svgText, "utf8").toString("base64")}`;

  const distDir = resolve(desktopRoot, "dist");
  const distRenderer = resolve(desktopRoot, "dist/renderer");
  const tauriIconsDir = resolve(desktopRoot, "src-tauri/icons");
  await mkdir(distRenderer, { recursive: true });
  await mkdir(tauriIconsDir, { recursive: true });

  let browser;
  try {
    browser = await chromium.launch({ channel: "msedge", headless: true });
  } catch {
    browser = await chromium.launch({ headless: true });
  }

  try {
    const page = await browser.newPage();
    const base64BySize = await page.evaluate(
      async ({ dataUrl, sizes }) => {
        const img = new Image();
        img.src = dataUrl;
        await new Promise((resolveLoad, rejectLoad) => {
          img.onload = resolveLoad;
          img.onerror = rejectLoad;
        });
        const out = {};
        for (const sz of sizes) {
          const canvas = document.createElement("canvas");
          canvas.width = sz;
          canvas.height = sz;
          const ctx = canvas.getContext("2d");
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = "high";
          ctx.drawImage(img, 0, 0, sz, sz);
          const pngUrl = canvas.toDataURL("image/png");
          out[sz] = pngUrl.slice("data:image/png;base64,".length);
        }
        return out;
      },
      { dataUrl: svgDataUrl, sizes: SIZES },
    );

    const frames = SIZES.map((size) => ({
      size,
      png: Buffer.from(base64BySize[size], "base64"),
    }));
    const icoBuffer = packPngsIntoIco(frames);
    const png256 = frames.find((f) => f.size === 256).png;

    const icoPath = resolve(tauriIconsDir, "icon.ico");
    const pngPath = resolve(tauriIconsDir, "icon.png");
    await writeFile(icoPath, icoBuffer);
    await writeFile(pngPath, png256);
    await copyFile(icoPath, resolve(distDir, "icon.ico"));
    await copyFile(pngPath, resolve(distRenderer, "icon.png"));
    return { icoPath, pngPath, icoBytes: icoBuffer.byteLength };
  } finally {
    await browser.close().catch(() => {});
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const res = await generateDesktopIcons();
  console.log(`Generated Tauri desktop icons: ${res.icoPath} (${res.icoBytes} B)`);
}
