// Users (Super Admin only). Every user = an email address (Gmail or any other) + a role; they sign in with that Google account.
//   jc         also has the Jamiats / Jamaats they may fill
//   saheb      dashboard
//   superadmin this portal
// Safety: a Super Admin can't deactivate, delete or demote themselves, and the last active Super Admin stays.
// Bulk upload (Excel): GET /bulk/sample (the sample file), POST /bulk/preview (every row checked, nothing saved),
//   POST /bulk (adds the rows that are OK; the others come back with the reason). Format: services/userImport.js.
const express = require("express");
const userImport = require("../services/userImport");
const { isDbReady } = require("../db");
const { requireAuth, requireRole } = require("../middleware/auth");
const User = require("../models/User");
const { ROLES } = require("../models/User");
const Session = require("../models/Session");
const { audit, diff } = require("../services/audit");
const { parseEmail } = require("../lib/email");
const { parseAssignment, countAllAccess, grantToAllAccess, accessChanges } = require("../services/access");
const Jamiat = require("../models/Jamiat");
const Jamaat = require("../models/Jamaat");
const { InputError, requireId, sendError } = require("../lib/validate");
const realtime = require("../realtime");
const { DELETED, notDeleted, isDeleted, markDeleted, deletedInfo, statusChange } = require("../lib/softDelete");

const router = express.Router();
router.use(requireAuth, requireRole("superadmin"), (req, res, next) => {
  res.set("Cache-Control", "no-store");
  if (!isDbReady()) return res.status(503).json({ error: "Database is starting, please try again in a moment." });
  next();
});

const DUPLICATE = "This email address is already added (Gmail ignores dots and “+…”, so it may be written differently).";
const out = (u) => ({
  id: String(u._id),
  role: u.role,
  email: u.email || "",
  name: u.name || "",
  username: u.username || "",
  isActive: u.isActive,
  jamiats: (u.jamiats || []).map(String),
  jamaats: (u.jamaats || []).map(String),
  jamaat: u.jamaat ? String(u.jamaat) : "",
  isTester: !!u.isTester,
  lastLoginAt: u.lastLoginAt || null,
  createdAt: u.createdAt,
  createdBy: u.createdBy || "",
  ...deletedInfo(u),
});
const sameSet = (a, b) => a.length === b.length && a.every((x) => b.includes(x));
const ROLE_LABELS = { jc: "JC", saheb: "Saheb", superadmin: "Super Admin", jamaat_coordinator: "Jamaat Coordinator", media: "Media" };
const USER_FIELDS = [["email", "Email"], ["role", "Role", (r) => (r ? ROLE_LABELS[r] || r : r)], ["isActive", "Active"], ["isTester", "Form tester"]];
const userTarget = (u) => ({ type: "user", id: String(u._id), label: u.email || u.username });
const accessOf = (u) => ({ jamiats: (u.jamiats || []).map(String), jamaats: (u.jamaats || []).map(String) });

function emailOrThrow(input) {
  const g = parseEmail(input);
  if (g.error) throw new InputError(g.error);
  return g;
}
function roleOrThrow(role) {
  if (!ROLES.includes(role)) throw new InputError("Choose a role.");
  return role;
}
async function findUser(id) {
  const u = await User.findById(requireId(id, "user"));
  if (!u) throw new InputError("User not found.", 404);
  return u;
}
// An address used by another user who isn't deleted (a deleted user's can be added again as a new user).
async function checkEmailFree(emailKey, exceptId) {
  if (await User.exists({ emailKey, ...notDeleted(), ...(exceptId ? { _id: { $ne: exceptId } } : {}) })) throw new InputError(DUPLICATE, 409);
}
// Jamaat Coordinator: exactly one active Jamaat, and no other (not deleted) Coordinator for it.
async function coordinatorJamaat(id, exceptUserId) {
  if (!id) throw new InputError("Choose the Jamaat this Coordinator is for.");
  const jm = await Jamaat.findOne({ _id: requireId(String(id), "Jamaat"), ...notDeleted() }).select("name").lean();
  if (!jm) throw new InputError("This Jamaat doesn't exist any more. Reload the page.");
  const other = await User.findOne({ role: "jamaat_coordinator", jamaat: jm._id, ...notDeleted(), ...(exceptUserId ? { _id: { $ne: exceptUserId } } : {}) }).select("email").lean();
  if (other) throw new InputError(`${jm.name} already has a Jamaat Coordinator (${other.email}). A Jamaat has only one.`, 409);
  return jm;
}
function testerFlag(v) {
  if (v === undefined) return undefined;
  if (typeof v !== "boolean") throw new InputError("Tester must be true or false.");
  return v;
}

// Refuse changes that would leave nobody able to manage the site.
async function guardSuperAdmin(req, u, { deactivate, demote, remove }) {
  if (u.role !== "superadmin" || !(deactivate || demote || remove)) return;
  if (String(u._id) === req.user.id) {
    throw new InputError(remove ? "You can't delete your own account." : deactivate ? "You can't deactivate your own account." : "You can't change your own role.", 409);
  }
  const others = await User.countDocuments({ role: "superadmin", isActive: true, _id: { $ne: u._id } });
  if (!others) throw new InputError("At least one active Super Admin must remain.", 409);
}

// ---------- GET /api/users ----------
router.get("/", async (req, res, next) => {
  try {
    const users = await User.find(notDeleted()).sort({ role: 1, email: 1 }).lean();
    res.json({ users: users.map(out), me: req.user.id });
  } catch (err) {
    next(err);
  }
});

// ---------- GET /api/users/all-access?type=jamiat|jamaat&id=<id> ----------
// How many JCs had access to everything before this new Jamiat / Jamaat was added.
router.get("/all-access", async (req, res, next) => {
  try {
    const { type, id } = req.query;
    if (!["jamiat", "jamaat"].includes(type)) throw new InputError("Unknown type.");
    res.json({ count: await countAllAccess(type, requireId(id, type)) });
  } catch (err) {
    sendError(err, res, next);
  }
});

// ---------- POST /api/users/all-access  { type, id } ----------  give it to those JCs
router.post("/all-access", async (req, res, next) => {
  try {
    const { type, id } = req.body || {};
    if (!["jamiat", "jamaat"].includes(type)) throw new InputError("Unknown type.");
    const doc = await (type === "jamiat" ? Jamiat : Jamaat).findById(requireId(id, type)).select("name").lean();
    const n = await grantToAllAccess(type, id);
    audit(req, "user_updated", { target: { type, id: String(id), label: doc ? doc.name : String(id) }, details: { op: `new ${type} given to JCs who had access to everything`, users: n } });
    res.json({ updated: n });
  } catch (err) {
    sendError(err, res, next);
  }
});

// ---------- Bulk upload from Excel ----------
const excelBody = express.raw({ type: "application/octet-stream", limit: 5 * 1024 * 1024 });
const fileOf = (req) => {
  if (!Buffer.isBuffer(req.body) || !req.body.length) throw new InputError("Choose the Excel file.");
  return req.body;
};
const rowOut = ({ data, ...r }) => r; // no ids in the answer

router.get("/bulk/sample", async (req, res, next) => {
  try {
    const wb = await userImport.sampleBook();
    const buf = await wb.xlsx.writeBuffer();
    res.set({ "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Content-Disposition": 'attachment; filename="Users - bulk upload sample.xlsx"' });
    res.send(Buffer.from(buf));
  } catch (err) {
    sendError(err, res, next);
  }
});

router.post("/bulk/preview", excelBody, async (req, res, next) => {
  try {
    const rows = await userImport.plan(await userImport.readFile(fileOf(req)));
    res.json({ rows: rows.map(rowOut), ok: rows.filter((r) => r.ok).length, errors: rows.filter((r) => !r.ok).length });
  } catch (err) {
    sendError(err, res, next);
  }
});

router.post("/bulk", excelBody, async (req, res, next) => {
  try {
    let file = "";
    try { file = decodeURIComponent(String(req.get("x-file-name") || "")).slice(0, 120); } catch { file = ""; }
    const rows = await userImport.plan(await userImport.readFile(fileOf(req)));
    let added = 0;
    for (const r of rows) {
      if (!r.ok) continue;
      try {
        const u = await User.create({ ...r.data, createdBy: req.user.email });
        added++;
        r.added = true;
        const access = r.data.role === "jc" ? { jamiats: r.data.jamiats.map(String), jamaats: r.data.jamaats.map(String) } : {};
        audit(req, "user_created", {
          target: userTarget(u),
          changes: [...diff(null, u, USER_FIELDS), ...(r.data.role === "jc" ? await accessChanges(null, access) : [])],
          details: { bulk: true, file, row: r.row, ...(r.data.role === "jamaat_coordinator" ? { jamaat: r.access } : {}) },
        });
      } catch (e) {
        r.ok = false;
        r.error = e && e.code === 11000 ? DUPLICATE : "Couldn't be added. Try again.";
      }
    }
    res.status(added ? 201 : 200).json({ rows: rows.map(rowOut), added, errors: rows.filter((r) => !r.ok).length });
  } catch (err) {
    sendError(err, res, next);
  }
});

// ---------- POST /api/users  { email, role, jamiats?, jamaats? } ----------
router.post("/", async (req, res, next) => {
  try {
    const body = req.body || {};
    const role = roleOrThrow(body.role || "jc");
    const { email, emailKey } = emailOrThrow(body.email);
    await checkEmailFree(emailKey);
    const access = role === "jc" ? await parseAssignment(body) : {};
    if (role === "jamaat_coordinator") access.jamaat = (await coordinatorJamaat(body.jamaat))._id;
    const isTester = testerFlag(body.isTester) || false;
    const u = await User.create({ role, email, emailKey, ...access, isTester, createdBy: req.user.email });
    audit(req, "user_created", {
      target: userTarget(u),
      changes: [...diff(null, u, USER_FIELDS), ...(role === "jc" ? await accessChanges(null, access) : [])],
    });
    res.status(201).json({ user: out(u) });
  } catch (err) {
    sendError(err, res, next, DUPLICATE);
  }
});

// ---------- PATCH /api/users/:id  { email?, role?, isActive?, jamiats?, jamaats? } ----------
router.patch("/:id", async (req, res, next) => {
  try {
    const body = req.body || {};
    const u = await findUser(req.params.id);
    if (isDeleted(u)) throw new InputError("This user is deleted.", 409);
    const before = { email: u.email, role: u.role, isActive: u.isActive, isTester: !!u.isTester, jamaat: u.jamaat ? String(u.jamaat) : "", ...accessOf(u) };
    const changes = {};
    const newRole = "role" in body ? roleOrThrow(body.role) : u.role;
    await guardSuperAdmin(req, u, {
      deactivate: "isActive" in body && body.isActive === false && u.isActive,
      demote: newRole !== u.role,
    });

    if ("email" in body) {
      const { email, emailKey } = emailOrThrow(body.email);
      if (email !== u.email) {
        await checkEmailFree(emailKey, u._id);
        changes.email = { from: u.email || null, to: email };
        u.email = email;
        u.emailKey = emailKey;
        u.googleSub = undefined; // a different Google account will sign in now
      }
    }
    if (newRole !== u.role) {
      changes.role = { from: u.role, to: newRole };
      u.role = newRole;
    }
    if (u.role === "jc") {
      if ("jamiats" in body || "jamaats" in body || changes.role) {
        const access = await parseAssignment({
          jamiats: "jamiats" in body ? body.jamiats : u.jamiats,
          jamaats: "jamaats" in body ? body.jamaats : u.jamaats,
        });
        const before = { jamiats: (u.jamiats || []).map(String), jamaats: (u.jamaats || []).map(String) };
        if (!sameSet(before.jamiats, access.jamiats) || !sameSet(before.jamaats, access.jamaats)) {
          changes.access = { from: { jamiats: before.jamiats.length, jamaats: before.jamaats.length }, to: { jamiats: access.jamiats.length, jamaats: access.jamaats.length } };
        }
        u.jamiats = access.jamiats;
        u.jamaats = access.jamaats;
      }
    } else {
      u.jamiats = undefined;
      u.jamaats = undefined;
    }
    if (u.role === "jamaat_coordinator") {
      if ("jamaat" in body || changes.role || !u.jamaat) {
        const jm = await coordinatorJamaat("jamaat" in body ? body.jamaat : u.jamaat, u._id);
        if (String(jm._id) !== before.jamaat) changes.jamaat = { from: before.jamaat || null, to: String(jm._id) };
        u.jamaat = jm._id;
      }
    } else u.jamaat = undefined;
    if ("isTester" in body) u.isTester = testerFlag(body.isTester);
    if ("isActive" in body) {
      if (typeof body.isActive !== "boolean") throw new InputError("isActive must be true or false.");
      if (body.isActive !== u.isActive) changes.isActive = { from: u.isActive, to: body.isActive };
      u.isActive = body.isActive;
    }
    await u.save();
    // Role, email or status changed: sign this user out everywhere.
    if (changes.role || changes.email || (changes.isActive && !u.isActive)) {
      await Session.updateMany({ user: u._id, revokedAt: null }, { $set: { revokedAt: new Date(), revokeReason: "changed_by_superadmin" } });
      realtime.disconnectUser(u._id); // and close their live connections
    }
    const trail = [...diff(before, u, USER_FIELDS), ...(await accessChanges(before, u.role === "jc" ? accessOf(u) : {}))];
    if (changes.jamaat) {
      const names = await Jamaat.find({ _id: { $in: [changes.jamaat.from, changes.jamaat.to].filter(Boolean) } }).select("name").lean();
      const nameOf = (id) => (names.find((n) => String(n._id) === id) || {}).name || null;
      trail.push({ field: "jamaat", label: "Jamaat (Coordinator)", from: nameOf(changes.jamaat.from), to: nameOf(changes.jamaat.to) });
    }
    if (trail.length) audit(req, "user_updated", { target: userTarget(u), changes: trail });
    res.json({ user: out(u) });
  } catch (err) {
    sendError(err, res, next, DUPLICATE);
  }
});

// ---------- DELETE /api/users/:id ----------  status "D": signed out everywhere, can't sign in, kept (restorable)
router.delete("/:id", async (req, res, next) => {
  try {
    const u = await findUser(req.params.id);
    if (isDeleted(u)) throw new InputError("This user is already deleted.", 409);
    await guardSuperAdmin(req, u, { remove: true });
    const before = { email: u.email, role: u.role, isActive: u.isActive, isTester: !!u.isTester };
    markDeleted(u, req.user.email);
    await u.save();
    await Session.updateMany({ user: u._id, revokedAt: null }, { $set: { revokedAt: new Date(), revokeReason: "user_deleted" } });
    realtime.disconnectUser(u._id);
    audit(req, "user_deleted", { target: userTarget(u), changes: [statusChange("A", DELETED), ...diff(before, u, USER_FIELDS)] });
    res.status(204).end();
  } catch (err) {
    sendError(err, res, next);
  }
});

module.exports = router;
