const { mongoose } = require("../db");

// The photos Media chose for a Jamaat's place in a form's report (in this order). entry: the place of one of the
// Jamaat's activities ("<response id>:<activity entry id>"; "" = the Jamaat's own place, and before places were
// per activity: then it is used for each activity's photos it has).
// No pick = the first photos the Jamaat uploaded (as many as the form's "photos per Jamaat").
// crops: how a photo sits in its box (set on Generate, Arrange photos): x, y (0 to 1) = the point of the photo at
// the box's centre, zoom 1 to 5 (1 = just covers the box). A photo with no crop is centred.
const cropSchema = new mongoose.Schema(
  { upload: { type: mongoose.Schema.Types.ObjectId, required: true }, x: Number, y: Number, zoom: Number },
  { _id: false }
);

// texts: the Jamaat's name, Jamiat name, description and category moved (dx, dy in mm, dy down) / resized (scale) on Arrange photos.
const adjustSchema = new mongoose.Schema({ dx: Number, dy: Number, scale: Number }, { _id: false });

const reportPickSchema = new mongoose.Schema(
  {
    form: { type: mongoose.Schema.Types.ObjectId, ref: "Form", required: true },
    jamaat: { type: mongoose.Schema.Types.ObjectId, ref: "Jamaat", required: true },
    entry: { type: String, default: "" },
    uploads: { type: [mongoose.Schema.Types.ObjectId], default: [] },
    crops: { type: [cropSchema], default: [] },
    texts: { type: new mongoose.Schema({ jamaat: adjustSchema, jamiat: adjustSchema, description: adjustSchema, category: adjustSchema }, { _id: false }) },
    by: { type: new mongoose.Schema({ email: String, name: String, role: String }, { _id: false }) },
  },
  { timestamps: true }
);
reportPickSchema.index({ form: 1, jamaat: 1, entry: 1 }, { unique: true });

module.exports = mongoose.model("ReportPick", reportPickSchema);
