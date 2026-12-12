export interface StoredSheetPhoto {
  resultId: string;
  examId: string;
  studentName: string;
  dataUrl: string;
  savedAtMs: number;
}

const DB_NAME = 'prova_flash_photos_db';
const DB_VERSION = 1;
const STORE_NAME = 'sheet_photos';

function openPhotoDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB indisponível neste navegador.'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'resultId' });
        store.createIndex('examId', 'examId', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Erro ao abrir banco local de fotos.'));
  });
}

export async function saveSheetPhoto(
  resultId: string,
  examId: string,
  dataUrl: string,
  studentName = ''
): Promise<void> {
  if (!resultId || !dataUrl) return;
  try {
    const db = await openPhotoDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const record: StoredSheetPhoto = {
        resultId,
        examId,
        studentName,
        dataUrl,
        savedAtMs: Date.now(),
      };
      store.put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // ignore storage failures so grade saving still succeeds
  }
}

export async function getSheetPhoto(resultId: string): Promise<StoredSheetPhoto | null> {
  if (!resultId) return null;
  try {
    const db = await openPhotoDb();
    const record = await new Promise<StoredSheetPhoto | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(resultId);
      req.onsuccess = () => resolve((req.result as StoredSheetPhoto) || null);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return record;
  } catch {
    return null;
  }
}

export async function getExamPhotoIds(examId: string): Promise<Set<string>> {
  const ids = new Set<string>();
  if (!examId) return ids;
  try {
    const db = await openPhotoDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const index = store.index('examId');
      const req = index.getAllKeys(IDBKeyRange.only(examId));
      req.onsuccess = () => {
        for (const key of req.result) {
          if (typeof key === 'string') ids.add(key);
        }
        resolve();
      };
      req.onerror = () => reject(req.error);
    });
    db.close();
  } catch {
    // ignore
  }
  return ids;
}

export async function deleteSheetPhoto(resultId: string): Promise<void> {
  if (!resultId) return;
  try {
    const db = await openPhotoDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(resultId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // ignore
  }
}

export async function deleteExamSheetPhotos(examId: string): Promise<void> {
  if (!examId) return;
  try {
    const db = await openPhotoDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const index = store.index('examId');
      const req = index.getAllKeys(IDBKeyRange.only(examId));
      req.onsuccess = () => {
        for (const key of req.result) {
          store.delete(key);
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // ignore
  }
}
