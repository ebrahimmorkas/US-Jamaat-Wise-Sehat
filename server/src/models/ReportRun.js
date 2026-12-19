// A report someone generated (listed on the Generate page so the same report can be made again).
// The PDF itself is kept only for a few hours (routes/reports.js); this record stays.
const { mongoose } = require("../db");

const reportRunSchema = new mongoose.Schema(
  {
    owner: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    by: { type: new mongoose.Schema({ email: String, name: String, role: String }, { _id: false }) },
    form: { type: mongoose.Schema.Types.ObjectId, ref: "Form", required: true },
    formTitle: String,
    format: { type: mongoose.Schema.Types.ObjectId, ref: "ReportFormat", required: true },
    formatName: String,
    name: { type: String, default: "" }, // the file name typed on the Generate page ("" = the default)
    fileName: String,                    // the report's file name as downloaded
    jobId: String,                       // the files can be downloaded while this job is kept
    pages: Number,
    jamaats: Number,
    photos: Number,
    // made only for these (empty = every Jamaat / every photo): whole Jamiats, and single Jamaats; the label shows their names
    onlyJamiats: [{ type: mongoose.Schema.Types.ObjectId, ref: "Jamiat" }],
    onlyJamaats: [{ type: mongoose.Schema.Types.ObjectId, ref: "Jamaat" }],
    order: { type: String, default: "jamiat" }, // "jamiat" | "category"
    onlyCategories: [{ type: mongoose.Schema.Types.ObjectId, ref: "ActivityCategory" }], // only photos of these
    onlyLabel: { type: String, default: "" },        // everything chosen (Jamiats / Jamaats · categories)
    onlyJamaatLabel: { type: String, default: "" },  // the Jamiats / Jamaats part
  },
  { timestamps: true }
);
reportRunSchema.index({ owner: 1, createdAt: -1 });
reportRunSchema.index({ createdAt: -1 });

module.exports = mongoose.model("ReportRun", reportRunSchema);
