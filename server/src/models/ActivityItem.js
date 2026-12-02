// One activity of the Activities module (Super Admin + JC): Activity Name, Description, Category, Month, Week.
// Not the same thing as models/Activity.js (the monthly activities of a portal question).
// Name and description may be in Arabic: they are saved exactly as typed (only outer spaces removed).
// Month = the Hijri (Misri) month it is for ("YYYY-MM"); Week = 1..4 of that month
//   (Week 1 = days 1–7, Week 2 = 8–14, Week 3 = 15–21, Week 4 = 22 to the month's end).
// Activities added before Month / Week existed got the month they were added in and no week.
// The same name can't be used twice in one category in the same month and week (nameKey: capitals and extra
// spaces don't count), so a weekly activity can repeat in other weeks / months.
const { mongoose } = require("../db");
const { softDeleteFields } = require("../lib/softDelete");

const NAME_MAX = 200;
const DESCRIPTION_MAX = 2000;
const WEEKS = [1, 2, 3, 4];

const activityItemSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: NAME_MAX },
    nameKey: { type: String, required: true, select: false },
    description: { type: String, trim: true, maxlength: DESCRIPTION_MAX, default: "" },
    category: { type: mongoose.Schema.Types.ObjectId, ref: "ActivityCategory", required: true },
    month: { type: String, required: true, match: /^\d{4}-(0[1-9]|1[0-2])$/ },
    week: { type: Number, enum: [...WEEKS, null], default: null },
    createdBy: { type: String, default: "" },
    updatedBy: { type: String, default: "" },
    ...softDeleteFields(), // status "D" = deleted (kept in the database, can't be restored)
  },
  { timestamps: true }
);
// A deleted activity's name can be used again.
activityItemSchema.index({ category: 1, nameKey: 1, month: 1, week: 1 }, { unique: true, partialFilterExpression: { status: "A" } });
activityItemSchema.index({ month: 1, week: 1 });

/** The duplicate-check key of a name: single spaces, no outer spaces, small letters (Arabic is left as typed). */
const nameKey = (s) => String(s || "").replace(/\s+/g, " ").trim().toLowerCase();

module.exports = mongoose.model("ActivityItem", activityItemSchema);
module.exports.nameKey = nameKey;
module.exports.NAME_MAX = NAME_MAX;
module.exports.DESCRIPTION_MAX = DESCRIPTION_MAX;
module.exports.WEEKS = WEEKS;
