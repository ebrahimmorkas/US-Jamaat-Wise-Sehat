// A Jamaat's description in a form's report, typed by Media (Lisan ud Dawat or English): printed in the format's "Description" box.
const { mongoose } = require("../db");

const reportNoteSchema = new mongoose.Schema(
  {
    form: { type: mongoose.Schema.Types.ObjectId, ref: "Form", required: true },
    jamaat: { type: mongoose.Schema.Types.ObjectId, ref: "Jamaat", required: true },
    // which of the Jamaat's places in the report: "" = the Jamaat's one place; "p:<fortnight>" = its place for
    // one fortnight (Fortnightly activity report); otherwise the key of one activity it did (one place each)
    item: { type: String, default: "" },
    text: { type: String, default: "" },
    lang: { type: String, enum: ["lud", "en"], default: "lud" },
    by: { type: new mongoose.Schema({ email: String, name: String, role: String }, { _id: false }) },
  },
  { timestamps: true }
);
reportNoteSchema.index({ form: 1, jamaat: 1, item: 1 }, { unique: true });

module.exports = mongoose.model("ReportNote", reportNoteSchema);
