import { useEffect, useMemo, useRef, useState } from "react";
import { getCountries, getCountryCallingCode, parsePhoneNumberFromString } from "libphonenumber-js/min";
import MultiSelect from "./MultiSelect";
import { CloseIcon, UploadIcon } from "./Icons";

// A form as the person filling it sees it (also the Super Admin's preview).
//   form: { title, description, topImage, fields: [{ key, type, label, help, placeholder, required, options, min, max, maxFiles, minFiles, accept, maxMb, showIf? }] }
//   showIf: { field: <earlier key>, values: [answers] } — the field shows only when that answer is one of them
//   values: { <key>: value }   onChange(key, value | (old) => value, problemKey?)   problems: { <key>: message }
//   onUpload(field, File, change) -> Promise; onRemoveFile(field, item, change) — change(fn) changes that question's
//   file list (uploads: [{ id, token?, name, size, type, preview?, progress?, error? }])
//   preview: nothing can be sent / uploaded   locked: read only (e.g. sending)
// Biweekly forms: form.lists = { categories: [{ id, name }], activities: [{ id, name, description, category }] }.
//   The Activity question's value is a list of activities [{ id, activity | other + name + category, answers }];
//   the questions with perActivity are asked inside each activity (categories: only for those categories).
//   Problems of one activity: "<key>:<activity id>:<question key | _activity | _name | _category>".
//   activityImage (Activity Image Upload): instead of its question, a highlighted "Please upload <n> images for
//   <activity>" (n from minFiles / maxFiles).
export const fmtWhen = (d) => (d ? new Date(d).toLocaleString([], { weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }) : "");
export const myZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch { return ""; } };
export const fmtSize = (b) => (b >= 1024 * 1024 * 1024 ? `${(b / 1024 / 1024 / 1024).toFixed(1)} GB` : b >= 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const isLayout = (t) => t === "heading" || t === "paragraph";

/** How many images an Activity Image Upload asks for: "2 images", "2 to 4 images", "up to 4 images", "1 image". */
export function imagesWanted(f) {
  const most = Number(f.maxFiles) || 1, least = Number(f.minFiles) || 0;
  const im = (n) => (n === 1 ? "image" : "images");
  if (least > 1 && least < most) return `${least} to ${most} images`;
  if (least > 1 || most === 1) return `${most} ${im(most)}`;
  return `up to ${most} images`;
}

// ---------- Conditions ("show only if an earlier answer is …") — the server works it out the same way ----------
const conditionMet = (answer, values) => (Array.isArray(answer) ? answer.some((a) => values.includes(a)) : answer != null && answer !== "" && values.includes(String(answer)));
/** Keys of the fields shown for these answers (a heading's condition shows / hides its whole section). */
export function shownKeys(fields, values) {
  const shown = new Set();
  let section = true;
  for (const f of fields) {
    if (f.perActivity) continue; // asked inside each activity (activityShown)
    const c = f.showIf;
    const own = !c || !c.field || (shown.has(c.field) && conditionMet(values[c.field], c.values || []));
    if (f.type === "heading") section = own;
    if (section && own) shown.add(f.key);
  }
  return shown;
}

// ---------- Activities (Biweekly forms) ----------
export const OTHER = "__other";
const newEntryId = () => `e${Math.random().toString(36).slice(2, 10)}`;
export const blankEntry = (id = newEntryId()) => ({ id, activity: "", other: false, name: "", category: "", answers: {} });
/** The activities of an Activity question; nothing chosen yet = one empty activity to fill. */
export const entriesOf = (v) => (Array.isArray(v) ? v : [blankEntry("e0")]);
/** The category of one activity (code): chosen for Other, else the activity's own. */
export function entryCategory(e, lists) {
  if (e.other) return e.category || "";
  const a = e.activity && ((lists && lists.activities) || []).find((x) => x.id === e.activity);
  return a ? a.category : e.activity ? e.category || "" : "";
}
const entryChosen = (e) => (e.other ? !!String(e.name || "").trim() || !!e.category : !!e.activity);
/**
 * Keys of the questions shown for one activity: its category, its own earlier answers, and the answers above the
 * block (values / shown). Nothing until an activity is chosen. The server works it out the same way.
 */
export function activityShown(block, e, values, shown, lists) {
  const out = new Set();
  if (!entryChosen(e)) return out;
  const cat = entryCategory(e, lists);
  const inBlock = new Set(block.map((q) => q.key));
  let section = true;
  for (const q of block) {
    const catOk = !(q.categories && q.categories.length) || (!!cat && q.categories.includes(cat));
    const c = q.showIf;
    const cond = !c || !c.field || (inBlock.has(c.field)
      ? out.has(c.field) && conditionMet((e.answers || {})[c.field], c.values || [])
      : shown.has(c.field) && conditionMet(values[c.field], c.values || []));
    if (q.type === "heading") section = catOk && cond;
    if (section && catOk && cond) out.add(q.key);
  }
  return out;
}

// ---------- Phone numbers: a country + the number, checked with that country's rules ----------
const regionOfBrowser = () => {
  try { const r = new Intl.Locale(navigator.language || "en-IN").maximize().region; return r && getCountries().includes(r) ? r : "IN"; } catch { return "IN"; }
};
/** Saved answer ("+919876543210") or what is being typed ({ country, number }) -> { country, number }. */
export function phoneParts(v) {
  if (v && typeof v === "object") return v;
  const ph = typeof v === "string" && v ? parsePhoneNumberFromString(v) : null;
  return ph ? { country: ph.country || regionOfBrowser(), number: ph.formatNational() } : { country: regionOfBrowser(), number: "" };
}
/** What is sent: "+<code><number>" (the server checks it again). Empty when no number was typed. */
export function phoneValue(v) {
  const { country, number } = phoneParts(v);
  if (!String(number || "").trim()) return "";
  const ph = parsePhoneNumberFromString(number, country);
  return ph ? ph.number : `+${getCountryCallingCode(country)}${String(number).replace(/\D/g, "")}`;
}
export const phoneOk = (v) => { const s = phoneValue(v); const ph = s && parsePhoneNumberFromString(s); return !!(ph && ph.isValid()); };

// part: "all" (default), "head" = top image + name + description only, "questions" = the questions only
// (the fill page puts Jamiat, Jamaat and email between the two).
export default function FormView({ form, values, onChange, problems = {}, onUpload, onRemoveFile, preview, locked, part = "all" }) {
  let n = 0;
  const shown = shownKeys(form.fields, values || {});
  const block = form.fields.filter((f) => f.perActivity);
  return (
    <div className="fv">
      {part !== "questions" && form.topImage && <img className="fv-top" src={form.topImage} alt="" />}
      {part !== "questions" && (
        <div className="fv-head">
          <h1>{form.title || "Untitled form"}</h1>
          {form.description && <p className="fv-desc">{form.description}</p>}
        </div>
      )}
      {part !== "head" && form.fields.some((f) => f.required) && <p className="fv-req-note"><span className="fv-star">*</span> Required</p>}
      {part !== "head" && form.fields.map((f) => {
        if (f.perActivity || !shown.has(f.key)) return null;
        if (isLayout(f.type)) {
          return f.type === "heading"
            ? <div key={f.key} className="fv-section"><h2>{f.label}</h2>{f.help && <p>{f.help}</p>}</div>
            : <div key={f.key} className="fv-info">{f.label && <b>{f.label}</b>}{f.help && <p>{f.help}</p>}</div>;
        }
        n += 1;
        if (f.type === "activity") {
          return (
            <ActivityQuestion key={f.key} n={n} f={f} block={block} lists={form.lists} values={values} shown={shown} problems={problems}
              onChange={onChange} preview={preview} locked={locked} onUpload={onUpload} onRemoveFile={onRemoveFile} />
          );
        }
        return (
          <Question key={f.key} n={n} f={f} value={values[f.key]} problem={problems[f.key]} locked={locked}
            set={(v) => onChange(f.key, v)} preview={preview} onUpload={onUpload} onRemoveFile={onRemoveFile} />
        );
      })}
    </div>
  );
}

/**
 * The Activity question: one card per activity (the dropdown of the Activities list, or Other + name + category),
 * with the questions asked for each activity inside it, and "+ Add another activity".
 */
function ActivityQuestion({ n, f, block, lists, values, shown, problems, onChange, preview, locked, onUpload, onRemoveFile }) {
  const entries = entriesOf(values[f.key]);
  const list = (old) => entriesOf(old);
  const update = (id, fn, pkey) => onChange(f.key, (old) => list(old).map((e) => (e.id === id ? fn(e) : e)), pkey);
  const add = () => onChange(f.key, (old) => [...list(old), blankEntry()]);
  const remove = (id) => onChange(f.key, (old) => list(old).filter((e) => e.id !== id));
  const problem = problems[f.key];
  return (
    <fieldset className={`fv-q fv-acts${problem ? " has-problem" : ""}`} id={`q-${f.key}`} disabled={locked}>
      <legend className="fv-label"><span className="fv-n">{n}.</span> {f.label}{f.required && <span className="fv-star" aria-label="required"> *</span>}</legend>
      {f.help && <p className="fv-help">{f.help}</p>}
      {entries.map((e, i) => (
        <ActivityEntry key={e.id} n={n} i={i} f={f} e={e} block={block} lists={lists} values={values} shown={shown} problems={problems}
          canRemove={entries.length > 1 || Array.isArray(values[f.key])} remove={() => remove(e.id)}
          update={(fn, pkey) => update(e.id, fn, pkey)} preview={preview} onUpload={onUpload} onRemoveFile={onRemoveFile} />
      ))}
      {!entries.length && <p className="fv-hint">No activity added.</p>}
      <button type="button" className="btn btn-ghost fv-act-add" onClick={add} disabled={entries.length >= 30}>+ {entries.length ? "Add another activity" : "Add an activity"}</button>
      {problem && <p className="fv-problem" role="alert">{problem}</p>}
    </fieldset>
  );
}

function ActivityEntry({ n, i, f, e, block, lists, values, shown, problems, canRemove, remove, update, preview, onUpload, onRemoveFile }) {
  const [search, setSearch] = useState("");
  const cats = (lists && lists.categories) || [];
  const acts = (lists && lists.activities) || [];
  const pk = (k) => `${f.key}:${e.id}:${k}`;
  const chosen = !e.other && e.activity ? acts.find((a) => a.id === e.activity) : null;
  const s = search.trim().toLowerCase();
  const visible = s ? acts.filter((a) => a.name.toLowerCase().includes(s) || a.id === e.activity) : acts;
  const pick = (v) => update((x) => (v === OTHER ? { ...x, other: true, activity: "", name: "", category: "" } : { ...x, other: false, activity: v, name: "", category: "" }), pk("_activity"));
  const inside = activityShown(block, e, values, shown, lists);
  let m = 0;
  return (
    <div className="fv-act" id={`q-${f.key}-${e.id}`}>
      <div className="fv-act-head">
        <b>Activity {i + 1}</b>
        {chosen || (e.other && e.name) ? <span className="fv-act-name">{chosen ? chosen.name : e.name}</span> : null}
        {canRemove && <button type="button" className="link-btn fv-act-remove" onClick={remove}>Remove</button>}
      </div>
      {acts.length > 12 && (
        <input className="input fv-input fv-act-search" type="search" value={search} placeholder="Search the activities…" aria-label="Search the activities" onChange={(ev) => setSearch(ev.target.value)} />
      )}
      <select className="fv-select" value={e.other ? OTHER : e.activity} onChange={(ev) => pick(ev.target.value)} aria-label={`Activity ${i + 1}`}>
        <option value="">{s && !visible.length ? "No activity matches the search" : "Choose the activity…"}</option>
        {cats.map((c) => {
          const items = visible.filter((a) => a.category === c.id);
          return items.length ? <optgroup key={c.id} label={c.name}>{items.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</optgroup> : null;
        })}
        {e.activity && !chosen && <option value={e.activity}>{e.name || "Activity no longer in the list"}</option>}
        {f.allowOther && <option value={OTHER}>Other (not in the list)</option>}
      </select>
      {problems[pk("_activity")] && <p className="fv-problem" role="alert">{problems[pk("_activity")]}</p>}
      {chosen && chosen.description && <p className="fv-act-desc">{chosen.description}</p>}
      {e.other && (
        <div className="fv-act-other">
          <label className="field"><span className="field-label">Activity name <span className="fv-star">*</span></span>
            <input className="input fv-input" value={e.name} maxLength={200} placeholder="What was the activity?" onChange={(ev) => update((x) => ({ ...x, name: ev.target.value }), pk("_name"))} />
            {problems[pk("_name")] && <span className="fv-problem">{problems[pk("_name")]}</span>}</label>
          <label className="field"><span className="field-label">Category <span className="fv-star">*</span></span>
            <select className="fv-select" value={e.category} onChange={(ev) => update((x) => ({ ...x, category: ev.target.value }), pk("_category"))}>
              <option value="">Choose the category…</option>
              {cats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
            {problems[pk("_category")] && <span className="fv-problem">{problems[pk("_category")]}</span>}</label>
        </div>
      )}
      {block.map((q) => {
        if (!inside.has(q.key)) return null;
        if (isLayout(q.type)) {
          return q.type === "heading"
            ? <div key={q.key} className="fv-section fv-act-section"><h2>{q.label}</h2>{q.help && <p>{q.help}</p>}</div>
            : <div key={q.key} className="fv-info">{q.label && <b>{q.label}</b>}{q.help && <p>{q.help}</p>}</div>;
        }
        m += 1;
        const setQ = (v) => update((x) => ({ ...x, answers: { ...x.answers, [q.key]: typeof v === "function" ? v(x.answers[q.key]) : v } }), pk(q.key));
        const change = (fn) => setQ((old) => fn(Array.isArray(old) ? old : []));
        const actName = chosen ? chosen.name : e.other && e.name.trim() ? e.name.trim() : "";
        return (
          <Question key={q.key} n={`${n}.${m}`} f={q} value={(e.answers || {})[q.key]} problem={problems[pk(q.key)]} domId={`q-${f.key}-${e.id}-${q.key}`}
            set={setQ} preview={preview} onUpload={(ff, file) => onUpload(ff, file, change)} onRemoveFile={(ff, item) => onRemoveFile(ff, item, change)}
            prompt={q.activityImage ? <>Please upload <b>{imagesWanted(q)}</b> for <mark className="fv-actimg-name">{actName || "this activity"}</mark></> : null} />
        );
      })}
    </div>
  );
}

// prompt: shown instead of the question, highlighted (Activity Image Upload)
function Question({ n, f, value, problem, set, preview, locked, onUpload, onRemoveFile, domId, prompt }) {
  const id = domId || `q-${f.key}`;
  const hint = hintOf(f);
  // Files of a question at the top of the form (inside an activity, onUpload / onRemoveFile already know where).
  const change = (fn) => set((old) => fn(Array.isArray(old) ? old : []));
  const up = domId ? onUpload : (ff, file) => onUpload(ff, file, change);
  const rm = domId ? onRemoveFile : (ff, item) => onRemoveFile(ff, item, change);
  return (
    <fieldset className={`fv-q${prompt ? " fv-actimg" : ""}${problem ? " has-problem" : ""}`} id={id} disabled={locked}>
      <legend className="fv-label"><span className="fv-n">{typeof n === "string" ? n : `${n}.`}</span> {prompt || f.label}{f.required && <span className="fv-star" aria-label="required"> *</span>}</legend>
      {f.help && <p className="fv-help">{f.help}</p>}
      <Input f={f} value={value} set={set} id={id} preview={preview} onUpload={up} onRemoveFile={rm} />
      {hint && <p className="fv-hint">{hint}</p>}
      {problem && <p className="fv-problem" role="alert">{problem}</p>}
    </fieldset>
  );
}

function hintOf(f) {
  const t = f.type;
  if (t === "number") return f.min != null && f.max != null ? `Enter a number from ${f.min} to ${f.max}` : f.min != null ? `Enter a number of ${f.min} or more` : f.max != null ? `Enter a number up to ${f.max}` : "";
  if (t === "checkbox" || t === "multi_select") return f.min != null && f.max != null ? `Choose ${f.min} to ${f.max}` : f.min != null ? `Choose at least ${f.min}` : f.max != null ? `Choose up to ${f.max}` : "";
  if (t === "short_text" || t === "long_text") return f.min != null && f.max != null ? `Write ${f.min} to ${f.max} characters` : f.min != null ? `Write at least ${f.min} characters` : f.max != null ? `Up to ${f.max} characters` : "";
  if (t === "image" || t === "video" || t === "file") {
    const most = f.maxFiles || 1, least = f.minFiles || 0, what = t === "image" ? "photos" : "files";
    const count = least > 1 ? (least === most ? ` each · ${most} ${what}` : ` each · ${least} to ${most} ${what}`) : most > 1 ? ` each · up to ${most} ${what}` : "";
    return `${(f.accept || []).map((e) => e.toUpperCase()).join(", ")} · up to ${f.maxMb} MB${count}`;
  }
  return "";
}

function Input({ f, value, set, id, preview, onUpload, onRemoveFile }) {
  const v = value == null ? "" : value;
  const text = (type, extra = {}) => (
    <input className="input fv-input" type={type} value={v} placeholder={f.placeholder || ""} onChange={(e) => set(e.target.value)} aria-labelledby={id} {...extra} />
  );
  switch (f.type) {
    case "short_text": return text("text", { maxLength: f.max || 500 });
    case "email": return text("email", { inputMode: "email", autoComplete: "email" });
    case "phone": return <PhoneField value={value} set={set} placeholder={f.placeholder} />;
    case "number": return text("number", { inputMode: "decimal", min: f.min ?? undefined, max: f.max ?? undefined, step: "any" });
    case "date": return text("date");
    case "time": return text("time");
    case "datetime": return text("datetime-local");
    case "long_text": return <AutoArea value={v} max={f.max || 5000} placeholder={f.placeholder} onChange={set} />;
    case "select":
      return (
        <select className="fv-select" value={v} onChange={(e) => set(e.target.value)}>
          <option value="">Choose…</option>
          {f.options.map((o) => <option key={o} value={o}>{o}</option>)}
        </select>
      );
    case "multi_select":
      return <div className="fv-multi"><MultiSelect label="" noun="choice" options={f.options.map((o) => ({ value: o, label: o }))} selected={Array.isArray(value) ? value : []} onChange={set} /></div>;
    case "radio":
      return (
        <div className="fv-choices">
          {f.options.map((o) => (
            <label key={o} className={`fv-choice${v === o ? " is-on" : ""}`}>
              <input type="radio" name={id} checked={v === o} onChange={() => set(o)} /> <span>{o}</span>
            </label>
          ))}
          {v && !f.required && <button type="button" className="link-btn fv-clear" onClick={() => set("")}>Clear choice</button>}
        </div>
      );
    case "checkbox": {
      const list = Array.isArray(value) ? value : [];
      return (
        <div className="fv-choices">
          {f.options.map((o) => (
            <label key={o} className={`fv-choice${list.includes(o) ? " is-on" : ""}`}>
              <input type="checkbox" checked={list.includes(o)} onChange={(e) => set(e.target.checked ? [...list, o] : list.filter((x) => x !== o))} /> <span>{o}</span>
            </label>
          ))}
        </div>
      );
    }
    case "yes_no":
      return (
        <div className="fv-yesno">
          {["Yes", "No"].map((o) => (
            <button key={o} type="button" className={`fv-pick${v === o ? " is-on" : ""}`} aria-pressed={v === o} onClick={() => set(v === o && !f.required ? "" : o)}>{o}</button>
          ))}
        </div>
      );
    case "rating": {
      const stars = f.max || 5;
      const cur = Number(v) || 0;
      return (
        <div className="fv-stars" role="radiogroup" aria-labelledby={id}>
          {Array.from({ length: stars }, (_, i) => i + 1).map((s) => (
            <button key={s} type="button" role="radio" aria-checked={cur === s} aria-label={`${s} star${s > 1 ? "s" : ""}`}
              className={`fv-star-btn${s <= cur ? " is-on" : ""}`} onClick={() => set(cur === s ? "" : s)}>★</button>
          ))}
          {cur > 0 && <span className="fv-star-text">{cur} of {stars}</span>}
        </div>
      );
    }
    case "image": case "video": case "file":
      return <Files f={f} list={Array.isArray(value) ? value : []} preview={preview} onUpload={onUpload} onRemove={(item) => onRemoveFile(f, item)} />;
    default: return null;
  }
}

const flag = (cc) => String.fromCodePoint(...[...cc].map((c) => 127397 + c.charCodeAt(0)));
function PhoneField({ value, set, placeholder }) {
  const { country, number } = phoneParts(value);
  const countries = useMemo(() => {
    let names = null;
    try { names = new Intl.DisplayNames([navigator.language || "en"], { type: "region" }); } catch { /* old browser */ }
    return getCountries().map((c) => ({ c, name: (names && names.of(c)) || c, code: getCountryCallingCode(c) })).sort((a, b) => a.name.localeCompare(b.name));
  }, []);
  const typed = String(number || "").replace(/\D/g, "").length >= 4;
  const good = typed && phoneOk({ country, number });
  return (
    <div className="fv-phone">
      <div className="fv-phone-row">
        <select className="fv-cc" value={country} aria-label="Country" onChange={(e) => set({ country: e.target.value, number })}>
          {countries.map((x) => <option key={x.c} value={x.c}>{flag(x.c)} {x.name} (+{x.code})</option>)}
        </select>
        <input className="input fv-input" type="tel" inputMode="tel" autoComplete="tel-national" value={number} placeholder={placeholder || "Phone number"}
          onChange={(e) => set({ country, number: e.target.value.replace(/[^\d\s()-]/g, "").slice(0, 20) })} />
      </div>
      {typed && <span className={`fv-phone-check ${good ? "good" : "bad"}`}>{good ? "✓ Valid number" : "Not a valid number for this country yet"}</span>}
    </div>
  );
}

function AutoArea({ value, max, placeholder, onChange }) {
  const ref = useRef(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight + 2, 480)}px`;
  }, [value]);
  return (
    <div className="fv-area">
      <textarea ref={ref} className="input fv-input" rows={3} maxLength={max} value={value} placeholder={placeholder || ""} onChange={(e) => onChange(e.target.value)} />
      <span className="fv-count">{String(value).length} / {max}</span>
    </div>
  );
}

function Files({ f, list, preview, onUpload, onRemove }) {
  const input = useRef(null);
  const most = f.maxFiles || 1;
  const accept = (f.accept || []).map((e) => `.${e}`).join(",");
  const full = list.length >= most;
  return (
    <div className="fv-files">
      {list.map((it) => (
        <div key={it.id || it.tmp} className={`fv-file${it.error ? " is-bad" : ""}`}>
          {it.preview && f.type === "image" && <img src={it.preview} alt="" />}
          {it.preview && f.type === "video" && <video src={it.preview} muted playsInline />}
          <div className="fv-file-text">
            <span className="fv-file-name">{it.name || "File"}</span>
            <span className="fv-file-sub">
              {it.error ? it.error : it.progress != null && it.progress < 1 ? `Uploading… ${Math.round(it.progress * 100)}%` : it.size ? fmtSize(it.size) : ""}
            </span>
            {it.progress != null && it.progress < 1 && !it.error && <span className="fv-bar"><span style={{ width: `${Math.round(it.progress * 100)}%` }} /></span>}
          </div>
          <button type="button" className="icon-btn" onClick={() => onRemove(it)} aria-label={`Remove ${it.name || "file"}`} title="Remove"><CloseIcon /></button>
        </div>
      ))}
      {!full && (
        <>
          <button type="button" className="btn btn-ghost fv-upload" disabled={preview} onClick={() => input.current && input.current.click()}
            title={preview ? "Uploads work on the real form, not in the preview" : ""}>
            <UploadIcon /> <span>{list.length ? "Add another" : f.type === "image" ? "Choose image" : f.type === "video" ? "Choose video" : "Choose file"}</span>
          </button>
          <input ref={input} type="file" hidden accept={accept} multiple={most - list.length > 1}
            onChange={(e) => { const files = [...e.target.files].slice(0, most - list.length); e.target.value = ""; files.forEach((file) => onUpload(f, file)); }} />
        </>
      )}
    </div>
  );
}
