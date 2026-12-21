// One activity of the Activities module (Super Admin + JC): Activity Name, Description, Category.
// Not the same thing as models/Activity.js (the monthly activities of a portal question).
// Name and description may be in Arabic: they are saved exactly as typed (only outer spaces removed).
// The same name can't be used twice in one category (nameKey: capitals and extra spaces don't count).
const { mongoose } = require("../db");
const { softDeleteFields } = require("../lib/softDelete");

const NAME_MAX = 200;
const DESCRIPTION_MAX = 2000;

const activityItemSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: NAME_MAX },
    nameKey: { type: String, required: true, select: false },
    description: { type: String, trim: true, maxlength: DESCRIPTION_MAX, default: "" },
    category: { type: mongoose.Schema.Types.ObjectId, ref: "ActivityCategory", required: true },
    createdBy: { type: String, default: "" },
    updatedBy: { type: String, default: "" },
    ...softDeleteFields(), // status "D" = deleted (kept in the database, can't be restored)
  },
  { timestamps: true }
);
// A deleted activity's name can be used again.
activityItemSchema.index({ category: 1, nameKey: 1 }, { unique: true, partialFilterExpression: { status: "A" } });

/** The duplicate-check key of a name: single spaces, no outer spaces, small letters (Arabic is left as typed). */
const nameKey = (s) => String(s || "").replace(/\s+/g, " ").trim().toLowerCase();

module.exports = mongoose.model("ActivityItem", activityItemSchema);
module.exports.nameKey = nameKey;
module.exports.NAME_MAX = NAME_MAX;
module.exports.DESCRIPTION_MAX = DESCRIPTION_MAX;
