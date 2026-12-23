# Backup & Restore

## Overview

Protect your model metadata (tags, notes, print status, etc.) with automatic backup and restore functionality for all `*-munchie.json` files. Backups now also include your Collections stored in `data/collections.json`.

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

## Common Use Cases

- **Regular Protection**: Create weekly backups before major changes
- **File Reorganization**: Use Hash Match to restore metadata after moving files
- **Disaster Recovery**: Use Force Restore to completely rebuild from backup
- **Conservative Updates**: Use Path Match to only update existing files

## Image Migration

For large libraries, inline base64 images embedded in munchie.json files can make each sidecar ~500KB. The **Migrate Images to Disk** action extracts all images to a shared `.munchie_media/` folder inside your models directory, shrinking sidecars to ~2-5KB.

### Running the Migration
1. Go to **Settings → Backup**
2. Click **"Migrate Images"** at the bottom of the page
3. A summary shows how many files were migrated, already migrated, or errored

The migration is idempotent — safe to run multiple times. Both formats (inline and extracted) are supported simultaneously during transition. Uploads, scans, regenerates and saves write new images straight to `.munchie_media/`, whether or not you have run the migration.

Image files are named after their content, so models with the same picture share one file. A file is removed only when no model or collection uses it any more. Image data that cannot be decoded is left inside the munchie.json and listed as an error.

### Backing Up After Migration

The `.munchie_media/` folder lives inside your models directory and is included in your existing volume mount, so it persists alongside your models automatically. The standard "Create Backup" only covers `*-munchie.json` metadata — it does **not** include `.munchie_media/` image files. Pictures embedded in `.3mf` files can be recreated with Regenerate, but **images you added yourself cannot**, so back up the `.munchie_media/` folder together with your models.

## Technical Notes

- Creates compressed `.gz` archives (80-90% size reduction)
- Uses MD5 hashes for reliable file matching
- Supports both `.gz` and `.json` backup formats
- Backs up metadata files and collections; not the actual 3MF/STL model files or `.munchie_media/` images
- All operations are local - no data sent to external servers
