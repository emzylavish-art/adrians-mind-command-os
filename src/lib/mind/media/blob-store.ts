import { imageMetadata } from "./image-metadata.ts";
import type { ImagePreparationReceipt, ImageEditLineage } from "./image-metadata.ts";
/**
 * Client-side image blob store (IndexedDB) to keep large data-URLs out of workspace JSON.
 * Backward compatible: messages with only `dataUrl` continue to work without a blobId.
 */

export const MEDIA_BLOB_DB = "amcos.media.blobs.v1";
export const MEDIA_BLOB_STORE = "images";
/** Offload data-URLs at/above this length into the blob store when persisting. */
export const INLINE_OFFLOAD_CHARS = 80_000;

export type MediaBlobStore = {
  put(id: string, dataUrl: string): Promise<void>;
  get(id: string): Promise<string | undefined>;
  delete?(id: string): Promise<void>;
};

export type ImageRef = {
  preparation?: ImagePreparationReceipt;
  lineage?: ImageEditLineage;
  origin?: "attached" | "camera" | "generated" | "edited";
  dataUrl?: string;
  blobId?: string;
  name?: string;
  mime?: string;
  assetId?: string;
  parentAssetId?: string;
  operationId?: string;
  createdAt?: string;
  editPrompt?: string;
  preferred?: boolean;
};


export function isQuotaExceededError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const name = "name" in error ? String((error as { name?: unknown }).name) : "";
  const message = "message" in error ? String((error as { message?: unknown }).message) : "";
  return name === "QuotaExceededError" || /quota/i.test(message);
}

export type CompactResult = { refs: ImageRef[]; degraded: boolean; warning?: string };

export function shouldOffloadDataUrl(dataUrl: string | undefined): boolean {
  return typeof dataUrl === "string" && dataUrl.startsWith("data:image/") && dataUrl.length >= INLINE_OFFLOAD_CHARS;
}

export function newMediaBlobId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return `img_${crypto.randomUUID()}`;
  const bytes = new Uint8Array(12);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(bytes);
    return `img_${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
  }
  throw new Error("Cryptographically secure random source unavailable.");
}

export function createMemoryBlobStore(seed: Record<string, string> = {}): MediaBlobStore & { dump(): Record<string, string> } {
  const map = new Map<string, string>(Object.entries(seed));
  return {
    async put(id, dataUrl) {
      map.set(id, dataUrl);
    },
    async get(id) {
      return map.get(id);
    },
    async delete(id) {
      map.delete(id);
    },
    dump() {
      return Object.fromEntries(map.entries());
    },
  };
}

function openDb(name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB is not available."));
      return;
    }
    const req = indexedDB.open(name, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(MEDIA_BLOB_STORE)) db.createObjectStore(MEDIA_BLOB_STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB open failed."));
  });
}

export function createIndexedDbBlobStore(name = MEDIA_BLOB_DB): MediaBlobStore {
  return {
    async put(id, dataUrl) {
      const db = await openDb(name);
      try { await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(MEDIA_BLOB_STORE, "readwrite");
        tx.objectStore(MEDIA_BLOB_STORE).put(dataUrl, id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error("IndexedDB put failed."));
        tx.onabort = () => reject(tx.error ?? new Error("IndexedDB put aborted."));
      }); } finally { db.close(); }
    },
    async get(id) {
      const db = await openDb(name);
      try { return await new Promise<string | undefined>((resolve, reject) => {
        const tx = db.transaction(MEDIA_BLOB_STORE, "readonly");
        const req = tx.objectStore(MEDIA_BLOB_STORE).get(id);
        req.onsuccess = () => resolve(typeof req.result === "string" ? req.result : undefined);
        req.onerror = () => reject(req.error ?? new Error("IndexedDB get failed."));
        tx.onabort = () => reject(tx.error ?? new Error("IndexedDB get aborted."));
      }); } finally { db.close(); }
    },
    async delete(id) {
      const db = await openDb(name);
      try { await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(MEDIA_BLOB_STORE, "readwrite");
        tx.objectStore(MEDIA_BLOB_STORE).delete(id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error("IndexedDB delete failed."));
        tx.onabort = () => reject(tx.error ?? new Error("IndexedDB delete aborted."));
      }); } finally { db.close(); }
    },
  };
}

/** Legacy reads require references from the verified legacy owner's stored snapshot.
 * Successful migration removes the old bytes only after the scoped write commits. */
export function scopedImageStore(
  scoped: MediaBlobStore,
  legacy: MediaBlobStore,
  allowedLegacyIds: Set<string>,
  remoteGet?: (id: string) => Promise<string | undefined>,
): MediaBlobStore {
  return {
    put: scoped.put,
    delete: scoped.delete,
    async get(id) {
      const own = await scoped.get(id).catch(() => undefined);
      if (own) return own;
      if (/^acct_[a-f0-9]{64}$/.test(id) && remoteGet) {
        const bytes = await remoteGet(id);
        if (bytes) {
          await scoped.put(id, bytes).catch(() => {});
          return bytes;
        }
      }
      if (!allowedLegacyIds.has(id)) return undefined;
      const bytes = await legacy.get(id);
      if (!bytes) return undefined;
      try {
        await scoped.put(id, bytes);
        await legacy.delete?.(id);
        allowedLegacyIds.delete(id);
      } catch { /* Original bytes remain recoverable after interrupted migration. */ }
      return bytes;
    },
  };
}

/** Account blobs never fall back to the unowned legacy database. Legacy inline pixels still migrate normally. */
export function accountImageStore(owner: string | null, remoteGet?: (id: string) => Promise<string | undefined>) {
  const name = MEDIA_BLOB_DB + ".owner." + encodeURIComponent(owner ?? "");
  const scoped = createIndexedDbBlobStore(name);
  return {
    put: scoped.put,
    getOwned: scoped.get,
    async get(id: string) {
      return await scoped.get(id) ?? (owner && /^acct_[a-f0-9]{64}$/.test(id) ? remoteGet?.(id) : undefined);
    },
    async clear() {
      if (typeof indexedDB === "undefined") return;
      await new Promise<void>((resolve, reject) => {
        const request = indexedDB.deleteDatabase(name);
        request.onsuccess = () => resolve();
        request.onerror = () => reject(request.error);
        request.onblocked = () => reject(new Error("Another tab is using the image store."));
      });
    },
  };
}

/** Ensure runtime images have dataUrl when a blobId is present. */
export async function hydrateImageRefs(images: ImageRef[] | undefined, store: MediaBlobStore): Promise<ImageRef[]> {
  if (!images?.length) return [];
  const out: ImageRef[] = [];
  for (const image of images) {
    if (image.dataUrl && image.dataUrl.startsWith("data:image/")) {
      out.push({ ...image });
      continue;
    }
    if (image.blobId) {
      try {
        const dataUrl = await store.get(image.blobId);
        if (dataUrl) {
          out.push({ ...image, dataUrl });
          continue;
        }
        // Missing blob on reload — keep the ref so UI can show an honest placeholder.
        out.push({ blobId: image.blobId, name: image.name, mime: image.mime, ...(image.origin ? { origin: image.origin } : {}), ...imageMetadata(image) });
        continue;
      } catch {
        out.push({ blobId: image.blobId, name: image.name, mime: image.mime, ...(image.origin ? { origin: image.origin } : {}), ...imageMetadata(image) });
        continue;
      }
    }
    // Preserve unknown/legacy shapes without inventing pixels.
    out.push({ ...image });
  }
  return out;
}

/**
 * Persist large inline images into the blob store and return compact refs
 * (blobId + name/mime, dataUrl omitted when offloaded).
 */
export async function compactImageRefs(images: ImageRef[] | undefined, store: MediaBlobStore): Promise<ImageRef[]> {
  if (!images?.length) return [];
  const out: ImageRef[] = [];
  for (const image of images) {
    if (image.blobId && image.dataUrl && shouldOffloadDataUrl(image.dataUrl)) {
      try {
        await store.put(image.blobId, image.dataUrl);
        out.push({ blobId: image.blobId, name: image.name, mime: image.mime, ...(image.origin ? { origin: image.origin } : {}), ...imageMetadata(image) });
      } catch (error) {
        // Quota / private mode — keep inline rather than lose the image.
        out.push({ dataUrl: image.dataUrl, blobId: image.blobId, name: image.name, mime: image.mime, ...(image.origin ? { origin: image.origin } : {}), ...imageMetadata(image) });
        if (!isQuotaExceededError(error)) {
          /* still degraded */
        }
      }
      continue;
    }
    if (!image.blobId && shouldOffloadDataUrl(image.dataUrl)) {
      const blobId = newMediaBlobId();
      try {
        await store.put(blobId, image.dataUrl!);
        out.push({ blobId, name: image.name, mime: image.mime, ...(image.origin ? { origin: image.origin } : {}), ...imageMetadata(image) });
      } catch {
        out.push({ dataUrl: image.dataUrl, name: image.name, mime: image.mime, ...(image.origin ? { origin: image.origin } : {}), ...imageMetadata(image) });
      }
      continue;
    }
    // Small / already-compact / legacy inline-only
    if (image.dataUrl) out.push({ dataUrl: image.dataUrl, blobId: image.blobId, name: image.name, mime: image.mime, ...(image.origin ? { origin: image.origin } : {}), ...imageMetadata(image) });
    else if (image.blobId) out.push({ blobId: image.blobId, name: image.name, mime: image.mime, ...(image.origin ? { origin: image.origin } : {}), ...imageMetadata(image) });
  }
  return out;
}

export async function hydrateWorkspaceImages<T extends { chats: { messages: { images?: ImageRef[] }[] }[] }>(
  workspace: T,
  store: MediaBlobStore,
): Promise<T> {
  const chats = [];
  for (const chat of workspace.chats) {
    const messages = [];
    for (const msg of chat.messages) {
      if (!msg.images?.length) {
        messages.push(msg);
        continue;
      }
      messages.push({ ...msg, images: await hydrateImageRefs(msg.images, store) });
    }
    chats.push({ ...chat, messages });
  }
  return { ...workspace, chats };
}

export async function compactWorkspaceImages<T extends { chats: { messages: { images?: ImageRef[] }[] }[] }>(
  workspace: T,
  store: MediaBlobStore,
): Promise<T> {
  const chats = [];
  for (const chat of workspace.chats) {
    const messages = [];
    for (const msg of chat.messages) {
      if (!msg.images?.length) {
        messages.push(msg);
        continue;
      }
      messages.push({ ...msg, images: await compactImageRefs(msg.images, store) });
    }
    chats.push({ ...chat, messages });
  }
  return { ...workspace, chats };
}

/** For export: prefer hydrated dataUrl; fall back to blob lookup. */
export async function imagesForExport(images: ImageRef[] | undefined, store: MediaBlobStore): Promise<{ dataUrl: string; name?: string | null }[]> {
  const hydrated = await hydrateImageRefs(images, store);
  return hydrated
    .filter((image): image is ImageRef & { dataUrl: string } => typeof image.dataUrl === "string" && image.dataUrl.startsWith("data:image/"))
    .map((image) => ({ dataUrl: image.dataUrl, name: image.name ?? null, ...(image.origin ? { origin: image.origin } : {}), ...imageMetadata(image) }));
}

/** Prefer IndexedDB; fall back to memory when private mode / no IDB. */
export function tryCreateIndexedDbBlobStore(): MediaBlobStore {
  if (typeof indexedDB === "undefined") return createMemoryBlobStore();
  try {
    return createIndexedDbBlobStore();
  } catch {
    return createMemoryBlobStore();
  }
}
