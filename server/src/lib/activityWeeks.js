// Months and weeks of the Activities module (Hijri Misri months, days start at midnight Indian time).
//   Week 1 = days 1–7, Week 2 = 8–14, Week 3 = 15–21, Week 4 = day 22 to the month's end (29 or 30).
//   Fortnights: Weeks 1–2 and Weeks 3–4. A fortnightly activity report form asks about the fortnight that
//   has just FINISHED: during Weeks 3–4 it is Weeks 1–2 of this month; during Weeks 1–2 it is Weeks 3–4 of
//   last month.
const { hijriMonthNames } = require("../formConfig");
const { isMonth, currentMonth, addMonths, monthLabel, monthInfo, monthRange, fromGregorian, todayMs } = require("./month");

const DAY = 24 * 60 * 60 * 1000;
const SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS_BACK = 12;
const MONTHS_AHEAD = 6;

/** The week (1..4) of a day of a Hijri month. */
const weekOfDay = (d) => Math.min(4, Math.floor((d - 1) / 7) + 1);

/** Months an activity can be for: 12 back .. 6 ahead, newest first, as the month picker needs them. */
function monthChoices(now = new Date()) {
  const cur = currentMonth(now);
  const out = [];
  for (let i = MONTHS_AHEAD; i >= -MONTHS_BACK; i--) out.push(monthInfo(addMonths(cur, i)));
  return out;
}

const squash = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
/**
 * A month as typed in Excel: "1448-06", "1448-6", "Jumadal Ukhra 1448" (capitals, spaces, dashes don't matter),
 * or just the month's name ("Jumadal Ukhra" = the nearest such month from 6 months back). "" for nothing typed.
 * Returns the key "YYYY-MM", or null when it can't be read.
 */
function parseMonth(text, now = new Date()) {
  const t = String(text == null ? "" : text).trim();
  if (!t) return "";
  let m = /^(\d{4})\s*[-/.]\s*(\d{1,2})$/.exec(t);
  if (m && +m[2] >= 1 && +m[2] <= 12) return `${m[1]}-${String(+m[2]).padStart(2, "0")}`;
  m = /^(.*?)[\s,-]*(\d{4})$/.exec(t);
  const namePart = squash(m ? m[1] : t);
  if (!namePart) return null;
  const idx = hijriMonthNames.findIndex((n) => squash(n) === namePart);
  const i = idx >= 0 ? idx : hijriMonthNames.findIndex((n) => squash(n).startsWith(namePart) && namePart.length >= 4);
  if (i < 0) return null;
  const mm = String(i + 1).padStart(2, "0");
  if (m) return `${m[2]}-${mm}`;
  // no year: the first such month from 6 months back
  const start = addMonths(currentMonth(now), -6);
  for (let k = 0; k < 12; k++) { const x = addMonths(start, k); if (x.endsWith(`-${mm}`)) return x; }
  return null;
}

/** A week as typed: 1..4, "2", "Week 2", "W2". Returns 1..4, "" for nothing typed, or null when it can't be read. */
function parseWeek(v) {
  if (v === "" || v == null) return "";
  const m = /^(?:week|wk|w)?\s*([1-4])(?:\.0+)?$/i.exec(String(v).trim());
  return m ? Number(m[1]) : null;
}

/** First and last English date of a week of a month: { from, to } (UTC midnight = the Indian calendar day). */
function weekRange(month, week) {
  const { from, to } = monthRange(month);
  const a = new Date(from.getTime() + (week - 1) * 7 * DAY);
  const b = week === 4 ? to : new Date(from.getTime() + (week * 7 - 1) * DAY);
  return { from: a, to: b };
}
const fmtRange = (a, b) => {
  const f = (d, year) => `${d.getUTCDate()} ${SHORT[d.getUTCMonth()]}${year ? ` ${d.getUTCFullYear()}` : ""}`;
  return `${f(a, a.getUTCFullYear() !== b.getUTCFullYear())} – ${f(b, true)}`;
};
const weekText = (month, week) => { const r = weekRange(month, week); return fmtRange(r.from, r.to); };

/** The fortnight a fortnightly activity report asks about today: { month, weeks: [1,2] | [3,4], label, range, key }. */
function reportPeriod(now = new Date()) {
  const { y, m, d } = fromGregorian(todayMs(now));
  const cur = `${y}-${String(m).padStart(2, "0")}`;
  const period = weekOfDay(d) >= 3 ? { month: cur, weeks: [1, 2] } : { month: addMonths(cur, -1), weeks: [3, 4] };
  const a = weekRange(period.month, period.weeks[0]).from;
  const b = weekRange(period.month, period.weeks[1]).to;
  return {
    ...period,
    key: `${period.month}-w${period.weeks.join("")}`,
    label: `Weeks ${period.weeks[0]}–${period.weeks[1]} of ${monthLabel(period.month)}`,
    range: fmtRange(a, b),
  };
}

/** A fortnight from its key ("1448-06-w12"), as reportPeriod gives it; null when unreadable. */
function periodFromKey(key) {
  const m = /^(\d{4}-\d{2})-w(12|34)$/.exec(String(key || ""));
  if (!m || !isMonth(m[1])) return null;
  const weeks = m[2] === "12" ? [1, 2] : [3, 4];
  const a = weekRange(m[1], weeks[0]).from;
  const b = weekRange(m[1], weeks[1]).to;
  return { month: m[1], weeks, key: String(key), label: `Weeks ${weeks[0]}–${weeks[1]} of ${monthLabel(m[1])}`, range: fmtRange(a, b) };
}

module.exports = { weekOfDay, monthChoices, parseMonth, parseWeek, weekRange, weekText, reportPeriod, periodFromKey, isMonth, monthLabel };
