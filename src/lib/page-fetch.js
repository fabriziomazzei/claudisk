/**
 * Richieste eseguite dentro una scheda di claude.ai.
 * files:list e files:open sono POST: dall'estensione Claude li rifiuta (401),
 * dalla pagina li accetta. Li esegue il content script, che ammette solo
 * questi due percorsi. Se nessuna scheda risponde, ne apre una in background.
 */

const READY_TIMEOUT_MS = 30_000;
const PAGE_URL = "https://claude.ai/new";

/** @type {number | null} */
let tabId = null;
/** @type {number | null} scheda aperta da ClauDisk, da chiudere a fine sync */
let ownTabId = null;

async function answers(id) {
  try {
    const res = await chrome.tabs.sendMessage(id, { type: "claudisk-ping" });
    return res?.ok === true;
  } catch {
    return false;
  }
}

async function findTab() {
  if (tabId != null && (await answers(tabId))) return tabId;
  tabId = null;
  const tabs = await chrome.tabs.query({ url: "https://claude.ai/*" });
  for (const tab of tabs) {
    // Le schede aperte prima di ricaricare l'estensione non rispondono.
    if (tab.id != null && !tab.discarded && (await answers(tab.id))) {
      tabId = tab.id;
      return tabId;
    }
  }
  await closePageTab();
  const created = await chrome.tabs.create({ url: PAGE_URL, active: false });
  ownTabId = created.id;
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 300));
    if (await answers(ownTabId)) {
      tabId = ownTabId;
      return tabId;
    }
  }
  throw new Error("La scheda di claude.ai non risponde: aprila, accedi e riprova");
}

/** Le ricerche in parallelo aprirebbero più schede: una alla volta. */
let finding = null;
function ensureTab() {
  finding ??= findTab().finally(() => {
    finding = null;
  });
  return finding;
}

/**
 * Stessa forma di fetch, per le sole richieste ammesse dal content script.
 * @param {string} url
 * @param {{ body?: string, headers?: Record<string, string>, signal?: AbortSignal }} init
 * @returns {Promise<Response>}
 */
export async function pageFetch(url, init = {}) {
  const id = await ensureTab();
  const { signal } = init;
  const aborted = new Promise((_, reject) => {
    const stop = () => reject(new DOMException("Aborted", "AbortError"));
    if (signal?.aborted) stop();
    else signal?.addEventListener("abort", stop, { once: true });
  });
  const res = await Promise.race([
    chrome.tabs.sendMessage(id, {
      type: "claudisk-post",
      path: new URL(url).pathname,
      body: init.body,
    }),
    aborted,
  ]);
  if (!res?.status) throw new Error(res?.error || "Nessuna risposta dalla scheda di claude.ai");
  return new Response(res.text, { status: res.status });
}

/** Chiude solo la scheda aperta da ClauDisk. */
export async function closePageTab() {
  const id = ownTabId;
  ownTabId = null;
  if (id == null) return;
  if (tabId === id) tabId = null;
  await chrome.tabs.remove(id).catch(() => {});
}
