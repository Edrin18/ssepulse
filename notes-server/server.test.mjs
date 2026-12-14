import assert from "node:assert/strict";
import { Readable } from "node:stream";
import test from "node:test";
import { createNotesServer } from "./server.mjs";
import { makeTotp } from "./totp.mjs";

test("MEGA authenticator code matches the RFC 6238 SHA-1 test vector", () => {
  assert.equal(makeTotp("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", 59000), "287082");
});

test("Notes API authorizes uploads, direct downloads and removals", async (t) => {
  const records = new Map();
  const files = new Map();
  const origin = "https://ssepulse.onrender.com";
  let createFails = false;
  const server = createNotesServer({
    origins: new Set([origin]),
    maxPdfBytes: 40,
    auth: {
      async verifyIdToken(token) {
        assert.ok(["student", "other", "admin"].includes(token));
        return { uid: token };
      },
    },
    notes: {
      async list() { return [...records.values()]; },
      async get(id) { return records.get(id); },
      async create(note) {
        if (createFails) throw new Error("test write failure");
        records.set(note.id, note);
      },
      async remove(id) { records.delete(id); },
      async isAdmin(uid) { return uid === "admin"; },
    },
    storage: {
      async put(name, pdf) { files.set(name, pdf); },
      async download(name) {
        return files.has(name) ? Readable.from([files.get(name)]) : undefined;
      },
      async remove(name) { files.delete(name); },
    },
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const base = "http://127.0.0.1:" + server.address().port;
  function request(path, token, options = {}) {
    return fetch(base + path, {
      ...options,
      headers: { Origin: origin, ...(token && { Authorization: "Bearer " + token }), ...options.headers },
    });
  }

  assert.equal((await request("/health")).status, 200);
  assert.equal((await request("/notes")).status, 401);
  assert.equal((await request("/notes", "invalid")).status, 401);
  assert.equal((await request("/notes", "student", { headers: { Origin: "https://example.com" } })).status, 403);
  const preflight = await request("/notes", null, { method: "OPTIONS" });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), origin);
  const body = Buffer.from("%PDF-1.7\nmock PDF\n%%EOF");
  const upload = {
    method: "POST",
    headers: { "Content-Type": "application/pdf", "X-Note-Course": "CSA0921", "X-Note-Title": encodeURIComponent("Java · யூனிட் 2") },
    body,
  };
  assert.equal((await request("/notes", "student", { ...upload, body: "invalid PDF" })).status, 400);
  assert.equal((await request("/notes", "student", { ...upload, body: Buffer.alloc(41) })).status, 413);
  assert.equal((await request("/notes", "student", { ...upload, body: Readable.toWeb(Readable.from([Buffer.alloc(41)])), duplex: "half" })).status, 413);

  createFails = true;
  assert.equal((await request("/notes", "student", upload)).status, 502);
  assert.equal(files.size, 0);
  createFails = false;
  const response = await request("/notes", "student", upload);
  assert.equal(response.status, 201);
  const note = await response.json();
  assert.equal(note.title, "Java · யூனிட் 2");
  assert.equal(note.canRemove, false);
  const path = "/notes/" + note.id;
  assert.equal((await request(path + "/pdf")).status, 401);
  const download = await request(path + "/pdf", "other");
  assert.equal(download.status, 200);
  assert.match(download.headers.get("content-disposition"), /^attachment;/);
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), body);

  const listing = await (await request("/notes", "other")).json();
  assert.deepEqual(listing, [{ ...note, canRemove: false }]);
  assert.equal("fileName" in listing[0], false);
  assert.equal("ownerId" in listing[0], false);
  const adminListing = await (await request("/notes", "admin")).json();
  assert.equal(adminListing[0].canRemove, true);
  assert.equal((await request(path, "other", { method: "DELETE" })).status, 403);
  assert.equal((await request(path, "student", { method: "DELETE" })).status, 403);
  assert.equal((await request(path + "/pdf", "student")).status, 200);
  assert.equal((await request(path, "admin", { method: "DELETE" })).status, 204);
  assert.equal((await request(path + "/pdf", "student")).status, 404);

  const second = await (await request("/notes", "admin", upload)).json();
  assert.equal(second.canRemove, true);
  assert.equal((await request("/notes/" + second.id, "admin", { method: "DELETE" })).status, 204);
  assert.equal(files.size, 0);
});
