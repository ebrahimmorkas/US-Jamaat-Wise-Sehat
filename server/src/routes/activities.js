// Activities module (Super Admin and JC, same rights): one shared list of activities, each with
// Activity Name, Description and Category. Categories come from the category master (database only).
//   GET    /             the list + the categories
//   POST   /             add one       { name, description, categoryId }
//   PATCH  /:id          change one    { name?, description?, categoryId? }
//   DELETE /:id          status "D" (kept in the database, can't be restored)
// Description variables ({name} in a description, filled from the form question tagged with it; else the fallback):
//   POST /variables { name, fallback }   PATCH /variables/:id { name?, fallback? } (a new name is changed in every
//   description too)   DELETE /variables/:id (not while a description uses it)
// Bulk upload (Excel): GET /bulk/sample, POST /bulk/preview (every row checked, nothing saved),
//   POST /bulk (adds the rows that are OK; a failed row never stops the others). Format: services/activityImport.js.
const express = require("express");
const activityImport = require("../services/activityImport");
const { isDbReady } = require("../db");
const { requireAuth, requireRole } = require("../middleware/auth");
const ActivityItem = require("../models/ActivityItem");
const ActivityCategory = require("../models/ActivityCategory");
const { nameKey, NAME_MAX, DESCRIPTION_MAX } = require("../models/ActivityItem");
const { audit, diff } = require("../services/audit");
const { InputError, requireId, sendError } = require("../lib/validate");
const { DELETED, notDeleted, isDeleted, markDeleted, statusChange } = require("../lib/softDelete");
const ActivityVariable = require("../models/ActivityVariable");
const AT = require("../services/activityText");

const router = express.Router();
router.use(requireAuth, requireRole("superadmin", "jc"), (req, res, next) => {
  res.set("Cache-Control", "no-store");
  if (!isDbReady()) return res.status(503).json({ error: "Database is starting, please try again in a moment." });
  next();
});

const DUPLICATE = "An activity with this name already exists in this category.";
const FIELDS = [["name", "Activity Name"], ["description", "Description"], ["categoryName", "Category"]];

const out = (a, catName) => ({
  id: String(a._id),
  name: a.name,
  description: a.description || "",
  categoryId: String(a.category),
  category: catName || "",
  createdBy: a.createdBy || "",
  createdAt: a.createdAt || null,
  updatedBy: a.updatedBy || "",
  updatedAt: a.updatedAt || null,
});
const target = (a, catName) => ({ type: "activity", id: String(a._id), label: `${a.name} (${catName})` });

function parseName(v) {
  const s = activityImport.cleanName(v);
  if (!s) throw new InputError("Enter the Activity Name.");
  if (s.length > NAME_MAX) throw new InputError(`Activity Name is too long (max ${NAME_MAX} characters).`);
  return s;
}
async function parseDescription(v) {
  const s = activityImport.cleanDescription(v);
  if (s.length > DESCRIPTION_MAX) throw new InputError(`Description is too long (max ${DESCRIPTION_MAX} characters).`);
  const names = AT.namesIn(s);
  if (names.length) {
    const vars = await AT.variables();
    const unknown = names.filter((n) => !vars.has(n));
    if (unknown.length) throw new InputError(`The description uses ${unknown.map((n) => `{${n}}`).join(", ")}, which ${unknown.length === 1 ? "is not a variable" : "are not variables"}. Add ${unknown.length === 1 ? "it" : "them"} under Description variables first (or check the spelling).`);
  }
  return s;
}
const varOut = (v) => ({ id: String(v._id), name: v.name, fallback: v.fallback || "", updatedBy: v.updatedBy || v.createdBy || "", updatedAt: v.updatedAt || null });
async function findCategory(id) {
  if (!id) throw new InputError("Choose the Category.");
  const c = await ActivityCategory.findOne({ _id: requireId(id, "Category"), ...notDeleted(), isActive: true }).select("name").lean();
  if (!c) throw new InputError("This category is not in the category master.", 400);
  return c;
}
async function checkFree(categoryId, name, exceptId) {
  const q = { category: categoryId, nameKey: nameKey(name), ...notDeleted(), ...(exceptId ? { _id: { $ne: exceptId } } : {}) };
  if (await ActivityItem.exists(q)) throw new InputError(DUPLICATE, 409);
}
async function categoryNames() {
  const cats = await ActivityCategory.find().select("name").lean(); // deleted ones too, for old activities
  return new Map(cats.map((c) => [String(c._id), c.name]));
}

// ---------- GET /api/activities ----------
router.get("/", async (req, res, next) => {
  try {
    const [items, cats, names, vars] = await Promise.all([
      ActivityItem.find(notDeleted()).sort({ createdAt: -1 }).lean(),
      activityImport.activeCategories(),
      categoryNames(),
      ActivityVariable.find(notDeleted()).sort({ name: 1 }).lean(),
    ]);
    res.json({
      variables: vars.map(varOut), // (+ {jamaat}, always there)
      categories: cats.map((c) => ({ id: String(c._id), name: c.name })),
      activities: items.map((a) => out(a, names.get(String(a.category)))),
      limits: { name: NAME_MAX, description: DESCRIPTION_MAX, rows: activityImport.MAX_ROWS },
    });
  } catch (err) {
    next(err);
  }
});

// ---------- Bulk upload from Excel ----------
const excelBody = express.raw({ type: "application/octet-stream", limit: 5 * 1024 * 1024 });
const fileOf = (req) => {
  if (!Buffer.isBuffer(req.body) || !req.body.length) throw new InputError("Choose the Excel file.");
  return req.body;
};
const rowOut = ({ data, ...r }) => r; // no ids in the answer

router.get("/bulk/sample", async (req, res, next) => {
  try {
    const wb = await activityImport.sampleBook();
    const buf = await wb.xlsx.writeBuffer();
    res.set({ "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Content-Disposition": 'attachment; filename="Activities - bulk upload sample.xlsx"' });
    res.send(Buffer.from(buf));
  } catch (err) {
    sendError(err, res, next);
  }
});

router.post("/bulk/preview", excelBody, async (req, res, next) => {
  try {
    const rows = await activityImport.plan(await activityImport.readFile(fileOf(req)));
    res.json({ rows: rows.map(rowOut), ok: rows.filter((r) => r.ok).length, errors: rows.filter((r) => !r.ok).length });
  } catch (err) {
    sendError(err, res, next);
  }
});

router.post("/bulk", excelBody, async (req, res, next) => {
  try {
    let file = "";
    try { file = decodeURIComponent(String(req.get("x-file-name") || "")).slice(0, 120); } catch { file = ""; }
    const rows = await activityImport.plan(await activityImport.readFile(fileOf(req)));
    let added = 0;
    for (const r of rows) {
      if (!r.ok) continue;
      // One row at a time: if a row fails here, it is noted and the next rows are still added.
      try {
        const { categoryName, ...data } = r.data;
        const a = await ActivityItem.create({ ...data, createdBy: req.user.email, updatedBy: req.user.email });
        added++;
        r.added = true;
        audit(req, "activity_created", {
          target: target(a, categoryName),
          changes: diff(null, { ...a.toObject(), categoryName }, FIELDS),
          details: { bulk: true, file, row: r.row },
        });
      } catch (e) {
        r.ok = false;
        r.error = e && e.code === 11000 ? DUPLICATE : e && e.name === "ValidationError" ? Object.values(e.errors).map((x) => x.message).join(" ") : "Couldn't be added. Try again.";
      }
    }
    const errors = rows.filter((r) => !r.ok).length;
    if (added || errors) audit(req, "activities_uploaded", { details: { file, rows: rows.length, added, failed: errors } });
    res.status(added ? 201 : 200).json({ rows: rows.map(rowOut), added, errors });
  } catch (err) {
    sendError(err, res, next);
  }
});

// ---------- POST /api/activities ----------
router.post("/", async (req, res, next) => {
  try {
    const body = req.body || {};
    const name = parseName(body.name);
    const description = await parseDescription(body.description);
    const cat = await findCategory(body.categoryId);
    await checkFree(cat._id, name);
    const a = await ActivityItem.create({ name, nameKey: nameKey(name), description, category: cat._id, createdBy: req.user.email, updatedBy: req.user.email });
    audit(req, "activity_created", { target: target(a, cat.name), changes: diff(null, { ...a.toObject(), categoryName: cat.name }, FIELDS) });
    res.status(201).json({ activity: out(a, cat.name) });
  } catch (err) {
    sendError(err, res, next, DUPLICATE);
  }
});

// ---------- Description variables ----------
const VAR_TAKEN = "A variable with this name already exists.";
function parseVarName(v) {
  const s = String(v == null ? "" : v).trim().replace(/^\{|\}$/g, "").trim().toLowerCase();
  if (!s) throw new InputError("Enter the variable's name.");
  if (!ActivityVariable.NAME_RE.test(s)) throw new InputError("A variable's name: small letters, digits and _ only, starting with a letter (at most 30), e.g. people or people_count.");
  if (s === AT.JAMAAT.name) throw new InputError("{jamaat} is already there: it is the Jamaat's own name. Choose another name.");
  return s;
}
function parseFallback(v) {
  const s = String(v == null ? "" : v).replace(/\s+/g, " ").trim();
  if (s.length > ActivityVariable.FALLBACK_MAX) throw new InputError(`The fallback is too long (max ${ActivityVariable.FALLBACK_MAX} characters).`);
  return s;
}
const varTarget = (v) => ({ type: "activity_variable", id: String(v._id), label: `{${v.name}}` });
const VAR_FIELDS = [["name", "Name"], ["fallback", "Fallback"]];
// the activities whose description uses {name}
async function usersOf(name) {
  const re = new RegExp(`\\{\\s*${name}\\s*\\}`, "i");
  return ActivityItem.find({ ...notDeleted(), description: re }).select("name description").lean();
}

router.post("/variables", async (req, res, next) => {
  try {
    const b = req.body || {};
    const name = parseVarName(b.name);
    if (await ActivityVariable.exists({ name, ...notDeleted() })) throw new InputError(VAR_TAKEN, 409);
    const v = await ActivityVariable.create({ name, fallback: parseFallback(b.fallback), createdBy: req.user.email, updatedBy: req.user.email });
    audit(req, "activity_variable_saved", { target: varTarget(v), changes: diff(null, v.toObject(), VAR_FIELDS) });
    res.status(201).json({ variable: varOut(v) });
  } catch (err) { sendError(err, res, next, VAR_TAKEN); }
});

router.patch("/variables/:id", async (req, res, next) => {
  try {
    const b = req.body || {};
    const v = await ActivityVariable.findById(requireId(req.params.id, "variable"));
    if (!v || isDeleted(v)) throw new InputError("This variable was deleted or doesn't exist.", 404);
    const before = v.toObject();
    if ("name" in b) v.name = parseVarName(b.name);
    if ("fallback" in b) v.fallback = parseFallback(b.fallback);
    let renamed = 0;
    if (v.name !== before.name) {
      if (await ActivityVariable.exists({ name: v.name, ...notDeleted(), _id: { $ne: v._id } })) throw new InputError(VAR_TAKEN, 409);
      // the descriptions that use it are changed too
      const re = new RegExp(`\\{\\s*${before.name}\\s*\\}`, "gi");
      for (const a of await usersOf(before.name)) {
        await ActivityItem.updateOne({ _id: a._id }, { $set: { description: a.description.replace(re, `{${v.name}}`), updatedBy: req.user.email } });
        renamed++;
      }
    }
    const changes = diff(before, v.toObject(), VAR_FIELDS);
    if (changes.length) {
      v.updatedBy = req.user.email;
      await v.save();
      audit(req, "activity_variable_saved", { target: varTarget(v), changes, details: renamed ? { descriptionsChanged: renamed } : undefined });
    }
    res.json({ variable: varOut(v), descriptionsChanged: renamed });
  } catch (err) { sendError(err, res, next, VAR_TAKEN); }
});

router.delete("/variables/:id", async (req, res, next) => {
  try {
    const v = await ActivityVariable.findById(requireId(req.params.id, "variable"));
    if (!v || isDeleted(v)) throw new InputError("This variable was deleted or doesn't exist.", 404);
    const used = await usersOf(v.name);
    if (used.length) throw new InputError(`{${v.name}} is used in the description of ${used.slice(0, 5).map((a) => a.name).join(", ")}${used.length > 5 ? ` and ${used.length - 5} more` : ""}. Take it out of ${used.length === 1 ? "that description" : "those descriptions"} first.`, 409);
    markDeleted(v, req.user.email);
    await v.save();
    audit(req, "activity_variable_deleted", { target: varTarget(v), changes: [statusChange("A", DELETED)] });
    res.status(204).end();
  } catch (err) { sendError(err, res, next); }
});

// ---------- PATCH /api/activities/:id ----------
router.patch("/:id", async (req, res, next) => {
  try {
    const body = req.body || {};
    const a = await ActivityItem.findById(requireId(req.params.id, "activity")).select("+nameKey");
    if (!a || isDeleted(a)) throw new InputError("This activity was deleted or doesn't exist.", 404);
    const names = await categoryNames();
    const before = { ...a.toObject(), categoryName: names.get(String(a.category)) || "" };
    let catName = before.categoryName;
    if ("name" in body) { a.name = parseName(body.name); a.nameKey = nameKey(a.name); }
    if ("description" in body) a.description = await parseDescription(body.description);
    if ("categoryId" in body && String(body.categoryId) !== String(a.category)) {
      const cat = await findCategory(body.categoryId);
      a.category = cat._id;
      catName = cat.name;
    }
    if (a.nameKey !== before.nameKey || String(a.category) !== String(before.category)) await checkFree(a.category, a.name, a._id);
    const changes = diff(before, { ...a.toObject(), categoryName: catName }, FIELDS);
    if (changes.length) {
      a.updatedBy = req.user.email;
      await a.save();
      audit(req, "activity_updated", { target: target(a, catName), changes });
    }
    res.json({ activity: out(a, catName) });
  } catch (err) {
    sendError(err, res, next, DUPLICATE);
  }
});

// ---------- DELETE /api/activities/:id ----------
router.delete("/:id", async (req, res, next) => {
  try {
    const a = await ActivityItem.findById(requireId(req.params.id, "activity"));
    if (!a) throw new InputError("Activity not found.", 404);
    if (isDeleted(a)) throw new InputError(`${a.name} is already deleted.`, 409);
    const catName = (await categoryNames()).get(String(a.category)) || "";
    markDeleted(a, req.user.email);
    await a.save();
    audit(req, "activity_deleted", { target: target(a, catName), changes: [statusChange("A", DELETED)] });
    res.status(204).end();
  } catch (err) {
    sendError(err, res, next);
  }
});

module.exports = router;
