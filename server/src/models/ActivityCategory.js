// Category master of the Activities module: Tibb, Riyadah, Nazafat, Project.
// Kept only in the database: seeded by services/migrate.js (only nameAr is typed on a page: Reports > Report
// settings). An activity's category
// must be one of the active categories here (the Excel upload refuses any other).
const { mongoose } = require("../db");
const { softDeleteFields } = require("../lib/softDelete");

const activityCategorySchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 60 },
    // Lisan ud Dawat name, printed in the reports where the format has "Category"; "" = not set (the name is printed).
    nameAr: { type: String, trim: true, maxlength: 60, default: "" },
    order: { type: Number, default: 0 },
    isActive: { type: Boolean, default: true },
    ...softDeleteFields(),
  },
  { timestamps: true }
);
activityCategorySchema.index({ name: 1 }, { unique: true, partialFilterExpression: { status: "A" } });

module.exports = mongoose.model("ActivityCategory", activityCategorySchema);
// The categories the module starts with (added when missing; never changed or removed after that).
module.exports.DEFAULT_CATEGORIES = ["Tibb", "Riyadah", "Nazafat", "Project"];
