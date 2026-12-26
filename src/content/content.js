/**
 * While claude.ai is open, count chats and projects newer than the last sync
 * and push that count to the toolbar badge. The page itself stays untouched:
 * Claude's layout has no room for an overlay button.
 */

/**
 * Reads channel files on behalf of the ClauDisk tab: Claude accepts these POSTs
 * only from its own page. Two read-only endpoints, nothing else.
 */
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return;
  if (message?.type === "claudisk-ping") {
    sendResponse({ ok: true });
    return;
  }
  if (message?.type !== "claudisk-post") return;
  if (!/^\/v1\/code\/channels\/chan_[A-Za-z0-9]+\/files:(list|open)$/.test(message.path)) {
    sendResponse({ error: "path not allowed" });
    return;
  }
  (async () => {
    try {
      const res = await fetch(`https://claude.ai${message.path}`, {
        method: "POST",
        credentials: "include",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "anthropic-version": "2023-06-01",
        },
        body: message.body,
      });
      sendResponse({ status: res.status, text: await res.text() });
    } catch (err) {
      sendResponse({ error: err?.message || String(err) });
    }
  })();
  return true;
});

(async () => {
  const MIRROR_SYNC_KEY = "mirrorSync";
  const MIRROR_SETUP_KEY = "mirrorSetup";
  const REFRESH_MS = 10 * 60 * 1000;

  document.getElementById("claudisk-aggiorna")?.remove();

  function isStrictlyNewer(current, saved) {
    if (!current) return false;
    if (!saved) return true;
    const a = Date.parse(current);
    const b = Date.parse(saved);
    if (Number.isNaN(a)) return false;
    if (Number.isNaN(b)) return true;
    return a > b;
  }

  function readOrgIdFromCookie() {
    const match = document.cookie.match(/(?:^|;\s*)lastActiveOrg=([^;]+)/);
    return match ? decodeURIComponent(match[1]) : null;
  }

  /** Login / OAuth callback: session API is unavailable; skip badge fetch. */
  function isAuthPage() {
    const path = location.pathname || "";
    return path === "/login" || path.startsWith("/login/");
  }

  function isExpectedBadgeFetchError(err) {
    const msg = err?.message || String(err || "");
    return (
      /Failed to fetch|NetworkError|Load failed|HTTP 401|HTTP 403/i.test(msg) ||
      err?.name === "TypeError"
    );
  }

  /**
   * Classic chats, newest first. Stops at the first page where every chat is
   * already in the mirror and unchanged: older pages hold nothing new.
   */
  async function fetchRecentConversationSummaries(orgId, isUnchanged) {
    const all = [];
    let offset = 0;
    const limit = 30;

    for (;;) {
      const url =
        `https://claude.ai/api/organizations/${orgId}/chat_conversations_v2` +
        `?limit=${limit}&offset=${offset}&consistency=eventual`;
      const res = await fetch(url, {
        credentials: "include",
        headers: { Accept: "application/json" },
      });
      if (!res.ok) {
        throw new Error(`conversation list HTTP ${res.status}`);
      }
      const body = await res.json();
      const batch = Array.isArray(body?.data) ? body.data : [];
      all.push(...batch);
      if (!body?.has_more || batch.length === 0) break;
      if (batch.every(isUnchanged)) break;
      offset += limit;
    }

    return all;
  }

  /** Channels: projects created after the move to channels live only here. */
  async function fetchChannels() {
    const res = await fetch(
      "https://claude.ai/v1/code/channels?scope=joined&include_archived=true&limit=200",
      {
        credentials: "include",
        headers: { Accept: "application/json", "anthropic-version": "2023-06-01" },
      },
    );
    if (!res.ok) {
      throw new Error(`channel list HTTP ${res.status}`);
    }
    const body = await res.json();
    return Array.isArray(body?.data) ? body.data : [];
  }

  async function fetchAllProjects(orgId) {
    const all = [];
    const seen = new Set();
    let offset = 0;
    const limit = 30;

    for (;;) {
      const url =
        `https://claude.ai/api/organizations/${orgId}/projects` +
        `?include_harmony_projects=true&limit=${limit}&offset=${offset}` +
        `&creator_filter=is_creator&order_by=latest_activity`;
      const res = await fetch(url, {
        credentials: "include",
        headers: { Accept: "application/json" },
      });
      if (!res.ok) {
        throw new Error(`project list HTTP ${res.status}`);
      }
      const body = await res.json();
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
      const hasMore = body?.pagination?.has_more ?? body?.has_more;
      if (batch.length === 0 || fresh === 0) break;
      if (hasMore === false) break;
      if (batch.length < limit) break;
      offset += limit;
    }

    return all;
  }

  function pushBadgeCount(count) {
    if (!chrome.runtime?.id) return;
    try {
      const sent = chrome.runtime.sendMessage({ type: "set-badge", count });
      if (sent && typeof sent.then === "function") {
        sent.catch(() => {
          /* offscreen/SW race or invalidated context */
        });
      }
    } catch {
      /* extension context invalidated */
    }
  }

  async function loadSetup() {
    const data = await chrome.storage.local.get(MIRROR_SETUP_KEY);
    const raw = data[MIRROR_SETUP_KEY];
    if (!raw || typeof raw !== "object") {
      return { ready: false };
    }
    return { ready: Boolean(raw.ready) };
  }

  async function refreshBadge() {
    const setup = await loadSetup();
    const syncBag = await chrome.storage.local.get(MIRROR_SYNC_KEY);
    const sync = syncBag[MIRROR_SYNC_KEY];

    if (!setup.ready) {
      pushBadgeCount(0);
      return;
    }

    const map = sync?.vistoIlByChat;
    if (!map || typeof map !== "object" || Object.keys(map).length === 0) {
      pushBadgeCount(0);
      return;
    }

    // Mid Google/OAuth login: cookie may still exist but API is unreachable.
    if (isAuthPage()) return;

    const orgId = readOrgIdFromCookie();
    if (!orgId) {
      pushBadgeCount(0);
      return;
    }

    try {
      const list = await fetchRecentConversationSummaries(
        orgId,
        (item) => Boolean(map[item?.uuid]) && !isStrictlyNewer(item?.updated_at, map[item.uuid]),
      );
      let changed = 0;
      for (const item of list) {
        if (!item?.uuid) continue;
        if (isStrictlyNewer(item.updated_at, map[item.uuid])) changed += 1;
      }

      const projectMap = sync?.updatedAtByProject;
      if (projectMap && typeof projectMap === "object") {
        try {
          const projects = await fetchAllProjects(orgId);
          for (const project of projects) {
            if (!project?.uuid) continue;
            if (isStrictlyNewer(project.updated_at, projectMap[project.uuid])) {
              changed += 1;
            }
          }
        } catch (err) {
          if (!isExpectedBadgeFetchError(err)) {
            console.warn("[claudisk] badge projects:", err);
          }
        }
      }

      // A channel with activity after the last successful sync has new or
      // updated threads (or is a new project). Cleared by the next sync.
      if (sync?.lastSuccessAt) {
        try {
          const channels = await fetchChannels();
          for (const channel of channels) {
            const last = channel?.last_activity_at || channel?.created_at;
            if (isStrictlyNewer(last, sync.lastSuccessAt)) changed += 1;
          }
        } catch (err) {
          if (!isExpectedBadgeFetchError(err)) {
            console.warn("[claudisk] badge channels:", err);
          }
        }
      }

      pushBadgeCount(changed);
    } catch (err) {
      // Expected during logout, expired session, or navigation away mid-fetch.
      if (!isExpectedBadgeFetchError(err)) {
        console.warn("[claudisk] badge:", err);
      }
    }
  }

  refreshBadge().catch(() => {});

  setInterval(() => {
    refreshBadge().catch(() => {});
  }, REFRESH_MS);

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (!changes[MIRROR_SYNC_KEY] && !changes[MIRROR_SETUP_KEY]) return;
    refreshBadge().catch(() => {});
  });
})().catch((err) => {
  console.error("[claudisk] content script failed:", err);
});
