/**
 * Contenuti dei canali: file in knowledge/ (con le loro cartelle) e memoria
 * del progetto in memoria/. Vale per i progetti nati come canali e per quelli
 * vecchi spostati, dove il canale è la versione aggiornata: un documento
 * vecchio con lo stesso nome viene sostituito da quello del canale.
 */

import { gap, throwIfAborted } from "./api.js";
import {
  folderMatcher,
  listChannelFiles,
  openChannelFile,
  parallelReads,
  listChannelMemories,
  fetchChannelMemory,
} from "./channel-content.js";
import { artifactFileName } from "./artifacts.js";
import {
  writeTextAt,
  writeBinaryAt,
  removeFileAt,
  softDeleteRelativePath,
} from "./fs-path.js";
import { doneSince } from "./checkpoint.js";
import { isStrictlyNewer } from "./index-store.js";
import { claimedNames, removeStaleEntries } from "./index-names.js";
import {
  ensureExtension,
  extensionMatcher,
  sanitizeFileName,
  sha256Hex,
  uniquifyFileName,
} from "./names.js";

/** Percorso del canale → percorso sicuro su disco, cartelle comprese. */
export function safeRelativePath(path) {
  const parts = String(path || "")
    .split("/")
    .filter((p) => p && p !== "." && p !== "..");
  const name = artifactFileName(parts.pop() || "", 1);
  const dirs = parts.map((p) => (p.toLowerCase() === ".git" ? "git" : sanitizeFileName(p)));
  return [...dirs, name].join("/");
}

/** Byte scaricati in anticipo: con file grandi si resta sotto il timeout. */
const MAX_AHEAD_BYTES = 20 * 1024 * 1024;

const isChannelKey = (key) => String(key).startsWith("chan_");

/** Il canale salva il testo di "x.docx" come "x.docx.txt": è lo stesso documento. */
const nameKey = (path) =>
  ensureExtension(String(path || "").split("/").pop() || "")
    .toLowerCase()
    .replace(/(\.(?:docx?|pdf|xlsx?|pptx?|odt|ods|odp|rtf|epub))\.txt$/, "$1");

/** Nomi presenti una sola volta: con più omonimi non si sa chi sostituisce chi. */
function uniqueNames(paths) {
  const count = new Map();
  for (const path of paths) {
    const name = nameKey(path);
    count.set(name, (count.get(name) || 0) + 1);
  }
  return new Set([...count].filter(([, n]) => n === 1).map(([name]) => name));
}

/** File del canale già in indice per un progetto. */
function channelEntries(index, projectId) {
  return Object.entries(index.files)
    .filter(([key, e]) => e?.project_uuid === projectId && isChannelKey(key))
    .map(([key, e]) => ({ path: key.slice(key.indexOf(":") + 1), hash: e.hash || null }));
}

/**
 * Riconosce i documenti vecchi già coperti dai file del canale, che non vanno
 * più scritti: stesso nome se è unico nel canale, oppure stesso nome e testo.
 * @param {any} index
 * @param {string} projectId
 * @returns {(fileName: string, hash?: string | null) => boolean}
 */
export function channelCoverage(index, projectId) {
  const entries = channelEntries(index, projectId);
  const unique = uniqueNames(entries.map((e) => e.path));
  const texts = new Set(entries.filter((e) => e.hash).map((e) => `${nameKey(e.path)}|${e.hash}`));
  return (fileName, hash = null) => {
    const name = nameKey(sanitizeFileName(fileName));
    return unique.has(name) || Boolean(hash && texts.has(`${name}|${hash}`));
  };
}

/**
 * Toglie il documento vecchio sostituito dal canale. Identico: basta togliere
 * la copia. Diverso: va in _deleted/, ma solo se il nome è unico nel canale.
 * @returns {Promise<string[]>} percorsi liberati
 */
async function releaseLegacy(root, sections, projectId, sourcePath, hash, isUnique, log) {
  const freed = [];
  for (const section of sections) {
    for (const [id, entry] of Object.entries(section)) {
      if (entry?.project_uuid !== projectId || isChannelKey(id) || !entry.percorso) continue;
      if (nameKey(entry.percorso) !== nameKey(sourcePath)) continue;
      const identical = Boolean(hash && entry.hash === hash);
      if (!identical && !isUnique) continue;
      const shared = sections.some((s) =>
        Object.values(s).some((e) => e !== entry && e?.percorso === entry.percorso),
      );
      if (!shared) {
        if (identical) {
          await removeFileAt(root, entry.percorso);
        } else {
          await softDeleteRelativePath(root, entry.percorso).catch((err) => {
            if (!String(err?.message).startsWith("Origine assente")) throw err;
          });
          log(`Sostituito dalla versione del canale, vecchia copia in _deleted/: ${entry.percorso}`);
        }
        freed.push(entry.percorso);
      }
      delete section[id];
    }
  }
  return freed;
}

/**
 * Assegna i percorsi sotto un prefisso: chi ha già un nome lo tiene, gli altri
 * ne ricevono uno libero.
 */
function pathAllocator(sections, prefix) {
  const { owner } = claimedNames(sections, prefix);
  const used = new Set(owner.keys());
  const pathFor = (id, entry, sourcePath) => {
    if (entry?.percorso?.startsWith(prefix)) {
      const own = entry.percorso.slice(prefix.length);
      if (owner.get(own.toLowerCase()) === id) return entry.percorso;
    }
    const relative = safeRelativePath(sourcePath);
    const cut = relative.lastIndexOf("/") + 1;
    const dir = relative.slice(0, cut);
    const taken = new Set(
      [...used]
        .filter((n) => n.startsWith(dir.toLowerCase()))
        .map((n) => n.slice(dir.length)),
    );
    const name = uniquifyFileName(relative.slice(cut), taken);
    used.add(`${dir}${name}`.toLowerCase());
    return `${prefix}${dir}${name}`;
  };
  pathFor.free = (percorso) => {
    if (percorso.startsWith(prefix)) used.delete(percorso.slice(prefix.length).toLowerCase());
  };
  return pathFor;
}

/**
 * @param {FileSystemDirectoryHandle} root
 * @param {any} index
 * @param {any} project riga di listAllProjects con channel_id
 * @param {{
 *   folderName: string,
 *   force: boolean,
 *   signal?: AbortSignal,
 *   captureFiles: boolean,
 *   maxBytes: number,
 *   excludedFolders?: string,
 *   excludedExtensions?: string,
 *   since?: string,
 *   checkpoint?: { tick: () => Promise<void> } | null,
 *   stats: any,
 *   log: (s: string) => void,
 *   pauseGate: () => Promise<void>,
 *   progress?: any,
 * }} opts
 * @returns {Promise<boolean>} true se tutto è stato letto
 */
export async function captureChannelContent(root, index, project, opts) {
  const { stats, log, signal, captureFiles } = opts;
  let ok = true;

  const fail = (title, err, kind = "project") => {
    if (err?.name === "AbortError") throw err;
    // Un 404 su un singolo file è definitivo: non riprova a ogni aggiornamento.
    if (kind === "project" || err?.status !== 404) ok = false;
    const message = err?.message || String(err);
    stats.errors.push({ kind, id: project.uuid, title, message });
    log(`Errore su ${title}: ${message}`);
  };

  if (captureFiles) {
    try {
      await captureFilesOf(root, index, project, opts, fail);
    } catch (err) {
      fail(`${project.name}: file`, err);
    }
  } else {
    log(`File progetto saltati (impostazione off): ${project.name}`);
  }

  throwIfAborted(signal);
  try {
    await captureMemoryOf(root, index, project, opts, fail);
  } catch (err) {
    fail(`${project.name}: memoria`, err);
  }
  return ok;
}

/** Le cartelle con più file, per capire cosa pesa: "a: 10 file, 2.0 MB". */
export function folderBreakdown(files, limit = 8) {
  const groups = new Map();
  for (const file of files) {
    const parts = file.path.split("/").filter(Boolean);
    const folder = parts.slice(0, -1).slice(0, 2).join("/") || "(radice)";
    const g = groups.get(folder) || { count: 0, bytes: 0 };
    g.count += 1;
    g.bytes += Number(file.size_bytes) || 0;
    groups.set(folder, g);
  }
  return [...groups]
    .sort((a, b) => b[1].count - a[1].count)
    .slice(0, limit)
    .map(([name, g]) => `${name}: ${g.count} file, ${(g.bytes / 1048576).toFixed(1)} MB`);
}

async function captureFilesOf(root, index, project, opts, fail) {
  const { folderName, force, signal, maxBytes, stats, log, pauseGate, progress, since, checkpoint } = opts;
  const channelId = project.channel_id;
  const inFolder = folderMatcher(opts.excludedFolders);
  const hasExtension = extensionMatcher(opts.excludedExtensions);
  const { files, complete, skipped } = await listChannelFiles(channelId, {
    signal,
    pauseGate,
    isExcluded: (path, isDir) => (isDir ? inFolder(path) : hasExtension(path)),
    onError: (path, err) => fail(`${project.name}: ${path}`, err),
    onProgress: (found, folders) =>
      progress?.setDetail({ kind: "listing", files: found, folders }, project.name),
  });
  if (skipped.length) {
    log(`Esclusi da ${project.name} (impostazioni, dipendenze e cache): ${skipped.slice(0, 5).join(", ")}${skipped.length > 5 ? ` e altri ${skipped.length - 5}` : ""}`);
  }
  if (files.length > 100) {
    log(`Cartelle con più file in ${project.name}: ${folderBreakdown(files).join(" | ")}`);
  }

  const filesIndex = index.files;
  const sections = [index.docs, filesIndex];
  const keyOf = (file) => `${channelId}:${file.path}`;

  // Lista vuota o parziale: nessuna eliminazione.
  if (complete && files.length) {
    const live = new Set(files.map(keyOf));
    stats.deleted_titles.push(
      ...(await removeStaleEntries(root, filesIndex, sections, project.uuid, live, log, isChannelKey)),
    );
  }

  const pathFor = pathAllocator(sections, `${folderName}/knowledge/`);
  const unique = uniqueNames(files.map((f) => f.path));

  // L'elenco non dà la data di modifica: si rilegge solo ciò che ha dimensione
  // o data diverse. Una modifica che le lascia uguali la vede il Sync completo.
  const isSame = (file, prev) =>
    Boolean(prev) &&
    prev.size === (file.size_bytes ?? null) &&
    prev.created_at === (file.created_at || null);
  const todo = files.filter((file) => {
    const prev = filesIndex[keyOf(file)];
    const already =
      doneSince(prev?.visto_il, since) &&
      !(prev.testo && isStrictlyNewer(project.last_activity_at, prev.visto_il));
    if (isSame(file, prev) && (already || !force)) {
      stats.files_skipped += 1;
      return false;
    }
    if (maxBytes > 0 && Number(file.size_bytes) > maxBytes) {
      stats.files_skipped += 1;
      log(`File saltato (oltre ${Math.round(maxBytes / (1024 * 1024))} MB): ${file.path}`);
      return false;
    }
    return true;
  });
  log(`File del canale ${project.name}: ${files.length}${complete ? "" : " (elenco parziale)"}, da scaricare ${todo.length}`);

  const sizeOf = (file) => Number(file.size_bytes) || 0;
  const totalBytes = todo.reduce((sum, f) => sum + sizeOf(f), 0);
  let doneBytes = 0;
  let unseenEdits = 0;
  progress?.addUnits(todo.length);

  // Si scarica in anticipo, si scrive uno alla volta e in ordine.
  const download = async (file) => {
    await gap(signal);
    return openChannelFile(channelId, file, signal);
  };
  /** @type {{ size: number, opened: Promise<any> }[]} */
  const ahead = [];
  let next = 0;
  const fill = () => {
    let bytes = ahead.reduce((sum, a) => sum + a.size, 0);
    while (next < todo.length && ahead.length < parallelReads()) {
      const size = sizeOf(todo[next]);
      if (ahead.length && bytes + size > MAX_AHEAD_BYTES) break;
      const opened = download(todo[next]);
      opened.catch(() => {});
      ahead.push({ size, opened });
      bytes += size;
      next += 1;
    }
  };

  for (const [i, file] of todo.entries()) {
    throwIfAborted(signal);
    await pauseGate();
    await checkpoint?.tick();
    if (i > 0) progress?.step(project.name);
    progress?.setDetail({
      kind: "file",
      path: file.path,
      index: i + 1,
      files: todo.length,
      bytes: doneBytes,
      totalBytes,
    });
    doneBytes += sizeOf(file);
    const key = keyOf(file);
    const prev = filesIndex[key];
    const size = file.size_bytes ?? null;
    const createdAt = file.created_at || null;

    try {
      fill();
      const opened = await ahead.shift().opened;
      const isText = "text" in opened;
      const hash = isText ? await sha256Hex(opened.text) : null;
      if (prev?.hash && hash && prev.hash !== hash && isSame(file, prev)) unseenEdits += 1;
      const freed = await releaseLegacy(
        root,
        sections,
        project.uuid,
        file.path,
        hash,
        unique.has(nameKey(file.path)),
        log,
      );
      freed.forEach(pathFor.free);
      const percorso = pathFor(key, prev, file.path);
      const unchanged = !force && isText && prev?.hash === hash && prev.percorso === percorso;
      const bytes = isText
        ? new TextEncoder().encode(opened.text).length
        : opened.bytes.length;
      if (unchanged) {
        stats.files_skipped += 1;
      } else {
        if (isText) await writeTextAt(root, percorso, opened.text);
        else await writeBinaryAt(root, percorso, opened.bytes);
        stats.files_written += 1;
        stats.files_bytes += bytes;
        stats.files_written_titles.push(file.path);
      }
      filesIndex[key] = {
        uuid: key,
        percorso,
        created_at: createdAt,
        visto_il: unchanged ? prev.visto_il : new Date().toISOString(),
        project_uuid: project.uuid,
        tipo: "file",
        bytes,
        size,
        testo: isText,
        hash,
      };
    } catch (err) {
      fail(file.path, err, "project-file");
    }
  }
  if (unseenEdits) {
    log(`Modificati senza cambiare dimensione né data in ${project.name}: ${unseenEdits}`);
  }
  // Anche i file non riletti possono avere un doppione vecchio da togliere.
  for (const { path, hash } of channelEntries(index, project.uuid)) {
    await releaseLegacy(
      root,
      sections,
      project.uuid,
      path,
      hash,
      unique.has(nameKey(path)),
      log,
    );
  }
  if (todo.length) progress?.step(project.name);
  progress?.setDetail(null);
}

async function captureMemoryOf(root, index, project, opts, fail) {
  const { folderName, force, signal, stats, log, pauseGate, since } = opts;
  const { items, complete } = await listChannelMemories(project.channel_id, signal);
  if (!index.channel_memory || typeof index.channel_memory !== "object") {
    index.channel_memory = {};
  }
  const section = index.channel_memory;
  const idOf = (item) => String(item.id || item.memory_id);
  if (complete && items.length) {
    stats.deleted_titles.push(
      ...(await removeStaleEntries(
        root,
        section,
        [section],
        project.uuid,
        new Set(items.map(idOf)),
        log,
      )),
    );
  }
  if (!complete) log(`Memoria di ${project.name}: elenco parziale`);

  const pathFor = pathAllocator([section], `${folderName}/memoria/`);
  for (const item of items) {
    throwIfAborted(signal);
    await pauseGate();
    const id = idOf(item);
    const prev = section[id];
    const version = item.content_sha256 || item.updated_at || null;
    if ((!force || doneSince(prev?.visto_il, since)) && prev && version && prev.versione === version) continue;
    const title = item.path || `${id}.md`;
    try {
      await gap(signal);
      const content = await fetchChannelMemory(project.channel_id, id, signal);
      if (!content && prev) throw new Error("Memoria vuota: tengo la copia su disco");
      const percorso = pathFor(id, prev, title);
      await writeTextAt(root, percorso, content);
      section[id] = {
        uuid: id,
        percorso,
        visto_il: new Date().toISOString(),
        updated_at: item.updated_at || null,
        project_uuid: project.uuid,
        tipo: "memoria",
        versione: version,
      };
      stats.docs_written += 1;
      stats.docs_written_titles.push(title);
    } catch (err) {
      fail(title, err, "project-file");
    }
  }
}
