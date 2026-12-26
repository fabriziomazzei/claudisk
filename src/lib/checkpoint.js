/**
 * Salvataggi intermedi di index.json e ripresa di un Sync completo interrotto.
 */

import { INDEX_FILE } from "./index-store.js";
import { writeJsonFile } from "./fs-write.js";

const SAVE_EVERY_MS = 30_000;
const RESUME_WITHIN_MS = 7 * 24 * 60 * 60 * 1000;

/** Se cambia una di queste, un sync interrotto riparte da capo. */
export function syncSignature(settings) {
  return JSON.stringify([
    chrome.runtime.getManifest?.().version || "",
    settings.captureArtifacts,
    settings.captureAttachments,
    settings.captureProjectFiles,
    settings.maxAttachmentMb,
    settings.excludedFolders,
    settings.excludedExtensions,
    settings.writeTags,
    settings.writeRelated,
    settings.saveRawJson,
  ]);
}

/**
 * Inizio del Sync completo interrotto che si può riprendere, o "".
 * @param {any} index
 * @param {any} settings
 * @param {number} [now]
 */
export function resumableSince(index, settings, now = Date.now()) {
  const run = index?.sync_completo;
  const started = Date.parse(run?.iniziato_il || "");
  if (!Number.isFinite(started) || now - started > RESUME_WITHIN_MS) return "";
  return run.firma === syncSignature(settings) ? run.iniziato_il : "";
}

/** true se il pezzo è già stato fatto nel sync che si sta riprendendo. */
export function doneSince(at, since) {
  if (!since || !at) return false;
  return Date.parse(at) >= Date.parse(since);
}

/**
 * @param {FileSystemDirectoryHandle} root
 * @param {any} index
 */
export function createCheckpoint(root, index) {
  let last = Date.now();
  const save = async () => {
    last = Date.now();
    await writeJsonFile(root, INDEX_FILE, index);
  };
  return {
    save,
    /** Da chiamare spesso: scrive al massimo ogni 30 secondi. */
    async tick() {
      if (Date.now() - last >= SAVE_EVERY_MS) await save();
    },
  };
}
