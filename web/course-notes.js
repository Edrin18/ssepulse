import { collection, deleteDoc, doc, limit, onSnapshot, orderBy, query, serverTimestamp, setDoc } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { esc } from "./util.js";

const MAX_PDF_BYTES = 10 * 1024 * 1024;
const storageSdkUrl = "https://www.gstatic.com/firebasejs/10.12.2/firebase-storage.js";

function normalizeLink(value) {
  try {
    const url = new URL(value.trim());
    if (url.protocol === "https:" && !url.username && !url.password && url.href.length <= 2000) return url.href;
  } catch {
    // Invalid or incomplete URLs are displayed as form errors.
  }
  throw new Error("Enter a valid HTTPS link to the notes.");
}

async function pdfStorage(db, path) {
  const sdk = await import(storageSdkUrl);
  return { ...sdk, fileRef: sdk.ref(sdk.getStorage(db.app), path) };
}

export function renderCourseNotes({ db, user, isAdmin, view, openModal, closeModal, toast, subscribe }) {
  const collectionRef = collection(db, "courseNotes");
  const fileUploadsEnabled = Boolean(db.app.options.storageBucket);
  let entries = [], catalog = [], source = "all";
  let postsLoading = true, catalogLoading = true, postsFailed = false, catalogFailed = false;
  view.innerHTML = `<div class="row"><div><h1>Course notes</h1>
    <p class="sub">Find study material by course code or title.</p></div>
    <button class="btn" type="button" data-add-note>+ Share notes</button></div>
    <input class="input" type="search" data-search-notes placeholder="Search course codes, subjects or titles" aria-label="Search notes">
    <div class="chips" data-notes-source aria-label="Note sources">
      <button class="chip on" type="button" data-source="all" aria-pressed="true">All</button>
      <button class="chip" type="button" data-source="catalog" aria-pressed="false">Saveetha Hub</button>
      <button class="chip" type="button" data-source="uploads" aria-pressed="false">CampusPulse uploads</button>
    </div>
    <div class="notes-grid" data-notes-list aria-live="polite"><p class="empty">Loading notes…</p></div>`;
  const list = view.querySelector("[data-notes-list]");
  const search = view.querySelector("[data-search-notes]");
  const sources = view.querySelector("[data-notes-source]");
  const add = view.querySelector("[data-add-note]");

  function draw() {
    if (!list.isConnected) return;
    const term = search.value.trim().toLowerCase();
    const visible = [...(source !== "catalog" ? entries : []), ...(source !== "uploads" ? catalog : [])];
    const filtered = visible.filter((entry) => `${entry.courseCode} ${entry.title} ${entry.category || ""}`.toLowerCase().includes(term));
    const loading = (source !== "catalog" && postsLoading) || (source !== "uploads" && catalogLoading);
    const failed = (source !== "catalog" && postsFailed) || (source !== "uploads" && catalogFailed);
    const cards = filtered.map((entry) => {
      let href = "";
      if (entry.kind === "link") {
        try { href = normalizeLink(entry.url); } catch { /* Invalid legacy links are unavailable. */ }
      }
      return `<article class="card"><div class="row"><span class="tag">${esc(entry.courseCode || entry.category)}</span>
        <span class="muted small">${entry.external ? "Saveetha Hub" : entry.official ? "Admin upload" : "Student upload"}</span></div>
        <h3>${esc(entry.title)}</h3>
        ${entry.external ? `<p class="muted small">${esc(entry.category)} · ${esc(entry.format)}</p>` : ""}
        ${entry.description ? `<p class="muted pre notes-meta">${esc(entry.description)}</p>` : ""}
        <div class="row notes-meta">
          ${entry.kind === "pdf" ? `<button class="btn" type="button" data-download-note="${esc(entry.id)}">Download PDF</button>`
            : href ? `<a class="btn" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${entry.external ? "Open original" : "Open notes"} ↗</a>` : "Link unavailable"}
          ${!entry.external && (entry.ownerId === user.uid || isAdmin) ? `<button class="link danger" type="button" data-delete-note="${esc(entry.id)}">Remove</button>` : ""}
        </div></article>`;
    }).join("");
    const emptyMessage = loading ? "Loading notes…" : failed ? "Could not load notes." : term ? "No notes match your search." : "No notes shared yet.";
    list.innerHTML = cards || `<p class="empty">${emptyMessage}</p>`;
  }

  search.addEventListener("input", draw);
  sources.onclick = (event) => {
    const choice = event.target.closest("[data-source]");
    if (!choice) return;
    source = choice.dataset.source;
    for (const button of sources.querySelectorAll("[data-source]")) {
      const selected = button === choice;
      button.classList.toggle("on", selected);
      button.setAttribute("aria-pressed", String(selected));
    }
    draw();
  };
  fetch("./data/saveetha-hub-resources.json").then((response) => {
    if (!response.ok) throw new Error("Catalog unavailable");
    return response.json();
  }).then((items) => {
    catalog = items.map((item) => ({ ...item, kind: "link", external: true }));
  }).catch(() => { catalogFailed = true; }).finally(() => { catalogLoading = false; draw(); });
  subscribe(onSnapshot(query(collectionRef, orderBy("createdAt", "desc"), limit(150)), (snapshot) => {
    entries = snapshot.docs.map((item) => ({ ...item.data(), id: item.id }));
    postsLoading = false;
    postsFailed = false;
    add.hidden = false;
    draw();
  }, () => {
    postsLoading = false;
    postsFailed = true;
    add.hidden = true;
    draw();
  }));

  add.onclick = () => {
    openModal(`<h2>Share notes</h2>
      <form class="notes-form">
        <label>Course code <input class="input" name="courseCode" placeholder="CSA0921" maxlength="20" autocapitalize="characters" required></label>
        <label>Title <input class="input" name="title" placeholder="Unit 2 · Java collections" maxlength="120" required></label>
        <label>Description <textarea name="description" rows="2" maxlength="500" placeholder="Optional"></textarea></label>
        <label>Format <select name="kind"><option value="link">Link</option>${fileUploadsEnabled ? '<option value="pdf">PDF upload</option>' : ""}</select></label>
        <label data-note-link>HTTPS link <input class="input" name="url" type="url" maxlength="2000" placeholder="https://…" required></label>
        <label data-note-pdf hidden>PDF, up to 10 MB <input class="input" name="pdf" type="file" accept="application/pdf,.pdf" disabled></label>
        <p class="err" role="status" data-note-error></p>
        <div class="row"><button class="link" type="button" data-note-cancel>Cancel</button><button class="btn" type="submit">Publish notes</button></div>
      </form>`, (modal) => {
      const form = modal.querySelector("form");
      const fields = form.elements;
      const error = form.querySelector("[data-note-error]");
      const button = form.querySelector('[type="submit"]');
      form.querySelector("[data-note-cancel]").onclick = closeModal;
      fields.kind.onchange = () => {
        const pdf = fields.kind.value === "pdf";
        form.querySelector("[data-note-link]").hidden = pdf;
        form.querySelector("[data-note-pdf]").hidden = !pdf;
        fields.url.disabled = pdf;
        fields.pdf.disabled = !pdf;
        fields.pdf.required = pdf;
      };
      form.onsubmit = async (event) => {
        event.preventDefault();
        if (button.disabled) return;
        button.disabled = true;
        error.textContent = "";
        let uploaded;
        try {
          const courseCode = fields.courseCode.value.trim().toUpperCase();
          const title = fields.title.value.trim();
          if (!/^[A-Z0-9][A-Z0-9 -]{1,19}$/.test(courseCode) || !title) throw new Error("Enter a course code and a title.");
          const noteRef = doc(collectionRef);
          const kind = fields.kind.value;
          const record = { courseCode, title, kind, description: fields.description.value.trim(),
            ownerId: user.uid, official: isAdmin, createdAt: serverTimestamp() };
          if (kind === "pdf") {
            const file = fields.pdf.files[0];
            if (!file || file.size > MAX_PDF_BYTES || await file.slice(0, 5).text() !== "%PDF-") {
              throw new Error("Choose a PDF file smaller than 10 MB.");
            }
            record.path = `course-notes/${user.uid}/${noteRef.id}/document.pdf`;
            const storage = await pdfStorage(db, record.path);
            await storage.uploadBytes(storage.fileRef, file, { contentType: "application/pdf" });
            uploaded = storage;
          } else {
            record.url = normalizeLink(fields.url.value);
          }
          await setDoc(noteRef, record);
          if (form.isConnected) closeModal();
          toast("Notes published.");
        } catch (failure) {
          if (uploaded) await uploaded.deleteObject(uploaded.fileRef).catch(() => {});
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
    const entry = entries?.find((item) => item.id === (button.dataset.downloadNote || button.dataset.deleteNote));
    if (!entry) return;
    const removing = button.hasAttribute("data-delete-note");
    if (removing && (entry.ownerId !== user.uid && !isAdmin || !confirm("Remove these notes?"))) return;
    button.disabled = true;
    try {
      if (removing) {
        if (entry.kind === "pdf") {
          const { deleteObject, fileRef } = await pdfStorage(db, entry.path);
          await deleteObject(fileRef).catch((error) => { if (error.code !== "storage/object-not-found") throw error; });
        }
        await deleteDoc(doc(collectionRef, entry.id));
        toast("Notes removed.");
      } else {
        const { getBlob, fileRef } = await pdfStorage(db, entry.path);
        const url = URL.createObjectURL(await getBlob(fileRef, MAX_PDF_BYTES));
        const link = document.createElement("a");
        link.href = url;
        link.download = `${entry.title.replace(/[\\/:*?"<>|]/g, "-").trim() || "course-notes"}.pdf`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch (failure) {
      toast(failure.message || "Could not complete the request.");
    } finally {
      button.disabled = false;
    }
  };
}
