// Report PDFs. The Super Admin uploads a one-page PDF (the "format"): borders, background, a box with the word
// "Image" where a photo goes, and the words "Jamiat" / "Jamaat" where the names go. Each "Jamaat" word is one
// place for a Jamaat (3 rows = 3 Jamaats a page); the Image boxes and Jamiat words near it belong to it.
// Optional words: "Title" and "Date" (the report's heading, on every page, typed by Media) and
// "Description" (inside a box: each Jamaat's description, typed by Media, wrapped to fit the box) and
// "Category" (the category of the activity a photo was uploaded for: one Category word per Image box = each photo's
// own category, under / next to its photo; fewer = the categories of all the Jamaat's photos, e.g. "Tibb, Riyadah").
// "{{Description centered}}" = the same, with its lines centred in the box (else they start at the box's side).
// A PDF of more than one page: page 1 is the page that is repeated; each other page is the same design with fewer
// places (e.g. 3, 2 and 1 rows, and a closing line under the last one) and is used for the last page of a report
// when exactly that many places are left for it.
// Media types each of them in Lisan ud Dawat (Al-Kanz font, right to left) or English.
//
//   analyze(bytes)  -> where the places are (stored with the format)
//   buildReport()   -> the format repeated as many times as needed: the words are removed from the page and
//                      replaced by the names, each photo fills its box like a frame in Canva (the extra part cut
//                      off; where the photo sits and its zoom can be set when arranging), in the box's own shape
//                      (rounded corners too) and inside its border; the box as drawn (background, border) stays
//                      around / behind it. A Jamaat with fewer photos than boxes gets its photos centred (each with
//                      its box) and no empty box shows.
//   notFilledPdf()  -> a plain list of Jamaats that haven't filled the form
//
// The page is changed by editing its drawing commands (pdf-lib), so nothing else on it moves or changes.
const {
  PDFDocument, PDFName, PDFDict, PDFArray, PDFStream, PDFRawStream, PDFRef, PDFNumber,
  decodePDFRawStream, StandardFonts, rgb, degrees,
  pushGraphicsState, popGraphicsState, rectangle, clip, endPath, moveTo, lineTo, appendBezierCurve, closePath,
  PDFHexString, beginText, endText, setFillingColor, setFontAndSize, setTextMatrix, showText,
} = require("pdf-lib");
const fs = require("fs");
const path = require("path");
const fontkit = require("@pdf-lib/fontkit");

// Lisan ud Dawat (Arabic letters) is written in the font set on Report settings (services/reportSettings.js gives it
// here with setArabicFont); none set = the built-in Al-Kanz (the Arabic names were typed for it: e.g. "ثث" shows
// as "پ"). REPORT_ARABIC_FONT = another built-in .ttf. No font at all = English names only.
const ARABIC_FONT = process.env.REPORT_ARABIC_FONT || path.join(__dirname, "..", "..", "assets", "fonts", "Al-Kanz.ttf");
const BUILTIN_FONT_NAME = process.env.REPORT_ARABIC_FONT ? path.basename(ARABIC_FONT).replace(/\.[^.]+$/, "") : "Al-Kanz";
let measuring; // fonts for the Arrange photos preview (measuring only, nothing is saved); made again when the font changes
let builtin; // { bytes, kit, name } | null
let custom = null; // the font set on Report settings: { bytes, kit, name }
/**
 * The font with every letter at an even position in its file. Some fonts (Kanz al-Lulu) have letters at odd positions,
 * and the PDF library then cuts them wrongly when it puts only the used letters in a PDF: they print as blanks.
 * A font that is fine already (or has no TrueType letters) is returned as it is.
 */
function evenLetters(input) {
  const b = Buffer.from(input);
  const tables = [];
  for (let i = 0; i < b.readUInt16BE(4); i++) {
    const at = 12 + i * 16;
    tables.push({ tag: b.toString("latin1", at, at + 4), sum: b.readUInt32BE(at + 4), data: b.subarray(b.readUInt32BE(at + 8), b.readUInt32BE(at + 8) + b.readUInt32BE(at + 12)) });
  }
  const t = (tag) => tables.find((x) => x.tag === tag);
  const [head, loca, glyf] = [t("head"), t("loca"), t("glyf")];
  if (!head || !loca || !glyf || head.data.readInt16BE(50) !== 1) return b; // (short positions are always even)
  const pos = Array.from({ length: loca.data.length >> 2 }, (_, i) => loca.data.readUInt32BE(i * 4));
  if (pos.every((p) => p % 2 === 0)) return b;
  const parts = [], newLoca = Buffer.alloc(loca.data.length);
  let size = 0;
  pos.forEach((p, i) => {
    newLoca.writeUInt32BE(size, i * 4);
    if (i + 1 >= pos.length) return;
    const g = glyf.data.subarray(p, pos[i + 1]), pad = (4 - (g.length % 4)) % 4;
    parts.push(g, Buffer.alloc(pad));
    size += g.length + pad;
  });
  const sumOf = (d) => { let n = 0; for (let i = 0; i < d.length; i += 4) n = (n + (((d[i] << 24) | ((d[i + 1] || 0) << 16) | ((d[i + 2] || 0) << 8) | (d[i + 3] || 0)) >>> 0)) >>> 0; return n; };
  glyf.data = Buffer.concat(parts); glyf.sum = sumOf(glyf.data);
  loca.data = newLoca; loca.sum = sumOf(newLoca);
  const dir = Buffer.from(b.subarray(0, 12 + tables.length * 16));
  const out = [dir];
  let at = dir.length;
  tables.forEach((x, i) => {
    dir.writeUInt32BE(x.sum, 12 + i * 16 + 4);
    dir.writeUInt32BE(at, 12 + i * 16 + 8);
    dir.writeUInt32BE(x.data.length, 12 + i * 16 + 12);
    const pad = (4 - (x.data.length % 4)) % 4;
    out.push(x.data, Buffer.alloc(pad));
    at += x.data.length + pad;
  });
  return Buffer.concat(out);
}
const readFont = (input, name) => { const bytes = evenLetters(input); return { bytes, kit: fontkit.create(bytes), name }; };
function arabicFont() {
  if (custom) return custom;
  if (builtin === undefined) {
    try { builtin = readFont(fs.readFileSync(ARABIC_FONT), BUILTIN_FONT_NAME); } catch {
      builtin = null;
      console.warn(`[reports] Arabic font not found (${ARABIC_FONT}): reports show English names`);
    }
  }
  return builtin;
}
/** The font set on Report settings (bytes of a .ttf / .otf), or null = the built-in one. */
function setArabicFont(bytes, name) {
  custom = bytes ? readFont(bytes, name || "Uploaded font") : null;
  measuring = undefined; // the preview's fonts are made again
}
// Letter sizes set on Report settings (pt): Jamaat names, descriptions. null = the size of the word in the format.
let textSizes = { jamaat: null, description: null };
function setTextSizes(v) { textSizes = { jamaat: v && v.jamaat > 0 ? v.jamaat : null, description: v && v.description > 0 ? v.description : null }; }
const HAS_ARABIC = /[؀-ۿݐ-ݿﭐ-﷿ﹰ-﻿]/;
const AR_SCALE = 1.2; // Al-Kanz letters look smaller than Helvetica at the same size (not used for a size set on Report settings)
const MIRROR = { "(": ")", ")": "(", "[": "]", "]": "[", "{": "}", "}": "{", "<": ">", ">": "<" };
/** The font lays Arabic out right to left as a whole: brackets must be mirrored and numbers / English kept left to right. */
// (Arabic digits ٠-٩ / ۰-۹ too: "١٤٤٨" must read left to right.)
const rtlText = (s) => s.replace(/[()[\]{}<>]/g, (c) => MIRROR[c]).replace(/[0-9A-Za-z٠-٩۰-۹]{2,}/g, (w) => [...w].reverse().join(""));
/** Letters in this text the Arabic font can't draw (none when there is no font: then nothing is checked). */
// English text is drawn in Helvetica (Windows Latin letters only).
const LATIN_EXTRA = new Set([..."€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ"]);
/** Letters the English font can't show (accents are dropped, so é is fine). */
function missingLatin(value) {
  const plain = String(value || "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
  return [...new Set([...plain].filter((ch) => {
    const c = ch.codePointAt(0);
    return !/\s/.test(ch) && !((c >= 0x20 && c < 0x7f) || (c >= 0xa0 && c <= 0xff) || LATIN_EXTRA.has(ch));
  }))];
}
function missingLetters(value) {
  const a = arabicFont();
  if (!a) return [];
  return [...new Set([...String(value || "").normalize("NFC")].filter((ch) => !/\s/.test(ch) && !a.kit.hasGlyphForCodePoint(ch.codePointAt(0))))];
}
/** The Arabic text as typed (tidied), or "" when there is none / the font can't show it (then English is used). */
function arabicPlain(value, keepLines) {
  const a = arabicFont();
  const t = String(value || "").normalize("NFC").replace(keepLines ? /[ \t]+/g : /\s+/g, " ").trim();
  if (!a || !t || !HAS_ARABIC.test(t)) return "";
  if ([...t].some((ch) => !/\s/.test(ch) && !a.kit.hasGlyphForCodePoint(ch.codePointAt(0)))) return "";
  return t;
}
/** The Arabic name ready to draw, or "" when there is none / the font can't show it (then the English name is used). */
function arabicOf(value) {
  const t = arabicPlain(value);
  return t ? rtlText(t) : "";
}
/**
 * A right-to-left line split into runs (in reading order): Arabic words together, and words without Arabic letters
 * (English, numbers, signs) on their own, drawn left to right. The font lays out a run that starts with English
 * as English, so English words mixed into Arabic text must be drawn separately.
 */
function rtlRuns(line) {
  const runs = [];
  for (const word of line.split(" ")) {
    if (!word) continue;
    const ar = HAS_ARABIC.test(word);
    const last = runs[runs.length - 1];
    if (last && last.ar === ar) last.text += ` ${word}`; else runs.push({ ar, text: word });
  }
  return runs.map((r) => ({ ar: r.ar, text: r.ar ? rtlText(r.text) : r.text }));
}
const runsWidth = (font, runs, size) => runs.reduce((w, r, i) => w + font.widthOfTextAtSize(r.text, size) + (i ? font.widthOfTextAtSize(" ", size) : 0), 0);
/**
 * Draws one run. Some fonts (Kanz al-Lulu, unlike Al-Kanz) say where a mark goes on its letter (the marks of "اْ" and
 * "دٌ"); the PDF library leaves that out, so those letters are placed one by one here.
 */
function drawRun(page, font, text, x, y, size, color) {
  const { kit } = arabicFont();
  const { glyphs, positions } = kit.layout(text);
  if (!positions.some((p) => p.xOffset || p.yOffset)) { page.drawText(text, { x, y, size, font, color }); return; }
  const codes = font.encodeText(text).asString(); // 4 digits a letter, in the order of glyphs
  const k = size / kit.unitsPerEm;
  const ops = [pushGraphicsState(), beginText(), setFillingColor(color), setFontAndSize(page.node.newFontDictionary(font.name, font.ref), size)];
  glyphs.forEach((g, i) => {
    const p = positions[i];
    ops.push(setTextMatrix(1, 0, 0, 1, x + p.xOffset * k, y + p.yOffset * k), showText(PDFHexString.of(codes.slice(i * 4, i * 4 + 4))));
    x += p.xAdvance * k;
  });
  page.pushOperators(...ops, endText(), popGraphicsState());
}
/** Draws the runs from the right edge leftwards (first run rightmost). */
function drawRuns(page, font, runs, right, y, size, color) {
  const space = font.widthOfTextAtSize(" ", size);
  let x = right;
  runs.forEach((r, i) => {
    if (i) x -= space;
    x -= font.widthOfTextAtSize(r.text, size);
    drawRun(page, font, r.text, x, y, size, color);
  });
}

class FormatError extends Error {
  constructor(message) { super(message); this.status = 400; this.expose = true; }
}

const MM = 72 / 25.4; // points in a millimetre
const LINE = 1.45; // line height of descriptions (x the letter size)
const LAYOUT_V = 7; // older formats are read again (2: Title / Date / Description; 3: each Jamaat's whole place, left out when empty;
// 4: the box around each name / title / date, to centre the text in it; 5: Category; 6: the shape of each Image box;
// 7: last pages, centred descriptions, boxes drawn over the photos)
const CENTERED_DESC = /^\{\{\s*description\s+cent(?:er|re)(?:e?d)?\s*\}\}$/i;
const WORDS = { image: "image", jamiat: "jamiat", jamaat: "jamaat", title: "title", date: "date", description: "description", category: "category" };

// ---------- small matrix helpers ([a b c d e f], PDF order) ----------
const mul = (m, n) => [
  m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3],
  m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3],
  m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5],
];
const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
const ID = [1, 0, 0, 1, 0, 0];
const boxOf = (pts) => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  return { x0, y0, x1, y1 };
};
const rectPts = (m, x, y, w, h) => [apply(m, x, y), apply(m, x + w, y), apply(m, x, y + h), apply(m, x + w, y + h)];
const union = (a, b) => (!a ? b : !b ? a : { x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) });
const inter = (a, b) => (!a ? b : !b ? a : { x0: Math.max(a.x0, b.x0), y0: Math.max(a.y0, b.y0), x1: Math.min(a.x1, b.x1), y1: Math.min(a.y1, b.y1) });
const area = (b) => Math.max(0, b.x1 - b.x0) * Math.max(0, b.y1 - b.y0);
const center = (b) => [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2];
const contains = (outer, inner, pad = 0) => inner.x0 >= outer.x0 - pad && inner.x1 <= outer.x1 + pad && inner.y0 >= outer.y0 - pad && inner.y1 <= outer.y1 + pad;
const holds = (b, [x, y]) => x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1;
const round = (n) => Math.round(n * 100) / 100;
const rbox = (b) => ({ x0: round(b.x0), y0: round(b.y0), x1: round(b.x1), y1: round(b.y1) });

// ---------- content stream parsing ----------
const isWs = (c) => c === " " || c === "\n" || c === "\r" || c === "\t" || c === "\f" || c === "\0";
const isDelim = (c) => "()<>[]{}/%".includes(c);

function readLiteral(s, i) { // s[i] === "("; returns [string, end]
  let depth = 1, out = "";
  i++;
  while (i < s.length) {
    const ch = s[i];
    if (ch === "\\") {
      const e = s[i + 1];
      i += 2;
      if (e === "n") out += "\n"; else if (e === "r") out += "\r"; else if (e === "t") out += "\t";
      else if (e === "b") out += "\b"; else if (e === "f") out += "\f";
      else if (e >= "0" && e <= "7") {
        let oct = e;
        while (oct.length < 3 && s[i] >= "0" && s[i] <= "7") oct += s[i++];
        out += String.fromCharCode(parseInt(oct, 8) & 255);
      } else if (e === "\r") { if (s[i] === "\n") i++; } else if (e !== "\n") out += e;
      continue;
    }
    if (ch === "(") depth++;
    else if (ch === ")" && --depth === 0) return [out, i + 1];
    out += ch;
    i++;
  }
  return [out, i];
}

/** Content stream text (latin1) -> [{ op, args, s, e }] where s..e is the whole command (operands + operator). */
function parseOps(s) {
  const ops = [];
  let stack = [];
  const arrays = [];
  let start = -1;
  let i = 0;
  const n = s.length;
  const push = (v, at) => {
    if (arrays.length) { arrays[arrays.length - 1].push(v); return; }
    if (start < 0) start = at;
    stack.push(v);
  };
  while (i < n) {
    const c = s[i];
    if (isWs(c)) { i++; continue; }
    if (c === "%") { while (i < n && s[i] !== "\n" && s[i] !== "\r") i++; continue; }
    const at = i;
    if (c === "(") { const [str, e] = readLiteral(s, i); i = e; push({ str }, at); continue; }
    if (c === "<" && s[i + 1] === "<") { // dictionary operand (marked content): kept as text
      let depth = 0;
      while (i < n) {
        if (s[i] === "(") { i = readLiteral(s, i)[1]; continue; }
        if (s[i] === "<" && s[i + 1] === "<") { depth++; i += 2; continue; }
        if (s[i] === ">" && s[i + 1] === ">") { depth--; i += 2; if (!depth) break; continue; }
        i++;
      }
      push({ dict: s.slice(at, i) }, at);
      continue;
    }
    if (c === "<") {
      const e = s.indexOf(">", i);
      const end = e < 0 ? n : e;
      let hex = s.slice(i + 1, end).replace(/[^0-9a-fA-F]/g, "");
      if (hex.length % 2) hex += "0";
      let str = "";
      for (let k = 0; k < hex.length; k += 2) str += String.fromCharCode(parseInt(hex.slice(k, k + 2), 16));
      i = end + 1;
      push({ str }, at);
      continue;
    }
    if (c === "[") { if (!arrays.length && start < 0) start = at; arrays.push([]); i++; continue; }
    if (c === "]") { i++; const a = arrays.pop(); if (a) push(a, at); continue; }
    if (c === "{" || c === "}" || c === ">" || c === ")") { i++; continue; }
    if (c === "/") {
      let j = i + 1;
      while (j < n && !isWs(s[j]) && !isDelim(s[j])) j++;
      push({ name: s.slice(i + 1, j) }, at);
      i = j;
      continue;
    }
    let j = i;
    while (j < n && !isWs(s[j]) && !isDelim(s[j])) j++;
    const word = s.slice(i, j);
    i = j;
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(word)) { push(Number(word), at); continue; }
    if (word === "true" || word === "false" || word === "null") { push(word, at); continue; }
    if (word === "BI") { // inline image: BI <dict> ID <data> EI
      const id = s.indexOf("ID", i);
      let k = id < 0 ? n : id + 3;
      while (k < n) {
        const ei = s.indexOf("EI", k);
        if (ei < 0) { k = n; break; }
        if (isWs(s[ei - 1]) && (ei + 2 >= n || isWs(s[ei + 2]))) { k = ei + 2; break; }
        k = ei + 2;
      }
      ops.push({ op: "BI", args: [], s: start < 0 ? at : start, e: k });
      i = k;
      stack = []; start = -1;
      continue;
    }
    ops.push({ op: word, args: stack, s: start < 0 ? at : start, e: j });
    stack = [];
    start = -1;
  }
  return ops;
}

// ---------- fonts (just enough to read the placeholder words and the width of each letter) ----------
const utf16 = (bytes) => {
  let out = "";
  for (let k = 0; k + 1 < bytes.length; k += 2) out += String.fromCharCode((bytes.charCodeAt(k) << 8) | bytes.charCodeAt(k + 1));
  return out;
};
const hexStr = (h) => { let s = ""; for (let k = 0; k + 1 < h.length; k += 2) s += String.fromCharCode(parseInt(h.slice(k, k + 2), 16)); return s; };
const hexNum = (h) => parseInt(h, 16);

function parseCMap(text) {
  const map = new Map();
  let bytes = 0;
  for (const block of text.match(/begincodespacerange([\s\S]*?)endcodespacerange/g) || []) {
    const m = block.match(/<([0-9a-fA-F]+)>/);
    if (m) bytes = Math.max(bytes, m[1].length / 2);
  }
  for (const block of text.match(/beginbfchar([\s\S]*?)endbfchar/g) || []) {
    const re = /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]*)>/g;
    let m;
    while ((m = re.exec(block))) map.set(hexNum(m[1]), utf16(hexStr(m[2])));
  }
  for (const block of text.match(/beginbfrange([\s\S]*?)endbfrange/g) || []) {
    const re = /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(<([0-9a-fA-F]*)>|\[([^\]]*)\])/g;
    let m;
    while ((m = re.exec(block))) {
      const lo = hexNum(m[1]), hi = hexNum(m[2]);
      if (hi - lo > 65535) continue;
      if (m[4] !== undefined) {
        const dst = hexStr(m[4]);
        const last = dst.length >= 2 ? (dst.charCodeAt(dst.length - 2) << 8) | dst.charCodeAt(dst.length - 1) : 0;
        const head = utf16(dst.slice(0, Math.max(0, dst.length - 2)));
        for (let c = lo; c <= hi; c++) map.set(c, head + String.fromCharCode(last + (c - lo)));
      } else {
        const list = (m[5].match(/<([0-9a-fA-F]*)>/g) || []).map((x) => utf16(hexStr(x.slice(1, -1))));
        for (let c = lo; c <= hi && c - lo < list.length; c++) map.set(c, list[c - lo]);
      }
    }
  }
  return { map, bytes };
}

const GLYPH_NAMES = { space: " ", hyphen: "-", period: ".", comma: ",", colon: ":", braceleft: "{", braceright: "}", underscore: "_" };
["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"].forEach((w, k) => { GLYPH_NAMES[w] = String(k); });
const glyphName = (n) => (n.length === 1 ? n : GLYPH_NAMES[n] || (/^uni([0-9A-F]{4})$/.test(n) ? String.fromCharCode(parseInt(n.slice(3), 16)) : ""));

function makeReader(doc) {
  const ctx = doc.context;
  const look = (x) => (x instanceof PDFRef ? ctx.lookup(x) : x);
  const num = (x) => { const v = look(x); return v instanceof PDFNumber ? v.asNumber() : typeof v === "number" ? v : 0; };
  const name = (x) => { const v = look(x); return v instanceof PDFName ? v.decodeText() : ""; };
  const arr = (x) => { const v = look(x); return v instanceof PDFArray ? v.asArray() : []; };
  const dict = (x) => { const v = look(x); return v instanceof PDFDict ? v : v instanceof PDFStream ? v.dict : null; };
  const streamText = (x) => {
    const v = look(x);
    if (v instanceof PDFRawStream) return Buffer.from(decodePDFRawStream(v).decode()).toString("latin1");
    if (v instanceof PDFStream && v.getContents) return Buffer.from(v.getContents()).toString("latin1");
    return "";
  };
  const fonts = new Map();
  function font(ref) {
    const key = ref instanceof PDFRef ? ref.toString() : ref;
    if (key && fonts.has(key)) return fonts.get(key);
    const d = dict(ref);
    const f = { bytes: 1, widths: new Map(), dw: 0, scale: 0.001, toUni: null, enc: new Map(), name: "", bold: false };
    if (d) {
      const sub = name(d.get(PDFName.of("Subtype")));
      f.name = name(d.get(PDFName.of("BaseFont")));
      if (sub === "Type0") {
        f.bytes = 2;
        const desc = dict(arr(d.get(PDFName.of("DescendantFonts")))[0]);
        if (desc) {
          f.dw = desc.get(PDFName.of("DW")) ? num(desc.get(PDFName.of("DW"))) : 1000;
          const w = arr(desc.get(PDFName.of("W"))).map(look);
          for (let k = 0; k < w.length;) {
            const first = num(w[k]);
            if (w[k + 1] instanceof PDFArray) { w[k + 1].asArray().forEach((x, j) => f.widths.set(first + j, num(x))); k += 2; }
            else { const last = num(w[k + 1]), wd = num(w[k + 2]); for (let c = first; c <= last && c - first < 65536; c++) f.widths.set(c, wd); k += 3; }
          }
          if (!f.name) f.name = name(desc.get(PDFName.of("BaseFont")));
        }
      } else {
        const first = num(d.get(PDFName.of("FirstChar")));
        arr(d.get(PDFName.of("Widths"))).forEach((x, j) => f.widths.set(first + j, num(x)));
        const fd = dict(d.get(PDFName.of("FontDescriptor")));
        f.dw = fd && fd.get(PDFName.of("MissingWidth")) ? num(fd.get(PDFName.of("MissingWidth"))) : f.widths.size ? 0 : 500;
        if (sub === "Type3") { const fm = arr(d.get(PDFName.of("FontMatrix"))); f.scale = fm.length ? num(fm[0]) : 0.001; }
        const enc = dict(d.get(PDFName.of("Encoding")));
        if (enc) {
          let code = 0;
          for (const x of arr(enc.get(PDFName.of("Differences"))).map(look)) {
            if (x instanceof PDFNumber) code = x.asNumber();
            else if (x instanceof PDFName) f.enc.set(code++, glyphName(x.decodeText()));
          }
        }
      }
      const tu = d.get(PDFName.of("ToUnicode"));
      if (tu) {
        const cm = parseCMap(streamText(tu));
        f.toUni = cm.map;
        if (sub !== "Type0" && cm.bytes === 2) f.bytes = 2;
      }
      f.bold = /bold|black|heavy|semibold|demi/i.test(f.name);
    }
    f.uni = (code) => (f.toUni && f.toUni.has(code) ? f.toUni.get(code) : f.enc.has(code) ? f.enc.get(code) : f.bytes === 1 ? String.fromCharCode(code) : "");
    f.width = (code) => (f.widths.has(code) ? f.widths.get(code) : f.dw);
    if (key) fonts.set(key, f);
    return f;
  }
  return { look, num, name, arr, dict, streamText, font };
}

/** Reads the drawing of a page: every letter (with where it is) and every painted shape / picture. */
function readPage(doc, page) {
  const R = makeReader(doc);
  const streams = new Map(); // key -> { text, ops, ref }
  const glyphs = [];
  const shapes = [];
  const contents = R.look(page.node.get(PDFName.of("Contents")));
  const parts = contents instanceof PDFArray ? contents.asArray() : contents ? [contents] : [];
  const pageText = parts.map((p) => R.streamText(p)).join("\n");
  const pageRes = page.node.Resources();

  function walk(key, text, resources, ctm0, depth) {
    const ops = parseOps(text);
    if (!streams.has(key)) streams.set(key, { text, ops });
    const res = (k) => (resources ? R.dict(resources.get(PDFName.of(k))) : null);
    const fontRes = res("Font");
    const xRes = res("XObject");
    const gs = { ctm: ctm0, fill: [0, 0, 0], Tc: 0, Tw: 0, Th: 1, TL: 0, font: null, size: 0, rise: 0, clipBox: null, lw: 1 };
    const stack = [];
    let tm = ID, tlm = ID;
    let path = [];
    let segs = []; // the path as drawn (page points): ["m", x, y] / ["l", x, y] / ["c", x1, y1, x2, y2, x3, y3] / ["h"]
    let pendingClip = false;
    const record = (op, bbox, kind, extra) => {
      const b = gs.clipBox ? inter(bbox, gs.clipBox) : bbox;
      if (b.x1 - b.x0 > 0.5 && b.y1 - b.y0 > 0.5) shapes.push({ stream: key, op, bbox: b, kind, ...extra });
    };
    const P = (x, y) => apply(gs.ctm, x, y);
    const setFill = (vals) => {
      const v = vals.filter((x) => typeof x === "number");
      if (v.length === 1) gs.fill = [v[0], v[0], v[0]];
      else if (v.length === 3) gs.fill = v;
      else if (v.length === 4) gs.fill = [(1 - v[0]) * (1 - v[3]), (1 - v[1]) * (1 - v[3]), (1 - v[2]) * (1 - v[3])];
    };
    const show = (str, opIndex, part) => {
      const f = gs.font;
      if (!f || !gs.size) return;
      const size = gs.size, Th = gs.Th;
      for (let k = 0, idx = 0; k < str.length; idx++) {
        let code = 0;
        for (let b = 0; b < f.bytes && k < str.length; b++, k++) code = (code << 8) | str.charCodeAt(k);
        const w0 = f.width(code) * f.scale;
        const adv = (w0 * size + gs.Tc + (f.bytes === 1 && code === 32 ? gs.Tw : 0)) * Th;
        const m = mul(tm, gs.ctm);
        const bbox = boxOf(rectPts(m, 0, gs.rise - 0.22 * size, Math.max(adv, w0 * size * Th), 0.97 * size));
        const eff = size * Math.hypot(m[2], m[3]);
        const [ox, oy] = apply(m, 0, gs.rise);
        glyphs.push({ stream: key, op: opIndex, part, idx, uni: f.uni(code), bbox, x: ox, y: oy, end: apply(m, adv, gs.rise)[0], size: eff,
          adjN: size ? -((w0 * size + gs.Tc + (f.bytes === 1 && code === 32 ? gs.Tw : 0)) * 1000) / size : 0,
          fill: gs.fill.slice(), bold: f.bold, bytes: f.bytes });
        tm = mul([1, 0, 0, 1, adv, 0], tm);
      }
    };
    const nextLine = () => { tlm = mul([1, 0, 0, 1, 0, -gs.TL], tlm); tm = tlm; };
    ops.forEach((o, i) => {
      const a = o.args;
      switch (o.op) {
        case "q": stack.push({ ...gs, fill: gs.fill.slice() }); break;
        case "Q": if (stack.length) Object.assign(gs, stack.pop()); break;
        case "cm": if (a.length === 6) gs.ctm = mul(a, gs.ctm); break;
        case "g": case "rg": case "k": case "sc": case "scn": setFill(a); break;
        case "w": if (typeof a[0] === "number") gs.lw = a[0] * Math.sqrt(Math.abs(gs.ctm[0] * gs.ctm[3] - gs.ctm[1] * gs.ctm[2])); break;
        case "m": case "l": path.push(P(a[0], a[1])); segs.push([o.op, ...P(a[0], a[1])]); break;
        case "c": path.push(P(a[0], a[1]), P(a[2], a[3]), P(a[4], a[5])); segs.push(["c", ...P(a[0], a[1]), ...P(a[2], a[3]), ...P(a[4], a[5])]); break;
        case "v": case "y": { // v: the first control point = the current point; y: the second = the end
          path.push(P(a[0], a[1]), P(a[2], a[3]));
          const last = segs.length ? segs[segs.length - 1].slice(-2) : P(a[0], a[1]);
          segs.push(o.op === "v" ? ["c", ...last, ...P(a[0], a[1]), ...P(a[2], a[3])] : ["c", ...P(a[0], a[1]), ...P(a[2], a[3]), ...P(a[2], a[3])]);
          break;
        }
        case "h": segs.push(["h"]); break;
        case "re": {
          const [p0, p1, p2, p3] = rectPts(gs.ctm, a[0], a[1], a[2], a[3]); // (x,y) (x+w,y) (x,y+h) (x+w,y+h)
          path.push(p0, p1, p2, p3);
          segs.push(["m", ...p0], ["l", ...p1], ["l", ...p3], ["l", ...p2], ["h"]);
          break;
        }
        case "W": case "W*": pendingClip = true; break;
        case "S": case "s": case "f": case "F": case "f*": case "B": case "B*": case "b": case "b*": case "n": {
          if (path.length) {
            const b = boxOf(path);
            if (pendingClip) gs.clipBox = inter(gs.clipBox, b);
            const stroked = ["S", "s", "B", "B*", "b", "b*"].includes(o.op);
            if (o.op !== "n") record(i, b, "path", segs.length <= 400 ? { segs, stroked, lw: stroked ? gs.lw : 0 } : {});
          }
          path = [];
          segs = [];
          pendingClip = false;
          break;
        }
        case "Do": {
          const nm = a[0] && a[0].name;
          const ref = xRes && nm ? xRes.get(PDFName.of(nm)) : null;
          const x = ref ? R.look(ref) : null;
          if (!(x instanceof PDFStream)) break;
          const sub = R.name(x.dict.get(PDFName.of("Subtype")));
          if (sub === "Image") record(i, boxOf(rectPts(gs.ctm, 0, 0, 1, 1)), "image");
          else if (sub === "Form" && depth < 8 && ref instanceof PDFRef) {
            const mat = R.arr(x.dict.get(PDFName.of("Matrix"))).map(R.num);
            const inner = mul(mat.length === 6 ? mat : ID, gs.ctm);
            const fres = R.dict(x.dict.get(PDFName.of("Resources"))) || resources;
            const before = shapes.length;
            walk(`x:${ref.toString()}`, R.streamText(ref), fres, inner, depth + 1);
            // a group drawn as one: also counts as one shape (so a whole drawn box can be found)
            const bb = shapes.slice(before).reduce((acc, s) => union(acc, s.bbox), null);
            if (bb) record(i, bb, "form");
          }
          break;
        }
        case "BI": record(i, boxOf(rectPts(gs.ctm, 0, 0, 1, 1)), "image"); break;
        case "BT": tm = ID; tlm = ID; break;
        case "Tf": {
          const ref = fontRes && a[0] && a[0].name ? fontRes.get(PDFName.of(a[0].name)) : null;
          gs.font = ref ? R.font(ref) : null;
          gs.size = typeof a[1] === "number" ? a[1] : 0;
          break;
        }
        case "Tc": gs.Tc = a[0] || 0; break;
        case "Tw": gs.Tw = a[0] || 0; break;
        case "Tz": gs.Th = (a[0] || 100) / 100; break;
        case "TL": gs.TL = a[0] || 0; break;
        case "Ts": gs.rise = a[0] || 0; break;
        case "Td": tlm = mul([1, 0, 0, 1, a[0] || 0, a[1] || 0], tlm); tm = tlm; break;
        case "TD": gs.TL = -(a[1] || 0); tlm = mul([1, 0, 0, 1, a[0] || 0, a[1] || 0], tlm); tm = tlm; break;
        case "Tm": if (a.length === 6) { tlm = a.slice(); tm = tlm; } break;
        case "T*": nextLine(); break;
        case "Tj": if (a[0] && a[0].str !== undefined) show(a[0].str, i, 0); break;
        case "'": nextLine(); if (a[0] && a[0].str !== undefined) show(a[0].str, i, 0); break;
        case "\"": gs.Tw = a[0] || 0; gs.Tc = a[1] || 0; nextLine(); if (a[2] && a[2].str !== undefined) show(a[2].str, i, 0); break;
        case "TJ": {
          (Array.isArray(a[0]) ? a[0] : []).forEach((el, part) => {
            if (typeof el === "number") tm = mul([1, 0, 0, 1, (-el / 1000) * gs.size * gs.Th, 0], tm);
            else if (el && el.str !== undefined) show(el.str, i, part);
          });
          break;
        }
        default: break;
      }
    });
  }
  walk("page", pageText, pageRes, ID, 0);
  return { streams, glyphs, shapes };
}

// ---------- finding the placeholders ----------
/** Letters -> runs of text that belong together (same line, no gap). */
function textRuns(glyphs) {
  const runs = [];
  let cur = null;
  for (const g of glyphs) {
    const prev = cur && cur.glyphs[cur.glyphs.length - 1];
    const sameLine = prev && Math.abs(prev.y - g.y) < 0.35 * Math.max(prev.size, g.size);
    const gap = prev ? g.x - prev.end : 0;
    if (!prev || !sameLine || gap > 0.6 * g.size || gap < -0.6 * g.size) { cur = { glyphs: [] }; runs.push(cur); }
    cur.glyphs.push(g);
  }
  // A long gap made of spaces also separates two runs ("Jamiat      Jamaat").
  const out = [];
  for (const r of runs) {
    let piece = [];
    let spaces = 0;
    for (const g of r.glyphs) {
      if (/^\s$/.test(g.uni)) spaces++; else { if (spaces >= 2 && piece.length) { out.push(piece); piece = []; } spaces = 0; }
      piece.push(g);
    }
    if (piece.length) out.push(piece);
  }
  return out.map((gl) => ({ glyphs: gl, text: gl.map((g) => g.uni).join("") }));
}

// "Image", "Jamiat", "Jamaat" written on their own (or {{Image}} ...). Words in capitals ("JAMAAT") are
// labels of the design, not places.
function placeholderOf(text) {
  const t = text.replace(/\s+/g, " ").trim();
  if (CENTERED_DESC.test(t)) return "description";
  const braces = t.match(/^\{\{\s*([A-Za-z]+)\s*\}\}$/);
  if (braces) return WORDS[braces[1].toLowerCase()] || null;
  const m = t.match(/^([A-Za-z]+)$/);
  if (!m || (m[1] !== m[1][0] + m[1].slice(1).toLowerCase())) return null;
  return WORDS[m[1].toLowerCase()] || null;
}

/** Rows first (top to bottom), then left to right. */
function readingOrder(list, boxKey) {
  const items = list.slice().sort((a, b) => b[boxKey].y1 - a[boxKey].y1);
  const rows = [];
  for (const it of items) {
    const [, cy] = center(it[boxKey]);
    const row = rows.find((r) => cy <= r.y1 && cy >= r.y0);
    if (row) row.items.push(it); else rows.push({ y0: it[boxKey].y0, y1: it[boxKey].y1, items: [it] });
  }
  return rows.flatMap((r) => r.items.sort((a, b) => a[boxKey].x0 - b[boxKey].x0));
}

/**
 * Reads a format PDF. Returns { page: {w, h, x, y, rotate}, slots: [{ jamaat:[text], jamiat:[text], images:[img] }],
 * remove: { words: [...], boxes: [...] }, photoSize: {w, h} (mm, from the first Image box) }.
 */
async function analyze(bytes) {
  const doc = await openFormat(bytes);
  const main = analyzePage(doc, 0);
  const n = doc.getPageCount();
  const lasts = [];
  for (let i = 1; i < n; i++) {
    const at = `Page ${i + 1} of this PDF`;
    let l;
    try { l = analyzePage(doc, i); } catch (err) {
      if (err instanceof FormatError) throw new FormatError(`${at}: ${err.message}`);
      throw err;
    }
    const k = l.slots.length;
    if (k >= main.slots.length) throw new FormatError(`${at} has ${k} Jamaat${k === 1 ? "" : "s"}. The first page must be the full one; the pages after it are for the end of the report, so each must have fewer Jamaats than the first page (${main.slots.length}).`);
    if (lasts.some((x) => x.places === k)) throw new FormatError(`${at} has ${k} Jamaat${k === 1 ? "" : "s"}, like a page before it. Keep one page for each number of Jamaats.`);
    if (!samePlaces(main, l)) throw new FormatError(`${at} doesn't match the first page: its Jamaats, Image boxes and texts must be at the same places (and the page the same size) as the first ${k === 1 ? "one" : k} on page 1.`);
    lasts.push({ places: k, page: i, remove: l.remove });
  }
  return { ...main, lasts };
}

/** Whether the places of a last page are where the first places of the full page are (within about 1 mm). */
function samePlaces(main, l) {
  const near = (a, b) => ["x0", "y0", "x1", "y1"].every((c) => Math.abs(a[c] - b[c]) <= 3);
  const all = (a, b, box) => a.length === b.length && a.every((x, i) => near(x[box], b[i][box]));
  if (["w", "h", "x", "y"].some((c) => Math.abs(main.page[c] - l.page[c]) > 1) || main.page.rotate !== l.page.rotate) return false;
  return all(main.title, l.title, "bbox") && all(main.date, l.date, "bbox") && l.slots.every((s, k) => {
    const m = main.slots[k];
    return all(m.images, s.images, "box") && all(m.description, s.description, "area") && ["jamaat", "jamiat", "category"].every((c) => all(m[c], s[c], "bbox"));
  });
}

const MAX_FORMAT_PAGES = 12;
async function openFormat(bytes) {
  let doc;
  try { doc = await PDFDocument.load(bytes, { updateMetadata: false }); } catch {
    throw new FormatError("This file couldn't be read as a PDF. Save it again as a PDF and upload it.");
  }
  if (doc.isEncrypted) throw new FormatError("This PDF is protected with a password. Save it without protection and upload it again.");
  if (doc.getPageCount() > MAX_FORMAT_PAGES) throw new FormatError(`This PDF has ${doc.getPageCount()} pages. A format is one page (repeated to make the report), with, if wanted, a page for each smaller number of Jamaats on the last page.`);
  return doc;
}

/** One page of a format PDF (see analyze). */
function analyzePage(doc, index) {
  const page = doc.getPage(index);
  const mb = page.getMediaBox();
  const pageBox = { x0: mb.x, y0: mb.y, x1: mb.x + mb.width, y1: mb.y + mb.height };
  const { glyphs, shapes } = readPage(doc, page);
  if (!glyphs.length) {
    throw new FormatError("No text was found in this PDF (it may be a scanned picture). Type the words Image, Jamiat and Jamaat in your design and save it as a PDF again.");
  }

  const found = { image: [], jamiat: [], jamaat: [], title: [], date: [], description: [], category: [] };
  for (const r of textRuns(glyphs)) {
    const kind = placeholderOf(r.text);
    if (!kind) continue;
    const letters = r.glyphs.filter((g) => !/^\s$/.test(g.uni));
    const bbox = letters.reduce((acc, g) => union(acc, g.bbox), null);
    found[kind].push({ kind, glyphs: r.glyphs, bbox, size: Math.max(...letters.map((g) => g.size)), fill: letters[0].fill, bold: letters.some((g) => g.bold), centered: CENTERED_DESC.test(r.text.replace(/\s+/g, " ").trim()) });
  }
  if (!found.jamaat.length) {
    throw new FormatError("The word \"Jamaat\" wasn't found. Type Jamaat (on its own) where each Jamaat's name goes — one for each Jamaat on the page.");
  }
  if (!found.image.length) {
    throw new FormatError("The word \"Image\" wasn't found. Type Image (on its own) inside each box where a photo goes.");
  }

  const pageArea = area(pageBox);
  const smallest = (b, mustContainAll) => shapes
    .filter((s) => area(s.bbox) < pageArea * 0.5 && (mustContainAll ? contains(s.bbox, b, 0.5) : holds(s.bbox, center(b))) && s.bbox.x1 - s.bbox.x0 >= (b.x1 - b.x0) * 0.9)
    .sort((x, y) => area(x.bbox) - area(y.bbox))[0];

  // Each Image word: its box = the smallest shape around it; everything drawn inside that box (outline, fill,
  // an icon) is part of the empty box and is removed when no photo goes there.
  const allWords = [...found.image, ...found.jamiat, ...found.jamaat, ...found.title, ...found.date, ...found.description, ...found.category];
  const boxRemove = [];
  for (const im of found.image) {
    const s = smallest(im.bbox, false);
    im.box = s ? s.bbox : im.bbox;
    im.hasShape = !!s;
    im.last = s ? shapes.indexOf(s) : -1; // when it is drawn
    // the box's outline (e.g. rounded corners): the photo is cut to it, inside its border
    im.outline = s && s.segs && s.segs.length && s.segs.length <= 400
      ? { segs: s.segs.map((g) => [g[0], ...g.slice(1).map(round)]), lw: round(Math.min(s.lw || 0, 20)) } : null;
    im.parts = s ? shapes.filter((x) => contains(im.box, x.bbox, 2) && !allWords.some((w) => w !== im && contains(x.bbox, w.bbox))).map((x) => ({ stream: x.stream, op: x.op })) : [];
    boxRemove.push(...im.parts);
  }
  for (const t of [...found.jamiat, ...found.jamaat, ...found.title, ...found.date, ...found.description, ...found.category]) {
    const s = smallest(t.bbox, true);
    t.frame = s ? s.bbox : null;
    const frame = s ? s.bbox : pageBox;
    const [cx] = center(t.bbox);
    const [fx] = center(frame);
    t.align = Math.abs(cx - fx) <= (frame.x1 - frame.x0) * 0.06 ? "center" : "left";
    // a left-aligned name stops before the first box to its right on the same line
    let right = frame.x1;
    for (const im of found.image) {
      const b = im.box;
      if (b.x0 > t.bbox.x0 && b.y0 < t.bbox.y1 && b.y1 > t.bbox.y0) right = Math.min(right, b.x0);
    }
    t.maxW = t.align === "center" ? (frame.x1 - frame.x0) * 0.94 : Math.max(t.bbox.x1 - t.bbox.x0, (right - t.bbox.x0) * 0.95);
  }

  // Places for Jamaats: one per "Jamaat" word, in reading order. Image boxes and Jamiat words go to their Jamaat:
  // in reading order when they divide evenly (e.g. 6 boxes, 3 Jamaats = 2 each), otherwise to the nearest.
  const jamaats = readingOrder(found.jamaat, "bbox");
  const images = readingOrder(found.image, "box");
  const jamiats = readingOrder(found.jamiat, "bbox");
  const slots = jamaats.map((j) => ({ jamaat: [j], jamiat: [], images: [] }));
  const nearest = (b) => {
    const [x, y] = center(b);
    let best = 0, bd = Infinity;
    jamaats.forEach((j, k) => { const [jx, jy] = center(j.bbox); const d = Math.hypot(jx - x, (jy - y) * 1.5); if (d < bd) { bd = d; best = k; } });
    return best;
  };
  if (images.length % jamaats.length === 0) {
    const per = images.length / jamaats.length;
    images.forEach((im, k) => slots[Math.floor(k / per)].images.push(im));
  } else images.forEach((im) => slots[nearest(im.box)].images.push(im));
  if (jamiats.length === jamaats.length) jamiats.forEach((t, k) => slots[k].jamiat.push(t));
  else jamiats.forEach((t) => slots[nearest(t.bbox)].jamiat.push(t));
  // Description: the box around the word (else from the word, as wide as a name there, about 6 lines down)
  const descs = readingOrder(found.description, "bbox");
  for (const d of descs) {
    d.area = d.frame && !found.image.some((im) => contains(d.frame, im.box, 1))
      ? d.frame
      : { x0: d.bbox.x0, x1: d.bbox.x0 + d.maxW, y1: d.bbox.y1, y0: Math.max(pageBox.y0, d.bbox.y1 - d.size * 1.4 * 6) };
  }
  slots.forEach((s) => { s.description = []; });
  if (descs.length === jamaats.length) descs.forEach((t, k) => slots[k].description.push(t));
  else descs.forEach((t) => slots[nearest(t.bbox)].description.push(t));

  // Category: to its Jamaat like the Image boxes (in reading order when they divide evenly, else the nearest). As
  // many Category words as photo boxes in a place = one per photo (the k-th word, in reading order, is the k-th
  // box's); otherwise each one shows the categories of all the Jamaat's photos (image = null).
  const cats = readingOrder(found.category, "bbox");
  slots.forEach((s) => { s.category = []; });
  if (cats.length && cats.length % jamaats.length === 0) {
    const per = cats.length / jamaats.length;
    cats.forEach((t, k) => slots[Math.floor(k / per)].category.push(t));
  } else cats.forEach((t) => slots[nearest(t.bbox)].category.push(t));
  for (const s of slots) {
    const own = s.category.length === s.images.length && s.images.length > 1;
    const imgs = readingOrder(s.images, "box");
    s.category.forEach((t, k) => {
      t.image = own ? s.images.indexOf(imgs[k]) : s.images.length === 1 ? 0 : null;
      // with no frame of its own: centred under / over its photo when it is about centred on it
      if (t.frame || t.image == null) return;
      const b = s.images[t.image].box, w = b.x1 - b.x0;
      if (Math.abs(center(t.bbox)[0] - center(b)[0]) <= w * 0.08) { t.align = "center"; t.maxW = Math.max(w, t.bbox.x1 - t.bbox.x0); }
    });
  }

  // A name with no frame of its own, centred above / below its Jamaat's photos, is centred on them.
  for (const s of slots) {
    const ib = s.images.reduce((acc, im) => union(acc, im.box), null);
    if (!ib) continue;
    for (const t of [...s.jamaat, ...s.jamiat, ...s.category.filter((c) => c.image == null)]) {
      if (smallest(t.bbox, true)) continue;
      const w = ib.x1 - ib.x0;
      if (Math.abs(center(t.bbox)[0] - center(ib)[0]) <= w * 0.06) { t.align = "center"; t.maxW = Math.max(w, t.bbox.x1 - t.bbox.x0); }
    }
  }

  // Each Jamaat's whole place on the page: the smallest drawn shape (a frame / card) around all its words and boxes
  // that holds nothing of another Jamaat — else just the area of its words, boxes and their frames. Everything drawn
  // only inside it (frame, name pill, description box, labels) is left out on a page where that place has no Jamaat
  // (the last page, when there are fewer Jamaats than places). Something drawn once and reused in several places is
  // left out only by the command that draws it there.
  const itemsOf = (s) => [...s.images.map((im) => im.box), ...[...s.jamaat, ...s.jamiat, ...s.description, ...s.category].flatMap((t) => [t.bbox, t.frame].filter(Boolean)), ...s.description.map((d) => d.area)];
  const wordsOf = (s) => [...s.images.map((im) => im.box), ...[...s.jamaat, ...s.jamiat, ...s.description, ...s.category].map((t) => t.bbox)];
  const instances = new Map(); // "stream#op" -> bboxes of every time it is drawn
  const add = (stream, op, bbox) => { const k = `${stream}#${op}`; if (!instances.has(k)) instances.set(k, { stream, op, boxes: [] }); instances.get(k).boxes.push(bbox); };
  for (const x of shapes) add(x.stream, x.op, x.bbox);
  for (const g of glyphs) add(g.stream, g.op, g.bbox);
  slots.forEach((s, k) => {
    const own = itemsOf(s).reduce((acc, b) => union(acc, b), null);
    const others = slots.flatMap((o, j) => (j === k ? [] : wordsOf(o)));
    const card = shapes
      .filter((x) => area(x.bbox) < pageArea * 0.5 && contains(x.bbox, own, 0.5) && !others.some((b) => holds(x.bbox, center(b))))
      .sort((a, b) => area(a.bbox) - area(b.bbox))[0];
    const region = card ? card.bbox : own;
    s.place = region;
    s.empty = [...instances.values()].filter((it) => it.boxes.every((b) => contains(region, b, 2))).map((it) => ({ stream: it.stream, op: it.op }));
  });

  // Boxes around texts that lie partly over a photo and are drawn after it (e.g. a category label across the bottom of
  // the photos): drawn again over the photos.
  for (const s of slots) {
    s.over = [];
    for (const t of [...s.jamaat, ...s.jamiat, ...s.category]) {
      if (!t.frame || s.over.some((o) => o.box === t.frame)) continue;
      const own = shapes.map((x, i) => ({ x, i })).filter(({ x }) => x.segs && ["x0", "y0", "x1", "y1"].every((c) => Math.abs(x.bbox[c] - t.frame[c]) <= 1));
      if (!own.length) continue;
      const top = Math.max(...own.map(({ i }) => i));
      // its outline: the border, or a shape with rounded corners (a plain fill may be cut to them by a clip)
      const curved = (x) => x.segs.some((g) => g[0] === "c");
      const shape = (own.find(({ x }) => x.stroked && curved(x)) || own.find(({ x }) => curved(x)) || own.find(({ x }) => x.stroked) || own[0]).x;
      const covers = s.images.some((im) => im.hasShape && area(inter(im.box, t.frame)) > 1 && !holds(t.frame, center(im.box)) && im.last < top);
      if (covers) s.over.push({ box: t.frame, outline: { segs: shape.segs.map((g) => [g[0], ...g.slice(1).map(round)]), lw: round(Math.min(20, Math.max(...own.map(({ x }) => x.lw || 0)))) } });
    }
  }

  // (the commands that draw them: left out of the copy of a photo's box that is moved with a centred photo)
  const overBoxes = slots.flatMap((s) => s.over.map((o) => o.box));
  const overOps = !overBoxes.length ? [] : [...instances.values()]
    .filter((it) => it.boxes.every((b) => overBoxes.some((o) => contains(o, b, 2)))).map((it) => ({ stream: it.stream, op: it.op }));

  const ref = (g) => ({ stream: g.stream, op: g.op, part: g.part, idx: g.idx, bytes: g.bytes, adjN: round(g.adjN) });
  const text = (t) => ({ bbox: rbox(t.bbox), size: round(t.size), fill: t.fill.map(round), bold: t.bold, align: t.align, maxW: round(t.maxW), frame: t.frame ? rbox(t.frame) : null });
  const first = images[0];
  return {
    v: LAYOUT_V,
    page: { w: round(mb.width), h: round(mb.height), x: round(mb.x), y: round(mb.y), rotate: page.getRotation().angle || 0 },
    slots: slots.map((s) => ({
      jamaat: s.jamaat.map(text),
      jamiat: s.jamiat.map(text),
      images: s.images.map((im) => ({ word: rbox(im.bbox), box: rbox(im.box), hasShape: im.hasShape, outline: im.outline })),
      description: s.description.map((d) => ({ ...text(d), area: rbox(d.area), ...(d.centered ? { centered: true } : {}) })),
      category: s.category.map((c) => ({ ...text(c), image: c.image })), // image: the photo box it is for (null = all)
      ...(s.over.length ? { over: s.over.map((o) => ({ box: rbox(o.box), outline: o.outline })) } : {}),
      place: rbox(s.place),
      empty: s.empty,
    })),
    title: found.title.map(text),
    date: found.date.map(text),
    remove: {
      words: allWords.flatMap((w) => w.glyphs.map(ref)),
      boxes: boxRemove,
      ...(overOps.length ? { over: overOps } : {}),
    },
    // photo size to start with: a little inside the first box (the Super Admin can change it)
    photoSize: { w: Math.max(5, Math.floor((first.box.x1 - first.box.x0) / MM) - 4), h: Math.max(5, Math.floor((first.box.y1 - first.box.y0) / MM) - 4) },
  };
}

/** One sentence about what was found (shown to the Super Admin). */
function describe(layout) {
  const n = layout.slots.length;
  const per = layout.slots.map((s) => s.images.length);
  const same = per.every((x) => x === per[0]);
  const jt = layout.slots.filter((s) => s.jamiat.length).length;
  const ds = layout.slots.filter((s) => (s.description || []).length).length;
  const cs = layout.slots.filter((s) => (s.category || []).length);
  const each = cs.length && cs.every((s) => s.category.every((c) => c.image != null) && s.images.length > 1);
  const head = [(layout.title || []).length && "title", (layout.date || []).length && "date"].filter(Boolean);
  return `${n} Jamaat${n === 1 ? "" : "s"} on each page, ${same ? `${per[0]} photo${per[0] === 1 ? "" : "s"} each` : `photos: ${per.join(", ")}`}`
    + `${jt ? (jt === n ? ", with the Jamiat name" : `, Jamiat name for ${jt} of them`) : ", no Jamiat name"}`
    + `${ds ? (ds === n ? ", a description box" : `, a description box for ${ds} of them`) : ""}`
    + `${cs.length ? `, the category${each ? " of each photo" : " of the photos"}${cs.length === n ? "" : ` for ${cs.length} of them`}` : ""}`
    + `${head.length ? `; ${head.join(" and ")} at the top` : ""}`
    + `${(layout.lasts || []).length ? `; its own last page for ${layout.lasts.map((l) => l.places).sort((a, b) => a - b).join(", ").replace(/, (\d+)$/, " or $1")} Jamaat${layout.lasts.length === 1 && layout.lasts[0].places === 1 ? "" : "s"}` : ""}.`;
}

// ---------- changing the page ----------
const hex = (str) => { let h = ""; for (let k = 0; k < str.length; k++) h += str.charCodeAt(k).toString(16).padStart(2, "0"); return `<${h}>`; };
const fmt = (n) => String(Math.round(n * 1000) / 1000);

/**
 * A copy of the format page without the placeholder words (and, if asked, without the Image boxes), and without the
 * drawing commands in `drop` ({stream, op}: the places of Jamaats that aren't on this page).
 * last = one of layout.lasts: that page of the PDF instead of the first. The result's changedPage = that page.
 */
async function variant(bytes, layout, removeBoxes, drop = [], last = null) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const page = doc.getPage(last ? last.page : 0);
  const { remove } = last || layout;
  const { streams } = readPage(doc, page);
  const edits = new Map(); // stream -> Map(op index -> { glyphs: [], drop: bool })
  const at = (stream, op) => {
    if (!edits.has(stream)) edits.set(stream, new Map());
    const m = edits.get(stream);
    if (!m.has(op)) m.set(op, { glyphs: [], drop: false });
    return m.get(op);
  };
  for (const g of remove.words) at(g.stream, g.op).glyphs.push(g);
  if (removeBoxes) for (const b of remove.boxes) at(b.stream, b.op).drop = true;
  for (const d of drop) at(d.stream, d.op).drop = true;

  for (const [key, changes] of edits) {
    const st = streams.get(key);
    if (!st) continue;
    let out = "";
    let pos = 0;
    st.ops.forEach((o, i) => {
      const ch = changes.get(i);
      if (!ch) return;
      out += st.text.slice(pos, o.s);
      pos = o.e;
      if (ch.drop) {
        // text: nothing shown, but a "next line" stays so later lines don't move; shapes: the path is ended unpainted
        out += o.op === "Do" || o.op === "BI" || o.op === "Tj" || o.op === "TJ" ? " "
          : o.op === "'" ? " T*" : o.op === "\"" ? ` ${fmt(o.args[0] || 0)} Tw ${fmt(o.args[1] || 0)} Tc T*` : " n";
        return;
      }
      // Remove some letters but keep everything after them where it was (TJ with spacing instead of the letters).
      const gone = new Map(ch.glyphs.map((g) => [`${g.part}:${g.idx}`, g]));
      const b = ch.glyphs[0] ? ch.glyphs[0].bytes || 1 : 1; // one font per command
      const parts = o.op === "TJ" ? (Array.isArray(o.args[0]) ? o.args[0] : []) : [o.op === "\"" ? o.args[2] : o.args[0]];
      const items = [];
      parts.forEach((p, part) => {
        if (typeof p === "number") { items.push(fmt(p)); return; }
        if (!p || p.str === undefined) return;
        let keep = "";
        for (let k = 0, idx = 0; k < p.str.length; idx++) {
          const code = p.str.slice(k, k + b);
          k += b;
          const g = gone.get(`${part}:${idx}`);
          if (g) { if (keep) { items.push(hex(keep)); keep = ""; } items.push(fmt(g.adjN)); } else keep += code;
        }
        if (keep) items.push(hex(keep));
      });
      const tj = `[${items.join(" ")}] TJ`;
      out += o.op === "'" ? ` T* ${tj}` : o.op === "\"" ? ` ${fmt(o.args[0] || 0)} Tw ${fmt(o.args[1] || 0)} Tc T* ${tj}` : ` ${tj}`;
    });
    out += st.text.slice(pos);
    const data = Buffer.from(out, "latin1");
    if (key === "page") {
      page.node.set(PDFName.of("Contents"), doc.context.register(doc.context.flateStream(data)));
    } else {
      const ref = PDFRef.of(...key.slice(2).split(" ").slice(0, 2).map(Number));
      const old = doc.context.lookup(ref);
      const fresh = doc.context.flateStream(data);
      for (const [k, v] of old.dict.entries()) {
        const nm = k.decodeText();
        if (nm !== "Length" && nm !== "Filter" && nm !== "DecodeParms") fresh.dict.set(k, v);
      }
      doc.context.assign(ref, fresh);
    }
  }
  doc.changedPage = page; // the page asked for (the others are as they were)
  return doc;
}

// ---------- building the report ----------
const SAFE = (font) => (text) => {
  const plain = String(text || "").normalize("NFKD").replace(/[̀-ͯ]/g, "");
  let out = "";
  for (const ch of plain) { try { font.widthOfTextAtSize(ch, 10); out += ch; } catch { out += "?"; } }
  return out;
};

// ---------- text: where it goes (shared by the report and the Arrange photos preview) ----------
/** How far the letters of a line reach above (top) and below (bottom, negative) the baseline, per point of size. */
function inkOf(ar, runs) {
  if (!ar) return { top: 0.718, bottom: -0.207 }; // Helvetica
  const kit = arabicFont().kit;
  const k = 1 / kit.unitsPerEm;
  let top = 0, bottom = 0;
  for (const r of runs) {
    const { glyphs, positions } = kit.layout(r.text);
    glyphs.forEach((g, i) => {
      const b = g.bbox, up = positions[i].yOffset;
      if (!b || !Number.isFinite(b.maxY) || b.maxY === b.minY) return;
      top = Math.max(top, (b.maxY + up) * k);
      bottom = Math.min(bottom, (b.minY + up) * k);
    });
  }
  return top > bottom ? { top, bottom } : { top: 0.7, bottom: -0.2 };
}
const colorOf = (fill) => (fill || [0, 0, 0]).map((v) => Math.min(1, Math.max(0, Number(v) || 0)));

/**
 * Where a format's texts go. fonts = { r, b, ar? } (pdf-lib fonts). Each returns a "spec" (PDF points):
 *   { ar, font, size, color, lines: [{ text | runs, plain, x, w, base }], anchor: [x, y] }  or null (nothing to write)
 * anchor = the point a text grows / shrinks around when resized on Arrange photos.
 */
function textMaker(fonts) {
  const safe = SAFE(fonts.r);
  // one line (a name, the title, the date): Arabic in Al-Kanz (else the English text), made smaller to fit its
  // width; in a box about one line tall (e.g. a pill around the name) also its height, and centred in it by
  // the letters' real height (so tall / low letters don't cross the box's line)
  const line = (t, value, valueAr, fixed) => { // fixed: the size set on Report settings (pt), else from the format
    const ar = fonts.ar && valueAr ? arabicPlain(valueAr) : "";
    const font = ar ? fonts.ar : t.bold ? fonts.b : fonts.r;
    const runs = ar ? rtlRuns(ar) : null;
    const text = ar ? "" : safe(value);
    if (!ar && !text) return null;
    const width = (sz) => (runs ? runsWidth(font, runs, sz) : font.widthOfTextAtSize(text, sz));
    const ink = inkOf(!!ar, runs);
    const fr = t.frame && t.frame.y1 - t.frame.y0 <= t.size * 3.5 && t.frame.y1 - t.frame.y0 >= t.size * 0.8 ? t.frame : null;
    const room = fr ? (fr.y1 - fr.y0) * 0.84 : Infinity;
    let size = fixed > 0 ? fixed : ar ? t.size * AR_SCALE : t.size;
    while (size > 5 && (width(size) > t.maxW || (ink.top - ink.bottom) * size > room)) size -= 0.5;
    const w = width(size);
    const [cx] = center(t.bbox);
    const x = t.align === "center" ? cx - w / 2 : t.bbox.x0;
    const base = fr ? (fr.y0 + fr.y1) / 2 - ((ink.top + ink.bottom) / 2) * size : t.bbox.y0 + 0.22 * t.size;
    return {
      ar: !!ar, font, size, color: colorOf(t.fill),
      lines: [{ text, runs, plain: ar || text, x, w, base }],
      anchor: [x + w / 2, base + ((ink.top + ink.bottom) / 2) * size],
    };
  };
  // a description: lines wrapped to the box (Arabic from the right), made smaller until it all fits
  const paragraph = (d, value, lang, fixed) => {
    const raw = String(value || "").replace(/\r/g, "").replace(/[ \t]+/g, " ").trim();
    if (!raw) return null;
    const ar = !!(lang !== "en" && fonts.ar && arabicPlain(raw, true));
    const font = ar ? fonts.ar : fonts.r;
    const lineWidth = (l, size) => (ar ? runsWidth(font, rtlRuns(l), size) : font.widthOfTextAtSize(safe(l), size));
    const pad = 4;
    const A = d.area;
    const w = A.x1 - A.x0 - 2 * pad;
    const h = A.y1 - A.y0 - 2 * pad;
    const wrap = (size) => {
      const lines = [];
      for (const para of raw.split("\n")) {
        const words = para.split(" ").filter(Boolean);
        let cur = "";
        for (const word of words) {
          const next = cur ? `${cur} ${word}` : word;
          if (!cur || lineWidth(next, size) <= w) cur = next;
          else { lines.push(cur); cur = word; }
        }
        lines.push(cur);
      }
      return lines;
    };
    let size = fixed > 0 ? fixed : ar ? d.size * AR_SCALE : d.size;
    let lines = wrap(size);
    const fits = () => lines.length * size * LINE <= h && lines.every((l) => lineWidth(l, size) <= w);
    while (size > 5 && !fits()) { size -= 0.5; lines = wrap(size); }
    const out = [];
    const mid = (A.x0 + A.x1) / 2;
    let y = A.y1 - pad - size;
    for (const l of lines) {
      if (y < A.y0 - size) break;
      const lw = l ? lineWidth(l, size) : 0;
      if (l) out.push(ar ? { runs: rtlRuns(l), plain: l, x: d.centered ? mid - lw / 2 : A.x1 - pad - lw, w: lw, base: y } : { text: safe(l), plain: safe(l), x: d.centered ? mid - lw / 2 : A.x0 + pad, w: lw, base: y });
      y -= size * LINE;
    }
    return { ar, font, size, color: colorOf(d.fill), lines: out, anchor: [d.centered ? mid : ar ? A.x1 - pad : A.x0 + pad, A.y1 - pad] };
  };
  return { line, paragraph };
}

/** Moved / resized on Arrange photos: dx, dy in mm (dy down), scale x the size it would have. */
function cleanAdjust(a) {
  if (!a || typeof a !== "object") return null;
  // (not set = as it was: null / "" must not count as 0)
  const n = (v, lo, hi, d) => { if (v == null || v === "") return d; const x = Number(v); return Number.isFinite(x) ? Math.min(hi, Math.max(lo, Math.round(x * 100) / 100)) : d; };
  const out = { dx: n(a.dx, -400, 400, 0), dy: n(a.dy, -400, 400, 0), scale: n(a.scale, 0.3, 3, 1) };
  return out.dx || out.dy || out.scale !== 1 ? out : null;
}
/** A spec resized around its anchor, then moved (the same sums as the preview on Arrange photos). */
function adjustSpec(spec, a) {
  const adj = cleanAdjust(a);
  if (!adj) return spec;
  const k = adj.scale, [ax, ay] = spec.anchor;
  const dx = adj.dx * MM, dy = -adj.dy * MM;
  return {
    ...spec, size: spec.size * k, anchor: [ax + dx, ay + dy],
    lines: spec.lines.map((l) => ({ ...l, x: ax + (l.x - ax) * k + dx, w: l.w * k, base: ay + (l.base - ay) * k + dy })),
  };
}
function drawSpec(page, spec, P) {
  const color = rgb(...spec.color);
  for (const l of spec.lines) {
    if (l.runs) drawRuns(page, spec.font, l.runs, l.x + l.w - P.x, l.base - P.y, spec.size, color);
    else if (l.text) page.drawText(l.text, { x: l.x - P.x, y: l.base - P.y, size: spec.size, font: spec.font, color });
  }
}

async function measureFonts() {
  if (!measuring) {
    measuring = (async () => {
      const doc = await PDFDocument.create();
      const fonts = { r: await doc.embedFont(StandardFonts.Helvetica), b: await doc.embedFont(StandardFonts.HelveticaBold) };
      if (arabicFont()) { doc.registerFontkit(fontkit); fonts.ar = await doc.embedFont(arabicFont().bytes, { subset: true }); }
      return fonts;
    })();
  }
  return measuring;
}

/**
 * For Arrange photos: each place of the format (mm from its top-left: photo boxes, the boxes around its texts) and,
 * for each Jamaat (group i is in place i % places), where its texts go before they are moved / resized; the same for
 * the title and date (mm from the page's top-left). Texts: { font: "kanz" | "helv" | "helvb", size, color,
 * lines: [{ t, x, w, base }], anchor: [x, y], rtl } in mm (y down).
 */
async function arrangeView({ layout, photoSize, groups, heading = {}, categoryNames }) {
  const fonts = await measureFonts();
  const T = textMaker(fonts);
  const mm = (v) => Math.round((v / MM) * 100) / 100;
  const hex = (c) => `#${c.map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("")}`;
  const view = (spec, o) => (!spec ? null : {
    font: spec.ar ? "kanz" : spec.font === fonts.b ? "helvb" : "helv", size: mm(spec.size), color: hex(spec.color), rtl: spec.ar,
    lines: spec.lines.map((l) => ({ t: l.plain, x: mm(l.x - o.x0), w: mm(l.w), base: mm(o.y1 - l.base) })),
    anchor: [mm(spec.anchor[0] - o.x0), mm(o.y1 - spec.anchor[1])],
  });
  const boxView = (b, o) => ({ x: mm(b.x0 - o.x0), y: mm(o.y1 - b.y1), w: mm(b.x1 - b.x0), h: mm(b.y1 - b.y0) });
  const boxesOf = photoBoxes(layout, photoSize);
  const P = layout.page;
  const places = layout.slots.map((s, k) => {
    const texts = [...s.jamaat, ...s.jamiat, ...(s.category || [])];
    const parts = [...boxesOf[k], ...texts.map((t) => t.frame || { ...t.bbox, x1: Math.max(t.bbox.x1, t.bbox.x0 + t.maxW) }), ...(s.description || []).map((d) => d.area)];
    // (a little around it, so the borders of its boxes and what is next to them show too)
    const u = parts.reduce((acc, b) => union(acc, b), null);
    const m = 4 * MM;
    const o = { x0: Math.max(P.x, u.x0 - m), y0: Math.max(P.y, u.y0 - m), x1: Math.min(P.x + P.w, u.x1 + m), y1: Math.min(P.y + P.h, u.y1 + m) };
    return {
      o, w: mm(o.x1 - o.x0), h: mm(o.y1 - o.y0), x: mm(o.x0 - P.x), y: mm(P.y + P.h - o.y1), // (x, y: on the page)
      photos: boxesOf[k].map((b, n) => {
        const im = s.images[n];
        const r = im && im.hasShape ? cornerOf(im.box, im.outline) : 0;
        return { ...boxView(b, o), ...(r > 0.3 ? { r: mm(r) } : {}) };
      }),
      frames: [...texts.map((t) => t.frame).filter(Boolean), ...(s.description || []).map((d) => d.area)].map((b) => boxView(b, o)),
      over: (s.over || []).map((v) => { const r = cornerOf(v.box, { segs: v.outline.segs.map((q) => [q[0], ...q.slice(1).slice(-2)]) }), g = (v.outline.lw || 0) / 2; return { ...boxView({ x0: v.box.x0 - g, y0: v.box.y0 - g, x1: v.box.x1 + g, y1: v.box.y1 + g }, o), ...(r > 0.3 ? { r: mm(r + g) } : {}) }; }), // drawn over the photos
    };
  });
  const S = layout.slots.length;
  const page = { x0: P.x, y1: P.y + P.h };
  return {
    places: places.map(({ o, ...rest }) => rest),
    heading: {
      w: mm(P.w), h: mm(P.h),
      frames: [...(layout.title || []), ...(layout.date || [])].map((t) => t.frame || t.bbox).map((b) => boxView(b, page)),
      title: (layout.title || []).map((t) => view(T.line(t, heading.title, heading.titleLang === "en" ? "" : heading.title), page)).filter(Boolean),
      date: (layout.date || []).map((t) => view(T.line(t, heading.date, heading.dateLang === "en" ? "" : heading.date), page)).filter(Boolean),
    },
    groups: groups.map((g, i) => {
      const s = layout.slots[i % S], o = places[i % S].o;
      return {
        jamaat: s.jamaat.map((t) => view(T.line(t, g.jamaat, g.jamaatAr, textSizes.jamaat), o)).filter(Boolean),
        jamiat: s.jamiat.map((t) => view(T.line(t, g.jamiat, g.jamiatAr), o)).filter(Boolean),
        description: (s.description || []).map((d) => view(T.paragraph(d, g.description, g.descriptionLang, textSizes.description), o)).filter(Boolean),
        // each Category word: for one photo box (`image`), drawn for every category of the Jamaat's photos (the one
        // shown is that of the photo in the box, which can be swapped); else the categories of the chosen photos
        category: (s.category || []).map((t) => (t.image != null
          ? { image: t.image, by: Object.fromEntries((g.allCategories || []).map((c) => [c, view(categoryLine(T, t, [c], categoryNames), o)])) }
          : { image: null, all: view(categoryLine(T, t, g.categories, categoryNames), o) })),
      };
    }),
  };
}

/** The format's page without the placeholder words (what the report is drawn on), for the Arrange photos preview. */
async function designPage(bytes, layout) {
  const v = await variant(bytes, layout, false);
  return v instanceof PDFDocument ? v.save() : v;
}

/**
 * Where each photo goes, for every place (slot) of the format: the Image box drawn in the format (the photo fills it,
 * like a frame in Canva); an Image word with no box around it gets the photo size (mm) set on Formats, centred on it.
 * @returns {{x0:number,y0:number,x1:number,y1:number}[][]}  PDF points, one list per slot
 */
function photoBoxes(layout, photoSize) {
  const W = Math.max(5, Number(photoSize && photoSize.w) || 50) * MM;
  const H = Math.max(5, Number(photoSize && photoSize.h) || 50) * MM;
  return layout.slots.map((s) => s.images.map((im) => {
    if (im.hasShape) return im.box;
    const [cx, cy] = center(im.box);
    return { x0: cx - W / 2, y0: cy - H / 2, x1: cx + W / 2, y1: cy + H / 2 };
  }));
}

/**
 * A photo's crop in its box: zoom 1 = the photo just covers the box (the rest cut off); x, y (0 to 1) = the point of
 * the photo put at the box's centre (0.5, 0.5 = the middle), moved back so the box is always covered.
 * @returns {{x:number,y:number,w:number,h:number}} the photo's place (PDF points, bottom-left corner + size)
 */
function coverPlace(box, iw, ih, crop) {
  const bw = box.x1 - box.x0, bh = box.y1 - box.y0;
  const zoom = Math.min(5, Math.max(1, Number(crop && crop.zoom) || 1));
  const fx = Math.min(1, Math.max(0, crop && Number.isFinite(Number(crop.x)) ? Number(crop.x) : 0.5));
  const fy = Math.min(1, Math.max(0, crop && Number.isFinite(Number(crop.y)) ? Number(crop.y) : 0.5));
  const r = Math.max(bw / iw, bh / ih) * zoom;
  const w = iw * r, h = ih * r;
  const [cx, cy] = center(box);
  const left = Math.min(box.x0, Math.max(box.x1 - w, cx - fx * w));
  const top = Math.max(box.y1, Math.min(box.y0 + h, cy + fy * h)); // y goes up in a PDF; fy counts from the top
  return { x: left, y: top - h, w, h };
}

/**
 * An Image box's outline as drawing commands: moved by (dx, dy) and grown (+) / shrunk (-) by `by` points on each side
 * (scaled around its centre). No outline (a box that isn't one drawn path) = its rectangle.
 */
function outlineOps(box, outline, dx, dy, by, X, Y) {
  const [cx, cy] = center(box);
  const w = box.x1 - box.x0, h = box.y1 - box.y0;
  const sx = w > 0 ? Math.max(0.01, (w + 2 * by) / w) : 1, sy = h > 0 ? Math.max(0.01, (h + 2 * by) / h) : 1;
  const pt = (x, y) => [X(cx + (x - cx) * sx + dx), Y(cy + (y - cy) * sy + dy)];
  if (!outline || !outline.segs || !outline.segs.length) {
    const [x0, y0] = pt(box.x0, box.y0), [x1, y1] = pt(box.x1, box.y1);
    return [rectangle(x0, y0, x1 - x0, y1 - y0)];
  }
  const ops = [];
  for (const g of outline.segs) {
    if (g[0] === "m") ops.push(moveTo(...pt(g[1], g[2])));
    else if (g[0] === "l") ops.push(lineTo(...pt(g[1], g[2])));
    else if (g[0] === "c") ops.push(appendBezierCurve(...pt(g[1], g[2]), ...pt(g[3], g[4]), ...pt(g[5], g[6])));
    else if (g[0] === "h") ops.push(closePath());
  }
  return ops;
}

/** An Image box's corner radius (points): how far from its corner its outline starts on its left side. */
function cornerOf(box, outline) {
  if (!outline || !outline.segs) return 0;
  const ys = [];
  for (const g of outline.segs) for (let k = 1; k + 1 < g.length; k += 2) if (Math.abs(g[k] - box.x0) < 0.6) ys.push(g[k + 1]);
  if (!ys.length) return 0;
  const r = Math.max(0, box.y1 - Math.max(...ys), Math.min(...ys) - box.y0);
  return Math.min(r, (box.x1 - box.x0) / 2, (box.y1 - box.y0) / 2);
}

/**
 * @param {object} o
 * @param {Buffer} o.bytes      the format PDF
 * @param {object} o.layout     from analyze()
 * @param {{w:number,h:number}} o.photoSize  mm
 * @param {{jamiat:string, jamaat:string, photos:any[], crops?:({x,y,zoom}|null)[]}[]} o.groups  one per Jamaat, in order
 *   (crops: how each photo sits in its box, see coverPlace)
 * @param {(photo:any)=>Promise<{bytes:Buffer}|null>} o.loadPhoto  null = draw a grey sample box
 * @param {{title?:string, date?:string, titleLang?:string, dateLang?:string, adjust?:object}} o.heading  printed where
 *   the format has "Title" / "Date" (every page); lang "en" = English, else Lisan ud Dawat; adjust: { title, date }
 *   moved / resized on Arrange photos (see adjustSpec)
 *   (each group may have a description + descriptionLang: printed in its "Description" box, and adjust:
 *   { jamaat, jamiat, description } = its texts moved / resized on Arrange photos)
 * @param {Map<string,string>} [o.categoryNames]  category name -> its Lisan ud Dawat name (Report settings)
 * @returns {Promise<{ bytes: Uint8Array, pages: number, failed: number }>}
 */
async function buildReport({ bytes, layout, photoSize, groups, loadPhoto, title = "Report", heading = {}, categoryNames }) {
  const out = await PDFDocument.create();
  out.setTitle(title);
  out.setCreator("Umoor Sehhat");
  out.setProducer("Umoor Sehhat");
  const [withBoxes, noBoxes] = await Promise.all([variant(bytes, layout, false, layout.remove.over), variant(bytes, layout, true)]);
  // The format's page as it is seen (its MediaBox: a page whose box doesn't start at 0, 0 is moved to 0, 0, like
  // everything drawn on it; pdf-lib's default would leave it unmoved, so photos and names would sit off the design)
  const embedSeen = async (src) => {
    const d = src instanceof PDFDocument ? src : await PDFDocument.load(src, { updateMetadata: false });
    const pg = d.changedPage || d.getPage(0);
    return out.embedPage(pg, { left: P.x, bottom: P.y, right: P.x + P.w, top: P.y + P.h });
  };
  const P = layout.page;
  const A = await embedSeen(withBoxes);
  const B = await embedSeen(noBoxes);
  const fonts = { r: await out.embedFont(StandardFonts.Helvetica), b: await out.embedFont(StandardFonts.HelveticaBold) };
  if (groups.some((g) => arabicOf(g.jamiatAr) || arabicOf(g.jamaatAr) || arabicOf(g.description) || (g.categories || []).some((c) => arabicOf(categoryAr(c, categoryNames)))) || arabicOf(heading.title) || arabicOf(heading.date)) {
    out.registerFontkit(fontkit);
    fonts.ar = await out.embedFont(arabicFont().bytes, { subset: true });
  }
  const T = textMaker(fonts);
  const boxesOf = photoBoxes(layout, photoSize);
  const S = layout.slots.length;
  const pages = Math.max(1, Math.ceil(groups.length / S));
  // The last page may have fewer Jamaats than places: those places are left out (not drawn empty).
  const onLast = groups.length - (pages - 1) * S;
  let Last = B;
  const ending = (layout.lasts || []).find((l) => l.places === onLast); // the format's own page for this many
  if (ending) Last = await embedSeen(await variant(bytes, layout, true, [], ending));
  else if (onLast < S) {
    const drop = layout.slots.slice(Math.max(0, onLast)).flatMap((s) => s.empty || []);
    if (drop.length) Last = await embedSeen(await variant(bytes, layout, true, drop));
  }
  let failed = 0;
  const sample = rgb(0.85, 0.87, 0.9);

  const put = (page, spec, adj) => { if (spec) drawSpec(page, adjustSpec(spec, adj), P); };
  const hAdj = heading.adjust || {};

  for (let p = 0; p < pages; p++) {
    const page = out.addPage([P.w, P.h]);
    if (P.rotate) page.setRotation(degrees(P.rotate));
    const back = p === pages - 1 ? Last : B;
    page.drawPage(back, { x: 0, y: 0 });
    const X = (x) => x - P.x;
    const Y = (y) => y - P.y;
    (layout.title || []).forEach((t) => put(page, T.line(t, heading.title, heading.titleLang === "en" ? "" : heading.title), hAdj.title));
    (layout.date || []).forEach((t) => put(page, T.line(t, heading.date, heading.dateLang === "en" ? "" : heading.date), hAdj.date));
    for (let s = 0; s < S; s++) {
      const g = groups[p * S + s];
      if (!g) continue;
      const slot = layout.slots[s];
      const m = slot.images.length;
      // photos (each fills its box, the rest cut off); a failed photo is left out
      const loaded = [];
      for (const [n, ph] of g.photos.slice(0, m).entries()) {
        const crop = (g.crops && g.crops[n]) || null;
        const category = (g.categories && g.categories[n]) || "";
        if (ph === "sample") { loaded.push({ img: "sample", category }); continue; }
        let img = null;
        try {
          const got = await loadPhoto(ph);
          if (got && got.bytes) {
            const b = new Uint8Array(got.bytes); // a copy: pdf-lib misreads Node's shared buffers
            img = b[0] === 0x89 && b[1] === 0x50 ? await out.embedPng(b) : await out.embedJpg(b);
          }
        } catch { img = null; }
        if (img) loaded.push({ img, crop, category }); else failed++;
      }
      const k = loaded.length;
      const boxes = boxesOf[s];
      const centres = boxes.map((b) => center(b));
      let spots = centres;
      if (k > 0 && k < m) { // fewer photos than boxes: keep their spacing, centred on all the boxes
        const avg = (list, i) => list.reduce((acc, c) => acc + c[i], 0) / list.length;
        const dx = avg(centres, 0) - avg(centres.slice(0, k), 0);
        const dy = avg(centres, 1) - avg(centres.slice(0, k), 1);
        spots = centres.slice(0, k).map(([x, y]) => [x + dx, y + dy]);
      }
      // each photo's box as drawn in the format (background, border, rounded corners), under the photo; moved with
      // it when the photos are centred. A box that isn't one drawn shape: only when every box has its photo (as it is).
      loaded.forEach((_, i) => {
        const im = slot.images[i];
        if (!im || !im.hasShape) return;
        const [dx, dy] = [spots[i][0] - centres[i][0], spots[i][1] - centres[i][1]];
        if (!im.outline && (k !== m || dx || dy)) return;
        const grow = im.outline ? (im.outline.lw || 0) / 2 + 1 : 4;
        page.pushOperators(pushGraphicsState(), ...outlineOps(im.box, im.outline, dx, dy, grow, X, Y), clip(), endPath());
        page.drawPage(A, { x: dx, y: dy });
        page.pushOperators(popGraphicsState());
      });
      loaded.forEach(({ img, crop }, i) => {
        const [cx, cy] = spots[i];
        const bw = boxes[i].x1 - boxes[i].x0, bh = boxes[i].y1 - boxes[i].y0;
        const box = { x0: cx - bw / 2, y0: cy - bh / 2, x1: cx + bw / 2, y1: cy + bh / 2 };
        const im = slot.images[i];
        const outline = im && im.hasShape ? im.outline : null;
        // cut to the box's shape, inside its border (so the border shows all round)
        const cut = outlineOps(boxes[i], outline, cx - centres[i][0], cy - centres[i][1], outline ? -((outline.lw || 0) / 2) : 0, X, Y);
        if (img === "sample") {
          page.pushOperators(pushGraphicsState(), ...cut, clip(), endPath());
          page.drawRectangle({ x: X(box.x0), y: Y(box.y0), width: bw, height: bh, color: sample, borderColor: rgb(0.55, 0.6, 0.68), borderWidth: outline ? 0 : 0.75 });
          page.pushOperators(popGraphicsState());
          const label = `Photo ${i + 1}`;
          const fs = Math.max(6, Math.min(14, bw / 6));
          page.drawText(label, { x: X(cx) - fonts.r.widthOfTextAtSize(label, fs) / 2, y: Y(cy) - fs / 3, size: fs, font: fonts.r, color: rgb(0.3, 0.34, 0.4) });
          return;
        }
        const at = coverPlace(box, img.width, img.height, crop);
        page.pushOperators(pushGraphicsState(), ...cut, clip(), endPath());
        page.drawImage(img, { x: X(at.x), y: Y(at.y), width: at.w, height: at.h });
        page.pushOperators(popGraphicsState());
      });
      // boxes of texts lying over the photos (e.g. a category label): drawn again, over them
      (slot.over || []).forEach((v) => {
        page.pushOperators(pushGraphicsState(), ...outlineOps(v.box, v.outline, 0, 0, (v.outline.lw || 0) / 2, X, Y), clip(), endPath());
        page.drawPage(back, { x: 0, y: 0 });
        page.pushOperators(popGraphicsState());
      });
      // names: the Arabic name in Al-Kanz; the English name when there is no Arabic one
      const adj = g.adjust || {};
      slot.jamaat.forEach((t) => put(page, T.line(t, g.jamaat, g.jamaatAr, textSizes.jamaat), adj.jamaat));
      slot.jamiat.forEach((t) => put(page, T.line(t, g.jamiat, g.jamiatAr), adj.jamiat));
      (slot.description || []).forEach((d) => put(page, T.paragraph(d, g.description, g.descriptionLang, textSizes.description), adj.description));
      // categories: a word for one box shows the category of the photo there (moved with it when the photos are
      // centred); a word for all shows the categories of every photo shown
      (slot.category || []).forEach((t) => {
        if (t.image == null) { put(page, categoryLine(T, t, loaded.map((x) => x.category), categoryNames), adj.category); return; }
        const it = loaded[t.image];
        if (!it || !it.category) return;
        const [dx, dy] = [spots[t.image][0] - centres[t.image][0], spots[t.image][1] - centres[t.image][1]];
        put(page, moveSpec(categoryLine(T, t, [it.category], categoryNames), dx, dy), adj.category);
      });
    }
  }
  return { bytes: await out.save(), pages, failed };
}

/** A spec moved by dx, dy (PDF points). */
function moveSpec(spec, dx, dy) {
  if (!spec || (!dx && !dy)) return spec;
  return { ...spec, anchor: [spec.anchor[0] + dx, spec.anchor[1] + dy], lines: spec.lines.map((l) => ({ ...l, x: l.x + dx, base: l.base + dy })) };
}
const categoryAr = (name, names) => (names && names.get(name)) || name;
/**
 * The categories of some photos, each once, in their order ("Tibb, Riyadah"): in Lisan ud Dawat when each of them has
 * a name the font can show, else all in English.
 */
function categoryLine(T, t, list, names) {
  const en = [...new Set((list || []).filter(Boolean))];
  const ar = en.map((c) => categoryAr(c, names));
  const comma = missingLetters("،").length ? ", " : "، ";
  return T.line(t, en.join(", "), ar.every((c) => arabicPlain(c)) ? ar.join(comma) : "");
}

// Sample heading / description (Arabic, so the Super Admin sees how Media's Arabic text sits on the page)
const SAMPLE_HEADING = { title: "عنوان التقرير", date: "٢٩ ربيع الآخر ١٤٤٨" };
const SAMPLE_CATEGORIES = ["Tibb", "Riyadah", "Nazafat", "Project"];
const SAMPLE_DESC = "هنا يكتب الوصف الذي يكتبه فريق الإعلام لكل جماعة، ويظهر في هذا المكان من التقرير على عدة أسطر حسب طوله.";
/**
 * Sample report for the Super Admin: page 1 every place full, page 2 one photo less (if a Jamaat has 2+ boxes).
 * names = real Jamaats ({jamiat, jamiatAr, jamaat, jamaatAr}) so the Arabic names can be checked; else "Jamaat 1"...
 */
function sampleGroups(layout, names = []) {
  const S = layout.slots.length;
  const nm = (k, extra = "") => (names[k] ? { ...names[k] } : { jamiat: `Jamiat ${k + 1}`, jamaat: `Jamaat ${k + 1}${extra}` });
  const cats = (n) => Array.from({ length: n }, (_, i) => SAMPLE_CATEGORIES[i % SAMPLE_CATEGORIES.length]);
  const one = layout.slots.map((s, k) => ({ ...nm(k), description: SAMPLE_DESC, photos: s.images.map(() => "sample"), categories: cats(s.images.length) }));
  const fewer = layout.slots.some((s) => s.images.length > 1)
    ? layout.slots.map((s, k) => ({ ...nm(S + k, " (fewer photos)"), photos: s.images.slice(1).map(() => "sample"), categories: cats(s.images.length - 1) })).slice(0, Math.max(1, S - 1))
    : [];
  return [...one, ...fewer];
}

/** A plain A4 list of the Jamaats that haven't filled the form (and those that filled without a photo). */
async function notFilledPdf({ title, sections, note }) {
  const doc = await PDFDocument.create();
  doc.setTitle(`${title} - not filled`);
  doc.setCreator("Umoor Sehhat");
  doc.setProducer("Umoor Sehhat");
  const r = await doc.embedFont(StandardFonts.Helvetica);
  const b = await doc.embedFont(StandardFonts.HelveticaBold);
  const safe = SAFE(r);
  const [PW, PH] = [595.28, 841.89];
  const M = 42;
  let page, y;
  const fit = (text, font, size, max) => { let t = safe(text); while (t.length > 1 && font.widthOfTextAtSize(t, size) > max) t = t.slice(0, -2) + "…"; return t; };
  const newPage = () => { page = doc.addPage([PW, PH]); y = PH - M; };
  const line = (text, font, size, x = M, color = rgb(0.1, 0.12, 0.16)) => { page.drawText(fit(text, font, size, PW - M - x), { x, y, size, font, color }); };
  newPage();
  line(title, b, 16); y -= 20;
  if (note) { line(note, r, 9, M, rgb(0.4, 0.43, 0.48)); y -= 22; } else y -= 8;
  const cols = [M, M + 34, M + 34 + 215];
  for (const sec of sections) {
    if (y < M + 60) newPage();
    line(`${sec.title} (${sec.rows.length})`, b, 12); y -= 18;
    if (!sec.rows.length) { line(sec.empty || "None.", r, 10, M, rgb(0.4, 0.43, 0.48)); y -= 24; continue; }
    const head = () => {
      page.drawRectangle({ x: M - 4, y: y - 4, width: PW - 2 * M + 8, height: 16, color: rgb(0.93, 0.94, 0.96) });
      ["#", "Jamiat", "Jamaat"].forEach((h, i) => page.drawText(h, { x: cols[i], y, size: 9, font: b, color: rgb(0.25, 0.28, 0.33) }));
      y -= 18;
    };
    head();
    sec.rows.forEach((row, i) => {
      if (y < M) { newPage(); head(); }
      page.drawText(String(i + 1), { x: cols[0], y, size: 9.5, font: r });
      page.drawText(fit(row.jamiat, r, 9.5, cols[2] - cols[1] - 8), { x: cols[1], y, size: 9.5, font: r });
      page.drawText(fit(row.jamaat, r, 9.5, PW - M - cols[2]), { x: cols[2], y, size: 9.5, font: r });
      y -= 15;
    });
    y -= 16;
  }
  const n = doc.getPageCount();
  doc.getPages().forEach((p, i) => p.drawText(`Page ${i + 1} of ${n}`, { x: PW - M - 60, y: 22, size: 8, font: r, color: rgb(0.5, 0.52, 0.56) }));
  return doc.save();
}

module.exports = {
  setArabicFont, setTextSizes, BUILTIN_FONT_NAME, arabicFontName: () => (arabicFont() ? arabicFont().name : ""),
  arabicFontBytes: () => (arabicFont() ? arabicFont().bytes : null),
  analyze, describe, buildReport, arrangeView, designPage, cleanAdjust, photoBoxes, coverPlace, sampleGroups, notFilledPdf, FormatError, MM, LAYOUT_V, missingLetters, missingLatin, SAMPLE_HEADING, _test: { parseOps, readPage, textRuns, rtlText, arabicOf, rtlRuns } };
