// A variable of activity descriptions (Activities module): written in a description as {name}, e.g.
// "From badminton {people} people benefitted". A form question tagged with it (Form builder: "Fills the
// variable") gives its value in each Jamaat's report; left blank -> the fallback (e.g. "many").
const { mongoose } = require("../db");
const { softDeleteFields } = require("../lib/softDelete");

const NAME_RE = /^[a-z][a-z0-9_]{0,29}$/; // small letters, digits, _ (written {name} in descriptions)
const FALLBACK_MAX = 200;

const activityVariableSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, match: NAME_RE },
    fallback: { type: String, trim: true, maxlength: FALLBACK_MAX, default: "" },
    createdBy: { type: String, default: "" },
    updatedBy: { type: String, default: "" },
    ...softDeleteFields(), // status "D" = deleted
  },
  { timestamps: true }
);
activityVariableSchema.index({ name: 1 }, { unique: true, partialFilterExpression: { status: "A" } });

module.exports = mongoose.model("ActivityVariable", activityVariableSchema);
module.exports.NAME_RE = NAME_RE;
module.exports.FALLBACK_MAX = FALLBACK_MAX;
