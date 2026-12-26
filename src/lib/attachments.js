/**
 * Allegati messaggi umani → attachments/<chat-uuid>/ + riferimenti markdown.
 */

import {
  sanitizeFileName,
  ensureExtension,
  extensionMatcher,
  shortenFileName,
  uniquifyFileName,
} from "./names.js";
import { ensureDir, writeTextFile, writeBinaryFile } from "./fs-write.js";
import { softDeleteRelativePath } from "./fs-path.js";
import {
  fetchBinaryFromCandidates,
  resolveAttachmentDownloadUrls,
} from "./download-binary.js";
import { gap, throwIfAborted } from "./api.js";

/**
 * @param {any} conversation
 * @param {any[]} branch
 * @param {{
 *   root: FileSystemDirectoryHandle,
 *   orgId: string,
 *   projectFolder: string,
 *   chatUuid: string,
 *   force?: boolean,
 *   stubOnly?: boolean,
 *   maxAttachmentBytes?: number,
 *   excludedExtensions?: string,
 *   index: any,
 *   signal?: AbortSignal,
 *   onLog?: (s: string) => void,
 * }} opts
 */
export async function captureMessageAttachments(conversation, branch, opts) {
  const {
    root,
    orgId,
    projectFolder,
    chatUuid,
    force = false,
    stubOnly = false,
    maxAttachmentBytes = 0,
    excludedExtensions = "",
    index,
    signal,
    onLog = () => {},
  } = opts;

  if (!index.attachments || typeof index.attachments !== "object") {
    index.attachments = {};
  }
  const attIndex = index.attachments;
  const isExcluded = extensionMatcher(excludedExtensions);

  /** Senza href: allegato citato ma non scaricato, con il motivo. */
  /** @type {{ name: string, href?: string, note?: string, messageUuid: string }[]} */
  const links = [];
  /** @type {string[]} */
  const pathsForFrontmatter = [];

  const stats = {
    attachments_written: 0,
    attachments_skipped: 0,
    attachments_stubbed: 0,
    attachments_skipped_size: 0,
    bytes_written: 0,
    errors: /** @type {{ kind: string, id: string, chat_id?: string, title: string, message: string }[]} */ ([]),
  };

  const usedNames = new Set();
  /** @type {FileSystemDirectoryHandle | null} */
  let attDir = null;

  async function ensureAttDir() {
    if (attDir) return attDir;
    attDir = await ensureDir(
      await ensureDir(await ensureDir(root, projectFolder), "attachments"),
      chatUuid,
    );
    return attDir;
  }

  for (const msg of branch) {
    if (msg?.truncated === true) continue;
    if (msg?.sender !== "human" && !msg?.has_thread_files) continue;

    const items = [
      ...(Array.isArray(msg.attachments) ? msg.attachments.map((a) => ({ kind: "attachment", raw: a })) : []),
      ...(Array.isArray(msg.files) ? msg.files.map((f) => ({ kind: "file", raw: f })) : []),
    ];

    for (const item of items) {
      throwIfAborted(signal);
      const raw = item.raw;
      const id =
        raw?.file_uuid || raw?.uuid || raw?.id || null;
      if (!id) continue;

      const displayName =
        (raw.file_name && String(raw.file_name).trim()) ||
        (item.kind === "attachment" && raw.file_type === "txt"
          ? `allegato-${String(id).slice(0, 8)}.txt`
          : `file-${String(id).slice(0, 8)}`);

      const indexKey = `${chatUuid}:${id}`;
      const prev = attIndex[indexKey];
      const createdAt = raw.created_at || null;

      if (isExcluded(displayName)) {
        // Una copia salvata prima dell'esclusione va in _deleted/.
        if (prev?.percorso && !prev.stub) {
          await softDeleteRelativePath(root, prev.percorso).catch((err) => {
            if (!String(err?.message).startsWith("Origine assente")) throw err;
          });
        }
        delete attIndex[indexKey];
        stats.attachments_skipped += 1;
        links.push({
          name: displayName,
          note: "tipo di file escluso",
          messageUuid: msg.uuid,
        });
        continue;
      }
      const relativePath = `${projectFolder}/attachments/${chatUuid}/`;

      const urls = raw.download
        ? []
        : resolveAttachmentDownloadUrls(raw, orgId, chatUuid);
      const isTxt = String(raw.file_type || "").toLowerCase() === "txt";
      // Senza un indirizzo di download, il testo estratto è tutto ciò che c'è.
      const isTxtInline =
        item.kind === "attachment" &&
        raw.extracted_content != null &&
        (isTxt || (urls.length === 0 && String(raw.extracted_content) !== ""));

      const unchanged =
        !force &&
        prev &&
        !prev.stub &&
        prev.created_at &&
        createdAt &&
        prev.created_at === createdAt &&
        prev.percorso;

      if (unchanged && !isTxtInline) {
        stats.attachments_skipped += 1;
        const fileName = prev.percorso.split("/").pop();
        if (fileName) usedNames.add(fileName.toLowerCase());
        const href = `../attachments/${chatUuid}/${fileName}`;
        links.push({
          name: displayName,
          href,
          messageUuid: msg.uuid,
        });
        pathsForFrontmatter.push(`attachments/${chatUuid}/${fileName}`);
        continue;
      }

      let fileName;
      if (prev?.percorso?.startsWith(relativePath) && !prev.stub) {
        fileName = prev.percorso.slice(relativePath.length);
        usedNames.add(fileName.toLowerCase());
      } else if (isTxtInline) {
        fileName = uniquifyFileName(shortenFileName(
          // Il testo di un documento non è il documento: "x.docx.txt".
          /\.(pdf|docx?|xlsx?|pptx?|odt|ods|odp|rtf|epub)$/i.test(displayName)
            ? `${sanitizeFileName(displayName)}.txt`
            : ensureExtension(displayName, ".txt"),
          ), usedNames,
        );
      } else {
        fileName = uniquifyFileName(
          shortenFileName(sanitizeFileName(displayName)),
          usedNames,
        );
      }

      const href = `../attachments/${chatUuid}/${fileName}`;
      const percorso = `${relativePath}${fileName}`;

      const tooBig = `oltre ${Math.round(maxAttachmentBytes / (1024 * 1024))} MB`;
      const declaredSize = Number(
        raw.size ?? raw.file_size ?? raw.size_bytes ?? raw.bytes ?? NaN,
      );
      if (
        maxAttachmentBytes > 0 &&
        Number.isFinite(declaredSize) &&
        declaredSize > maxAttachmentBytes
      ) {
        stats.attachments_skipped_size += 1;
        links.push({ name: displayName, note: tooBig, messageUuid: msg.uuid });
        onLog(
          `Allegato saltato (oltre ${Math.round(maxAttachmentBytes / (1024 * 1024))} MB): ${displayName}`,
        );
        continue;
      }

      if (isTxtInline) {
        // Contenuto già in JSON: non è un download binario.
        const text = String(raw.extracted_content);
        if (
          maxAttachmentBytes > 0 &&
          new TextEncoder().encode(text).length > maxAttachmentBytes
        ) {
          stats.attachments_skipped_size += 1;
          onLog(
            `Allegato saltato (oltre ${Math.round(maxAttachmentBytes / (1024 * 1024))} MB): ${displayName}`,
          );
          continue;
        }
        const dir = await ensureAttDir();
        await writeTextFile(dir, fileName, text);
        stats.attachments_written += 1;
        stats.bytes_written += new TextEncoder().encode(text).length;
      } else if (stubOnly) {
        stats.attachments_stubbed += 1;
      } else {
        if (!raw.download && urls.length === 0) {
          stats.errors.push({
            kind: "attachment",
            id: String(id),
            chat_id: chatUuid,
            title: displayName,
            message: "Nessun URL di download",
          });
          onLog(`Allegato senza URL: ${displayName}`);
          continue;
        }
        try {
          await gap(signal);
          const buffer = raw.download
            ? await raw.download(signal)
            : await fetchBinaryFromCandidates(urls, { signal, fileName: displayName });
          if (maxAttachmentBytes > 0 && buffer.byteLength > maxAttachmentBytes) {
            stats.attachments_skipped_size += 1;
            links.push({ name: displayName, note: tooBig, messageUuid: msg.uuid });
            onLog(
              `Allegato saltato (oltre ${Math.round(maxAttachmentBytes / (1024 * 1024))} MB): ${displayName}`,
            );
            continue;
          }
          const dir = await ensureAttDir();
          await writeBinaryFile(dir, fileName, buffer);
          stats.attachments_written += 1;
          stats.bytes_written += buffer.byteLength;
        } catch (err) {
          if (err?.name === "AbortError") throw err;
          const gone = err?.status === 404;
          const message = gone
            ? "Claude non lo restituisce (404): probabilmente non lo conserva più."
            : err?.message || String(err);
          links.push({
            name: displayName,
            note: gone ? "non più disponibile su Claude" : "download non riuscito",
            messageUuid: msg.uuid,
          });
          stats.errors.push({
            kind: "attachment",
            id: String(id),
            chat_id: chatUuid,
            title: displayName,
            message,
            gone,
          });
          onLog(`Errore allegato ${displayName}: ${message}`);
          continue;
        }
      }

      attIndex[indexKey] = {
        uuid: String(id),
        chat_uuid: chatUuid,
        percorso,
        created_at: createdAt,
        visto_il: new Date().toISOString(),
        tipo: "attachment",
        stub: Boolean(stubOnly && !isTxtInline),
      };

      links.push({ name: displayName, href, messageUuid: msg.uuid });
      pathsForFrontmatter.push(`attachments/${chatUuid}/${fileName}`);
    }
  }

  /** @type {Map<string, { name: string, href: string }[]>} */
  const linksByMessage = new Map();
  for (const link of links) {
    const list = linksByMessage.get(link.messageUuid) || [];
    list.push({ name: link.name, href: link.href, note: link.note });
    linksByMessage.set(link.messageUuid, list);
  }

  return {
    stats,
    attachmentPaths: [...new Set(pathsForFrontmatter)],
    linksByMessage,
  };
}
