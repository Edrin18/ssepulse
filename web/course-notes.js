import { Bytes, collection, doc, getDoc, limit, onSnapshot, orderBy, query, serverTimestamp, writeBatch } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { esc } from "./util.js";
import { NOTES_API_BASE } from "./notes-api-config.js";

const MAX_SPARK_PDF_BYTES = 900 * 1024;
const MAX_MEGA_PDF_BYTES = 20 * 1024 * 1024;

async function notesRequest(user, path, options = {}) {
  const response = await fetch(`${NOTES_API_BASE.trim().replace(/\/+$/, "")}${path}`, {
    ...options,
    headers: { ...options.headers, Authorization: `Bearer ${await user.getIdToken()}` },
    cache: "no-store",
    redirect: "error",
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(body?.error || "Notes service unavailable. Try again in a minute.");
  }
  return response;
}

export function renderCourseNotes({ db, user, isAdmin, view, openModal, closeModal, toast, subscribe }) {
  const collectionRef = collection(db, "courseNotes");
  const useMega = Boolean(NOTES_API_BASE.trim());
  const maxBytes = useMega ? MAX_MEGA_PDF_BYTES : MAX_SPARK_PDF_BYTES;
  const sizeLabel = useMega ? "20 MB" : "900 KB";
  let sparkEntries = [], megaEntries = [], entries = [];
  let megaLoading = false, megaFailed = false;
  let loadVersion = 0;
  let loading = true, failed = false;
  view.innerHTML = `<div class="row"><div><h1>Course notes</h1>
    <p class="sub">Find study material by course code or title.</p></div>
    <button class="btn" type="button" data-add-note hidden>+ Upload PDF</button></div>
    <input class="input" type="search" data-search-notes placeholder="Search courses, e.g. CSA0921" aria-label="Search courses">
    <div data-notes-status role="status"></div>
    <div class="notes-grid" data-notes-list aria-live="polite"><p class="empty">Loading notes…</p></div>`;
  const list = view.querySelector("[data-notes-list]");
  const status = view.querySelector("[data-notes-status]");
  const search = view.querySelector("[data-search-notes]");
  const add = view.querySelector("[data-add-note]");

  function draw() {
    if (!list.isConnected) return;
    entries = [...megaEntries, ...sparkEntries].sort((a, b) => noteTime(b) - noteTime(a));
    status.innerHTML = megaFailed
      ? '<p class="muted">Could not load cloud PDFs. <button class="link" type="button" data-retry-notes>Retry</button></p>'
      : megaLoading ? '<p class="muted">Connecting to course notes…</p>' : "";
    const retry = status.querySelector("[data-retry-notes]");
    if (retry) retry.onclick = loadMega;
    const term = search.value.trim().toLowerCase();
    const filtered = entries.filter((entry) => `${entry.courseCode} ${entry.title}`.toLowerCase().includes(term));
    const cards = filtered.map((entry) => `<article class="card"><span class="tag">${esc(entry.courseCode)}</span>
        <h3>${esc(entry.title)}</h3>
        ${entry.description ? `<p class="muted pre notes-meta">${esc(entry.description)}</p>` : ""}
        <div class="row notes-meta">
          <button class="btn" type="button" data-download-note="${esc(entry.key)}">Download PDF</button>
          ${canRemove(entry) ? `<button class="link danger" type="button" data-delete-note="${esc(entry.key)}">Remove</button>` : ""}
        </div></article>`).join("");
    const emptyMessage = loading || megaLoading ? "Loading notes…" : failed || megaFailed ? "Could not load all notes." : term ? "No notes match your search." : "No notes shared yet.";
    list.innerHTML = cards || `<p class="empty">${emptyMessage}</p>`;
  }

  function noteTime(entry) {
    return entry.createdAt?.toMillis?.() ?? Number(entry.createdAt || 0);
  }

  function canRemove(entry) {
    return entry.backend === "mega" ? entry.canRemove : entry.ownerId === user.uid || isAdmin;
  }

  async function loadMega() {
    const version = ++loadVersion;
    megaLoading = true;
    megaFailed = false;
    draw();
    try {
      const response = await notesRequest(user, "/notes");
      const notes = await response.json();
      if (version === loadVersion) {
        megaEntries = notes.map((item) => ({ ...item, backend: "mega", key: `mega-${item.id}` }));
      }
    } catch {
      if (version === loadVersion) megaFailed = true;
    } finally {
      if (version === loadVersion) {
        megaLoading = false;
        draw();
      }
    }
  }

  if (useMega) {
    add.hidden = false;
    void loadMega();
  }
  search.addEventListener("input", draw);
  subscribe(onSnapshot(query(collectionRef, orderBy("createdAt", "desc"), limit(150)), (snapshot) => {
    sparkEntries = snapshot.docs.map((item) => ({ ...item.data(), id: item.id, key: `spark-${item.id}` }))
      .filter((item) => item.kind === "pdf" && Number.isInteger(item.sizeBytes));
    loading = false;
    failed = false;
    add.hidden = false;
    draw();
  }, () => {
    loading = false;
    failed = true;
    add.hidden = !useMega;
    draw();
  }));

  add.onclick = () => {
    openModal(`<h2>Upload notes</h2>
      <form class="notes-form">
        <label>Course code <input class="input" name="courseCode" placeholder="CSA0921" maxlength="20" autocapitalize="characters" required></label>
        <label>Title <input class="input" name="title" placeholder="Unit 2 · Java collections" maxlength="120" required></label>
        <label>Description <textarea name="description" rows="2" maxlength="500" placeholder="Optional"></textarea></label>
        <label>PDF, up to ${sizeLabel} <input class="input" name="pdf" type="file" accept="application/pdf,.pdf" required></label>
        <p class="err" role="status" data-note-error></p>
        <div class="row"><button class="link" type="button" data-note-cancel>Cancel</button><button class="btn" type="submit">Publish notes</button></div>
      </form>`, (modal) => {
      const form = modal.querySelector("form");
      const fields = form.elements;
      const error = form.querySelector("[data-note-error]");
      const button = form.querySelector('[type="submit"]');
      form.querySelector("[data-note-cancel]").onclick = closeModal;
      form.onsubmit = async (event) => {
        event.preventDefault();
        if (button.disabled) return;
        button.disabled = true;
        error.textContent = "";
        try {
          const courseCode = fields.courseCode.value.trim().toUpperCase();
          const title = fields.title.value.trim();
          if (!/^[A-Z0-9][A-Z0-9 -]{1,19}$/.test(courseCode) || !title) throw new Error("Enter a course code and a title.");
          const file = fields.pdf.files[0];
          if (!file || file.size > maxBytes || await file.slice(0, 5).text() !== "%PDF-") {
            throw new Error(`Choose a valid PDF file up to ${sizeLabel}.`);
          }
          const description = fields.description.value.trim();
          if (useMega) {
            const response = await notesRequest(user, "/notes", {
              method: "POST",
              headers: {
                "Content-Type": "application/pdf",
                "X-Note-Course": encodeURIComponent(courseCode),
                "X-Note-Title": encodeURIComponent(title),
                "X-Note-Description": encodeURIComponent(description),
              },
              body: file,
            });
            const item = await response.json();
            megaEntries = [...megaEntries.filter((note) => note.id !== item.id),
              { ...item, backend: "mega", key: `mega-${item.id}` }];
            void loadMega();
          } else {
            const noteRef = doc(collectionRef);
            const bytes = Bytes.fromUint8Array(new Uint8Array(await file.arrayBuffer()));
            const batch = writeBatch(db);
            batch.set(noteRef, { courseCode, title, kind: "pdf", description,
              ownerId: user.uid, official: isAdmin, sizeBytes: file.size, createdAt: serverTimestamp() });
            batch.set(doc(noteRef, "files", "pdf"), { bytes });
            await batch.commit();
          }
          if (form.isConnected) closeModal();
          toast("Notes published.");
        } catch (failure) {
          error.textContent = failure.message || "Could not publish notes.";
        } finally {
          button.disabled = false;
        }
      };
    });
  };

  list.onclick = async (event) => {
    const button = event.target.closest("[data-download-note], [data-delete-note]");
    if (!button || button.disabled) return;
    const entry = entries.find((item) => item.key === (button.dataset.downloadNote || button.dataset.deleteNote));
    if (!entry) return;
    const removing = button.hasAttribute("data-delete-note");
    if (removing && (!canRemove(entry) || !confirm("Remove these notes?"))) return;
    button.disabled = true;
    try {
      if (removing) {
        if (entry.backend === "mega") {
          await notesRequest(user, `/notes/${entry.id}`, { method: "DELETE" });
          megaEntries = megaEntries.filter((note) => note.id !== entry.id);
          void loadMega();
        } else {
          const noteRef = doc(collectionRef, entry.id);
          const batch = writeBatch(db);
          batch.delete(doc(noteRef, "files", "pdf"));
          batch.delete(noteRef);
          await batch.commit();
        }
        toast("Notes removed.");
      } else {
        let pdf;
        if (entry.backend === "mega") {
          const response = await notesRequest(user, `/notes/${entry.id}/pdf`);
          pdf = await response.blob();
        } else {
          const noteRef = doc(collectionRef, entry.id);
          const stored = (await getDoc(doc(noteRef, "files", "pdf"))).data()?.bytes;
          if (!stored) throw new Error("This PDF is no longer available.");
          pdf = new Blob([stored.toUint8Array()], { type: "application/pdf" });
        }
        const url = URL.createObjectURL(pdf);
        const link = document.createElement("a");
        link.href = url;
        link.download = `${entry.title.replace(/[\\/:*?"<>|]/g, "-").trim() || "course-notes"}.pdf`;
        document.body.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
      }
    } catch (failure) {
      toast(failure.message || "Could not complete the request.");
    } finally {
      button.disabled = false;
    }
  };
}
