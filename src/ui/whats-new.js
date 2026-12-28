/**
 * In-app What's new feed (Settings). Keep concise; bump when shipping.
 * Versioning: patch for polish, minor for features/UX, major for breaking.
 */

/**
 * @typedef {{
 *   version: string,
 *   date: string,
 *   title: { en: string, it: string },
 *   bullets: { en: string[], it: string[] },
 * }} WhatsNewRelease
 */

/** @type {WhatsNewRelease[]} */
export const WHATS_NEW = [
  {
    version: "1.15.0",
    date: "2026-12-28",
    title: {
      en: "Only the files that changed",
      it: "Solo i file cambiati",
    },
    bullets: {
      en: [
        "In projects, Update downloads only files that are new or have a different size or date, up to 10 at a time",
        "A text edited without changing its size or date is picked up by a Full sync",
      ],
      it: [
        "Nei progetti, Aggiorna scarica solo i file nuovi o con dimensione o data diverse, fino a 10 alla volta",
        "Un testo modificato senza cambiare dimensione né data viene ripreso dal Sync completo",
      ],
    },
  },
  {
    version: "1.14.0",
    date: "2026-12-27",
    title: {
      en: "Faster updates",
      it: "Aggiornamenti più veloci",
    },
    bullets: {
      en: [
        "Update skips projects with no activity since the last sync. The first one still reads everything once",
        "Project files missing on disk are found and downloaded again, if they are still on Claude",
      ],
      it: [
        "Aggiorna salta i progetti senza attività dall'ultimo sync. Il primo rilegge ancora tutto una volta",
        "I file di progetto spariti dal disco vengono trovati e riscaricati, se sono ancora su Claude",
      ],
    },
  },
  {
    version: "1.13.1",
    date: "2026-12-26",
    title: {
      en: "Indexes and checks",
      it: "Indici e controlli",
    },
    bullets: {
      en: [
        "Check vault works with project conversations, and their links in INDICE.md open the right page",
        "The dry-run shows the real number of remaining items",
      ],
      it: [
        "Controlla vault funziona con le conversazioni dei progetti, e i loro link in INDICE.md aprono la pagina giusta",
        "Il piano mostra il numero reale di elementi rimanenti",
      ],
    },
  },
  {
    version: "1.13.0",
    date: "2026-12-26",
    title: {
      en: "Every project conversation",
      it: "Tutte le conversazioni dei progetti",
    },
    bullets: {
      en: [
        "Projects now include every conversation, also resolved and archived ones. Before, only a few per project were read",
        "Office attachments that failed with a 404 error are downloaded",
      ],
      it: [
        "I progetti ora includono tutte le conversazioni, anche risolte e archiviate. Prima se ne leggevano solo alcune",
        "Si scaricano gli allegati Office che davano errore 404",
      ],
    },
  },
  {
    version: "1.12.0",
    date: "2026-12-26",
    title: {
      en: "Skip file types",
      it: "Salta i tipi di file che non ti servono",
    },
    bullets: {
      en: ["New option in Capture: file types to skip, such as videos, archives and fonts"],
      it: ["Nuova opzione in Cattura: tipi di file da saltare, per esempio video, archivi e font"],
    },
  },
  {
    version: "1.11.0",
    date: "2026-12-26",
    title: {
      en: "Fewer gaps",
      it: "Meno buchi",
    },
    bullets: {
      en: [
        "A Full sync re-reads older project conversations that Claude no longer lists, with their attachments",
        "Attachments with very long names are saved, and network errors are retried",
        "Chats say which attachments were not saved, and why",
      ],
      it: [
        "Il Sync completo rilegge anche le conversazioni di progetto più vecchie che Claude non elenca più, con gli allegati",
        "Gli allegati con nomi lunghissimi si salvano, e gli errori di rete vengono ritentati",
        "Nelle chat trovi scritto quali allegati non sono stati salvati e perché",
      ],
    },
  },
  {
    version: "1.10.0",
    date: "2026-12-26",
    title: {
      en: "A sync that survives interruptions",
      it: "Un sync che sopravvive alle interruzioni",
    },
    bullets: {
      en: [
        "Progress is saved every 30 seconds: an interrupted Full sync resumes where it stopped",
        "The computer does not go to sleep on its own during a sync",
        "After a Full sync, leftover Claude chats move to _deleted/. ChatGPT, Gemini and your own files are not touched",
      ],
      it: [
        "I progressi si salvano ogni 30 secondi: un Sync completo interrotto riprende da dove era arrivato",
        "Il PC non va in sospensione da solo durante un sync",
        "Dopo un Sync completo, i resti di chat di Claude vanno in _deleted/. ChatGPT, Gemini e i tuoi file non vengono toccati",
      ],
    },
  },
  {
    version: "1.9.1",
    date: "2026-12-26",
    title: {
      en: "No more duplicate documents",
      it: "Niente più documenti doppi",
    },
    bullets: {
      en: [
        "Older projects no longer keep the same document twice, as x.docx and x.docx.txt. The next Update cleans up the old copies",
      ],
      it: [
        "I progetti vecchi non tengono più lo stesso documento due volte, come x.docx e x.docx.txt. Il prossimo Aggiorna toglie le copie vecchie",
      ],
    },
  },
  {
    version: "1.9.0",
    date: "2026-12-26",
    title: {
      en: "Skip the folders you don't need",
      it: "Salta le cartelle che non ti servono",
    },
    bullets: {
      en: [
        "New option in Capture: project folders to skip. By default build/work and build/out/shots, which hold intermediate renders",
      ],
      it: [
        "Nuova opzione in Cattura: cartelle dei progetti da saltare. Di default build/work e build/out/shots, che contengono immagini intermedie",
      ],
    },
  },
  {
    version: "1.8.0",
    date: "2026-12-26",
    title: {
      en: "See what is being copied",
      it: "Vedi cosa sta copiando",
    },
    bullets: {
      en: [
        "During a sync you see the current file, how many are left and how much has been copied",
        "Dependencies and caches such as node_modules are no longer copied from projects",
      ],
      it: [
        "Durante il sync vedi il file in corso, quanti ne mancano e quanto è già stato copiato",
        "Dipendenze e cache come node_modules non vengono più copiate dai progetti",
      ],
    },
  },
  {
    version: "1.7.1",
    date: "2026-12-26",
    title: {
      en: "Chat attachments",
      it: "Allegati delle chat",
    },
    bullets: {
      en: [
        "Office files and text attachments that failed to download are now fetched another way",
        "Retry works for failed attachments too, without a Full sync",
      ],
      it: [
        "I file Office e i testi allegati che non si scaricavano ora seguono un'altra strada",
        "Riprova funziona anche per gli allegati falliti, senza rifare il Sync completo",
      ],
    },
  },
  {
    version: "1.7.0",
    date: "2026-12-26",
    title: {
      en: "Files from every project",
      it: "I file di tutti i progetti",
    },
    bullets: {
      en: [
        "Fixed the 401 error on channel files. During a sync ClauDisk may open a claude.ai tab in the background: leave it, it closes by itself",
        "Older projects moved to channels now include the files, instructions and memory added after the move",
      ],
      it: [
        "Corretto l'errore 401 sui file dei canali. Durante il sync ClauDisk può aprire una scheda di claude.ai in background: lasciala stare, si chiude da sola",
        "I progetti vecchi spostati sui canali ora includono file, istruzioni e memoria aggiunti dopo lo spostamento",
      ],
    },
  },
  {
    version: "1.6.0",
    date: "2026-12-26",
    title: {
      en: "New projects, copied in full",
      it: "Progetti nuovi, copiati per intero",
    },
    bullets: {
      en: [
        "Projects created as channels now include instructions, files with their folders, and project memory",
        "Attachments of channel threads are saved too, if attachments are enabled. Run a Full sync once for threads already saved",
      ],
      it: [
        "I progetti nati come canali ora includono istruzioni, file con le loro cartelle e memoria del progetto",
        "Si salvano anche gli allegati dei thread, se gli allegati sono attivi. Fai un Sync completo una volta per i thread già salvati",
      ],
    },
  },
  {
    version: "1.5.0",
    date: "2026-12-26",
    title: {
      en: "A safer sync",
      it: "Un sync più sicuro",
    },
    bullets: {
      en: [
        "Sync stops if the active Claude account or workspace is not the one the folder belongs to",
        "An empty reply from Claude no longer overwrites a good chat, and projects that fail to download are retried",
        "Docs deleted on Claude move to _deleted/; docs with the same name no longer overwrite each other",
        "Code artifacts include later edits. Run a Full sync once to fix chats already saved",
      ],
      it: [
        "Il sync si ferma se l'account o lo spazio Claude attivo non è quello della cartella",
        "Una risposta vuota di Claude non sovrascrive più una chat buona, e i progetti non scaricati vengono riprovati",
        "I documenti eliminati su Claude vanno in _deleted/; quelli omonimi non si sovrascrivono più",
        "Gli artefatti di codice includono le modifiche successive. Fai un Sync completo una volta per sistemare le chat già salvate",
      ],
    },
  },
  {
    version: "1.4.0",
    date: "2026-12-20",
    title: {
      en: "A lighter vault",
      it: "Un vault più leggero",
    },
    bullets: {
      en: [
        "New option: raw API JSON in _raw/, off by default. Nothing reads it back, and it was often the heaviest part of the vault",
        "Code artifacts: .gitignore, .gitattributes and .gitmodules are saved as gitignore.txt and similar, so they no longer change what a Git repo containing the vault tracks",
      ],
      it: [
        "Nuova opzione: JSON grezzo dell'API in _raw/, spenta di default. Nessuno lo rilegge, e spesso era la parte più pesante del vault",
        "Artefatti di codice: .gitignore, .gitattributes e .gitmodules vengono salvati come gitignore.txt e simili, così non cambiano più cosa traccia un repo Git che contiene il vault",
      ],
    },
  },
  {
    version: "1.3.0",
    date: "2026-10-12",
    title: {
      en: "Projects visible again",
      it: "I progetti si vedono di nuovo",
    },
    bullets: {
      en: [
        "Project list follows Claude's new endpoint, including archived projects moved to channels",
        "Update reports projects with a newer updated_at, not only ones never seen before",
        "Chats are also collected from each project's own conversation list",
        "New project threads are read from the channel, which the old chat list does not include",
        "Removed the Update button on claude.ai. It covered page controls in the new layout. The toolbar badge still flags chats that are new or not yet synced",
      ],
      it: [
        "L'elenco progetti segue il nuovo endpoint di Claude, inclusi i progetti archiviati spostati nei canali",
        "Update segnala i progetti con updated_at più recente, non solo quelli mai visti",
        "Le chat si raccolgono anche dalla lista conversazioni di ogni progetto",
        "I thread nuovi si leggono dal canale del progetto, assente dalla lista chat vecchia",
        "Tolto il pulsante Aggiorna su claude.ai: col nuovo layout copriva i controlli della pagina. Il badge sull'icona resta e segnala le chat nuove o non ancora aggiornate",
      ],
    },
  },
  {
    version: "1.2.0",
    date: "2026-08-10",
    title: {
      en: "Sync controls & transparency",
      it: "Controlli sync e trasparenza",
    },
    bullets: {
      en: [
        "Default dry-run for Update, desktop notification when a sync finishes",
        "Auto-purge of `_deleted/` after N days (default 30) for privacy",
        "Skip attachments larger than a size you choose (default 25 MB)",
        "New Settings pages: What's new and About",
      ],
      it: [
        "Dry-run di default per Update, notifica desktop a fine sync",
        "Pulizia automatica di `_deleted/` dopo N giorni (default 30) per privacy",
        "Salta allegati oltre una soglia MB (default 25)",
        "Nuove pagine Impostazioni: Novità e Informazioni",
      ],
    },
  },
  {
    version: "1.1.0",
    date: "2026-08-09",
    title: {
      en: "Settings IA & deeper stats",
      it: "Impostazioni riorganizzate e stats più ricche",
    },
    bullets: {
      en: [
        "Settings as a full page with Vault / Capture / Sync / App / History",
        "Statistics as its own page (not a cramped modal)",
        "Rankings: longest idle, most messages, most files, files by project",
        "Model field stored on sync; concentration copy fixed",
      ],
      it: [
        "Impostazioni a pagina intera: Vault / Cattura / Sync / App / Cronologia",
        "Statistiche in pagina dedicata (niente più modal stretta)",
        "Classifiche: più ferme, più messaggi, più file, file per progetto",
        "Campo modello salvato al sync; testo Concentrazione sistemato",
      ],
    },
  },
  {
    version: "1.0.0",
    date: "2026-08-10",
    title: {
      en: "Initial public release",
      it: "Prima release pubblica",
    },
    bullets: {
      en: [
        "Living mirror of Claude.ai projects to a local folder you choose",
        "Incremental Update + Full sync, dry-run plan, soft-delete to `_deleted/`",
        "Markdown chats, knowledge, artifacts, attachments, memory, indexes",
        "EN default UI (IT available), onboarding tour, MIT, local-only privacy",
      ],
      it: [
        "Mirror live dei progetti Claude.ai in una cartella locale a scelta",
        "Update incrementale + sync completo, piano dry-run, soft-delete in `_deleted/`",
        "Chat Markdown, knowledge, artefatti, allegati, memoria, indici",
        "UI in inglese di default (IT disponibile), tour, MIT, solo dati locali",
      ],
    },
  },
];

/**
 * @param {HTMLElement} root
 * @param {"en" | "it"} locale
 */
export function renderWhatsNew(root, locale = "en") {
  if (!root) return;
  const lang = locale === "it" ? "it" : "en";
  root.innerHTML = WHATS_NEW.map((rel) => {
    const bullets = (rel.bullets[lang] || rel.bullets.en)
      .map((b) => `<li>${escapeHtml(b)}</li>`)
      .join("");
    return (
      `<article class="whats-card">` +
      `<header class="whats-card-head">` +
      `<strong>v${escapeHtml(rel.version)}</strong>` +
      `<span class="muted">${escapeHtml(rel.date)}</span>` +
      `</header>` +
      `<h3>${escapeHtml(rel.title[lang] || rel.title.en)}</h3>` +
      `<ul>${bullets}</ul>` +
      `</article>`
    );
  }).join("");
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
