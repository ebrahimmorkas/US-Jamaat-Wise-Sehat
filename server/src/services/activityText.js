// Activity descriptions with variables: "From badminton {people} people benefitted".
//   {name}  = the variable (Activities module, models/ActivityVariable.js); in a report it is the answer to the form
//             question tagged with it (asked for that activity, else asked once in the form), and its fallback
//             (e.g. "many") when that answer is blank. A name that is not a variable stays as typed.
//   {jamaat} is always there: the Jamaat's own name (services of the report give it; it can't be added or changed).
const ActivityVariable = require("../models/ActivityVariable");
const { notDeleted } = require("../lib/softDelete");

const VAR_RE = /\{\s*([A-Za-z][A-Za-z0-9_]{0,29})\s*\}/g;

// (fallback: shown where no Jamaat is known, e.g. the activity's description on the form)
const JAMAAT = { id: "jamaat", name: "jamaat", fallback: "جماعة", builtIn: true };
const HAS_LISAN = /[\u0620-\u064a\u066e-\u06d3]/; // letters of Lisan ud Dawat (not its digits)
const lisanDigits = (s) => s.replace(/[0-9]/g, (d) => "٠١٢٣٤٥٦٧٨٩"[d]);

/** The variables now: Map name -> { id, name, fallback }. */
async function variables() {
  const list = await ActivityVariable.find(notDeleted()).select("name fallback").lean();
  return new Map(list.map((v) => [v.name, { id: String(v._id), name: v.name, fallback: v.fallback || "" }])).set(JAMAAT.name, JAMAAT);
}

/** The names written in a text ({people} -> "people"), each once. */
function namesIn(text) {
  const out = new Set();
  for (const m of String(text || "").matchAll(VAR_RE)) out.add(m[1].toLowerCase());
  return [...out];
}

/** An answer as text in a description ("" = blank). */
function answerText(v) {
  if (v == null) return "";
  if (Array.isArray(v)) return v.filter((x) => x != null && typeof x !== "object").map(String).map((s) => s.trim()).filter(Boolean).join(", ");
  if (typeof v === "object") return "";
  return String(v).trim();
}

/** The text with each variable filled: valueOf(variable) -> its answer ("" = blank: the fallback is used). In a text in
 * Lisan ud Dawat an answer's digits are written as ٠-٩. */
function fill(text, vars, valueOf) {
  const lisan = HAS_LISAN.test(String(text || ""));
  return String(text || "").replace(VAR_RE, (all, name) => {
    const v = vars.get(name.toLowerCase());
    if (!v) return all;
    const t = valueOf ? answerText(valueOf(v)) : "";
    if (!t) return v.builtIn && !lisan ? "the Jamaat" : v.fallback;
    return lisan ? lisanDigits(t) : t;
  });
}

module.exports = { VAR_RE, JAMAAT, HAS_LISAN, variables, namesIn, answerText, fill };
