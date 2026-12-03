// The "Activities (choose many)" question of Forms: its choices come from the Activities module
// (Super Admin + JC), by each activity's Month and Week (Hijri Misri; lib/activityWeeks.js):
//   - a normal form: the activities FOR the month the form was CREATED (activities added later for that month too);
//   - a "Fortnightly activity report" form (form.kind = "fortnightly", one form used again and again): the
//     activities of the fortnight that has just finished (Weeks 1–2 or 3–4), changing by itself every two weeks.
// A question can be limited to some categories (none ticked = all).
//
// Answers: one entry per activity (services/forms.readActivities), with the activity's id (its description goes
// in the report), photos for it, and activities typed by the person ("Other activities"). A name that appears
// twice in one list gets "(Category, Week N)" after it so each choice is unique.
const ActivityItem = require("../models/ActivityItem");
const ActivityCategory = require("../models/ActivityCategory");
const { notDeleted } = require("../lib/softDelete");
const { currentMonth, isMonth, monthLabel, rangeText } = require("../lib/month");
const { reportPeriod, weekText } = require("../lib/activityWeeks");

/** The Hijri month a normal form's activity questions use: the month it was created (a new form: this month). */
const formMonth = (form) => currentMonth(form && form.createdAt ? new Date(form.createdAt) : new Date());

const monthOut = (month) => ({ key: month, label: monthLabel(month), range: rangeText(month) });

/**
 * What a form's activity questions list now: { month, weeks: null | [a, b], label, range }.
 * kind: the form's kind (a form being built may not be saved yet).
 */
function formPeriod(form, kind = form && form.kind) {
  if (kind === "fortnightly") { const p = reportPeriod(); return { month: p.month, weeks: p.weeks, label: p.label, range: p.range }; }
  const m = formMonth(form);
  return { month: m, weeks: null, label: monthLabel(m), range: rangeText(m) };
}

/** Active categories in their order: [{ id, name }]. */
async function categories() {
  const cats = await ActivityCategory.find({ ...notDeleted(), isActive: true }).sort({ order: 1, name: 1 }).select("name").lean();
  return cats.map((c) => ({ id: String(c._id), name: c.name }));
}

/**
 * The activities of a month (only some weeks when `weeks` is given), not deleted:
 * [{ name, categoryId, category, week }] by week, category, then name.
 */
async function monthActivities(month, cats, weeks = null) {
  const m = isMonth(month) ? month : currentMonth();
  const list = cats || await categories();
  const order = new Map(list.map((c, i) => [c.id, i]));
  const q = { ...notDeleted(), month: m, ...(weeks ? { week: { $in: weeks } } : {}) };
  const items = await ActivityItem.find(q).select("name category week").lean();
  return items
    .filter((a) => order.has(String(a.category)))
    .map((a) => ({ id: String(a._id), name: a.name, categoryId: String(a.category), category: list[order.get(String(a.category))].name, week: a.week || null, order: order.get(String(a.category)) }))
    .sort((a, b) => (a.week || 9) - (b.week || 9) || a.order - b.order || a.name.localeCompare(b.name));
}
const periodActivities = (period, cats) => monthActivities(period.month, cats, period.weeks);

/** Where a choice is listed in the dropdown: "Week 1 · Tibb" (or just the category for activities with no week). */
const groupOf = (a) => (a.week ? `Week ${a.week} · ${a.category}` : a.category);

/** The choices of one question from the period's activities: [{ label, group, category, categoryId, week }]. */
function choicesFor(field, all) {
  const want = field.categories && field.categories.length ? new Set(field.categories.map(String)) : null;
  const list = all.filter((a) => !want || want.has(a.categoryId));
  const count = new Map();
  for (const a of list) { const k = a.name.toLowerCase(); count.set(k, (count.get(k) || 0) + 1); }
  return list.map((a) => ({
    label: count.get(a.name.toLowerCase()) > 1 ? `${a.name} (${a.category}${a.week ? `, Week ${a.week}` : ""})` : a.name,
    id: a.id, group: groupOf(a), category: a.category, categoryId: a.categoryId, week: a.week,
  }));
}

/** For a form: Map(field key -> choices) for each activity question (one database read). */
async function formChoices(form) {
  const fields = (form.fields || []).filter((f) => f.type === "activity");
  const out = new Map();
  if (!fields.length) return out;
  const all = await periodActivities(formPeriod(form));
  for (const f of fields) out.set(f.key, choicesFor(f, all));
  return out;
}

module.exports = { formMonth, formPeriod, monthOut, categories, monthActivities, periodActivities, choicesFor, formChoices, groupOf, weekText };
