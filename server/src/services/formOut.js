// Shared by the Responses page and the Coordinator's "My responses": a form's layout and responses with
// Jamiat / Jamaat names and signed file links.
const FormUpload = require("../models/FormUpload");
const Jamaat = require("../models/Jamaat");
const Jamiat = require("../models/Jamiat");
const storage = require("./storage");
const F = require("./forms");

/**
 * The whole form as people saw it (headings, help, choices), to show a response like the filled form.
 * catNames (id -> name): the categories a question asked for each activity is shown for.
 */
const layoutOf = (form, catNames = new Map()) => form.fields.map((x) => ({
  key: x.key, type: x.type, label: x.label, help: x.help || "", required: !!x.required, hidden: !!x.hidden,
  options: x.options ? x.options.map((o) => o.label) : undefined, max: x.max,
  ...(x.perActivity ? { perActivity: true, categories: (x.categories || []).map((c) => catNames.get(String(c)) || "") } : {}),
}));

const topImageOf = (form) => (form.topImage && form.topImage.url ? storage.signedUrl(form.topImage) : "");

/**
 * Responses (lean documents) -> what the website shows. Never includes database ids.
 * @param {object[]} list
 * @param {{ hours?: number }} [opt] how long file links work (default: the usual short time)
 */
async function responsesOut(list, { hours } = {}) {
  const ids = (key) => [...new Set(list.map((r) => String(r[key])).filter((x) => x && x !== "null" && x !== "undefined"))];
  const [jms, jts, ups] = await Promise.all([
    Jamaat.find({ _id: { $in: ids("jamaat") } }).select("name").lean(),
    Jamiat.find({ _id: { $in: ids("jamiat") } }).select("name").lean(),
    FormUpload.find({ response: { $in: list.map((r) => r._id) } }).select("url endpoint name size type").lean(),
  ]);
  const jmName = new Map(jms.map((x) => [String(x._id), x.name]));
  const jtName = new Map(jts.map((x) => [String(x._id), x.name]));
  const upOf = new Map(ups.map((u) => [String(u._id), u]));
  // Files -> signed links; activities -> { name, category, other, answers } (no ids).
  const show = (src) => {
    const answers = {};
    for (const [k, v] of Object.entries(src || {})) {
      if (F.isFileList(v)) {
        answers[k] = v.map((x) => { const u = upOf.get(String(x.upload)); return { name: x.name, size: x.size, type: x.type, url: u ? storage.signedUrl(u, hours) : "" }; });
      } else if (F.isEntryList(v)) {
        answers[k] = v.map((e) => ({ activity: true, name: e.name || "", category: e.categoryName || "", other: !!e.other, answers: show(e.answers) }));
      } else answers[k] = v;
    }
    return answers;
  };
  return list.map((r) => {
    const answers = show(r.answers);
    return {
      submittedAt: r.createdAt, editedAt: r.editedAt || null, edits: r.edits || 0,
      email: r.email || "", name: r.name || "", verified: !!r.verified, via: r.via, isTest: !!r.isTest,
      // Filled by a JC on behalf of the Jamaat Coordinator (email / name above are the Coordinator's).
      byJc: r.onBehalf ? { name: (r.filledBy && r.filledBy.name) || "", email: (r.filledBy && r.filledBy.email) || "" } : null,
      editedBy: r.editedBy && r.editedBy.email ? { name: r.editedBy.name || "", email: r.editedBy.email, role: r.editedBy.role || "" } : null,
      jamiat: jtName.get(String(r.jamiat)) || "", jamaat: jmName.get(String(r.jamaat)) || "",
      answers,
    };
  });
}

module.exports = { layoutOf, topImageOf, responsesOut };
