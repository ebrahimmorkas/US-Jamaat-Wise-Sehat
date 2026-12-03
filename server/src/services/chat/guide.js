// "How do I …?" answers about the portal's pages. Written here (not by the AI), so they are always exact.
// The AI only picks the topic. A topic only for other roles gets "That is done by …" (no steps).
const ROLE = { jc: "JC", saheb: "Saheb", superadmin: "Super Admin" };
const RESP = (role) => (role === "superadmin" ? "Responses" : "Form responses");

const TOPICS = {
  roles: {
    roles: ["jc", "saheb", "superadmin"],
    about: "the roles in the portal (JC, Saheb, Super Admin, Jamaat Coordinator, Media, form tester)",
    text: () => [
      "**Roles in the portal**",
      "- **Super Admin**: manages users, masters, portal fields, Forms, emails, report formats and settings.",
      "- **Saheb**: sees the Sahebo dashboard, JC Metrics, Stats, Form responses, Send email and Reports.",
      "- **JC**: fills the monthly JC form for their Jamaats; sees Form responses and Reports for their Jamaats and can fill a Form on behalf of a Jamaat.",
      "- **Jamaat Coordinator**: fills the Forms built on the Forms page (one Coordinator per Jamaat), in their own portal (Home, My forms, My responses, Notifications).",
      "- **Media**: chooses the photos for reports, downloads photos, manages report formats and generates reports.",
      "- **Form tester** (any role, a tick on Users): can fill a Form while it is in Testing.",
    ],
  },
  add_user: {
    roles: ["superadmin"],
    about: "add, edit or delete one user",
    text: () => [
      "**Add a user** (Users page → Add a user)",
      "1. Type their Gmail address and choose the Role.",
      "2. JC: choose their Jamiats, then their Jamaats. Jamaat Coordinator: choose their one Jamaat (a Jamaat has at most one Coordinator).",
      "3. Tick Form tester if they should fill Forms while they are in Testing.",
      "4. Save. They sign in with Google using that Gmail.",
      "Edit or Delete are on each user's row. A deleted user can't sign in; the same Gmail can be added again later.",
    ],
  },
  bulk_users: {
    roles: ["superadmin"],
    about: "add many users at once from an Excel file (bulk upload, sample file)",
    text: () => [
      "**Add many users from Excel** (Users page → Add many users from Excel → Bulk upload)",
      "1. Click **Download sample file**. Fill the sheet **Users**, one row per person: **Gmail**, **Role** (dropdown), **Jamiats**, **Jamaats**, **Form tester** (Yes / No).",
      "2. JC: Jamiat names (or All) and the Jamaat names inside them; leave Jamaats empty (or All) for every Jamaat of those Jamiats. Jamaat Coordinator: their one Jamaat (write “Jamiat / Jamaat” if the name is in two Jamiats). Saheb, Super Admin, Media: only Gmail and Role.",
      "3. Separate several names with ; or put each on a new line. Copy exact spellings from the sheet **Jamiats and Jamaats**; capitals and extra spaces don't matter.",
      "4. Click **Choose Excel file**. Every row is checked first (nothing is saved): Ready, or the reason it can't be added.",
      "5. Click **Add N users**: only the Ready rows are added. Fix the other rows and choose the file again; rows already added say “Already added”.",
      "Up to 2000 rows per file. Each added user is in the activity log.",
    ],
  },
  activities: {
    roles: ["superadmin", "jc"],
    about: "the Activities page: add, edit or delete an activity (name, description, category), or add many from Excel",
    text: (role) => [
      `**Activities** (${role === "jc" ? "JC Portal" : "Super Admin"} → Activities; the Super Admin and JCs share one list)`,
      "1. **Add an activity**: type the **Activity Name** and **Description** (English or Arabic), choose the **Category** (Tibb, Riyadah, Nazafat or Project), the Hijri **Month** and the **Week** (Week 1 = days 1–7, 2 = 8–14, 3 = 15–21, 4 = day 22 to the end), then **Add activity**. The same name can't be used twice in one category for the same month and week.",
      "2. **Edit** or **Delete** are on each row of All activities. A deleted activity can't be restored; the same name can be added again.",
      "3. **Many from Excel**: Add many activities from Excel → Bulk upload → **Download sample file**. Fill the sheet **Activities** (Activity Name, Description, Category, Month and Week from the dropdowns; an empty Month = this month), one row per activity.",
      "4. **Choose Excel file**: every row is checked first (nothing saved) and you see how many rows failed and why (e.g. a category that isn't Tibb, Riyadah, Nazafat or Project, an empty name, a name already there). A failed row doesn't stop the others.",
      "5. Click **Add N activities**: the Ready rows are added. Fix the failed rows and upload them again.",
    ],
  },
  create_form: {
    roles: ["superadmin"],
    about: "build a Form for Jamaat Coordinators: questions, conditions, dates, publish, close",
    text: () => [
      "**Make a Form** (Forms page → New form)",
      "1. Title and description (and a top image if you want), then the Questions. “Show … only for some answers” on a question shows it only when an earlier choice question has the ticked answers.",
      "   **Activities (choose many)**: a dropdown of the activities (Activities page) for the Hijri month the form is created; tick categories to show only those (none = all).",
      "   **Form type → Fortnightly activity report**: one form used again and again; its Activities question lists the activities of the two weeks just finished (during Weeks 3–4: Weeks 1–2; during Weeks 1–2: Weeks 3–4 of the month before) and changes by itself. Everything else works like a normal form.",
      "   On the Activities question you can also allow **Other activities** (typed one per line, for activities not in the list) and **Photos for each activity** (each activity gets its own upload; in the report each activity is its own place, with its description from the Activities page).",
      "2. **When**: the start and end date and time. **Who can fill**: Personal link (recommended), Sign in with Google, or Anyone with the link.",
      "3. **Emails & reminders**: email templates sent automatically after publishing, only to the Jamaats that haven't filled it.",
      "4. **Create form** (it starts as a Draft) → **Move to Testing** (only form testers can fill it) → **Publish**. **Close now** stops it; **Reopen** opens it again.",
      "**Copy a form**: on the Forms page, **Make a copy** on any form (any status) makes a new Draft with the same settings, questions and emails (no responses). Change what you need, then publish it.",
    ],
  },
  share_form: {
    roles: ["jc", "superadmin"],
    about: "share a Form: personal links and the Excel of links",
    text: (role) => role === "jc" ? [
      "**Form links for your Jamaat Coordinators** (your Dashboard)",
      "Each open personal-link Form shows its Coordinators' own links. **Download Excel** gives only your Jamaats: one sheet per Jamiat, with each Jamaat's Coordinator, Gmail and personal link.",
      "Send each link only to that person: their Gmail is inside it.",
    ] : [
      "**Share a Form** (Forms page → Edit → Share this form; links appear once the Form is in Testing or Published)",
      "- Personal link forms: “Personal link for one email”, or **Excel: links of all Coordinators** (one sheet per Jamiat with all its Jamaats, the Coordinator, Gmail and their own link; “No Coordinator” where there is none).",
      "- Other forms: copy the form's link (Copy link on the Forms list).",
      "JCs also get their Coordinators' links (and the Excel for their Jamaats) on their dashboard once the Form is published.",
    ],
  },
  form_status: {
    roles: ["jc", "saheb", "superadmin"],
    about: "see who filled a Form: Jamaat status, responses, filters, Excel",
    text: (role) => [
      `**See who filled a Form** (${RESP(role)} page → choose the form)`,
      `- **Jamaat status** tab: every Jamaat${role === "jc" ? " assigned to you" : ""}, filled or not, when and by whom (the Coordinator, or a JC on behalf), with filters for status, Jamiat, Jamaat and dates, and an Excel download.`,
      "- **Responses** tab: each response, shown like the filled form. The Filled filter picks a date, a range, or before / after the form's reminders. Download Excel gives the same list.",
    ],
  },
  fill_on_behalf: {
    roles: ["jc"],
    about: "a JC fills a Form on behalf of a Jamaat",
    text: () => [
      "**Fill a Form for one of your Jamaats** (Form responses → choose the form → Jamaat status)",
      "While the form is open, click **Fill for Jamaat** on the Jamaat's row. The response is marked “filled by JC on behalf of the Jamaat Coordinator”.",
    ],
  },
  reminders: {
    roles: ["jc", "saheb", "superadmin"],
    about: "form reminders: automatic ones and Send reminder",
    text: (role) => [
      "**Form reminders**",
      ...(role === "superadmin" ? ["- Automatic: in the Form's **Emails & reminders**, choose templates and when (when published, hours before closing, or on a date), to Coordinators only or with their JCs. Each goes once, after publishing, only to the Jamaats that haven't filled it."] : []),
      `- By hand: ${RESP(role)} → choose the form → Jamaat status → **Send reminder**, choose a template. It goes to the Coordinators of the Jamaats${role === "jc" ? " (yours)" : ""} that haven't filled it, and also shows in their Notifications.`,
    ],
  },
  send_email: {
    roles: ["saheb", "superadmin"],
    about: "Send email: write, templates, schedule, sent history, email settings",
    text: (role) => [
      "**Send email** page",
      "- **Write email**: 1. Who gets it (groups, Jamiat / Jamaat, chosen people or Gmails of portal users), 2. The email (start from a template; {{variables}} are filled in for each person; CC / BCC, attachments), 3. When (now or at a set time).",
      "- **Templates**: reusable emails. **Sent & scheduled**: each email with every person's result; cancel, or send again to the ones that failed.",
      ...(role === "superadmin" ? ["- **Settings**: which service sends (Nodemailer, the default and backup, or SendGrid) and a test email."] : []),
    ],
  },
  reports: {
    roles: ["jc", "saheb", "superadmin"],
    about: "generate a PDF report of a Form's photos",
    text: (role) => [
      `**Generate a report** (Reports page${role === "superadmin" ? " → Generate report" : ""})`,
      `1. Choose a form (one with photo questions) and a format. Change the report's file name if you want.`,
      `2. Click **Generate**. The format's page is repeated with each Jamaat's names and photos (Jamiat, then Jamaat A–Z)${role === "jc" ? ", only your Jamaats" : ""}; empty places on the last page are left out. You also get a separate PDF of the Jamaats that haven't filled the form.`,
      "3. **Generated reports** below lists earlier ones: Generate again, or Download while the file is kept.",
      "Media chooses which photos go in the report, and types its title, date and descriptions.",
    ],
  },
  report_photos: {
    roles: ["superadmin"],
    about: "choose the photos, title, date and descriptions of a report",
    text: () => [
      "**Choose photos** (Reports → Choose photos; Media does the same)",
      "Choose the form, type how many photos each Jamaat gets, then tick the photos for each Jamaat (a Jamaat you don't choose for gets its first photos). Type the report's title and date and each Jamaat's description (Lisan ud Dawat or English). Everything saves by itself.",
      "A form whose Activities question takes photos: each activity is its own card (and place in the report); its description comes from the Activities page by itself. An activity typed under Other activities has none: type it there. A Fortnightly activity report: choose the **Fortnight** first. When you click **Generate**, the Jamaats and activities whose description is missing are listed: type them on Choose photos, or **Generate anyway**.",
    ],
  },
  report_formats: {
    roles: ["superadmin"],
    about: "upload or change a report format (PDF)",
    text: () => [
      "**Report formats** (Reports → Formats; Media can do this too)",
      "Upload a one-page PDF: borders and background, a box with the word **Image** where each photo goes, the words **Jamiat** and **Jamaat** where the names go, and optionally **Title**, **Date** and a box with **Description**. Set the photo size in mm, then download the sample PDF to check it.",
    ],
  },
  masters: {
    roles: ["superadmin"],
    about: "Jamiats and Jamaats: add, edit, Arabic names, Mauze Type, houses",
    text: () => [
      "**Masters page**: add or edit Jamiats and Jamaats (name, Arabic name for reports, Mauze Type, houses, children, active).",
      "Tick “Only Jamaats without an Arabic name” to see the ones still missing it. Inactive Jamiats / Jamaats are left out of the forms and lists; deleting removes them.",
    ],
  },
  settings: {
    roles: ["superadmin"],
    about: "Settings: where images are stored, email service",
    text: () => [
      "**Settings page**: choose where images are stored (ImageKit, the default and backup; Local; Amazon S3; Cloudinary), with Use this and Test it.",
      "The email service (Nodemailer or SendGrid) is under Send email → Settings.",
    ],
  },
};

/** The topics for the AI prompt: key = what it covers. */
function topicList() {
  return Object.entries(TOPICS).map(([k, t]) => `${k} (${t.about})`).join("; ");
}

/** The answer blocks for one topic, for this role. */
function guideAnswer(topic, role) {
  const t = TOPICS[topic];
  if (!t) return null;
  if (!t.roles.includes(role)) {
    const who = t.roles.map((r) => ROLE[r]).join(" or the ");
    return [{ type: "text", text: `That is done by the ${who}, not on your pages.` }];
  }
  return [{ type: "text", text: t.text(role).join("\n") }];
}

// Words for the built-in reader (no AI): the first topic whose words are all in the question.
const WORDS = [
  ["create_form", [["fortnightly"], ["two", "week", "form"]]],
  ["activities", [["activity", "bulk"], ["activitie", "bulk"], ["activity", "excel"], ["activitie", "excel"], ["add", "activity"], ["add", "activitie"],
    ["delete", "activity"], ["edit", "activity"], ["activity", "category"], ["activitie", "page"], ["activity", "page"], ["upload", "activitie"]]],
  ["bulk_users", [["bulk"], ["many", "user"], ["excel", "user"], ["sample", "file"], ["upload", "user"]]],
  ["fill_on_behalf", [["behalf"], ["fill", "for", "jamaat"]]],
  ["share_form", [["personal", "link"], ["links", "excel"], ["share", "form"], ["form", "link"]]],
  ["reminders", [["reminder"], ["reminders"]]],
  ["send_email", [["send", "email"], ["email", "template"], ["schedule", "email"], ["email"]]],
  ["report_formats", [["format"], ["formats"]]],
  ["report_photos", [["choose", "photos"], ["photos"], ["description"]]],
  ["reports", [["report"], ["reports"]]],
  ["form_status", [["who", "filled"], ["which", "filled"], ["filled", "form"], ["jamaat", "status"], ["responses"], ["response"]]],
  ["create_form", [["copy", "form"], ["clone", "form"], ["duplicate", "form"], ["create", "form"], ["new", "form"], ["make", "form"], ["build", "form"], ["publish"], ["testing"]]],
  ["add_user", [["add", "user"], ["delete", "user"], ["edit", "user"], ["new", "user"]]],
  ["masters", [["arabic"], ["masters"], ["add", "jamaat"], ["add", "jamiat"]]],
  ["settings", [["storage"], ["settings"]]],
  ["roles", [["roles"], ["role"], ["media"], ["coordinator"], ["tester"]]],
];
const HOW = /^(how (do|can|to|should|would)|how i|where (do|can|is|are)|what (are the )?steps|steps to|can i|is there a way|explain how|guide|tell me how)\b/;

/** "How do I …" questions: the topic, or null when it isn't one. `t` is the normalised question. */
function guideTopic(t) {
  if (!HOW.test(t) && !/\b(how to|how do i|how can i)\b/.test(t)) return null;
  const w = new Set(t.split(" ").map((x) => x.replace(/s$/, "")));
  for (const [k, sets] of WORDS) if (sets.some((s) => s.every((x) => w.has(x.replace(/s$/, ""))))) return k;
  return null;
}

module.exports = { TOPICS, topicList, guideAnswer, guideTopic };
