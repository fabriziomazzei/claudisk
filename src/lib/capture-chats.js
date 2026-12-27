/**
 * Fetta 4: conversazioni.
 */

import {
  listAllProjects,
  listAllConversations,
  listRecentConversations,
  mergeProjectConversations,
  fetchConversation,
  gap,
  throwIfAborted,
} from "./api.js";
import { sanitizeFileName, chatMarkdownFileName } from "./names.js";
import { writeTextAt, moveFileAt } from "./fs-path.js";
import { ensureDir, writeJsonFile, writeTextFile } from "./fs-write.js";
import { conversationToMarkdown, activeBranchMessages } from "./chat-md.js";
import {
  buildChatTags,
  findRelatedChats,
  relativeVaultHref,
} from "./chat-enrich.js";
import { collectArtifacts } from "./artifacts.js";
import { captureMessageAttachments } from "./attachments.js";
import { doneSince } from "./checkpoint.js";
import { isStrictlyNewer } from "./index-store.js";
import {
  listChannelThreadItems,
  mergeListedItems,
  fetchThreadConversation,
  summarizeThreadsAgainstIndex,
  channelIdOf,
  cmsgId,
  projectsWithThreadActivity,
  unlistedThreadItems,
} from "./channel-threads.js";
import {
  listChannelAttachments,
  downloadChannelAttachment,
} from "./channel-content.js";

function resolveProjectFolder(index, projectUuid, projectEmbed) {
  if (!projectUuid) return "no-project";
  const known = index.projects?.[projectUuid]?.percorso;
  if (known) return known;
  const name = projectEmbed?.name || projectUuid;
  return sanitizeFileName(name);
}

function chatPath(folder, title, uuid) {
  return `${folder}/chats/${chatMarkdownFileName(title, uuid)}`;
}

/**
 * @param {FileSystemDirectoryHandle} root
 * @param {any} index
 * @param {string} orgId
 * @param {{
 *   force?: boolean,
 *   since?: string,
 *   checkpoint?: { tick: () => Promise<void> } | null,
 *   signal?: AbortSignal,
 *   onlyChatUuids?: string[],
 *   captureArtifacts?: boolean,
 *   captureAttachments?: boolean,
 *   maxAttachmentBytes?: number,
 *   excludedExtensions?: string,
 *   writeTags?: boolean,
 *   writeRelated?: boolean,
 *   saveRawJson?: boolean,
 *   onLog?: (s: string) => void,
 *   progress?: { beginPhase: Function, step: Function },
 *   pauseGate?: () => Promise<void>,
 * }} [options]
 */
export async function captureConversations(root, index, orgId, options = {}) {
  const {
    force = false,
    since = "",
    checkpoint = null,
    signal,
    onlyChatUuids = null,
    captureArtifacts = true,
    captureAttachments = false,
    maxAttachmentBytes = 0,
    excludedExtensions = "",
    writeTags = true,
    writeRelated = true,
    saveRawJson = false,
    onLog = () => {},
    progress = null,
    pauseGate = async () => {},
  } = options;

  const log = (msg) => {
    onLog(msg);
  };

  if (!index.chats || typeof index.chats !== "object") index.chats = {};
  if (!index.projects || typeof index.projects !== "object") index.projects = {};

  const chatsIndex = index.chats;
  const rawDir = saveRawJson ? await ensureDir(root, "_raw") : null;

  if (onlyChatUuids != null && onlyChatUuids.length === 0) {
    log("Nessuna chat nel retry: salto fase chat.");
    progress?.beginPhase("chats", 1, "Chat");
    progress?.step("saltata");
    return {
      classicListedSince: "",
      conversations_total: 0,
      conversations_to_update: 0,
      conversations_captured: 0,
      conversations_skipped: 0,
      conversations_moved: 0,
      conversations_renamed: 0,
      conversations_new: 0,
      conversations_updated: 0,
      captured_titles: [],
      new_titles: [],
      updated_titles: [],
      renamed_titles: [],
      artifacts_written: 0,
      attachments_written: 0,
      attachments_skipped: 0,
      attachments_stubbed: 0,
      attachments_skipped_size: 0,
      attachments_bytes: 0,
      listedUuids: [],
      errors: [],
    };
  }

  log("Scarico lista conversazioni…");
  const classic = await listClassicChats(orgId, chatsIndex, {
    // Il retry mirato cerca chat precise: lista intera.
    force: force || onlyChatUuids != null,
    signal,
  });
  let list = classic.list;
  log(classicListLogLine(classic));

  const projectsForChats = await listAllProjects(orgId, null, signal);
  // Nel delta i progetti spostati sui canali sono coperti dai thread:
  // la loro lista chat non aggiunge nulla. Il sync completo la rilegge.
  // I progetti solo canale non hanno una lista chat su /projects.
  const projectsToMerge = (force
    ? projectsForChats
    : projectsForChats.filter((p) => !channelIdOf(p))
  ).filter((p) => !p.channel_only);
  if (projectsToMerge.length < projectsForChats.length) {
    log(
      `Liste chat dei progetti: salto ${projectsForChats.length - projectsToMerge.length} progetti su canale.`,
    );
  }
  if (projectsToMerge.length) {
    log("Integro le chat elencate dentro i progetti…");
  }
  const mergedChats = await mergeProjectConversations(
    orgId,
    projectsToMerge,
    list,
    {
      signal,
      onError: (project, err) => {
        const label = project?.name || project?.uuid || "?";
        log(`Lista chat progetto non letta (${label}): ${err?.message || err}`);
      },
    },
  );
  list = mergedChats.list;
  if (projectsToMerge.length) {
    log(
      `Conversazioni dai progetti: +${mergedChats.added} assenti dalla lista globale, ` +
        `${mergedChats.refreshed} con updated_at più recente` +
        (mergedChats.failed ? `, ${mergedChats.failed} progetti non letti` : "") +
        ".",
    );
  }

  log("Elenco i thread dei canali…");
  const threadProjects = force
    ? projectsForChats
    : projectsWithThreadActivity(projectsForChats, index);
  if (threadProjects.length < projectsForChats.length) {
    log(
      `Thread: salto ${projectsForChats.length - threadProjects.length} progetti senza attività dall'ultimo sync.`,
    );
  }
  const channelThreads = await listChannelThreadItems(threadProjects, {
    signal,
    onError: (project, err) => {
      const label = project?.name || project?.uuid || "?";
      log(`Thread del canale non letti (${label}): ${err?.message || err}`);
    },
  });
  const mergedThreads = mergeListedItems(list, channelThreads.items);
  list = mergedThreads.list;
  const threadDelta = summarizeThreadsAgainstIndex(
    channelThreads.items,
    chatsIndex,
  );
  log(
    `Thread di canale: ${channelThreads.items.length} trovati ` +
      `(${threadDelta.fresh} nuovi, ${threadDelta.newer} aggiornati, ` +
      `${threadDelta.known} già nell'indice` +
      (channelThreads.failed ? `, ${channelThreads.failed} canali non letti` : "") +
      ").",
  );
  if (!channelThreads.items.length && channelThreads.shape) {
    log(`Forma risposta thread: ${channelThreads.shape}`);
  }

  // Solo nel completo: nel delta un thread fuori finestra non ha novità.
  if (force) {
    const unlisted = unlistedThreadItems(index, new Set(list.map((c) => c?.uuid)));
    if (unlisted.length && onlyChatUuids == null) {
      log(`Thread già noti fuori dall'elenco di Claude, riletti uno per uno: ${unlisted.length}.`);
    }
    list = [...list, ...unlisted];
  }

  if (onlyChatUuids != null) {
    const set = new Set(onlyChatUuids);
    list = list.filter((c) => set.has(c.uuid));
  }

  log(`Conversazioni totali in lista: ${list.length}`);

  // Quelli riletti per id restano da verificare come possibili cancellazioni.
  const listedUuids = list
    .filter((c) => !c?.unlisted)
    .map((c) => c?.uuid)
    .filter(Boolean);

  const stats = {
    conversations_total: list.length,
    conversations_to_update: 0,
    conversations_captured: 0,
    conversations_skipped: 0,
    conversations_moved: 0,
    conversations_renamed: 0,
    conversations_new: 0,
    conversations_updated: 0,
    captured_titles: /** @type {string[]} */ ([]),
    new_titles: /** @type {string[]} */ ([]),
    updated_titles: /** @type {string[]} */ ([]),
    renamed_titles: /** @type {string[]} */ ([]),
    artifacts_written: 0,
    attachments_written: 0,
    attachments_skipped: 0,
    attachments_stubbed: 0,
    attachments_skipped_size: 0,
    attachments_bytes: 0,
    errors: /** @type {{ kind: string, id: string, title: string, message: string }[]} */ ([]),
  };

  // Prima passata leggera: conta quanti andranno scaricati (per la barra).
  const toFetch = list.filter((item) =>
    chatNeedsFetch(item, chatsIndex[item?.uuid], force, since),
  ).length;
  if (since) log(`Chat già fatte prima dell'interruzione: ${list.length - toFetch}.`);

  progress?.beginPhase(
    "chats",
    toFetch,
    force ? "Sync completo chat" : "Chat da aggiornare",
  );

  let fetched = 0;
  /** Canali con un thread non riuscito: da rileggere la prossima volta. */
  const failedChannels = new Set();

  /** Allegati per canale, letti una volta sola: thread → allegati. */
  const attachmentsByChannel = new Map();
  const threadAttachments = async (channelId) => {
    if (!attachmentsByChannel.has(channelId)) {
      let result;
      try {
        const { items, complete } = await listChannelAttachments(channelId, signal);
        if (!complete) log("Allegati del canale: oltre 200, cerco i più vecchi dentro i messaggi.");
        const byThread = new Map();
        const toRow = (raw) => ({
          file_uuid: raw.file_id,
          file_name: raw.filename,
          size_bytes: raw.size_bytes,
          // file_id identifica un contenuto fisso: vale come data se manca.
          created_at: raw.created_at || raw.file_id,
          download: (sig) => downloadChannelAttachment(channelId, raw, sig),
        });
        for (const raw of items) {
          const root = cmsgId(raw.thread_root_id);
          if (!root || !raw.file_id) continue;
          byThread.set(root, [...(byThread.get(root) || []), toRow(raw)]);
        }
        result = { byThread, toRow: complete ? null : toRow };
      } catch (err) {
        if (err?.name === "AbortError") throw err;
        result = { error: err?.message || String(err) };
      }
      attachmentsByChannel.set(channelId, result);
    }
    return attachmentsByChannel.get(channelId);
  };

  for (let i = 0; i < list.length; i += 1) {
    throwIfAborted(signal);
    await pauseGate();
    const item = list[i];
    const uuid = item?.uuid;
    if (!uuid) continue;

    const prev = chatsIndex[uuid];
    const title = item.name || prev?.titolo || "";
    const updatedAt = item.updated_at;
    const projectUuid = item.project_uuid ?? prev?.project_uuid ?? null;
    const folder = resolveProjectFolder(index, projectUuid, item.project);
    const relativePath = chatPath(folder, title, uuid);
    const isNew = !prev?.visto_il;

    if (prev?.percorso && prev.percorso !== relativePath) {
      try {
        log(`Rinomino/sposto ${uuid.slice(0, 8)}: ${prev.percorso} → ${relativePath}`);
        await moveFileAt(root, prev.percorso, relativePath);
        const oldName = prev.percorso.split("/").pop();
        const newName = relativePath.split("/").pop();
        if (oldName !== newName) {
          stats.conversations_renamed += 1;
          stats.renamed_titles.push(title || uuid.slice(0, 8));
        } else stats.conversations_moved += 1;
        prev.percorso = relativePath;
      } catch (err) {
        if (err?.name === "AbortError") throw err;
        const message = err?.message || String(err);
        log(`Rename/move fallita per ${uuid.slice(0, 8)}: ${message}`);
        stats.errors.push({
          kind: "chat-rename",
          id: uuid,
          title: title || uuid,
          message,
        });
      }
    }

    const needsFetch = chatNeedsFetch(item, prev, force, since);

    if (!needsFetch) {
      chatsIndex[uuid] = {
        ...prev,
        uuid,
        percorso: relativePath,
        project_uuid: projectUuid,
        titolo: item.name || prev?.titolo || "",
        tipo: item.channel_id ? "thread" : (prev?.tipo || "chat"),
        channel_id: item.channel_id || prev?.channel_id || null,
      };
      stats.conversations_skipped += 1;
      continue;
    }

    stats.conversations_to_update += 1;
    const displayTitle = title || "senza-titolo";

    try {
      log(`[${i + 1}/${list.length}] Catturo ${item.channel_id ? "thread" : "chat"}: ${displayTitle} (${uuid.slice(0, 8)}…)`);
      await pauseGate();
      await gap(signal);
      const attached = item.channel_id
        ? await threadAttachments(item.channel_id)
        : null;
      if (attached?.error) {
        failedChannels.add(item.channel_id);
        // Il testo si salva comunque; "Riprova" ricattura questo thread.
        stats.errors.push({
          kind: "chat",
          id: uuid,
          title: `${displayTitle}: allegati`,
          message: attached.error,
        });
      }
      const full = item.channel_id
        ? await fetchThreadConversation(
            item,
            signal,
            attached?.byThread?.get(uuid) || [],
            attached?.toRow,
          )
        : await fetchConversation(orgId, uuid, signal);

      const branch = activeBranchMessages(full);
      // Una risposta senza messaggi non deve sovrascrivere una copia buona.
      // visto_il non avanza: il prossimo aggiornamento riprova.
      if (!branch.length && prev?.visto_il && prev.messaggi !== 0) {
        throw new Error("Claude ha risposto senza messaggi: tengo la copia su disco.");
      }

      if (rawDir) await writeJsonFile(rawDir, `${uuid}.json`, full);

      const fullProjectUuid = full.project_uuid ?? projectUuid ?? null;
      const fullFolder = resolveProjectFolder(
        index,
        fullProjectUuid,
        full.project || item.project,
      );
      const fullTitle = full.name || item.name || title;
      const finalPath = chatPath(fullFolder, fullTitle, uuid);

      if (
        chatsIndex[uuid]?.percorso &&
        chatsIndex[uuid].percorso !== finalPath
      ) {
        try {
          await moveFileAt(root, chatsIndex[uuid].percorso, finalPath);
          stats.conversations_moved += 1;
        } catch {
          /* ignore */
        }
      }

      const projectLabel = fullProjectUuid
        ? index.projects?.[fullProjectUuid]?.nome ||
          full.project?.name ||
          item.project?.name ||
          fullFolder
        : "no-project";

      const capturedAt = new Date().toISOString();

      /** @type {string[]} */
      let artifactPaths = [];
      /** @type {Map<string, { name: string, href: string }>} */
      const artifactLinkByBlockId = new Map();
      /** @type {{ name: string, href: string }[]} */
      const artifactLinkByOrder = [];

      if (captureArtifacts) {
        const collected = collectArtifacts(branch);
        if (collected.unappliedEdits) {
          log(
            `Artefatti di ${displayTitle}: ${collected.unappliedEdits} modifiche non ricostruibili, il file può non essere la versione finale.`,
          );
        }
        if (collected.files.length) {
          const artDir = await ensureDir(
            await ensureDir(
              await ensureDir(root, fullFolder),
              "artifacts",
            ),
            uuid,
          );

          for (const file of collected.files) {
            await writeTextFile(artDir, file.fileName, file.content);
            stats.artifacts_written += 1;
          }

          artifactPaths = collected.files.map(
            (f) => `artifacts/${uuid}/${f.fileName}`,
          );

          for (const occ of collected.occurrences) {
            const href = `../artifacts/${uuid}/${occ.fileName}`;
            const link = { name: occ.displayName || occ.fileName, href };
            artifactLinkByOrder.push(link);
            if (occ.blockId) artifactLinkByBlockId.set(occ.blockId, link);
          }
        }
      }

      // stubOnly = !captureAttachments: se "cattura" è off, solo riferimenti.
      const attResult = await captureMessageAttachments(full, branch, {
        root,
        orgId,
        projectFolder: fullFolder,
        chatUuid: uuid,
        force,
        stubOnly: !captureAttachments,
        maxAttachmentBytes,
        excludedExtensions,
        index,
        signal,
        onLog: log,
      });
      stats.attachments_written += attResult.stats.attachments_written;
      stats.attachments_skipped += attResult.stats.attachments_skipped;
      stats.attachments_stubbed += attResult.stats.attachments_stubbed;
      stats.attachments_skipped_size =
        (stats.attachments_skipped_size || 0) +
        (attResult.stats.attachments_skipped_size || 0);
      stats.attachments_bytes += attResult.stats.bytes_written;
      if (attResult.stats.errors?.length) {
        stats.errors.push(...attResult.stats.errors);
      }

      const tags = writeTags
        ? buildChatTags({
            projectLabel,
            projectUuid: fullProjectUuid,
            isStarred: Boolean(full.is_starred ?? item.is_starred),
            model: full.model || item.model || null,
            createdAt: full.created_at || item.created_at || null,
          })
        : [];

      /** @type {{ id: string, titolo: string, href: string }[]} */
      let correlati = [];
      if (writeRelated) {
        const related = findRelatedChats({
          uuid,
          title: fullTitle,
          projectUuid: fullProjectUuid,
          chatsIndex,
          listItems: list,
          limit: 8,
        });
        correlati = related.map((r) => ({
          id: r.id,
          titolo: r.titolo,
          href: relativeVaultHref(finalPath, r.percorso),
        }));
      }

      const markdown = conversationToMarkdown(full, {
        projectLabel,
        capturedAt,
        artifactPaths,
        artifactLinkByBlockId,
        artifactLinkByOrder,
        attachmentPaths: attResult.attachmentPaths,
        attachmentLinksByMessage: attResult.linksByMessage,
        tags,
        correlati,
      });

      await writeTextAt(root, finalPath, markdown);

      const messaggi = branch.length;

      chatsIndex[uuid] = {
        uuid,
        percorso: finalPath,
        visto_il: updatedAt || full.updated_at || capturedAt,
        project_uuid: fullProjectUuid,
        tipo: item.channel_id ? "thread" : "chat",
        channel_id: item.channel_id || null,
        titolo: fullTitle || "",
        messaggi,
        model: full.model || item.model || null,
        isStarred: Boolean(full.is_starred ?? item.is_starred),
        // Con allegati falliti resta da rifare, se il sync viene ripreso.
        catturata_il:
          attached?.error || attResult.stats.errors?.some((e) => !e.gone)
            ? null
            : capturedAt,
      };

      const shownTitle = fullTitle || displayTitle;
      stats.conversations_captured += 1;
      stats.captured_titles.push(shownTitle);
      if (isNew) {
        stats.conversations_new += 1;
        stats.new_titles.push(shownTitle);
      } else {
        stats.conversations_updated += 1;
        stats.updated_titles.push(shownTitle);
      }
      fetched += 1;
    } catch (err) {
      if (err?.name === "AbortError") throw err;
      const message = err?.message || String(err);
      // Thread sparito: lo gestisce la verifica delle cancellazioni.
      if (item.unlisted && err?.status === 404) {
        log(`Thread non più su Claude: ${displayTitle}`);
        fetched += 1;
        continue;
      }
      if (item.channel_id) failedChannels.add(item.channel_id);
      console.error("[capture-chats]", message);
      stats.errors.push({
        kind: "chat",
        id: uuid,
        title: displayTitle,
        message,
      });
      log(`Errore chat ${displayTitle}: ${message}`);
      fetched += 1;
    } finally {
      progress?.step(displayTitle);
      await checkpoint?.tick();
    }
  }

  if (onlyChatUuids == null) {
    for (const project of channelThreads.complete) {
      const entry = index.projects[project.uuid];
      if (entry && !failedChannels.has(channelIdOf(project))) {
        entry.thread_visti_il = project.last_activity_at || null;
      }
    }
  }

  log(
    `Chat: totali ${stats.conversations_total}, da aggiornare ${stats.conversations_to_update}, ` +
      `catturate ${stats.conversations_captured} (nuove ${stats.conversations_new}, aggiornate ${stats.conversations_updated}), ` +
      `saltate ${stats.conversations_skipped}, ` +
      `rinominate ${stats.conversations_renamed}, spostate ${stats.conversations_moved}, ` +
      `artefatti ${stats.artifacts_written}, ` +
      `allegati scritti ${stats.attachments_written} (${(stats.attachments_bytes / (1024 * 1024)).toFixed(2)} MB), ` +
      `allegati riferiti ${stats.attachments_stubbed}` +
      (stats.attachments_skipped_size
        ? `, allegati saltati per dimensione ${stats.attachments_skipped_size}`
        : "") +
      `, errori ${stats.errors.length}.`,
    );

  return {
    ...stats,
    listedUuids,
    lists_failed: mergedChats.failed + channelThreads.failed,
    // Lista classica parziale: le chat più vecchie di questa data non sono
    // state elencate, quindi non vanno trattate come assenti.
    classicListedSince: classic.complete ? "" : classic.oldestUpdatedAt,
  };
}

/**
 * @param {any} item riga dell'elenco
 * @param {any} prev voce in indice
 * @param {boolean} force
 * @param {string} since inizio del Sync completo che si riprende, o ""
 */
export function chatNeedsFetch(item, prev, force, since) {
  if (!prev?.visto_il || isStrictlyNewer(item?.updated_at, prev.visto_il)) return true;
  return force && !doneSince(prev.catturata_il, since);
}

/**
 * Sync completo: tutta la lista. Delta: solo finché ci sono novità.
 * @param {string} orgId
 * @param {Record<string, any>} chatsIndex
 * @param {{ force?: boolean, signal?: AbortSignal }} opts
 */
export async function listClassicChats(orgId, chatsIndex, opts = {}) {
  const { force = false, signal } = opts;
  const indexed = Object.keys(chatsIndex || {}).length > 0;
  if (force || !indexed) {
    const list = await listAllConversations(orgId, null, signal);
    return { list, complete: true, oldestUpdatedAt: "" };
  }
  return listRecentConversations(
    orgId,
    (item) => {
      const prev = chatsIndex[item?.uuid];
      return Boolean(prev?.visto_il) && !isStrictlyNewer(item?.updated_at, prev.visto_il);
    },
    signal,
  );
}

export function classicListLogLine(classic) {
  return classic.complete
    ? `Chat classiche elencate: ${classic.list.length}.`
    : `Chat classiche elencate: ${classic.list.length} (le più vecchie sono già nell'indice).`;
}
