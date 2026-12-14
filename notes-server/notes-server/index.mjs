import { cert, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";
import { createDriveStorage } from "./drive-storage.mjs";
import { createNotesServer } from "./server.mjs";

function required(name) {
  const value = process.env[name];
  if (!value?.trim()) throw new Error("Missing environment variable " + name);
  return value;
}

function firebaseCredential() {
  const name = "FIREBASE_SERVICE_ACCOUNT_JSON";
  const value = required(name);
  try {
    return cert(JSON.parse(value));
  } catch {
    throw new Error(name + " must contain a valid Firebase service account JSON.");
  }
}

const storage = createDriveStorage({
  clientId: required("DRIVE_CLIENT_ID"),
  clientSecret: required("DRIVE_CLIENT_SECRET"),
  refreshToken: required("DRIVE_REFRESH_TOKEN"),
  folderId: required("DRIVE_FOLDER_ID"),
});
const origins = new Set(required("ALLOWED_ORIGINS").split(",").map((origin) => new URL(origin.trim()).origin));
const app = initializeApp({ credential: firebaseCredential() });
const db = getFirestore(app);
const collection = db.collection("driveCourseNotes");
const auth = getAuth(app);

const notes = {
  async list() {
    const result = await collection.orderBy("createdAt", "desc").get();
    return result.docs.map((entry) => entry.data());
  },
  async get(id) {
    return (await collection.doc(id).get()).data();
  },
  async create(note) {
    await collection.doc(note.id).create(note);
  },
  async remove(id) {
    await collection.doc(id).delete();
  },
  async isAdmin(uid) {
    return (await db.collection("admins").doc(uid).get()).exists;
  },
};

const port = Number(process.env.PORT || 3000);
createNotesServer({ auth, notes, storage, origins }).listen(port, "0.0.0.0", () => {
  console.log("Campus Pulse Notes API listening on port " + port);
});
