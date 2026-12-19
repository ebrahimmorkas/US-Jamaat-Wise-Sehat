// Report settings: kept in the database (models/ReportSetting.js) and given to the report PDF code
// (services/reportPdf.js), so the font and letter sizes change without a code change.
// ensure() is called before every report request: the settings are read again when they changed (checked at most
// every few seconds; at once on this server after a change).
const { PDFDocument } = require("pdf-lib");
const fontkit = require("@pdf-lib/fontkit");
const ReportSetting = require("../models/ReportSetting");
const R = require("./reportPdf");
const { InputError } = require("../lib/validate");

const KEY = "main";
const CHECK_MS = 5000;
const MAX_FONT_MB = 15;
const SIZE_MIN = 4, SIZE_MAX = 72;
let loaded = -1; // version given to reportPdf
let checkedAt = 0;
let current = null; // the record (without the file)

async function ensure(force) {
  if (!force && Date.now() - checkedAt < CHECK_MS) return current;
  checkedAt = Date.now();
  const s = await ReportSetting.findOne({ key: KEY }).lean();
  const v = s ? s.version || 0 : 0;
  if (v !== loaded) {
    if (s && s.fontName) {
      const f = await ReportSetting.findOne({ key: KEY }).select("+fontFile").lean();
      try { R.setArabicFont(Buffer.from(f.fontFile.buffer || f.fontFile), s.fontName); } catch (err) {
        console.error("[reports] the uploaded font couldn't be read, using Al-Kanz:", err.message);
        R.setArabicFont(null);
      }
    } else R.setArabicFont(null);
    R.setTextSizes({ jamaat: s ? s.jamaatSize : null, description: s ? s.descriptionSize : null });
    loaded = v;
  }
  current = s;
  return s;
}

const out = (s) => ({
  font: s && s.fontName
    ? { custom: true, name: s.fontName, fileName: s.fontFileName || "", size: s.fontSize || 0, at: s.fontAt || null, by: s.fontBy || "" }
    : { custom: false, name: R.BUILTIN_FONT_NAME },
  jamaatSize: s && s.jamaatSize != null ? s.jamaatSize : null,
  descriptionSize: s && s.descriptionSize != null ? s.descriptionSize : null,
  sizeMin: SIZE_MIN, sizeMax: SIZE_MAX, maxFontMb: MAX_FONT_MB,
  updatedAt: s ? s.updatedAt : null, updatedBy: s ? s.updatedBy || "" : "",
});

async function get() { return out(await ensure(true)); }

const sizeOf = (v, label) => {
  if (v === undefined) return undefined;
  if (v === null || v === "") return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < SIZE_MIN || n > SIZE_MAX) throw new InputError(`${label} must be between ${SIZE_MIN} and ${SIZE_MAX} pt (or empty = as in the format).`);
  return Math.round(n * 10) / 10;
};

async function saveSizes(body, by) {
  const set = { updatedBy: by };
  const j = sizeOf(body.jamaatSize, "Jamaat name size"), d = sizeOf(body.descriptionSize, "Description size");
  if (j !== undefined) set.jamaatSize = j;
  if (d !== undefined) set.descriptionSize = d;
  const before = await ReportSetting.findOne({ key: KEY }).lean();
  await ReportSetting.updateOne({ key: KEY }, { $set: set, $inc: { version: 1 } }, { upsert: true });
  return { before: { jamaatSize: before ? before.jamaatSize : null, descriptionSize: before ? before.descriptionSize : null }, settings: await get() };
}

/** A font file the reports can use: TrueType / OpenType, read by the PDF library, with Arabic letters. */
async function checkFont(bytes) {
  if (!Buffer.isBuffer(bytes) || !bytes.length) throw new InputError("Choose the font file (.ttf or .otf).");
  if (bytes.length > MAX_FONT_MB * 1048576) throw new InputError(`The font file is too large (largest ${MAX_FONT_MB} MB).`);
  const sig = bytes.subarray(0, 4).toString("latin1");
  if (!(sig === "\x00\x01\x00\x00" || sig === "OTTO" || sig === "true")) throw new InputError("That file isn't a TrueType / OpenType font. Upload a .ttf or .otf file (not .woff or a .zip).");
  let kit;
  try { kit = fontkit.create(bytes); } catch { throw new InputError("This font file couldn't be read. Try another copy of the font (.ttf or .otf)."); }
  if (!kit.hasGlyphForCodePoint(0x0627) || !kit.hasGlyphForCodePoint(0x0628)) throw new InputError("This font has no Arabic letters, so it can't write Lisan ud Dawat. Choose a font with Arabic letters.");
  try { // the PDF library must be able to put it in a PDF
    const doc = await PDFDocument.create();
    doc.registerFontkit(fontkit);
    const f = await doc.embedFont(bytes, { subset: true });
    doc.addPage().drawText("\u0628\u0633\u0645", { font: f, size: 12 });
    await doc.save();
  } catch { throw new InputError("This font can't be used in a PDF. Try another copy of the font (.ttf or .otf)."); }
  return String(kit.fullName || kit.familyName || kit.postscriptName || "").trim().slice(0, 120) || "Uploaded font";
}

async function saveFont(bytes, fileName, by) {
  const name = await checkFont(bytes);
  const before = await ReportSetting.findOne({ key: KEY }).lean();
  await ReportSetting.updateOne({ key: KEY }, {
    $set: { fontFile: bytes, fontName: name, fontFileName: fileName || "", fontSize: bytes.length, fontBy: by, fontAt: new Date(), updatedBy: by },
    $inc: { version: 1 },
  }, { upsert: true });
  return { before: before && before.fontName ? before.fontName : R.BUILTIN_FONT_NAME, settings: await get() };
}

async function resetFont(by) {
  const before = await ReportSetting.findOne({ key: KEY }).lean();
  await ReportSetting.updateOne({ key: KEY }, {
    $set: { fontName: "", fontFileName: "", fontSize: 0, fontBy: by, fontAt: new Date(), updatedBy: by }, $unset: { fontFile: 1 }, $inc: { version: 1 },
  }, { upsert: true });
  return { before: before && before.fontName ? before.fontName : R.BUILTIN_FONT_NAME, settings: await get() };
}

module.exports = { ensure, get, saveSizes, saveFont, resetFont, MAX_FONT_MB, version: () => loaded, _checkFont: checkFont };
