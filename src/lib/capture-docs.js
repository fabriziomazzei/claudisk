/**
 * Fetta 3: documenti di progetto.
 */

import {
  listAllProjects,
  fetchProjectMeta,
  fetchProjectDocs,
  fetchProjectFiles,
  gap,
  throwIfAborted,
} from "./api.js";
import {
  sanitizeFileName,
  ensureExtension,
  extensionMatcher,
  uniquifyFileName,
  sha256Hex,
  buildProgettoMarkdown,
} from "./names.js";
import {
  ensureDir,
  writeTextFile,
  writeJsonFile,
  writeBinaryFile,
  readTextFile,
} from "./fs-write.js";
import { claimedNames, removeStaleEntries } from "./index-names.js";
import {
  captureChannelContent,
  channelCoverage,
} from "./capture-channel.js";
import { doneSince } from "./checkpoint.js";
import { channelIdOf, channelIsIdle } from "./channel-threads.js";
import { fetchChannelInstructions } from "./channel-content.js";
import { isStrictlyNewer } from "./index-store.js";
import {
  fetchBinaryFromCandidates,
  resolveProjectFileDownloadUrls,
} from "./download-binary.js";

/**
 * @param {FileSystemDirectoryHandle} root
 * @param {any} index
 * @param {string} orgId
 * @param {{
 *   force?: boolean,
 *   signal?: AbortSignal,
 *   onlyProjectIds?: string[],
 *   skipProjectsByUpdatedAt?: boolean,
 *   captureProjectFiles?: boolean,
 *   maxFileBytes?: number,
 *   excludedFolders?: string,
 *   excludedExtensions?: string,
 *   since?: string,
 *   checkpoint?: { tick: () => Promise<void> } | null,
 *   saveRawJson?: boolean,
 *   onLog?: (s: string) => void,
 *   progress?: { beginPhase: Function, step: Function },
 *   pauseGate?: () => Promise<void>,
 * }} [options]
 */
export async function captureProjectDocs(root, index, orgId, options = {}) {
  const {
    force = false,
    signal,
    onlyProjectIds = null,
    skipProjectsByUpdatedAt = true,
    captureProjectFiles = true,
    maxFileBytes = 0,
    excludedFolders = "",
    excludedExtensions = "",
    since = "",
    checkpoint = null,
    saveRawJson = false,
    onLog = () => {},
    progress = null,
    pauseGate = async () => {},
  } = options;

  const log = (msg) => {
    onLog(msg);
  };

  if (!index.docs || typeof index.docs !== "object") index.docs = {};
  if (!index.files || typeof index.files !== "object") index.files = {};
  if (!index.projects || typeof index.projects !== "object") index.projects = {};

  const docsIndex = index.docs;
  const filesIndex = index.files;
  const projectsIndex = index.projects;

  log(
    force
      ? "Sync completo docs: ignoro updated_at e hash"
      : `Salta progetti invariati (updated_at)=${skipProjectsByUpdatedAt}; file progetto=${captureProjectFiles ? "sì" : "no"}`,
  );

  if (onlyProjectIds != null && onlyProjectIds.length === 0) {
    log("Nessun progetto nel retry: salto fase docs.");
    progress?.beginPhase("docs", 1, "Progetti");
    progress?.step("saltata");
    return {
      projectCount: 0,
      projects: 0,
      projects_skipped: 0,
      docs_written: 0,
      docs_skipped: 0,
      docs_written_titles: [],
      deleted_titles: [],
      files_written: 0,
      files_skipped: 0,
      files_bytes: 0,
      files_written_titles: [],
      errors: [],
    };
  }

  log("Scarico lista progetti…");
  let projects = await listAllProjects(
    orgId,
    ({ totalSoFar }) => log(`Progetti elencati: ${totalSoFar}`),
    signal,
    { onChannelError: (err) => log(`Canali non letti: ${err?.message || err}`) },
  );
  const channelOnly = projects.filter((p) => p.channel_only).length;
  if (channelOnly) log(`Progetti solo su canale: ${channelOnly}`);

  if (onlyProjectIds != null) {
    const set = new Set(onlyProjectIds);
    projects = projects.filter((p) => set.has(p.uuid));
  }

  log(`Progetti totali: ${projects.length}`);
  progress?.beginPhase("docs", Math.max(projects.length, 1), "Progetti");

  const usedProjectFolders = new Set(
    Object.values(projectsIndex)
      .map((p) => p?.percorso)
      .filter(Boolean)
      .map((p) => String(p).toLowerCase()),
  );

  const stats = {
    projectCount: projects.length,
    projects: 0,
    projects_skipped: 0,
    docs_written: 0,
    docs_skipped: 0,
    docs_written_titles: [],
    deleted_titles: /** @type {string[]} */ ([]),
    files_written: 0,
    files_skipped: 0,
    files_bytes: 0,
    files_written_titles: [],
    errors: /** @type {{ kind: string, id: string, title: string, message: string }[]} */ ([]),
  };

  let hashDiagLeft = 3;
  let idle = 0;
  // Se cambiano queste impostazioni, i contenuti vanno riletti comunque.
  const contentSignature = JSON.stringify([
    captureProjectFiles,
    maxFileBytes,
    excludedFolders,
    excludedExtensions,
  ]);
  const rawDir = saveRawJson ? await ensureDir(root, "_raw") : null;

  for (let i = 0; i < projects.length; i += 1) {
    throwIfAborted(signal);
    await pauseGate();
    const summary = projects[i];
    const projectId = summary.uuid;
    const label = summary.name || projectId;

    try {
      const known = projectsIndex[projectId];
      if (
        !force &&
        known?.updated_at &&
        known.contenuti_firma === contentSignature &&
        channelIsIdle(summary, known.contenuti_visti_il) &&
        !isStrictlyNewer(summary.updated_at, known.updated_at)
      ) {
        idle += 1;
        stats.projects_skipped += 1;
        continue;
      }
      log(`[${i + 1}/${projects.length}] Meta: ${label}`);
      // Progetto nato come canale: /projects non lo conosce, si legge dal canale.
      const channelOnly = Boolean(summary.channel_only);
      if (!channelOnly) await gap(signal);
      // I progetti vecchi spostati hanno anche un canale, più aggiornato.
      const channelId = channelIdOf(summary);
      let instructions = null;
      let instructionsFailed = false;
      if (channelId) {
        try {
          await gap(signal);
          instructions = await fetchChannelInstructions(channelId, signal);
          if (instructions == null) log(`Istruzioni assenti nella risposta: ${label}`);
        } catch (err) {
          if (err?.name === "AbortError") throw err;
          instructionsFailed = true;
          const message = err?.message || String(err);
          stats.errors.push({
            kind: "project",
            id: projectId,
            title: `${label}: istruzioni`,
            message,
          });
          log(`Errore istruzioni ${label}: ${message}`);
        }
      }
      const meta = channelOnly
        ? { ...summary, prompt_template: instructions || "" }
        : await fetchProjectMeta(orgId, projectId, signal);
      if (instructions) meta.prompt_template = instructions;
      const currentUpdated = meta.updated_at || null;
      const prevProject = projectsIndex[projectId];
      const savedUpdated = prevProject?.updated_at || null;
      const wouldSkip =
        !force &&
        Boolean(savedUpdated) &&
        !isStrictlyNewer(currentUpdated, savedUpdated);

      log(
        `[project-updated_at] nome=${label}` +
          ` | salvato=${savedUpdated ?? "(assente)"}` +
          ` | attuale=${currentUpdated ?? "(assente)"}` +
          ` | piùRecente=${isStrictlyNewer(currentUpdated, savedUpdated) ? "sì" : "no"}` +
          ` | force=${force}`,
      );

      const folderName = prevProject?.percorso
        ? prevProject.percorso
        : uniquifyFileName(
            sanitizeFileName(meta.name || summary.name || projectId),
            usedProjectFolders,
          );

      const projectDir = await ensureDir(root, folderName);
      // Istruzioni del canale non lette: tieni il file con quelle vecchie.
      const keepOld =
        channelId &&
        instructions == null &&
        (await readTextFile(projectDir, "_progetto.md")) != null;
      if (!keepOld) {
        await writeTextFile(
          projectDir,
          "_progetto.md",
          buildProgettoMarkdown(meta),
        );
      }

      projectsIndex[projectId] = {
        uuid: projectId,
        nome: meta.name || summary.name || "",
        descrizione: meta.description || "",
        percorso: folderName,
        // Avanza solo a cattura riuscita (sotto): se docs o file falliscono,
        // il prossimo aggiornamento deve riprovare questo progetto.
        updated_at: channelOnly || wouldSkip ? currentUpdated : null,
        visto_il: new Date().toISOString(),
        ...(channelId
          ? {
              contenuti_visti_il: prevProject?.contenuti_visti_il || null,
              thread_visti_il: prevProject?.thread_visti_il || null,
            }
          : {}),
      };

      if (channelId) {
        const source = { ...summary, channel_id: channelId };
        const ok = await captureChannelContent(root, index, source, {
          folderName,
          force,
          signal,
          captureFiles: captureProjectFiles,
          maxBytes: maxFileBytes,
          excludedFolders,
          excludedExtensions,
          since,
          checkpoint,
          stats,
          log,
          pauseGate,
          progress,
        });
        if (ok && captureProjectFiles && !instructionsFailed) {
          projectsIndex[projectId].contenuti_visti_il =
            summary.last_activity_at || null;
          projectsIndex[projectId].contenuti_firma = contentSignature;
        }
        if (channelOnly) {
          stats.projects += 1;
          continue;
        }
      }

      if (skipProjectsByUpdatedAt && wouldSkip) {
        stats.projects_skipped += 1;
        log(`[${i + 1}/${projects.length}] Salto /docs: ${label}`);
        continue;
      }

      log(`[${i + 1}/${projects.length}] Docs: ${label}`);
      await pauseGate();
      await gap(signal);
      const { items: docs, complete: docsComplete } = await fetchProjectDocs(
        orgId,
        projectId,
        signal,
      );
      let retryNeeded = false;

      const knowledgeDir = await ensureDir(projectDir, "knowledge");
      if (rawDir) await writeJsonFile(rawDir, `docs-${projectId}.json`, docs);

      const knowledgePrefix = `${folderName}/knowledge/`;
      const sections = [docsIndex, filesIndex];
      if (docsComplete) {
        const liveIds = new Set(docs.map((d) => d?.uuid));
        stats.deleted_titles.push(
          ...(await removeStaleEntries(root, docsIndex, sections, projectId, liveIds, log)),
        );
      }
      const { owner, collided } = claimedNames(sections, knowledgePrefix);
      const usedDocNames = new Set(owner.keys());
      const isCovered = channelCoverage(index, projectId);
      /** Nome attuale dell'elemento, se è suo e non di un altro. */
      const ownName = (id, entry) => {
        if (!entry?.percorso?.startsWith(knowledgePrefix)) return "";
        const name = entry.percorso.slice(knowledgePrefix.length);
        return owner.get(name.toLowerCase()) === id ? name : "";
      };
      const hasCollision = (entry) =>
        Boolean(entry?.percorso?.startsWith(knowledgePrefix)) &&
        collided.has(entry.percorso.slice(knowledgePrefix.length).toLowerCase());

      for (const doc of docs) {
        throwIfAborted(signal);
        if (!doc?.uuid) continue;

        const content = doc.content == null ? "" : String(doc.content);
        const hash = await sha256Hex(content);
        const prev = docsIndex[doc.uuid];
        if (!prev && isCovered(doc.file_name, hash)) {
          stats.docs_skipped += 1;
          continue;
        }
        const foundInIndex = Boolean(prev);
        const skip =
          (!force || doneSince(prev?.visto_il, since)) && foundInIndex && prev.hash === hash && !hasCollision(prev);

        if (hashDiagLeft > 0) {
          hashDiagLeft -= 1;
          log(
            `[hash] uuid=${doc.uuid} trovatoInIndice=${foundInIndex ? "sì" : "no"}` +
              ` | hashIndice=${prev?.hash ?? "(assente)"}` +
              ` | hashCalcolato=${hash}` +
              ` | decisione=${skip ? "salto" : "scrivo"}`,
          );
        }

        if (skip) {
          stats.docs_skipped += 1;
          continue;
        }

        let fileName = ownName(doc.uuid, prev);
        if (!fileName) {
          fileName = uniquifyFileName(
            ensureExtension(doc.file_name || `${doc.uuid}.md`),
            usedDocNames,
          );
        }

        await writeTextFile(knowledgeDir, fileName, content);

        docsIndex[doc.uuid] = {
          uuid: doc.uuid,
          percorso: `${knowledgePrefix}${fileName}`,
          visto_il: new Date().toISOString(),
          hash,
          project_uuid: projectId,
          tipo: "doc",
        };
        stats.docs_written += 1;
        stats.docs_written_titles.push(doc.file_name || fileName);
      }

      log(`[${i + 1}/${projects.length}] Files: ${label}`);
      await pauseGate();
      if (!captureProjectFiles) {
        log(`[${i + 1}/${projects.length}] File progetto saltati (impostazione off)`);
      } else {
      await gap(signal);
      const { items: allFiles, complete: filesComplete } = await fetchProjectFiles(
        orgId,
        projectId,
        signal,
      );
      const isExcludedFile = extensionMatcher(excludedExtensions);
      const projectFiles = allFiles.filter((f) => !isExcludedFile(f?.file_name));
      if (rawDir) await writeJsonFile(rawDir, `files-${projectId}.json`, projectFiles);

      if (filesComplete) {
        const liveIds = new Set(projectFiles.map((f) => f?.file_uuid || f?.uuid));
        stats.deleted_titles.push(
          ...(await removeStaleEntries(root, filesIndex, sections, projectId, liveIds, log, (id) => !id.startsWith("chan_"))),
        );
      }

      for (const file of projectFiles) {
        throwIfAborted(signal);
        const fileUuid = file?.file_uuid || file?.uuid;
        if (!fileUuid) continue;
        if (!filesIndex[fileUuid] && isCovered(file.file_name)) {
          stats.files_skipped += 1;
          continue;
        }

        const createdAt = file.created_at || null;
        const prevFile = filesIndex[fileUuid];

        if (
          (!force || doneSince(prevFile?.visto_il, since)) &&
          prevFile?.created_at &&
          createdAt &&
          prevFile.created_at === createdAt &&
          !hasCollision(prevFile)
        ) {
          stats.files_skipped += 1;
          continue;
        }

        const urls = resolveProjectFileDownloadUrls(file, orgId);
        if (urls.length === 0) {
          stats.errors.push({
            kind: "project-file",
            id: projectId,
            title: file.file_name || fileUuid,
            message:
              file?.file_kind === "blob"
                ? "blob senza URL scaricabile (Claude non espone document_asset)"
                : "document_asset.url assente",
          });
          log(`File senza URL: ${file.file_name || fileUuid}`);
          continue;
        }

        let fileName = ownName(fileUuid, prevFile);
        if (!fileName) {
          fileName = uniquifyFileName(
            sanitizeFileName(file.file_name || `${fileUuid}.bin`),
            usedDocNames,
          );
        }

        try {
          await gap(signal);
          const buffer = await fetchBinaryFromCandidates(urls, { signal });
          await writeBinaryFile(knowledgeDir, fileName, buffer);

          filesIndex[fileUuid] = {
            uuid: fileUuid,
            percorso: `${knowledgePrefix}${fileName}`,
            created_at: createdAt,
            visto_il: new Date().toISOString(),
            project_uuid: projectId,
            tipo: "file",
            bytes: buffer.byteLength,
          };
          stats.files_written += 1;
          stats.files_bytes += buffer.byteLength;
          stats.files_written_titles.push(file.file_name || fileName);
        } catch (err) {
          if (err?.name === "AbortError") throw err;
          // Un 404 è definitivo: riprovare a ogni aggiornamento non serve.
          if (err?.status !== 404) retryNeeded = true;
          let message = err?.message || String(err);
          if (err?.status === 404 && file?.file_kind === "blob") {
            message =
              "HTTP 404: file blob (es. xlsx/docx) senza endpoint scaricabile su Claude. " +
              "I PDF con document_asset funzionano; questo tipo spesso no.";
          }
          stats.errors.push({
            kind: "project-file",
            id: projectId,
            title: file.file_name || fileUuid,
            message,
          });
          log(`Errore file ${file.file_name || fileUuid}: ${message}`);
        }
      }
      }

      if (!retryNeeded) projectsIndex[projectId].updated_at = currentUpdated;
      stats.projects += 1;
    } catch (err) {
      if (err?.name === "AbortError") throw err;
      const message = err?.message || String(err);
      if (projectsIndex[projectId]) projectsIndex[projectId].updated_at = null;
      console.error("[capture-docs]", label, message);
      stats.errors.push({
        kind: "project",
        id: projectId,
        title: label,
        message,
      });
      log(`Errore su ${label}: ${message}`);
    } finally {
      progress?.step(label);
      await checkpoint?.tick();
    }
  }

  if (idle) log(`Progetti senza attività dall'ultimo sync, saltati: ${idle}.`);
  log(
    `Docs: processati ${stats.projects}/${stats.projectCount}, saltati ${stats.projects_skipped}, ` +
      `docs scritti ${stats.docs_written}, invariati ${stats.docs_skipped}, ` +
      `file scritti ${stats.files_written} (${formatMb(stats.files_bytes)}), ` +
      `file saltati ${stats.files_skipped}, errori ${stats.errors.length}.`,
  );

  return stats;
}

function formatMb(bytes) {
  const mb = bytes / (1024 * 1024);
  if (mb < 0.01 && bytes > 0) return `${bytes} B`;
  return `${mb.toFixed(2)} MB`;
}
