import { cert, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";
import { Storage } from "megajs";
import { createNotesServer } from "./server.mjs";
import { makeTotp } from "./totp.mjs";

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

const email = required("MEGA_EMAIL").trim();
const password = required("MEGA_PASSWORD");
const folderName = process.env.MEGA_FOLDER?.trim() || "CampusPulse Notes";
const setupKey = process.env.MEGA_TOTP_SECRET?.trim();
if (setupKey) makeTotp(setupKey);
const origins = new Set(required("ALLOWED_ORIGINS").split(",").map((origin) => new URL(origin.trim()).origin));
const app = initializeApp({ credential: firebaseCredential() });
const db = getFirestore(app);
const collection = db.collection("megaCourseNotes");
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

let session;
function megaSession() {
  if (!session) {
    const client = new Storage({
      email,
      password,
      secondFactorCode: setupKey ? makeTotp(setupKey) : undefined,
    });
    const connected = client.ready.catch((error) => {
      if (session === connected) session = undefined;
      throw error;
    });
    client.api.on("error", () => {
      if (session === connected) session = undefined;
    });
    session = connected;
  }
  return session;
}

async function notesFolder() {
  const client = await megaSession();
  const folders = client.root.children.filter((node) => node.directory && node.name === folderName);
  if (folders.length !== 1) throw new Error("MEGA folder missing or duplicated in Cloud Drive.");
  return folders[0];
}

async function findPdf(fileName) {
  const folder = await notesFolder();
  return folder.children.find((node) => !node.directory && node.name === fileName);
}

const storage = {
  async put(fileName, pdf) {
    const folder = await notesFolder();
    await folder.upload({ name: fileName, size: pdf.length, forceHttps: true }, pdf).complete;
  },
  async download(fileName) {
    return (await findPdf(fileName))?.download({ forceHttps: true });
  },
  async remove(fileName) {
    const file = await findPdf(fileName);
    try {
      await file?.delete(true);
    } catch (error) {
      if (!error.message?.startsWith("ENOENT (-9)")) throw error;
    }
  },
};

const port = Number(process.env.PORT || 3000);
createNotesServer({ auth, notes, storage, origins }).listen(port, "0.0.0.0", () => {
  console.log("Campus Pulse Notes API listening on port " + port);
});
