/**
 * Caricamento / normalizzazione di index.json.
 */

import { readTextFile } from "./fs-write.js";

export const INDEX_FILE = "index.json";

/**
 * @param {FileSystemDirectoryHandle} root
 * @param {(msg: string) => void} progress
 */
export async function loadIndex(root, progress) {
  const text = await readTextFile(root, INDEX_FILE);

  if (text == null) {
    progress("index.json assente, parto da zero");
    return {
      version: 1,
      docs: {},
      files: {},
      attachments: {},
      memory: {},
      projects: {},
      chats: {},
    };
  }

  const parsed = JSON.parse(text);
  if (!parsed || typeof parsed !== "object") {
    progress("index.json invalido, parto da zero");
    return {
      version: 1,
      docs: {},
      files: {},
      attachments: {},
      memory: {},
      projects: {},
      chats: {},
    };
  }

  if (!parsed.docs || typeof parsed.docs !== "object" || Array.isArray(parsed.docs)) {
    parsed.docs = {};
  }
  if (
    !parsed.projects ||
    typeof parsed.projects !== "object" ||
    Array.isArray(parsed.projects)
  ) {
    parsed.projects = {};
  }
  if (!parsed.chats || typeof parsed.chats !== "object" || Array.isArray(parsed.chats)) {
    parsed.chats = {};
  }
  if (!parsed.files || typeof parsed.files !== "object" || Array.isArray(parsed.files)) {
    parsed.files = {};
  }
  if (
    !parsed.attachments ||
    typeof parsed.attachments !== "object" ||
    Array.isArray(parsed.attachments)
  ) {
    parsed.attachments = {};
  }
  if (!parsed.memory || typeof parsed.memory !== "object" || Array.isArray(parsed.memory)) {
    parsed.memory = {};
  }

  progress(
    `index.json caricato: ${Object.keys(parsed.docs).length} docs, ` +
      `${Object.keys(parsed.files).length} file, ` +
      `${Object.keys(parsed.projects).length} progetti, ` +
      `${Object.keys(parsed.chats).length} chat`,
  );
  return parsed;
}

/**
 * Blocca se la cartella appartiene a un'altra organizzazione Claude: le sue
 * chat risulterebbero inesistenti (404) e finirebbero in _deleted/.
 * Gli indici senza org_id passano: viene salvato alla fine del sync.
 * @param {any} index
 * @param {string} orgId
 * @param {string} [locale]
 */
export function assertSameOrg(index, orgId, locale) {
  if (!index?.org_id || index.org_id === orgId) return;
  throw new Error(
    locale === "it"
      ? "Questa cartella appartiene a un altro account o spazio Claude. Non ho scritto nulla. " +
        "Su claude.ai torna a quello giusto e riprova, oppure collega un'altra cartella."
      : "This folder belongs to a different Claude account or workspace. Nothing was written. " +
        "Switch back to the right one on claude.ai and retry, or connect another folder.",
  );
}

/**
 * true se `current` è strettamente più recente di `saved`.
 * Se saved manca, current è "nuovo" → più recente.
 */
export function isStrictlyNewer(current, saved) {
  if (!current) return false;
  if (!saved) return true;
  const a = Date.parse(current);
  const b = Date.parse(saved);
  if (Number.isNaN(a)) return false;
  if (Number.isNaN(b)) return true;
  return a > b;
}
