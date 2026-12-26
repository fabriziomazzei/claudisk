/**
 * Estrazione artefatti dai tool_use create_file / write_file / update_file,
 * con le modifiche successive di str_replace.
 */

import { sanitizeFileName } from "./names.js";

const ARTIFACT_TOOLS = new Set(["create_file", "write_file", "update_file"]);

function basename(path) {
  const parts = String(path || "")
    .replace(/\\/g, "/")
    .split("/")
    .filter(Boolean);
  return parts.pop() || "";
}

function extensionOf(path) {
  const base = basename(path);
  const m = base.match(/(\.[A-Za-z0-9]{1,12})$/);
  return m ? m[1] : "";
}

/**
 * Git control files written by Claude inside a code artifact. Saved under their
 * real name they would steer any Git repo that contains the vault (a nested
 * `.gitignore` silently hides vault files), so they are stored as `<name>.txt`.
 */
const GIT_CONTROL_FILES = new Set([".gitignore", ".gitattributes", ".gitmodules"]);

/**
 * Nome file finale sanificato (decisione 6).
 * @param {string} sourcePath
 * @param {number} anonIndex 1-based per nomi vuoti
 */
export function artifactFileName(sourcePath, anonIndex) {
  let base = basename(sourcePath);
  if (!base) {
    base = `artefatto-${anonIndex}${extensionOf(sourcePath)}`;
  }
  const cleaned = sanitizeFileName(base);
  if (GIT_CONTROL_FILES.has(cleaned.toLowerCase())) {
    return `${cleaned.slice(1)}.txt`;
  }
  return cleaned || `artefatto-${anonIndex}${extensionOf(sourcePath)}`;
}

/**
 * Nome libero nella cartella della chat: "index.html", "index-2.html".
 * Senza spazi né parentesi, che romperebbero i link markdown.
 * @param {string} fileName
 * @param {Set<string>} usedLower
 */
function uniqueArtifactName(fileName, usedLower) {
  const ext = extensionOf(fileName);
  const stem = ext ? fileName.slice(0, -ext.length) : fileName;
  let candidate = fileName;
  for (let n = 2; usedLower.has(candidate.toLowerCase()); n += 1) {
    candidate = `${stem}-${n}${ext}`;
  }
  usedLower.add(candidate.toLowerCase());
  return candidate;
}

/**
 * Raccoglie gli artefatti dal ramo attivo.
 * Stesso percorso = revisione: resta l'ultima, con le modifiche str_replace
 * applicate. Percorsi diversi con lo stesso nome = file distinti.
 *
 * @param {any[]} branch
 */
export function collectArtifacts(branch) {
  /** @type {Map<string, { fileName: string, content: string, sourcePath: string }>} */
  const byPath = new Map();
  /** @type {Set<string>} */
  const usedNames = new Set();
  let anon = 0;
  /** Modifiche a file noti che non combaciano (es. file cambiato via bash). */
  let unappliedEdits = 0;

  /** Occorrenze in ordine (per i riferimenti nel markdown). */
  const occurrences = [];

  for (const msg of branch) {
    if (msg?.truncated === true) continue;
    for (const block of msg.content || []) {
      if (block?.type !== "tool_use") continue;

      const input = block.input || {};
      const sourcePath = String(input.path || input.file_path || "");
      const pathKey = sourcePath.replace(/\\/g, "/");

      if (block.name === "str_replace") {
        const file = byPath.get(pathKey);
        if (!file) continue;
        // Come lo strumento: vale solo se old_str compare una volta sola.
        const parts = input.old_str ? file.content.split(String(input.old_str)) : [];
        if (parts.length === 2) {
          file.content = parts.join(String(input.new_str ?? ""));
        } else {
          unappliedEdits += 1;
        }
        continue;
      }

      if (!ARTIFACT_TOOLS.has(block.name)) continue;
      const rawContent = input.file_text ?? input.content;
      if (rawContent == null) continue;

      const needsAnon = !basename(sourcePath);
      if (needsAnon) anon += 1;
      const key = needsAnon ? `anon:${anon}` : pathKey;
      const content = String(rawContent);

      let file = byPath.get(key);
      if (file) {
        file.content = content;
      } else {
        const fileName = uniqueArtifactName(
          artifactFileName(sourcePath, anon),
          usedNames,
        );
        file = { fileName, content, sourcePath };
        byPath.set(key, file);
      }
      occurrences.push({
        blockId: block.id || null,
        fileName: file.fileName,
        displayName: basename(sourcePath) || file.fileName,
      });
    }
  }

  return {
    files: [...byPath.values()],
    occurrences,
    unappliedEdits,
  };
}

export function isArtifactToolUse(block) {
  return block?.type === "tool_use" && ARTIFACT_TOOLS.has(block.name);
}
