/**
 * Pulizia dopo un Sync completo: chat di Claude presenti su disco ma non
 * nell'indice (resti di sync interrotti, copie con un vecchio titolo).
 *
 * Tocca solo i file con la firma di ClauDisk e un indirizzo claude.ai nel
 * frontmatter. Chat di ChatGPT, Gemini o scritte a mano restano dove sono.
 */

import {
  gap,
  throwIfAborted,
  probeConversationExistence,
  probeThreadExistence,
} from "./api.js";
import {
  readTextAt,
  softDeleteRelativePath,
  softDeleteDirectoryRelative,
} from "./fs-path.js";

const unquote = (value) => {
  const s = String(value || "").trim();
  if (!s.startsWith('"')) return s;
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
};

/**
 * @param {string} text
 * @returns {{ id: string, titolo: string, channelId: string | null, capturedAt: string } | null}
 */
export function claudeChatIdentity(text) {
  if (!text?.startsWith("---")) return null;
  const end = text.indexOf("\n---", 3);
  if (end < 0) return null;
  const head = text.slice(3, end);
  const field = (name) => unquote(head.match(new RegExp(`^${name}:[ \\t]*(.*)$`, "m"))?.[1]);
  const id = field("id");
  const url = field("url");
  const capturedAt = field("ultima_cattura");
  if (!/^([0-9a-f]{8}-[0-9a-f-]{27}|cmsg_[A-Za-z0-9]+)$/i.test(id) || !capturedAt) return null;
  if (!/^https:\/\/claude\.ai\//.test(url) || !url.includes(id)) return null;
  return {
    id,
    titolo: field("titolo"),
    channelId: url.match(/\/project\/(chan_[A-Za-z0-9]+)/)?.[1] || null,
    capturedAt,
  };
}

/**
 * @param {FileSystemDirectoryHandle} root
 * @param {any} index
 * @param {string} orgId
 * @param {{
 *   listedUuids: string[],
 *   signal?: AbortSignal,
 *   log: (s: string) => void,
 *   pauseGate: () => Promise<void>,
 * }} opts
 * @returns {Promise<{ moved: string[], adopted: number, uncertain: number }>}
 */
export async function sweepOrphanChats(root, index, orgId, opts) {
  const { signal, log, pauseGate } = opts;
  const listed = new Set(opts.listedUuids);
  const chats = index.chats;
  const known = new Set(
    Object.values(chats).map((c) => c?.percorso?.toLowerCase()).filter(Boolean),
  );
  const folders = new Map([["no-project", null]]);
  for (const [id, p] of Object.entries(index.projects)) {
    if (p?.percorso) folders.set(p.percorso, id);
  }
  const out = { moved: [], adopted: 0, uncertain: 0 };

  for (const [folder, projectId] of folders) {
    throwIfAborted(signal);
    let dir;
    try {
      dir = await (await root.getDirectoryHandle(folder)).getDirectoryHandle("chats");
    } catch (err) {
      if (err?.name === "NotFoundError") continue;
      throw err;
    }
    const names = [];
    for await (const [name, handle] of dir.entries()) {
      if (handle.kind === "file" && name.endsWith(".md")) names.push(name);
    }

    for (const name of names) {
      const path = `${folder}/chats/${name}`;
      if (known.has(path.toLowerCase())) continue;
      throwIfAborted(signal);
      await pauseGate();
      const chat = claudeChatIdentity(await readTextAt(root, path));
      if (!chat) continue;

      const current = chats[chat.id];
      if (!current) {
        // In elenco ma non catturata (errore): non è un resto.
        if (listed.has(chat.id)) continue;
        await gap(signal);
        const verdict = chat.id.startsWith("cmsg_")
          ? await probeThreadExistence(chat.channelId, chat.id, signal)
          : await probeConversationExistence(orgId, chat.id, signal);
        if (verdict === "exists") {
          chats[chat.id] = {
            uuid: chat.id,
            percorso: path,
            visto_il: chat.capturedAt,
            project_uuid: projectId,
            tipo: chat.channelId ? "thread" : "chat",
            channel_id: chat.channelId,
            titolo: chat.titolo,
          };
          known.add(path.toLowerCase());
          out.adopted += 1;
          continue;
        }
        if (verdict !== "missing") {
          out.uncertain += 1;
          continue;
        }
      } else if ((await readTextAt(root, current.percorso)) == null) {
        // La copia indicata dall'indice manca: questa è l'unica, si tiene.
        continue;
      }

      await softDeleteRelativePath(root, path);
      if (!current) {
        for (const kind of ["artifacts", "attachments"]) {
          await softDeleteDirectoryRelative(root, `${folder}/${kind}/${chat.id}`);
        }
      }
      out.moved.push(chat.titolo || name);
      log(`Non più sincronizzata, spostata in _deleted/: ${path}`);
    }
  }

  log(
    `Pulizia chat: ${out.moved.length} spostate in _deleted/, ` +
      `${out.adopted} riconosciute e tenute, ${out.uncertain} incerte lasciate dove sono.`,
  );
  return out;
}
