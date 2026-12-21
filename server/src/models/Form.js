// A form the Super Admin builds (instead of a Google Form) for Jamaat Coordinators to fill.
//   stage ("status" in the API):  draft -> testing (only testers can fill) -> published -> closed (can be reopened)
//   access:  signed_in     = sign in with Google as a Jamaat Coordinator
//            personal_link = no sign-in; each person gets their own signed link (their Gmail is inside it)
//            anyone        = anyone with the link; they type their email (not verified)
// Times are exact moments (UTC); every screen shows them in the viewer's own time zone.
const { mongoose } = require("../db");
const { softDeleteFields } = require("../lib/softDelete");

const STATUSES = ["draft", "testing", "published", "closed"];
const ACCESS = ["signed_in", "personal_link", "anyone"];

const fileSchema = new mongoose.Schema(
  { fileId: String, filePath: String, url: String, endpoint: String, width: Number, height: Number, name: String, size: Number, type: String },
  { _id: false }
);

// One automatic email: which template, when, and to whom. `state` is what happened (set by the server).
const reminderSchema = new mongoose.Schema(
  {
    key: { type: String, required: true }, // stays the same when the form is edited
    template: { type: mongoose.Schema.Types.ObjectId, ref: "EmailTemplate", required: true },
    when: { type: String, enum: ["publish", "before_close", "at"], required: true },
    hours: { type: Number, default: 0 }, // before_close: hours before the end time
    at: { type: Date, default: null },   // at: this moment
    audience: { type: String, enum: ["coordinators", "with_jc"], default: "coordinators" },
    state: {
      type: new mongoose.Schema({ status: String, at: Date, message: mongoose.Schema.Types.ObjectId, total: Number, note: String }, { _id: false }),
      default: undefined,
    },
  },
  { _id: false }
);

const optionSchema = new mongoose.Schema({ id: { type: String, required: true }, label: { type: String, required: true, trim: true, maxlength: 200 } }, { _id: false });

// One question (or a heading / information text). `key` never changes, so answers stay linked after renames.
const fieldSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, match: /^f_[a-z0-9]{6,16}$/ },
    type: { type: String, required: true },
    label: { type: String, trim: true, maxlength: 300, default: "" },
    help: { type: String, trim: true, maxlength: 2000, default: "" },
    placeholder: { type: String, trim: true, maxlength: 150, default: "" },
    required: { type: Boolean, default: false },
    options: { type: [optionSchema], default: undefined },
    // number: lowest / highest value · text: fewest / most characters · checkboxes & multi-select: fewest / most choices
    // rating: max = number of stars
    min: { type: Number, default: null },
    max: { type: Number, default: null },
    // uploads: allowed extensions (empty = the form's image defaults, or every allowed one), size limit, how many files
    accept: { type: [String], default: undefined },
    maxSizeMb: { type: Number, default: null },
    maxFiles: { type: Number, default: null },
    // uploads: fewest files (null = no minimum). Counts when the question is required or anything is uploaded.
    minFiles: { type: Number, default: null },
    // Removed from the form after people answered it: hidden from the form, kept with its answers.
    hidden: { type: Boolean, default: false },
    // Shown only when an earlier choice question has one of these answers (none = always shown).
    // On a section heading it shows / hides the whole section (until the next heading).
    showIf: { type: new mongoose.Schema({ field: String, values: [String] }, { _id: false }), default: undefined },
    // Biweekly forms. Activity question: "Other (not in the list)" allowed.
    allowOther: { type: Boolean, default: undefined },
    // Asked for each activity (the questions right under the Activity question), only for activities of these
    // categories (ActivityCategory ids; empty = every category). A heading's categories cover its section.
    perActivity: { type: Boolean, default: undefined },
    // "Activity Image Upload" (an image question asked for each activity): people see "Please upload <n> images for
    // <activity>" instead of the question; label = its name in responses and reports.
    activityImage: { type: Boolean, default: undefined },
    // Biweekly forms: the description variable (ActivityVariable id) this question's answer fills in the report's
    // activity descriptions ({people} -> "10"; blank -> the variable's fallback).
    variable: { type: String, default: undefined },
    categories: { type: [String], default: undefined },
  },
  { _id: false }
);

const formSchema = new mongoose.Schema(
  {
    // Random public code used in links (/f/<code>) so the database id is never shown.
    code: { type: String, unique: true, sparse: true },
    // normal, or biweekly (an Activity question; questions asked for each activity). Chosen when made; never changes.
    kind: { type: String, enum: ["normal", "biweekly"], default: "normal" },
    title: { type: String, required: true, trim: true, maxlength: 200 },
    description: { type: String, trim: true, maxlength: 5000, default: "" },
    topImage: { type: fileSchema, default: undefined },
    startAt: { type: Date, default: null },
    endAt: { type: Date, default: null },
    stage: { type: String, enum: STATUSES, default: "draft", index: true }, // ("status" is the delete flag)
    access: { type: String, enum: ACCESS, default: "personal_link" },
    // How many times one person may fill it; null = no limit (never 0).
    maxPerPerson: { type: Number, default: null, min: 1 },
    allowEdit: { type: Boolean, default: false }, // edit a sent response until the end time
    sendCopy: { type: Boolean, default: false },  // email a copy of the response to the person (email part)
    // Emails & reminders: email templates sent automatically (services/reminders), only after the form is Published,
    // each rule once, only to the Jamaats that haven't filled it.
    reminders: { type: [reminderSchema], default: [] },
    // Reports: how many photos of each Jamaat go in the report (Media types it, then chooses them).
    reportPhotos: { type: Number, min: 1, max: 10, default: 2 },
    // The report's heading, typed by Media (Arabic): printed where the format has "Title" / "Date".
    reportTitle: { type: String, default: "" },
    reportTitleLang: { type: String, enum: ["lud", "en"], default: "lud" }, // lud = Lisan ud Dawat (Al-Kanz), en = English
    reportDateLang: { type: String, enum: ["lud", "en"], default: "lud" },
    reportDate: { type: String, default: "" },
    // The title / date moved (dx, dy in mm) or resized (scale) on Arrange photos: the same on every page.
    reportAdjust: {
      type: new mongoose.Schema({
        title: { type: new mongoose.Schema({ dx: Number, dy: Number, scale: Number }, { _id: false }) },
        date: { type: new mongoose.Schema({ dx: Number, dy: Number, scale: Number }, { _id: false }) },
      }, { _id: false }),
    },
    // Defaults for image questions (each image question can set its own).
    imageExt: { type: [String], default: undefined },
    imageMaxMb: { type: Number, default: null },
    fields: { type: [fieldSchema], default: [] },
    publishedAt: Date,
    createdBy: String,
    updatedBy: String,
    ...softDeleteFields(),
  },
  { timestamps: true }
);

formSchema.pre("validate", function setCode() {
  if (!this.code) this.code = require("../services/forms").newCode();
});

module.exports = mongoose.model("Form", formSchema);
module.exports.STATUSES = STATUSES;
module.exports.ACCESS = ACCESS;
