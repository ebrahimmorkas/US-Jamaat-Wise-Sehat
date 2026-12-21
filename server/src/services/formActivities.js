// Activities in Biweekly forms: the Activity question lists the Activities module's activities (grouped by
// category) plus "Other". Each chosen activity is one entry of the answer, with the answers to the questions
// asked for each activity (some only for some categories):
//   answers[<activity question key>] = [{ id, activity, other, name, category, categoryName, answers: { <key>: value } }]
//   id        stays the same while a response is edited (the browser makes it)
//   activity  the ActivityItem id (as a string; null for Other)   name / categoryName  as they were when sent
// The form page never sees database ids: activities and categories get a fixed opaque code (F.publicId).
const ActivityItem = require("../models/ActivityItem");
const ActivityCategory = require("../models/ActivityCategory");
const { notDeleted } = require("../lib/softDelete");
const F = require("./forms");
const AT = require("./activityText");

const pubAct = (id) => F.publicId("activity", id);
const pubCat = (id) => F.publicId("category", id);

/** Every category's name by id (active or not: old answers and conditions keep their names). */
async function categoryNames() {
  const all = await ActivityCategory.find({}).select("name").lean();
  return new Map(all.map((c) => [String(c._id), c.name]));
}
/** Active categories in their order: [{ id, name }]. */
async function activeCategories() {
  const list = await ActivityCategory.find({ ...notDeleted(), isActive: true }).sort({ order: 1, name: 1 }).select("name").lean();
  return list.map((c) => ({ id: String(c._id), name: c.name }));
}

const entriesOf = (v) => (Array.isArray(v) ? v.filter((e) => e && typeof e === "object" && e.answers && typeof e.answers === "object") : []);
const activityField = (form) => (form.fields || []).find((f) => f.type === "activity" && !f.hidden) || (form.fields || []).find((f) => f.type === "activity");

/**
 * What checking and showing a Biweekly form needs: the activities and categories that can be chosen now,
 * plus those in `previous` (an earlier response being edited: an activity deleted since stays accepted).
 */
async function context(form, previous) {
  const [cats, names, items, vars] = await Promise.all([
    activeCategories(),
    categoryNames(),
    ActivityItem.find({ ...notDeleted() }).select("name description category").lean(),
    AT.variables(),
  ]);
  const active = new Set(cats.map((c) => c.id));
  // (the description shown on the form: its variables as their fallback, e.g. "many"; the report fills them)
  const list = items.filter((a) => active.has(String(a.category)))
    .map((a) => ({ id: String(a._id), name: a.name, description: AT.fill(a.description || "", vars), category: String(a.category), categoryName: names.get(String(a.category)) || "" }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const itemByToken = new Map(list.map((a) => [pubAct(a.id), a]));
  const catByToken = new Map(cats.map((c) => [pubCat(c.id), c]));
  // Kept from the response being edited (deleted or moved since).
  const f = activityField(form);
  for (const e of entriesOf(f && previous ? previous[f.key] : null)) {
    if (e.activity && !itemByToken.has(pubAct(e.activity))) {
      itemByToken.set(pubAct(e.activity), { id: String(e.activity), name: e.name, description: "", category: String(e.category || ""), categoryName: e.categoryName || "" });
    }
    if (e.category && !catByToken.has(pubCat(e.category))) catByToken.set(pubCat(e.category), { id: String(e.category), name: e.categoryName || "" });
  }
  return { cats, names, list, itemByToken, catByToken };
}

/** The lists for the form page (codes, never ids). */
function publicLists(ctx) {
  return {
    categories: ctx.cats.map((c) => ({ id: pubCat(c.id), name: c.name })),
    activities: ctx.list.map((a) => ({ id: pubAct(a.id), name: a.name, description: a.description, category: pubCat(a.category) })),
  };
}

/** A saved entry as the form page uses it while editing (codes instead of ids; files: name and size). */
function entryForBrowser(e, files) {
  return {
    id: e.id, other: !!e.other, name: e.name || "", categoryName: e.categoryName || "",
    activity: e.other || !e.activity ? "" : pubAct(e.activity),
    category: e.category ? pubCat(e.category) : "",
    answers: files(e.answers || {}),
  };
}

module.exports = { pubAct, pubCat, categoryNames, activeCategories, context, publicLists, entryForBrowser, entriesOf, activityField };
