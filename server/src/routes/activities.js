// Activities module (Super Admin and JC, same rights): one shared list of activities, each with
// Activity Name, Description, Category, Month (Hijri) and Week (1–4). Categories come from the category master
// (database only). Weeks: lib/activityWeeks.js.
//   GET    /             the list + the categories + the months that can be chosen
//   POST   /             add one       { name, description, categoryId, month, week }
//   PATCH  /:id          change one    { name?, description?, categoryId?, month?, week? }
//   DELETE /:id          status "D" (kept in the database, can't be restored)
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
const { monthChoices, parseWeek, weekText, monthLabel, isMonth } = require("../lib/activityWeeks");
const { currentMonth } = require("../lib/month");

const router = express.Router();
router.use(requireAuth, requireRole("superadmin", "jc"), (req, res, next) => {
  res.set("Cache-Control", "no-store");
  if (!isDbReady()) return res.status(503).json({ error: "Database is starting, please try again in a moment." });
  next();
});

const DUPLICATE = "An activity with this name already exists in this category for that month and week.";
const FIELDS = [["name", "Activity Name"], ["description", "Description"], ["categoryName", "Category"], ["month", "Month", (m) => (m ? monthLabel(m) : "")], ["week", "Week"]];

const out = (a, catName) => ({
  id: String(a._id),
  name: a.name,
  description: a.description || "",
  categoryId: String(a.category),
  category: catName || "",
  month: a.month || "",
  monthLabel: a.month ? monthLabel(a.month) : "",
  week: a.week || null,
  weekDates: a.month && a.week ? weekText(a.month, a.week) : "",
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
function parseDescription(v) {
  const s = activityImport.cleanDescription(v);
  if (s.length > DESCRIPTION_MAX) throw new InputError(`Description is too long (max ${DESCRIPTION_MAX} characters).`);
  return s;
}
function parseMonthKey(v) {
  const m = String(v || "").trim();
  if (!isMonth(m)) throw new InputError("Choose the Month.");
  if (!monthChoices().some((x) => x.key === m)) throw new InputError("That month is too far back or ahead.");
  return m;
}
function parseWeekNo(v) {
  const w = parseWeek(v);
  if (!w) throw new InputError("Choose the Week (1, 2, 3 or 4).");
  return w;
}
async function findCategory(id) {
  if (!id) throw new InputError("Choose the Category.");
  const c = await ActivityCategory.findOne({ _id: requireId(id, "Category"), ...notDeleted(), isActive: true }).select("name").lean();
  if (!c) throw new InputError("This category is not in the category master.", 400);
  return c;
}
async function checkFree(categoryId, name, month, week, exceptId) {
  const q = { category: categoryId, nameKey: nameKey(name), month, week, ...notDeleted(), ...(exceptId ? { _id: { $ne: exceptId } } : {}) };
  if (await ActivityItem.exists(q)) throw new InputError(DUPLICATE, 409);
}
async function categoryNames() {
  const cats = await ActivityCategory.find().select("name").lean(); // deleted ones too, for old activities
  return new Map(cats.map((c) => [String(c._id), c.name]));
}

// ---------- GET /api/activities ----------
router.get("/", async (req, res, next) => {
  try {
    const [items, cats, names] = await Promise.all([
      ActivityItem.find(notDeleted()).sort({ createdAt: -1 }).lean(),
      activityImport.activeCategories(),
      categoryNames(),
    ]);
    res.json({
      categories: cats.map((c) => ({ id: String(c._id), name: c.name })),
      activities: items.map((a) => out(a, names.get(String(a.category)))),
      months: monthChoices(),
      currentMonth: currentMonth(),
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
    const description = parseDescription(body.description);
    const cat = await findCategory(body.categoryId);
    const month = parseMonthKey(body.month);
    const week = parseWeekNo(body.week);
    await checkFree(cat._id, name, month, week);
    const a = await ActivityItem.create({ name, nameKey: nameKey(name), description, category: cat._id, month, week, createdBy: req.user.email, updatedBy: req.user.email });
    audit(req, "activity_created", { target: target(a, cat.name), changes: diff(null, { ...a.toObject(), categoryName: cat.name }, FIELDS) });
    res.status(201).json({ activity: out(a, cat.name) });
  } catch (err) {
    sendError(err, res, next, DUPLICATE);
  }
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
    if ("description" in body) a.description = parseDescription(body.description);
    if ("categoryId" in body && String(body.categoryId) !== String(a.category)) {
      const cat = await findCategory(body.categoryId);
      a.category = cat._id;
      catName = cat.name;
    }
    if ("month" in body && body.month !== a.month) a.month = parseMonthKey(body.month);
    if ("week" in body && Number(body.week) !== a.week) a.week = parseWeekNo(body.week);
    if (a.nameKey !== before.nameKey || String(a.category) !== String(before.category) || a.month !== before.month || a.week !== before.week) await checkFree(a.category, a.name, a.month, a.week, a._id);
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
