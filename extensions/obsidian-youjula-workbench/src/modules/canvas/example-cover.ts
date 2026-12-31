import type { ExampleKey } from "../../core/domain.ts";
import { tr } from "../../shared/index.ts";
import { renderLunarCover } from "./lunar-cover.ts";

type Ink = string | CanvasGradient;

// All marks are local geometry. Seeded texture keeps repeated imports byte-stable.
function palette(c: CanvasRenderingContext2D) {
  let seed = 0x554a4c41;
  const rand = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  const fill = (ink: Ink, path: string) => {
    c.fillStyle = ink;
    c.fill(new Path2D(path));
  };
  const line = (ink: Ink, width: number, path: string) => {
    c.strokeStyle = ink;
    c.lineWidth = width;
    c.stroke(new Path2D(path));
  };
  const box = (ink: Ink, x: number, y: number, w: number, h: number, r = 0) => {
    c.fillStyle = ink;
    if (!r) return c.fillRect(x, y, w, h);
    c.beginPath();
    c.roundRect(x, y, w, h, r);
    c.fill();
  };
  const oval = (ink: Ink, x: number, y: number, rx: number, ry = rx, angle = 0) => {
    c.beginPath();
    c.ellipse(x, y, rx, ry, angle, 0, Math.PI * 2);
    c.fillStyle = ink;
    c.fill();
  };
  const ramp = (gradient: CanvasGradient, colors: string[]) => {
    colors.forEach((color, i) => gradient.addColorStop(i / (colors.length - 1), color));
    return gradient;
  };
  const sky = (height: number, ...colors: string[]) =>
    box(ramp(c.createLinearGradient(0, 0, 0, height), colors), 0, 0, 960, 660);
  const glow = (x: number, y: number, r: number, color: string) =>
    oval(ramp(c.createRadialGradient(x, y, 0, x, y, r), [color, color.slice(0, 7) + "00"]), x, y, r);
  c.lineJoin = "round";
  c.lineCap = "round";
  return { c, rand, fill, line, box, oval, ramp, sky, glow };
}

type Print = ReturnType<typeof palette>;

function launch({ c, fill, line, oval, box, ramp, glow }: Print) {
  const blue = "#1842dc", mint = "#51ffca", ink = "#05297e", ice = "#f4ffff";
  box(ramp(c.createLinearGradient(0, 660, 960, 0), ["#071461", "#1555e8", "#27cfe3"]), 0, 0, 960, 660);
  glow(128, 148, 352, "#48ddff83");
  c.save();
  c.transform(1, -.235, .405, .89, 114, 213);
  for (let x = -480; x < 940; x += 56) box("#dbffff28", x, -260, 1.4, 1060);
  for (let y = -224; y < 860; y += 56) box("#dbffff28", -480, y, 1500, 1.4);
  for (const [x, y] of [[-112, 168], [616, 0], [672, 112], [336, 504], [112, 448], [-56, 336]]) {
    box(mint, x - 6, y - 1, 12, 2);
    box(mint, x - 1, y - 6, 2, 12);
  }
  // Separated acrylic plates share the same tilted projection.
  for (const [i, color] of ["#031c7688", "#7ae9ffbb", "#0d41c2", "#44dcff", "#1238a2", "#b8eaff", ice].entries()) {
    const y = [112, 94, 91, 57, 54, 13, 0][i];
    box(color, -.43 * y, y, 574, 352, 24);
  }
  for (const [i, color] of ["#3369fa", "#44cfce", "#adc9fa"].entries()) oval(color, 30 + 17 * i, 24, 5);
  box("#ddebf9", 0, 48, 574, 2);
  box("#d5eafa", 218, 18, 136, 12, 6);
  box(blue, 20, 68, 342, 264, 16);
  box("#a0ebff", 43, 91, 88, 9, 4);
  box(ice, 43, 115, 127, 21, 5);
  for (let i = 0; i < 4; i++) box("#aecfff55", 44, 170 + i * 40, 293, 1.5);
  const trace = "M43 265 L100 218 L148 240 L220 171 L274 193 L336 119";
  fill(ramp(c.createLinearGradient(0, 132, 0, 300), ["#35f3daaa", "#35f3da00"]), trace + " V303 H43Z");
  line(mint, 9, trace);
  oval(ice, 220, 171, 12);
  oval(ice, 336, 119, 12);
  for (const [i, h] of [25, 46, 36, 68, 55, 89, 78].entries()) box(i === 5 ? "#00cca1" : "#94c7ff", 392 + 22 * i, 175 - h, 14, h, 5);
  for (let y = 213; y < 318; y += 40) {
    oval(blue, 404, y, 11);
    box("#bad8f4", 428, y - 6, 108, 12, 6);
  }
  c.restore();

  // An approval stamp and an outsized pointer stand above the interface.
  oval("#05288755", 210, 170, 86);
  oval(ink, 210, 153, 83);
  oval(mint, 210, 142, 83);
  line(ink, 20, "M169 143 L198 171 L251 114");
  const cursor = "M616 339 L817 439 L731 457 L706 545 Z";
  c.save();
  c.translate(2, 17);
  fill("#01167477", cursor);
  c.restore();
  fill(ice, cursor);
  line(ink, 10, cursor);
  line(mint, 9, "M608 289 L604 245 M649 307 L680 274 M571 337 L526 331");
}

function studio({ c, fill, line, oval, box }: Print) {
  const cream = "#fff4d2", ink = "#08383d", sea = "#196e73", red = "#ff4828", yellow = "#ffbe42";
  box("#ffd385", 0, 0, 960, 660);
  oval(red, 700, 243, 175);
  fill(cream, "M376 159 H650 Q629 150 580 151 Q533 120 500 149 Z M755 104 Q782 97 806 98 Q844 76 865 96 L960 104 Z");
  line(ink, 6, "M624 188 Q651 184 667 205 Q673 179 700 172 M717 218 Q736 211 748 226 Q751 207 773 202");
  box(sea, 0, 272, 960, 388);
  fill(yellow, "M536 272 H865 L779 280 L812 286 L589 291 L652 282 Z M618 300 H797 L750 309 L791 317 L652 321 L681 312 Z");
  fill(ink, "M0 159 L85 182 L123 242 L192 258 L233 307 H0Z M960 221 L899 238 L864 285 L802 306 L764 332 H960Z");
  for (let i = 0; i < 5; i++) {
    const y = i * 32;
    c.save();
    c.translate(0, y);
    fill(cream, "M0 341 Q105 303 228 354 Q86 323 0 353 Z M502 362 Q609 315 708 353 T962 342 V357 Q821 403 711 365 T502 362");
    c.restore();
  }
  fill(yellow, "M0 410 L960 475 V660 H0Z");
  fill("#f69536", "M0 410 L618 454 L0 645Z");
  oval(ink, 490, 577, 366, 33);
  // Folded gusset, crimped seam and custom-cut COAST lettering.
  c.save();
  c.translate(210, 67);
  c.rotate(-.075);
  fill(ink, "M0 0 H302 L346 79 L376 485 L310 534 H-33 L-10 56Z");
  fill("#ff9840", "M301 10 L337 80 L368 482 L307 523Z");
  fill(red, "M305 46 L331 138 L320 458 L365 481 L306 522Z");
  fill(cream, "M6 6 H295 L301 59 L304 527 H-25 L-4 55Z");
  box(ink, 2, 41, 298, 6);
  for (let x = 12; x < 289; x += 9) box("#e0a863", x, 13, 3, 20);
  fill(ink, "M68 109 L50 114 Q48 100 42 100 Q33 100 33 126 Q33 153 43 153 Q50 153 52 137 L69 142 Q64 170 42 170 Q13 170 13 126 Q13 83 43 83 Q64 83 68 109Z");
  oval(ink, 100, 126, 28, 44);
  oval(cream, 100, 126, 8, 26);
  fill(ink, "M127 168 L146 85 H168 L186 168 H165 L163 154 H148 L146 168Z M235 85 H286 V104 H270 V168 H250 V104 H235Z");
  fill(cream, "M150 138 L155 108 L160 138Z");
  fill(ink, "M232 104 L217 111 C212 94 198 101 205 111 C212 122 238 126 233 150 C229 177 190 177 185 147 L201 141 C206 159 223 153 211 141 C201 131 182 128 187 102 C191 77 228 76 232 104Z");
  oval(red, 142, 328, 123);
  c.beginPath();
  c.clip(new Path2D("M6 6 H295 L301 59 L304 527 H-25 L-4 55Z"));
  fill(ink, "M-23 323 Q69 263 142 326 T321 318 V550 H-33Z");
  for (let i = 0; i < 4; i++) {
    fill(i % 2 === 0 ? sea : cream, "M-23 357 Q69 297 142 360 T321 352 V550 H-33Z");
    c.translate(0, 43);
  }
  c.restore();

  // Companion cup with a broad glaze highlight and a stylized latte rosette.
  line(ink, 44, "M743 443 C916 371 890 548 743 539");
  line(red, 30, "M743 443 C916 371 890 548 743 539");
  fill(ink, "M491 404 Q482 622 639 610 Q789 614 783 404Z");
  fill(red, "M499 406 Q490 606 639 603 Q772 607 775 406Z");
  oval(cream, 637, 403, 142, 58);
  oval(ink, 637, 412, 126, 41);
  for (let i = 0; i < 3; i++) {
    oval(cream, 603 + i * 6, 398 + i * 13, 34 - 5 * i, 7, .22);
    oval(cream, 671 - i * 6, 398 + i * 13, 34 - 5 * i, 7, -.22);
  }
  line(cream, 5, "M637 396 V438");
  line(cream, 10, "M537 473 Q543 517 576 541");
  fill(cream, "M610 531 H682 L664 546 H628 Z M642 525 H614 L642 474 Z M649 526 V490 L672 526 Z");
}

function night({ c, rand, fill, line, oval, box, ramp, sky, glow }: Print) {
  const ink = "#090f2b", gold = "#ffca67", white = "#fff5cb";
  sky(450, "#080f32", "#21367b", "#805590", "#feb176");
  for (let i = 0; i < 200; i++) oval("#c4edffaf", rand() * 960, rand() * 253, rand() * 1.7);
  glow(699, 82, 84, "#cff7ff4d");
  oval("#e6f5ff", 699, 82, 26);
  // The city is three planes of glass towers, roofs and lit windows.
  for (let layer = 0; layer < 3; layer++) {
    for (let x = -12; x < 960;) {
      const w = 25 + rand() * (45 + layer * 10);
      const y = 157 + rand() * 176 + layer * 50 - Math.abs(510 - x) * .12;
      const color = ["#584781", "#253973", "#122454"][layer];
      box(color, x, y, w + 1, 460 - y);
      box(color, x + 7, y - 13, w * .5, 14);
      box("#050e2940", x + .72 * w, y, w * .28, 457 - y);
      if (rand() < .25) {
        box(color, x + 8, y - 51, 3, 42);
        oval("#ff6c5b", x + 9, y - 51, 3);
      }
      for (let row = y + 8; row < 443; row += 15) {
        const lights = rand() < .4 ? "#ffce8eb0" : "#56d4ff94";
        for (let col = x + 6; col < x + w - 8; col += 11) {
          if (rand() < .37) box(lights, col, row, 6, 8);
        }
      }
      x += w;
    }
  }
  box(ink, 0, 435, 960, 225);
  fill("#243673", "M0 508 L584 435 H665 L960 588 V660 H0Z");
  fill("#345191", "M0 646 L581 436 L0 509Z");
  // Receding road markings and light trails.
  fill("#a8a2c8", "M37 660 L189 580 H213 L82 660Z M285 539 L355 506 H367 L306 539Z M425 478 L477 457 H482 L434 478Z");
  line("#f3656b", 5, "M961 604 Q913 560 770 512 T640 440");
  line("#ffaba2", 2, "M961 629 Q901 561 760 520 T630 440");
  line("#9cf6ff", 7, "M-2 573 Q202 503 430 474 T593 436");
  fill(ink, "M0 660 Q280 573 537 441 H595 L187 660Z");
  for (const s of [.14, .22, .35, .59, 1]) {
    c.save();
    c.translate(598 - s * 406, 420 + s * 183);
    c.scale(s, s);
    const light = ramp(c.createLinearGradient(0, -441, 0, 0), ["#ffcb60ed", "#ffa34280", "#ffb63a40"]);
    fill(light, "M109 -441 L171 -441 L355 -10 Q152 50 -69 -13 Z");
    oval("#f6a53543", 136, -12, 215, 32);
    oval("#ffcb6c59", 136, -13, 147, 17);
    line(ink, 16, "M0 0 V-386 Q0 -466 70 -466 H149");
    line(gold, 3, "M10 -40 V-390 Q10 -455 74 -455 H120");
    fill(ink, "M-22 5 L-17 -75 H17 L24 5Z M83 -448 Q98 -484 144 -483 Q181 -484 200 -448 Z");
    oval(white, 142, -446, 44, 7);
    glow(142, -443, 117, "#ffc445be");
    glow(142, -439, 48, "#ffecb8e8");
    c.restore();
  }
  // A dark pedestrian against the amber pool gives the street its scale.
  oval(ink, 351, 481, 13);
  fill(ink, "M342 494 Q361 490 364 507 L367 538 L389 579 L375 580 L350 546 L336 587 H321 L337 533 L336 513 L319 534 L314 529Z");
  fill("#1a2143bb", "M322 586 L375 578 H390 L291 660 H211Z");
  line(gold, 3, "M341 502 L336 513 L319 534");
}

function kyoto({ c, fill, line, box, oval, sky, rand }: Print) {
  const dark = "#24283c", red = "#ec3620", shadow = "#992031", apricot = "#ffc271";
  sky(367, "#65c4c8", "#f8e9c9", "#ffbc87");
  oval("#ff6139", 552, 254, 89);
  fill("#fff6d8cb", "M116 254 L323 245 L391 251 L522 257 Z M563 221 L707 205 L804 215 L926 218 Z M415 192 L513 185 L622 191 Z");
  fill("#ce9180", "M0 265 L221 340 L357 301 L411 324 L475 310 L524 321 L665 264 L760 294 L960 222 V500 H0Z");
  fill("#826583", "M0 339 L179 334 L269 361 L373 325 L438 359 L681 317 L783 344 L960 282 V460 H0Z");
  fill("#3e5a6c", "M0 263 Q216 302 338 403 L513 368 L633 377 Q836 285 960 329 V502 H0Z");
  // Five receding tile roofs with flared eaves.
  box(dark, 860, 146, 4, 139);
  for (let i = 0; i < 5; i++) {
    c.save();
    c.translate(862, 208 + i * 34);
    c.scale(.67 + i * .087, 1);
    box("#6f3541", -35, 0, 70, 37);
    for (let x = -25; x <= 25; x += 16) box(apricot, x, 8, 6, 18);
    fill(dark, "M-76 -10 Q-49 -1 0 -35 Q49 -1 76 -10 L61 3 H-61Z");
    c.restore();
  }
  for (let i = 0; i < 170; i++) {
    const x = rand() * 960;
    const y = 448 - Math.abs(490 - x) * .18 + rand() * 40;
    const h = 30 + rand() * 85;
    fill(dark, "M" + x + " " + (y - h) + " l" + h / 4 + " " + h + " v135 h" + (-h / 2) + " v-135Z");
  }
  box(dark, 0, 438, 960, 222);
  fill("#d37c60", "M402 451 H570 L728 660 H243Z");
  for (let i = 0; i < 10; i++) {
    const y = 453 + i * 5 + i * i * 2;
    box("#59334a", 399 - (y - 451) * .76, y, 174 + (y - 451) * 1.52, 4 + i * 1.8);
  }
  // Vermilion torii, its upper beam capped with dark bark.
  for (const x of [266, 692]) {
    c.save();
    c.translate(x, 128);
    c.rotate(x < 480 ? .042 : -.042);
    box(shadow, -37, 0, 74, 471);
    box(red, -25, 0, 45, 454);
    box("#ff7444", -21, 0, 7, 454);
    box(dark, -45, 370, 90, 114);
    box("#535068", -46, 371, 92, 8);
    box("#121d30", -66, 478, 132, 21);
    c.restore();
  }
  box(shadow, 150, 193, 660, 37);
  box(red, 151, 192, 658, 27);
  box("#ff8350", 151, 192, 658, 4);
  box(red, 456, 119, 48, 88);
  fill(shadow, "M123 94 Q480 152 837 94 L803 146 Q480 181 157 146 Z");
  fill(red, "M100 70 Q480 151 860 70 L823 127 Q480 167 137 127 Z");
  fill(dark, "M73 39 Q480 129 887 39 L850 97 Q480 170 110 97 Z");
  box(apricot, 451, 132, 58, 75, 3);
  box(dark, 456, 137, 48, 65);
  oval(apricot, 480, 168, 12);
  // Arching cherry branches, blossoms in clustered planes and loose petals.
  fill(dark, "M0 380 Q75 229 60 184 L47 129 L0 102 V64 L74 108 L125 71 L103 0 H126 L151 48 L266 0 H335 L176 66 L83 140 L110 197 L203 143 L94 240 L0 492 Z");
  line(dark, 10, "M960 60 L875 113 L810 116 M892 99 L835 174 L779 183");
  for (const [x, y, spread] of [[102, 42, 134], [30, 243, 83], [154, 165, 66], [288, 3, 104], [924, 39, 112], [860, 126, 70], [812, 174, 42]]) {
    for (let i = 0; i < 200; i++) {
      const angle = rand() * Math.PI * 2;
      const r = Math.sqrt(rand()) * spread;
      const color = ["#e44c64", "#ff95a0", "#ffc0bb", "#ffe8d1"][Math.floor((i / 200) * 4)];
      oval(color, x + r * Math.cos(angle), y + r * Math.sin(angle) * .59 - i * .08, rand() * 9 + 4, rand() * 7 + 3, angle);
    }
  }
  for (let i = 0; i < 68; i++) oval("#ffb7b3", rand() * 960, 174 + rand() * 494, 2 + rand() * 6, 2.7, rand() * 3);
}

export async function renderExampleCover(key: ExampleKey): Promise<Uint8Array> {
  if (key === "lunar-podcast") return renderLunarCover();
  const canvas = document.createElement("canvas");
  canvas.width = 960;
  canvas.height = 660;
  const context = canvas.getContext("2d", { alpha: false, willReadFrequently: true });
  if (!context) throw Error(tr("无法绘制示例封面", "Could not draw the example cover"));
  const print = palette(context);
  ({ "product-launch": launch, "design-studio": studio, research: night, travel: kyoto })[key](print);

  // Very light two-tone paper grain ties the four posters to the moon print.
  for (const ink of ["#fff3ba24", "#130a3426"]) {
    context.fillStyle = ink;
    for (let i = 0; i < 18000; i++) {
      context.fillRect(Math.floor(print.rand() * 960), Math.floor(print.rand() * 660), 2, 2);
    }
  }
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw Error(tr("无法生成示例封面", "Could not create the example cover"));
  return new Uint8Array(await blob.arrayBuffer());
}
