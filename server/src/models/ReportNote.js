// A Jamaat's description in a form's report, typed by Media (Lisan ud Dawat or English): printed in the format's "Description" box.
// entry: one of its activities' places ("<response id>:<activity entry id>"; "" = the Jamaat's own place). For an
// activity, no text = the activity's description with its variables filled (services/activityText.js).
const { mongoose } = require("../db");

const reportNoteSchema = new mongoose.Schema(
  {
    form: { type: mongoose.Schema.Types.ObjectId, ref: "Form", required: true },
    jamaat: { type: mongoose.Schema.Types.ObjectId, ref: "Jamaat", required: true },
    entry: { type: String, default: "" },
    text: { type: String, default: "" },
    lang: { type: String, enum: ["lud", "en"], default: "lud" },
    by: { type: new mongoose.Schema({ email: String, name: String, role: String }, { _id: false }) },
  },
  { timestamps: true }
);
reportNoteSchema.index({ form: 1, jamaat: 1, entry: 1 }, { unique: true });

module.exports = mongoose.model("ReportNote", reportNoteSchema);
