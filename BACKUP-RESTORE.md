# Backup & Restore

## Overview

Back up and restore your model metadata (tags, notes, print status, etc.): every `*-munchie.json` file, the pictures they use in `.munchie_media/`, and your Collections from `data/collections.json`. The 3MF/STL model files themselves are not included.

## Quick Start

### Creating a Backup
1. Go to **Settings → Backup & Restore**
2. Click **"Create Backup"**
3. A compressed `.gz` file will download automatically

### Restoring from Backup
1. Go to **Settings → Backup & Restore**
2. Choose a restore strategy:
   - **Hash Match** (recommended): Matches files by content, works even if files were moved
   - **Path Match**: Only restores files at original locations (safest)
   - **Force Restore**: Restores all files, creating directories as needed
3. Click **"Restore from File"** and select your backup
4. Collections restore strategy:
   - **Merge** (default): Combine with existing collections by id (backup wins for conflicts; new items get ids if missing)
   - **Replace**: Overwrite existing `data/collections.json` with the backup version

(`COLLECTIONS_FILE`, if set, is the file backed up and restored instead of `data/collections.json`.)

A backup's collections are checked as a whole before anything is changed. Each needs a name and a text id; `modelIds` and `tags` must be lists of text; a group may hold only members of its collection, and each member in one group only. Empty collections and empty groups are valid. The size limits that apply when saving are not applied to a backup, because earlier versions had none: long names, descriptions and tags are restored as they are, blank tags and pictures are left out, and a repeated id is kept and reported. If one of these checks fails, or the backup holds a damaged file entry, the whole restore is refused with an error (HTTP 400) and nothing is written: no metadata file, no collections, no picture. A write that fails later (disk full, no permission) is different: the restore carries on, reports itself as incomplete and lists each file, and what it replaced is in `data/backups/pre-restore-<date>/`. Collections are replaced in one atomic write after the old file is kept as `collections.json.bak` (and in `data/backups/pre-restore-<date>/`), then the metadata files follow. `merge` replaces the stored collection with the same id and keeps the rest; where an id is repeated, entries are matched in order, none is dropped, and the result lists a `duplicate_collection_id` warning. Restored members leave the grid at once (membership is computed from `collections.json`). A damaged `collections.json` is never written over (HTTP 500): repair it or copy `collections.json.bak` over it, then restore again.

Restoring never changes the "hidden" flag of a model: it comes back exactly as the backup holds it. Backups made before collection membership was computed may hold `hidden: true` on collection members; those stay hidden until you un-hide them (after removing them from their collections).

## What a Restore Does

- Writes the pictures first, then the collections, then the metadata files.
- With **Hash Match**, identical models in different folders each get their own metadata back. An identical copy that has notes, tags or pictures of its own is not written over; it is listed as skipped.
- Keeps everything it replaces in `data/backups/pre-restore-<date>/`: the old metadata files (`files/`), the old `collections.json`, and pictures no model uses any more (`media/`). The app never deletes these folders.
- Refuses an incomplete or damaged backup file before changing any metadata.
- Says which damaged files the backup had to leave out.
- Reports pictures that a restored file refers to but that neither the backup nor your library has.
- A picture left unused is only moved away if every metadata file can be read. One damaged file stops that step, leaving extra pictures behind (nothing is lost).

Backups made by older versions of the app can still be restored. They contain no `.munchie_media/` pictures.

## Common Use Cases

- **Regular Protection**: Create weekly backups before major changes
- **File Reorganization**: Use Hash Match to restore metadata after moving files
- **Disaster Recovery**: Use Force Restore to completely rebuild from backup
- **Conservative Updates**: Use Path Match to only update existing files

## Moving Pictures Out of Metadata Files (v1 to v2)

Older libraries keep pictures as base64 text inside each `munchie.json`, which can make each file hundreds of KB. Converting moves them into `.munchie_media/` in your models directory and shrinks the files to a few KB.

### Before you start
- Create a backup.
- Try it on a copy of your library if you can.
- After converting, `.munchie_media/` is part of your library. If you copy or back up the models folder yourself, include it.
- Older versions of the app cannot show converted pictures. Undo the conversion before going back to one.

### Steps
1. Go to **Settings → Backup** and click **Check Library**. Nothing is changed. You see how many files will be converted, damaged files, groups of identical models, shared file names and the free space needed.
2. Click **Convert** and confirm. It runs in the background with a progress bar; the app stays usable.

### What happens
1. Every metadata file and `collections.json` is first saved to `data/backups/pre-migrate-<date>/`. Hard links are used where possible (no extra space); otherwise the files are copied, which needs room in the data folder. In Docker, where `models` and `data` are separate mounts, expect a copy.
2. Each picture is written, read back and compared byte for byte before its metadata file is replaced.
3. Damaged metadata files are left exactly as they are and listed. The main page shows them too, since those models cannot be listed. Damaged picture data stays inside its file.
4. If the run is interrupted (restart, power cut, full disk), check the library again and click **Resume Conversion**.

Running it again is safe. Uploads, scans, regenerates and saves write pictures straight to `.munchie_media/`, whether or not you have converted. **Saving any change to a model (tags, category, notes, a bulk edit) also moves that model's existing pictures there.** Undo does not cover those files, and earlier versions of the app cannot show their pictures, so take a copy of your models folder before upgrading if you may want to go back.

Picture files are named after their content, so models with the same picture share one file. A file is removed only when no model or collection uses it any more.

### Undoing it
**Undo Conversion** puts the converted metadata files back byte for byte as they were.

- Edits made to those models after converting are removed from the library. Each edited file is first copied to `replaced-by-rollback/` inside that conversion's backup folder.
- Models deleted since then stay deleted.
- If a different model file now has the same name, its metadata is left as it is and listed in the result.
- Metadata files that are not there (an unmounted share, moved folders) are skipped; Undo stays available for when they are back.
- Saving a model is refused while an undo or a restore is running (HTTP 409).
- Models uploaded or generated after the conversion are already in the new format and are not converted back.
- Collections are not rolled back. The saved `collections.json` is in the backup folder if you need it.
- Pictures stay in `.munchie_media/`.
- Undo covers one conversion at a time, newest first. Saving a model outside a conversion can also move its pictures out; Undo does not cover that.

Keep the `pre-migrate-*` folders for at least 30 days. The app never deletes them.

- Undo leaves a file as it is, and says so, if its saved copy is missing or damaged.
- A saved copy belongs to the models folder path it was made from. If you move the library, move it back to undo.
- If `collections.json` disappears while `collections.json.bak` files remain, the app treats it as damaged. Copy the `.bak` over it to get your collections back, or delete the `.bak` and `.pre-upgrade` files too to start with none.

### API
| Request | Does |
|---|---|
| `GET /api/migration/dry-run` | The report; changes nothing |
| `POST /api/migration/start` with `{"confirm": true}` | Starts in the background |
| `GET /api/migration/status` | Progress and the saved snapshots |
| `POST /api/migration/rollback` with `{"confirm": true}` | Undoes the newest conversion |
| `GET /api/model-errors` | Damaged metadata files |

The former `POST /api/migrate-images` has been removed.

## Technical Notes

- A backup is one gzipped JSON document, written and read line by line so large libraries fit
- Uses MD5 hashes to match models on restore
- Supports both `.gz` and `.json` backup files
- Set `MUNCHIE_BACKUP_DIR` to keep snapshots somewhere other than `data/backups/`
- Uploaded backups have no size limit unless `MAX_BACKUP_BYTES` is set
- All operations are local - no data sent to external servers
