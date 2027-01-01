import { tr } from "../../shared/index.ts";

// Obsidian provides a detached element factory. The browser demo uses standard DOM APIs.
declare const createEl: ((tag: "canvas") => HTMLCanvasElement) | undefined;
export function createCoverCanvas() {
  const canvas = typeof createEl === "function" ? createEl("canvas") : window.document.createElement("canvas");
  canvas.width = 960;
  canvas.height = 660;
  return canvas;
}

/** A locally printed cover for the example board. No remote preview or font required. */
export async function renderLunarCover(): Promise<Uint8Array> {
  const canvas = createCoverCanvas();
  // Prefer software rasterization so recreating the board reuses the same hashed PNG.
  const context = canvas.getContext("2d", { alpha: false, willReadFrequently: true });
  if (!context) throw Error(tr("无法绘制示例封面", "Could not draw the example cover"));
  const ctx = context;
  let seed = 19690720;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  const ink = "#111839", cream = "#ffe6ae", amber = "#ffae61";
  function shape(color: string, d: string) {
    ctx.fillStyle = color;
    ctx.fill(new Path2D(d));
  }
  function dot(color: string, x: number, y: number, r: number) {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
  }

  const sky = ctx.createLinearGradient(0, 0, 0, 460);
  sky.addColorStop(0, "#101838");
  sky.addColorStop(0.56, "#384783");
  sky.addColorStop(0.83, "#de6972");
  sky.addColorStop(1, amber);
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, 960, 660);
  for (let i = 0; i < 245; i++) dot("#ffecccbb", random() * 960, random() * 340, 0.6 + random() * 1.6);
  for (const [x, y, size] of [[83, 196, 10], [169, 54, 6], [603, 128, 11], [807, 174, 6], [898, 66, 8]]) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(size, size);
    shape(cream, "M0 -1.5 Q.07 -.08 1 0 Q.07 .08 0 1.5 Q-.07 .08 -1 0 Q-.07 -.08 0 -1.5");
    ctx.restore();
  }
  shape(cream, "M666 168 L838 65 L669 172 Z");
  dot(cream, 667, 170, 4);

  // Lunar seas and impact basins, clipped to the illuminated disc.
  const mx = 348, my = 271;
  dot("#ffcc8233", mx, my, 230);
  dot(cream, mx, my, 214);
  ctx.save();
  ctx.clip();
  dot("#ffefc3", mx - 26, my - 22, 209);
  shape("#efd29a", "M125 275 Q141 132 260 108 L277 123 Q309 110 330 132 T327 195 L298 202 L291 228 Q275 246 236 230 L217 247 L226 264 L191 284 L158 269 Z");
  shape("#f2d7a5", "M345 184 L364 151 Q401 133 433 157 L441 186 L474 207 Q494 239 464 257 L425 241 Q403 258 379 240 L381 214 Q341 211 345 184");
  shape("#efd29a", "M134 243 L215 157 L242 200 L198 248 L237 276 L263 273 L219 308 L210 369 L139 324 Z");
  shape("#f2d7a5", "M178 337 L205 302 Q226 287 256 308 L275 339 L253 361 L245 405 L179 378 Z");
  for (const [x, y, r] of [[475, 172, 19], [380, 284, 27], [225, 196, 38], [305, 122, 11], [300, 321, 14]]) {
    dot("#d79c6070", x, y, r);
    dot("#f9dea2", x + 2, y + 4, r - 1);
  }
  for (let i = 0; i < 235; i++) dot("#c9885238", 130 + random() * 435, 57 + random() * 400, random() ** 3 * 7);
  ctx.restore();
  shape("#ffe4aa99", "M0 219 L89 211 L139 217 L195 221 H0 M455 297 L622 285 L698 298 Z M759 243 L884 228 L960 230 V243 Z");
  shape("#ffc88777", "M0 236 L130 230 L77 236 Z M580 310 L682 307 L807 311 Z M806 255 L960 249 V255 Z");

  // Interleaved ridges, with sunlit faces breaking through the blue shadows.
  shape("#fa9660", "M0 338 L128 380 L177 369 L223 382 L277 356 L296 363 L373 316 L395 326 L420 318 L528 370 L576 356 L728 435 L822 394 L960 355 V660 H0Z");
  shape("#cf5360", "M0 350 L155 382 L234 408 L299 376 L316 379 L373 316 L358 356 L381 353 L357 376 L412 354 L420 318 L438 359 L480 392 L567 402 L605 435 L960 363 V660 H0Z");
  shape("#665486", "M0 251 L57 285 L85 279 L141 323 L201 350 L217 373 L356 436 L443 423 L547 450 L598 439 L663 475 L786 466 L960 343 V660 H0Z");
  shape("#e96050", "M0 279 L62 319 L85 279 L103 320 L141 323 L124 339 L178 378 L217 373 L206 390 L370 465 L430 465 L557 516 L0 578 Z");
  shape("#343b73", "M0 314 L40 347 L82 355 L149 403 L181 413 L202 434 L275 441 L381 501 L462 491 L500 482 L645 512 L760 465 L865 411 L885 417 L960 369 V660 H0Z");
  shape("#1f2854", "M0 428 L112 470 L156 466 L242 502 L355 525 L492 564 L689 510 L837 471 L960 468 V660 H0Z");

  // Radio dish tilted toward the moon, with a lit rim and a small control room.
  ctx.save();
  ctx.translate(728, 374);
  ctx.rotate(-0.62);
  ctx.strokeStyle = ink;
  ctx.lineWidth = 5;
  ctx.stroke(new Path2D("M-105 0 L0 -84 L105 0 M0 -84 V0"));
  shape(ink, "M-110 0 Q0 144 110 0 Z M-9 -95 H9 V-78 H-9 Z");
  shape(cream, "M-110 0 Q0 15 110 0 Z");
  ctx.restore();
  shape(ink, "M741 409 L700 500 H718 L756 424 L784 500 H805 L767 409 Z");
  ctx.fillStyle = ink;
  ctx.fillRect(730, 458, 57, 6);
  shape(ink, "M780 450 H866 V498 H780 Z M772 448 L799 429 H851 L874 448 Z M844 430 V383 H848 V430 Z");
  dot("#ff835a", 846, 382, 5);
  ctx.fillStyle = amber;
  for (let i = 0; i < 4; i++) ctx.fillRect(790 + i * 17, 459, 11, 12);
  shape(ink, "M0 557 L196 603 L376 579 L480 548 L590 528 L652 502 L702 489 L828 483 L900 447 L960 430 V660 H0Z");
  for (let i = 0; i < 155; i++) {
    const x = random() * 960, h = 12 + random() * 62;
    const y = x < 180 ? 566 + x / 4 : 642 - x / 5;
    if (x > 640 && x < 878) continue;
    shape(ink, `M${x} ${y - h} l${h / 4} ${h + 14} h${-h / 2} Z`);
  }

  // Sparse two-tone speckle suggests tooth in the printed paper.
  for (const color of ["#fff4c832", "#170f3d28"]) {
    ctx.fillStyle = color;
    for (let i = 0; i < 18000; i++) ctx.fillRect(Math.floor(random() * 960), Math.floor(random() * 660), 2, 2);
  }
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw Error(tr("无法生成示例封面", "Could not create the example cover"));
  return new Uint8Array(await blob.arrayBuffer());
}
