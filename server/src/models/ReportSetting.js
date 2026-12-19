// Report settings (Super Admin, Media; Reports > Report settings): one record (key "main").
//   font:            the Lisan ud Dawat font of the reports (.ttf / .otf, uploaded); none = the built-in Al-Kanz
//   jamaatSize:      letter size (pt) of the Jamaat names; null = as in the format
//   descriptionSize: letter size (pt) of the descriptions; null = as in the format
// version goes up on every change (each server reloads the settings when it changes).
const { mongoose } = require("../db");

const reportSettingSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true },
    fontFile: { type: Buffer, select: false },
    fontName: { type: String, default: "" },     // the font's own name (from the file)
    fontFileName: { type: String, default: "" }, // the file name as uploaded
    fontSize: { type: Number, default: 0 },      // bytes
    fontBy: { type: String, default: "" },
    fontAt: Date,
    jamaatSize: { type: Number, default: null },
    descriptionSize: { type: Number, default: null },
    version: { type: Number, default: 0 },
    updatedBy: { type: String, default: "" },
  },
  { timestamps: true }
);

module.exports = mongoose.model("ReportSetting", reportSettingSchema);
