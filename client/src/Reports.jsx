import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import AppBar from "./components/AppBar";
import Notice from "./components/Notice";
import { confirmDialog } from "./components/ConfirmDialog";
import { ImageIcon, ReportIcon, FormIcon } from "./components/Icons";
import {
  AuthError, isServerStarting, reportFormats, reportFormatAdd, reportFormatSave, reportFormatReplace, reportFormatDelete,
  reportFormatFile, reportFormatSample, reportForms, reportPhotos, reportSetCount, reportPick, reportPhotoFile, reportHeading, reportDescription, reportPhotoAdd, reportPhotoDelete,
  reportGenerate, reportJob, reportJobFile, reportHistory, reportArrange, reportHeadingLayout, reportFormatDesign, reportScope,
  reportSettings, reportSettingsSave, reportFontUpload, reportFontReset, reportCategoryNames, reportCategoryNamesSave,
} from "./lib/api";
import { pdfPageImage } from "./lib/pdfImage";
import { lower, plural } from "./lib/helpers";

// Reports (PDF) made from the photos Jamaat Coordinators uploaded in a form.
//   Generate:       pick the form and the format (and, if wanted, only some Jamiats / Jamaats and / or only the
//                   activities of some categories: they work together) and the order -> photo report. In a
//                   Biweekly form each activity of a Jamaat is a place of its own (its photos, category and
//                   description: the activity's description with its variables filled from the answers). + list of Jamaats not filled (a JC gets only
//                   their Jamaats; Media gets no "not filled" list). Reports made earlier are listed to make again.
//                   Super Admin / Media first get "Arrange photos": each Jamaat's place as it will print (each
//                   photo fills its box, like Canva): swap photos, drag / zoom a photo, drag / resize its texts
//                   (name, Jamiat, description; title and date once for all pages). Saved for the form.
//   Choose photos:  Media / Super Admin: how many photos per Jamaat, and which ones (else the first ones); the
//                   report's title and date and each Jamaat's description (Lisan ud Dawat in the Al-Kanz font, or
//                   English); photos can be added and deleted. Everything saves by itself (no Save buttons).
//   Formats:        Super Admin / Media upload the one-page PDF: "Image" boxes, "Jamiat" and "Jamaat" words
//                   (+ optional "Title", "Date", "Category" and a box with "Description").
//   Report settings: Super Admin / Media: the Lisan ud Dawat font of the reports (uploaded; else the built-in
//                   Al-Kanz) and the letter sizes of the Jamaat names and descriptions (else as in the format).

export const MEDIA_NAV = [
  { to: "/media/photos", label: "Choose photos", icon: <ImageIcon /> },
  { to: "/media/reports", label: "Reports", icon: <ReportIcon /> },
  { to: "/media/formats", label: "Formats", icon: <FormIcon /> },
  { to: "/media/report-settings", label: "Report settings", icon: <FormIcon /> },
];

const TAB_LABEL = { generate: "Generate report", photos: "Choose photos", formats: "Formats", settings: "Report settings" };
const SUB = {
  generate: "Choose a form and a format, then Generate: the format's page is repeated with each Jamaat's name and photos (Jamiat, then Jamaat A–Z). You also get a separate list of the Jamaats that haven't filled the form.",
  photos: "Type the report's title and date, then choose which photos of each Jamaat go in the report and write its description. First type how many photos each Jamaat gets; a Jamaat you don't choose for gets its first photos. Everything is saved as you go.",
  settings: "The font and letter sizes of the reports. Changes are used for every report made after saving (and in Arrange photos and Sample PDF).",
  formats: "Upload the report's page as a PDF: borders, background, a box with the word Image where each photo goes, and the words Jamiat and Jamaat where the names go. The page is repeated to make the report.",
};
const SUB_MEDIA = "Choose a form and a format, then Generate: the format's page is repeated with each Jamaat's name and photos (Jamiat, then Jamaat A–Z).";
const STATE = { open: "Open", not_started: "Not started", closed: "Closed" };
const sizeText = (b) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

export default function Reports({ embedded, nav, page, only, user, onSignOut, onAuthExpired, theme, onToggleTheme }) {
  const role = user ? user.role : "superadmin";
  const tabs = only ? [only] : ["generate", ...(role === "superadmin" || role === "media" ? ["photos"] : []), ...(role === "superadmin" || role === "media" ? ["formats", "settings"] : [])];
  const [tab, setTab] = useState(tabs[0]);
  const [msg, setMsg] = useState(null);
  const fail = useCallback((err) => {
    if (err instanceof AuthError) return onAuthExpired();
    setMsg({ type: "error", text: err.message });
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, [onAuthExpired]);
  const failRef = useRef(fail);
  failRef.current = fail;

  const [forms, setForms] = useState(null);
  const [formats, setFormats] = useState(null);
  const [maxMb, setMaxMb] = useState(12);
  const [loadMsg, setLoadMsg] = useState("Loading…");
  const load = useCallback(async (tries = 0) => {
    try {
      const [a, b] = await Promise.all([reportForms(), reportFormats()]);
      setForms(a.forms); setFormats(b.formats); setMaxMb(b.maxMb || 12);
    } catch (err) {
      if (err instanceof AuthError) return onAuthExpired();
      if (isServerStarting(err) && tries < 24) { setLoadMsg("Connecting to the server…"); setTimeout(() => load(tries + 1), 5000); }
      else setLoadMsg(err.message);
    }
  }, [onAuthExpired]);
  useEffect(() => { load(); }, [load]);
  const reloadFormats = useCallback(() => reportFormats().then((b) => setFormats(b.formats)).catch((e) => failRef.current(e)), []);

  const go = (k) => { setTab(k); setMsg(null); };
  const body = (
    <div className="rp-page">
      <section className="page-head"><div className="page-title"><h1>{only ? TAB_LABEL[only] : "Reports"}</h1>
        <p className="page-sub">{tab === "generate" && role === "media" ? SUB_MEDIA : SUB[tab]}</p></div></section>
      {tabs.length > 1 && (
        <div className="cp-tabs" role="tablist">
          {tabs.map((k) => <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? "is-on" : ""} onClick={() => go(k)}>{TAB_LABEL[k]}</button>)}
        </div>
      )}
      <Notice type={msg && msg.type} text={msg && msg.text} onClose={() => setMsg(null)} />
      {!forms || !formats ? <div className="panel em-loading">{loadMsg}</div> : <>
        {tab === "generate" && <Generate forms={forms} formats={formats} role={role} fail={fail} />}
        {tab === "photos" && <ChoosePhotos forms={forms} fail={fail} setMsg={setMsg} onCount={load} />}
        {tab === "formats" && <Formats formats={formats} reload={reloadFormats} maxMb={maxMb} fail={fail} setMsg={setMsg} />}
        {tab === "settings" && <ReportSettings fail={fail} setMsg={setMsg} />}
      </>}
    </div>
  );
  if (embedded) return body;
  return (
    <>
      <AppBar title={role === "media" ? "Media" : undefined} subtitle={role === "media" ? "Umoor Sehhat" : undefined}
        nav={nav} page={page} theme={theme} onToggleTheme={onToggleTheme} user={user} onSignOut={onSignOut} />
      <main className="container">{body}</main>
    </>
  );
}

const formLabel = (f) => `${f.title}${f.status === "testing" ? " (Testing)" : f.state && f.state !== "open" ? ` (${STATE[f.state] || f.state})` : ""}`;

// ---------- Generate ----------
function Generate({ forms, formats, role, fail }) {
  const [form, setForm] = useState(forms.length === 1 ? forms[0].code : "");
  const [format, setFormat] = useState(formats.length === 1 ? formats[0].id : "");
  const [job, setJob] = useState(null);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState(""); // the report's file name; "" until typed = the default below
  const [typed, setTyped] = useState(false);
  const running = job && (job.status === "queued" || job.status === "running");
  const fmt = formats.find((f) => f.id === format);
  const fm = forms.find((f) => f.code === form);
  // which Jamaats: every one, or only some (chosen in the list below, or those of a report made earlier)
  const [scope, setScope] = useState(null); // { jamiats: [{ id, name, jamaats: [{ id, name }] }] }
  const [pick, setPick] = useState(PICK_ALL);
  const [cats, setCats] = useState([]); // categories ticked (ids); none = every photo
  const [order, setOrder] = useState("jamiat"); // "jamiat" | "category"
  const only = onlyOf(pick, cats);
  const someNone = !pick.all && !onlyOf(pick, []); // "only some" with no Jamiat / Jamaat chosen
  const short = [pickShort(pick, scope), catShort(cats, scope)].filter(Boolean).join(" – ");
  const defaultName = fm ? `${fm.title}${short ? ` – ${short}` : ""} – Report – ${new Date().toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}` : "";
  const fileName = typed ? name : defaultName;
  const media = role === "media";
  const arranger = role === "superadmin" || media; // gets Arrange photos before the report is made
  const [arranging, setArranging] = useState(false);

  // reports generated earlier (listed below, to download again while kept or make again)
  const [history, setHistory] = useState(null);
  const failRef = useRef(fail);
  failRef.current = fail;
  const loadHistory = useCallback(() => reportHistory().then((r) => setHistory(r.reports)).catch((e) => failRef.current(e)), []);
  useEffect(() => { loadHistory(); }, [loadHistory]);
  useEffect(() => { reportScope().then(setScope).catch((e) => failRef.current(e)); }, []);
  const changePick = (p) => { setPick(p); setJob(null); setArranging(false); };
  const changeCats = (c) => { setCats(c); setJob(null); setArranging(false); };

  useEffect(() => {
    if (!running) return undefined;
    const t = setTimeout(() => reportJob(job.id).then((r) => { setJob(r.job); if (r.job.status === "done") loadHistory(); }).catch((e) => { setJob(null); fail(e); }), 1500);
    return () => clearTimeout(t);
  }, [job, running, fail, loadHistory]);

  const run = async (f, fm, n, o, ord) => {
    setBusy(true);
    try { setJob((await reportGenerate(f, fm, n, o, ord)).job); } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const start = () => { setArranging(false); run(form, format, fileName.trim() || defaultName, only, order); };
  const onGenerate = () => { if (arranger) { setJob(null); setArranging(true); } else start(); };
  const save = async (which, id = job.id) => { try { await reportJobFile(id, which); } catch (e) { fail(e); } };
  // the same report again: same form, format and file name
  const [extraFmt, setExtraFmt] = useState(null); // a format chosen from the list below that the menu can't name
  const again = (h) => {
    // page ids change on every load: find the format in the menu by its name
    const same = formats.filter((x) => x.name === h.formatName);
    setForm(h.form); setFormat(same.length === 1 ? same[0].id : h.format);
    setExtraFmt(same.length === 1 ? null : { id: h.format, name: h.formatName });
    setTyped(!!h.name); setName(h.name);
    // the same Jamiats / Jamaats (their ids on this page differ: kept as they came with the report)
    const jm = h.onlyJamiats.length || h.onlyJamaats.length ? { jamiats: h.onlyJamiats, jamaats: h.onlyJamaats } : null;
    const p = jm ? { all: false, jamiats: [], jamaats: [], earlier: { ...jm, label: h.onlyJamaatLabel } } : PICK_ALL;
    setPick(p);
    // the categories by name (a category that no longer exists is left out)
    const c = scope ? scope.categories.filter((x) => h.onlyCategories.includes(x.name)).map((x) => x.id) : [];
    setCats(c);
    const f = forms.find((x) => x.code === h.form);
    const short2 = [pickShort(p, scope), catShort(c, scope)].filter(Boolean).join(" – ");
    const dflt = f ? `${f.title}${short2 ? ` – ${short2}` : ""} – Report – ${new Date().toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}` : "";
    setOrder(h.order || "jamiat");
    run(h.form, h.format, h.name || dflt, onlyOf(p, c), h.order || "jamiat");
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  if (!forms.length) return <div className="panel em-loading">No form with a photo question has been published yet.</div>;
  return (
    <section className="panel rp-gen">
      <div className="rp-gen-row">
        <label className="field rp-field"><span className="field-label">Form</span>
          <select className="input" value={form} onChange={(e) => { setForm(e.target.value); setJob(null); setArranging(false); setTyped(false); setName(""); }} disabled={running}>
            <option value="">Choose a form…</option>
            {forms.map((f) => <option key={f.code} value={f.code}>{formLabel(f)}</option>)}
          </select>
        </label>
        <label className="field rp-field"><span className="field-label">Format</span>
          <select className="input" value={format} onChange={(e) => { setFormat(e.target.value); setJob(null); setArranging(false); }} disabled={running || !formats.length}>
            <option value="">{formats.length ? "Choose a format…" : "No format yet"}</option>
            {formats.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            {extraFmt && extraFmt.id === format && <option value={extraFmt.id}>{extraFmt.name}</option>}
          </select>
        </label>
        <button type="button" className="btn btn-primary rp-go" disabled={!form || !format || running || busy || arranging || someNone} onClick={onGenerate}>
          {busy || running ? "Generating…" : "Generate"}
        </button>
      </div>
      <JamaatPicker scope={scope} pick={pick} onPick={changePick} disabled={running || busy || arranging} jc={role === "jc"} />
      <CategoryPicker scope={scope} cats={cats} onCats={changeCats} disabled={running || busy || arranging} />
      <label className="field rp-scope rp-order"><span className="field-label">Order</span>
        <select className="input" value={order} disabled={running || busy || arranging} onChange={(e) => { setOrder(e.target.value); setJob(null); setArranging(false); }}>
          <option value="jamiat">By Jamiat: Jamiat, Jamaat (each Jamaat's activities by category)</option>
          <option value="category">By category: {scope && scope.categories.length ? scope.categories.map((c) => c.name).join(", ") : "Tibb, Riyadah…"}, then Jamiat and Jamaat</option>
        </select>
        <span className="field-hint">In a Biweekly form each activity a Jamaat added is a place of its own (its photos, category and description), so a Jamaat with 3 activities is in the report 3 times.</span>
      </label>
      {fm && (
        <label className="field rp-name"><span className="field-label">Report file name</span>
          <span className="rp-name-row">
            <input className="input" value={fileName} maxLength={120} disabled={running} onChange={(e) => { setTyped(true); setName(e.target.value); }} />
            <span className="rp-ext">.pdf</span>
            {typed && fileName !== defaultName && <button type="button" className="btn btn-ghost btn-sm" disabled={running} onClick={() => { setTyped(false); setName(""); }}>Use default</button>}
          </span>
        </label>
      )}
      {!formats.length && <p className="field-hint">{role === "superadmin" || media ? "Upload a format first (Formats)." : "No report format has been uploaded yet."}</p>}
      {fmt && <p className="field-hint rp-fmt-sum">{fmt.summary}{fm ? ` Photos per Jamaat for this form: ${fm.photosPerJamaat}${fm.photosPerJamaat > fmt.photos ? ` (the format has ${fmt.photos} — extra photos are left out)` : ""}.` : ""}</p>}
      {fmt && (role === "superadmin" || media) && missingWords(fmt).length > 0 && (
        <p className="field-hint rp-warn">This format has no {missingWords(fmt).join(", ")}, so the {missingWords(fmt).map((w) => w.toLowerCase()).join(" / ")} typed on Choose photos {missingWords(fmt).length === 1 ? "is" : "are"} not printed. To print {missingWords(fmt).length === 1 ? "it" : "them"}, type the word{missingWords(fmt).length === 1 ? "" : "s"} {missingWords(fmt).join(", ")} in the format PDF and upload it again (Formats, Replace PDF).</p>
      )}
      {role === "jc" && pick.all && <p className="field-hint">Only your Jamaats are in the report.</p>}

      {arranging && fmt && <ArrangePhotos key={`${form}-${format}-${order}-${JSON.stringify(only)}`} code={form} fmt={fmt} only={only} order={order} fail={fail} onMake={start} onBack={() => setArranging(false)} />}

      {job && (
        <div className={`rp-job rp-job-${job.status}`} aria-live="polite">
          {running && <>
            <div className="rp-step">{job.step}…</div>
            <div className="rp-bar" role="progressbar" aria-valuemin={0} aria-valuemax={job.total || 1} aria-valuenow={job.done}>
              <span style={{ width: `${job.total ? Math.round((job.done / job.total) * 100) : 5}%` }} />
            </div>
          </>}
          {job.status === "failed" && <Notice type="error" text={job.error} />}
          {job.status === "done" && <>
            <div className="rp-done-title">Report ready: {job.form}</div>
            {job.only && <p className="field-hint rp-only">For: {job.only}</p>}
            <ul className="rp-facts">
              <li>{plural(job.jamaats, "Jamaat")}{job.places > job.jamaats ? ` (${plural(job.places, "activity", "activities")})` : ""} · {plural(job.photos, "photo")}{job.files.photos ? ` · ${plural(job.files.photos.pages, "page")}` : ""}</li>
              {job.notFilled != null && <li>{plural(job.notFilled, "Jamaat")} not filled{job.noPhoto ? ` · ${plural(job.noPhoto, "Jamaat")} filled without a photo` : ""}</li>}
              {job.failed > 0 && <li className="rp-warn">{plural(job.failed, "photo")} couldn't be loaded and {job.failed === 1 ? "was" : "were"} left out. Generate again to retry.</li>}
            </ul>
            <div className="rp-dl">
              {job.files.photos
                ? <button type="button" className="btn btn-primary" onClick={() => save("photos")}>Download report ({sizeText(job.files.photos.size)})</button>
                : <span className="field-hint">No photos to put in a report yet.</span>}
              {job.files.notFilled && <button type="button" className="btn btn-ghost" onClick={() => save("not-filled")}>Download “not filled” list</button>}
            </div>
            <p className="field-hint">The files can be downloaded for 2 hours. After that, use Generate again below.</p>
          </>}
        </div>
      )}

      <div className="rp-hist">
        <h2>Generated reports</h2>
        {!history ? <p className="field-hint">Loading…</p> : !history.length ? <p className="field-hint">Reports you generate are listed here, so you can make the same report again.</p> : (
          <ul className="rp-hist-list">
            {history.map((h) => {
              const ok = h.form && h.format;
              return (
                <li key={h.id} className="rp-hist-item">
                  <div className="rp-hist-main">
                    <b className="rp-hist-name">{h.fileName || `${h.formTitle} (no photos)`}</b>
                    {h.only && <span className="rp-hist-meta rp-only">For: {h.only}</span>}
                    <span className="rp-hist-meta">{h.formTitle} · {h.formatName}{h.order === "category" ? " · by category" : ""} · {fmtAt(h.at)}{h.pages ? ` · ${plural(h.pages, "page")}` : ""}{h.by ? ` · by ${h.by}` : ""}</span>
                    {!ok && <span className="rp-hist-meta rp-warn">{!h.form ? "The form isn't available any more." : "The format was deleted."}</span>}
                  </div>
                  <div className="rp-hist-act">
                    {h.job && h.job.files.includes("photos") && <button type="button" className="btn btn-ghost btn-sm" onClick={() => save("photos", h.job.id)}>Download</button>}
                    {!media && h.job && h.job.files.includes("notFilled") && <button type="button" className="btn btn-ghost btn-sm" onClick={() => save("not-filled", h.job.id)}>Not filled list</button>}
                    <button type="button" className="btn btn-primary btn-sm" disabled={!ok || running || busy} onClick={() => again(h)}>Generate again</button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
// ---------- Which Jamiats / Jamaats (Generate) ----------
// pick: all = every Jamaat; else jamiats = whole Jamiats (ids), jamaats = single Jamaats (ids, outside those
// Jamiats); earlier = the Jamiats / Jamaats of a report made earlier ({ jamiats, jamaats, label }: "Generate again").
const PICK_ALL = { all: true, jamiats: [], jamaats: [], earlier: null };
// with the categories ticked (ids): what is sent to the server (null = every Jamaat, every photo)
function onlyOf(p, cats) {
  const jm = p.all ? null : p.earlier ? { jamiats: p.earlier.jamiats, jamaats: p.earlier.jamaats } : p.jamiats.length || p.jamaats.length ? { jamiats: p.jamiats, jamaats: p.jamaats } : null;
  if (!jm && !cats.length) return null;
  return { jamiats: jm ? jm.jamiats : [], jamaats: jm ? jm.jamaats : [], categories: cats };
}
const catShort = (cats, scope) => (scope && cats.length === 1 ? (scope.categories.find((c) => c.id === cats[0]) || {}).name || "" : "");

// Only the photos of some activity categories (works with the Jamiats / Jamaats chosen above).
function CategoryPicker({ scope, cats, onCats, disabled }) {
  if (!scope || !scope.categories || !scope.categories.length) return null;
  const toggle = (id) => onCats(cats.includes(id) ? cats.filter((x) => x !== id) : [...cats, id]);
  return (
    <div className="rp-scope">
      <span className="field-label">Categories</span>
      <div className="rp-scope-mode">
        <label><input type="checkbox" checked={!cats.length} disabled={disabled || !cats.length} onChange={() => onCats([])} /> All categories</label>
        {scope.categories.map((c) => (
          <label key={c.id}><input type="checkbox" checked={cats.includes(c.id)} disabled={disabled} onChange={() => toggle(c.id)} /> {c.name}</label>
        ))}
      </div>
      {cats.length > 0 && <p className="field-hint">Only the activities of {cats.length === 1 ? "this category" : "these categories"} go in the report. A Jamaat with no such activity is left out.</p>}
    </div>
  );
}
const chosenNames = (p, scope) => {
  if (p.all || p.earlier || !scope) return null;
  const whole = scope.jamiats.filter((jt) => p.jamiats.includes(jt.id));
  const single = scope.jamiats.flatMap((jt) => jt.jamaats.filter((jm) => p.jamaats.includes(jm.id)).map((jm) => ({ ...jm, jamiat: jt.name })));
  return { whole, single, count: whole.reduce((n, jt) => n + jt.jamaats.length, 0) + single.length };
};
// added to the default file name when the report is for one Jamiat or one Jamaat
function pickShort(p, scope) {
  if (p.all) return "";
  if (p.earlier) return p.earlier.label.includes(",") ? "" : p.earlier.label;
  const c = chosenNames(p, scope);
  return c && c.whole.length + c.single.length === 1 ? (c.whole[0] || c.single[0]).name : "";
}

function JamaatPicker({ scope, pick, onPick, disabled, jc }) {
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(() => new Set()); // Jamiats whose Jamaats are shown
  const c = chosenNames(pick, scope);
  const setSome = (jamiats, jamaats) => onPick({ all: false, jamiats, jamaats, earlier: null });
  const toggleJamiat = (jt) => {
    if (pick.jamiats.includes(jt.id)) setSome(pick.jamiats.filter((x) => x !== jt.id), pick.jamaats);
    else setSome([...pick.jamiats, jt.id], pick.jamaats.filter((x) => !jt.jamaats.some((jm) => jm.id === x))); // the whole Jamiat
  };
  const toggleJamaat = (jt, jm) => {
    if (pick.jamiats.includes(jt.id)) { // the whole Jamiat was chosen: now all its Jamaats but this one
      setSome(pick.jamiats.filter((x) => x !== jt.id), [...pick.jamaats, ...jt.jamaats.filter((x) => x.id !== jm.id).map((x) => x.id)]);
      return;
    }
    const on = pick.jamaats.includes(jm.id);
    const next = on ? pick.jamaats.filter((x) => x !== jm.id) : [...pick.jamaats, jm.id];
    // every Jamaat of the Jamiat ticked one by one = the whole Jamiat
    if (!on && jt.jamaats.every((x) => next.includes(x.id))) setSome([...pick.jamiats, jt.id], next.filter((x) => !jt.jamaats.some((y) => y.id === x)));
    else setSome(pick.jamiats, next);
  };
  const flip = (id) => setOpen((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  const ql = lower(q.trim());
  const list = !scope ? [] : scope.jamiats.map((jt) => {
    const hit = !ql || lower(jt.name).includes(ql);
    const jms = hit ? jt.jamaats : jt.jamaats.filter((jm) => lower(jm.name).includes(ql));
    return { jt, jms, show: hit || jms.length > 0, openNow: open.has(jt.id) || (!!ql && !hit) };
  }).filter((x) => x.show);

  return (
    <div className="rp-scope">
      <span className="field-label">Jamaats in the report</span>
      <div className="rp-scope-mode" role="radiogroup" aria-label="Jamaats in the report">
        <label><input type="radio" name="rp-scope" checked={pick.all} disabled={disabled} onChange={() => onPick(PICK_ALL)} /> {jc ? "All my Jamaats" : "All Jamaats"}</label>
        <label><input type="radio" name="rp-scope" checked={!pick.all} disabled={disabled || !scope} onChange={() => onPick({ ...PICK_ALL, all: false })} /> Only some Jamiats or Jamaats</label>
      </div>
      {!pick.all && pick.earlier && (
        <div className="rp-scope-sum">
          <span>For: <b>{pick.earlier.label}</b> (as in the report made earlier)</span>
          <button type="button" className="linklike" disabled={disabled} onClick={() => onPick({ ...PICK_ALL, all: false })}>Choose again</button>
        </div>
      )}
      {!pick.all && !pick.earlier && (!scope ? <p className="field-hint">Loading Jamiats…</p> : <>
        <p className="field-hint">Tick a Jamiat to put all its Jamaats in the report, or open it (▸) to tick only some of its Jamaats. The report keeps the usual order (Jamiat, then Jamaat A–Z).</p>
        <div className="rp-scope-tools">
          <input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search Jamiat or Jamaat" aria-label="Search Jamiat or Jamaat" disabled={disabled} />
          {c && c.count > 0 && <button type="button" className="btn btn-ghost btn-sm" disabled={disabled} onClick={() => setSome([], [])}>Clear</button>}
        </div>
        <ul className="rp-scope-list">
          {list.map(({ jt, jms, openNow }) => {
            const whole = pick.jamiats.includes(jt.id);
            const some = !whole && jt.jamaats.filter((jm) => pick.jamaats.includes(jm.id)).length;
            return (
              <li key={jt.id} className="rp-scope-jt">
                <div className="rp-scope-row">
                  <button type="button" className="rp-scope-open" onClick={() => flip(jt.id)} aria-expanded={openNow} aria-label={`${openNow ? "Hide" : "Show"} the Jamaats of ${jt.name}`}>{openNow ? "▾" : "▸"}</button>
                  <label>
                    <input type="checkbox" checked={whole} disabled={disabled} ref={(el) => { if (el) el.indeterminate = !!some; }} onChange={() => toggleJamiat(jt)} />
                    <b>{jt.name}</b> <span className="rp-jt">{whole ? `all ${plural(jt.jamaats.length, "Jamaat")}` : some ? `${some} of ${jt.jamaats.length} Jamaats` : plural(jt.jamaats.length, "Jamaat")}</span>
                  </label>
                </div>
                {openNow && (
                  <ul className="rp-scope-jms">
                    {jms.map((jm) => (
                      <li key={jm.id}><label>
                        <input type="checkbox" checked={whole || pick.jamaats.includes(jm.id)} disabled={disabled} onChange={() => toggleJamaat(jt, jm)} /> {jm.name}
                      </label></li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
          {!list.length && <li className="field-hint">{scope.jamiats.length ? "No Jamiat or Jamaat matches." : "No Jamaat to choose."}</li>}
        </ul>
        <p className={`field-hint${c && c.count ? "" : " rp-warn"}`}>
          {c && c.count ? `Chosen: ${[c.whole.length && plural(c.whole.length, "whole Jamiat"), c.single.length && plural(c.single.length, "Jamaat")].filter(Boolean).join(" and ")} — ${plural(c.count, "Jamaat")} in all. Jamaats that haven't filled the form are left out of the report (they are on the “not filled” list).` : "Tick at least one Jamiat or Jamaat."}
        </p>
      </>)}
    </div>
  );
}

// ---------- Arrange photos (Generate, Super Admin / Media) ----------
// Each Jamaat in report order (as on the pages), drawn as its place in the format: photos (each filling its box)
// and its texts (name, Jamiat name, description) where the report puts them. Everything can be arranged: drag a
// photo to choose the part that shows, zoom it, swap photos (◀ ▶); drag a text to move it, resize it. The title and
// date are arranged once (the same on every page). Saved by itself for the form, so "Generate again" and later
// reports keep it.
const ARRANGE_PAGE = 20;
const flushers = new Set(); // each card's "save now" (before the report is made)
const ZOOM_MAX = 4;
const TEXT_LABEL = { jamaat: "Name", jamiat: "Jamiat", description: "Description", category: "Category", title: "Title", date: "Date" };

function ArrangePhotos({ code, fmt, only, order, fail, onMake, onBack }) {
  const [view, setView] = useState(null);
  const [jamiat, setJamiat] = useState("");
  const [q, setQ] = useState("");
  const [limit, setLimit] = useState(ARRANGE_PAGE);
  const [making, setMaking] = useState(false);
  const failRef = useRef(fail);
  failRef.current = fail;
  useEffect(() => {
    reportArrange(code, fmt.id, only, order).then(setView).catch((e) => failRef.current(e));
  }, [code, fmt.id]); // eslint-disable-line react-hooks/exhaustive-deps -- `only` is part of the key (new component)
  // the format's page (without the placeholder words), drawn behind the photos and texts: as it will print
  const [design, setDesign] = useState(null); // data URL | "" (couldn't be drawn: shown without it)
  useEffect(() => {
    let live = true;
    reportFormatDesign(fmt.id).then((b) => pdfPageImage(b, DESIGN_PX)).then((u) => { if (live) setDesign(u); })
      .catch(() => { if (live) setDesign(""); });
    return () => { live = false; };
  }, [fmt.id]);
  const bg = design && view ? { url: design, w: view.heading.w } : null;

  // the report's order: Jamiat, then Jamaat A–Z, only Jamaats with a photo; place = position on its page
  const list = useMemo(() => {
    if (!view || !view.places.length) return [];
    const S = view.places.length;
    return view.jamaats.map((j, n) => ({ j, texts: j.texts, n, page: Math.floor(n / S) + 1, place: view.places[n % S] }))
      .filter((x) => x.j.chosen.some((i) => i >= 0));
  }, [view]);
  const jamiats = useMemo(() => [...new Set(list.map((x) => x.j.jamiat))], [list]);
  const shown = list.filter((x) => (!jamiat || x.j.jamiat === jamiat) && (!q || lower(x.j.name).includes(lower(q)) || lower(x.j.activity || "").includes(lower(q))));
  const hasHeading = view && (view.heading.title.length > 0 || view.heading.date.length > 0);

  const make = async () => {
    setMaking(true);
    try { await Promise.all([...flushers].map((f) => f())); } catch { /* shown on its card */ }
    setMaking(false);
    if (unsaved.size) return failRef.current(new Error("Some changes could not be saved (see the parts marked “Not saved”). Try again."));
    onMake();
  };

  return (
    <div className="rp-arr">
      <div className="rp-arr-head">
        <div>
          <h2>Arrange photos</h2>
          <p className="field-hint">Each Jamaat is shown as it will be in the report. <b>Photos:</b> drag to choose the part that shows, <b>Zoom</b>, and <b>◀ ▶</b> to swap. <b>Texts</b> (name, Jamiat, description, category, title, date): drag to move, and use their <b>Size</b> slider. <b>Reset</b> puts it back. Changes are saved by themselves and kept for this form.</p>
        </div>
        <div className="rp-arr-act">
          <button type="button" className="btn btn-ghost" onClick={onBack} disabled={making}>Back</button>
          <button type="button" className="btn btn-primary" onClick={make} disabled={making || !view}>{making ? "Saving…" : "Make the report"}</button>
        </div>
      </div>
      {!view ? <div className="em-loading">Loading photos…</div> : <>
        {design === null && <p className="field-hint">Loading the format's design…</p>}
        {hasHeading && <ArrangeHeading code={code} heading={view.heading} bg={bg} fail={fail} />}
        {!list.length ? <div className="em-loading">No Jamaat has a photo for the report yet.</div> : <>
          <div className="rp-filters">
            <select className="input" value={jamiat} onChange={(e) => { setJamiat(e.target.value); setLimit(ARRANGE_PAGE); }} aria-label="Jamiat">
              <option value="">All Jamiats</option>
              {jamiats.map((x) => <option key={x} value={x}>{x}</option>)}
            </select>
            <input className="input" value={q} onChange={(e) => { setQ(e.target.value); setLimit(ARRANGE_PAGE); }} placeholder="Search Jamaat" aria-label="Search Jamaat" />
          </div>
          {shown.slice(0, limit).map((x) => <ArrangeJamaat key={x.j.id} {...x} bg={bg} code={code} fail={fail} />)}
          {!shown.length && <div className="em-loading">No Jamaat matches.</div>}
          {shown.length > limit && <button type="button" className="btn btn-ghost rp-more" onClick={() => setLimit(limit + ARRANGE_PAGE)}>Show more ({shown.length - limit} more)</button>}
        </>}
        <div className="rp-arr-foot">
          <button type="button" className="btn btn-ghost" onClick={onBack} disabled={making}>Back</button>
          <button type="button" className="btn btn-primary" onClick={make} disabled={making}>{making ? "Saving…" : "Make the report"}</button>
        </div>
      </>}
    </div>
  );
}

const cropKey = (c) => (c && (c.x !== 0.5 || c.y !== 0.5 || c.zoom !== 1) ? { x: round3(c.x), y: round3(c.y), zoom: round3(c.zoom) } : null);
const round3 = (v) => Math.round(v * 1000) / 1000;
const crop0 = (c) => ({ x: c && c.x != null ? c.x : 0.5, y: c && c.y != null ? c.y : 0.5, zoom: c && c.zoom ? c.zoom : 1 });
const ADJ0 = { dx: 0, dy: 0, scale: 1 };
const DESIGN_PX = 6; // pixels per mm the design is drawn at (the stages are at most 6 px / mm)
// the stage's background: the part of the design page under it (x, y = the stage's top-left on the page, mm)
const designStyle = (bg, scale, x, y) => (!bg ? {} : {
  backgroundImage: `url(${bg.url})`, backgroundRepeat: "no-repeat",
  backgroundSize: `${bg.w * scale}px auto`, backgroundPosition: `${-x * scale}px ${-y * scale}px`,
});
const adj0 = (a) => (a ? { dx: a.dx || 0, dy: a.dy || 0, scale: a.scale || 1 } : ADJ0);
const adjKey = (a) => (a && (a.dx || a.dy || a.scale !== 1) ? { dx: Math.round(a.dx * 100) / 100, dy: Math.round(a.dy * 100) / 100, scale: Math.round(a.scale * 100) / 100 } : null);
const moved = (a) => !!adjKey(a);

// The title and date: arranged once, the same on every page (only the top of the page is shown).
function ArrangeHeading({ code, heading, bg, fail }) {
  const start = useMemo(() => ({ title: adj0(heading.adjust.title), date: adj0(heading.adjust.date) }), [heading]);
  const [adj, setAdj] = useState(start);
  const key = (v) => ({ title: adjKey(v.title), date: adjKey(v.date) });
  const a = useAutoSave(key(adj), key(start), (v) => reportHeadingLayout(code, v), fail, 700);
  const { flush } = a;
  useEffect(() => { flushers.add(flush); return () => flushers.delete(flush); }, [flush]);
  const kinds = ["title", "date"].filter((k) => heading[k].length);
  // the band of the page with the title and date
  const ys = [...heading.frames.flatMap((f) => [f.y, f.y + f.h]), ...kinds.flatMap((k) => heading[k].flatMap((v) => v.lines.flatMap((l) => [l.base - v.size, l.base + v.size * 0.4])))];
  const near = Math.min(...ys) - 8;
  const top = near < 40 ? 0 : near, bottom = Math.min(heading.h, Math.max(...ys) + 8); // near the top: from the page's top
  const scale = Math.min(640 / heading.w, 3);
  return (
    <section className="rp-arr-jm">
      <div className="rp-jm-head">
        <div><b>Title and date</b><span className="rp-jt">the same on every page</span></div>
        <SaveState a={a} idle=" " />
      </div>
      <div className="rp-arr-scroll">
        <div className={`rp-arr-stage${bg ? " has-design" : ""}`} style={{ width: heading.w * scale, height: (bottom - top) * scale, ...designStyle(bg, scale, 0, top) }}>
          <TextLayer w={heading.w} h={bottom - top} oy={top} scale={scale} frames={bg ? [] : heading.frames} plain={!!bg}
            items={kinds.flatMap((k) => heading[k].map((v, i) => ({ k, i, v })))} adj={adj} onAdj={(k, v) => setAdj((x) => ({ ...x, [k]: v }))} />
        </div>
      </div>
      <TextTools kinds={kinds} adj={adj} onAdj={(k, v) => setAdj((x) => ({ ...x, [k]: v }))} />
    </section>
  );
}

function ArrangeJamaat({ j, texts, page, place, bg, code, fail }) {
  const start = useMemo(() => j.chosen.map((i, k) => ({ i, crop: crop0(j.crops && j.crops[k]) })).filter((x) => x.i >= 0), [j]);
  const startAdj = useMemo(() => ({ jamaat: adj0(j.adjust && j.adjust.jamaat), jamiat: adj0(j.adjust && j.adjust.jamiat), description: adj0(j.adjust && j.adjust.description), category: adj0(j.adjust && j.adjust.category) }), [j]);
  const [items, setItems] = useState(start); // [{ i: photo index, crop }] in box order
  const [adj, setAdj] = useState(startAdj);
  const keyOfAll = (list, ad) => ({
    photos: list.map((x) => ({ id: j.photos[x.i].id, crop: cropKey(x.crop) })),
    texts: { jamaat: adjKey(ad.jamaat), jamiat: adjKey(ad.jamiat), description: adjKey(ad.description), category: adjKey(ad.category) },
  });
  const a = useAutoSave(keyOfAll(items, adj), keyOfAll(start, startAdj),
    (v) => reportPick(code, j.id, v.photos.map((x) => x.id), v.photos.map((x) => x.crop), v.texts), fail, 700);
  const { flush } = a;
  useEffect(() => { flushers.add(flush); return () => flushers.delete(flush); }, [flush]);

  const boxesAll = place.photos;
  const k = Math.min(items.length, boxesAll.length); // photos that get a box; the rest are left out
  // fewer photos than boxes: the photos keep their boxes' spacing, centred on all the boxes (as in the report)
  const boxes = useMemo(() => {
    if (!k || k >= boxesAll.length) return boxesAll.slice(0, k);
    const c = (b) => [b.x + b.w / 2, b.y + b.h / 2];
    const avg = (bs, n) => bs.reduce((acc, b) => acc + c(b)[n], 0) / bs.length;
    const dx = avg(boxesAll, 0) - avg(boxesAll.slice(0, k), 0), dy = avg(boxesAll, 1) - avg(boxesAll.slice(0, k), 1);
    return boxesAll.slice(0, k).map((b) => ({ ...b, x: b.x + dx, y: b.y + dy }));
  }, [boxesAll, k]);
  const scale = Math.min(560 / place.w, 320 / place.h, 6); // px per mm

  const setCrop = (n, crop) => setItems((list) => list.map((x, m) => (m === n ? { ...x, crop } : x)));
  const swap = (n, m) => setItems((list) => { const out = [...list]; [out[n], out[m]] = [out[m], out[n]]; return out; }); // a photo keeps its crop
  // categories: a word for one box shows the category of the photo now in that box (moved with it when the photos
  // are centred); a word for all shows the categories of the chosen photos
  const cats = (texts.category || []).map((c) => {
    if (c.image == null) return c.all;
    if (c.image >= k) return null;
    const v = c.by[j.photos[items[c.image].i].category || ""];
    const dx = boxes[c.image].x - boxesAll[c.image].x, dy = boxes[c.image].y - boxesAll[c.image].y;
    return v && (dx || dy) ? { ...v, anchor: [v.anchor[0] + dx, v.anchor[1] + dy], lines: v.lines.map((l) => ({ ...l, x: l.x + dx, base: l.base + dy })) } : v;
  }).filter(Boolean);
  const shownTexts = { ...texts, category: cats };
  const kinds = ["jamaat", "jamiat", "description", "category"].filter((x) => (shownTexts[x] || []).length);
  const setText = (kind, v) => setAdj((x) => ({ ...x, [kind]: v }));

  return (
    <section className="rp-arr-jm">
      <div className="rp-jm-head">
        <div><b>{j.name}</b><span className="rp-jt">{j.jamiat}</span>{j.activity && <span className="rp-jt rp-act">· {j.activity}{j.category ? ` (${j.category})` : ""}</span>}<span className="rp-jt">· page {page}</span></div>
        <SaveState a={a} idle=" " />
      </div>
      <div className="rp-arr-scroll">
        <div className={`rp-arr-stage${bg ? " has-design" : ""}`} style={{ width: place.w * scale, height: place.h * scale, ...designStyle(bg, scale, place.x, place.y) }}>
          {boxes.map((b, n) => (
            <Frame key={`${n}-${items[n].i}`} b={b} scale={scale} photo={j.photos[items[n].i]} crop={items[n].crop} onCrop={(c) => setCrop(n, c)} n={n} />
          ))}
          {bg && (place.over || []).map((b, n) => ( // boxes of the design that lie over the photos (e.g. a category label)
            <div key={`over-${n}`} className="rp-arr-over" style={{ left: b.x * scale, top: b.y * scale, width: b.w * scale, height: b.h * scale, borderRadius: (b.r || 0) * scale, ...designStyle(bg, scale, place.x + b.x, place.y + b.y) }} />
          ))}
          <TextLayer w={place.w} h={place.h} oy={0} scale={scale} frames={bg ? [] : place.frames} plain={!!bg}
            items={kinds.flatMap((kd) => shownTexts[kd].map((v, i) => ({ k: kd, i, v })))} adj={adj} onAdj={setText} />
        </div>
      </div>
      <div className="rp-arr-tools">
        {boxes.map((b, n) => {
          const c = items[n].crop;
          const changed = c.x !== 0.5 || c.y !== 0.5 || c.zoom !== 1;
          return (
            <div key={n} className="rp-arr-tool">
              <span className="rp-arr-num">{n + 1}</span>
              {k > 1 && <button type="button" className="btn btn-ghost btn-sm" disabled={n === 0} onClick={() => swap(n, n - 1)} title="Swap with the photo before" aria-label={`Swap photo ${n + 1} with the photo before`}>◀</button>}
              <label className="rp-arr-zoom"><span>Zoom</span>
                <input type="range" min={1} max={ZOOM_MAX} step={0.05} value={c.zoom} onChange={(e) => setCrop(n, { ...c, zoom: Number(e.target.value) })} aria-label={`Zoom photo ${n + 1}`} />
              </label>
              {k > 1 && <button type="button" className="btn btn-ghost btn-sm" disabled={n >= k - 1} onClick={() => swap(n, n + 1)} title="Swap with the photo after" aria-label={`Swap photo ${n + 1} with the photo after`}>▶</button>}
              <button type="button" className="linklike" disabled={!changed} onClick={() => setCrop(n, { x: 0.5, y: 0.5, zoom: 1 })}>Centre</button>
            </div>
          );
        })}
      </div>
      <TextTools kinds={kinds} adj={adj} onAdj={setText} />
      {items.length > k && (
        <div className="rp-arr-extra">
          <span className="field-hint">Left out (the format has {plural(boxesAll.length, "box", "boxes")} here):</span>
          {items.slice(k).map((x, m) => (
            <button key={x.i} type="button" className="rp-arr-thumb" title="Put this photo in the last box" onClick={() => swap(k - 1, k + m)}>
              <img src={j.photos[x.i].thumb || j.photos[x.i].url} alt={j.photos[x.i].name} />
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

// Size sliders + Reset for each text (moving is by dragging the text, or the arrow keys on it).
function TextTools({ kinds, adj, onAdj }) {
  if (!kinds.length) return null;
  return (
    <div className="rp-arr-tools">
      {kinds.map((kd) => (
        <div key={kd} className="rp-arr-tool">
          <span className="rp-arr-tlabel">{TEXT_LABEL[kd]}</span>
          <label className="rp-arr-zoom"><span>Size</span>
            <input type="range" min={0.5} max={2} step={0.05} value={adj[kd].scale} onChange={(e) => onAdj(kd, { ...adj[kd], scale: Number(e.target.value) })} aria-label={`${TEXT_LABEL[kd]} size`} />
          </label>
          <button type="button" className="linklike" disabled={!moved(adj[kd])} onClick={() => onAdj(kd, ADJ0)}>Reset</button>
        </div>
      ))}
    </div>
  );
}

const FONT = { kanz: "\"Al-Kanz\", \"Noto Naskh Arabic\", serif", helv: "Helvetica, Arial, sans-serif", helvb: "Helvetica, Arial, sans-serif" };
const light = (hex) => { const n = parseInt(hex.slice(1), 16); return (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) > 150; };

// The texts over the place (SVG): each drawn where the report puts it, moved (dx, dy mm) and resized (scale)
// around its anchor — the same sums as the report. Over the format's design (plain) they look as they will print;
// without it the boxes around texts are shown dashed and the texts get an outline so they can be read.
function TextLayer({ w, h, oy, scale, frames, items, adj, onAdj, plain }) {
  const drag = useRef(null);
  const down = (e, kd) => {
    e.preventDefault(); e.stopPropagation();
    e.currentTarget.focus();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { kd, x: e.clientX, y: e.clientY, a: adj[kd] };
  };
  const move = (e) => {
    const d = drag.current;
    if (d) onAdj(d.kd, { ...d.a, dx: d.a.dx + (e.clientX - d.x) / scale, dy: d.a.dy + (e.clientY - d.y) / scale });
  };
  const up = () => { drag.current = null; };
  const key = (e, kd) => {
    const step = e.shiftKey ? 2 : 0.5; // mm
    const dx = { ArrowLeft: -step, ArrowRight: step }[e.key] || 0, dy = { ArrowUp: -step, ArrowDown: step }[e.key] || 0;
    if (!dx && !dy) return;
    e.preventDefault();
    onAdj(kd, { ...adj[kd], dx: adj[kd].dx + dx, dy: adj[kd].dy + dy });
  };
  const s = scale;
  return (
    <svg className="rp-arr-svg" width={w * s} height={h * s} viewBox={`0 ${oy * s} ${w * s} ${h * s}`}>
      {frames.map((f, i) => <rect key={i} x={f.x * s} y={f.y * s} width={f.w * s} height={f.h * s} rx={4} className="rp-arr-tframe" />)}
      {items.map(({ k: kd, i, v }) => {
        const a = adj[kd];
        const [ax, ay] = v.anchor;
        const ys = v.lines.map((l) => l.base);
        const box = { x: Math.min(...v.lines.map((l) => l.x)), y: Math.min(...ys) - v.size * 0.95, w: Math.max(...v.lines.map((l) => l.x + l.w)) - Math.min(...v.lines.map((l) => l.x)), h: Math.max(...ys) - Math.min(...ys) + v.size * 1.3 };
        const outline = light(v.color) ? "rgba(0,0,0,.55)" : "rgba(255,255,255,.8)";
        return (
          <g key={`${kd}-${i}`} className="rp-arr-text" tabIndex={0} role="img" aria-label={`${TEXT_LABEL[kd]}: drag it, or use the arrow keys, to move it`}
            transform={`translate(${a.dx * s} ${a.dy * s}) translate(${ax * s} ${ay * s}) scale(${a.scale}) translate(${-ax * s} ${-ay * s})`}
            onPointerDown={(e) => down(e, kd)} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onKeyDown={(e) => key(e, kd)}>
            <rect x={box.x * s} y={box.y * s} width={Math.max(box.w, 4) * s} height={box.h * s} className="rp-arr-hit" />
            {v.lines.map((l, n) => (
              <text key={n} x={(l.x + l.w / 2) * s} y={l.base * s} fontSize={v.size * s} fontFamily={FONT[v.font]} fontWeight={v.font === "helvb" ? 700 : 400}
                textAnchor="middle" direction={v.rtl ? "rtl" : "ltr"} textLength={Math.max(l.w, 0.1) * s} lengthAdjust="spacingAndGlyphs"
                fill={v.color} {...(plain ? {} : { stroke: outline, strokeWidth: Math.max(1, v.size * s * 0.06), paintOrder: "stroke" })}>{l.t}</text>
            ))}
          </g>
        );
      })}
    </svg>
  );
}

// One box: the photo covers it (zoom 1 = just covers); drag (or the arrow keys) to move it.
function Frame({ b, scale, photo, crop, onCrop, n }) {
  const [nat, setNat] = useState(null);
  const drag = useRef(null);
  const bw = b.w * scale, bh = b.h * scale;
  // the same sums as the report (coverPlace on the server), in px from the box's top-left
  let at = null;
  if (nat) {
    const r = Math.max(bw / nat.w, bh / nat.h) * crop.zoom;
    const w = nat.w * r, h = nat.h * r;
    at = { left: Math.min(0, Math.max(bw - w, bw / 2 - crop.x * w)), top: Math.min(0, Math.max(bh - h, bh / 2 - crop.y * h)), w, h };
  }
  const fromPlace = (left, top, w, h) => {
    const l = Math.min(0, Math.max(bw - w, left)), t = Math.min(0, Math.max(bh - h, top));
    return { x: Math.min(1, Math.max(0, (bw / 2 - l) / w)), y: Math.min(1, Math.max(0, (bh / 2 - t) / h)), zoom: crop.zoom };
  };
  const down = (e) => {
    if (!at) return;
    e.preventDefault();
    e.currentTarget.focus();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, at };
  };
  const move = (e) => {
    const d = drag.current;
    if (d) onCrop(fromPlace(d.at.left + e.clientX - d.x, d.at.top + e.clientY - d.y, d.at.w, d.at.h));
  };
  const up = () => { drag.current = null; };
  const key = (e) => {
    if (!at) return;
    const step = e.shiftKey ? 20 : 5;
    const dx = { ArrowLeft: -step, ArrowRight: step }[e.key] || 0, dy = { ArrowUp: -step, ArrowDown: step }[e.key] || 0;
    if (!dx && !dy) return;
    e.preventDefault();
    onCrop(fromPlace(at.left + dx, at.top + dy, at.w, at.h));
  };
  return (
    <div className="rp-arr-frame" style={{ left: b.x * scale, top: b.y * scale, width: bw, height: bh, ...(b.r ? { borderRadius: b.r * scale } : {}) }} tabIndex={0} role="img"
      aria-label={`Photo ${n + 1} (${photo.name}): drag it, or use the arrow keys, to choose the part that shows`}
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onKeyDown={key}>
      <img src={photo.view || photo.url} alt="" draggable={false} onLoad={(e) => setNat({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
        style={at ? { left: at.left, top: at.top, width: at.w, height: at.h } : { opacity: 0 }} />
      <span className="rp-ph-n">{n + 1}</span>
    </div>
  );
}

const missingWords = (f) => (!f.has ? [] : [!f.has.title && "Title", !f.has.date && "Date", !f.has.description && "Description"].filter(Boolean));
const fmtAt = (d) => new Date(d).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });

// ---------- Choose photos ----------
// Everything here saves by itself: a moment after typing stops, when leaving the box, and when a photo is
// clicked. "Saving…" / "Saved" / "Not saved" next to each part says where it is.
const PAGE = 30;
const unsaved = new Set(); // parts still saving (a warning if the page is closed meanwhile)
const keyOf = (v) => JSON.stringify(v);

function useAutoSave(value, initial, save, fail, delay = 900) {
  const [state, setState] = useState({ s: "saved", error: "" }); // saved | waiting | saving | error
  const savedKey = useRef(keyOf(initial));
  const latest = useRef(value);
  latest.current = value;
  const saveRef = useRef(save);
  saveRef.current = save;
  const failRef = useRef(fail);
  failRef.current = fail;
  const chain = useRef(Promise.resolve());
  const timer = useRef(null);
  const id = useRef({});

  const run = useCallback(() => {
    clearTimeout(timer.current);
    chain.current = chain.current.then(async () => {
      const v = latest.current;
      const k = keyOf(v);
      if (k === savedKey.current) { setState({ s: "saved", error: "" }); return; }
      setState({ s: "saving", error: "" });
      try {
        await saveRef.current(v);
        savedKey.current = k;
        setState({ s: keyOf(latest.current) === k ? "saved" : "waiting", error: "" });
      } catch (e) {
        if (e instanceof AuthError) failRef.current(e);
        setState({ s: "error", error: e.message });
      }
    });
    return chain.current;
  }, []);

  const k = keyOf(value);
  useEffect(() => {
    if (k === savedKey.current) { setState((st) => (st.s === "waiting" ? { s: "saved", error: "" } : st)); return undefined; }
    setState({ s: "waiting", error: "" });
    timer.current = setTimeout(run, delay);
    return () => clearTimeout(timer.current);
  }, [k, run, delay]);
  // leaving (another form chosen): what was typed is still saved
  useEffect(() => () => { if (keyOf(latest.current) !== savedKey.current) run(); }, [run]);
  useEffect(() => {
    const me = id.current;
    if (state.s === "waiting" || state.s === "saving") unsaved.add(me); else unsaved.delete(me);
    return () => unsaved.delete(me);
  }, [state.s]);

  // after the page is reloaded from the server: this is what is saved now
  const reset = useCallback((v) => { savedKey.current = keyOf(v); }, []);
  return { state: state.s, error: state.error, flush: run, reset };
}

function SaveState({ a, idle }) {
  if (a.state === "error") return <span className="rp-save is-err" role="alert">Not saved: {a.error} <button type="button" className="linklike" onClick={a.flush}>Try again</button></span>;
  if (a.state === "waiting" || a.state === "saving") return <span className="rp-save" aria-live="polite">Saving…</span>;
  return <span className="rp-save is-ok" aria-live="polite">{idle || "Saved"}</span>;
}

// A box for report text with its language: Lisan ud Dawat (typed in the Al-Kanz font, right to left) or English.
function LangText({ label, value, lang, onText, onLang, onBlur, multiline, max, aria }) {
  const lud = lang !== "en";
  const props = {
    className: `input${lud ? " kanz-input" : ""}`, dir: lud ? "rtl" : "ltr", lang: lud ? "ar" : "en", maxLength: max,
    value, onChange: (e) => onText(e.target.value), onBlur, "aria-label": aria,
  };
  return (
    <div className="field rp-lt">
      <div className="rp-lt-head">
        <span className="field-label">{label}</span>
        <select className="input rp-lang" value={lud ? "lud" : "en"} onChange={(e) => onLang(e.target.value)} aria-label={`${aria}: language`}>
          <option value="lud">Lisan ud Dawat</option>
          <option value="en">English</option>
        </select>
      </div>
      {multiline ? <textarea rows={3} {...props} /> : <input {...props} />}
    </div>
  );
}

function ChoosePhotos({ forms, fail, setMsg, onCount }) {
  const [code, setCode] = useState(forms.length === 1 ? forms[0].code : "");
  const [data, setData] = useState(null);
  const [jamiat, setJamiat] = useState("");
  const [q, setQ] = useState("");
  const [show, setShow] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const failRef = useRef(fail);
  failRef.current = fail;

  const load = useCallback((c) => reportPhotos(c).then((r) => setData(r)).catch((e) => failRef.current(e)), []);
  useEffect(() => { setData(null); setLimit(PAGE); if (code) load(code); }, [code, load]);
  // one Jamaat changed here (photo added / deleted): only its card is redrawn
  const patch = useCallback((id, fn) => setData((d) => (d ? { ...d, jamaats: d.jamaats.map((x) => (x.id === id ? fn(x) : x)) } : d)), []);
  useEffect(() => {
    const warn = (e) => { if (unsaved.size) { e.preventDefault(); e.returnValue = ""; } };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);

  const jamiats = useMemo(() => (data ? [...new Set(data.jamaats.map((j) => j.jamiat))] : []), [data]);
  const shown = useMemo(() => (!data ? [] : data.jamaats.filter((j) =>
    (!jamiat || j.jamiat === jamiat) && (!q || lower(j.name).includes(lower(q)) || lower(j.activity || "").includes(lower(q)))
    && (!show || (show === "chosen" ? j.picked : !j.picked)))), [data, jamiat, q, show]);

  if (!forms.length) return <div className="panel em-loading">No form with a photo question has been published yet.</div>;
  const per = data ? data.form.photosPerJamaat : 0;
  const limits = data ? { mb: data.maxPhotoMb || 10, ext: data.photoExt || [] } : null;
  return (
    <>
      <section className="panel rp-choose-head">
        <label className="field rp-field"><span className="field-label">Form</span>
          <select className="input" value={code} onChange={(e) => setCode(e.target.value)}>
            <option value="">Choose a form…</option>
            {forms.map((f) => <option key={f.code} value={f.code}>{formLabel(f)}</option>)}
          </select>
        </label>
        {data && <PhotoCount key={`${code}-${per}`} code={code} per={per} fail={fail} onSaved={async () => { await load(code); onCount(); }} />}
      </section>
      {code && !data && <div className="panel em-loading">Loading photos…</div>}
      {data && <ReportHeading key={code} code={code} form={data.form} fail={fail} />}
      {data && (
        <>
          <p className="rp-meta">
            {plural(data.filledJamaats != null ? data.filledJamaats : data.jamaats.length, "Jamaat")} filled the form{data.jamaats.some((j) => j.activity) ? ` · ${plural(data.jamaats.filter((j) => j.activity).length, "activity", "activities")}` : ""} · {data.jamaats.filter((j) => j.picked).length} chosen by Media{data.notFilled != null ? ` · ${plural(data.notFilled, "Jamaat")} not filled` : ""}
          </p>
          {data.jamaats.length > 0 && (
            <div className="rp-filters">
              <select className="input" value={jamiat} onChange={(e) => { setJamiat(e.target.value); setLimit(PAGE); }} aria-label="Jamiat">
                <option value="">All Jamiats</option>
                {jamiats.map((j) => <option key={j} value={j}>{j}</option>)}
              </select>
              <input className="input" value={q} onChange={(e) => { setQ(e.target.value); setLimit(PAGE); }} placeholder="Search Jamaat or activity" aria-label="Search Jamaat or activity" />
              <select className="input" value={show} onChange={(e) => { setShow(e.target.value); setLimit(PAGE); }} aria-label="Show">
                <option value="">All</option>
                <option value="todo">Not chosen yet</option>
                <option value="chosen">Chosen</option>
              </select>
            </div>
          )}
          {!data.jamaats.length && <div className="panel em-loading">No Jamaat has filled this form yet.</div>}
          {shown.slice(0, limit).map((j) => <JamaatPhotos key={j.id} j={j} code={code} per={per} limits={limits} fail={fail} setMsg={setMsg} patch={patch} />)}
          {data.jamaats.length > 0 && !shown.length && <div className="panel em-loading">No Jamaat matches.</div>}
          {shown.length > limit && <button type="button" className="btn btn-ghost rp-more" onClick={() => setLimit(limit + PAGE)}>Show more ({shown.length - limit} more)</button>}
        </>
      )}
    </>
  );
}

// Photos per Jamaat (saved by itself; the photos are then loaded again).
function PhotoCount({ code, per, fail, onSaved }) {
  const [count, setCount] = useState(String(per));
  const a = useAutoSave(count, String(per), async (c) => {
    const n = Number(c);
    if (!c || !Number.isInteger(n) || n < 1 || n > 10) throw new Error("Type how many photos each Jamaat gets (1 to 10).");
    await reportSetCount(code, n);
    await onSaved();
  }, fail);
  return (
    <div className="rp-count">
      <label className="field rp-count-field"><span className="field-label">Photos per Jamaat</span>
        <input className="input" type="number" min={1} max={10} step={1} inputMode="numeric" value={count} onBlur={a.flush}
          onChange={(e) => setCount(e.target.value.replace(/[^0-9]/g, "").slice(0, 2))} />
      </label>
      <SaveState a={a} />
    </div>
  );
}

// The report's title and date: printed at the top of every page where the format has "Title" / "Date".
function ReportHeading({ code, form, fail }) {
  const first = { title: form.reportTitle || "", date: form.reportDate || "", titleLang: form.titleLang || "lud", dateLang: form.dateLang || "lud" };
  const [h, setH] = useState(first);
  const a = useAutoSave(h, first, (v) => reportHeading(code, v), fail);
  const set = (k, v) => setH((x) => ({ ...x, [k]: v }));
  return (
    <section className="panel rp-heading">
      <div className="rp-lt-head"><h2>Report title and date</h2><SaveState a={a} /></div>
      <p className="field-hint">Printed at the top of every page (where the format has the words Title and Date).</p>
      <div className="rp-heading-row">
        <LangText label="Title" aria="Report title" max={150} value={h.title} lang={h.titleLang} onText={(v) => set("title", v)} onLang={(v) => set("titleLang", v)} onBlur={a.flush} />
        <LangText label="Date" aria="Report date" max={80} value={h.date} lang={h.dateLang} onText={(v) => set("date", v)} onLang={(v) => set("dateLang", v)} onBlur={a.flush} />
      </div>
    </section>
  );
}

// A Jamaat's description: printed in its "Description" box in the report.
// An activity's place: empty = the activity's own description, its variables filled from the answers (shown here).
function JamaatDescription({ j, code, fail }) {
  const first = { text: j.description || "", lang: j.descriptionLang || "lud" };
  const [d, setD] = useState(first);
  const a = useAutoSave(d, first, (v) => reportDescription(code, j.id, v.text, v.lang), fail, 1200);
  const auto = j.autoDescription || "";
  return (
    <div className="rp-desc">
      <LangText label={auto ? "Description (empty = the activity's description)" : "Description"} aria={`Description for ${j.name}${j.activity ? ` · ${j.activity}` : ""}`} multiline max={1000} value={d.text} lang={d.lang}
        onText={(v) => setD((x) => ({ ...x, text: v }))} onLang={(v) => setD((x) => ({ ...x, lang: v }))} onBlur={a.flush} />
      {auto && !d.text.trim() && <p className="rp-auto-desc" dir="auto"><span className="field-hint">In the report: </span>{auto}</p>}
      {auto && d.text.trim() && <p className="field-hint">Your text is used instead of the activity's description (“{auto.length > 80 ? `${auto.slice(0, 80)}…` : auto}”). Empty the box to use it again.</p>}
      <div className="rp-desc-foot">
        <span className="field-hint">{d.text.length ? `${d.text.length} / 1000` : auto ? "The activity's description" : "No description"}</span>
        <SaveState a={a} idle={d.text.trim() ? "Saved" : " "} />
      </div>
    </div>
  );
}

function JamaatPhotos({ j, code, per, limits, fail, setMsg, patch }) {
  const start = useMemo(() => j.chosen.filter((i) => i >= 0).slice(0, per), [j, per]);
  const [sel, setSel] = useState(start);
  const [picked, setPicked] = useState(j.picked);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(""); // "" | "first" | "add" | "del"
  const [upMsg, setUpMsg] = useState("");
  const ids = (list) => list.map((i) => j.photos[i] && j.photos[i].id).filter(Boolean);
  // the choice saves itself shortly after a photo is clicked (a few clicks in a row = one save)
  const a = useAutoSave(ids(sel), ids(start), async (v) => { await reportPick(code, j.id, v); setPicked(true); }, fail, 600);
  const { reset } = a;
  useEffect(() => { reset(ids(start)); setSel(start); setPicked(j.picked); setNote(""); }, [start]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = (i) => {
    setNote("");
    if (sel.includes(i)) setSel(sel.filter((x) => x !== i));
    else if (sel.length >= per) setNote(`Only ${plural(per, "photo")} per Jamaat. Untick one first.`);
    else setSel([...sel, i]);
  };
  const firstPhotos = async () => {
    setBusy("first");
    try {
      await a.flush();
      await reportPick(code, j.id, null);
      patch(j.id, (x) => ({ ...x, picked: false, pickedBy: "", chosen: x.photos.slice(0, per).map((_, i) => i) }));
    } catch (e) { fail(e); } finally { setBusy(""); }
  };
  const download = async (p) => { try { await reportPhotoFile(p.id); } catch (e) { fail(e); } };

  const add = async (files) => {
    const list = [...files];
    if (!list.length) return;
    setBusy("add");
    await a.flush();
    let done = 0;
    const errors = [];
    for (const [k, file] of list.entries()) {
      setUpMsg(list.length > 1 ? `Uploading ${k + 1} of ${list.length}…` : "Uploading…");
      try {
        if (file.size > limits.mb * 1048576) throw new Error(`too large (largest ${limits.mb} MB)`);
        const r = await reportPhotoAdd(code, j.id, file);
        done++;
        patch(j.id, (x) => ({ ...x, photos: [...x.photos, r.photo] }));
      } catch (e) {
        if (e instanceof AuthError) { fail(e); break; }
        errors.push(`${file.name}: ${e.message}`);
      }
    }
    setUpMsg("");
    setBusy("");
    if (errors.length) setMsg({ type: "error", text: `${done ? `${plural(done, "photo")} added. ` : ""}Not added: ${errors.join(" · ")}` });
    else setMsg({ type: "ok", text: `${plural(done, "photo")} added to ${j.name}. Click ${done === 1 ? "it" : "them"} to put ${done === 1 ? "it" : "them"} in the report.` });
  };
  const del = async (p, i) => {
    const ok = await confirmDialog({
      title: "Delete this photo?",
      message: p.added ? "It is removed from Choose photos and from the reports." : "It is removed from Choose photos and from the reports. The Jamaat's form response still has it.",
      confirmText: "Delete", tone: "danger",
    });
    if (!ok) return;
    setBusy("del");
    try {
      await a.flush();
      await reportPhotoDelete(code, p.id);
      patch(j.id, (x) => {
        const photos = x.photos.filter((_, k) => k !== i);
        const chosen = picked ? sel.filter((c) => c !== i).map((c) => (c > i ? c - 1 : c)) : photos.slice(0, per).map((_, k) => k);
        return { ...x, photos, chosen, picked };
      });
    } catch (e) { fail(e); } finally { setBusy(""); }
  };

  return (
    <section className="panel rp-jm">
      <div className="rp-jm-head">
        <div><b>{j.name}</b> <span className="rp-jt">{j.jamiat}</span>{j.activity && <span className="rp-jt rp-act">· {j.activity}{j.category ? ` (${j.category})` : ""}</span>}</div>
        {picked
          ? <span className="pill good">Chosen{j.pickedBy && j.picked ? ` by ${j.pickedBy}` : ""}</span>
          : <span className="pill na">Not chosen — first {plural(Math.min(per, j.photos.length), "photo")} used</span>}
      </div>
      <div className="rp-grid">
        {j.photos.map((p, i) => {
          const n = sel.indexOf(i);
          return (
            <div key={p.id} className={`rp-ph${n >= 0 ? " is-on" : ""}`}>
              <button type="button" className="rp-ph-pick" onClick={() => toggle(i)} aria-pressed={n >= 0} disabled={!!busy}
                aria-label={`${n >= 0 ? "Remove" : "Use"} photo ${i + 1} (${p.name})`} title={`${p.field}${p.category ? ` · ${p.category}` : ""} · ${p.name}`}>
                <img src={p.thumb} alt="" loading="lazy" />
                {n >= 0 && <span className="rp-ph-n">{n + 1}</span>}
                {p.added && <span className="rp-ph-tag">Added</span>}
              </button>
              <div className="rp-ph-links">
                <a href={p.url} target="_blank" rel="noopener noreferrer">View</a>
                <button type="button" className="linklike" onClick={() => download(p)}>Download</button>
                <button type="button" className="linklike rp-ph-del" disabled={!!busy} onClick={() => del(p, i)} aria-label={`Delete photo ${i + 1} (${p.name})`}>Delete</button>
              </div>
            </div>
          );
        })}
      </div>
      {note && <p className="rp-note" role="status">{note}</p>}
      <div className="rp-jm-foot">
        <span className="field-hint">{sel.length ? `${plural(sel.length, "photo")} chosen (in this order)` : "No photo chosen: this Jamaat is left out of the report"}</span>
        {upMsg ? <span className="rp-save">{upMsg}</span> : <SaveState a={a} idle={picked ? "Saved" : " "} />}
        {picked && <button type="button" className="btn btn-ghost" disabled={!!busy} onClick={firstPhotos}>Use first photos</button>}
        <label className={`btn btn-ghost rp-add-ph${busy ? " is-disabled" : ""}`}>{busy === "add" ? "Adding…" : "Add photos"}
          <input type="file" multiple hidden disabled={!!busy} accept={limits && limits.ext.length ? limits.ext.map((e) => `.${e}`).join(",") : "image/*"}
            onChange={(e) => { const f = e.target.files; add(f).finally(() => { e.target.value = ""; }); }} />
        </label>
      </div>
      <JamaatDescription j={j} code={code} fail={fail} />
    </section>
  );
}

// ---------- Report settings (Super Admin, Media) ----------
// The page's typing boxes use the report's font too ("Al-Kanz" in styles.css = /api/reports/font): after a change
// the new font is loaded again here, so they show it at once.
function reloadReportFont() {
  if (typeof FontFace === "undefined" || !document.fonts) return;
  const f = new FontFace("Al-Kanz", `url(/api/reports/font?v=${Date.now()})`);
  f.load().then(() => {
    for (const old of [...document.fonts]) if (old.family.replace(/"/g, "") === "Al-Kanz" && old !== f) document.fonts.delete(old);
    document.fonts.add(f);
  }).catch(() => { /* kept as it was */ });
}

const SAMPLE_LUD = "بسم الله الرحمن الرحيم";

function ReportSettings({ fail, setMsg }) {
  const [s, setS] = useState(null);
  const [jm, setJm] = useState("");
  const [ds, setDs] = useState("");
  const [busy, setBusy] = useState(""); // "" | "save" | "font" | "reset"
  const [progress, setProgress] = useState(null);
  const failRef = useRef(fail);
  failRef.current = fail;
  const show = (r) => { setS(r); setJm(r.jamaatSize == null ? "" : String(r.jamaatSize)); setDs(r.descriptionSize == null ? "" : String(r.descriptionSize)); };
  useEffect(() => { reportSettings().then(show).catch((e) => failRef.current(e)); }, []);
  if (!s) return <div className="panel em-loading">Loading…</div>;

  const dirty = jm !== (s.jamaatSize == null ? "" : String(s.jamaatSize)) || ds !== (s.descriptionSize == null ? "" : String(s.descriptionSize));
  const run = async (what, fn) => { setBusy(what); try { await fn(); } catch (e) { fail(e); } finally { setBusy(""); setProgress(null); } };
  const saveSizes = () => run("save", async () => {
    show(await reportSettingsSave({ jamaatSize: jm.trim() === "" ? null : jm, descriptionSize: ds.trim() === "" ? null : ds }));
    setMsg({ type: "ok", text: "Letter sizes saved. Reports made from now on use them." });
  });
  const upload = (file) => run("font", async () => {
    if (!file) return;
    if (file.size > s.maxFontMb * 1048576) throw new Error(`The font file is too large (largest ${s.maxFontMb} MB).`);
    setProgress(0);
    const r = await reportFontUpload(file, setProgress);
    show(r);
    reloadReportFont();
    setMsg({ type: "ok", text: `Font “${r.font.name}” is now used for Lisan ud Dawat in the reports. Check a report with Sample PDF (Formats).` });
  });
  const reset = async () => {
    if (!(await confirmDialog({ title: `Use the built-in font again?`, message: `Reports go back to ${s.font.custom ? "the built-in font" : s.font.name}. The uploaded font “${s.font.name}” is removed (upload it again to use it).`, confirmText: "Use built-in font" }))) return;
    run("reset", async () => { const r = await reportFontReset(); show(r); reloadReportFont(); setMsg({ type: "ok", text: `Reports use the built-in font (${r.font.name}) again.` }); });
  };
  const sizeBox = (label, value, set, hint) => (
    <label className="field rp-mm"><span className="field-label">{label}</span>
      <input className="input" type="number" min={s.sizeMin} max={s.sizeMax} step="0.5" inputMode="decimal" value={value} placeholder="As in the format"
        disabled={!!busy} onChange={(e) => set(e.target.value)} />
      <span className="field-hint">{hint}</span>
    </label>
  );

  return (
    <>
      <section className="panel rp-add">
        <h2>Lisan ud Dawat font</h2>
        <p className="field-hint">The font used for everything written in Lisan ud Dawat in the reports: Jamaat and Jamiat names, categories, title, date and descriptions. Media's typing boxes on Choose photos use it too, so text looks as it will print. English is written in Helvetica.</p>
        <div className="rp-font-now">
          <div>
            <b>{s.font.name}</b> {s.font.custom ? <span className="pill good">Uploaded</span> : <span className="pill na">Built-in</span>}
            {s.font.custom && <div className="field-hint">{s.font.fileName || "Font file"} ({sizeText(s.font.size)}){s.font.at ? ` · ${fmtAt(s.font.at)}` : ""}{s.font.by ? ` · by ${s.font.by}` : ""}</div>}
          </div>
          <div className="kanz-sample" dir="rtl" lang="ar">{SAMPLE_LUD}</div>
        </div>
        <div className="rp-fmt-actions">
          <label className={`btn btn-primary${busy ? " is-disabled" : ""}`}>
            {busy === "font" ? (progress !== null && progress < 1 ? `Uploading ${Math.round(progress * 100)}%` : "Checking the font…") : s.font.custom ? "Upload another font" : "Upload a font"}
            <input type="file" accept=".ttf,.otf,font/ttf,font/otf" hidden disabled={!!busy} onChange={(e) => { const f = e.target.files[0]; e.target.value = ""; upload(f); }} />
          </label>
          {s.font.custom && <button type="button" className="btn btn-ghost" disabled={!!busy} onClick={reset}>{busy === "reset" ? "Changing…" : "Use built-in font (Al-Kanz)"}</button>}
        </div>
        <p className="field-hint">A .ttf or .otf file with the Lisan ud Dawat letters, up to {s.maxFontMb} MB. Text already typed for the old font may need typing again if the new font doesn't have the same letters (the report then shows the English name instead).</p>
      </section>

      <section className="panel rp-add">
        <h2>Letter sizes</h2>
        <p className="field-hint">In points (pt), from {s.sizeMin} to {s.sizeMax}. Empty = the size of the word in the format PDF. A name or description too long for its place is still made smaller to fit.</p>
        <div className="rp-fmt-edit">
          {sizeBox("Jamaat name size (pt)", jm, setJm, "The Jamaat's name.")}
          {sizeBox("Description size (pt)", ds, setDs, "Each Jamaat's description.")}
          <button type="button" className="btn btn-primary rp-go" disabled={!dirty || !!busy} onClick={saveSizes}>{busy === "save" ? "Saving…" : "Save"}</button>
        </div>
        {s.updatedBy && <p className="field-hint">Last changed {s.updatedAt ? fmtAt(s.updatedAt) : ""} by {s.updatedBy}.</p>}
      </section>

      <CategoryNames fail={fail} setMsg={setMsg} />
    </>
  );
}

// The activity categories' names in Lisan ud Dawat: printed where a format has the word Category.
function CategoryNames({ fail, setMsg }) {
  const [list, setList] = useState(null); // as saved
  const [names, setNames] = useState([]); // as typed, in the same order
  const [busy, setBusy] = useState(false);
  const failRef = useRef(fail);
  failRef.current = fail;
  const show = (r) => { setList(r.categories); setNames(r.categories.map((c) => c.nameAr)); };
  useEffect(() => { reportCategoryNames().then(show).catch((e) => failRef.current(e)); }, []);
  if (!list || !list.length) return null;

  const dirty = list.some((c, i) => names[i].trim() !== c.nameAr);
  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      show(await reportCategoryNamesSave(list.map((c, i) => ({ id: c.id, nameAr: names[i] }))));
      setMsg({ type: "ok", text: "Category names saved. Reports made from now on use them." });
    } catch (err) { fail(err); } finally { setBusy(false); }
  };
  return (
    <section className="panel rp-add">
      <h2>Category names in Lisan ud Dawat</h2>
      <p className="field-hint">Printed in the reports where the format has the word <b>Category</b>. Empty = the English name is printed. Everywhere else in the portal the categories keep their English names.</p>
      <form onSubmit={save}>
        <div className="rp-cat-names">
          {list.map((c, i) => (
            <label key={c.id} className="field"><span className="field-label">{c.name}</span>
              <input className="input kanz-input" dir="rtl" lang="ar" maxLength={60} value={names[i]} disabled={busy} aria-label={`${c.name} in Lisan ud Dawat`}
                onChange={(e) => setNames((v) => v.map((x, n) => (n === i ? e.target.value : x)))} />
            </label>
          ))}
        </div>
        <button type="submit" className="btn btn-primary" disabled={!dirty || busy}>{busy ? "Saving…" : "Save"}</button>
      </form>
    </section>
  );
}

// ---------- Formats (Super Admin, Media) ----------
function Formats({ formats, reload, maxMb, fail, setMsg }) {
  const [name, setName] = useState("");
  const [file, setFile] = useState(null);
  const [progress, setProgress] = useState(null);
  const fileRef = useRef(null);

  const add = async () => {
    if (file.size > maxMb * 1048576) return fail(new Error(`The PDF is too large (largest ${maxMb} MB).`));
    setProgress(0);
    try {
      const r = await reportFormatAdd(name.trim(), file, setProgress);
      setMsg({ type: "ok", text: `Format “${r.format.name}” added: ${r.format.summary} Check it with “Sample PDF”.` });
      setName(""); setFile(null); if (fileRef.current) fileRef.current.value = "";
      await reload();
    } catch (e) { fail(e); } finally { setProgress(null); }
  };

  return (
    <>
      <section className="panel rp-help">
        <h2>How to make a format</h2>
        <ol>
          <li>Design <b>one page</b> (Canva, Word, …): borders, background, title — everything that stays the same. It is repeated to make the report.</li>
          <li>Draw a box where each photo goes and type the word <b>Image</b> inside it.</li>
          <li>Type <b>Jamaat</b> where a Jamaat's name goes and <b>Jamiat</b> where its Jamiat's name goes (on their own, nothing else in that text). <b>{"{{Jamaat}}"}</b> also works. Words in capitals (JAMAAT) are treated as labels and stay.</li>
          <li>Each <b>Jamaat</b> word is one Jamaat on the page: 3 rows with Jamaat = 3 Jamaats a page. The Image boxes next to it are its photos.</li>
          <li>Optional: type <b>Category</b> where the category of the photos goes (the category of the activity each photo was uploaded for, e.g. Tibb). One <b>Category</b> under each Image box = each photo's own category; one for the Jamaat = the categories of all its photos (“Tibb, Riyadah”). It is printed in Lisan ud Dawat once the categories' names are typed on <b>Report settings</b>.</li>
          <li>Optional: type <b>Title</b> and <b>Date</b> where the report's title and date go (Media types them on Choose photos, in Lisan ud Dawat or English), and draw a box with the word <b>Description</b> inside it next to each Jamaat for its description (it is written inside that box, on as many lines as needed).</li>
          <li>Optional: to center the lines of a description in its box, type <b>{"{{Description centered}}"}</b> instead of Description.</li>
          <li>Optional: for a different end of the report (e.g. a closing line after the last Jamaat), add more pages to the PDF: the first page is the full one, and each page after it is the same design with fewer Jamaats (e.g. 3, 2 and 1) at the same places. The report's last page uses the one with as many Jamaats as are left.</li>
          <li>Save it as a PDF (text must stay text, not a picture) and upload it. Then check it with <b>Sample PDF</b>.</li>
        </ol>
        <p className="field-hint">Each photo fills its box, like a frame in Canva: a photo of a different shape is cut to fit (from its centre; which part shows can be changed when generating, in Arrange photos). The photo takes the shape of its box (rounded corners too) and sits inside its border, so the box's border and background stay around it. If a Jamaat has fewer photos than boxes, its photos are centred (each with its box) and the empty boxes are removed.</p>
      </section>

      <section className="panel rp-add">
        <h2>Add a format</h2>
        <div className="rp-add-row">
          <label className="field rp-field"><span className="field-label">Name</span>
            <input className="input" maxLength={120} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Monthly photo report" />
          </label>
          <label className="field rp-field"><span className="field-label">PDF (up to {maxMb} MB)</span>
            <input ref={fileRef} className="input" type="file" accept="application/pdf,.pdf" onChange={(e) => setFile(e.target.files[0] || null)} />
          </label>
          <button type="button" className="btn btn-primary rp-go" disabled={!name.trim() || !file || progress !== null} onClick={add}>
            {progress !== null ? (progress < 1 ? `Uploading ${Math.round(progress * 100)}%` : "Reading the PDF…") : "Upload"}
          </button>
        </div>
      </section>

      {!formats.length ? <div className="panel em-loading">No formats yet.</div>
        : formats.map((f) => <FormatCard key={f.id} f={f} reload={reload} maxMb={maxMb} fail={fail} setMsg={setMsg} />)}
    </>
  );
}

function FormatCard({ f, reload, maxMb, fail, setMsg }) {
  const [name, setName] = useState(f.name);
  const [w, setW] = useState(String(f.photoW || ""));
  const [h, setH] = useState(String(f.photoH || ""));
  const [busy, setBusy] = useState("");
  useEffect(() => { setName(f.name); setW(String(f.photoW || "")); setH(String(f.photoH || "")); }, [f]);
  const dirty = name.trim() !== f.name || w !== String(f.photoW || "") || h !== String(f.photoH || "");
  const run = async (what, fn) => { setBusy(what); try { await fn(); } catch (e) { fail(e); } finally { setBusy(""); } };

  const save = () => run("save", async () => {
    await reportFormatSave(f.id, { name: name.trim(), photoW: w, photoH: h });
    setMsg({ type: "ok", text: `Format “${name.trim()}” saved.` });
    await reload();
  });
  const replace = (file) => run("replace", async () => {
    if (!file) return;
    if (file.size > maxMb * 1048576) throw new Error(`The PDF is too large (largest ${maxMb} MB).`);
    const r = await reportFormatReplace(f.id, file);
    setMsg({ type: "ok", text: `New PDF for “${f.name}”: ${r.format.summary} Check it with “Sample PDF”.` });
    await reload();
  });
  const del = async () => {
    if (!(await confirmDialog({ title: "Delete this format?", message: `“${f.name}” can no longer be chosen when generating reports.`, confirmText: "Delete", tone: "danger" }))) return;
    run("delete", async () => { await reportFormatDelete(f.id); setMsg({ type: "ok", text: `Format “${f.name}” deleted.` }); await reload(); });
  };

  return (
    <section className="panel rp-fmt">
      <div className="rp-fmt-head">
        <div>
          <b className="rp-fmt-name">{f.name}</b>
          <div className="rp-fmt-sum">{f.summary}</div>
          <div className="field-hint">Page {f.page.w} × {f.page.h} mm · {f.fileName || "PDF"} ({sizeText(f.size)}) · changed by {f.updatedBy || "—"}</div>
        </div>
      </div>
      <div className="rp-fmt-edit">
        <label className="field rp-field"><span className="field-label">Name</span>
          <input className="input" maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        {f.boxless > 0 && <>
          <label className="field rp-mm"><span className="field-label">Photo width (mm)</span>
            <input className="input" type="number" min={5} max={600} step="0.5" value={w} onChange={(e) => setW(e.target.value)} />
          </label>
          <label className="field rp-mm"><span className="field-label">Photo height (mm)</span>
            <input className="input" type="number" min={5} max={600} step="0.5" value={h} onChange={(e) => setH(e.target.value)} />
          </label>
        </>}
        <button type="button" className="btn btn-primary rp-go" disabled={!dirty || !!busy || !name.trim()} onClick={save}>{busy === "save" ? "Saving…" : "Save"}</button>
      </div>
      <p className="field-hint">Each photo fills its Image box (like a frame in Canva): a photo of a different shape is cut to the box from its centre. Which part shows can be changed when generating (Arrange photos).
        {f.boxless > 0 && ` ${f.boxless === f.photos * f.slots ? "The word Image has" : `${plural(f.boxless, "Image word")} ${f.boxless === 1 ? "has" : "have"}`} no box drawn around it, so the photo there is the size above, centred on the word.`}</p>
      <div className="rp-fmt-actions">
        <button type="button" className="btn btn-ghost" disabled={!!busy} onClick={() => run("sample", () => reportFormatSample(f.id, w, h))}>{busy === "sample" ? "Making…" : "Sample PDF"}</button>
        <button type="button" className="btn btn-ghost" disabled={!!busy} onClick={() => run("file", () => reportFormatFile(f.id))}>Download PDF</button>
        <label className={`btn btn-ghost${busy ? " is-disabled" : ""}`}>{busy === "replace" ? "Reading the PDF…" : "Replace PDF"}
          <input type="file" accept="application/pdf,.pdf" hidden disabled={!!busy} onChange={(e) => { const file = e.target.files[0]; e.target.value = ""; replace(file); }} />
        </label>
        <button type="button" className="btn btn-ghost rp-del" disabled={!!busy} onClick={del}>Delete</button>
      </div>
    </section>
  );
}
