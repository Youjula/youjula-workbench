import { renderExampleCover } from "../src/modules/canvas/example-cover.ts";
import { createDetachedElement } from "../src/shared/index.ts";

export type LinkArt = "travel" | "phases" | "design-studio";

const palettes = [
  ["#13315f", "#77b8d8", "#ffdfac", "#f7a076", "#234674"],
  ["#2c2564", "#ab7dc4", "#ffe4be", "#e2858f", "#412860"],
  ["#064653", "#519e92", "#fff4b6", "#ee9161", "#144448"],
  ["#513153", "#eb8070", "#ffda9b", "#e8634a", "#602c50"],
];

// Four small prints of a waxing Moon, or a wide landscape keyed only by the domain.
// The URL itself is never sent to an image provider or drawn into the attachment.
async function landscape(seed: number, phase?: number) {
  const canvas = createDetachedElement(window.document, "canvas");
  const lunar = phase !== undefined;
  const w = canvas.width = lunar ? 400 : 720;
  const h = canvas.height = lunar ? 368 : 320;
  const c = canvas.getContext("2d", { alpha: false });
  if (!c) throw Error("Canvas unavailable");
  const [sky, middle, horizon, valley, ink] = palettes[seed % palettes.length];
  const grad = c.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, lunar ? "#070d31" : sky);
  grad.addColorStop(.57, lunar ? sky : middle);
  grad.addColorStop(1, lunar ? middle : horizon);
  c.fillStyle = grad;
  c.fillRect(0, 0, w, h);

  let state = seed;
  const rand = () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296);
  const orb = (x: number, y: number, r: number, color: string) => {
    c.beginPath();
    c.arc(x, y, r, 0, Math.PI * 2);
    c.fillStyle = color;
    c.fill();
  };
  for (let i = 0; i < 130; i++) {
    orb(rand() * w, rand() * h * .68, rand() * 1.5, "#fffce0ac");
  }
  const x = lunar ? w / 2 : w * (.25 + rand() * .5);
  const y = lunar ? 160 : 146;
  if (lunar) {
    c.save();
    c.translate(x, y);
    orb(0, 0, 98, "#171e42");
    // A half ellipse is the projection of the terminator onto the disc.
    c.beginPath();
    c.arc(0, 0, 98, -Math.PI / 2, Math.PI / 2);
    const edge = [.65, 0, -.55, -1][phase];
    c.ellipse(0, 0, Math.abs(edge) * 98, 98, 0, Math.PI / 2, -Math.PI / 2, edge > 0);
    c.fillStyle = horizon;
    c.fill();
    c.clip();
    for (let i = 0; i < 100; i++) {
      orb(rand() * 196 - 98, rand() * 196 - 98, rand() ** 3 * 16, "#61334d1c");
    }
    c.restore();
  } else {
    orb(x, y, 97, "#fff6bf26");
    orb(x, y, 83, "#fff6bf38");
    orb(x, y, 68, "#fff4bb");
  }
  [horizon, valley, ink].forEach((color, layer) => {
    c.fillStyle = color;
    c.beginPath();
    c.moveTo(0, h);
    const offset = rand() * Math.PI * 2;
    for (let i = 0; i <= w; i += 4) {
      const line = h * (lunar ? .75 : .6) + layer * 37;
      const ridge = Math.sin(offset + i / 70) * 25 + Math.cos(i / 30) * 8;
      c.lineTo(i, line + ridge + rand() * 3);
    }
    c.lineTo(w, h);
    c.fill();
  });
  for (let i = 0; i < 5400; i++) {
    c.fillStyle = i % 2 ? "#ffffff18" : "#21174816";
    c.fillRect(Math.floor(rand() * w), Math.floor(rand() * h), 1.5, 1.5);
  }
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw Error("Cover unavailable");
  return new Uint8Array(await blob.arrayBuffer());
}

export async function drawLinkCovers(art: LinkArt | undefined, hostname: string) {
  if (art === "phases") return Promise.all([0, 1, 2, 3].map(i => landscape(i, i)));
  if (art) return [await renderExampleCover(art)];
  let seed = 0;
  for (const char of hostname) seed = (Math.imul(seed, 31) + char.charCodeAt(0)) >>> 0;
  return [await landscape(seed)];
}
