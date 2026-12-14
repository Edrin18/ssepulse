import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { pipeline } from "node:stream/promises";

export const MAX_PDF_BYTES = 20 * 1024 * 1024;
const PDF_MAGIC = Buffer.from("%PDF-");

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function json(response, status, body) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

function noteField(headers, name) {
  try {
    return decodeURIComponent(headers[name] || "").trim();
  } catch {
    throw new HttpError(400, "Invalid note details.");
  }
}

async function readPdf(request, maxBytes) {
  if (request.headers["content-type"] !== "application/pdf") {
    throw new HttpError(415, "Choose a PDF file.");
  }
  const length = Number(request.headers["content-length"]);
  if (length > maxBytes) throw new HttpError(413, "This PDF exceeds the upload limit.");

  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxBytes) throw new HttpError(413, "This PDF exceeds the upload limit.");
    chunks.push(chunk);
  }
  const pdf = Buffer.concat(chunks, size);
  if (!pdf.subarray(0, PDF_MAGIC.length).equals(PDF_MAGIC)) {
    throw new HttpError(400, "Choose a valid PDF file.");
  }
  return pdf;
}

function visibleNote(note, uid, isAdmin) {
  const { id, courseCode, title, description, sizeBytes, createdAt, ownerId } = note;
  return { id, courseCode, title, description, sizeBytes, createdAt, canRemove: isAdmin || ownerId === uid };
}

export function createNotesServer({ auth, notes, storage, origins, maxPdfBytes = MAX_PDF_BYTES }) {
  let uploads = 0;
  const deleting = new Set();

  return createServer({ requestTimeout: 120_000 }, async (request, response) => {
    response.setHeader("Cache-Control", "private, no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Vary", "Origin");
    response.setTimeout(120_000, () => response.destroy());

    try {
      const path = new URL(request.url, "http://localhost").pathname;
      if (path === "/health" && request.method === "GET") return json(response, 200, { ok: true });

      const origin = request.headers.origin;
      if (origin) {
        if (!origins.has(origin)) throw new HttpError(403, "This site is not allowed to access course notes.");
        response.setHeader("Access-Control-Allow-Origin", origin);
      }
      if (request.method === "OPTIONS") {
        response.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
        response.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type, X-Note-Course, X-Note-Title, X-Note-Description");
        response.writeHead(204);
        return response.end();
      }

      const match = /^\/notes\/([a-f0-9-]{36})(\/pdf)?$/.exec(path);
      if (path !== "/notes" && !match) throw new HttpError(404, "Page not found.");
      const token = /^Bearer (\S+)$/i.exec(request.headers.authorization || "")?.[1];
      if (!token) throw new HttpError(401, "Sign in to Campus Pulse first.");

      let uid;
      try {
        ({ uid } = await auth.verifyIdToken(token));
        if (!uid || uid.includes("/")) throw new Error("Invalid UID");
      } catch {
        throw new HttpError(401, "Sign in to Campus Pulse again.");
      }

      if (path === "/notes" && request.method === "GET") {
        const [entries, isAdmin] = await Promise.all([notes.list(), notes.isAdmin(uid)]);
        return json(response, 200, entries.map((entry) => visibleNote(entry, uid, isAdmin)));
      }

      if (path === "/notes" && request.method === "POST") {
        if (uploads >= 2) throw new HttpError(429, "Other PDFs are uploading. Try again shortly.");
        uploads += 1;
        try {
          const courseCode = noteField(request.headers, "x-note-course").toUpperCase();
          const title = noteField(request.headers, "x-note-title");
          const description = noteField(request.headers, "x-note-description");
          if (!/^[A-Z0-9][A-Z0-9 -]{1,19}$/.test(courseCode) || !title || title.length > 120 || description.length > 500) {
            throw new HttpError(400, "Enter a valid course code, title and description.");
          }
          const pdf = await readPdf(request, maxPdfBytes);
          const id = randomUUID();
          const fileName = id + ".pdf";
          await storage.put(fileName, pdf);
          const note = { id, fileName, courseCode, title, description, sizeBytes: pdf.length, ownerId: uid, createdAt: Date.now() };
          try {
            await notes.create(note);
          } catch (error) {
            // A failed response can occur after Firestore receives the write.
            try {
              if (await notes.get(id)) return json(response, 201, visibleNote(note, uid, false));
              await storage.remove(fileName);
            } catch {
              console.error("Could not verify or clean up a failed note upload.");
            }
            throw error;
          }
          return json(response, 201, visibleNote(note, uid, false));
        } finally {
          uploads -= 1;
        }
      }

      const download = match?.[2] && request.method === "GET";
      const remove = match && !match[2] && request.method === "DELETE";
      if (!download && !remove) throw new HttpError(405, "Method not allowed.");

      const id = match[1];
      if (remove && deleting.has(id)) throw new HttpError(409, "Removal is already in progress.");
      if (remove) deleting.add(id);
      try {
        const note = await notes.get(id);
        if (!note) throw new HttpError(404, "This note no longer exists.");

        if (download) {
          const pdf = await storage.download(note.fileName);
          if (!pdf) throw new HttpError(404, "This PDF is no longer available.");
          response.writeHead(200, {
            "Content-Type": "application/pdf",
            "Content-Length": note.sizeBytes,
            "Content-Disposition": 'attachment; filename="course-notes.pdf"',
          });
          return await pipeline(pdf, response);
        }

        if (note.ownerId !== uid && !await notes.isAdmin(uid)) {
          throw new HttpError(403, "Only the uploader or an admin can remove this note.");
        }
        await storage.remove(note.fileName);
        await notes.remove(id);
        response.writeHead(204);
        return response.end();
      } finally {
        if (remove) deleting.delete(id);
      }
    } catch (error) {
      if (!(error instanceof HttpError)) console.error("Notes API operation failed:", request.method, error?.code || error?.name);
      if (response.headersSent || response.destroyed) {
        response.destroy();
        return;
      }
      if (!request.complete) {
        response.setHeader("Connection", "close");
        request.resume();
      }
      if (error instanceof HttpError) return json(response, error.status, { error: error.message });
      return json(response, 502, { error: "The notes storage is unavailable. Try again shortly." });
    }
  });
}
