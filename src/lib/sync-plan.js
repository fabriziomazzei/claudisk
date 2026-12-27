/**
 * Piano sync (dry-run): elenca cosa verrebbe toccato senza scrivere.
 */

import {
  resolveOrgId,
  listAllProjects,
  mergeProjectConversations,
  setRequestGapMs,
  setRequestTimeoutMs,
  setMaxRetries,
  throwIfAborted,
} from "./api.js";
import { loadIndex, assertSameOrg } from "./index-store.js";
import { isStrictlyNewer } from "./index-store.js";
import { listMissingFromIndex } from "./deletions.js";
import { resumableSince } from "./checkpoint.js";
import { listClassicChats, classicListLogLine, chatNeedsFetch } from "./capture-chats.js";
import { loadSettings } from "./settings.js";
import { loadSyncMeta } from "./sync-meta.js";
import { sanitizeFileName } from "./names.js";
import {
  listChannelThreadItems,
  mergeListedItems,
  summarizeThreadsAgainstIndex,
  channelIdOf,
  projectsWithThreadActivity,
  unlistedThreadItems,
} from "./channel-threads.js";

function resolveProjectFolder(index, projectUuid, projectEmbed) {
  if (!projectUuid) return "no-project";
  const known = index.projects?.[projectUuid]?.percorso;
  if (known) return known;
  const name = projectEmbed?.name || projectUuid;
  return sanitizeFileName(name);
}

/**
 * @param {FileSystemDirectoryHandle} root
 * @param {{
 *   force?: boolean,
 *   signal?: AbortSignal,
 *   onLog?: (s: string) => void,
 *   onStatus?: (s: string) => void,
 * }} [options]
 */
export async function planCapture(root, options = {}) {
  const {
    force = false,
    signal,
    onLog = () => {},
    onStatus = () => {},
  } = options;

  const settings = await loadSettings();
  setRequestGapMs(settings.requestGapMs);
  setRequestTimeoutMs(settings.requestTimeoutMs);
  setMaxRetries(settings.maxRetries);

  const syncMeta = await loadSyncMeta();
  const firstSyncDone = Boolean(syncMeta.firstSyncDone);

  const log = (msg) => {
    onLog(msg);
  };

  onStatus("Pianifico sync (nessuna scrittura)…");
  log(force ? "Dry-run: sync completo." : "Dry-run: aggiornamento delta.");

  const index = await loadIndex(root, log);
  throwIfAborted(signal);

  onStatus("Risolvo orgId…");
  const orgId = await resolveOrgId(signal);
  log(`orgId: ${orgId}`);
  assertSameOrg(index, orgId, settings.locale);

  onStatus("Elenco progetti…");
  const projects = await listAllProjects(
    orgId,
    ({ totalSoFar }) => log(`Progetti elencati: ${totalSoFar}`),
    signal,
  );
  throwIfAborted(signal);

  /** @type {{ id: string, titolo: string, kind: "new" | "updated" | "known" }[]} */
  const projectRows = [];
  let projectsNew = 0;
  let projectsUpdated = 0;
  let projectsKnown = 0;
  for (const p of projects) {
    const id = p?.uuid;
    if (!id) continue;
    const saved = index.projects?.[id];
    const titolo = p.name || id;
    if (!saved) {
      projectsNew += 1;
      projectRows.push({ id, titolo, kind: "new" });
      continue;
    }
    if (isStrictlyNewer(p.updated_at, saved.updated_at)) {
      projectsUpdated += 1;
      projectRows.push({ id, titolo, kind: "updated" });
      continue;
    }
    projectsKnown += 1;
    projectRows.push({ id, titolo, kind: "known" });
  }

  onStatus("Elenco conversazioni…");
  const classic = await listClassicChats(orgId, index.chats || {}, {
    force,
    signal,
  });
  let list = classic.list;
  log(classicListLogLine(classic));
  throwIfAborted(signal);

  // I progetti solo canale non hanno una lista chat su /projects.
  const projectsToMerge = (force
    ? projects
    : projects.filter((p) => !channelIdOf(p))
  ).filter((p) => !p.channel_only);
  if (projectsToMerge.length < projects.length) {
    log(
      `Liste chat dei progetti: salto ${projects.length - projectsToMerge.length} progetti su canale.`,
    );
  }
  onStatus("Integro le chat dei progetti…");
  const mergedChats = await mergeProjectConversations(orgId, projectsToMerge, list, {
    signal,
    onError: (project, err) => {
      const label = project?.name || project?.uuid || "?";
      log(`Lista chat progetto non letta (${label}): ${err?.message || err}`);
    },
  });
  list = mergedChats.list;
  if (projectsToMerge.length) {
    log(
      `Conversazioni dai progetti: +${mergedChats.added} assenti dalla lista globale, ` +
        `${mergedChats.refreshed} con updated_at più recente` +
        (mergedChats.failed ? `, ${mergedChats.failed} progetti non letti` : "") +
        ".",
    );
  }

  onStatus("Elenco i thread dei canali…");
  const threadProjects = force ? projects : projectsWithThreadActivity(projects, index);
  if (threadProjects.length < projects.length) {
    log(
      `Thread: salto ${projects.length - threadProjects.length} progetti senza attività dall'ultimo sync.`,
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
    index.chats,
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
  throwIfAborted(signal);

  /** @type {{ id: string, titolo: string, kind: "new" | "updated", progetto: string }[]} */
  const chatRows = [];
  let chatsNew = 0;
  let chatsUpdated = 0;
  let chatsUnchanged = 0;
  const listedIds = list.map((c) => c?.uuid).filter(Boolean);
  if (force) list = [...list, ...unlistedThreadItems(index, new Set(listedIds))];
  const since = force ? resumableSince(index, settings) : "";
  if (since) log(`Riprendo il Sync completo iniziato il ${since}.`);

  for (const item of list) {
    const uuid = item?.uuid;
    if (!uuid) continue;
    const prev = index.chats?.[uuid];
    const title = item.name || prev?.titolo || uuid.slice(0, 8);
    const folder = resolveProjectFolder(index, item.project_uuid, item.project);
    const needs = chatNeedsFetch(item, prev, force, since);

    if (!needs) {
      chatsUnchanged += 1;
      continue;
    }

    const isNew = !prev?.visto_il;
    if (isNew) {
      chatsNew += 1;
      chatRows.push({
        id: uuid,
        titolo: title,
        kind: "new",
        progetto: folder,
      });
    } else {
      chatsUpdated += 1;
      chatRows.push({
        id: uuid,
        titolo: title,
        kind: "updated",
        progetto: folder,
      });
    }
  }

  let newestChatAt = "";
  let newestChatMs = 0;
  for (const item of list) {
    const ms = Date.parse(item?.updated_at || "");
    if (Number.isFinite(ms) && ms > newestChatMs) {
      newestChatMs = ms;
      newestChatAt = item.updated_at;
    }
  }
  log(`Chat più recente in lista: ${newestChatAt || "(nessun updated_at)"}.`);

  const deletionCandidates = firstSyncDone
    ? listMissingFromIndex(
        index,
        listedIds,
        {
          force,
          classicListedSince: classic.complete ? "" : classic.oldestUpdatedAt,
        },
      )
    : [];

  const locale = settings.locale === "it" ? "it" : "en";
  const note = (en, it) => (locale === "it" ? it : en);

  const plan = {
    at: new Date().toISOString(),
    orgId,
    force,
    firstSyncDone,
    projects: {
      total: projects.length,
      new: projectsNew,
      updated: projectsUpdated,
      known: projectsKnown,
      note: since
        ? note(
            `Resuming the full sync started ${since.slice(0, 16).replace("T", " ")} UTC: what was already copied is skipped.`,
            `Riprendo il Sync completo iniziato il ${since.slice(0, 16).replace("T", " ")} UTC: ciò che è già stato copiato viene saltato.`,
          )
        : force
        ? note(
            "Full sync: every project will be rechecked (docs/files).",
            "Sync completo: ogni progetto verrà ricontrollato (docs/file).",
          )
        : projectsUpdated
          ? note(
              `${projectsUpdated} projects have a newer updated_at and will be rechecked (docs/files). The others may be skipped.`,
              `${projectsUpdated} progetti hanno updated_at più recente e verranno ricontrollati (docs/file). Gli altri possono essere saltati.`,
            )
          : note(
              "No project updated_at is newer than the index. Known projects may be skipped.",
              "Nessun progetto ha updated_at più recente dell'indice. I progetti già noti possono essere saltati.",
            ),
      sample: projectRows
        .filter((p) => p.kind === "updated" || p.kind === "new")
        .slice(0, 24),
    },
    chats: {
      total: list.length,
      new: chatsNew,
      updated: chatsUpdated,
      unchanged: chatsUnchanged,
      toWrite: chatsNew + chatsUpdated,
      sample: chatRows.slice(0, 24),
    },
    deletions: {
      candidates: deletionCandidates.length,
      sample: deletionCandidates.slice(0, 12).map((d) => ({
        id: d.uuid,
        titolo: d.titolo,
        percorso: d.percorso,
      })),
      note: firstSyncDone
        ? note(
            "Candidates: missing from the list. Moves into _deleted/ only after a definite 404.",
            "Candidati: assenti dalla lista. Lo spostamento in _deleted/ avviene solo dopo 404 certo.",
          )
        : note(
            "Deletions are disabled on the first sync.",
            "Cancellazioni disattivate al primo sync.",
          ),
    },
    settings: {
      captureArtifacts: settings.captureArtifacts,
      captureAttachments: settings.captureAttachments,
      captureProjectFiles: settings.captureProjectFiles,
    },
  };

  log(
    `Piano: chat da scrivere ${plan.chats.toWrite} ` +
      `(+${chatsNew} nuove, ${chatsUpdated} agg.), ` +
      `progetti ${projects.length} (${projectsNew} nuovi, ${projectsUpdated} da aggiornare), ` +
      `cancellazioni candidate ${deletionCandidates.length}.`,
  );
  onStatus("Piano pronto. Conferma per scrivere.");

  return plan;
}
