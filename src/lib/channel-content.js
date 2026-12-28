/**
 * Istruzioni, file, memoria e allegati dei canali (/v1/code/channels/…).
 * Solo lettura: anche i POST (files:list, files:open) non modificano nulla.
 */

import { claudeFetchJson, claudeFetchBytes, gap, sleep, throwIfAborted } from "./api.js";

const PAGE_LIMIT = 500;
const MAX_FOLDERS = 2000;
const MAX_PARALLEL = 10;
const RATE_LIMIT_WAIT_MS = 15_000;

let parallel = MAX_PARALLEL;
/** Coda delle richieste da ripetere, una dopo l'altra. */
let retries = Promise.resolve();

/** Quante richieste di file tenere aperte insieme. */
export const parallelReads = () => parallel;

/** Se Claude limita le richieste (429), aspetta e prosegue una alla volta. */
async function postJson(path, body, signal) {
  const send = () => claudeFetchJson(path, { signal, method: "POST", body, viaPage: true });
  try {
    return await send();
  } catch (err) {
    if (err?.status !== 429) throw err;
    parallel = 1;
    const resumeAt = Date.now() + RATE_LIMIT_WAIT_MS;
    const retry = retries.then(async () => {
      await sleep(Math.max(0, resumeAt - Date.now()), signal);
      return send();
    });
    retries = retry.catch(() => {});
    return retry;
  }
}

function base64ToBytes(value) {
  const bin = atob(value);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * @returns {Promise<string | null>} null se la risposta non contiene il campo:
 * in quel caso le istruzioni già su disco vanno tenute.
 */
export async function fetchChannelInstructions(channelId, signal) {
  const body = await claudeFetchJson(`/v1/code/channels/${channelId}/config`, { signal });
  const value =
    body?.config?.system_prompt_addendum ?? body?.system_prompt_addendum;
  return typeof value === "string" ? value : null;
}

/** Dipendenze e cache: si rigenerano, non sono contenuti del progetto. */
const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "__pycache__",
  ".venv",
  "venv",
  "site-packages",
  ".next",
  ".turbo",
  ".cache",
  ".parcel-cache",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  ".ipynb_checkpoints",
]);
const SKIP_FILES = /^(\.ds_store|thumbs\.db|desktop\.ini|.*\.pyc)$/;

export function isJunkPath(path, isDirectory) {
  const name = String(path).split("/").filter(Boolean).pop()?.toLowerCase() || "";
  return isDirectory ? SKIP_DIRS.has(name) : SKIP_FILES.test(name);
}

/**
 * Cartelle escluse nelle impostazioni: "build/work" vale a qualsiasi livello.
 * @param {string} value elenco separato da virgole o righe
 * @returns {(path: string) => boolean}
 */
export function folderMatcher(value) {
  const clean = (path) => String(path).toLowerCase().split(/[\\/]/).map((p) => p.trim()).filter(Boolean).join("/");
  const patterns = String(value || "").split(/[,;\n]/).map(clean).filter(Boolean);
  return (path) => {
    const wrapped = `/${clean(path)}/`;
    return patterns.some((p) => wrapped.includes(`/${p}/`));
  };
}

/**
 * Tutti i file del canale, più cartelle insieme, senza dipendenze e cache.
 * `complete` è true solo se ogni cartella è stata letta fino in fondo.
 * Un errore sulla radice viene rilanciato; sulle sottocartelle passa a onError.
 * @param {string} channelId
 * @param {{ signal?: AbortSignal, pauseGate?: () => Promise<void>, isExcluded?: (path: string, isDirectory: boolean) => boolean, onError?: (path: string, err: any) => void, onProgress?: (files: number, folders: number) => void }} [opts]
 * @returns {Promise<{ files: any[], complete: boolean, skipped: string[] }>}
 */
export async function listChannelFiles(channelId, opts = {}) {
  const {
    signal,
    pauseGate = async () => {},
    isExcluded = () => false,
    onError = () => {},
    onProgress = () => {},
  } = opts;
  const files = new Map();
  const seen = new Set([""]);
  const queue = [""];
  let complete = true;
  const skipped = new Set();
  parallel = MAX_PARALLEL;

  const readFolder = async (folder) => {
    try {
      let cursor = "";
      for (let page = 0; ; page += 1) {
        throwIfAborted(signal);
        await pauseGate();
        await gap(signal);
        const request = { limit: 500 };
        if (folder) request.path = folder;
        if (cursor) request.cursor = cursor;
        const body = await postJson(`/v1/code/channels/${channelId}/files:list`, request, signal);
        if (!Array.isArray(body?.entries)) throw new Error("Elenco file: forma inattesa");

        let fresh = 0;
        for (const entry of body.entries) {
          const raw = String(entry?.path || "");
          if (!raw) continue;
          // Percorso intero o relativo alla cartella: accetta entrambi.
          const path = folder && !raw.startsWith(`${folder.replace(/\/$/, "")}/`)
            ? `${folder.replace(/\/$/, "")}/${raw.replace(/^\//, "")}`
            : raw;
          const isDir = Boolean(entry.is_directory);
          if (isJunkPath(path, isDir) || isExcluded(path, isDir)) {
            if (!skipped.has(path)) fresh += 1;
            skipped.add(path);
          } else if (entry.is_directory) {
            if (seen.has(path)) continue;
            seen.add(path);
            fresh += 1;
            if (seen.size > MAX_FOLDERS) complete = false;
            else queue.push(path);
          } else if (!files.has(path)) {
            files.set(path, { ...entry, path });
            fresh += 1;
          }
        }

        onProgress(files.size, seen.size);
        const next = body.cursor || "";
        if (!next) break;
        if (!fresh || next === cursor || page >= PAGE_LIMIT) {
          complete = false;
          break;
        }
        cursor = next;
      }
    } catch (err) {
      if (err?.name === "AbortError" || !folder) throw err;
      complete = false;
      onError(folder, err);
    }
  };
  while (queue.length) {
    await Promise.all(queue.splice(0, parallel).map(readFolder));
  }

  return { files: [...files.values()], complete, skipped: [...skipped] };
}

/**
 * Testo in `content`, binari in `data` (base64).
 * @returns {Promise<{ text: string } | { bytes: Uint8Array }>}
 */
export async function openChannelFile(channelId, entry, signal) {
  const body = await postJson(
    `/v1/code/channels/${channelId}/files:open`,
    { path: entry.path },
    signal,
  );
  const size = Number(entry.size_bytes);
  if (body?.truncated) throw new Error("Contenuto troncato da Claude: tengo la copia su disco");

  if (typeof body?.data === "string" && body.data) {
    const bytes = base64ToBytes(body.data);
    if (entry.size_bytes != null && bytes.length !== size) {
      throw new Error(`Dimensione inattesa (${bytes.length} byte invece di ${size})`);
    }
    return { bytes };
  }
  if (typeof body?.content === "string") {
    if (!body.content && size > 0) throw new Error("Claude ha restituito un contenuto vuoto");
    return { text: body.content };
  }
  if (size === 0) return { text: "" };
  throw new Error("Contenuto del file assente nella risposta");
}

/**
 * Elenco con cursore facoltativo. `complete` è false se restano voci non lette.
 * @param {string} path
 * @param {number} limit
 * @param {AbortSignal} [signal]
 */
async function listPaged(path, limit, signal) {
  const items = [];
  const seen = new Set();
  let cursor = "";
  for (let page = 0; page < PAGE_LIMIT; page += 1) {
    throwIfAborted(signal);
    await gap(signal);
    const query = new URLSearchParams({ limit: String(limit) });
    if (cursor) query.set("cursor", cursor);
    const body = await claudeFetchJson(`${path}?${query}`, { signal });
    const batch = [body?.data, body?.memories, body].find(Array.isArray);
    if (!batch) throw new Error("Elenco: forma inattesa");
    let fresh = 0;
    for (const item of batch) {
      const id = item?.file_id || item?.id || item?.memory_id;
      if (!id || seen.has(id)) continue;
      seen.add(id);
      items.push(item);
      fresh += 1;
    }
    const next = body?.next_cursor || body?.cursor || body?.pagination?.next_cursor || "";
    if (!next && !body?.truncated && !body?.has_more) return { items, complete: true };
    if (!next || !fresh || next === cursor) break;
    cursor = next;
  }
  return { items, complete: false };
}

/** 200 è il massimo accettato, e non esiste una pagina successiva. */
export function listChannelAttachments(channelId, signal) {
  return listPaged(`/v1/code/channels/${channelId}/attachments`, 200, signal);
}

export function listChannelMemories(channelId, signal) {
  return listPaged(`/v1/code/memory/channel/${channelId}/memories`, 100, signal);
}

export async function fetchChannelMemory(channelId, memoryId, signal) {
  const body = await claudeFetchJson(
    `/v1/code/memory/channel/${channelId}/memories/${encodeURIComponent(memoryId)}`,
    { signal },
  );
  const content = body?.content ?? body?.data?.content ?? body?.memory?.content;
  if (typeof content !== "string") throw new Error("Memoria: contenuto assente nella risposta");
  return content;
}

/**
 * Il formato (byte diretti, base64, JSON con base64) si riconosce confrontando
 * la dimensione dichiarata: se nulla combacia è un errore, non un file rotto.
 * @param {ArrayBuffer} buffer
 * @param {number} size NaN se non dichiarata
 * @returns {Uint8Array}
 */
export function decodeAttachment(buffer, size) {
  const raw = new Uint8Array(buffer);
  if (raw.length === size) return raw;

  const text = new TextDecoder().decode(raw).trim();
  const candidates = [text];
  try {
    const json = JSON.parse(text);
    if (typeof json === "string") candidates.push(json);
    for (const value of [json?.data, json?.content, json?.data?.data, json?.data?.content]) {
      if (typeof value !== "string") continue;
      candidates.push(value);
      const plain = new TextEncoder().encode(value);
      if (plain.length === size) return plain;
    }
  } catch {
    /* non è JSON */
  }
  for (const value of candidates) {
    try {
      const bytes = base64ToBytes(value.replace(/^data:[^,]*;base64,/, ""));
      if (bytes.length === size) return bytes;
    } catch {
      /* non è base64 */
    }
  }
  if (!Number.isFinite(size)) return raw;
  throw new Error(`Formato allegato non riconosciuto (${raw.length} byte invece di ${size})`);
}

export async function downloadChannelAttachment(channelId, item, signal) {
  const buffer = await claudeFetchBytes(
    `/v1/code/channels/${channelId}/attachments/${encodeURIComponent(item.file_id)}/content`,
    { signal },
  );
  const size = item.size_bytes == null ? NaN : Number(item.size_bytes);
  return decodeAttachment(buffer, size);
}
