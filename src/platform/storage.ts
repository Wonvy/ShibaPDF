// Upgraded Per-Document IndexedDB Workspace Storage (Avoids Re-Writing All Source PDFs on Minor Edits)

const DB_NAME = "ShibaPDF_WorkspaceDB_v2";
const DB_VERSION = 1;
const META_STORE = "meta";
const DOC_STORE = "docs";
const META_KEY = "active_workspace";

export interface StoredDocBinary {
  id: string;
  name: string;
  size: number;
  rawBytes: Uint8Array;
}

export interface WorkspaceMetaSnapshot {
  version: number;
  savedAt: number;
  docOrder: string[];
  pages: unknown[];
  annotations: unknown[];
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB unavailable"));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (ev) => {
      const db = (ev.target as IDBOpenDBRequest).result;
      if (!db.objectStoreNames.contains(META_STORE)) {
        db.createObjectStore(META_STORE);
      }
      if (!db.objectStoreNames.contains(DOC_STORE)) {
        db.createObjectStore(DOC_STORE, { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error || new Error("Failed to open IndexedDB"));
    };
  });
  return dbPromise;
}

export async function saveSourceDocBinary(doc: StoredDocBinary): Promise<boolean> {
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(DOC_STORE, "readwrite");
      tx.objectStore(DOC_STORE).put(doc);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    console.warn("[ShibaStorage] Failed to save doc binary:", err);
    return false;
  }
}

export async function deleteSourceDocBinary(docId: string): Promise<boolean> {
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(DOC_STORE, "readwrite");
      tx.objectStore(DOC_STORE).delete(docId);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    return false;
  }
}

export async function saveWorkspaceMeta(meta: WorkspaceMetaSnapshot): Promise<boolean> {
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(META_STORE, "readwrite");
      tx.objectStore(META_STORE).put(meta, META_KEY);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    console.warn("[ShibaStorage] Failed to save workspace meta:", err);
    return false;
  }
}

export async function loadWorkspaceFull(): Promise<{
  meta: WorkspaceMetaSnapshot | null;
  docs: StoredDocBinary[];
}> {
  try {
    const db = await openDb();
    const meta = await new Promise<WorkspaceMetaSnapshot | null>((resolve, reject) => {
      const tx = db.transaction(META_STORE, "readonly");
      const req = tx.objectStore(META_STORE).get(META_KEY);
      req.onsuccess = () => resolve((req.result as WorkspaceMetaSnapshot) || null);
      req.onerror = () => reject(req.error);
    });
    if (!meta) return { meta: null, docs: [] };

    const docs = await new Promise<StoredDocBinary[]>((resolve, reject) => {
      const tx = db.transaction(DOC_STORE, "readonly");
      const req = tx.objectStore(DOC_STORE).getAll();
      req.onsuccess = () => resolve((req.result as StoredDocBinary[]) || []);
      req.onerror = () => reject(req.error);
    });
    return { meta, docs };
  } catch {
    return { meta: null, docs: [] };
  }
}

export async function clearWorkspaceStorage(): Promise<boolean> {
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction([META_STORE, DOC_STORE], "readwrite");
      tx.objectStore(META_STORE).delete(META_KEY);
      tx.objectStore(DOC_STORE).clear();
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    return false;
  }
}
