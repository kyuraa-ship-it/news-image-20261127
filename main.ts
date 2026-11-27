// The World in One Picture — Friday 27 November 2026
// A front-page newspaper image, drawn entirely in code.
// Node 22 standard library only. No network, no external assets,
// no dates or randomness: two runs produce byte-identical output.
import * as fs from "node:fs";
import * as path from "node:path";
import * as zlib from "node:zlib";

// ---------- CRC32 + minimal PNG encoder (RGBA, filter 0) ----------
const CRC_TABLE: number[] = (() => {
  const t: number[] = [];
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t.push(c >>> 0);
  }
  return t;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function encodePNG(w: number, h: number, rgba: Buffer): Buffer {
  const raw = Buffer.alloc(h * (1 + w * 4));
  for (let y = 0; y < h; y++) {
    raw[y * (1 + w * 4)] = 0;
    rgba.copy(raw, y * (1 + w * 4) + 1, y * w * 4, (y + 1) * w * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

// ---------- Canvas ----------
type RGB = [number, number, number];

class Canvas {
  readonly w: number;
  readonly h: number;
  readonly px: Buffer;
  constructor(w: number, h: number, bg: RGB) {
    this.w = w;
    this.h = h;
    this.px = Buffer.alloc(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      this.px[i * 4] = bg[0];
      this.px[i * 4 + 1] = bg[1];
      this.px[i * 4 + 2] = bg[2];
      this.px[i * 4 + 3] = 255;
    }
  }
  set(x: number, y: number, c: RGB): void {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    const i = (y * this.w + x) * 4;
    this.px[i] = c[0];
    this.px[i + 1] = c[1];
    this.px[i + 2] = c[2];
    this.px[i + 3] = 255;
  }
  rect(x: number, y: number, w: number, h: number, c: RGB): void {
    for (let yy = y; yy < y + h; yy++)
      for (let xx = x; xx < x + w; xx++) this.set(xx, yy, c);
  }
  hline(x: number, y: number, len: number, c: RGB, th = 1): void {
    for (let t = 0; t < th; t++) for (let xx = x; xx < x + len; xx++) this.set(xx, y + t, c);
  }
  vline(x: number, y: number, len: number, c: RGB, th = 1): void {
    for (let t = 0; t < th; t++) for (let yy = y; yy < y + len; yy++) this.set(x + t, yy, c);
  }
  line(x0: number, y0: number, x1: number, y1: number, c: RGB): void {
    const dx = Math.abs(x1 - x0);
    const dy = -Math.abs(y1 - y0);
    const sx = x0 < x1 ? 1 : -1;
    const sy = y0 < y1 ? 1 : -1;
    let err = dx + dy;
    let x = x0;
    let y = y0;
    for (;;) {
      this.set(x, y, c);
      if (x === x1 && y === y1) break;
      const e2 = 2 * err;
      if (e2 >= dy) {
        err += dy;
        x += sx;
      }
      if (e2 <= dx) {
        err += dx;
        y += sy;
      }
    }
  }
  circle(cx: number, cy: number, r: number, c: RGB): void {
    for (let dy = -r; dy <= r; dy++) {
      const dx = Math.floor(Math.sqrt(r * r - dy * dy));
      for (let xx = cx - dx; xx <= cx + dx; xx++) this.set(xx, cy + dy, c);
    }
  }
  // Filled triangle (scanline fill).
  tri(x0: number, y0: number, x1: number, y1: number, x2: number, y2: number, c: RGB): void {
    const minY = Math.min(y0, y1, y2);
    const maxY = Math.max(y0, y1, y2);
    for (let y = minY; y <= maxY; y++) {
      const xs: number[] = [];
      const edges: Array<[number, number, number, number]> = [
        [x0, y0, x1, y1],
        [x1, y1, x2, y2],
        [x2, y2, x0, y0],
      ];
      for (const [ax, ay, bx, by] of edges) {
        if ((ay <= y && by > y) || (by <= y && ay > y)) {
          xs.push(Math.round(ax + ((y - ay) * (bx - ax)) / (by - ay)));
        }
      }
      if (xs.length >= 2) {
        const lo = Math.min(...xs);
        const hi = Math.max(...xs);
        for (let x = lo; x <= hi; x++) this.set(x, y, c);
      }
    }
  }
}

// ---------- 5x7 bitmap font (rows as 5-bit masks) ----------
const FONT: Record<string, number[]> = {
  A: [0x0e, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  B: [0x1e, 0x11, 0x11, 0x1e, 0x11, 0x11, 0x1e],
  C: [0x0e, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0e],
  D: [0x1e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x1e],
  E: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x1f],
  F: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x10],
  G: [0x0e, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0f],
  H: [0x11, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  I: [0x0e, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0e],
  J: [0x07, 0x02, 0x02, 0x02, 0x02, 0x12, 0x0c],
  K: [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11],
  L: [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1f],
  M: [0x11, 0x1b, 0x15, 0x15, 0x11, 0x11, 0x11],
  N: [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
  O: [0x0e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  P: [0x1e, 0x11, 0x11, 0x1e, 0x10, 0x10, 0x10],
  Q: [0x0e, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0d],
  R: [0x1e, 0x11, 0x11, 0x1e, 0x14, 0x12, 0x11],
  S: [0x0f, 0x10, 0x10, 0x0e, 0x01, 0x01, 0x1e],
  T: [0x1f, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
  U: [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  V: [0x11, 0x11, 0x11, 0x11, 0x11, 0x0a, 0x04],
  W: [0x11, 0x11, 0x11, 0x15, 0x15, 0x15, 0x0a],
  X: [0x11, 0x11, 0x0a, 0x04, 0x0a, 0x11, 0x11],
  Y: [0x11, 0x11, 0x0a, 0x04, 0x04, 0x04, 0x04],
  Z: [0x1f, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1f],
  a: [0x00, 0x00, 0x0e, 0x01, 0x0f, 0x11, 0x0f],
  b: [0x10, 0x10, 0x1e, 0x11, 0x11, 0x11, 0x1e],
  c: [0x00, 0x00, 0x0e, 0x10, 0x10, 0x11, 0x0e],
  d: [0x01, 0x01, 0x0f, 0x11, 0x11, 0x11, 0x0f],
  e: [0x00, 0x00, 0x0e, 0x11, 0x1f, 0x10, 0x0e],
  f: [0x06, 0x09, 0x08, 0x1e, 0x08, 0x08, 0x08],
  g: [0x00, 0x0f, 0x11, 0x11, 0x0f, 0x01, 0x0e],
  h: [0x10, 0x10, 0x1e, 0x11, 0x11, 0x11, 0x11],
  i: [0x04, 0x00, 0x0c, 0x04, 0x04, 0x04, 0x0e],
  j: [0x02, 0x00, 0x06, 0x02, 0x02, 0x12, 0x0c],
  k: [0x10, 0x10, 0x12, 0x14, 0x18, 0x14, 0x12],
  l: [0x0c, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0e],
  m: [0x00, 0x00, 0x1a, 0x15, 0x15, 0x15, 0x15],
  n: [0x00, 0x00, 0x1e, 0x11, 0x11, 0x11, 0x11],
  o: [0x00, 0x00, 0x0e, 0x11, 0x11, 0x11, 0x0e],
  p: [0x00, 0x00, 0x1e, 0x11, 0x1e, 0x10, 0x10],
  q: [0x00, 0x00, 0x0f, 0x11, 0x0f, 0x01, 0x01],
  r: [0x00, 0x00, 0x16, 0x19, 0x10, 0x10, 0x10],
  s: [0x00, 0x00, 0x0f, 0x10, 0x0e, 0x01, 0x1e],
  t: [0x08, 0x08, 0x1e, 0x08, 0x08, 0x08, 0x06],
  u: [0x00, 0x00, 0x11, 0x11, 0x11, 0x13, 0x0d],
  v: [0x00, 0x00, 0x11, 0x11, 0x11, 0x0a, 0x04],
  w: [0x00, 0x00, 0x11, 0x15, 0x15, 0x15, 0x0a],
  x: [0x00, 0x00, 0x11, 0x0a, 0x04, 0x0a, 0x11],
  y: [0x00, 0x00, 0x11, 0x11, 0x0f, 0x01, 0x0e],
  z: [0x00, 0x00, 0x1f, 0x02, 0x04, 0x08, 0x1f],
  "0": [0x0e, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0e],
  "1": [0x04, 0x0c, 0x04, 0x04, 0x04, 0x04, 0x0e],
  "2": [0x0e, 0x11, 0x01, 0x06, 0x08, 0x10, 0x1f],
  "3": [0x1f, 0x02, 0x04, 0x02, 0x01, 0x11, 0x0e],
  "4": [0x02, 0x06, 0x0a, 0x12, 0x1f, 0x02, 0x02],
  "5": [0x1f, 0x10, 0x1e, 0x01, 0x01, 0x11, 0x0e],
  "6": [0x06, 0x08, 0x10, 0x1e, 0x11, 0x11, 0x0e],
  "7": [0x1f, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
  "8": [0x0e, 0x11, 0x11, 0x0e, 0x11, 0x11, 0x0e],
  "9": [0x0e, 0x11, 0x11, 0x0f, 0x01, 0x02, 0x0c],
  " ": [0, 0, 0, 0, 0, 0, 0],
  ".": [0, 0, 0, 0, 0, 0x0c, 0x0c],
  ",": [0, 0, 0, 0, 0x0c, 0x04, 0x08],
  ":": [0, 0x0c, 0x0c, 0, 0x0c, 0x0c, 0],
  ";": [0, 0x0c, 0x0c, 0, 0x0c, 0x04, 0x08],
  "'": [0x04, 0x04, 0x08, 0, 0, 0, 0],
  "!": [0x04, 0x04, 0x04, 0x04, 0x04, 0, 0x04],
  "?": [0x0e, 0x11, 0x01, 0x06, 0x04, 0, 0x04],
  "-": [0, 0, 0, 0x0e, 0, 0, 0],
  "—": [0, 0, 0, 0x1f, 0, 0, 0],
  "(": [0x02, 0x04, 0x08, 0x08, 0x08, 0x04, 0x02],
  ")": [0x08, 0x04, 0x02, 0x02, 0x02, 0x04, 0x08],
  "/": [0x01, 0x02, 0x02, 0x04, 0x08, 0x08, 0x10],
  "&": [0x0c, 0x12, 0x14, 0x08, 0x15, 0x12, 0x0d],
  "%": [0x19, 0x1a, 0x02, 0x04, 0x08, 0x0b, 0x13],
  $: [0x04, 0x0f, 0x14, 0x0e, 0x05, 0x1e, 0x04],
  "+": [0, 0x04, 0x04, 0x0e, 0x04, 0x04, 0],
  "=": [0, 0, 0x1f, 0, 0x1f, 0, 0],
  "•": [0, 0x04, 0x0e, 0x0e, 0x0e, 0x04, 0],
  '"': [0x0a, 0x0a, 0x0a, 0, 0, 0, 0],
};

// Advance per character is 6 units; glyphs are 5 units wide.
function textWidth(s: string, scale: number): number {
  if (s.length === 0) return 0;
  return s.length * 6 * scale - scale;
}

function drawText(cv: Canvas, s: string, x: number, y: number, scale: number, c: RGB): void {
  let cx = x;
  for (const ch of s) {
    const g = FONT[ch] ?? FONT["?"];
    for (let row = 0; row < 7; row++) {
      const bits = g[row];
      for (let col = 0; col < 5; col++) {
        if (bits & (1 << (4 - col))) {
          cv.rect(cx + col * scale, y + row * scale, scale, scale, c);
        }
      }
    }
    cx += 6 * scale;
  }
}

function drawTextCentered(cv: Canvas, s: string, cx: number, y: number, scale: number, c: RGB): void {
  drawText(cv, s, cx - Math.floor(textWidth(s, scale) / 2), y, scale, c);
}

// Greedy word wrap to a pixel width.
function wrapText(s: string, maxW: number, scale: number): string[] {
  const words = s.split(" ");
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    const trial = cur === "" ? w : cur + " " + w;
    if (textWidth(trial, scale) <= maxW) {
      cur = trial;
    } else {
      if (cur !== "") lines.push(cur);
      cur = w;
    }
  }
  if (cur !== "") lines.push(cur);
  return lines;
}

// ---------- Front page ----------
// Verified Friday 27 November 2026 news (Reuters):
//  - Brent $96.19, up 3.9% on the week, as attacks on tankers in the
//    Strait of Hormuz and on Saudi energy plants threaten oil exports;
//    Iran keeps striking ships in the strait, Houthis hit Saudi sites.
//  - New Zealand: final count gives Luxon's coalition 65 of 130 seats,
//    one short of a majority; Labour 36, Opportunity Party 7.
//  - Dollar index 103.8, near a 22-month peak; gold +1.6% to $3,623/oz,
//    rebounding from a one-year low.
//  - North Korea's Kim vows to expand the nuclear arsenal / more warheads.
//  - Australia sanctions two people over Iran-linked antisemitic attacks.
//  - Also today: Philippines record $6.9bn trade gap; UK car output +4.8%;
//    New Zealand 131-4 at tea v India; Serbia sets a 27 December vote;
//    Cairo tanker fire kills 30+.
const PAPER: RGB = [247, 242, 231];
const INK: RGB = [20, 26, 46];
const RED: RGB = [179, 38, 30];
const AMBER: RGB = [232, 163, 61];
const NAVY: RGB = [29, 58, 95];
const SEA2: RGB = [46, 90, 136];
const SKY: RGB = [220, 231, 238];
const CREAM: RGB = [245, 239, 224];
const SMOKE: RGB = [107, 114, 128];
const RUST: RGB = [122, 46, 34];
const WHITE: RGB = [245, 245, 242];

function drawLeadImage(cv: Canvas, x: number, y: number, w: number, h: number): void {
  const seaTop = y + 120;
  cv.rect(x, y, w, seaTop - y, SKY);
  cv.rect(x, seaTop, w, y + h - seaTop, NAVY);
  // Sun + halo.
  cv.circle(x + 840, y + 58, 40, [240, 200, 120]);
  cv.circle(x + 840, y + 58, 31, AMBER);
  // Clouds.
  cv.rect(x + 80, y + 38, 90, 14, WHITE);
  cv.rect(x + 110, y + 56, 60, 10, WHITE);
  cv.rect(x + 660, y + 28, 110, 12, WHITE);
  // Sea bands.
  for (let yy = seaTop + 18; yy < y + h - 6; yy += 30) {
    cv.rect(x, yy, w, 6, SEA2);
  }
  // Smoke from the funnel.
  cv.circle(x + 575, y + 86, 14, SMOKE);
  cv.circle(x + 560, y + 64, 18, SMOKE);
  cv.circle(x + 542, y + 40, 22, SMOKE);
  cv.circle(x + 520, y + 20, 16, SMOKE);
  // Tanker: hull, bow, deckhouse, funnel, mast.
  cv.rect(x + 140, y + 166, 520, 42, RUST);
  cv.tri(x + 660, y + 166, x + 720, y + 166, x + 660, y + 208, RUST);
  cv.rect(x + 520, y + 130, 90, 36, WHITE);
  cv.rect(x + 528, y + 140, 14, 10, INK);
  cv.rect(x + 550, y + 140, 14, 10, INK);
  cv.rect(x + 572, y + 140, 14, 10, INK);
  cv.rect(x + 560, y + 100, 30, 30, RED);
  cv.rect(x + 560, y + 100, 30, 8, INK);
  cv.vline(x + 200, y + 134, 34, INK, 3);
  cv.line(x + 200, y + 134, x + 224, y + 146, RED);
  // Wake.
  cv.hline(x + 130, y + 212, 44, WHITE, 3);
  cv.hline(x + 690, y + 214, 52, WHITE, 3);
  cv.hline(x + 260, y + 218, 30, WHITE, 2);
  // Price tag.
  cv.rect(x + 16, y + 16, 268, 44, INK);
  drawTextCentered(cv, "BRENT $96.19", x + 16 + 134, y + 27, 3, CREAM);
  // Caption strip.
  cv.rect(x, y + h - 28, w, 28, INK);
  drawTextCentered(
    cv,
    "A tanker crosses the Strait of Hormuz, the world's busiest oil chokepoint.",
    x + Math.floor(w / 2),
    y + h - 21,
    2,
    CREAM,
  );
  // Border.
  cv.rect(x, y, w, 2, INK);
  cv.rect(x, y + h - 2, w, 2, INK);
  cv.rect(x, y, 2, h, INK);
  cv.rect(x + w - 2, y, 2, h, INK);
}

function drawStory(cv: Canvas, x: number, w: number, head: string[], body: string, y: number): number {
  let yy = y;
  for (const line of head) {
    drawText(cv, line, x, yy, 3, INK);
    yy += 26;
  }
  const lines = wrapText(body, w, 2);
  yy += 6;
  for (const line of lines) {
    drawText(cv, line, x, yy, 2, INK);
    yy += 18;
  }
  return yy;
}

function main(): void {
  const cv = new Canvas(1024, 1024, PAPER);

  // Masthead.
  drawTextCentered(cv, "THE WORLD", 512, 16, 8, INK);
  drawTextCentered(cv, "FRIDAY, 27 NOVEMBER 2026", 512, 84, 2, INK);
  cv.hline(40, 108, 944, INK, 3);
  cv.hline(40, 114, 944, INK, 1);

  // Kicker + lead headline.
  drawTextCentered(cv, "MIDDLE EAST • ENERGY", 512, 128, 2, RED);
  drawTextCentered(cv, "OIL NEARS A MONTH HIGH", 512, 154, 4, INK);
  drawTextCentered(cv, "AS HORMUZ ATTACKS", 512, 188, 4, INK);
  drawTextCentered(cv, "THREATEN SUPPLY", 512, 222, 4, INK);

  // Lead image.
  drawLeadImage(cv, 40, 262, 944, 262);

  // Standfirst.
  const deck = wrapText(
    "Brent crude held near its high for the month on Friday as attacks on tankers in the Strait of Hormuz and on Saudi energy plants raised fears over oil exports. Iran kept striking ships in the strait, and Houthi forces hit Saudi sites.",
    944,
    2,
  );
  let yy = 540;
  for (const line of deck) {
    drawText(cv, line, 40, yy, 2, INK);
    yy += 18;
  }

  // Secondary stories, row 1.
  cv.hline(40, 624, 944, INK, 2);
  drawStory(
    cv,
    40,
    452,
    ["NEW ZEALAND COALITION", "ONE SEAT SHORT"],
    "The final count gives Prime Minister Christopher Luxon's centre-right coalition 65 of 130 seats. It needs the Opportunity Party's seven to stay in power.",
    640,
  );
  drawStory(
    cv,
    532,
    452,
    ["DOLLAR NEAR 22-MONTH", "PEAK; GOLD REBOUNDS"],
    "The dollar index held at 103.8 in holiday-thinned trade while gold climbed 1.6% to $3,623 an ounce, rebounding from a one-year low.",
    640,
  );
  cv.vline(510, 640, 132, INK, 1);

  // Secondary stories, row 2.
  cv.hline(40, 786, 944, INK, 1);
  drawStory(
    cv,
    40,
    452,
    ["KIM VOWS MORE WARHEADS"],
    "North Korea's leader pledges to expand the nuclear arsenal after outreach from President Trump.",
    800,
  );
  drawStory(
    cv,
    532,
    452,
    ["AUSTRALIA SANCTIONS TWO"],
    "Canberra blames Iran's Revolutionary Guard for antisemitic attacks in Australia.",
    800,
  );

  // Also today.
  cv.rect(40, 894, 944, 78, INK);
  drawText(cv, "ALSO TODAY", 56, 906, 2, AMBER);
  const also = wrapText(
    "Philippines: record $6.9bn trade gap • UK car output +4.8% • NZ 131-4 at tea v India • Serbia sets 27 Dec vote • Cairo fire kills 30+",
    912,
    2,
  );
  yy = 928;
  for (const line of also) {
    drawText(cv, line, 56, yy, 2, CREAM);
    yy += 18;
  }

  // Footer.
  drawTextCentered(cv, "THE WORLD IN ONE PICTURE — FRIDAY 27 NOVEMBER 2026", 512, 986, 2, INK);

  const outDir = process.env.MAKEFUN_OUTPUT_DIR || "/output";
  fs.mkdirSync(outDir, { recursive: true });
  const png = encodePNG(1024, 1024, cv.px);
  fs.writeFileSync(path.join(outDir, "entry.png"), png);
}

main();
