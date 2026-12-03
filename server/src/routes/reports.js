// Reports: /api/reports
//   Formats (Super Admin, Media): one-page PDFs with "Image" boxes and "Jamiat" / "Jamaat" words.
//     GET  /formats                 list (every role here: to choose one when generating)
//     POST /formats?name=           upload a PDF (body = the file)      PUT /formats/:id  name, photo size
//     PUT  /formats/:id/file        replace the PDF                     DELETE /formats/:id
//     GET  /formats/:id/file        the PDF                             GET /formats/:id/sample  a sample report
//   Photos (Media, Super Admin): choose which photos of each Jamaat go in the report.
//     GET  /forms                   forms with photo questions (every role here)
//     GET  /forms/:code/photos      each Jamaat's photos + the chosen ones
//     PUT  /forms/:code/count       photos per Jamaat          PUT /forms/:code/picks  { jamaat, photos | null }
//     PUT  /forms/:code/heading     { title, date, titleLang, dateLang }   PUT /forms/:code/description  { jamaat, text, lang }
//     (lang: "lud" = Lisan ud Dawat in the Al-Kanz font, "en" = English)
//     POST /forms/:code/photos?jamaat=  add a photo (body = the file)   DELETE /forms/:code/photos/:id  remove one
//     GET  /font                    the Arabic font (so what Media types looks as it will in the report)
//     GET  /photos/:id/file         download one photo
//   Generate (Super Admin, Saheb, JC = own Jamaats, Media):
//     POST /generate { form, format, name } -> { job }    GET /jobs/:id    GET /jobs/:id/:which (photos | not-filled)
//     GET  /history                 reports generated earlier (own; Super Admin: everyone's), to make again
//     POST /check { form, format, period } -> places whose description is missing (asked before Generate)
//   Media never gets the list of Jamaats not filled.
// Forms whose Activities question takes photos: each activity a Jamaat did is its own place in the report (its
// photos, and its description from the Activities module; one typed under "Other activities" has none until
// Media types it). Fortnightly activity reports: one fortnight at a time (?period= / body.period).
// Ids on the website are sealed (never database ids). Reports are made one at a time and kept for 2 hours.
const express = require("express");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { isDbReady } = require("../db");
const { requireAuth, requireRole } = require("../middleware/auth");
const Form = require("../models/Form");
const FormResponse = require("../models/FormResponse");
const FormUpload = require("../models/FormUpload");
const ReportFormat = require("../models/ReportFormat");
const ReportPick = require("../models/ReportPick");
const ReportNote = require("../models/ReportNote");
const ReportRun = require("../models/ReportRun");
const User = require("../models/User");
const Jamaat = require("../models/Jamaat");
const Jamiat = require("../models/Jamiat");
const { audit } = require("../services/audit");
const { InputError, sendError } = require("../lib/validate");
const { notDeleted } = require("../lib/softDelete");
const F = require("../services/forms");
const storage = require("../services/storage");
const R = require("../services/reportPdf");
const ActivityItem = require("../models/ActivityItem");
const { reportPeriod, periodFromKey } = require("../lib/activityWeeks");
const config = require("../config");

const MAX_FORMAT_MB = 12;
const KEEP_HOURS = 2;
const router = express.Router();
router.use(requireAuth, requireRole("superadmin", "saheb", "jc", "media"), (req, res, next) => {
  res.set("Cache-Control", "no-store");
  if (!isDbReady()) return res.status(503).json({ error: "Database is starting, please try again in a moment." });
  next();
});
const admin = requireRole("superadmin", "media"); // formats
const chooser = requireRole("superadmin", "media");

// The format PDF's problems are explained to the Super Admin (400), like other input errors.
const sendFail = (err, res, next) => (err instanceof R.FormatError ? res.status(400).json({ error: err.message }) : sendError(err, res, next));
const clean = (v, n) => String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, n);
const who = (req) => req.user.email;
const fileNameOf = (req) => { try { return clean(decodeURIComponent(req.get("x-file-name") || ""), 200); } catch { return ""; } };
const fileSafe = (s) => clean(s, 80).replace(/[\\/:*?"<>|]+/g, "-") || "report";
const disposition = (kind, name) => `${kind}; filename="${name.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "'")}"; filename*=UTF-8''${encodeURIComponent(name)}`;

// ---------- formats ----------
const formatOut = (f, full) => ({
  id: F.seal(f._id), name: f.name, summary: f.summary || "",
  has: { title: !!(f.layout.title || []).length, date: !!(f.layout.date || []).length, description: f.layout.slots.some((s) => (s.description || []).length) },
  slots: f.layout.slots.length, photos: Math.max(...f.layout.slots.map((s) => s.images.length)),
  ...(full ? {
    fileName: f.fileName || "", size: f.size || 0, photoW: f.photoW, photoH: f.photoH, suggested: f.layout.photoSize,
    page: { w: Math.round(f.layout.page.w / R.MM), h: Math.round(f.layout.page.h / R.MM) },
    updatedAt: f.updatedAt, updatedBy: f.updatedBy || f.createdBy || "",
  } : {}),
});
async function findFormat(id, withFile) {
  const real = F.unseal(id);
  if (!real) throw new InputError("Format not found. Reload the page.", 404);
  const q = ReportFormat.findOne({ _id: real, ...notDeleted() });
  const f = await (withFile ? q.select("+file") : q).lean();
  if (!f) throw new InputError("Format not found. Reload the page.", 404);
  return withFile ? upToDate(f) : f;
}
const pdfBody = express.raw({ type: "application/octet-stream", limit: MAX_FORMAT_MB * 1024 * 1024 });
function readPdf(req) {
  const b = req.body;
  if (!Buffer.isBuffer(b) || !b.length) throw new InputError("Choose the format PDF.");
  if (b.subarray(0, 1024).toString("latin1").indexOf("%PDF-") < 0) throw new InputError("That file isn't a PDF. Upload the format as a PDF.");
  return b;
}
const mmOf = (v, label) => {
  if (v === undefined || v === null || v === "") return undefined;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 5 || n > 600) throw new InputError(`${label} must be between 5 and 600 mm.`);
  return Math.round(n * 10) / 10;
};

/** Formats read by older versions are read again (to find the words added since: Title, Date, Description). */
async function upToDate(f) {
  if (!f || (f.layout && f.layout.v >= R.LAYOUT_V)) return f;
  const withFile = f.file ? f : await ReportFormat.findById(f._id).select("+file").lean();
  try {
    const layout = await R.analyze(Buffer.from(withFile.file.buffer || withFile.file));
    await ReportFormat.updateOne({ _id: f._id }, { $set: { layout, summary: R.describe(layout) } });
    return { ...f, layout, summary: R.describe(layout) };
  } catch { return f; } // kept as it was
}

router.get("/formats", async (req, res, next) => {
  try {
    const list = await Promise.all((await ReportFormat.find(notDeleted()).sort({ name: 1 }).lean()).map(upToDate));
    res.json({ formats: list.map((f) => formatOut(f, req.user.role === "superadmin" || req.user.role === "media")), maxMb: MAX_FORMAT_MB });
  } catch (err) { next(err); }
});

router.post("/formats", admin, pdfBody, async (req, res, next) => {
  try {
    const name = clean(req.query.name, 120);
    if (!name) throw new InputError("Give the format a name.");
    const bytes = readPdf(req);
    const layout = await R.analyze(bytes);
    const f = await ReportFormat.create({
      name, fileName: fileNameOf(req), size: bytes.length, file: bytes, layout, summary: R.describe(layout),
      photoW: layout.photoSize.w, photoH: layout.photoSize.h, createdBy: who(req),
    });
    audit(req, "report_format_saved", { target: { type: "report_format", id: String(f._id), label: name }, details: { added: true, summary: f.summary } });
    res.status(201).json({ format: formatOut(f.toObject(), true) });
  } catch (err) { sendFail(err, res, next); }
});

router.put("/formats/:id", admin, async (req, res, next) => {
  try {
    const f = await findFormat(req.params.id);
    const b = req.body || {};
    const set = { updatedBy: who(req) };
    if (b.name !== undefined) { set.name = clean(b.name, 120); if (!set.name) throw new InputError("Give the format a name."); }
    const w = mmOf(b.photoW, "Photo width"), h = mmOf(b.photoH, "Photo height");
    if (w !== undefined) set.photoW = w;
    if (h !== undefined) set.photoH = h;
    const u = await ReportFormat.findByIdAndUpdate(f._id, { $set: set }, { new: true }).lean();
    audit(req, "report_format_saved", { target: { type: "report_format", id: String(f._id), label: u.name }, details: { name: u.name, photoW: u.photoW, photoH: u.photoH } });
    res.json({ format: formatOut(u, true) });
  } catch (err) { sendFail(err, res, next); }
});

router.put("/formats/:id/file", admin, pdfBody, async (req, res, next) => {
  try {
    const f = await findFormat(req.params.id);
    const bytes = readPdf(req);
    const layout = await R.analyze(bytes);
    const u = await ReportFormat.findByIdAndUpdate(f._id, { $set: {
      file: bytes, size: bytes.length, fileName: fileNameOf(req), layout, summary: R.describe(layout),
      photoW: layout.photoSize.w, photoH: layout.photoSize.h, updatedBy: who(req),
    } }, { new: true }).lean();
    audit(req, "report_format_saved", { target: { type: "report_format", id: String(f._id), label: u.name }, details: { newFile: true, summary: u.summary } });
    res.json({ format: formatOut(u, true) });
  } catch (err) { sendFail(err, res, next); }
});

router.delete("/formats/:id", admin, async (req, res, next) => {
  try {
    const f = await findFormat(req.params.id);
    await ReportFormat.updateOne({ _id: f._id }, { $set: { status: "D", deletedAt: new Date(), deletedBy: who(req) } });
    audit(req, "report_format_deleted", { target: { type: "report_format", id: String(f._id), label: f.name } });
    res.json({ ok: true });
  } catch (err) { sendFail(err, res, next); }
});

router.get("/formats/:id/file", admin, async (req, res, next) => {
  try {
    const f = await findFormat(req.params.id, true);
    res.set("Content-Type", "application/pdf");
    res.set("Content-Disposition", disposition("attachment", f.fileName || `${fileSafe(f.name)}.pdf`));
    res.send(Buffer.from(f.file.buffer || f.file));
  } catch (err) { sendFail(err, res, next); }
});

// A sample: every place filled with grey "Photo" boxes and "Jamaat 1", "Jamiat 1"... (+ a page with fewer photos).
router.get("/formats/:id/sample", admin, async (req, res, next) => {
  try {
    const f = await findFormat(req.params.id, true);
    const w = mmOf(req.query.w, "Photo width") || f.photoW, h = mmOf(req.query.h, "Photo height") || f.photoH;
    const out = await R.buildReport({ bytes: Buffer.from(f.file.buffer || f.file), layout: f.layout, photoSize: { w, h }, groups: R.sampleGroups(f.layout, await sampleNames(f.layout)), loadPhoto: async () => null, title: `${f.name} - sample`, heading: R.SAMPLE_HEADING });
    res.set("Content-Type", "application/pdf");
    res.set("Content-Disposition", disposition("attachment", `${fileSafe(f.name)} - sample.pdf`));
    res.send(Buffer.from(out.bytes));
  } catch (err) { sendFail(err, res, next); }
});

/** Real Jamaats with Arabic names for the sample (so the Arabic font and sizes can be checked). */
async function sampleNames(layout) {
  const need = layout.slots.length * 2;
  const jms = await Jamaat.find({ isActive: true, ...notDeleted(), nameAr: { $nin: ["", null] } }).select("name nameAr jamiat").sort({ name: 1 }).limit(need).lean();
  const jts = new Map((await Jamiat.find({ _id: { $in: jms.map((j) => j.jamiat) } }).select("name nameAr").lean()).map((j) => [String(j._id), j]));
  return jms.map((j) => { const jt = jts.get(String(j.jamiat)) || {}; return { jamiat: jt.name || "", jamiatAr: jt.nameAr || "", jamaat: j.name, jamaatAr: j.nameAr }; });
}

// ---------- forms and their photos ----------
const stagesFor = (req) => (req.user.role === "superadmin" ? ["testing", "published", "closed"] : ["published", "closed"]);
const photoFields = (form) => form.fields.filter((x) => x.type === "image" || (x.type === "activity" && !x.hidden && x.actPhotos > 0));
/** The Activities question with photos: then each activity is its own place in the report. */
const activityField = (form) => form.fields.find((x) => x.type === "activity" && !x.hidden && x.actPhotos > 0) || null;
const HAS_ARABIC = /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/;

// A place on the website: the sealed Jamaat + "." + which of its places (see ReportPick.item).
const ITEM_RE = /^(|p:\d{4}-\d{2}-w(12|34)|[a-f0-9]{8})$/;
const placeId = (x) => `${F.seal(x.jamaat._id)}.${x.item}`;
function readPlace(v) {
  const s = String(v || "");
  const i = s.indexOf(".");
  const jamaat = F.unseal(i < 0 ? s : s.slice(0, i));
  const item = i < 0 ? "" : s.slice(i + 1);
  if (!jamaat || !ITEM_RE.test(item)) throw new InputError("Jamaat not found. Reload the page.", 404);
  return { jamaat, item };
}
async function findPlace(req, form, v) {
  const { jamaat, item } = readPlace(v);
  const { places } = await placesOf(req, form);
  const x = places.find((e) => e.filled && String(e.jamaat._id) === jamaat && e.item === item);
  if (!x) throw new InputError("Jamaat not found. Reload the page.", 404);
  return x;
}
const placeWhat = (x) => ({ jamaat: x.jamaat.name, jamiat: x.jamaat.jamiat, ...(x.activity ? { activity: x.activity.name } : {}), ...(x.period ? { period: x.period } : {}) });
const placeLabel = (x) => `${x.jamaat.name}${x.activity ? ` · ${x.activity.name}` : ""}`;

/** Fortnightly report: the fortnights it has responses for (newest first) and the one asked for. */
const periodOfResponse = (r) => r.period || reportPeriod(r.createdAt).key;
function periodsOut(keys) {
  return keys.map((k) => { const p = periodFromKey(k); return p ? { key: k, label: p.label, range: p.range } : null; }).filter(Boolean);
}

async function findForm(req, code) {
  if (!F.isCode(code)) throw new InputError("Form not found.", 404);
  const f = await Form.findOne({ code, stage: { $in: stagesFor(req) }, ...notDeleted() }).lean();
  if (!f || !photoFields(f).length) throw new InputError("Form not found. Reload the page.", 404);
  return f;
}

/** Active Jamaats this person may see (JC: theirs inside their Jamiats), with the Jamiat name, Jamiat then Jamaat A-Z. */
async function jamaatsInScope(req) {
  const jts = await Jamiat.find({ isActive: true, ...notDeleted() }).select("name nameAr").lean();
  const q = { isActive: true, ...notDeleted(), jamiat: { $in: jts.map((j) => j._id) } };
  if (req.user.role === "jc") {
    const u = await User.findById(req.user.id).select("jamiats jamaats").lean();
    const allowed = new Set(((u && u.jamiats) || []).map(String));
    q._id = { $in: (u && u.jamaats) || [] };
    q.jamiat = { $in: jts.filter((j) => allowed.has(String(j._id))).map((j) => j._id) };
  }
  const jms = await Jamaat.find(q).select("name nameAr jamiat").lean();
  const jtOf = new Map(jts.map((j) => [String(j._id), j]));
  return jms.map((j) => { const jt = jtOf.get(String(j.jamiat)) || {}; return { _id: j._id, name: j.name, nameAr: j.nameAr || "", jamiat: jt.name || "", jamiatAr: jt.nameAr || "" }; })
    .sort((a, b) => a.jamiat.localeCompare(b.jamiat) || a.name.localeCompare(b.name));
}

/**
 * The report's places, Jamiat then Jamaat A-Z: { places, periods, period }.
 *   A normal form: one place per Jamaat (its photos: responses oldest first, then the photo questions in order).
 *   A Fortnightly activity report: the same, for one fortnight (`period`; none = every fortnight, one place each).
 *   An Activities question with photos: one place per activity a Jamaat did (its photos; its description from the
 *   Activities module, or what Media typed; an "Other" activity has none until Media types it).
 * Each place: { jamaat, item, filled, photos, chosen, picked, pickedBy, activity, description, descriptionLang,
 *   descFrom: "media" | "activity" | "", missing, period }. Jamaats that haven't filled: one place, filled: false.
 */
async function placesOf(req, form, { period } = {}) {
  const jms = await jamaatsInScope(req);
  const fortnightly = form.kind === "fortnightly";
  const actField = activityField(form);
  let responses = await FormResponse.find({ form: form._id, isTest: false, jamaat: { $in: jms.map((j) => j._id) } })
    .sort({ createdAt: 1 }).select("jamaat answers createdAt period").lean();
  for (const r of responses) r._period = fortnightly ? periodOfResponse(r) : "";
  const periods = fortnightly ? [...new Set(responses.map((r) => r._period))].sort().reverse() : [];
  if (fortnightly && period) responses = responses.filter((r) => r._period === period);
  const imageFields = form.fields.filter((x) => x.type === "image");
  const ids = [];
  for (const r of responses) {
    const a = r.answers || {};
    if (actField) for (const e of F.activityEntries(a[actField.key])) for (const p of e.photos) { if (p && p.upload) ids.push(p.upload); }
    else for (const fl of imageFields) for (const x of a[fl.key] || []) if (x && x.upload) ids.push(x.upload);
  }
  const jmIds = jms.map((j) => j._id);
  const [ups, added, picks, notes] = await Promise.all([
    FormUpload.find({ _id: { $in: ids }, form: form._id, kind: "image", response: { $ne: null }, reportStatus: { $ne: "D" } }).select("fileId filePath url endpoint name type size response createdAt").lean(),
    FormUpload.find({ form: form._id, report: true, kind: "image", jamaat: { $in: jmIds }, reportStatus: { $ne: "D" } })
      .sort({ createdAt: 1 }).select("fileId filePath url endpoint name type size jamaat item addedBy createdAt").lean(),
    ReportPick.find({ form: form._id, jamaat: { $in: jmIds } }).lean(),
    ReportNote.find({ form: form._id, jamaat: { $in: jmIds } }).select("jamaat item text lang").lean(),
  ]);
  const k2 = (jamaat, item) => `${jamaat}|${item || ""}`;
  const noteOf = new Map(notes.map((n) => [k2(n.jamaat, n.item), n]));
  const pickOf = new Map(picks.map((p) => [k2(p.jamaat, p.item), p]));
  const upOf = new Map(ups.map((u) => [String(u._id), u]));
  const count = form.reportPhotos || 2;
  // the activities' descriptions (as they are now in the Activities module)
  const actIds = [];
  if (actField) for (const r of responses) for (const e of F.activityEntries((r.answers || {})[actField.key])) if (e.act && /^[a-f0-9]{24}$/.test(String(e.act))) actIds.push(e.act);
  const descOf = new Map((actIds.length ? await ActivityItem.find({ _id: { $in: actIds } }).select("description").lean() : []).map((x) => [String(x._id), x.description || ""]));

  const place = (j, item, photos, extra = {}) => {
    for (const u of added) if (String(u.jamaat) === String(j._id) && (u.item || "") === item) photos.push({ ...u, field: "Added on Choose photos", at: u.createdAt, added: true });
    const pick = pickOf.get(k2(j._id, item));
    const have = new Set(photos.map((p) => String(p._id)));
    const chosen = pick ? pick.uploads.map(String).filter((id) => have.has(id)).slice(0, count) : photos.slice(0, count).map((p) => String(p._id));
    const note = noteOf.get(k2(j._id, item));
    let description = (note && note.text) || "";
    let descriptionLang = (note && note.lang) || "lud";
    let descFrom = description ? "media" : "";
    const autoDesc = extra.activity && extra.activity.act ? (descOf.get(String(extra.activity.act)) || "").trim() : "";
    if (!description && autoDesc) { description = autoDesc; descriptionLang = HAS_ARABIC.test(autoDesc) ? "lud" : "en"; descFrom = "activity"; }
    return {
      jamaat: j, item, filled: true, photos, chosen, picked: !!pick, activity: null, period: "", ...extra,
      description, descriptionLang, descFrom, autoDesc, missing: !!extra.activity && !description,
      pickedBy: pick && pick.by ? pick.by.name || ROLE_NAME[pick.by.role] || "Media" : "", // a name, never a Gmail
    };
  };
  const places = [];
  for (const j of jms) {
    const mine = responses.filter((r) => String(r.jamaat) === String(j._id));
    if (!mine.length) { if (!fortnightly || period) places.push({ jamaat: j, item: "", filled: false, photos: [], chosen: [] }); continue; }
    if (actField) {
      let any = false;
      for (const r of mine) {
        for (const e of F.activityEntries((r.answers || {})[actField.key])) {
          if (!e.k) continue; // an answer from before activities had their own places
          any = true;
          const photos = e.photos.map((p) => p && p.upload && upOf.get(String(p.upload))).filter((u) => u && String(u.response) === String(r._id))
            .map((u) => ({ ...u, field: e.name, at: r.createdAt }));
          places.push(place(j, e.k, photos, { activity: { name: e.name, other: !!e.other, category: e.category || "", week: e.week || null, act: e.act || null }, period: r._period }));
        }
      }
      if (!any) places.push({ jamaat: j, item: "", filled: true, noActivity: true, photos: [], chosen: [], period: mine[mine.length - 1]._period });
      continue;
    }
    const groups = fortnightly && !period ? [...new Set(mine.map((r) => r._period))] : [fortnightly ? period : ""];
    for (const g of groups) {
      const photos = [];
      for (const r of mine) {
        if (fortnightly && r._period !== g) continue;
        for (const fl of imageFields) {
          for (const a of (r.answers || {})[fl.key] || []) {
            const u = a && a.upload && upOf.get(String(a.upload));
            if (u && String(u.response) === String(r._id)) photos.push({ ...u, field: fl.label, at: r.createdAt });
          }
        }
      }
      places.push(place(j, fortnightly ? `p:${g}` : "", photos, { period: g }));
    }
  }
  return { places, periods, period: period || "" };
}

/** The fortnight asked for (a Fortnightly activity report): the one given, or the newest with responses. */
async function periodFor(req, form, asked) {
  if (form.kind !== "fortnightly") return "";
  if (asked && periodFromKey(asked)) return String(asked);
  const { periods } = await placesOf(req, form);
  return periods[0] || reportPeriod().key;
}

const ROLE_NAME = { media: "Media", superadmin: "Super Admin" };
const photoOut = (p) => ({ id: F.seal(p._id), name: p.name || "photo", field: p.field, at: p.at, added: !!p.added, thumb: thumb(p), url: storage.signedUrl(p) });
const thumb = (u) => storage.variantUrl(u, { w: 360, h: 360 });

router.get("/forms", async (req, res, next) => {
  try {
    const forms = await Form.find({ stage: { $in: stagesFor(req) }, $or: [{ "fields.type": "image" }, { "fields.actPhotos": { $gt: 0 } }], ...notDeleted() }).sort({ startAt: -1 }).lean();
    const list = forms.filter((f) => photoFields(f).length);
    // Fortnightly reports: the fortnights each has responses for (to choose one when generating)
    const fort = list.filter((f) => f.kind === "fortnightly");
    const rs = fort.length ? await FormResponse.find({ form: { $in: fort.map((f) => f._id) }, isTest: false }).select("form period createdAt").lean() : [];
    const keysOf = new Map();
    for (const r of rs) { const k = String(r.form); if (!keysOf.has(k)) keysOf.set(k, new Set()); keysOf.get(k).add(periodOfResponse(r)); }
    res.json({
      forms: list.map((f) => ({
        code: f.code, title: f.title, status: f.stage, state: F.stateOf(f), startAt: f.startAt, endAt: f.endAt, photosPerJamaat: f.reportPhotos || 2,
        kind: f.kind || "normal", byActivity: !!activityField(f),
        ...(f.kind === "fortnightly" ? { periods: periodsOut([...(keysOf.get(String(f._id)) || [])].sort().reverse()) } : {}),
      })),
    });
  } catch (err) { next(err); }
});

router.get("/forms/:code/photos", chooser, async (req, res, next) => {
  try {
    const form = await findForm(req, req.params.code);
    const period = await periodFor(req, form, req.query.period);
    const { places: list, periods } = await placesOf(req, form, { period });
    const filled = list.filter((x) => x.filled && !x.noActivity);
    res.json({
      form: {
        code: form.code, title: form.title, status: form.stage, photosPerJamaat: form.reportPhotos || 2,
        kind: form.kind || "normal", byActivity: !!activityField(form), period, periods: periodsOut(periods.includes(period) || !period ? periods : [period, ...periods]),
        reportTitle: form.reportTitle || "", reportDate: form.reportDate || "", titleLang: form.reportTitleLang || "lud", dateLang: form.reportDateLang || "lud",
      },
      maxPhotoMb: config.forms.maxMb.image, photoExt: config.forms.extensions.image,
      ...(req.user.role === "media" ? {} : { notFilled: list.filter((x) => !x.filled).length }),
      noActivity: list.filter((x) => x.noActivity).length,
      jamaats: filled.map((x) => ({
        id: placeId(x), jamiat: x.jamaat.jamiat, name: x.jamaat.name, picked: x.picked, pickedBy: x.pickedBy,
        description: x.description, descriptionLang: x.descriptionLang, descFrom: x.descFrom, missing: x.missing, autoDescription: x.autoDesc || "",
        ...(x.activity ? { activity: { name: x.activity.name, other: x.activity.other, category: x.activity.category, week: x.activity.week } } : {}),
        chosen: x.chosen.map((id) => x.photos.findIndex((p) => String(p._id) === id)),
        photos: x.photos.map(photoOut),
      })),
    });
  } catch (err) { sendFail(err, res, next); }
});

router.put("/forms/:code/count", chooser, async (req, res, next) => {
  try {
    const form = await findForm(req, req.params.code);
    const n = Number((req.body || {}).count);
    if (!Number.isInteger(n) || n < 1 || n > 10) throw new InputError("Type how many photos each Jamaat gets (1 to 10).");
    await Form.updateOne({ _id: form._id }, { $set: { reportPhotos: n } });
    audit(req, "report_photos_chosen", { target: { type: "form", id: String(form._id), label: form.title }, details: { photosPerJamaat: n, before: form.reportPhotos || 2 } });
    res.json({ photosPerJamaat: n });
  } catch (err) { sendFail(err, res, next); }
});

// photos: sealed photo ids in order (at most "photos per Jamaat"); null = back to the first photos.
router.put("/forms/:code/picks", chooser, async (req, res, next) => {
  try {
    const form = await findForm(req, req.params.code);
    const b = req.body || {};
    const entry = await findPlace(req, form, b.jamaat);
    const at = { form: form._id, jamaat: entry.jamaat._id, item: entry.item };
    const count = form.reportPhotos || 2;
    let label;
    if (b.photos === null) {
      await ReportPick.deleteOne(at);
      label = "first photos";
    } else {
      if (!Array.isArray(b.photos)) throw new InputError("Choose the photos.");
      const ids = [...new Set(b.photos.map((x) => F.unseal(x)))];
      if (ids.some((x) => !x)) throw new InputError("A photo was not found. Reload the page.", 404);
      if (ids.length > count) throw new InputError(`Choose at most ${count} photo${count === 1 ? "" : "s"} (photos per Jamaat).`);
      const have = new Set(entry.photos.map((p) => String(p._id)));
      if (ids.some((x) => !have.has(x))) throw new InputError("A photo was not found. Reload the page.", 404);
      await ReportPick.updateOne(at,
        { $set: { uploads: ids, by: { email: req.user.email, name: req.user.name || "", role: req.user.role } } }, { upsert: true });
      label = `${ids.length} chosen`;
    }
    audit(req, "report_photos_chosen", { target: { type: "form", id: String(form._id), label: form.title }, details: { ...placeWhat(entry), photos: label } });
    res.json({ ok: true });
  } catch (err) { sendFail(err, res, next); }
});

// Text Media types for the report must be drawable: Lisan ud Dawat in the Al-Kanz font, English in the English font.
const langOf = (v) => (v === "en" ? "en" : "lud");
function checkLetters(text, what, lang = "lud") {
  if (lang === "en") {
    const bad = R.missingLatin(text);
    if (bad.length) throw new InputError(`${what} is set to English, but it has ${bad.slice(0, 8).join(" ")}. Choose Lisan ud Dawat for text in Lisan ud Dawat or Arabic.`);
    return;
  }
  const bad = R.missingLetters(text);
  if (bad.length) throw new InputError(`${what}: the report's Arabic font (Al-Kanz) can't show ${bad.slice(0, 8).join(" ")}. Type ${bad.length === 1 ? "it" : "them"} as you would in Al-Kanz.`);
}
const MAX_DESC = 1000;

// The report's heading: printed on every page where the format has "Title" and "Date".
router.put("/forms/:code/heading", chooser, async (req, res, next) => {
  try {
    const form = await findForm(req, req.params.code);
    const b = req.body || {};
    const title = clean(b.title, 150);
    const date = clean(b.date, 80);
    const titleLang = langOf(b.titleLang), dateLang = langOf(b.dateLang);
    checkLetters(title, "Title", titleLang);
    checkLetters(date, "Date", dateLang);
    const before = { title: form.reportTitle || "", date: form.reportDate || "", titleLang: form.reportTitleLang || "lud", dateLang: form.reportDateLang || "lud" };
    await Form.updateOne({ _id: form._id }, { $set: { reportTitle: title, reportDate: date, reportTitleLang: titleLang, reportDateLang: dateLang } });
    audit(req, "report_heading_saved", { target: { type: "form", id: String(form._id), label: form.title }, details: { title, date, titleLang, dateLang, before } });
    res.json({ reportTitle: title, reportDate: date, titleLang, dateLang });
  } catch (err) { sendFail(err, res, next); }
});

// A Jamaat's description (Lisan ud Dawat or English): printed in its "Description" box. Empty = no description.
router.put("/forms/:code/description", chooser, async (req, res, next) => {
  try {
    const form = await findForm(req, req.params.code);
    const b = req.body || {};
    const entry = await findPlace(req, form, b.jamaat);
    const text = String(b.text == null ? "" : b.text).replace(/\r\n?/g, "\n").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
    if (text.length > MAX_DESC) throw new InputError(`The description is too long (at most ${MAX_DESC} letters).`);
    const lang = langOf(b.lang);
    checkLetters(text, "Description", lang);
    // the language is kept with an empty description too (it is what Media chose for this Jamaat)
    // An activity's place: empty = the activity's own description (Activities module) again.
    await ReportNote.updateOne({ form: form._id, jamaat: entry.jamaat._id, item: entry.item },
      { $set: { text, lang, by: { email: req.user.email, name: req.user.name || "", role: req.user.role } } }, { upsert: true });
    audit(req, "report_description_saved", { target: { type: "form", id: String(form._id), label: form.title }, details: { ...placeWhat(entry), letters: text.length, lang, before: entry.descFrom === "media" ? entry.description.length : 0 } });
    const now = (await findPlace(req, form, b.jamaat));
    res.json({ description: now.description, lang: now.descriptionLang, descFrom: now.descFrom, missing: now.missing });
  } catch (err) { sendFail(err, res, next); }
});

// Media adds a photo for a Jamaat (it goes after the Jamaat's own photos).
const photoBody = express.raw({ type: "application/octet-stream", limit: Math.round(config.forms.maxMb.image * 1024 * 1024) });
router.post("/forms/:code/photos", chooser, photoBody, async (req, res, next) => {
  try {
    const form = await findForm(req, req.params.code);
    const entry = await findPlace(req, form, req.query.jamaat);
    const fileName = fileNameOf(req) || "photo.jpg";
    const mb = config.forms.maxMb.image;
    const { ext, type } = F.checkUpload(req.body, fileName, { kind: "image", ext: config.forms.extensions.image, maxBytes: Math.round(mb * 1024 * 1024), maxMb: mb });
    const kept = await storage.uploadImage(req.body, { fileName: `report.${ext}`, type, folder: `${config.forms.folder}/${form._id}` });
    const up = await FormUpload.create({
      form: form._id, field: "report", kind: "image", ...kept, name: fileName, size: req.body.length, type,
      report: true, jamaat: entry.jamaat._id, ...(entry.item ? { item: entry.item } : {}), addedBy: { email: req.user.email, name: req.user.name || "", role: req.user.role },
    });
    audit(req, "report_photo_added", { target: { type: "form", id: String(form._id), label: form.title }, details: { ...placeWhat(entry), file: fileName } });
    res.status(201).json({ photo: photoOut({ ...up.toObject(), field: "Added on Choose photos", at: up.createdAt, added: true }) });
  } catch (err) { sendFail(err, res, next); }
});

// Media removes a photo from Choose photos and reports (kept in the database, marked deleted).
router.delete("/forms/:code/photos/:id", chooser, async (req, res, next) => {
  try {
    const form = await findForm(req, req.params.code);
    const id = F.unseal(req.params.id);
    const entry = id && (await placesOf(req, form)).places.find((x) => x.filled && x.photos.some((p) => String(p._id) === id));
    if (!entry) throw new InputError("Photo not found. Reload the page.", 404);
    const p = entry.photos.find((x) => String(x._id) === id);
    await FormUpload.updateOne({ _id: id }, { $set: { reportStatus: "D", reportDeletedAt: new Date(), reportDeletedBy: who(req) } });
    await ReportPick.updateOne({ form: form._id, jamaat: entry.jamaat._id, item: entry.item }, { $pull: { uploads: p._id } });
    audit(req, "report_photo_deleted", { target: { type: "form", id: String(form._id), label: form.title }, details: { ...placeWhat(entry), file: p.name || "", added: !!p.added } });
    res.json({ ok: true });
  } catch (err) { sendFail(err, res, next); }
});

// The Arabic font, for the boxes where Media types (Al-Kanz letters look different in other fonts).
router.get("/font", async (req, res, next) => {
  try {
    const file = R.arabicFontFile();
    if (!file) return res.status(404).end();
    res.set("Cache-Control", "private, max-age=86400");
    res.type("font/ttf").sendFile(path.resolve(file));
  } catch (err) { next(err); }
});

router.get("/photos/:id/file", chooser, async (req, res, next) => {
  try {
    const id = F.unseal(req.params.id);
    if (!id) throw new InputError("Photo not found.", 404);
    const u = await FormUpload.findOne({ _id: id, kind: "image", reportStatus: { $ne: "D" }, $or: [{ response: { $ne: null } }, { report: true }] }).lean();
    const r = u && (u.report ? { jamaat: u.jamaat, form: u.form } : await FormResponse.findOne({ _id: u.response, isTest: false }).select("jamaat form").lean());
    const form = r && await Form.findOne({ _id: r.form, stage: { $in: stagesFor(req) }, ...notDeleted() }).select("title").lean();
    if (!form) throw new InputError("Photo not found.", 404);
    const got = await fetchPhoto(u, 0);
    const jm = await Jamaat.findById(r.jamaat).select("name").lean();
    const ext = (u.name || "").match(/\.[A-Za-z0-9]{1,5}$/);
    const name = `${fileSafe(jm ? jm.name : "Jamaat")} - ${fileSafe((u.name || "photo").replace(/\.[^.]+$/, ""))}${ext ? ext[0] : ".jpg"}`;
    audit(req, "report_photo_downloaded", { target: { type: "form", id: String(r.form), label: form.title }, details: { jamaat: jm ? jm.name : "", file: u.name || "" } });
    res.set("Content-Type", got.type || u.type || "application/octet-stream");
    res.set("Content-Disposition", disposition("attachment", name));
    res.send(got.bytes);
  } catch (err) { sendFail(err, res, next); }
});

/** A photo from wherever it was saved. px > 0: made smaller (as a JPEG) for the report. */
async function fetchPhoto(u, px) {
  return storage.readFile(u, px ? { w: px, h: px, jpg: true, quality: 82 } : null);
}

// ---------- generating ----------
const DIR = path.join(os.tmpdir(), "umoor-reports");
const jobs = new Map(); // id -> job (kept KEEP_HOURS)
let queue = Promise.resolve(); // one report at a time (memory)

function sweep() {
  const old = Date.now() - KEEP_HOURS * 3600 * 1000;
  for (const [id, j] of jobs) {
    if (j.createdAt < old) {
      for (const f of Object.values(j.files || {})) fs.promises.unlink(f.path).catch(() => {});
      jobs.delete(id);
    }
  }
}
setInterval(sweep, 10 * 60 * 1000).unref();

const jobOut = (j) => ({
  id: j.id, status: j.status, step: j.step, done: j.done, total: j.total, error: j.error || "",
  form: j.formTitle, format: j.formatName, createdAt: j.createdAt,
  files: Object.fromEntries(Object.entries(j.files || {}).map(([k, f]) => [k, { name: f.name, pages: f.pages, size: f.size }])),
  period: j.periodLabel || "", missing: j.missing || 0,
  failed: j.failed || 0, jamaats: j.jamaats || 0, photos: j.photos || 0, notFilled: j.notFilled == null ? null : j.notFilled, noPhoto: j.noPhoto || 0,
});

async function runJob(job, { req, form, format, fileName, period }) {
  job.status = "running";
  job.step = "Reading the responses";
  const { places: list } = await placesOf(req, form, { period });
  const filled = list.filter((x) => x.filled && !x.noActivity);
  const slots = format.layout.slots;
  const maxPer = Math.max(...slots.map((s) => s.images.length));
  const upOf = new Map(filled.flatMap((x) => x.photos.map((p) => [String(p._id), p])));
  const groups = filled.map((x) => ({ jamiat: x.jamaat.jamiat, jamiatAr: x.jamaat.jamiatAr, jamaat: x.jamaat.name, jamaatAr: x.jamaat.nameAr, description: x.description, descriptionLang: x.descriptionLang, photos: x.chosen.slice(0, maxPer).map((id) => upOf.get(id)) }))
    .filter((g) => g.photos.length);
  const noPhoto = [...filled.filter((x) => !x.chosen.length), ...list.filter((x) => x.noActivity)];
  const notFilled = list.filter((x) => !x.filled);
  // Each Jamaat's place on the page decides how many of its photos fit (extra ones are left out).
  groups.forEach((g, i) => { g.photos = g.photos.slice(0, slots[i % slots.length].images.length); });
  job.total = groups.reduce((n, g) => n + g.photos.length, 0);
  job.done = 0;
  job.jamaats = groups.length;
  const media = req.user.role === "media"; // Media doesn't get the list of Jamaats not filled
  job.notFilled = media ? null : notFilled.length;
  job.noPhoto = noPhoto.length;
  job.missing = format.layout.slots.some((sl) => (sl.description || []).length) ? filled.filter((x) => x.missing && x.chosen.length).length : 0;

  // photos are fetched a few at a time, ahead of where the report is
  const W = Math.max(format.photoW || 50, format.photoH || 50);
  const px = Math.min(1800, Math.max(300, Math.ceil((W / 25.4) * 200)));
  const order = groups.flatMap((g) => g.photos);
  const started = new Map();
  let next = 0;
  const start = () => { while (next < order.length && started.size - job.done < 6) { const u = order[next++]; if (!started.has(String(u._id))) started.set(String(u._id), fetchPhoto(u, px).catch(() => null)); } };
  const loadPhoto = async (u) => {
    start();
    if (!started.has(String(u._id))) started.set(String(u._id), fetchPhoto(u, px).catch(() => null));
    const got = await started.get(String(u._id));
    started.set(String(u._id), Promise.resolve(null)); // free the memory
    job.done++;
    job.step = `Adding photos (${job.done} of ${job.total})`;
    start();
    return got;
  };

  await fs.promises.mkdir(DIR, { recursive: true });
  const base = fileName || fileSafe(form.title);
  const made = new Date().toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });
  job.files = {};
  if (groups.length) {
    job.step = "Adding photos";
    const out = await R.buildReport({ bytes: Buffer.from(format.file.buffer || format.file), layout: format.layout, photoSize: { w: format.photoW, h: format.photoH }, groups, loadPhoto, title: form.title, heading: { title: form.reportTitle || "", date: form.reportDate || "", titleLang: form.reportTitleLang, dateLang: form.reportDateLang } });
    const p = path.join(DIR, `${job.id}-photos.pdf`);
    await fs.promises.writeFile(p, out.bytes);
    job.files.photos = { path: p, name: fileName ? `${base}.pdf` : `${base} - report.pdf`, pages: out.pages, size: out.bytes.length };
    job.failed = out.failed;
    job.photos = job.total - out.failed;
  }
  if (!media) {
    job.step = "Making the list of Jamaats not filled";
    const nf = await R.notFilledPdf({
      title: form.title,
      note: `Jamaats that have not filled the form${req.user.role === "jc" ? " (your Jamaats)" : ""}${job.periodLabel ? ` · ${job.periodLabel}` : ""} · made ${made}`,
      sections: [
        { title: "Not filled", rows: notFilled.map((x) => ({ jamiat: x.jamaat.jamiat, jamaat: x.jamaat.name })), empty: "Every Jamaat has filled the form." },
        ...(noPhoto.length ? [{ title: activityField(form) ? "Filled, but no photo (or no activity)" : "Filled, but no photo", rows: noPhoto.map((x) => ({ jamiat: x.jamaat.jamiat, jamaat: x.noActivity ? `${x.jamaat.name} · no activity` : placeLabel(x) })) }] : []),
      ],
    });
    const p2 = path.join(DIR, `${job.id}-not-filled.pdf`);
    await fs.promises.writeFile(p2, nf);
    job.files.notFilled = { path: p2, name: `${base} - not filled.pdf`, pages: null, size: nf.length };
  }
  job.status = "done";
  job.step = "Ready";
  audit(req, "report_generated", { target: { type: "form", id: String(form._id), label: form.title }, details: {
    format: format.name, ...(period ? { period: job.periodLabel } : {}), jamaats: job.jamaats, photos: job.photos || 0, failedPhotos: job.failed || 0, notFilled: job.notFilled, noPhoto: job.noPhoto,
    pages: job.files.photos ? job.files.photos.pages : 0,
  } });
  // listed on the Generate page (to make the same report again)
  await ReportRun.create({
    owner: req.user.id, by: { email: req.user.email, name: req.user.name || "", role: req.user.role },
    form: form._id, formTitle: form.title, format: format._id, formatName: format.name, name: fileName || "", period: period || undefined, periodLabel: job.periodLabel || undefined,
    fileName: job.files.photos ? job.files.photos.name : "", jobId: job.id,
    pages: job.files.photos ? job.files.photos.pages : 0, jamaats: job.jamaats, photos: job.photos || 0,
  }).catch((err) => console.error("report history:", err.message));
}

/** Places going in the report whose description is missing (only when the format has a Description box). */
async function missingOf(req, form, format, period) {
  const box = format.layout.slots.some((sl) => (sl.description || []).length);
  if (!box) return { box, missing: [] };
  const { places } = await placesOf(req, form, { period });
  return {
    box,
    missing: places.filter((x) => x.filled && x.missing && x.chosen.length)
      .map((x) => ({ id: placeId(x), jamiat: x.jamaat.jamiat, jamaat: x.jamaat.name, activity: x.activity ? x.activity.name : "", other: !!(x.activity && x.activity.other) })),
  };
}

// Asked when Generate is clicked: the Jamaats (activities) whose description is missing.
router.post("/check", async (req, res, next) => {
  try {
    const b = req.body || {};
    const form = await findForm(req, b.form);
    const format = await findFormat(b.format, false);
    const period = await periodFor(req, form, b.period);
    const out = await missingOf(req, form, format, period);
    res.json({ ...out, period, canEdit: ["superadmin", "media"].includes(req.user.role) });
  } catch (err) { sendFail(err, res, next); }
});

router.post("/generate", async (req, res, next) => {
  try {
    const b = req.body || {};
    const form = await findForm(req, b.form);
    const format = await findFormat(b.format, true);
    const period = await periodFor(req, form, b.period);
    const pp = period && periodFromKey(period);
    // the name the report is downloaded as (typed on the Generate page; empty = "<form title> - report")
    const typed = clean(String(b.name || "").replace(/\.pdf\s*$/i, ""), 120);
    const fileName = typed ? fileSafe(typed) : "";
    sweep();
    const running = [...jobs.values()].find((j) => j.owner === req.user.id && (j.status === "queued" || j.status === "running"));
    if (running) throw new InputError("Your last report is still being made. Wait for it to finish.", 409);
    const job = { id: crypto.randomBytes(12).toString("hex"), owner: req.user.id, status: "queued", step: "Waiting for another report to finish", done: 0, total: 0, createdAt: Date.now(), formTitle: form.title, formatName: format.name, periodLabel: pp ? pp.label : "" };
    jobs.set(job.id, job);
    const user = { ...req.user };
    const fakeReq = { user, ip: req.ip, headers: req.headers, get: req.get.bind(req), originalUrl: req.originalUrl, method: req.method, sessionId: req.sessionId, socket: req.socket };
    queue = queue.then(() => runJob(job, { req: fakeReq, form, format, fileName, period }).catch((err) => {
      job.status = "failed";
      job.error = err && err.expose ? err.message : "The report couldn't be made. Try again.";
      if (!(err && err.expose)) console.error("report failed:", err);
    }));
    res.status(202).json({ job: jobOut(job) });
  } catch (err) { sendFail(err, res, next); }
});

const myJob = (req) => {
  const j = jobs.get(String(req.params.id || ""));
  if (!j || j.owner !== req.user.id) throw new InputError("This report is no longer available. Generate it again.", 404);
  return j;
};
router.get("/jobs/:id", (req, res, next) => {
  try { res.json({ job: jobOut(myJob(req)) }); } catch (err) { sendFail(err, res, next); }
});
router.get("/jobs/:id/:which", async (req, res, next) => {
  try {
    const j = myJob(req);
    const f = j.files && j.files[req.params.which === "not-filled" ? "notFilled" : req.params.which === "photos" ? "photos" : ""];
    if (!f) throw new InputError("File not found.", 404);
    const data = await fs.promises.readFile(f.path).catch(() => null);
    if (!data) throw new InputError("This report is no longer available. Generate it again.", 404);
    res.set("Content-Type", "application/pdf");
    res.set("Content-Disposition", disposition("attachment", f.name));
    res.send(data);
  } catch (err) { sendFail(err, res, next); }
});

// ---------- reports generated earlier ----------
router.get("/history", async (req, res, next) => {
  try {
    sweep();
    const all = req.user.role === "superadmin";
    const runs = await ReportRun.find(all ? {} : { owner: req.user.id }).sort({ createdAt: -1 }).limit(30).lean();
    // still usable: the form (for this person) and the format
    const [forms, formats] = await Promise.all([
      Form.find({ _id: { $in: runs.map((r) => r.form) }, stage: { $in: stagesFor(req) }, ...notDeleted() }).select("code fields.type fields.hidden fields.actPhotos").lean(),
      ReportFormat.find({ _id: { $in: runs.map((r) => r.format) }, ...notDeleted() }).select("_id").lean(),
    ]);
    const codeOf = new Map(forms.filter((f) => photoFields(f).length).map((f) => [String(f._id), f.code]));
    const fmtOk = new Set(formats.map((f) => String(f._id)));
    res.json({
      reports: runs.map((r) => {
        const j = r.jobId && jobs.get(r.jobId);
        const mine = String(r.owner) === req.user.id;
        return {
          id: F.seal(r._id), at: r.createdAt, formTitle: r.formTitle, formatName: r.formatName,
          name: r.name || "", fileName: r.fileName || "", period: r.period || "", periodLabel: r.periodLabel || "", pages: r.pages || 0, jamaats: r.jamaats || 0, photos: r.photos || 0,
          ...(all && !mine ? { by: (r.by && (r.by.name || r.by.email)) || "" } : {}),
          form: codeOf.get(String(r.form)) || "", format: fmtOk.has(String(r.format)) ? F.seal(r.format) : "",
          job: mine && j && j.status === "done" ? { id: j.id, files: Object.keys(j.files || {}) } : null,
        };
      }),
    });
  } catch (err) { next(err); }
});

module.exports = router;
