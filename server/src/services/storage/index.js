// Where uploaded images and files are kept: a provider that can be switched at any time (like email).
//
//   imagekit    ImageKit. The DEFAULT, and the BACKUP: if another provider fails or isn't set up, the file
//               is saved in ImageKit instead.
//   local       on this server's disk (needs a Render Disk in production, else files are lost on restart).
//   s3          Amazon S3 (or S3-compatible: R2, Wasabi, MinIO).
//   cloudinary  Cloudinary.
//
// Which one saves NEW files: the Super Admin's choice in the portal (Settings → Image storage), else
// STORAGE_PROVIDER, else ImageKit. Every saved file remembers its provider (in its file id), so links,
// downloads and deletes always go to the right place and switching never breaks older files.
// Keys are only in the server settings, never in the database or the website.
//
// Several accounts per provider (e.g. 5 ImageKit accounts: IMAGEKIT_PRIVATE_KEY, IMAGEKIT_PRIVATE_KEY_2 … _5):
// an upload tries the accounts in number order; one that fails (space used up, keys refused, service down …)
// rests for 30 minutes and the next one is used at once, so uploads don't stop. Then ImageKit's accounts are
// the backup. A file remembers its account too ("@<n>:" in its id; none = account 1), so it always opens
// with the keys it was saved with.
// To add a provider later: add a module with accounts(), configured(a), upload(a, …), remove(a, …), url(a, …)
// (+ variant(), read(), about()) and list it in PROVIDERS — nothing else changes.
const config = require("../../config");
const AppSetting = require("../../models/AppSetting");
const { StorageError, shrink } = require("./common");

const PROVIDERS = {
  imagekit: require("./imagekit"),
  local: require("./local"),
  s3: require("./s3"),
  cloudinary: require("./cloudinary"),
};
const NAMES = Object.keys(PROVIDERS);
const DEFAULT = "imagekit";
const LINK_HOURS = 12; // a page reloads the list (new links) when a link has expired
const KEY = "storage.provider";

// ---------- accounts: each provider can have several (IMAGEKIT_PRIVATE_KEY, IMAGEKIT_PRIVATE_KEY_2 …) ----------
// A file saved with account 2 or higher has its id tagged "@<n>:" + the provider's own id; no tag = account 1
// (so every file saved before accounts existed is account 1 and opens exactly as before).
const TAG = /^@(\d+):/;
const idOf = (f) => String((f && typeof f === "object" ? f.fileId : f) || "");
function splitId(f) {
  const id = idOf(f);
  const m = TAG.exec(id);
  return m ? { n: Number(m[1]), id: id.slice(m[0].length) } : { n: 1, id };
}
const tagId = (n, id) => (n > 1 ? `@${n}:${id}` : id);

/** The provider that holds a file (from its id; no prefix = ImageKit, as before providers could be switched). */
function providerOf(f) {
  const { id } = splitId(f);
  if (id.startsWith("local:")) return "local";
  if (id.startsWith("s3:")) return "s3";
  if (id.startsWith("cld:")) return "cloudinary";
  return "imagekit";
}
/** Accounts of a provider whose keys are all on the server, in number order. */
const readyAccounts = (name) => PROVIDERS[name].accounts().filter((a) => PROVIDERS[name].configured(a));
const anyReady = (name) => readyAccounts(name).length > 0;
/** "ImageKit", or "ImageKit #2" when the provider has more than one account. */
function labelOf(name, n) {
  const many = readyAccounts(name).length > 1 || n > 1;
  return many ? `${PROVIDERS[name].label} #${n}` : PROVIDERS[name].label;
}

/**
 * Where a saved file lives: its provider, its account (null = that account's keys are no longer on the server)
 * and the file as the provider knows it (its own id, without the account tag).
 */
function locate(f) {
  const name = providerOf(f);
  const p = PROVIDERS[name];
  const { n, id } = splitId(f);
  // A live Mongoose record loses its fields (url …) when copied with "...": take its plain values first.
  const plain = f && typeof f.toObject === "function" ? f.toObject() : f;
  const a = p.accounts().find((x) => x.n === n) || null;
  const usable = name === "local" || (a && p.configured(a)); // files on this disk open even when Local is switched off
  return { name, p, n, a: usable ? a || { n: 1 } : null, file: plain && typeof plain === "object" ? { ...plain, fileId: id } : { fileId: id }, id };
}

// ---------- accounts that just failed rest a while (new uploads try the others first) ----------
const REST_MS = 30 * 60 * 1000;
const health = new Map(); // "imagekit#2" -> { until, error, at }
const hkey = (name, n) => `${name}#${n}`;
/** The accounts to try, in order: those not resting first, then the resting ones (still tried: one may be back). */
function tryOrder(name) {
  const now = Date.now();
  const list = readyAccounts(name);
  const resting = (a) => (health.get(hkey(name, a.n)) || {}).until > now;
  return [...list.filter((a) => !resting(a)), ...list.filter(resting)];
}

// ---------- which provider saves new files ----------
let cache = { name: null, at: 0 };
async function activeName() {
  if (Date.now() - cache.at > 30000) {
    let chosen = null;
    try { const s = await AppSetting.findOne({ key: KEY }).lean(); chosen = s ? s.value : null; } catch { /* db not ready */ }
    cache = { name: chosen, at: Date.now() };
  }
  const env = config.storage.provider;
  return PROVIDERS[cache.name] ? cache.name : PROVIDERS[env] ? env : DEFAULT;
}
async function setActive(name, by) {
  if (!PROVIDERS[name]) throw new StorageError("Unknown image storage.", 400);
  await AppSetting.updateOne({ key: KEY }, { $set: { value: name, updatedBy: by } }, { upsert: true });
  cache = { name, at: Date.now() };
}
async function status() {
  const active = await activeName();
  const now = Date.now();
  return {
    active, fallback: DEFAULT, restMinutes: REST_MS / 60000,
    providers: NAMES.map((n) => {
      const p = PROVIDERS[n];
      const accounts = readyAccounts(n).map((a) => {
        const h = health.get(hkey(n, a.n));
        return { n: a.n, about: p.about ? p.about(a) : "", resting: !!(h && h.until > now), failedAt: h ? h.at : null, error: h ? h.error : "" };
      });
      const used = p.accounts().filter((a) => n === "local" || Object.entries(a).some(([k, v]) => k !== "n" && v)).map((a) => a.n);
      const next = n === "local" ? 0 : Math.max(1, ...used) + 1; // the number to give the next account
      return { name: n, label: p.label, configured: accounts.length > 0, needs: p.needs, resizes: p.resizes, expires: p.expires, accounts, next: next <= p.accounts().length ? next : 0 };
    }),
  };
}

/** Can files be saved at all (the active provider as last read, or the backup)? */
function ready() {
  const n = PROVIDERS[cache.name] ? cache.name : PROVIDERS[config.storage.provider] ? config.storage.provider : DEFAULT;
  return anyReady(n) || anyReady(DEFAULT);
}

/** Tries each account of one provider in turn; the saved file, or null when every account failed (errors added to `errors`). */
async function uploadWith(name, buffer, opt, errors) {
  const p = PROVIDERS[name];
  const list = tryOrder(name);
  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    try {
      const out = await p.upload(a, buffer, opt);
      health.delete(hkey(name, a.n));
      return { ...out, fileId: tagId(a.n, out.fileId), provider: name, account: a.n };
    } catch (e) {
      const msg = String((e && e.message) || e).slice(0, 300);
      health.set(hkey(name, a.n), { until: Date.now() + REST_MS, error: msg, at: Date.now() });
      errors.push({ where: labelOf(name, a.n), error: e });
      const next = list[i + 1] ? labelOf(name, list[i + 1].n) : "";
      console.warn(`[storage] ${labelOf(name, a.n)} failed: ${msg}${next ? ` Trying ${next}.` : ""}`);
    }
  }
  return null;
}

/**
 * Saves a file with the active provider, trying each of its accounts in turn; if they all fail or none is
 * set up, with ImageKit's accounts (the backup).
 * @param {Buffer} buffer
 * @param {{ fileName: string, type: string, folder?: string, isPublic?: boolean }} opt  isPublic: images inside emails
 * @param {{ provider?: string, account?: number }} [force]  one provider (and account) only, no backup (the settings page's test)
 * @returns {Promise<{ fileId, filePath, url, endpoint, width, height, provider, account }>}
 */
async function uploadImage(buffer, opt, force = {}) {
  if (force.provider) {
    const p = PROVIDERS[force.provider];
    const n = Number(force.account) || 1;
    const a = p && readyAccounts(force.provider).find((x) => x.n === n);
    if (!a) throw new StorageError(`${p ? labelOf(force.provider, n) : "That storage"} isn't set up on the server.`, 503);
    const out = await p.upload(a, buffer, opt);
    health.delete(hkey(force.provider, n)); // it works again
    return { ...out, fileId: tagId(n, out.fileId), provider: force.provider, account: n };
  }
  const first = await activeName();
  const errors = [];
  const tried = [first, ...(first !== DEFAULT ? [DEFAULT] : [])];
  for (let i = 0; i < tried.length; i++) {
    if (!anyReady(tried[i])) continue;
    if (i > 0) console.warn(`[storage] ${PROVIDERS[first].label}: ${errors.length ? "every account failed" : "not set up"}. Saving in ${PROVIDERS[tried[i]].label} instead.`);
    const saved = await uploadWith(tried[i], buffer, opt, errors);
    if (saved) return saved;
  }
  if (!errors.length) throw new StorageError("Image storage is not set up yet (no storage keys on the server).", 503);
  if (errors.length === 1) throw errors[0].error;
  const last = errors[errors.length - 1];
  throw new StorageError(`The file couldn't be saved: all ${errors.length} storage accounts failed (last: ${last.where} — ${String(last.error.message || last.error).slice(0, 200)}).`, 502);
}

/** Removes a file from wherever it was saved (already gone = fine). */
async function deleteImage(fileId) {
  if (!fileId) return;
  const { name, p, n, a, id } = locate(fileId);
  if (!a) throw new StorageError(`${labelOf(name, n)} isn't set up on the server, so the file can't be removed.`, 503);
  await p.remove(a, id);
}

/** A link that opens the file (private files: signed, expiring after `hours` where the provider allows). "" = can't. */
function signedUrl(f, hours = LINK_HOURS) {
  if (!f || !f.url) return "";
  const { p, a, file } = locate(f);
  return a ? p.url(a, file, hours) : "";
}

/** The lasting address of a PUBLIC file (images inside emails: email apps can't use expiring links). */
function publicUrl(f) {
  if (providerOf(f) !== "s3") return f.url;
  const { p, a, file } = locate(f);
  return a ? p.url(a, file, 0) : f.url;
}

/** A link to a smaller copy that fits inside w x h (never cropped; JPEG when `jpg`). S3: the original. */
function variantUrl(f, v, hours = LINK_HOURS) {
  if (!f || !f.url) return "";
  const { p, a, file } = locate(f);
  if (!a) return "";
  return p.variant ? p.variant(a, file, v, hours) : p.url(a, file, hours);
}

/**
 * The file's bytes, read on the server (reports, email attachments, downloads).
 * @param {object} f  the saved file
 * @param {{ w: number, h?: number, jpg?: boolean, quality?: number }} [v]  a smaller copy (made here when the provider can't)
 * @returns {Promise<{ bytes: Buffer, type: string }>}
 */
async function readFile(f, v = null) {
  const { name, p, n, a, file } = locate(f);
  if (!a) throw new StorageError(`${labelOf(name, n)} isn't set up on the server, so the file can't be read.`, 503);
  // Made smaller by the provider itself
  if (v && p.resizes && name !== "local") return fetchBytes(p.variant(a, file, v, 1), f);
  const got = p.read ? await p.read(a, file) : await fetchBytes(p.url(a, file, 1), f);
  if (!v) return got;
  try { return await shrink(got.bytes, v); } catch { return got; } // not an image sharp can read: as it is
}
async function fetchBytes(link, f) {
  let res;
  try { res = await fetch(link, { signal: AbortSignal.timeout(60000) }); } catch { throw new StorageError("Couldn't reach the image storage. Try again."); }
  if (!res.ok) throw new StorageError(`The image storage didn't send the file (${res.status}). Try again.`);
  return { bytes: Buffer.from(await res.arrayBuffer()), type: res.headers.get("content-type") || (f && f.type) || "" };
}

/** Origins the website must allow images / videos from (CSP): every provider, so older files keep opening. */
function imageOrigins() {
  return [...new Set(NAMES.flatMap((n) => PROVIDERS[n].accounts().flatMap((a) => PROVIDERS[n].origins(a))))];
}

module.exports = {
  ready, uploadImage, deleteImage, signedUrl, publicUrl, variantUrl, readFile, imageOrigins, providerOf, readyAccounts, labelOf,
  status, setActive, activeName, PROVIDERS, NAMES, DEFAULT, StorageError, LINK_HOURS,
};
