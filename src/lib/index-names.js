/**
 * Voci dell'indice e file su disco: eliminazioni e nomi già assegnati.
 */

import { softDeleteRelativePath } from "./fs-path.js";

/**
 * Elementi in indice ma non più nel progetto su Claude: file in _deleted/,
 * voce tolta dall'indice. Se il percorso è condiviso con un altro elemento
 * (vecchie collisioni di nome) il file resta dov'è.
 * @param {FileSystemDirectoryHandle} root
 * @param {Record<string, any>} section docs o files dell'indice
 * @param {Record<string, any>[]} sections tutte le sezioni che condividono knowledge/
 * @param {string} projectId
 * @param {Set<string>} liveIds
 * @param {(s: string) => void} log
 * @param {(id: string) => boolean} [owns] limita alle voci di questa origine
 * @returns {Promise<string[]>} nomi dei file spostati
 */
export async function removeStaleEntries(root, section, sections, projectId, liveIds, log, owns = () => true) {
  const moved = [];
  for (const [id, entry] of Object.entries(section)) {
    if (entry?.project_uuid !== projectId || liveIds.has(id) || !owns(id)) continue;
    const path = entry.percorso;
    const shared = sections.some((s) =>
      Object.values(s).some(
        (e) => e !== entry && e?.percorso?.toLowerCase() === path?.toLowerCase(),
      ),
    );
    if (path && !shared) {
      try {
        await softDeleteRelativePath(root, path);
        moved.push(path.split("/").pop());
        log(`Eliminato su Claude o escluso dalle impostazioni, spostato in _deleted/: ${path}`);
      } catch (err) {
        // File già assente dal disco: resta solo da togliere la voce.
        if (!String(err?.message).startsWith("Origine assente")) {
          log(`Impossibile spostare ${path}: ${err?.message || err}`);
          continue;
        }
      }
    }
    delete section[id];
  }
  return moved;
}

/**
 * Nomi già assegnati in knowledge/. Se due elementi puntano allo stesso file
 * (vecchie collisioni), il primo tiene il nome e tutti vanno riscritti.
 * @param {Record<string, any>[]} sections
 * @param {string} prefix
 */
export function claimedNames(sections, prefix) {
  /** @type {Map<string, string>} */
  const owner = new Map();
  /** @type {Set<string>} */
  const collided = new Set();
  for (const section of sections) {
    for (const [id, entry] of Object.entries(section)) {
      if (!entry?.percorso?.startsWith(prefix)) continue;
      const name = entry.percorso.slice(prefix.length).toLowerCase();
      if (owner.has(name)) collided.add(name);
      else owner.set(name, id);
    }
  }
  return { owner, collided };
}
