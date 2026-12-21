// Email addresses people sign in with. Everyone signs in with Google, and a Google account can use any
// address: Gmail, a Google Workspace domain (name@umoorsehhat.com) or e.g. a Yahoo address.
//
// emailKey = the same person however the address is written:
//   Gmail    dots and anything after "+" are ignored, and googlemail.com = gmail.com, so "a.b+jc@gmail.com"
//            and "ab@googlemail.com" are the same inbox -> the same key.
//   others   the whole address in small letters (dots and "+" can mean another person there).
const GMAIL_RE = /^[a-z0-9](?:[a-z0-9.]*[a-z0-9])?(?:\+[a-z0-9._-]+)?@(gmail\.com|googlemail\.com)$/;
const EMAIL_RE = /^[a-z0-9_](?:[a-z0-9._%+'-]*[a-z0-9_+-])?@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/;
// Usual slips for gmail.com: refused, since that person could never sign in.
const GMAIL_TYPOS = new Set(["gmail.con", "gmail.co", "gmail.cm", "gmail.om", "gmail.comm", "gmail.in", "gmial.com", "gmai.com", "gmal.com", "gmil.com", "gamil.com", "gnail.com", "gmaill.com", "gmali.com"]);

function parseEmail(input) {
  const email = String(input == null ? "" : input).trim().toLowerCase();
  if (!email) return { error: "Enter the email address." };
  const [local, domain = ""] = email.split("@");
  if (GMAIL_TYPOS.has(domain)) return { error: `Check the address: "${domain}" looks like a typing mistake for gmail.com.` };
  if (domain === "gmail.com" || domain === "googlemail.com") {
    if (!GMAIL_RE.test(email) || email.includes("..")) return { error: "Enter a valid Gmail address." };
    const name = local.split("+")[0].replace(/\./g, "");
    if (name.length < 6 || name.length > 30) return { error: "A Gmail username has 6 to 30 letters or numbers." };
    return { email, emailKey: `${name}@gmail.com` };
  }
  if (email.length > 120 || local.length > 64 || !EMAIL_RE.test(email) || email.includes("..")) return { error: "Enter a valid email address, e.g. name@gmail.com." };
  return { email, emailKey: email };
}

module.exports = { parseEmail };
