// Bulk upload of activities from Excel (Super Admin, JC).
// The file: a sheet "Activities" (else the first sheet) with a header row and these columns (any order, extra columns ignored):
//   Activity Name  required (may be Arabic)
//   Description    optional (may be Arabic; new lines are kept)
//   Category       required: one of the categories in the category master (Tibb, Riyadah, Nazafat, Project)
//   Month          the Hijri month it is for: "Jumadal Ukhra 1448" (dropdown) or "1448-06"; empty = this month
//   Week           required: 1, 2, 3 or 4 (Week 1 = days 1–7, 2 = 8–14, 3 = 15–21, 4 = 22 to the end)
// Every row is checked on its own: a row with a problem is noted with the reason and the next rows are still
// checked (and added). Nothing is saved by the check (preview); adding adds only the rows that are OK.
const ExcelJS = require("exceljs");
const ActivityItem = require("../models/ActivityItem");
const ActivityCategory = require("../models/ActivityCategory");
const { nameKey, NAME_MAX, DESCRIPTION_MAX } = require("../models/ActivityItem");
const { monthChoices, parseMonth, parseWeek, monthLabel } = require("../lib/activityWeeks");
const { currentMonth } = require("../lib/month");
const { notDeleted } = require("../lib/softDelete");
const { InputError } = require("../lib/validate");

const MAX_ROWS = 5000;
const HEADERS = ["Activity Name", "Description", "Category", "Month", "Week"];

const key = (s) => String(s || "").replace(/\s+/g, " ").trim().toLowerCase();
const cleanName = (s) => String(s || "").replace(/\s+/g, " ").trim();
const cleanDescription = (s) => String(s || "").replace(/\r\n?/g, "\n").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();

/** The text of a cell (links, formulas and rich text included). */
function cellText(cell) {
  const v = cell.value;
  if (v == null) return "";
  if (typeof v === "object") {
    if (v.text !== undefined) return typeof v.text === "string" ? v.text : (v.text.richText || []).map((r) => r.text).join("");
    if (v.richText) return v.richText.map((r) => r.text).join("");
    if (v.result !== undefined) return v.result == null ? "" : String(v.result);
    if (v instanceof Date) return cell.text || v.toISOString().slice(0, 10);
  }
  return String(cell.text != null && cell.text !== "" ? cell.text : v);
}

/** Active categories, in their order: [{ _id, name }]. */
async function activeCategories() {
  return ActivityCategory.find({ ...notDeleted(), isActive: true }).sort({ order: 1, name: 1 }).select("name").lean();
}

/** Reads the file: [{ row, name, description, category }] (raw text). */
async function readFile(buffer) {
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(buffer); } catch {
    throw new InputError("This file couldn't be read. Save it as an Excel workbook (.xlsx) and try again.");
  }
  const ws = wb.worksheets.find((w) => key(w.name) === "activities") || wb.worksheets[0];
  if (!ws) throw new InputError("The file has no sheets.");
  // Header row: the first of the top 10 rows that has an "Activity Name" (or "Name") column.
  let head = 0;
  const cols = {};
  for (let r = 1; r <= Math.min(10, ws.rowCount) && !head; r++) {
    const found = {};
    ws.getRow(r).eachCell((c, n) => {
      const h = key(cellText(c)).replace(/[^a-z ]/g, "").trim();
      if (/^(activity name|activity|name|activity title|title)$/.test(h)) found.name = found.name || n;
      else if (/^(description|details|activity description)$/.test(h)) found.description = n;
      else if (/^(category|categories|activity category)$/.test(h)) found.category = n;
      else if (/^(month|hijri month|activity month)$/.test(h)) found.month = n;
      else if (/^(week|week no|week number|activity week)$/.test(h)) found.week = n;
    });
    if (found.name) { head = r; Object.assign(cols, found); }
  }
  if (!head) throw new InputError(`No "Activity Name" column was found. Use the sample file: its first row is ${HEADERS.join(", ")}.`);
  if (!cols.category) throw new InputError("No \"Category\" column was found. Use the sample file.");
  if (!cols.week) throw new InputError("No \"Week\" column was found. Use the sample file (columns: Activity Name, Description, Category, Month, Week).");
  const rows = [];
  for (let r = head + 1; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    const get = (c) => (c ? cellText(row.getCell(c)) : "");
    const item = { row: r, name: cleanName(get(cols.name)), description: cleanDescription(get(cols.description)), category: cleanName(get(cols.category)), month: cleanName(get(cols.month)), week: cleanName(get(cols.week)) };
    if (!item.name && !item.description && !item.category && !item.month && !item.week) continue; // empty row
    rows.push(item);
  }
  if (!rows.length) throw new InputError("The file has no activities (the rows under the header are empty).");
  if (rows.length > MAX_ROWS) throw new InputError(`The file has ${rows.length} activities. Upload at most ${MAX_ROWS} at a time.`);
  return rows;
}

/**
 * Checks every row (a failed row never stops the others).
 * Returns [{ row, name, description, category, ok, error, data }]: data = what to save (only when ok).
 */
async function plan(rows) {
  const cats = await activeCategories();
  const catByKey = new Map(cats.map((c) => [key(c.name), c]));
  const catList = cats.map((c) => c.name).join(", ");
  const existing = await ActivityItem.find(notDeleted()).select("+nameKey name category month week").lean();
  const taken = new Set(existing.map((a) => `${a.category}|${a.nameKey}|${a.month}|${a.week}`));
  const inFile = new Map(); // "<category id>|<name key>|<month>|<week>" -> row
  const allowed = new Set(monthChoices().map((m) => m.key));
  const out = [];
  for (const r of rows) {
    const res = { row: r.row, name: r.name, description: r.description, category: r.category, month: r.month, week: r.week, ok: false, error: "" };
    out.push(res);
    const problems = [];
    if (!r.name) problems.push("Activity Name is empty.");
    else if (r.name.length > NAME_MAX) problems.push(`Activity Name is too long (${r.name.length} characters, max ${NAME_MAX}).`);
    if (r.description.length > DESCRIPTION_MAX) problems.push(`Description is too long (${r.description.length} characters, max ${DESCRIPTION_MAX}).`);
    const cat = r.category ? catByKey.get(key(r.category)) : null;
    if (!r.category) problems.push(`Category is empty. Use one of: ${catList}.`);
    else if (!cat) problems.push(`Category "${r.category}" is not in the category master. Use one of: ${catList}.`);
    if (cat) res.category = cat.name;
    let month = parseMonth(r.month);
    if (month === "") month = currentMonth();
    if (month === null) problems.push(`Month "${r.month}" can't be read. Choose it from the dropdown (e.g. ${monthLabel(currentMonth())}) or write it like ${currentMonth()}.`);
    else if (!allowed.has(month)) problems.push(`Month ${monthLabel(month)} is too far back or ahead (from ${monthLabel([...allowed].pop())} to ${monthLabel([...allowed][0])}).`);
    else res.month = monthLabel(month);
    const week = parseWeek(r.week);
    if (week === "") problems.push("Week is empty. Write 1, 2, 3 or 4.");
    else if (week === null) problems.push(`Week "${r.week}" is not 1, 2, 3 or 4.`);
    else res.week = week;
    if (!problems.length) {
      const k = `${cat._id}|${nameKey(r.name)}|${month}|${week}`;
      if (taken.has(k)) problems.push(`"${r.name}" already exists in ${cat.name}, ${monthLabel(month)}, Week ${week}.`);
      else if (inFile.has(k)) problems.push(`Same Activity Name, Category, Month and Week as row ${inFile.get(k)}.`);
      else inFile.set(k, r.row);
    }
    if (problems.length) { res.error = problems.join(" "); continue; }
    res.ok = true;
    res.data = { name: r.name, nameKey: nameKey(r.name), description: r.description, category: cat._id, categoryName: cat.name, month, week };
  }
  return out;
}

/** The sample file: "Activities" (to fill, Category dropdown) and "How to fill" (rules + examples). */
async function sampleBook() {
  const cats = (await activeCategories()).map((c) => c.name);
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Activities", { views: [{ state: "frozen", ySplit: 1 }] });
  ws.columns = [
    { header: "Activity Name", key: "name", width: 40 },
    { header: "Description", key: "description", width: 70 },
    { header: "Category", key: "category", width: 18 },
    { header: "Month", key: "month", width: 26 },
    { header: "Week", key: "week", width: 9 },
  ];
  const head = ws.getRow(1);
  head.font = { bold: true, color: { argb: "FFFFFFFF" } };
  head.eachCell((c) => { c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1F5C3F" } }; });
  const catSheet = wb.addWorksheet("Categories");
  catSheet.columns = [{ header: "Category", key: "c", width: 24 }];
  catSheet.getRow(1).font = { bold: true };
  cats.forEach((c) => catSheet.addRow({ c }));
  const months = monthChoices().slice().reverse(); // oldest first in the dropdown
  const monthSheet = wb.addWorksheet("Months");
  monthSheet.columns = [{ header: "Month", key: "m", width: 28 }, { header: "Dates", key: "d", width: 26 }];
  monthSheet.getRow(1).font = { bold: true };
  months.forEach((m) => monthSheet.addRow({ m: m.label, d: m.range }));
  for (let r = 2; r <= 1001; r++) {
    ws.getCell(`C${r}`).dataValidation = {
      type: "list", allowBlank: true, formulae: [`Categories!$A$2:$A$${Math.max(2, cats.length + 1)}`],
      showErrorMessage: true, errorTitle: "Category", error: "Choose a category from the list.",
    };
    ws.getCell(`D${r}`).dataValidation = {
      type: "list", allowBlank: true, formulae: [`Months!$A$2:$A$${months.length + 1}`],
      showErrorMessage: true, errorTitle: "Month", error: "Choose a month from the list.",
    };
    ws.getCell(`E${r}`).dataValidation = { type: "list", allowBlank: true, formulae: ['"1,2,3,4"'], showErrorMessage: true, errorTitle: "Week", error: "Week is 1, 2, 3 or 4." };
    ws.getCell(`A${r}`).alignment = { wrapText: true, vertical: "top" };
    ws.getCell(`B${r}`).alignment = { wrapText: true, vertical: "top" };
  }

  const how = wb.addWorksheet("How to fill");
  const lines = [
    ["Bulk upload of activities", ""],
    ["", "Fill the sheet \"Activities\": one row per activity, then upload this file on the Activities page (Add many activities from Excel)."],
    ["", "You see every row checked first. Only the rows that are OK are added; the others are listed with the reason."],
    ["", ""],
    ["Activity Name", `Required. Can be in English or Arabic (max ${NAME_MAX} characters).`],
    ["Description", `Optional. Can be in English or Arabic; new lines inside the cell are kept (max ${DESCRIPTION_MAX} characters).`],
    ["Category", `Required. One of: ${cats.join(", ")} (choose it from the dropdown). Any other category fails that row.`],
    ["Month", `The Hijri month the activity is for (dropdown; or write it like ${currentMonth()}). Empty = this month (${monthLabel(currentMonth())}).`],
    ["Week", "Required. 1, 2, 3 or 4: Week 1 = days 1–7 of the month, Week 2 = days 8–14, Week 3 = days 15–21, Week 4 = day 22 to the end."],
    ["", "The same Activity Name can't be added twice in one category for the same month and week (capitals and extra spaces don't matter)."],
    ["", ""],
    ["Examples", "(don't copy these rows into \"Activities\")"],
  ];
  lines.forEach((l) => how.addRow(l));
  how.getRow(1).font = { bold: true, size: 14 };
  [5, 6, 7, 8, 9, 12].forEach((r) => { how.getCell(`A${r}`).font = { bold: true }; });
  how.addRow(HEADERS).font = { bold: true };
  const cm = monthLabel(currentMonth());
  const ex = [
    ["Health awareness talk", "A talk on healthy eating for the whole Jamaat.", cats[0] || "", cm, 1],
    ["فحص طبي", "فحص ضغط الدم والسكر", cats[0] || "", cm, 2],
    ["Morning walk", "", cats[1] || "", cm, 1],
    ["Morning walk", "", cats[1] || "", cm, 3],
    ["Masjid cleaning", "Cleaning of the Masjid and its surroundings.", cats[2] || "", cm, 4],
  ];
  ex.forEach((r) => how.addRow(r).alignment = { vertical: "top", wrapText: true });
  [24, 60, 14, 24, 8].forEach((w, i) => { how.getColumn(i + 1).width = w; });
  for (let r = 1; r <= lines.length; r++) {
    if (how.getCell(`B${r}`).value) how.mergeCells(`B${r}:E${r}`);
  }
  return wb;
}

module.exports = { readFile, plan, sampleBook, activeCategories, cleanName, cleanDescription, MAX_ROWS };
