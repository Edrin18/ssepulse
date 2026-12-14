import { Readable } from "node:stream";

const DRIVE = "https://www.googleapis.com/drive/v3/files";
const UPLOAD = "https://www.googleapis.com/upload/drive/v3/files";
const TOKEN = "https://oauth2.googleapis.com/token";

async function check(response, operation) {
  if (response.ok) return response;
  await response.body?.cancel().catch(() => {});
  const error = new Error(operation + " failed");
  error.code = "DRIVE_" + operation + "_" + response.status;
  throw error;
}

export function createDriveStorage({ clientId, clientSecret, refreshToken, folderId, fetchImpl = fetch }) {
  let cached;
  let refreshing;

  async function getToken() {
    if (cached && cached.expiry > Date.now()) return cached.value;
    refreshing ??= (async () => {
      const response = await check(await fetchImpl(TOKEN, {
        method: "POST",
        body: new URLSearchParams({
          grant_type: "refresh_token",
          client_id: clientId,
          client_secret: clientSecret,
          refresh_token: refreshToken,
        }),
        signal: AbortSignal.timeout(15_000),
      }), "TOKEN");
      const data = await response.json();
      if (!data.access_token || !Number.isFinite(data.expires_in)) throw new Error("Invalid Drive token response");
      cached = { value: data.access_token, expiry: Date.now() + (data.expires_in - 60) * 1000 };
      return cached.value;
    })().finally(() => { refreshing = undefined; });
    return refreshing;
  }

  async function request(url, options = {}) {
    const token = await getToken();
    const response = await fetchImpl(url, {
      ...options,
      headers: { ...options.headers, Authorization: "Bearer " + token },
      redirect: "error",
      signal: AbortSignal.timeout(90_000),
    });
    if (response.status === 401 && cached?.value === token) cached = undefined;
    return response;
  }

  return {
    async put(name, pdf) {
      const session = await check(await request(UPLOAD + "?uploadType=resumable&fields=id", {
        method: "POST",
        headers: {
          "Content-Type": "application/json; charset=UTF-8",
          "X-Upload-Content-Type": "application/pdf",
          "X-Upload-Content-Length": String(pdf.length),
        },
        body: JSON.stringify({ name, mimeType: "application/pdf", parents: [folderId] }),
      }), "START_UPLOAD");
      const location = session.headers.get("location");
      await session.body?.cancel().catch(() => {});
      const url = location && new URL(location);
      if (!url || url.origin !== "https://www.googleapis.com" ||
          url.pathname !== "/upload/drive/v3/files" || !url.searchParams.has("upload_id")) {
        throw new Error("Invalid Drive upload session");
      }
      const result = await check(await request(url, {
        method: "PUT",
        headers: { "Content-Type": "application/pdf", "Content-Length": String(pdf.length) },
        body: pdf,
      }), "UPLOAD");
      const { id } = await result.json();
      if (typeof id !== "string" || !id) throw new Error("Missing Drive file ID");
      return id;
    },

    async download(id) {
      const response = await request(DRIVE + "/" + encodeURIComponent(id) + "?alt=media");
      if (response.status === 404) {
        await response.body?.cancel().catch(() => {});
        return undefined;
      }
      await check(response, "DOWNLOAD");
      if (!response.body) throw new Error("Missing Drive file body");
      return Readable.fromWeb(response.body);
    },

    async remove(id) {
      const response = await request(DRIVE + "/" + encodeURIComponent(id), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ trashed: true }),
      });
      if (response.status !== 404) await check(response, "TRASH");
      await response.body?.cancel().catch(() => {});
    },
  };
}
