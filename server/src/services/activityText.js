// Activity descriptions with variables: "From badminton {people} people benefitted".
//   {name}  = the variable (Activities module, models/ActivityVariable.js); in a report it is the answer to the form
//             question tagged with it (asked for that activity, else asked once in the form), and its fallback
//             (e.g. "many") when that answer is blank. A name that is not a variable stays as typed.
const ActivityVariable = require("../models/ActivityVariable");
const { notDeleted } = require("../lib/softDelete");

const VAR_RE = /\{\s*([A-Za-z][A-Za-z0-9_]{0,29})\s*\}/g;

/** The variables now: Map name -> { id, name, fallback }. */
async function variables() {
  const list = await ActivityVariable.find(notDeleted()).select("name fallback").lean();
  return new Map(list.map((v) => [v.name, { id: String(v._id), name: v.name, fallback: v.fallback || "" }]));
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

/** The text with each variable filled: valueOf(variable) -> its answer ("" = blank: the fallback is used). */
function fill(text, vars, valueOf) {
  return String(text || "").replace(VAR_RE, (all, name) => {
    const v = vars.get(name.toLowerCase());
    if (!v) return all;
    return (valueOf ? answerText(valueOf(v)) : "") || v.fallback;
  });
}

module.exports = { VAR_RE, variables, namesIn, answerText, fill };
