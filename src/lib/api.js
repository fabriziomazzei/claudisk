/**
 * Client HTTP verso claude.ai (decisione 10).
 */

import { pageFetch } from "./page-fetch.js";

const BASE = "https://claude.ai";

/** Intervallo tra chiamate (impostazioni). */
let gapMs = 200;
/** Timeout per richiesta. */
let requestTimeoutMs = 30_000;
/** Tentativi massimi. */
let maxRetriesDefault = 5;

export function setRequestGapMs(ms) {
  const n = Number(ms);
  gapMs = Number.isFinite(n) ? Math.max(0, Math.min(5000, n)) : 200;
}

export function setRequestTimeoutMs(ms) {
  const n = Number(ms);
  requestTimeoutMs = Number.isFinite(n)
    ? Math.max(5000, Math.min(120_000, n))
    : 30_000;
}

export function setMaxRetries(n) {
  const v = Number(n);
  maxRetriesDefault = Number.isFinite(v) ? Math.max(1, Math.min(10, v)) : 5;
}

export function getRequestGapMs() {
  return gapMs;
}

export function sleep(ms, signal) {
  if (signal?.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export async function gap(signal) {
  await sleep(gapMs, signal);
}

export function throwIfAborted(signal) {
  if (signal?.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }
}

function backoffMs(attempt) {
  const base = Math.min(15_000, 400 * 2 ** (attempt - 1));
  const jitter = Math.random() * 0.5 * base;
  return Math.floor(base * 0.75 + jitter);
}

function shouldRetryStatus(status) {
  return status === 408 || status === 429 || status >= 500;
}

function mergeSignals(timeoutMs, outer) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onOuter = () => controller.abort();
  if (outer) {
    if (outer.aborted) controller.abort();
    else outer.addEventListener("abort", onOuter, { once: true });
  }
  return {
    signal: controller.signal,
    cleanup() {
      clearTimeout(timer);
      outer?.removeEventListener("abort", onOuter);
    },
  };
}

/**
 * @param {string} path
 * @param {{ maxAttempts?: number, signal?: AbortSignal, method?: string, body?: any, viaPage?: boolean, headers?: Record<string, string> }} [opts]
 */
export function claudeFetchJson(path, opts = {}) {
  return claudeFetch(path, opts, (res) => res.json());
}

/** Come claudeFetchJson, ma restituisce i byte della risposta. */
export function claudeFetchBytes(path, opts = {}) {
  return claudeFetch(
    path,
    { ...opts, headers: { Accept: "*/*", ...(opts.headers || {}) } },
    (res) => res.arrayBuffer(),
  );
}

async function claudeFetch(path, opts, read) {
  const maxAttempts = opts.maxAttempts ?? maxRetriesDefault;
  let attempt = 0;

  while (true) {
    throwIfAborted(opts.signal);
    attempt += 1;
    const merged = mergeSignals(requestTimeoutMs, opts.signal);

    try {
      const headers = {
        Accept: "application/json",
        ...(opts.headers || {}),
      };
      if (path.startsWith("/v1/") && !headers["anthropic-version"]) {
        headers["anthropic-version"] = "2023-06-01";
      }

      if (opts.body !== undefined) headers["Content-Type"] = "application/json";

      const send = opts.viaPage ? pageFetch : fetch;
      const res = await send(`${BASE}${path}`, {
        method: opts.method || "GET",
        credentials: "include",
        signal: merged.signal,
        headers,
        ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
      });

      if (res.ok) {
        return await read(res);
      }

      const retriable = shouldRetryStatus(res.status);
      const bodyText = await res.text().catch(() => "");
      if (!retriable || attempt >= maxAttempts) {
        const httpErr = new Error(
          `HTTP ${res.status} su ${path}${bodyText ? `: ${bodyText.slice(0, 180)}` : ""}`,
        );
        httpErr.status = res.status;
        throw httpErr;
      }
    } catch (err) {
      if (err?.name === "AbortError") {
        throwIfAborted(opts.signal);
        // timeout locale: ritenta se possibile
      } else if (err?.message?.startsWith("HTTP ")) {
        throw err;
      }
      if (attempt >= maxAttempts) {
        if (err?.name === "AbortError" && opts.signal?.aborted) throw err;
        throw new Error(
          `Rete/timeout su ${path} (tentativo ${attempt}): ${err?.message || err}`,
        );
      }
    } finally {
      merged.cleanup();
    }

    await sleep(backoffMs(attempt), opts.signal);
  }
}

export async function resolveOrgId(signal) {
  throwIfAborted(signal);
  const cookie = await chrome.cookies.get({
    url: "https://claude.ai/",
    name: "lastActiveOrg",
  });
  if (cookie?.value) {
    return decodeURIComponent(cookie.value);
  }

  const orgs = await claudeFetchJson("/api/organizations", { signal });
  const list = Array.isArray(orgs) ? orgs : orgs?.data || [];
  if (list.length === 1 && list[0]?.uuid) {
    return list[0].uuid;
  }
  if (list.length > 1) {
    throw new Error(
      "Cookie lastActiveOrg assente e ci sono più organizzazioni: impossibile scegliere in modo sicuro.",
    );
  }
  throw new Error("Impossibile determinare orgId (cookie e /api/organizations vuoti).");
}

/**
 * Canali Claude (/v1/code/channels). I progetti creati dopo il passaggio ai
 * canali esistono solo qui: non compaiono nella lista progetti.
 * @param {AbortSignal} [signal]
 */
export async function listChannels(signal) {
  const all = [];
  const seen = new Set();
  let cursor = "";
  for (let page = 0; page < 20; page += 1) {
    throwIfAborted(signal);
    if (page > 0) await gap(signal);
    const query = new URLSearchParams({
      scope: "joined",
      include_archived: "true",
      limit: "200",
    });
    if (cursor) query.set("cursor", cursor);
    const body = await claudeFetchJson(`/v1/code/channels?${query}`, {
      signal,
      maxAttempts: 2,
    });
    const batch = Array.isArray(body?.data) ? body.data : [];
    let fresh = 0;
    for (const channel of batch) {
      const id = channel?.id;
      if (!id || seen.has(id)) continue;
      seen.add(id);
      all.push(channel);
      fresh += 1;
    }
    const next = body?.next_cursor || body?.pagination?.next_cursor || "";
    if (!fresh || !next || next === cursor) break;
    cursor = next;
  }
  return all;
}

/**
 * Progetti + canali senza progetto di origine (progetti nuovi).
 * I canali nati da un vecchio progetto sono già coperti da moved_to.
 * Un errore sui canali non blocca il sync: torna la sola lista progetti.
 * @param {string} orgId
 * @param {Function | null} onPage
 * @param {AbortSignal} [signal]
 * @param {{ onChannelError?: (err: any) => void }} [opts]
 */
export async function listAllProjects(orgId, onPage, signal, opts = {}) {
  const projects = await listLegacyProjects(orgId, onPage, signal);
  let channels = [];
  try {
    channels = await listChannels(signal);
  } catch (err) {
    if (err?.name === "AbortError") throw err;
    opts.onChannelError?.(err);
    return projects;
  }
  const byId = new Map(channels.map((c) => [c.id, c]));
  const linked = new Set();
  for (const project of projects) {
    const id = project?.moved_to?.channel_tagged_id;
    if (!id) continue;
    linked.add(id);
    project.last_activity_at = byId.get(id)?.last_activity_at || null;
  }
  for (const channel of channels) {
    if (linked.has(channel.id)) continue;
    projects.push({
      uuid: channel.id,
      name: channel.name || channel.id,
      description: channel.topic || "",
      created_at: channel.created_at || null,
      updated_at: channel.updated_at || channel.created_at || null,
      last_activity_at: channel.last_activity_at || null,
      archived_at: channel.archived_at || null,
      channel_id: channel.id,
      channel_only: true,
    });
  }
  return projects;
}

async function listLegacyProjects(orgId, onPage, signal) {
  const all = [];
  const seen = new Set();
  let offset = 0;
  const limit = 30;

  for (;;) {
    throwIfAborted(signal);
    if (offset > 0) await gap(signal);
    const body = await claudeFetchJson(
      `/api/organizations/${orgId}/projects?include_harmony_projects=true&limit=${limit}&offset=${offset}&creator_filter=is_creator&order_by=latest_activity`,
      { signal },
    );
    const batch = Array.isArray(body)
      ? body
      : (Array.isArray(body?.data) ? body.data : []);

    let fresh = 0;
    for (const project of batch) {
      const id = project?.uuid;
      if (id && seen.has(id)) continue;
      if (id) seen.add(id);
      all.push(project);
      fresh += 1;
    }
    onPage?.({ offset, totalSoFar: all.length });

    const hasMore = body?.pagination?.has_more ?? body?.has_more;
    if (batch.length === 0 || fresh === 0) break;
    if (hasMore === false) break;
    if (batch.length < limit) break;
    offset += limit;
  }

  return all;
}

export async function fetchProjectMeta(orgId, projectId, signal) {
  return claudeFetchJson(
    `/api/organizations/${orgId}/projects/${projectId}`,
    { signal },
  );
}

export async function fetchProjectDocs(orgId, projectId, signal) {
  const body = await claudeFetchJson(
    `/api/organizations/${orgId}/projects/${projectId}/docs`,
    { signal },
  );
  return projectItems(body, "docs");
}

/**
 * `complete` è true solo se la risposta è una lista riconosciuta, non vuota e
 * senza altre pagine: è la condizione per dedurre che un elemento assente è
 * stato eliminato. Una lista vuota può essere un endpoint che ha smesso di
 * rispondere, quindi non basta.
 * @param {any} body
 * @param {"docs" | "files"} key
 * @returns {{ items: any[], complete: boolean }}
 */
function projectItems(body, key) {
  const items = [body, body?.data, body?.[key]].find(Array.isArray) || [];
  const hasMore = body?.pagination?.has_more ?? body?.has_more;
  return { items, complete: items.length > 0 && !hasMore };
}

export async function fetchProjectFiles(orgId, projectId, signal) {
  const body = await claudeFetchJson(
    `/api/organizations/${orgId}/projects/${projectId}/files`,
    { signal },
  );
  return projectItems(body, "files");
}

export async function listAllConversations(orgId, onPage, signal) {
  const all = [];
  let offset = 0;
  const limit = 30;

  for (;;) {
    throwIfAborted(signal);
    if (offset > 0) await gap(signal);
    const body = await claudeFetchJson(
      `/api/organizations/${orgId}/chat_conversations_v2?limit=${limit}&offset=${offset}&consistency=eventual`,
      { signal },
    );
    const batch = Array.isArray(body?.data) ? body.data : [];
    all.push(...batch);
    onPage?.({ offset, totalSoFar: all.length });

    const hasMore = Boolean(body?.has_more);
    if (!hasMore || batch.length === 0) break;
    offset += limit;
  }

  return all;
}

/**
 * Lista chat classiche per il delta. La lista arriva dalla più recente:
 * ci si ferma alla prima pagina in cui nessuna chat è nuova o aggiornata
 * rispetto all'indice. Le chat dopo quella pagina sono più vecchie e già note.
 * @param {string} orgId
 * @param {(item: any) => boolean} isUnchanged
 * @param {AbortSignal} [signal]
 * @returns {Promise<{ list: any[], complete: boolean, oldestUpdatedAt: string }>}
 */
export async function listRecentConversations(orgId, isUnchanged, signal) {
  const all = [];
  let offset = 0;
  const limit = 30;
  let complete = true;

  for (;;) {
    throwIfAborted(signal);
    if (offset > 0) await gap(signal);
    const body = await claudeFetchJson(
      `/api/organizations/${orgId}/chat_conversations_v2?limit=${limit}&offset=${offset}&consistency=eventual`,
      { signal },
    );
    const batch = Array.isArray(body?.data) ? body.data : [];
    all.push(...batch);

    const hasMore = Boolean(body?.has_more);
    if (!hasMore || batch.length === 0) break;
    if (batch.every((item) => isUnchanged(item))) {
      complete = false;
      break;
    }
    offset += limit;
  }

  let oldestMs = Infinity;
  let oldestUpdatedAt = "";
  for (const item of all) {
    const ms = Date.parse(item?.updated_at || "");
    if (Number.isFinite(ms) && ms < oldestMs) {
      oldestMs = ms;
      oldestUpdatedAt = item.updated_at;
    }
  }
  return { list: all, complete, oldestUpdatedAt };
}

function conversationUpdatedMs(item) {
  const ms = Date.parse(item?.updated_at || "");
  return Number.isNaN(ms) ? 0 : ms;
}

/**
 * Chat di un singolo progetto. Dopo lo spostamento sui canali, alcune
 * conversazioni non compaiono in chat_conversations_v2.
 */
export async function listProjectConversations(orgId, projectId, signal) {
  const all = [];
  const seen = new Set();
  let offset = 0;
  const limit = 100;

  for (;;) {
    throwIfAborted(signal);
    if (offset > 0) await gap(signal);
    const body = await claudeFetchJson(
      `/api/organizations/${orgId}/projects/${projectId}/conversations_v2?limit=${limit}&offset=${offset}`,
      { signal, maxAttempts: 1 },
    );
    const batch = Array.isArray(body)
      ? body
      : (Array.isArray(body?.data) ? body.data : []);

    let fresh = 0;
    for (const raw of batch) {
      const id = raw?.uuid;
      if (id && seen.has(id)) continue;
      if (id) seen.add(id);
      const item = raw?.project_uuid ? raw : { ...raw, project_uuid: projectId };
      all.push(item);
      fresh += 1;
    }

    const hasMore = body?.pagination?.has_more ?? body?.has_more;
    if (batch.length === 0 || fresh === 0) break;
    if (hasMore === false) break;
    if (batch.length < limit) break;
    offset += limit;
  }

  return all;
}

/**
 * Unisce la lista globale con le chat lette progetto per progetto.
 * Se lo stesso uuid c'è in entrambe, tiene l'updated_at più recente.
 * Un progetto illeggibile non interrompe il resto.
 */
export async function mergeProjectConversations(orgId, projects, baseList, opts = {}) {
  const { signal, onError } = opts;
  const byId = new Map();
  for (const item of baseList || []) {
    if (item?.uuid) byId.set(item.uuid, item);
  }

  let added = 0;
  let refreshed = 0;
  let failed = 0;

  for (const project of projects || []) {
    const projectId = project?.uuid;
    if (!projectId) continue;
    throwIfAborted(signal);
    await gap(signal);

    let batch = [];
    try {
      batch = await listProjectConversations(orgId, projectId, signal);
    } catch (err) {
      if (err?.name === "AbortError") throw err;
      failed += 1;
      onError?.(project, err);
      continue;
    }

    for (const item of batch) {
      const id = item?.uuid;
      if (!id) continue;
      const prev = byId.get(id);
      if (!prev) {
        byId.set(id, item);
        added += 1;
        continue;
      }
      if (conversationUpdatedMs(item) > conversationUpdatedMs(prev)) {
        byId.set(id, { ...prev, ...item });
        refreshed += 1;
      }
    }
  }

  return {
    list: [...byId.values()],
    added,
    refreshed,
    failed,
  };
}

export async function fetchConversation(orgId, chatId, signal) {
  return claudeFetchJson(
    `/api/organizations/${orgId}/chat_conversations/${chatId}` +
      `?tree=True&rendering_mode=messages&render_all_tools=true&consistency=eventual`,
    { signal },
  );
}

/**
 * Esistenza chat per soft-delete.
 * Ritorna solo "missing" su HTTP 404 esplicito.
 * Rete/timeout/5xx/429/altro → "uncertain" (non spostare).
 * @param {string} orgId
 * @param {string} chatId
 * @param {AbortSignal} [signal]
 * @returns {Promise<"exists" | "missing" | "uncertain">}
 */
export async function probeConversationExistence(orgId, chatId, signal) {
  throwIfAborted(signal);
  // I thread dei canali (cmsg_) non esistono su chat_conversations: un 404
  // qui non è una cancellazione.
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(String(chatId || ""))) {
    return "uncertain";
  }
  const path =
    `/api/organizations/${orgId}/chat_conversations/${chatId}` +
    `?tree=True&rendering_mode=messages&render_all_tools=true&consistency=eventual`;

  // Un solo tentativo: niente retry su 5xx qui (sarebbe "incerto" comunque).
  const merged = mergeSignals(requestTimeoutMs, signal);
  try {
    const res = await fetch(`${BASE}${path}`, {
      method: "GET",
      credentials: "include",
      signal: merged.signal,
      headers: { Accept: "application/json" },
    });

    if (res.status === 404) {
      return "missing";
    }
    if (res.ok) {
      try {
        const body = await res.json();
        if (!body || typeof body !== "object" || Array.isArray(body)) {
          return "uncertain";
        }
        if (!body.uuid && !body.chat_messages) {
          return "uncertain";
        }
        return "exists";
      } catch {
        return "uncertain";
      }
    }
    // 408, 429, 5xx, altri 4xx → dubbio
    return "uncertain";
  } catch (err) {
    if (err?.name === "AbortError") {
      throwIfAborted(signal);
      return "uncertain";
    }
    return "uncertain";
  } finally {
    merged.cleanup();
  }
}

/**
 * Esistenza di un thread di canale per soft-delete.
 * "missing" solo su 404 esplicito; "exists" solo se torna almeno un messaggio.
 * @param {string} channelId
 * @param {string} threadId
 * @param {AbortSignal} [signal]
 * @returns {Promise<"exists" | "missing" | "uncertain">}
 */
export async function probeThreadExistence(channelId, threadId, signal) {
  throwIfAborted(signal);
  if (!/^chan_[A-Za-z0-9]+$/.test(String(channelId || ""))) return "uncertain";
  if (!/^cmsg_[A-Za-z0-9]+$/.test(String(threadId || ""))) return "uncertain";
  const path = `/v1/code/channels/${channelId}/threads/${threadId}?limit=1`;

  const merged = mergeSignals(requestTimeoutMs, signal);
  try {
    const res = await fetch(`${BASE}${path}`, {
      method: "GET",
      credentials: "include",
      signal: merged.signal,
      headers: { Accept: "application/json", "anthropic-version": "2023-06-01" },
    });
    if (res.status === 404) return "missing";
    if (!res.ok) return "uncertain";
    try {
      const body = await res.json();
      return Array.isArray(body?.data) && body.data.length > 0
        ? "exists"
        : "uncertain";
    } catch {
      return "uncertain";
    }
  } catch (err) {
    if (err?.name === "AbortError") throwIfAborted(signal);
    return "uncertain";
  } finally {
    merged.cleanup();
  }
}
