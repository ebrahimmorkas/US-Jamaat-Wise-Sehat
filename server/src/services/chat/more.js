// The assistant's datasets for the newer parts of the portal: Forms (built by the Super Admin, filled by
// Jamaat Coordinators), each Jamaat's status on a form, Jamaat Coordinators, reports, report formats and
// emails. Same rules as query.js: the rows are only what this person may see on their own pages.
//
// Who sees what (decided here, never by the AI):
//   forms         everyone; Super Admin also Draft / Testing forms (others: Published / Closed, like Form responses)
//   form_status   everyone; a JC: only their Jamaats. Coordinator Gmail: JC (their Jamaats) + Super Admin
//   coordinators  everyone; a JC: only the Coordinators of their Jamaats. Gmail: JC + Super Admin; active,
//                 tester, last sign-in: Super Admin
//   reports       everyone; Super Admin: every report (and who made it), others: their own
//   formats       everyone (the Generate page lists them)
//   emails        Saheb + Super Admin (Send email history: emails, form reminders, response copies)
const User = require("../../models/User");
const Jamiat = require("../../models/Jamiat");
const Jamaat = require("../../models/Jamaat");
const Form = require("../../models/Form");
const FormResponse = require("../../models/FormResponse");
const ReportRun = require("../../models/ReportRun");
const ReportFormat = require("../../models/ReportFormat");
const EmailMessage = require("../../models/EmailMessage");
const { notDeleted } = require("../../lib/softDelete");
const { stateOf } = require("../forms");

const SAHEB_UP = ["saheb", "superadmin"];
const ADMIN = ["superadmin"];
const ALL = ["jc", "saheb", "superadmin"];
const day = (d) => (d ? new Date(d) : null);

const STAGE = { draft: "Draft", testing: "Testing", published: "Published", closed: "Closed" };
const STATE = { open: "Open", not_started: "Not started yet", ended: "Ended", closed: "Closed", draft: "Draft", testing: "Testing" };
const ACCESS = { personal_link: "Personal link", signed_in: "Sign in with Google", anyone: "Anyone with the link" };
const EMAIL_KIND = { email: "Email", reminder: "Form reminder", response_copy: "Response copy" };
const EMAIL_STATUS = { scheduled: "Scheduled", sending: "Sending", done: "Sent", failed: "Failed", cancelled: "Cancelled" };

const MORE = {
  forms: {
    label: "Forms", one: "form", roles: ALL,
    about: "the Forms the Super Admin builds for Jamaat Coordinators (not the monthly JC form): stage, open or not, dates, how it is shared, how many Jamaats filled it",
    defaults: ["name", "state", "closes", "filled", "not_filled"],
    fields: {
      name: { label: "Form", type: "text" },
      stage: { label: "Stage", type: "text" },
      state: { label: "Open now", type: "text" },
      access: { label: "Who can fill", type: "text" },
      opens: { label: "Opens", type: "date" },
      closes: { label: "Closes", type: "date" },
      jamaats: { label: "Jamaats", type: "number" },
      filled: { label: "Jamaats filled", type: "number" },
      not_filled: { label: "Jamaats not filled", type: "number" },
      responses: { label: "Responses", type: "number" },
      last_response: { label: "Last response", type: "date" },
      has_photos: { label: "Has photo questions (reports)", type: "bool" },
      reminders: { label: "Automatic reminders", type: "number", roles: ADMIN },
      reminders_sent: { label: "Reminders sent", type: "number", roles: ADMIN },
      created: { label: "Created on", type: "date", roles: ADMIN },
    },
  },
  form_status: {
    label: "Jamaats", one: "Jamaat", roles: ALL,
    about: "each Jamaat's status on a Form (the Jamaat status tab): filled or not, when, by the Coordinator or by the JC on behalf, its Jamaat Coordinator",
    defaults: ["jamaat", "jamiat", "filled", "filled_on"],
    fields: {
      form: { label: "Form", type: "text" },
      jamaat: { label: "Jamaat", type: "text" },
      jamiat: { label: "Jamiat", type: "text" },
      filled: { label: "Filled", type: "bool" },
      filled_on: { label: "Filled on", type: "date" },
      filled_by: { label: "Filled by", type: "text" },
      by_jc: { label: "Filled by the JC on behalf", type: "bool" },
      responses: { label: "Responses", type: "number" },
      coordinator: { label: "Jamaat Coordinator", type: "text" },
      coordinator_email: { label: "Coordinator's Gmail", type: "text", roles: ["jc", "superadmin"] },
      has_coordinator: { label: "Has a Coordinator", type: "bool" },
    },
  },
  coordinators: {
    label: "Jamaat Coordinators", one: "Jamaat Coordinator", roles: ALL,
    about: "Jamaat Coordinators (one per Jamaat, they fill the Forms)",
    defaults: ["name", "jamaat", "jamiat"],
    fields: {
      name: { label: "Name", type: "text" },
      email: { label: "Gmail", type: "text", roles: ["jc", "superadmin"] },
      jamaat: { label: "Jamaat", type: "text" },
      jamiat: { label: "Jamiat", type: "text" },
      active: { label: "Active", type: "bool", roles: ADMIN },
      tester: { label: "Form tester", type: "bool", roles: ADMIN },
      last_login: { label: "Last sign-in", type: "date", roles: ADMIN },
      added: { label: "Added on", type: "date", roles: ADMIN },
    },
  },
  reports: {
    label: "Generated reports", one: "report", roles: ALL,
    about: "the PDF reports generated on the Reports page (form, format, date, pages, Jamaats, photos)",
    defaults: ["file", "form", "format", "generated"],
    fields: {
      file: { label: "File name", type: "text" },
      form: { label: "Form", type: "text" },
      format: { label: "Format", type: "text" },
      generated: { label: "Generated on", type: "date" },
      by: { label: "Generated by", type: "text", roles: ADMIN },
      pages: { label: "Pages", type: "number" },
      jamaats: { label: "Jamaats", type: "number" },
      photos: { label: "Photos", type: "number" },
    },
  },
  formats: {
    label: "Report formats", one: "report format", roles: ALL,
    about: "the report formats (one-page PDFs) used to generate reports",
    defaults: ["name", "summary", "uploaded"],
    fields: {
      name: { label: "Format", type: "text" },
      summary: { label: "What it holds", type: "text" },
      photo_size: { label: "Photo size (mm)", type: "text" },
      uploaded: { label: "Uploaded on", type: "date" },
      changed: { label: "Last changed", type: "date" },
    },
  },
  emails: {
    label: "Emails", one: "email", roles: SAHEB_UP,
    about: "emails sent or scheduled from Send email, form reminders and response copies (subject, kind, status, when, how many got it)",
    defaults: ["subject", "kind", "status", "when", "sent"],
    fields: {
      subject: { label: "Subject", type: "text" },
      kind: { label: "Kind", type: "text" },
      status: { label: "Status", type: "text" },
      when: { label: "Sent / due", type: "date" },
      to: { label: "Sent to", type: "text" },
      template: { label: "Template", type: "text" },
      form: { label: "Form", type: "text" },
      recipients: { label: "People", type: "number" },
      sent: { label: "Delivered", type: "number" },
      failed: { label: "Failed", type: "number" },
      by: { label: "Written by", type: "text" },
    },
  },
};

/** Forms this person may see (the Form responses page's rule; the Super Admin also sees Drafts). */
function formStages(role) { return role === "superadmin" ? ["draft", "testing", "published", "closed"] : ["published", "closed"]; }

async function visibleForms(role) {
  return Form.find({ stage: { $in: formStages(role) }, ...notDeleted() }).select("code title stage access startAt endAt fields.type reminders createdAt").sort({ startAt: -1, createdAt: -1 }).lean();
}

async function loadMore(dataset, scope, user) {
  const role = user.role;
  const myJamaatIds = scope.jamaats.map((j) => j._id);

  if (dataset === "forms" || dataset === "form_status") {
    const forms = await visibleForms(role);
    const ids = forms.map((f) => f._id);
    const list = await FormResponse.find({ form: { $in: ids }, isTest: false, jamaat: { $in: myJamaatIds } })
      .select("form jamaat createdAt onBehalf name email filledBy").sort({ createdAt: -1 }).lean();
    const by = new Map(); // form -> jamaat -> responses (newest first)
    for (const r of list) {
      const f = String(r.form), j = String(r.jamaat);
      if (!by.has(f)) by.set(f, new Map());
      const m = by.get(f);
      if (!m.has(j)) m.set(j, []);
      m.get(j).push(r);
    }
    if (dataset === "forms") {
      return forms.map((f) => {
        const m = by.get(String(f._id)) || new Map();
        const all = [...m.values()].flat();
        const rem = f.reminders || [];
        return {
          name: f.title, stage: STAGE[f.stage] || f.stage, state: STATE[stateOf(f)] || stateOf(f), access: ACCESS[f.access] || f.access,
          opens: day(f.startAt), closes: day(f.endAt), jamaats: scope.jamaats.length, filled: m.size, not_filled: scope.jamaats.length - m.size,
          responses: all.length, last_response: all.length ? day(all.reduce((a, r) => (r.createdAt > a ? r.createdAt : a), all[0].createdAt)) : null,
          has_photos: (f.fields || []).some((x) => x.type === "image"),
          reminders: rem.length, reminders_sent: rem.filter((r) => r.state && r.state.status === "sent").length, created: day(f.createdAt),
          _start: f.startAt ? new Date(f.startAt).getTime() : 0,
        };
      });
    }
    const coords = await User.find({ role: "jamaat_coordinator", jamaat: { $in: myJamaatIds }, ...notDeleted(), ...(role === "saheb" ? { isActive: true } : {}) }).select("name email jamaat").lean();
    const coordOf = new Map();
    for (const c of coords) { const k = String(c.jamaat); if (!coordOf.has(k)) coordOf.set(k, c); }
    const rows = [];
    for (const f of forms) {
      if (f.stage === "draft") continue; // nobody can fill a Draft
      const m = by.get(String(f._id)) || new Map();
      for (const j of scope.jamaats) {
        const rs = m.get(j.id) || [];
        const last = rs[0];
        const c = coordOf.get(j.id);
        rows.push({
          form: f.title, jamaat: j.name, jamiat: j.jamiat,
          filled: rs.length > 0, filled_on: last ? day(last.createdAt) : null,
          filled_by: last ? (last.onBehalf ? `JC ${(last.filledBy && (last.filledBy.name || (role === "saheb" ? "" : last.filledBy.email))) || ""} (on behalf)`.replace("  ", " ") : last.name || (role === "saheb" ? "Jamaat Coordinator" : last.email) || "Jamaat Coordinator") : "",
          by_jc: !!(last && last.onBehalf), responses: rs.length,
          coordinator: c ? c.name || (role === "saheb" ? "(no name set)" : c.email) : "", coordinator_email: c ? c.email || "" : "", has_coordinator: !!c,
          _start: f.startAt ? new Date(f.startAt).getTime() : 0,
        });
      }
    }
    return rows;
  }

  if (dataset === "coordinators") {
    const q = { role: "jamaat_coordinator", ...notDeleted(), ...(role === "saheb" ? { isActive: true } : {}) };
    if (role === "jc") q.jamaat = { $in: myJamaatIds };
    const people = await User.find(q).select("name email jamaat isActive isTester lastLoginAt createdAt").lean();
    const jms = await Jamaat.find({ _id: { $in: people.map((p) => p.jamaat).filter(Boolean) } }).select("name jamiat").lean();
    const jts = await Jamiat.find({ _id: { $in: [...new Set(jms.map((j) => String(j.jamiat)))] } }).select("name").lean();
    const jm = new Map(jms.map((j) => [String(j._id), j]));
    const jt = new Map(jts.map((j) => [String(j._id), j.name]));
    return people.map((u) => {
      const j = u.jamaat && jm.get(String(u.jamaat));
      return {
        name: u.name || (role === "saheb" ? "(no name set)" : u.email || ""), hasName: !!u.name, email: u.email || "",
        jamaat: j ? j.name : "", jamiat: j ? jt.get(String(j.jamiat)) || "" : "",
        active: u.isActive !== false, tester: !!u.isTester, last_login: day(u.lastLoginAt), added: day(u.createdAt),
      };
    });
  }

  if (dataset === "reports") {
    const runs = await ReportRun.find(role === "superadmin" ? {} : { owner: user.id }).sort({ createdAt: -1 }).limit(500).lean();
    return runs.map((r) => ({
      file: r.fileName || r.name || "", form: r.formTitle || "", format: r.formatName || "", generated: day(r.createdAt),
      by: (r.by && (r.by.name || r.by.email)) || "", pages: r.pages || 0, jamaats: r.jamaats || 0, photos: r.photos || 0,
    }));
  }

  if (dataset === "formats") {
    const list = await ReportFormat.find(notDeleted()).select("name summary photoW photoH createdAt updatedAt").sort({ name: 1 }).lean();
    return list.map((f) => ({ name: f.name, summary: f.summary || "", photo_size: f.photoW && f.photoH ? `${f.photoW} × ${f.photoH}` : "", uploaded: day(f.createdAt), changed: day(f.updatedAt) }));
  }

  if (dataset === "emails") {
    const list = await EmailMessage.find({}).select("subject kind status sendAt finishedAt audience templateName form total sent failed createdBy").sort({ sendAt: -1 }).limit(1000).lean();
    const forms = await Form.find({ _id: { $in: [...new Set(list.map((m) => m.form).filter(Boolean).map(String))] } }).select("title").lean();
    const ft = new Map(forms.map((f) => [String(f._id), f.title]));
    return list.map((m) => ({
      subject: m.subject, kind: EMAIL_KIND[m.kind] || m.kind, status: EMAIL_STATUS[m.status] || m.status, when: day(m.finishedAt || m.sendAt),
      to: m.audience || "", template: m.templateName || "", form: m.form ? ft.get(String(m.form)) || "" : "",
      recipients: m.total || 0, sent: m.sent || 0, failed: m.failed || 0,
      by: (m.createdBy && (m.createdBy.name || (role === "superadmin" ? m.createdBy.email : ""))) || (m.kind === "email" ? "" : "Automatic"),
    }));
  }
  return null;
}

/** The titles of the Forms this person may see (names only, newest first) for the AI. */
async function formTitles(role) {
  return (await visibleForms(role)).map((f) => f.title);
}

module.exports = { MORE, loadMore, formTitles };
