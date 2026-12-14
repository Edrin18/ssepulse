import assert from "node:assert/strict";
import { buffer } from "node:stream/consumers";
import test from "node:test";
import { createDriveStorage } from "./drive-storage.mjs";

test("Drive adapter authorizes once, uploads a private PDF, streams it, and moves it to trash", async () => {
  const bytes = Buffer.from("%PDF-1.7\nexample");
  let tokenRequests = 0;
  let trashed = false;
  const session = "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=test";
  const drive = createDriveStorage({
    clientId: "test-client", clientSecret: "test-secret", refreshToken: "test-refresh", folderId: "test-folder",
    async fetchImpl(input, options) {
      const url = new URL(input);
      if (url.origin === "https://oauth2.googleapis.com") {
        tokenRequests += 1;
        assert.equal(options.body.get("refresh_token"), "test-refresh");
        return Response.json({ access_token: "test-access", expires_in: 3600 });
      }
      assert.equal(options.headers.Authorization, "Bearer test-access");
      assert.equal(options.redirect, "error");
      if (options.method === "POST") {
        assert.equal(url.searchParams.get("uploadType"), "resumable");
        assert.equal(options.headers["X-Upload-Content-Length"], String(bytes.length));
        assert.deepEqual(JSON.parse(options.body), {
          name: "example.pdf", mimeType: "application/pdf", parents: ["test-folder"],
        });
        return new Response(null, { headers: { Location: session } });
      }
      if (options.method === "PUT") {
        assert.equal(String(url), session);
        assert.deepEqual(options.body, bytes);
        return Response.json({ id: "drive-file-id" });
      }
      assert.equal(url.pathname, "/drive/v3/files/drive-file-id");
      if (options.method === "PATCH") {
        assert.deepEqual(JSON.parse(options.body), { trashed: true });
        trashed = true;
        return Response.json({});
      }
      assert.equal(url.searchParams.get("alt"), "media");
      return trashed ? new Response(null, { status: 404 }) : new Response(bytes);
    },
  });
  const id = await drive.put("example.pdf", bytes);
  assert.equal(id, "drive-file-id");
  assert.deepEqual(await buffer(await drive.download(id)), bytes);
  await drive.remove(id);
  assert.equal(await drive.download(id), undefined);
  assert.equal(tokenRequests, 1);
});
