import { Bytes, collection, doc, getDoc, limit, onSnapshot, orderBy, query, serverTimestamp, writeBatch } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { esc } from "./util.js";

const MAX_PDF_BYTES = 900 * 1024;

export function renderCourseNotes({ db, user, isAdmin, view, openModal, closeModal, toast, subscribe }) {
  const collectionRef = collection(db, "courseNotes");
  let entries = [];
  let loading = true, failed = false;
  view.innerHTML = `<div class="row"><div><h1>Course notes</h1>
    <p class="sub">Find study material by course code or title.</p></div>
    <button class="btn" type="button" data-add-note hidden>+ Upload PDF</button></div>
    <input class="input" type="search" data-search-notes placeholder="Search courses, e.g. CSA0921" aria-label="Search courses">
    <div class="notes-grid" data-notes-list aria-live="polite"><p class="empty">Loading notes…</p></div>`;
  const list = view.querySelector("[data-notes-list]");
  const search = view.querySelector("[data-search-notes]");
  const add = view.querySelector("[data-add-note]");

  function draw() {
    if (!list.isConnected) return;
    const term = search.value.trim().toLowerCase();
    const filtered = entries.filter((entry) => `${entry.courseCode} ${entry.title}`.toLowerCase().includes(term));
    const cards = filtered.map((entry) => `<article class="card"><span class="tag">${esc(entry.courseCode)}</span>
        <h3>${esc(entry.title)}</h3>
        ${entry.description ? `<p class="muted pre notes-meta">${esc(entry.description)}</p>` : ""}
        <div class="row notes-meta">
          <button class="btn" type="button" data-download-note="${esc(entry.id)}">Download PDF</button>
          ${entry.ownerId === user.uid || isAdmin ? `<button class="link danger" type="button" data-delete-note="${esc(entry.id)}">Remove</button>` : ""}
        </div></article>`).join("");
    const emptyMessage = loading ? "Loading notes…" : failed ? "Could not load notes." : term ? "No notes match your search." : "No notes shared yet.";
    list.innerHTML = cards || `<p class="empty">${emptyMessage}</p>`;
  }

  search.addEventListener("input", draw);
  subscribe(onSnapshot(query(collectionRef, orderBy("createdAt", "desc"), limit(150)), (snapshot) => {
    entries = snapshot.docs.map((item) => ({ ...item.data(), id: item.id }))
      .filter((item) => item.kind === "pdf" && Number.isInteger(item.sizeBytes));
    loading = false;
    failed = false;
    add.hidden = false;
    draw();
  }, () => {
    loading = false;
    failed = true;
    add.hidden = true;
    draw();
  }));

  add.onclick = () => {
    openModal(`<h2>Upload notes</h2>
      <form class="notes-form">
        <label>Course code <input class="input" name="courseCode" placeholder="CSA0921" maxlength="20" autocapitalize="characters" required></label>
        <label>Title <input class="input" name="title" placeholder="Unit 2 · Java collections" maxlength="120" required></label>
        <label>Description <textarea name="description" rows="2" maxlength="500" placeholder="Optional"></textarea></label>
        <label>PDF, up to 900 KB <input class="input" name="pdf" type="file" accept="application/pdf,.pdf" required></label>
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
          if (!file || file.size > MAX_PDF_BYTES || await file.slice(0, 5).text() !== "%PDF-") {
            throw new Error("Choose a valid PDF file up to 900 KB.");
          }
          const noteRef = doc(collectionRef);
          const bytes = Bytes.fromUint8Array(new Uint8Array(await file.arrayBuffer()));
          const batch = writeBatch(db);
          batch.set(noteRef, { courseCode, title, kind: "pdf", description: fields.description.value.trim(),
            ownerId: user.uid, official: isAdmin, sizeBytes: file.size, createdAt: serverTimestamp() });
          batch.set(doc(noteRef, "files", "pdf"), { bytes });
          await batch.commit();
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
    const entry = entries.find((item) => item.id === (button.dataset.downloadNote || button.dataset.deleteNote));
    if (!entry) return;
    const removing = button.hasAttribute("data-delete-note");
    if (removing && (entry.ownerId !== user.uid && !isAdmin || !confirm("Remove these notes?"))) return;
    button.disabled = true;
    try {
      const noteRef = doc(collectionRef, entry.id);
      const fileRef = doc(noteRef, "files", "pdf");
      if (removing) {
        const batch = writeBatch(db);
        batch.delete(fileRef);
        batch.delete(noteRef);
        await batch.commit();
        toast("Notes removed.");
      } else {
        const stored = (await getDoc(fileRef)).data()?.bytes;
        if (!stored) throw new Error("This PDF is no longer available.");
        const url = URL.createObjectURL(new Blob([stored.toUint8Array()], { type: "application/pdf" }));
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
