# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

3D Model Muncher is a full-stack web app for organizing, searching, and previewing 3D printing models (`.3mf`, `.stl`) with metadata management, G-code analysis, and optional AI-powered suggestions via Google Gemini.

## Development Commands

**First-time / after changing backend utilities:**
```bash
npm run build:backend   # Compile src/utils/*.ts → dist-backend/utils/ (required before running server)
```

**Running locally (two terminals):**
```bash
npm run server   # Terminal 1: Express backend on port 3001
npm run dev      # Terminal 2: Vite dev server on port 3000 (proxies /api and /models to :3001)
```

**Other commands:**
```bash
npm run build           # Vite production build → build/
npm run preview         # Serve production build on port 4173 (still needs backend on :3001)
npm run test            # Run full Vitest suite
npm run test:watch      # Vitest in watch mode
```

**Running a single test file:**
```bash
npx vitest run tests/gcodeParser.test.ts
```

## Architecture

### Frontend/Backend Split

- **Frontend** (`src/`): React 18 + Vite 6 + Tailwind CSS 4 + Radix UI. Entry: `src/main.tsx` → `src/App.tsx`.
- **Backend** (`server.js`): Single Express 5 file handling all API routes, file scanning, and static serving.
- **Backend Utilities** (`src/utils/`): TypeScript modules shared between frontend and backend. They are compiled separately via `tsconfig.backend.json` to CommonJS in `dist-backend/utils/`. The main `tsconfig.json` has `noEmit: true` (Vite handles frontend compilation), so backend utilities **must** use the separate config.
- **Server Utilities** (`server-utils/`): Plain CommonJS modules used only by the backend (no compilation step needed).

### Data Storage (File-Based, No Database)

- `models/*-munchie.json` — metadata sidecar for each 3D model (~2-5KB after image migration)
- `models/.munchie_media/` — shared image store; files are named after their content (`<sha256>.<ext>`)
- `data/config.json` — app configuration
- `data/collections.json` — user-defined collections (and the groups nested inside them)

**`imageVersion` field in munchie.json:**
- absent (or `1`) — images are inline base64 data URLs in `parsedImages` / `userDefined.images`. Sidecars written before v2 stay like this until they are saved with images (`save-model`) or migrated. A v1 sidecar with no images never needs the field. Scan does not convert existing sidecars.
- `2` — `parsedImages` holds file names in `.munchie_media/`, `userDefined.images` holds `{ id, file }`. Every sidecar the app creates or regenerates (upload, scan, regenerate) is v2, **with or without images**.
- A v2 sidecar can still contain an inline data URL: an image that is not intact base64 of a PNG, JPEG, GIF, WebP, BMP or AVIF, or that could not be written, is left where it is rather than lost. Read paths must handle both.

**Media file rules:**
- New files are `<sha256 of the bytes>.<ext>`: identical images are stored once, different images never collide, and an existing file is never overwritten.
- Files from the older `{hash12}_{parsed|user}_{n}.{ext}` scheme are still read; the sidecar just names them.
- Files are shared, so never delete one directly. Use `mediaStore.removeUnreferenced()`, which first checks every `*-munchie.json` (including ones the listing skips) and `collections.json`, and deletes nothing if any of them cannot be read. So one corrupt or empty sidecar stops cleanup (leftover files, no data loss); the server logs why.
- Restoring a backup moves pictures that only the replaced files used to `data/backups/pre-restore-<date>/media/`; it destroys nothing.

### Server Utilities (`server-utils/`)

These are plain CommonJS modules — no compilation step, require directly from `server.js`.

- **`modelIndex.js`** — In-memory index built at startup. Eliminates per-request filesystem scanning of all munchie.json files.
  - **Keyed by sidecar path**, so same-named files in different folders (or copied folders) are all listed. `getAll()` lists them in directory-walk order, however they were added.
  - `getAll()` — returns all lightweight entries (used by `/api/models`)
  - `get(id)` / `getMunchieJsonPath(id)` / `getIdForPath(path)` / `getHidden()` / `getAllMunchieJsonPaths()` — lookups
  - `refresh(path)` — re-reads one sidecar: adds, updates, or drops it when the sidecar or model file is gone. `updateFromDisk`, `addFromDisk` and `remove` are thin wrappers.
  - `sync(root, { force })` — async: compares size and mtime, reads only new, changed and removed sidecars (all of them with `force`), and hands the event loop back as it goes.
  - `loadIndex(root)` / `configureCache(file)` / `saveCache()` — startup from the cache file. `buildIndex(root)` reads everything, synchronously.
  - Lightweight entries strip `parsedImages` and `userDefined.images` blobs (use `hasImages` / `imageCount`); for v2 models they resolve `thumbnailUrl` directly to `/api/media/<filename>` to skip the thumbnail endpoint entirely.

#### Keeping the index current

- **Never rebuild the whole index after a write.** Any code that writes or deletes a sidecar or model file calls `modelIndex.refresh(sidecarPath)`; after bulk work on unknown files (scan, restore) `await modelIndex.sync(root)` before responding. `tests/server/index-writes.test.ts` enforces this.
- `refresh` and each step of `sync` read the disk and apply it in one tick, so they can overlap with other writes. Keep it that way: no `await` between reading a sidecar and writing it back.
- Files added, edited or removed outside the app show up after a scan, `POST /api/rebuild-index` or a restart, not on the next write.
- Collection create, update and delete can yield (member checks), so they run one at a time (`oneAtATime`).
- Only `.munchie_media` is skipped. Other dot folders are listed, as earlier versions did. The index, the picture reference check, backup and conversion must agree on which folders hold models.
- **Index cache:** `data/index-cache.json` (override: `MUNCHIE_INDEX_CACHE`), written only by the real server, atomically, about 2 s after a change. At startup a sidecar is re-read only if its size or mtime differs or its model file appeared or vanished. It is safe to delete. A damaged cache, one from another models folder or from different entry-building code is ignored and the index is built from disk. A change made outside the app that keeps both size and mtime is only seen by `POST /api/rebuild-index`.

#### Performance (measured)

Synthetic STL libraries with small (v2) sidecars on a virtiofs share, 4 cores. "Before" is commit 1aaecc3. Times in ms.

| | 2k before | 2k | 10k before | 10k | 20k before | 20k |
|---|---|---|---|---|---|---|
| Start, no cache | 647 | 649 | 1864 | 1963 | 5699 | 4281 |
| Start, warm cache | 617 | 313 | 1826 | 513 | 3342 | 721 |
| Upload one model | 349 | 16 | 1508 | 15 | 3107 | 16 |
| Create a collection (1 model) | 608 | 18 | 2889 | 22 | 5708 | 23 |
| Delete one model | 308 | 9 | 1320 | 12 | 2731 | 32 |
| Delete a model with pictures | 607 | 467 | 2876 | 1712 | 6144 | 3466 |
| Scan, nothing new | 1410 | 840 | 6718 | 4135 | 30937 | 8287 |
| Longest `/api/health` delay during the scan | 1408 | 44 | 6720 | 54 | 30934 | 55 |

- With 10k v1 sidecars (60 KB each): warm start 2428 → 514, upload 1911 → 16, scan 26552 → 4859, peak memory 1481 → 247 MB.
- Memory with small sidecars, end of run: 10k 238 → 246 MB, 20k 248 → 387 MB (peak 365 → 387).
- Collection changes write `collections.json` only (under 40 ms for 500 members at 10k on local ext4).
- Deleting a picture reads every sidecar once to check that nothing else uses it.

#### Model ids

The `id` stored in a sidecar is kept as-is, so existing API clients and `collections.json` keep working. Ids must be unique, though:

- When several sidecars store the same id, the one that already has it keeps it (remembered in the index cache), so a later copy cannot take it over. With no history (first build, cache deleted) it is the oldest (`created`, then shortest path); the others are listed as `<id>~<8 hex chars of md5(relative sidecar path)>`. The suffix is deterministic, and building the index never writes to disk.
- The suffixed id is persisted when the app next writes that sidecar (save, regenerate, joining a collection), via `modelIndex.resolveId(path, storedId)`. **Any new code that writes a sidecar must do the same**, and code that compares a sidecar's id against `collections.json` must compare the resolved one.
- Upload names a new model after its file; if that id is taken it stores the suffixed form (`idForNewModel`).
- Regenerate keeps a sidecar's existing id.

- **`mediaStore.js`** — the files in `.munchie_media/`.
  - `storeDataUrl(dataUrl, modelsRoot)` — validates and writes an image; returns its name, or `null` (keep the data URL).
  - `findUnreferenced(names, modelsRoot, otherJsonFiles)` — which of them nothing refers to.
  - `removeUnreferenced(names, modelsRoot, otherJsonFiles)` — deletes those nothing refers to. Unchanged sidecars are only stat'ed after the first call (about 50 ms at 10k models). Call it after the change is written, once per bulk operation.
  - `getMediaDir(modelsRoot)` — returns path to `.munchie_media/` directory.
- **`imageExtractor.js`** — the v1/v2 sidecar formats.
  - `externalizeImages(model, modelsRoot)` — moves data URLs to files and turns `/api/media/` URLs sent back by the client into file names. Used by every sidecar write.
  - `translateV2ToUrls(model)` — converts v2 filenames to `/api/media/` URLs for client consumption.
- **`migration.js`** — the v1 → v2 migration: `dryRun` (writes nothing), `start` (snapshot to `data/backups/pre-migrate-<date>/`, then convert in the background), `rollback` (skips a sidecar whose model `hash` differs from the snapshot's; a run with missing files stays `partly-rolled-back`), `status`. A journal line is written before each sidecar is replaced; snapshots are never deleted or, on resume, overwritten. `acquire()` is the lock shared with restore. **Sidecars must only ever be replaced by tmp + rename**: the snapshot may be a hard link, so writing one in place would change the snapshot too. `migration.hooks` lets tests simulate a full disk, no hard links and a kill.
- **`backup.js`** — app backup and restore, including `.munchie_media/`. The backup is JSON with one record per line so neither side holds it as one string. Version 1.0.0 backups are still read.
- **`fsUtils.js`** — atomic writes, event-loop yielding and the sidecar walk used by the two above.

### Key Backend Utilities (edit in `src/utils/`, then run `npm run build:backend`)

- **`gcodeParser.ts`** — Parses `.gcode` and `.gcode.3mf` (BambuLab archive format). Extracts print time, filament usage, and filament colors. Case-insensitive comment parsing. Distinguishes `filament_colour` (hex like `#FFFFFF`) from `filament_colour_type` (numeric codes).
- **`threeMFToJson.ts`** — Extracts metadata, thumbnails (as base64), and MD5 hash from `.3mf`/`.stl` files.
- **`configManager.ts`** — Loads/saves `data/config.json`; manages per-worker test config isolation.

### Model Metadata Lifecycle

Each `.3mf` or `.stl` file gets a `-munchie.json` sidecar. On metadata regeneration:
- **Preserved (user data):** `tags`, `isPrinted`, `printTime`, `filamentUsed`, `category`, `notes`, `license`, `hidden`, `source`, `price`, `related_files`, `gcodeData`, `userDefined`
- **Refreshed from file:** thumbnails, name, designer, dimensions, print settings (for `.3mf` only)
- **Pictures by position:** the thumbnail choice and `userDefined.imageOrder` refer to pictures as `parsed:N`. When regenerate reads a different set from the file, `followPictures` in server.js moves each choice to wherever that picture now is (matched by bytes); a picture that is gone keeps its position unless a moved one took it.

### Print Settings Ownership

- **`.3mf` files:** `printSettings` come from the parsed 3MF file. UI inputs are hidden; regenerate always overwrites them from the file.
- **`.stl` files:** `printSettings` are user-managed and persist across saves and regenerate. UI inputs are shown and editable.
- **BulkEditDrawer:** Print settings only apply to STL selections; blank inputs mean "no change."

### Bulk Edit Saving

`BulkEditDrawer` saves one `/api/save-model` request per model, 4 at a time (`src/utils/runWithConcurrency.ts`), and stays open showing progress (`BulkSaveProgress`).

- Each model's edit is worked out as it is saved (`SaveItem.edit`), from what was chosen when Save was pressed, so progress shows at once and a retry repeats the same change. Keep per-model work linear in the selection.
- Generate Images saves one at a time; if any save fails, times out or is cancelled mid-request, the same panel lists it with retry and the selection stays.
- `onBulkSaved(saved, { keepSelection: true })` merges what did save and re-requests the grid page, so models that no longer match the filter leave it; `onBulkUpdate(updates, count)` (success toast, selection cleared) is called only when every model has been saved.
- A save not answered within `BULK_SAVE_TIMEOUT_MS` (`src/constants/bulkSave.ts`) is aborted and listed as `timed out`. Cancel aborts the requests in flight. Aborted saves may have reached disk; sending them again is safe.
- Screen readers hear a separate hidden status (start, each tenth, end); keep the heading free of live roles.
- If Regenerate reports any failure, the list is re-read, the toast carries the server's message and first error, and no other edit is applied.
- Failed or cancelled saves keep the selection. Nothing is persisted across a reload, so the browser warns before the tab is closed while saving.

### G-code Integration

- Storage modes: `parse-only` (default, no file saved) or `save-and-link` (saves file and adds to `related_files`).
- `.gcode.3mf` archives are saved as binary (not converted to text) to preserve BambuLab metadata.
- G-code data is stored in the `gcodeData` field in `munchie.json`.
- Unit tests: `tests/gcodeParser.test.ts`, fixtures: `tests/fixtures/gcode/`.

### Collections and Groups

- A **collection** is global: it appears in the sidebar's Collection filter, keeps its members out of the main grid by computed membership (`inCollection`, from `collections.json` via `collectionStore.membership()`; never stored in sidecars; the sidecar `hidden` flag means manual hiding only; `server-utils/hiddenUpgrade.js` records once, without changing any sidecar, which members carry a legacy `hidden: true`; nothing is ever auto-un-hidden), and owns a category, tags, and cover images.
- A **group** is nested inside one collection and is presentational only (name + description). A model may belong to at most one group per collection.
- **`modelIds` is authoritative.** `POST /api/collections` rejects a `groups` array referencing a model that is not in `modelIds` (400) rather than adding it. Omitting `groups` prunes group membership to match `modelIds`; omitting `modelIds` preserves the stored membership.
- Empty groups are retained so a group that loses its last member keeps its name; the UI renders them with an empty state. **Empty collections are allowed too**, everywhere: create, update, "remove selected", and restore (the server and `CollectionEditDrawer`/`CollectionGroupDrawer` agree).
- **Input is validated before anything is read or written** (`checkCollectionFields`, `validateRestoredCollections` in `server.js`): name required (≤500 chars), `modelIds`/`tags`/`images` lists of non-empty strings (caps: 100000 members, 200 tags, 50 images, 10000 collections per backup), description ≤5000. Bad input gets a 400 and no write. On update the size limits apply only to fields that differ from what is stored. Restore (`stored: true`) keeps the type and structure checks but not the size limits or the unique-id rule, so anything an earlier version stored can come back. On update, omitted `category`/`tags`/`images` stay unchanged.
- **Ids are unique.** Collection ids are made by the server (re-drawn on a clash); a client cannot create one by sending an id (unknown id → 404). Duplicate group ids are renamed (`g`, `g-2`, …) deterministically on write and on read. Duplicates already in a loaded file are never dropped or rewritten: `GET`/`POST /api/collections` return `warnings` (`duplicate_collection_id`, `duplicate_group_id`), update/delete act on the first match only.
- **Restore** (`server-utils/backup.js` `restore`): the backup's collections are validated, then written through `collectionStore.write` to the shared `COLLECTIONS_FILE` path (atomic, `.bak` kept) before any sidecar is touched, so a bad payload or a damaged `collections.json` fails the whole restore with nothing written (pictures it wrote are removed again). It writes nothing about collections into sidecars and never changes `hidden`. A spooled upload or half-written index cache left by a killed process is removed at the next start (`removeLeftovers`).
- **A missing `collections.json` with `.bak` versions beside it is damage**, not an empty list. Tests that reset the file must remove those too.
- **Unknown member ids are reported, not skipped silently.** If an added id is not in the index, the server rescans the library once (the model may have been added outside the app). Ids that still match nothing are stored and returned as `unresolvedModelIds`.
- **Deleting a model** (`DELETE /api/models/delete`, `POST /api/delete-models`) updates the index and prunes its id from every collection's `modelIds`, `groups[].modelIds` and `coverModelId`. Files removed outside the app are not pruned. If the index is out of date the disk is read again first; a model with no file left to delete is reported as an error and keeps its collections.
- **Read paths must not normalize.** `loadCollections()` returns stored data verbatim; `toCollectionView()` shapes responses without persisting, and group ids are minted on write only. Normalizing on read made a write to one collection rewrite every other collection on disk, and made `GET` non-idempotent.
- Cover precedence: `collection.images[0]` → `coverModelId` thumbnail → collage of member thumbnails → folder placeholder.

### API Endpoints of Note

- `GET /api/models` — returns lightweight index entries (no image blobs). Optional server-side filtering/sorting (`server-utils/modelQuery.js`): `search`, `category`, `printStatus`, `license`, `fileType`, `tag` (repeatable) or `tags` (comma-separated), `showHidden`, `showMissingImages`, `collectionId`, `sort`, `ids`, `filePath`. With `page` / `pageSize` > 0 the response is `{ models, total, page, pageSize, totalPages, previous }` (`previous` is the model just before the page in sort order); with `pageSize=0` or no `pageSize` it is a flat array.
  - **Hidden models are included by default**; `showHidden=false` leaves out manually hidden models (`hidden`) and collection members (`inCollection`). Do not make exclusion the default: collection views and covers need the members.
  - `ids` and `filePath` are repeatable (`?ids=a&ids=b`) and return only those models, hidden or not. Very large sets can exceed the URL length limit.
- `GET /api/collections/cover-models` — the models whose thumbnails collection covers show (chosen cover plus the first four members with a picture).
- `GET /api/load-model?id=<id>` — returns full munchie.json (including image data) for the detail drawer. For v2 models the image fields contain filenames; `translateV2ToUrls()` is applied so the client receives `/api/media/` URLs.
- `GET /api/model-thumbnail/:id` — on-demand thumbnail. Handles inline raster images (never HTML or SVG) and files in `.munchie_media/`. The grid only calls it when the thumbnail is not a file.
- `GET /api/media/:filename` — serves binary image files from `.munchie_media/` with 24h browser caching.
- `GET /api/migration/dry-run`, `POST /api/migration/start` (`{ confirm: true }`, 202), `GET /api/migration/status`, `POST /api/migration/rollback` (`{ confirm: true }`) — see `migration.js`. Start and rollback answer 409 while another such operation or a restore runs, as does backup.
- While a restore or a migration rollback runs, save, scan, regenerate, upload and both delete routes answer 409, and unused pictures are not cleaned up. Put `notWhileRewriting` on any new route that writes or deletes models.
- **The listing is lightweight** (`thumbnailUrl`, no picture data). A view that needs pictures or `userDefined` must fetch `/api/load-model`, not the raw sidecar under `/models/`, and must not keep an older copy after the model changes.
- `GET /api/model-errors` — sidecars that exist but are damaged, so not in `/api/models`. Shown in a banner above the grid.
- `POST /api/rebuild-index` — forces a full rescan and index rebuild without a server restart.

### Library Paging (UI)

- **The library grid never loads the whole library.** `App.tsx` turns the sidebar filters into a `GET /api/models` URL (`src/utils/modelQuery.ts`, 60 per page) and loads it with `useJson` (`src/utils/useJson.ts`). Filtering and sorting happen on the server, so **a new sidebar filter needs a parameter in `server-utils/modelQuery.js`**, and the same rule in `filterUtils.ts`.
- Filtering in the browser (`filterUtils.ts`) remains in two places only: collection views, which load all members of one collection (groups need them together, unpaged), and dropping selected models that a new filter excludes.
- Whole-library requests (`pageSize=0`) are made only by: Settings (tag, category and integrity tools work on every model), "Select all N matching models", and Bulk Edit when the selection reaches beyond the page on screen.
- "Select all" takes the current page; the other pages are added only by the explicit button. The selection survives page changes. Shift-click selects a range within a page.
- Collection cards are merged in by the browser: on every page when unsorted, otherwise on the page where they sort (`collectionsOnPage`, which must order like `sortModels` on the server).
- After changing models, patch what is loaded (`patchModels`) or call `reloadLibrary()`. Neither remounts the grid, so page and scroll position are kept.

### Settings Architecture

- `SettingsPage.tsx` is now a thin shell; all content lives in `src/components/settings/`:
  - `SettingsSidebar.tsx` — tab navigation sidebar (controlled by `App.tsx`)
  - Tab components: `GeneralTab`, `CategoriesTab`, `TagsTab`, `ConfigTab`, `BackupTab`, `IntegrityTab`, `SupportTab`, `ExperimentalTab`
- **BackupTab** includes `ImageMigrationPanel`: check, confirm, progress and undo for the image migration.

### Testing

- Vitest 4 with jsdom environment.
- `vitest.config.ts` configures the test environment and sets `@` as an alias for `src/`.
- `vitest.setup.ts` mocks Radix UI primitives (Checkbox, Select, Slider, DropdownMenu) to test-friendly HTML elements — new component tests using these work without extra setup.
- Component tests live in `tests/components/`.
- Tests use an isolated collections file (`data/collections.test.json`) and per-worker config files (`data/config.vitest-*.json`) to prevent interference during parallel runs.
- Server/API tests are in `tests/server/`.
- `vitest.global-setup.ts` gives each run its own temp folder and removes it; `vitest.setup.ts` points the server at an empty library until a test picks one.

### Rules for writing user data

- A sidecar that is about to be rewritten is read with `readSidecarForRewrite`: a damaged one is left alone (save-model answers 409).
- Regenerate and upload keep user fields through `keepUserFields` (including name, designer, G-code data and `created`).
- Sidecars are replaced through a temporary file and rename, never written in place (conversion snapshots are hard links).
- A list entry has no picture arrays. The drawer only allows editing once the full model has loaded.

### Paths from requests
- Resolve any path that comes from a request or a backup with `resolveInside(root, value)` (`server-utils/safePath.js`) and give the file system **the returned value**, never the input. It returns null for NUL bytes, anything outside `root`, anything reached through a linked folder that leads out of it (linked folders are not listed in the library; linked files are followed), and paths over 4096 characters or 256 folders. CodeQL reads its plain `startsWith` as the guard, so keep that shape.
- Answer 400 to an oversized path (`isOversizedPath`) before doing anything else with it. In a loop over a request's list, `await` a yielder between entries.
- Code that writes a file in place must also refuse a link (`isLink`): a linked file is followed, so the write would land wherever it leads.
- `/api/save-model` writes only `.json` sidecars.
- Never put request data in the format string of a `console.*` call: use `'%s'` and pass it as an argument.

### Docker

Multi-stage Dockerfile: builder stage (`npm run build` + `npm run build:backend`), then production stage copies `build/`, `dist-backend/`, `server.js`, and `server-utils/`. The backend serves both the API and the frontend static files from a single port (3001).

The `.munchie_media/` directory lives inside the models volume mount, so it is automatically persisted and backed up with the rest of the model data.
