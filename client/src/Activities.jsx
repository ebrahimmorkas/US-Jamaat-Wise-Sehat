import { useCallback, useEffect, useRef, useState } from "react";
import AppBar from "./components/AppBar";
import Notice from "./components/Notice";
import ActivitiesBulk from "./components/ActivitiesBulk";
import { confirmDialog } from "./components/ConfirmDialog";
import { AuthError, activitiesList, activityCreate, activityDelete, activityUpdate, isServerStarting } from "./lib/api";
import { lower, plural } from "./lib/helpers";

const blank = { id: "", name: "", description: "", categoryId: "" };
const fmtDate = (d) => (d ? new Date(d).toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" }) : "");

// Activities (Super Admin and JC, same rights): Activity Name, Description and Category.
// Categories come from the category master in the database (Tibb, Riyadah, Nazafat, Project).
// embedded = inside the Super Admin portal; otherwise a page of its own (JC portal) with its AppBar.
export default function Activities({ embedded, nav, page, user, onSignOut, onAuthExpired, theme, onToggleTheme }) {
  const [data, setData] = useState(null); // { categories, activities, limits }
  const [loadMsg, setLoadMsg] = useState("Loading…");
  const [form, setForm] = useState(blank);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const [query, setQuery] = useState("");
  const [catFilter, setCatFilter] = useState("");
  const formRef = useRef(null);

  useEffect(() => {
    if (embedded) return undefined;
    const before = document.title;
    document.title = "Activities · JC Portal";
    return () => { document.title = before; };
  }, [embedded]);

  const load = useCallback(async (tries = 0) => {
    try {
      setData(await activitiesList());
    } catch (err) {
      if (err instanceof AuthError) return onAuthExpired();
      if (isServerStarting(err) && tries < 24) {
        setLoadMsg("Connecting to the server…");
        setTimeout(() => load(tries + 1), 5000);
      } else setLoadMsg(err.message);
    }
  }, [onAuthExpired]);
  useEffect(() => { load(); }, [load]);

  const run = async (fn, okText) => {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
      await load();
      setMsg({ type: "ok", text: okText });
      return true;
    } catch (err) {
      if (err instanceof AuthError) { onAuthExpired(); return false; }
      setMsg({ type: "error", text: err.message });
      return false;
    } finally {
      setBusy(false);
    }
  };

  const editing = form.id ? (data && data.activities.find((a) => a.id === form.id)) : null;
  const submit = async (e) => {
    e.preventDefault();
    const name = form.name.replace(/\s+/g, " ").trim();
    if (!name) return setMsg({ type: "error", text: "Enter the Activity Name." });
    if (!form.categoryId) return setMsg({ type: "error", text: "Choose the Category." });
    const body = { name, description: form.description, categoryId: form.categoryId };
    const ok = form.id
      ? await run(() => activityUpdate(form.id, body), `Saved ${name}.`)
      : await run(() => activityCreate(body), `Added ${name}.`);
    if (ok) setForm(blank);
  };
  const startEdit = (a) => {
    setForm({ id: a.id, name: a.name, description: a.description, categoryId: a.categoryId });
    setMsg(null);
    if (formRef.current) formRef.current.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  const remove = async (a) => {
    if (!(await confirmDialog({
      tone: "danger", title: `Delete the activity ${a.name}?`, confirmText: "Delete",
      message: "It will be hidden everywhere.\n\nIt gets status D (deleted) in the database and can't be restored. A new one can be added with the same name.",
    }))) return;
    if (await run(() => activityDelete(a.id), `Deleted ${a.name}.`) && form.id === a.id) setForm(blank);
  };

  let body;
  if (!data) body = <div className="panel portal-empty" style={{ marginTop: 28 }}>{loadMsg}</div>;
  else {
    const { categories, activities, limits } = data;
    const q = lower(query);
    const shown = activities.filter((a) => (!catFilter || a.categoryId === catFilter)
      && (!q || lower(a.name).includes(q) || lower(a.description).includes(q)));
    const countIn = (id) => activities.filter((a) => a.categoryId === id).length;
    body = (
      <>
        <section className="page-head">
          <div className="page-title">
            <h1>Activities</h1>
            <p className="page-sub">Each activity has a name, a description and a category. Names and descriptions can be in English or Arabic.{" "}
              {plural(activities.length, "activity", "activities")}{categories.length ? `: ${categories.map((c) => `${c.name} ${countIn(c.id)}`).join(" · ")}` : ""}.</p>
          </div>
        </section>

        {msg && <Notice type={msg.type} text={msg.text} onClose={() => setMsg(null)} />}

        <div className="panel" ref={formRef}>
          <div className="panel-head">
            <div>
              <h2>{editing ? `Edit ${editing.name}` : "Add an activity"}</h2>
              <p>The same name can't be used twice in one category.</p>
            </div>
          </div>
          <form className="field-form act-form" onSubmit={submit}>
            <label className="field">
              <span className="field-label">Activity Name</span>
              <input className="input" dir="auto" value={form.name} maxLength={limits.name} placeholder="Activity name (English or Arabic)"
                onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </label>
            <label className="field">
              <span className="field-label">Description</span>
              <textarea className="input" dir="auto" rows={3} value={form.description} maxLength={limits.description} placeholder="Optional"
                onChange={(e) => setForm({ ...form, description: e.target.value })} />
            </label>
            <label className="field">
              <span className="field-label">Category</span>
              <select value={form.categoryId} onChange={(e) => setForm({ ...form, categoryId: e.target.value })}>
                <option value="">Choose…</option>
                {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </label>
            <div className="field-form-actions">
              <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? "Saving…" : editing ? "Save" : "Add activity"}</button>
              {form.id && <button type="button" className="btn btn-ghost" onClick={() => setForm(blank)} disabled={busy}>Cancel</button>}
            </div>
          </form>
        </div>

        <ActivitiesBulk onAdded={(n) => { setMsg({ type: "ok", text: `${plural(n, "activity", "activities")} added from Excel.` }); load(); }}
          onAuthFail={(e) => { if (e instanceof AuthError) { onAuthExpired(); return true; } return false; }} />

        <div className="panel users-list">
          <div className="panel-head">
            <div>
              <h2>All activities</h2>
              <p>Newest first. Edit or delete on each row.</p>
            </div>
          </div>
          <div className="add-line users-tools">
            <input className="input" type="search" placeholder="Search name or description…" value={query}
              onChange={(e) => setQuery(e.target.value)} aria-label="Search activities" />
            <select className="role-filter" value={catFilter} onChange={(e) => setCatFilter(e.target.value)} aria-label="Filter by category">
              <option value="">All categories</option>
              {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>
          <div className="table-wrap">
            <table className="master-table act-table card-rows">
              <thead>
                <tr><th>#</th><th>Activity Name</th><th>Description</th><th>Category</th><th>Added</th><th /></tr>
              </thead>
              <tbody>
                {shown.map((a, i) => (
                  <tr key={a.id} className={form.id === a.id ? "edit-row" : ""}>
                    <td className="idx">{i + 1}</td>
                    <td className="cell-main" dir="auto"><span className="jm-name">{a.name}</span></td>
                    <td className="act-desc-cell" dir="auto" data-label="Description">{a.description || <span className="muted">—</span>}</td>
                    <td data-label="Category"><span className="pill info">{a.category}</span></td>
                    <td className="muted" data-label="Added" title={a.updatedBy && a.updatedAt !== a.createdAt ? `Last changed by ${a.updatedBy} on ${fmtDate(a.updatedAt)}` : undefined}>
                      {fmtDate(a.createdAt)}{a.createdBy && <small className="user-sub">{a.createdBy}</small>}</td>
                    <td className="row-actions">
                      <button type="button" className="mini-btn" onClick={() => startEdit(a)} disabled={busy}>Edit</button>
                      <button type="button" className="mini-btn danger" onClick={() => remove(a)} disabled={busy}>Delete</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!shown.length && <div className="empty-state">{activities.length ? "No activity matches." : "No activities yet. Add one above, or upload an Excel file."}</div>}
          </div>
        </div>
      </>
    );
  }

  if (embedded) return body;
  return (
    <>
      <AppBar title="JC Portal" subtitle="Monthly Jamaat follow-up" nav={nav} page={page}
        theme={theme} onToggleTheme={onToggleTheme} user={user} onSignOut={onSignOut} />
      <main className="container">{body}</main>
    </>
  );
}
