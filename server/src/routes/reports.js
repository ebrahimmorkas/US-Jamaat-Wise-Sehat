// Reports: /api/reports
//   Formats (Super Admin, Media): one-page PDFs with "Image" boxes and "Jamiat" / "Jamaat" words.
//     GET  /formats                 list (every role here: to choose one when generating)
//     POST /formats?name=           upload a PDF (body = the file)      PUT /formats/:id  name, photo size
//     PUT  /formats/:id/file        replace the PDF                     DELETE /formats/:id
//     GET  /formats/:id/file        the PDF                             GET /formats/:id/sample  a sample report
//     GET  /formats/:id/design      the page without the placeholder words (Arrange photos draws it behind the photos)
//   Photos (Media, Super Admin): choose which photos of each Jamaat go in the report.
//     GET  /forms                   forms with photo questions (every role here)
//     GET  /forms/:code/photos      each Jamaat's photos + the chosen ones
//     PUT  /forms/:code/count       photos per Jamaat          PUT /forms/:code/picks  { jamaat, photos | null, crops? }
//       (jamaat: a place's id: a Jamaat, or one of its activities (Biweekly forms); the same for description and photos)
//       (crops: one per photo, { x, y, zoom } or null; texts: { jamaat, jamiat, description, category } each { dx, dy, scale }
//        or null: set on Generate, Arrange photos; kept when left out)
//     GET  /forms/:code/arrange?format=&jamiats=&jamaats=&categories=&order=  Arrange photos (as on Generate, comma separated): each place of the format + where each Jamaat's texts go
//     PUT  /forms/:code/heading-layout { title, date }  the title / date moved or resized (every page)
//     PUT  /forms/:code/heading     { title, date, titleLang, dateLang }   PUT /forms/:code/description  { jamaat, text, lang }
//     (lang: "lud" = Lisan ud Dawat in the report's font (Report settings), "en" = English)
//     POST /forms/:code/photos?jamaat=  add a photo (body = the file)   DELETE /forms/:code/photos/:id  remove one
//     GET  /font                    the Lisan ud Dawat font (so what Media types looks as it will in the report)
//   Report settings (Super Admin, Media): the font and letter sizes of the reports (services/reportSettings.js)
//     GET  /settings                PUT /settings { jamaatSize, descriptionSize } (pt; null = as in the format)
//     PUT  /settings/font           upload the Lisan ud Dawat font (body = the .ttf / .otf)
//     DELETE /settings/font         back to the built-in font (Al-Kanz)
//     GET  /category-names          the activity categories and their Lisan ud Dawat names (printed at "Category")
//     PUT  /category-names { names: [{ id, nameAr }] }  ("" = none: the English name is printed)
//     GET  /photos/:id/file         download one photo
//   Generate (Super Admin, Saheb, JC = own Jamaats, Media):
//     GET  /scope                   the Jamiats and their Jamaats this person may put in a report, and the activity
//                                   categories (to choose some)
//     POST /generate { form, format, name, jamiats?, jamaats?, categories?, order? } -> { job }
//       (order: "jamiat" = Jamiat, Jamaat, then its activities by category | "category" = category, Jamiat, Jamaat;
//        a Biweekly form has a place for each activity of a Jamaat: its photos, category and description)    GET /jobs/:id    GET /jobs/:id/:which
//       (sealed ids; a Jamiat = all its Jamaats; jamiats and jamaats empty = every Jamaat; categories = only photos of
//        those categories (the activity each was uploaded for), empty = every photo) (which: photos | not-filled)
//     GET  /history                 reports generated earlier (own; Super Admin: everyone's), to make again
//   Media never gets the list of Jamaats not filled.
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
const ActivityCategory = require("../models/ActivityCategory");
const ActivityItem = require("../models/ActivityItem");
const A = require("../services/formActivities");
const AT = require("../services/activityText");
const { audit } = require("../services/audit");
const { InputError, sendError } = require("../lib/validate");
const { notDeleted } = require("../lib/softDelete");
const F = require("../services/forms");
const storage = require("../services/storage");
const R = require("../services/reportPdf");
const RS = require("../services/reportSettings");
const config = require("../config");

const MAX_FORMAT_MB = 12;
const KEEP_HOURS = 2;
const router = express.Router();
router.use(requireAuth, requireRole("superadmin", "saheb", "jc", "media"), async (req, res, next) => {
  res.set("Cache-Control", "no-store");
  if (!isDbReady()) return res.status(503).json({ error: "Database is starting, please try again in a moment." });
  try { await RS.ensure(); } catch (err) { console.error("[reports] settings:", err.message); } // (kept as they were)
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
  has: { title: !!(f.layout.title || []).length, date: !!(f.layout.date || []).length, description: f.layout.slots.some((s) => (s.description || []).length), category: f.layout.slots.some((s) => (s.category || []).length) },
  slots: f.layout.slots.length, photos: Math.max(...f.layout.slots.map((s) => s.images.length)),
  boxless: f.layout.slots.reduce((n, s) => n + s.images.filter((im) => !im.hasShape).length, 0),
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
router.get("/formats/:id/design", chooser, async (req, res, next) => {
  try {
    const f = await findFormat(req.params.id, true);
    const out = await R.designPage(Buffer.from(f.file.buffer || f.file), f.layout);
    res.set("Content-Type", "application/pdf");
    res.send(Buffer.from(out));
  } catch (err) { sendFail(err, res, next); }
});

router.get("/formats/:id/sample", admin, async (req, res, next) => {
  try {
    const f = await findFormat(req.params.id, true);
    const w = mmOf(req.query.w, "Photo width") || f.photoW, h = mmOf(req.query.h, "Photo height") || f.photoH;
    const out = await R.buildReport({ bytes: Buffer.from(f.file.buffer || f.file), layout: f.layout, photoSize: { w, h }, groups: R.sampleGroups(f.layout, await sampleNames(f.layout)), loadPhoto: async () => null, title: `${f.name} - sample`, heading: R.SAMPLE_HEADING, categoryNames: await categoryNames() });
    res.set("Content-Type", "application/pdf");
    res.set("Content-Disposition", disposition("attachment", `${fileSafe(f.name)} - sample.pdf`));
    res.send(Buffer.from(out.bytes));
  } catch (err) { sendFail(err, res, next); }
});

/** Category name -> its Lisan ud Dawat name (those that have one; a deleted category never replaces one in use). */
async function categoryNames() {
  const list = await ActivityCategory.find({ nameAr: { $nin: ["", null] } }).select("name nameAr status").lean();
  return new Map(list.sort((a, b) => (b.status === "D") - (a.status === "D")).map((c) => [c.name, c.nameAr]));
}

/** Real Jamaats with Arabic names for the sample (so the Arabic font and sizes can be checked). */
async function sampleNames(layout) {
  const need = layout.slots.length * 2;
  const jms = await Jamaat.find({ isActive: true, ...notDeleted(), nameAr: { $nin: ["", null] } }).select("name nameAr jamiat").sort({ name: 1 }).limit(need).lean();
  const jts = new Map((await Jamiat.find({ _id: { $in: jms.map((j) => j.jamiat) } }).select("name nameAr").lean()).map((j) => [String(j._id), j]));
  return jms.map((j) => { const jt = jts.get(String(j.jamiat)) || {}; return { jamiat: jt.name || "", jamiatAr: jt.nameAr || "", jamaat: j.name, jamaatAr: j.nameAr }; });
}

// ---------- forms and their photos ----------
const stagesFor = (req) => (req.user.role === "superadmin" ? ["testing", "published", "closed"] : ["published", "closed"]);
const photoFields = (form) => form.fields.filter((x) => x.type === "image");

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
  return jms.map((j) => { const jt = jtOf.get(String(j.jamiat)) || {}; return { _id: j._id, name: j.name, nameAr: j.nameAr || "", jamiatId: j.jamiat, jamiat: jt.name || "", jamiatAr: jt.nameAr || "" }; })
    .sort((a, b) => a.jamiat.localeCompare(b.jamiat) || a.name.localeCompare(b.name));
}

/**
 * What a report is made for (both work together):
 *   only: the Jamaats (the chosen Jamiats with all their Jamaats + the chosen Jamaats, inside this person's scope);
 *         null = every Jamaat
 *   cats: the activity categories whose photos go in; null = every photo
 * Nothing chosen = null. Ids are sealed (as sent by the website).
 */
async function chosenScope(req, jamiats, jamaats, categories) {
  const ids = (v) => (Array.isArray(v) ? v : String(v || "").split(",")).map((x) => String(x || "").trim()).filter(Boolean);
  const jt = ids(jamiats), jm = ids(jamaats), ct = ids(categories);
  if (!jt.length && !jm.length && !ct.length) return null;
  if (jt.length + jm.length + ct.length > 2000) throw new InputError("Too many Jamiats and Jamaats chosen.");
  const real = (list) => list.map((x) => { const r = F.unseal(x); if (!r) throw new InputError("A chosen Jamiat, Jamaat or category was not found. Reload the page.", 404); return r; });
  const out = { only: null, count: 0, jamiats: [], jamaats: [], cats: null, categories: [], label: "", jamaatLabel: "", catLabel: "" };
  if (jt.length || jm.length) {
    const jtIds = new Set(real(jt)), jmIds = new Set(real(jm));
    const list = (await jamaatsInScope(req)).filter((j) => jtIds.has(String(j.jamiatId)) || jmIds.has(String(j._id)));
    if (!list.length) throw new InputError("None of the chosen Jamiats or Jamaats can be put in a report. Choose again.");
    // the label: whole Jamiats by name, then single Jamaats
    const whole = [...new Set(list.filter((j) => jtIds.has(String(j.jamiatId))).map((j) => j.jamiat))];
    const single = list.filter((j) => !jtIds.has(String(j.jamiatId))).map((j) => j.name);
    Object.assign(out, {
      only: new Set(list.map((j) => String(j._id))), count: list.length,
      jamiats: [...jtIds], jamaats: [...jmIds].filter((id) => list.some((j) => String(j._id) === id)),
      jamaatLabel: [...whole, ...single].join(", "),
    });
  }
  if (ct.length) {
    const cs = await ActivityCategory.find({ _id: { $in: real(ct) }, ...notDeleted() }).sort({ order: 1, name: 1 }).select("name").lean();
    if (!cs.length) throw new InputError("The chosen categories were not found. Reload the page.", 404);
    Object.assign(out, { cats: new Set(cs.map((c) => String(c._id))), categories: cs.map((c) => String(c._id)), catLabel: cs.map((c) => c.name).join(", ") });
  }
  out.label = [out.jamaatLabel, out.catLabel].filter(Boolean).join(" · ");
  return out;
}

/**
 * The places of a report, in its order. A Biweekly form with an Activity question: one place for each activity a
 * Jamaat added (its photos, category and description: the activity's description with its variables filled from
 * the answers), plus the Jamaat's own place when it has photos not asked for an activity (or no activity at all).
 * Other forms: one place per Jamaat. Each place: { id (for the website), entry ("" | "<response id>:<entry id>"),
 * jamaat, filled, activity, category, categoryId, photos (oldest first, then the photo questions in order, then
 * those Media added), chosen (Media's choice, else the first ones), crops, adjust, picked, description (typed by
 * Media), autoDescription, descriptionLang }. A Jamaat that hasn't filled the form: one place with filled false.
 *   opts.scope: chosenScope (only some Jamaats; only places of some categories)
 *   opts.order: "jamiat" (Jamiat, Jamaat, then its activities by category) | "category" (category, Jamiat, Jamaat)
 */
async function photosOf(req, form, opts = {}) {
  const scope = opts.scope || null;
  const only = scope && scope.only, cats = scope && scope.cats;
  const jms = (await jamaatsInScope(req)).filter((j) => !only || only.has(String(j._id)));
  const jmIds = jms.map((j) => j._id);
  const responses = await FormResponse.find({ form: form._id, isTest: false, jamaat: { $in: jmIds } })
    .sort({ createdAt: 1 }).select("jamaat answers createdAt").lean();
  const fields = photoFields(form);
  const actField = A.activityField(form);
  const ids = [];
  for (const r of responses) for (const fl of fields) for (const { file } of F.filesOf(form, r.answers, fl)) ids.push(file.upload);
  const actIds = actField ? [...new Set(responses.flatMap((r) => A.entriesOf(r.answers[actField.key]).map((e) => e.activity).filter(Boolean).map(String)))] : [];
  const [ups, added, picks, notes, catList, items, vars] = await Promise.all([
    FormUpload.find({ _id: { $in: ids }, form: form._id, kind: "image", response: { $ne: null }, reportStatus: { $ne: "D" } }).select("fileId filePath url endpoint name type size response createdAt").lean(),
    FormUpload.find({ form: form._id, report: true, kind: "image", jamaat: { $in: jmIds }, reportStatus: { $ne: "D" } })
      .sort({ createdAt: 1 }).select("fileId filePath url endpoint name type size jamaat reportEntry addedBy createdAt").lean(),
    ReportPick.find({ form: form._id, jamaat: { $in: jmIds } }).lean(),
    ReportNote.find({ form: form._id, jamaat: { $in: jmIds } }).select("jamaat entry text lang").lean(),
    ActivityCategory.find({}).select("name order").lean(),
    actIds.length ? ActivityItem.find({ _id: { $in: actIds } }).select("description").lean() : [],
    actField ? AT.variables() : new Map(),
  ]);
  const key2 = (jm, entry) => `${jm}|${entry || ""}`;
  const noteOf = new Map(notes.map((n) => [key2(n.jamaat, n.entry), n]));
  const pickOf = new Map(picks.map((p) => [key2(p.jamaat, p.entry), p]));
  const catOf = new Map(catList.map((c) => [String(c._id), c]));
  const descOf = new Map(items.map((a) => [String(a._id), a.description || ""]));
  const upOf = new Map(ups.map((u) => [String(u._id), u]));
  const filled = new Set(responses.map((r) => String(r.jamaat)));
  const count = form.reportPhotos || 2;
  // questions tagged with a description variable (asked for each activity, or once)
  const tagged = actField ? form.fields.filter((f) => f.variable && !f.hidden) : [];

  const places = [];
  const make = (j, entry, extra) => ({ jamaat: j, entry, filled: true, photos: [], activity: "", category: "", categoryId: "", autoDescription: "", seq: places.length, ...extra });
  for (const j of jms) {
    if (!filled.has(String(j._id))) { places.push({ ...make(j, ""), filled: false }); continue; }
    const own = make(j, ""); // the Jamaat's own place
    const acts = [];
    for (const r of responses) {
      if (String(r.jamaat) !== String(j._id)) continue;
      const entries = actField ? A.entriesOf(r.answers[actField.key]) : [];
      const actOf = new Map();
      for (const e of entries) {
        const cid = e.category ? String(e.category) : "";
        const c = catOf.get(cid);
        // the description: the activity's (now), with its variables filled from this activity's answers (else the
        // answers asked once in the form); a blank answer -> the variable's fallback
        const text = descOf.get(String(e.activity)) || "";
        const valueOf = (v) => {
          // {jamaat}: its name in the description's language (English when the report's font can't show it)
          if (v.id === AT.JAMAAT.id) return AT.HAS_LISAN.test(text) && j.nameAr && !R.missingLetters(j.nameAr).length ? j.nameAr : j.name;
          for (const f of tagged) {
            if (f.variable !== v.id) continue;
            const t = AT.answerText(f.perActivity ? (e.answers || {})[f.key] : r.answers[f.key]);
            if (t) return t;
          }
          return "";
        };
        const pl = make(j, `${r._id}:${e.id}`, {
          activity: e.name || "", category: e.categoryName || (c && c.name) || "", categoryId: cid,
          autoDescription: e.activity && text ? AT.fill(text, vars, valueOf) : "",
        });
        acts.push(pl);
        actOf.set(e.id, pl);
      }
      for (const fl of fields) {
        for (const { file, activity, category, categoryId } of F.filesOf(form, r.answers, fl)) {
          const u = upOf.get(String(file.upload));
          if (!u || String(u.response) !== String(r._id)) continue;
          const ph = { ...u, field: activity ? `${fl.label} · ${activity}` : fl.label, at: r.createdAt, category: category || (catOf.get(categoryId) || {}).name || "", categoryId };
          const entryId = fl.perActivity && actField ? entryOfFile(r.answers[actField.key], fl.key, file.upload) : "";
          (actOf.get(entryId) || own).photos.push(ph);
        }
      }
    }
    for (const u of added) {
      if (String(u.jamaat) !== String(j._id)) continue;
      const pl = (u.reportEntry && acts.find((x) => x.entry === u.reportEntry)) || own;
      pl.photos.push({ ...u, field: "Added on Choose photos", at: u.createdAt, added: true, category: pl.category, categoryId: pl.categoryId });
    }
    // the Jamaat's own place: a form without activities, its photos not asked for an activity, or no activity added
    if (!actField || own.photos.length || !acts.length) places.push(own);
    places.push(...acts);
  }

  const legacy = (pl) => (pl.entry ? pickOf.get(key2(pl.jamaat._id, "")) : null); // a choice made before places were per activity
  for (const pl of places) {
    pl.id = placeId(pl);
    if (!pl.filled) continue;
    const mine = pickOf.get(key2(pl.jamaat._id, pl.entry));
    const have = new Set(pl.photos.map((p) => String(p._id)));
    const old = !mine && legacy(pl);
    const fromOld = old ? old.uploads.map(String).filter((id) => have.has(id)) : [];
    const pick = mine || (fromOld.length ? old : null);
    pl.chosen = mine ? mine.uploads.map(String).filter((id) => have.has(id)).slice(0, count)
      : fromOld.length ? fromOld.slice(0, count) : pl.photos.slice(0, count).map((p) => String(p._id));
    const cropOf = new Map(((pick && pick.crops) || []).map((c) => [String(c.upload), { x: c.x, y: c.y, zoom: c.zoom }]));
    pl.crops = pl.chosen.map((id) => cropOf.get(id) || null);
    const t = (pick && pick.texts) || {};
    pl.adjust = { jamaat: R.cleanAdjust(t.jamaat), jamiat: R.cleanAdjust(t.jamiat), description: R.cleanAdjust(t.description), category: R.cleanAdjust(t.category) };
    pl.picked = !!pick;
    pl.pickedBy = pick && pick.by ? pick.by.name || ROLE_NAME[pick.by.role] || "Media" : ""; // a name, never a Gmail
    const note = noteOf.get(key2(pl.jamaat._id, pl.entry));
    pl.description = (note && note.text) || "";
    pl.descriptionLang = (note && note.lang) || "lud";
  }

  // some categories only: the places of activities of those categories
  let out = cats ? places.filter((pl) => !pl.filled || cats.has(pl.categoryId)) : places;
  const ord = (pl) => { const c = catOf.get(pl.categoryId); return pl.categoryId ? (c ? c.order || 0 : 999) : -1; }; // the Jamaat's own place first
  if (opts.order === "category") {
    const last = (pl) => (pl.categoryId ? ord(pl) : 1000); // places without a category after every category
    out = out.slice().sort((a, b) => last(a) - last(b) || a.jamaat.jamiat.localeCompare(b.jamaat.jamiat) || a.jamaat.name.localeCompare(b.jamaat.name) || a.seq - b.seq);
  } else {
    out = out.slice().sort((a, b) => a.jamaat.jamiat.localeCompare(b.jamaat.jamiat) || a.jamaat.name.localeCompare(b.jamaat.name) || ord(a) - ord(b) || a.seq - b.seq);
  }
  out.filledJamaats = jms.filter((j) => filled.has(String(j._id))); // (also those with no place left by the category filter)
  return out;
}

/** The activity entry (of an Activity answer) a file of a question asked for each activity belongs to. */
function entryOfFile(list, fieldKey, upload) {
  for (const e of A.entriesOf(list)) {
    const files = (e.answers || {})[fieldKey];
    if (Array.isArray(files) && files.some((x) => x && String(x.upload) === String(upload))) return e.id;
  }
  return "";
}

// A place's id on the website: the sealed Jamaat (its own place), or + the sealed response and the activity's
// entry id (one of its activities), joined by "~" (sealed ids and entry ids never have it).
const placeId = (pl) => (pl.entry ? `${F.seal(pl.jamaat._id)}~${F.seal(pl.entry.split(":")[0])}~${pl.entry.split(":")[1]}` : F.seal(pl.jamaat._id));
function readPlaceId(v) {
  const [a, b, c] = String(v || "").split("~");
  const jamaat = F.unseal(a);
  if (!jamaat) return null;
  if (b === undefined) return { jamaat, entry: "" };
  const resp = F.unseal(b);
  if (!resp || !/^[A-Za-z0-9_-]{2,24}$/.test(c || "")) return null;
  return { jamaat, entry: `${resp}:${c}` };
}
/** The place the website names (filled), else a 404. */
async function findPlace(req, form, v) {
  const want = readPlaceId(v);
  const pl = want && (await photosOf(req, form)).find((x) => x.filled && String(x.jamaat._id) === want.jamaat && x.entry === want.entry);
  if (!pl) throw new InputError("Jamaat not found. Reload the page.", 404);
  return pl;
}
const placeLabel = (pl) => ({ jamaat: pl.jamaat.name, jamiat: pl.jamaat.jamiat, ...(pl.activity ? { activity: pl.activity } : {}) });
/** The place's description in the report: Media's, else the activity's (filled). */
const descOfPlace = (pl) => (pl.description ? { description: pl.description, descriptionLang: pl.descriptionLang } : { description: pl.autoDescription || "", descriptionLang: "lud" });
const orderOf = (v) => (v === "category" ? "category" : "jamiat");

const ROLE_NAME = { media: "Media", superadmin: "Super Admin" };
const photoOut = (p) => ({ id: F.seal(p._id), name: p.name || "photo", field: p.field, category: p.category || "", at: p.at, added: !!p.added, thumb: thumb(p), view: storage.variantUrl(p, { w: 1000, h: 1000 }), url: storage.signedUrl(p) });
const thumb = (u) => storage.variantUrl(u, { w: 360, h: 360 });

// The Jamiats and Jamaats that can be chosen on Generate (JC: their own), Jamiat then Jamaat A-Z.
router.get("/scope", async (req, res, next) => {
  try {
    const jms = await jamaatsInScope(req);
    const out = new Map();
    for (const j of jms) {
      const k = String(j.jamiatId);
      if (!out.has(k)) out.set(k, { id: F.seal(j.jamiatId), name: j.jamiat, jamaats: [] });
      out.get(k).jamaats.push({ id: F.seal(j._id), name: j.name });
    }
    const cats = await ActivityCategory.find({ isActive: true, ...notDeleted() }).sort({ order: 1, name: 1 }).select("name").lean();
    res.json({ jamiats: [...out.values()], categories: cats.map((c) => ({ id: F.seal(c._id), name: c.name })) });
  } catch (err) { next(err); }
});

router.get("/forms", async (req, res, next) => {
  try {
    const forms = await Form.find({ stage: { $in: stagesFor(req) }, "fields.type": "image", ...notDeleted() }).sort({ startAt: -1 }).lean();
    res.json({
      forms: forms.map((f) => ({ code: f.code, title: f.title, status: f.stage, state: F.stateOf(f), startAt: f.startAt, endAt: f.endAt, photosPerJamaat: f.reportPhotos || 2 })),
    });
  } catch (err) { next(err); }
});

router.get("/forms/:code/photos", chooser, async (req, res, next) => {
  try {
    const form = await findForm(req, req.params.code);
    const list = await photosOf(req, form);
    const filled = list.filter((x) => x.filled);
    const notFilled = list.filter((x) => !x.filled).length;
    res.json({
      form: {
        code: form.code, title: form.title, status: form.stage, photosPerJamaat: form.reportPhotos || 2,
        reportTitle: form.reportTitle || "", reportDate: form.reportDate || "", titleLang: form.reportTitleLang || "lud", dateLang: form.reportDateLang || "lud",
      },
      maxPhotoMb: config.forms.maxMb.image, photoExt: config.forms.extensions.image,
      ...(req.user.role === "media" ? {} : { notFilled }),
      filledJamaats: new Set(filled.map((x) => String(x.jamaat._id))).size,
      jamaats: filled.map((x) => ({
        id: x.id, jamiat: x.jamaat.jamiat, name: x.jamaat.name, picked: x.picked, pickedBy: x.pickedBy,
        activity: x.activity, category: x.category, autoDescription: x.autoDescription,
        description: x.description, descriptionLang: x.descriptionLang,
        chosen: x.chosen.map((id) => x.photos.findIndex((p) => String(p._id) === id)),
        crops: x.crops, adjust: x.adjust,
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
    const entry = await findPlace(req, form, b.jamaat); // (a place: a Jamaat, or one of its activities)
    const where = { form: form._id, jamaat: entry.jamaat._id, entry: entry.entry };
    const count = form.reportPhotos || 2;
    let label;
    if (b.photos === null) {
      await ReportPick.deleteOne(where);
      label = "first photos";
    } else {
      if (!Array.isArray(b.photos)) throw new InputError("Choose the photos.");
      const ids = [...new Set(b.photos.map((x) => F.unseal(x)))];
      if (ids.some((x) => !x)) throw new InputError("A photo was not found. Reload the page.", 404);
      if (ids.length > count) throw new InputError(`Choose at most ${count} photo${count === 1 ? "" : "s"} (photos per Jamaat).`);
      const have = new Set(entry.photos.map((p) => String(p._id)));
      if (ids.some((x) => !have.has(x))) throw new InputError("A photo was not found. Reload the page.", 404);
      const set = { uploads: ids, by: { email: req.user.email, name: req.user.name || "", role: req.user.role } };
      if (b.crops !== undefined) { // Arrange photos: how each photo sits in its box (left out = kept as they were)
        if (!Array.isArray(b.crops) || b.crops.length !== b.photos.length) throw new InputError("Arrange the photos again (reload the page).");
        set.crops = ids.map((id, k) => cropIn(b.crops[k], id)).filter(Boolean);
        label = `${ids.length} arranged`;
      } else label = `${ids.length} chosen`;
      if (b.texts !== undefined) { // Arrange photos: the name / Jamiat / description / category moved or resized
        const t = b.texts && typeof b.texts === "object" ? b.texts : {};
        set.texts = { jamaat: R.cleanAdjust(t.jamaat), jamiat: R.cleanAdjust(t.jamiat), description: R.cleanAdjust(t.description), category: R.cleanAdjust(t.category) };
        label = `${ids.length} arranged`;
      } else if (entry.entry && !(await ReportPick.exists(where))) {
        // the first choice for this activity: the moves made before places were per activity are kept
        const old = await ReportPick.findOne({ form: form._id, jamaat: entry.jamaat._id, entry: "" }).lean();
        if (old && old.texts) set.texts = old.texts;
      }
      await ReportPick.updateOne(where, { $set: set }, { upsert: true });
    }
    // a choice made before places were per activity no longer counts for this activity's photos
    if (entry.entry) await ReportPick.updateOne({ form: form._id, jamaat: entry.jamaat._id, entry: "" }, { $pull: { uploads: { $in: entry.photos.map((p) => p._id) } } });
    audit(req, "report_photos_chosen", { target: { type: "form", id: String(form._id), label: form.title }, details: { ...placeLabel(entry), photos: label } });
    res.json({ ok: true });
  } catch (err) { sendFail(err, res, next); }
});

// A photo's place in its box (Arrange photos): null / centred and not zoomed = nothing to keep.
function cropIn(c, upload) {
  if (c == null) return null;
  const n = (v, lo, hi, d) => { if (v == null || v === "") return d; const x = Number(v); return Number.isFinite(x) ? Math.min(hi, Math.max(lo, Math.round(x * 1000) / 1000)) : d; };
  const x = n(c.x, 0, 1, 0.5), y = n(c.y, 0, 1, 0.5), zoom = n(c.zoom, 1, 5, 1);
  if (x === 0.5 && y === 0.5 && zoom === 1) return null;
  return { upload, x, y, zoom };
}

// Text Media types for the report must be drawable: Lisan ud Dawat in the report's font, English in the English font.
const langOf = (v) => (v === "en" ? "en" : "lud");
function checkLetters(text, what, lang = "lud") {
  if (lang === "en") {
    const bad = R.missingLatin(text);
    if (bad.length) throw new InputError(`${what} is set to English, but it has ${bad.slice(0, 8).join(" ")}. Choose Lisan ud Dawat for text in Lisan ud Dawat.`);
    return;
  }
  const bad = R.missingLetters(text);
  if (bad.length) { const fn = R.arabicFontName() || "Al-Kanz"; throw new InputError(`${what}: the report's font (${fn}) can't show ${bad.slice(0, 8).join(" ")}. Type ${bad.length === 1 ? "it" : "them"} as you would in ${fn}.`); }
}
const MAX_DESC = 1000;

// Arrange photos: the places of the format and where each Jamaat's texts go (before being moved / resized), in the
// report's order (Jamaats with a photo; place = position on its page), so the page can be shown as it will print.
router.get("/forms/:code/arrange", chooser, async (req, res, next) => {
  try {
    const form = await findForm(req, req.params.code);
    const format = await findFormat(req.query.format, true);
    const scope = await chosenScope(req, req.query.jamiats, req.query.jamaats, req.query.categories);
    const list = (await photosOf(req, form, { scope, order: orderOf(req.query.order) })).filter((x) => x.filled && x.chosen.length);
    const v = await R.arrangeView({
      layout: format.layout, photoSize: { w: format.photoW, h: format.photoH },
      groups: list.map((x) => ({
        jamiat: x.jamaat.jamiat, jamiatAr: x.jamaat.jamiatAr, jamaat: x.jamaat.name, jamaatAr: x.jamaat.nameAr, ...descOfPlace(x),
        categories: x.chosen.map((id) => (x.photos.find((p) => String(p._id) === id) || {}).category || ""),
        allCategories: [...new Set(x.photos.map((p) => p.category).filter(Boolean))],
      })),
      heading: headingOf(form), categoryNames: await categoryNames(),
    });
    const ra = form.reportAdjust || {};
    res.json({
      places: v.places,
      heading: { ...v.heading, adjust: { title: R.cleanAdjust(ra.title), date: R.cleanAdjust(ra.date) } },
      // (each Jamaat with its photos here: sealed ids differ between requests, so they can't be matched to another list)
      jamaats: list.map((x, i) => ({
        id: x.id, jamiat: x.jamaat.jamiat, name: x.jamaat.name, activity: x.activity, category: x.category,
        chosen: x.chosen.map((id) => x.photos.findIndex((p) => String(p._id) === id)), crops: x.crops, adjust: x.adjust,
        photos: x.photos.map(photoOut), texts: v.groups[i],
      })),
    });
  } catch (err) { sendFail(err, res, next); }
});

router.put("/forms/:code/heading-layout", chooser, async (req, res, next) => {
  try {
    const form = await findForm(req, req.params.code);
    const b = req.body || {};
    const adjust = { title: R.cleanAdjust(b.title), date: R.cleanAdjust(b.date) };
    await Form.updateOne({ _id: form._id }, { $set: { reportAdjust: adjust } });
    audit(req, "report_heading_saved", { target: { type: "form", id: String(form._id), label: form.title }, details: { arranged: "title / date moved or resized" } });
    res.json({ adjust });
  } catch (err) { sendFail(err, res, next); }
});

const headingOf = (form) => ({ title: form.reportTitle || "", date: form.reportDate || "", titleLang: form.reportTitleLang, dateLang: form.reportDateLang, adjust: form.reportAdjust || {} });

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

// A place's description (Lisan ud Dawat or English): printed in its "Description" box. Empty = an activity's own
// description (its variables filled), or no description for a Jamaat's own place.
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
    await ReportNote.updateOne({ form: form._id, jamaat: entry.jamaat._id, entry: entry.entry },
      { $set: { text, lang, by: { email: req.user.email, name: req.user.name || "", role: req.user.role } } }, { upsert: true });
    audit(req, "report_description_saved", { target: { type: "form", id: String(form._id), label: form.title }, details: { ...placeLabel(entry), letters: text.length, lang, before: entry.description.length } });
    res.json({ description: text, lang });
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
      report: true, jamaat: entry.jamaat._id, ...(entry.entry ? { reportEntry: entry.entry } : {}), addedBy: { email: req.user.email, name: req.user.name || "", role: req.user.role },
    });
    audit(req, "report_photo_added", { target: { type: "form", id: String(form._id), label: form.title }, details: { ...placeLabel(entry), file: fileName } });
    res.status(201).json({ photo: photoOut({ ...up.toObject(), field: "Added on Choose photos", at: up.createdAt, added: true, category: entry.category }) });
  } catch (err) { sendFail(err, res, next); }
});

// Media removes a photo from Choose photos and reports (kept in the database, marked deleted).
router.delete("/forms/:code/photos/:id", chooser, async (req, res, next) => {
  try {
    const form = await findForm(req, req.params.code);
    const id = F.unseal(req.params.id);
    const entry = id && (await photosOf(req, form)).find((x) => x.filled && x.photos.some((p) => String(p._id) === id));
    if (!entry) throw new InputError("Photo not found. Reload the page.", 404);
    const p = entry.photos.find((x) => String(x._id) === id);
    await FormUpload.updateOne({ _id: id }, { $set: { reportStatus: "D", reportDeletedAt: new Date(), reportDeletedBy: who(req) } });
    await ReportPick.updateMany({ form: form._id, jamaat: entry.jamaat._id }, { $pull: { uploads: p._id } });
    audit(req, "report_photo_deleted", { target: { type: "form", id: String(form._id), label: form.title }, details: { ...placeLabel(entry), file: p.name || "", added: !!p.added } });
    res.json({ ok: true });
  } catch (err) { sendFail(err, res, next); }
});

// The Lisan ud Dawat font of the reports, for the boxes where Media types (letters look different in other fonts).
// Checked again on each use (it can be changed on Report settings).
router.get("/font", async (req, res, next) => {
  try {
    const bytes = R.arabicFontBytes();
    if (!bytes) return res.status(404).end();
    const tag = `"font-${RS.version()}-${bytes.length}"`;
    res.set("Cache-Control", "private, no-cache");
    res.set("ETag", tag);
    if (req.get("if-none-match") === tag) return res.status(304).end();
    res.type(bytes.subarray(0, 4).toString("latin1") === "OTTO" ? "font/otf" : "font/ttf").send(Buffer.from(bytes));
  } catch (err) { next(err); }
});

// ---------- Report settings (Super Admin, Media) ----------
router.get("/settings", admin, async (req, res, next) => {
  try { res.json(await RS.get()); } catch (err) { next(err); }
});
router.put("/settings", admin, async (req, res, next) => {
  try {
    const b = req.body || {};
    const r = await RS.saveSizes({ jamaatSize: b.jamaatSize, descriptionSize: b.descriptionSize }, who(req));
    audit(req, "report_settings_saved", { target: { type: "report_settings", id: "main", label: "Report settings" }, details: {
      jamaatSize: r.settings.jamaatSize, descriptionSize: r.settings.descriptionSize, before: r.before,
    } });
    res.json(r.settings);
  } catch (err) { sendFail(err, res, next); }
});
const fontBody = express.raw({ type: "application/octet-stream", limit: (RS.MAX_FONT_MB + 1) * 1024 * 1024 });
router.put("/settings/font", admin, fontBody, async (req, res, next) => {
  try {
    const r = await RS.saveFont(req.body, fileNameOf(req), who(req));
    audit(req, "report_settings_saved", { target: { type: "report_settings", id: "main", label: "Report settings" }, details: { font: r.settings.font.name, file: r.settings.font.fileName, before: r.before } });
    res.json(r.settings);
  } catch (err) { sendFail(err, res, next); }
});
router.delete("/settings/font", admin, async (req, res, next) => {
  try {
    const r = await RS.resetFont(who(req));
    audit(req, "report_settings_saved", { target: { type: "report_settings", id: "main", label: "Report settings" }, details: { font: r.settings.font.name, before: r.before } });
    res.json(r.settings);
  } catch (err) { sendFail(err, res, next); }
});

// The categories' Lisan ud Dawat names (kept in the category master)
const reportCategories = () => ActivityCategory.find({ isActive: true, ...notDeleted() }).sort({ order: 1, name: 1 }).select("name nameAr").lean();
const categoryNamesOut = (list) => ({ categories: list.map((c) => ({ id: F.seal(c._id), name: c.name, nameAr: c.nameAr || "" })) });
router.get("/category-names", admin, async (req, res, next) => {
  try { res.json(categoryNamesOut(await reportCategories())); } catch (err) { next(err); }
});
router.put("/category-names", admin, async (req, res, next) => {
  try {
    const list = await reportCategories();
    const byId = new Map(list.map((c) => [String(c._id), c]));
    const changes = [];
    for (const x of Array.isArray((req.body || {}).names) ? req.body.names.slice(0, 100) : []) {
      const c = byId.get(String(F.unseal(x && x.id) || ""));
      if (!c) throw new InputError("A category was not found. Reload the page.", 404);
      const nameAr = clean(x.nameAr, 200);
      if (nameAr.length > 60) throw new InputError(`${c.name}: the name is too long (max 60 characters).`);
      if (nameAr && !/[\u0600-\u06ff\u0750-\u077f\ufb50-\ufdff\ufe70-\ufeff]/.test(nameAr)) throw new InputError(`${c.name}: type the name in Lisan ud Dawat, or leave it empty to print “${c.name}”.`);
      checkLetters(nameAr, c.name);
      if (nameAr !== (c.nameAr || "")) changes.push({ c, nameAr });
    }
    if (changes.length) {
      await ActivityCategory.bulkWrite(changes.map(({ c, nameAr }) => ({ updateOne: { filter: { _id: c._id }, update: { $set: { nameAr } } } })));
      audit(req, "report_settings_saved", { target: { type: "report_settings", id: "main", label: "Report settings" }, details: {
        categoryNames: changes.map(({ c, nameAr }) => `${c.name}: ${nameAr || "(none)"}`).join(", "),
        before: changes.map(({ c }) => `${c.name}: ${c.nameAr || "(none)"}`).join(", "),
      } });
    }
    res.json(categoryNamesOut(await reportCategories()));
  } catch (err) { sendFail(err, res, next); }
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
  form: j.formTitle, format: j.formatName, only: j.only || "", createdAt: j.createdAt,
  files: Object.fromEntries(Object.entries(j.files || {}).map(([k, f]) => [k, { name: f.name, pages: f.pages, size: f.size }])),
  failed: j.failed || 0, jamaats: j.jamaats || 0, places: j.places || 0, order: j.order || "jamiat", photos: j.photos || 0, notFilled: j.notFilled == null ? null : j.notFilled, noPhoto: j.noPhoto || 0,
});

async function runJob(job, { req, form, format, fileName, scope, order }) {
  job.status = "running";
  job.step = "Reading the responses";
  const list = await photosOf(req, form, { scope, order });
  const filled = list.filter((x) => x.filled);
  const slots = format.layout.slots;
  const maxPer = Math.max(...slots.map((s) => s.images.length));
  const upOf = new Map(filled.flatMap((x) => x.photos.map((p) => [String(p._id), p])));
  // one place per Jamaat (or per activity of a Jamaat, Biweekly forms), in the report's order
  const groups = filled.map((x) => ({ jamaatId: String(x.jamaat._id), jamiat: x.jamaat.jamiat, jamiatAr: x.jamaat.jamiatAr, jamaat: x.jamaat.name, jamaatAr: x.jamaat.nameAr, ...descOfPlace(x), photos: x.chosen.slice(0, maxPer).map((id) => upOf.get(id)), categories: x.chosen.slice(0, maxPer).map((id) => upOf.get(id).category || ""), crops: x.crops.slice(0, maxPer), adjust: x.adjust }))
    .filter((g) => g.photos.length);
  const withPhoto = new Set(groups.map((g) => g.jamaatId));
  const noPhoto = list.filledJamaats.filter((j) => !withPhoto.has(String(j._id))).map((j) => ({ jamaat: j }));
  const notFilled = list.filter((x) => !x.filled);
  // Each Jamaat's place on the page decides how many of its photos fit (extra ones are left out).
  groups.forEach((g, i) => { g.photos = g.photos.slice(0, slots[i % slots.length].images.length); g.categories = g.categories.slice(0, g.photos.length); });
  job.total = groups.reduce((n, g) => n + g.photos.length, 0);
  job.done = 0;
  job.jamaats = withPhoto.size;
  job.places = groups.length; // (more than the Jamaats when a Jamaat has several activities)
  const media = req.user.role === "media"; // Media doesn't get the list of Jamaats not filled
  job.notFilled = media ? null : notFilled.length;
  job.noPhoto = noPhoto.length;

  // photos are fetched a few at a time, ahead of where the report is (about 200 dpi for the largest box; a photo
  // only covers its box, so its shorter side is what matters: the copy is made a little larger)
  const W = Math.max(...R.photoBoxes(format.layout, { w: format.photoW, h: format.photoH }).flat().map((b) => Math.max(b.x1 - b.x0, b.y1 - b.y0) / R.MM), 20);
  const zoomed = groups.some((g) => (g.crops || []).some((c) => c && c.zoom > 1));
  const px = Math.min(zoomed ? 2400 : 2000, Math.max(300, Math.ceil((W / 25.4) * 200 * 1.5)));
  const queueOrder = groups.flatMap((g) => g.photos);
  const started = new Map();
  let next = 0;
  const start = () => { while (next < queueOrder.length && started.size - job.done < 6) { const u = queueOrder[next++]; if (!started.has(String(u._id))) started.set(String(u._id), fetchPhoto(u, px).catch(() => null)); } };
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
    const out = await R.buildReport({ bytes: Buffer.from(format.file.buffer || format.file), layout: format.layout, photoSize: { w: format.photoW, h: format.photoH }, groups, loadPhoto, title: form.title, heading: headingOf(form), categoryNames: await categoryNames() });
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
      note: `Jamaats that have not filled the form${scope && scope.only ? ` (${scope.jamaatLabel.length > 120 ? `${scope.count} chosen Jamaat${scope.count === 1 ? "" : "s"}` : scope.jamaatLabel})` : req.user.role === "jc" ? " (your Jamaats)" : ""}${scope && scope.cats ? ` · photos of ${scope.catLabel}` : ""} · made ${made}`,
      sections: [
        { title: "Not filled", rows: notFilled.map((x) => ({ jamiat: x.jamaat.jamiat, jamaat: x.jamaat.name })), empty: "Every Jamaat has filled the form." },
        ...(noPhoto.length ? [{ title: scope && scope.cats ? `Filled, but no photo in ${scope.catLabel}` : "Filled, but no photo", rows: noPhoto.map((x) => ({ jamiat: x.jamaat.jamiat, jamaat: x.jamaat.name })) }] : []),
      ],
    });
    const p2 = path.join(DIR, `${job.id}-not-filled.pdf`);
    await fs.promises.writeFile(p2, nf);
    job.files.notFilled = { path: p2, name: `${base} - not filled.pdf`, pages: null, size: nf.length };
  }
  job.status = "done";
  job.step = "Ready";
  audit(req, "report_generated", { target: { type: "form", id: String(form._id), label: form.title }, details: {
    format: format.name, ...(scope ? { only: scope.label.slice(0, 500) } : {}), order: order === "category" ? "by category" : "by Jamiat", jamaats: job.jamaats, places: job.places, photos: job.photos || 0, failedPhotos: job.failed || 0, notFilled: job.notFilled, noPhoto: job.noPhoto,
    pages: job.files.photos ? job.files.photos.pages : 0,
  } });
  // listed on the Generate page (to make the same report again)
  await ReportRun.create({
    owner: req.user.id, by: { email: req.user.email, name: req.user.name || "", role: req.user.role },
    form: form._id, formTitle: form.title, format: format._id, formatName: format.name, name: fileName || "",
    fileName: job.files.photos ? job.files.photos.name : "", jobId: job.id,
    pages: job.files.photos ? job.files.photos.pages : 0, jamaats: job.jamaats, photos: job.photos || 0, order,
    ...(scope ? { onlyJamiats: scope.jamiats, onlyJamaats: scope.jamaats, onlyCategories: scope.categories, onlyLabel: scope.label.slice(0, 2000), onlyJamaatLabel: scope.jamaatLabel.slice(0, 2000) } : {}),
  }).catch((err) => console.error("report history:", err.message));
}

router.post("/generate", async (req, res, next) => {
  try {
    const b = req.body || {};
    const form = await findForm(req, b.form);
    const format = await findFormat(b.format, true);
    // the name the report is downloaded as (typed on the Generate page; empty = "<form title> - report")
    const typed = clean(String(b.name || "").replace(/\.pdf\s*$/i, ""), 120);
    const fileName = typed ? fileSafe(typed) : "";
    const scope = await chosenScope(req, b.jamiats, b.jamaats, b.categories);
    const order = orderOf(b.order);
    sweep();
    const running = [...jobs.values()].find((j) => j.owner === req.user.id && (j.status === "queued" || j.status === "running"));
    if (running) throw new InputError("Your last report is still being made. Wait for it to finish.", 409);
    const job = { id: crypto.randomBytes(12).toString("hex"), owner: req.user.id, status: "queued", step: "Waiting for another report to finish", done: 0, total: 0, createdAt: Date.now(), formTitle: form.title, formatName: format.name, only: scope ? scope.label : "", order };
    jobs.set(job.id, job);
    const user = { ...req.user };
    const fakeReq = { user, ip: req.ip, headers: req.headers, get: req.get.bind(req), originalUrl: req.originalUrl, method: req.method, sessionId: req.sessionId, socket: req.socket };
    queue = queue.then(() => runJob(job, { req: fakeReq, form, format, fileName, scope, order }).catch((err) => {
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
      Form.find({ _id: { $in: runs.map((r) => r.form) }, stage: { $in: stagesFor(req) }, ...notDeleted() }).select("code fields.type").lean(),
      ReportFormat.find({ _id: { $in: runs.map((r) => r.format) }, ...notDeleted() }).select("_id").lean(),
    ]);
    const codeOf = new Map(forms.filter((f) => photoFields(f).length).map((f) => [String(f._id), f.code]));
    const catNames = new Map((await ActivityCategory.find({ _id: { $in: runs.flatMap((r) => r.onlyCategories || []) }, ...notDeleted() }).select("name").lean()).map((c) => [String(c._id), c.name]));
    const fmtOk = new Set(formats.map((f) => String(f._id)));
    res.json({
      reports: runs.map((r) => {
        const j = r.jobId && jobs.get(r.jobId);
        const mine = String(r.owner) === req.user.id;
        return {
          id: F.seal(r._id), at: r.createdAt, formTitle: r.formTitle, formatName: r.formatName,
          name: r.name || "", fileName: r.fileName || "", pages: r.pages || 0, jamaats: r.jamaats || 0, photos: r.photos || 0,
          // made for some Jamiats / Jamaats only (sealed ids: to make it again for the same ones)
          // (reports made before categories could be chosen: the label is only the Jamiats / Jamaats)
          only: r.onlyLabel || "", onlyJamaatLabel: r.onlyJamaatLabel || ((r.onlyCategories || []).length ? "" : r.onlyLabel || ""),
          order: r.order || "jamiat",
          onlyJamiats: (r.onlyJamiats || []).map(F.seal), onlyJamaats: (r.onlyJamaats || []).map(F.seal),
          onlyCategories: (r.onlyCategories || []).map((id) => catNames.get(String(id))).filter(Boolean), // names (to tick them again)
          ...(all && !mine ? { by: (r.by && (r.by.name || r.by.email)) || "" } : {}),
          form: codeOf.get(String(r.form)) || "", format: fmtOk.has(String(r.format)) ? F.seal(r.format) : "",
          job: mine && j && j.status === "done" ? { id: j.id, files: Object.keys(j.files || {}) } : null,
        };
      }),
    });
  } catch (err) { next(err); }
});

module.exports = router;
module.exports._test = { photosOf, readPlaceId, placeId }; // (tests)
