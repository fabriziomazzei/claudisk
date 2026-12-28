# Changelog

All notable changes to ClauDisk are documented here.

## [1.15.0] - 2026-12-28

### Changed
- In channel projects, Update downloads only files that are new or have a different size or date. Before, one message in a project was enough to re-read all its text files.
- Folders and files of channel projects are read up to 10 at a time. If Claude limits the requests, ClauDisk waits and continues one at a time.
- The progress line counts only the files to download, and the log says how many they are.

### Known limits
- Claude does not expose a modified date for channel files. A text edited without changing its size or date is picked up only by a Full sync, which logs how many it found.

## [1.14.0] - 2026-12-27

### Fixed
- Project docs and files listed in the index but missing on disk are dropped from the index and downloaded again if they are still on Claude. Before, "Check vault" kept reporting them and no update repaired them.

### Changed
- Update skips files, instructions, memory and conversations of channel projects with no activity since the last sync. The first Update after this version still reads everything once. A file added to a project without any activity is picked up at the next activity, or with a Full sync.

## [1.13.1] - 2026-12-26

### Fixed
- "Check vault" no longer reports every channel conversation as an ID mismatch.
- `INDICE.md` links to channel conversations open the right page.
- The dry-run list says how many items are really left, not only those in the sample.
- The log no longer says "deleted on Claude" for files skipped by your settings.

## [1.13.0] - 2026-12-26

### Fixed
- Channel projects listed only a few conversations per status: the rest were missing with no error. ClauDisk now reads every status, including resolved and archived, page by page.
- Office attachments that failed with HTTP 404 are downloaded from the address claude.ai uses for its preview. The content is checked before saving.
- Up to 200 attachments per channel are listed instead of 100. For channels with more, ClauDisk also looks inside the messages.

## [1.12.0] - 2026-12-26

### Added
- Settings, Capture: "File types to skip", for project files and chat attachments. Empty by default. Copies already saved move to `_deleted/` with a Full sync, and chats still mention the skipped attachment.

## [1.11.0] - 2026-12-26

### Added
- A Full sync also re-reads channel threads that Claude's list no longer shows but that still exist, with their attachments. Before, they were only checked for deletion.
- Chats mention attachments that were not saved, with the reason: too large, no longer on Claude, download failed.

### Fixed
- Attachments with very long names failed on Windows. Names over 90 characters are shortened.
- An attachment is retried after a network error, for example when the computer wakes up.
- Attachment lists cut off by Claude without a cursor: ClauDisk tries to read the following pages.

## [1.10.0] - 2026-12-26

### Added
- The index is saved every 30 seconds during a sync, and when a sync is stopped or fails. Before, it was saved only at the end, so an interrupted sync left no trace.
- An interrupted Full sync resumes from where it stopped. It starts over if settings or version changed, or after 7 days.
- After a Full sync, Claude chats on disk that are not in the index move to `_deleted/` if they no longer exist on Claude or are old copies. Chats that still exist are kept and added to the index. Files without a claude.ai address, such as ChatGPT or Gemini chats, are never touched.
- The computer does not go to sleep on its own during a sync (new `power` permission).

## [1.9.1] - 2026-12-26

### Fixed
- Older projects moved to channels kept two identical copies of some documents, such as `x.docx` and `x.docx.txt`. ClauDisk now recognizes them as one and removes the old copy on the next Update.

## [1.9.0] - 2026-12-26

### Added
- Settings, Capture: "Project folders to skip". By default `build/work` and `build/out/shots`, intermediate renders that can be most of a project's files. Final images in other folders are still copied.

## [1.8.0] - 2026-12-26

### Added
- Progress shows the file being processed in channel projects, with file count and size, and each file moves the bar.
- The log lists the folders with the most files for projects with more than 100 files.

### Changed
- Channel projects skip dependencies and caches (`node_modules`, `.git`, `__pycache__`, `.venv`, `.next` and similar). Copies already saved move to `_deleted/`.

## [1.7.1] - 2026-12-26

### Fixed
- Office files uploaded in a chat (xlsx, docx, pptx) failed with HTTP 404. ClauDisk now also tries the conversation's own file address.
- Text attachments without a download address (transcripts, code) are saved from the text Claude returns. For a document such as `x.docx` only the text is available, saved as `x.docx.txt`.
- "Retry" also works for failed attachments: it captures only their chats again, with no Full sync.

## [1.7.0] - 2026-12-26

### Added
- Older projects that Claude moved to channels also get their channel files, instructions and memory. Their old docs list stopped updating at the move. A channel file replaces the old doc with the same name; the old copy goes to `_deleted/` if it differs.

### Fixed
- Channel files failed with HTTP 401: Claude accepts those requests only from its own page. ClauDisk now runs them in an open claude.ai tab, or opens one in the background and closes it at the end.

## [1.6.0] - 2026-12-26

### Added
- Projects created as channels are now copied in full: instructions (`_progetto.md`), files with their folders (`knowledge/`) and project memory (`memoria/`). Before, only their threads were saved.
- Attachments of channel threads, using the existing attachment options. Threads already saved need one Full sync.

### Changed
- The MB limit also applies to files of channel projects.
- `AGENTS.md` describes the `memoria/` folder.

### Known limits
- Claude does not expose a modified date for channel files. Text files are re-read when the project has new activity; a PDF or other binary changed without a new size or date needs a Full sync.

## [1.5.0] - 2026-12-26

### Added
- Sync and dry-run stop if the active Claude account or workspace is not the one the folder belongs to. Before, every chat looked deleted and could be moved to `_deleted/`.

### Fixed
- A chat that Claude returns without messages no longer overwrites the good copy on disk. It is reported as an error and retried on the next Update.
- If a project's docs or files fail to download, the next Update retries that project instead of treating it as done.
- Project docs and files deleted on Claude move to `_deleted/` and leave the indexes. If Claude returns an empty list, nothing is moved.
- Project docs with the same name no longer overwrite each other. Existing collisions are repaired when the project is synced again.
- Code artifacts include later `str_replace` edits, and files with the same name in different folders are kept apart (`index.html`, `index-2.html`).
- `_health.json` is written only by a sync. A background check rewrote it every minute and erased the last sync date.

### Changed
- The starter `wiki/mappa-temi.md` contains a neutral example row.

## [1.4.0] - 2026-12-20

### Added
- Settings: "Raw API JSON (_raw/ folder)", off by default. Nothing in ClauDisk reads `_raw/` back, and it was often the heaviest part of the vault (224 MB of 305 MB in a real vault). Existing `_raw/` folders are left untouched; delete them by hand if you don't need them.

### Changed
- Code artifacts: Git control files (`.gitignore`, `.gitattributes`, `.gitmodules`) are saved as `gitignore.txt` and similar. Under their real name they silently changed what a Git repo containing the vault would track.

## [1.3.0] - 2026-10-12

### Fixed
- Project discovery follows Claude's current project list, including archived projects that were moved to channels. The previous list came back empty, so sync saw no projects.
- Update dry-run reports projects whose `updated_at` is newer than the index. Before, it only counted project ids that had never been seen, so a changed project looked like "nothing to update".
- Chat discovery also reads each project's own conversation list. Threads missing from the global chat list, or listed there with an older `updated_at`, are included.
- New project chats are read from the channel thread list (`/v1/code/channels/…/threads`). Those threads are not in the old conversation list.

### Removed
- Floating Update button on claude.ai. Claude's new layout placed it over page controls. The toolbar icon still badges when chats are new or not yet synced, and it still opens ClauDisk.

## [1.2.0] - 2026-08-10

### Added
- Settings: desktop notification when a sync finishes
- Settings: auto-purge `_deleted/` after N days (default 30)
- Settings: skip message attachments larger than N MB (default 25)
- Settings pages: What's new and About
- Clearer “Default dry-run for Update” label

### Changed
- Version badge / packaging to 1.2.0
- Home tagline: free, always current, across every project

## [1.1.0] - 2026-08-09

### Added 
- Settings full page (Vault / Capture / Sync / App / History)
- Statistics full page with rankings (idle, messages, files)
- Model stored into the chat index on sync

### Fixed
- Concentration copy; scrollbar layout shift on Statistics

## [1.0.0] - 2026-08-10

### Added
- English as default UI language; Italian available in Settings
- Product packaging (license, privacy, zip script)
- Official C+D disk logo in toolbar icons and app header
- Footer credit: Fabrizio Mazzei ([fabriziomazzei.it](https://www.fabriziomazzei.it/))
- Spotlight onboarding tour (skippable, replay from Settings)
- Toolbar badge for new/changed chats
- `_locales` en/it for Chrome Web Store name and description
- `minimum_chrome_version`: 116

### Changed
- Source layout under `src/` (`background`, `content`, `ui`, `lib`)
- App page: `src/ui/claudisk.html`
- Tagline: “Your Claude.ai projects, mirrored live to disk”
- Statistics moved to a dedicated dialog (header link); sync history lives under Settings
- Onboarding highlights Statistics instead of dry-run toggle
- User-visible stats / plan notes / activity log humanization respect EN/IT

### Notes
- First public-facing version number. SemVer: breaking changes will bump major.

## [0.17.0] - 2026-08-09

### Added
- Dry-run plan before write (confirm / cancel)
- Heuristic frontmatter tags (no external API)
- Related-chat links (same project / title overlap)
- Vault verify (index ↔ disk)

## [0.16.0] - 2026-08-08

### Notes
- Last pre-brand build as “Claude Mirror” feature set (sync, mirror UI, captures).
