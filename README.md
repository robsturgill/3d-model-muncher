# 3D Model Muncher

Organize, search, and preview your 3D printing models with an intuitive interface.

![Demo Animation](public/images/demo.gif)

## Features

- **3D Model Viewer**: Built-in Three.js viewer for .3mf & .stl files with automatic thumbnails
- **Capture 3D previews**: Capture the current camera/view from the built-in 3D viewer and save it directly into a model's images (useful for thumbnails or gallery images). While editing a model in the details drawer, use the capture button to add the exact view you want.
- **G-code Analysis**: Upload .gcode or .gcode.3mf files to automatically extract print time, filament usage, and material colors with multi-material support
- **Model Management**: Organize, categorize, and track print status
- **Collections & Groups**: Gather related models into a named collection, and bundle near-identical variants inside it into expandable groups so a library of scaled copies stays readable
- **Advanced Search & Filtering**: Server-side filtering and pagination — search by name, tags, category, collection, print status, license, file type, and more without loading the full library
- **Automatic Scanning**: Auto-generate metadata JSON files from 3MF files
- **Duplicate Detection**: MD5 hash-based duplicate identification
- **Bulk Editing**: Edit multiple models at once, with live progress, cancel, and a list of anything that failed to save so you can retry it
- **Backup & Restore**: Protect your metadata, pictures and collections with compressed backups and flexible restore options
- **Image Migration**: Move inline pictures into a `.munchie_media/` folder for faster loading, with a dry run first, verified writes, a saved copy of your metadata and one-click undo
- **Configuration Management**: Export/import app settings
- **AI Features**: Generative suggestions for tags, categories, and descriptions using Google Gemini
- **Docker Support**: Easy deployment with Docker Compose

## Usage

1. **Add Models**: Place `.3mf` or `.stl` files in the `models/` directory
2. **Scan Models**: Use the scan feature to generate JSON metadata files
3. **Browse & Search**: Filter by category, tags, collection, print status, or license
4. **3D Preview**: Click models to view in the built-in Three.js viewer
5. **Manage**: Edit details, track print status, bulk edit multiple models
6. **Collect**: Select models and create a collection, then open it and group variants together under one expandable row

Files you add, change or remove in `models/` outside the app appear after a scan or a restart. To start quickly with large libraries, the server keeps a list of models in `data/index-cache.json`; it is safe to delete and is rebuilt on the next start.

### Collections and groups

A **collection** is a named set of models that lives across the whole library: it appears in the sidebar's Collection filter, keeps its members out of the main grid ("Show Hidden" brings them back), and carries its own category, tags, and cover image. "Hide model from view" is separate: collections never change it. Set a cover by uploading one in the collection's edit drawer; without one, the cover is a collage of the first few members' thumbnails.

**Before upgrading,** take a copy of your models folder. Pictures are now kept as files in `.munchie_media/`: new models, and any model you save a change to, are written that way, and earlier versions of the app cannot show those pictures (see [BACKUP-RESTORE.md](BACKUP-RESTORE.md)).

**Upgrading from an earlier version.** Collections used to set the "hidden" flag on their members. Now a model is "in a collection" because `collections.json` lists it, and that alone keeps it out of the grid; the sidecar's `hidden` flag means only "hidden by hand", and no collection change ever writes to a sidecar. The two kinds of old flag look the same, so on the first start nothing is changed and nothing is un-hidden: members that carry `hidden: true` are only listed in `.munchie-hidden-upgrade.json` in your models folder (the upgrade runs once). Known ambiguity: a model that was both hidden by hand and in a collection, or that holds a leftover flag from the old behaviour, comes back to the grid only after you remove it from its collections *and* un-hide it yourself. Collection cover pictures are moved out of `collections.json` into `.munchie_media/`, with the original kept as `collections.json.pre-upgrade`; earlier versions of the app cannot show the moved pictures.

**If `collections.json` is damaged**, the app shows an error and will not write over it. The previous versions are kept beside it (`collections.json.bak`, then `.bak.1` to `.bak.4`): copy one over the damaged file.

A **group** lives inside a single collection and exists purely to reduce clutter — a bundle of variants shown as one expandable row. Groups have a name and description only, and a model can belong to at most one group per collection. Membership is driven by the collection: removing a model from the collection removes it from its group, and a group that loses its last member is kept so you can refill it.

## Quick Start

**Development:**
```bash
npm install
npm run build:backend
npm run server        # Terminal 1: Backend server
npm run dev           # Terminal 2: Frontend dev server
# Access: http://localhost:3000
```

**Preview (Test Production Build):**
```bash
npm run build         # Build frontend
npm run server        # Terminal 1: Same backend server
npm run preview       # Terminal 2: Frontend preview server
# Access: http://localhost:4173
```

## Available Scripts

- `npm run dev` - Start development server with hot reload (port 3000)
- `npm run build` - Build frontend for production
- `npm run build:backend` - Compile TypeScript backend utilities
- `npm run preview` - Preview production build (port 4173)
- `npm run server` - Backend API server (port 3001)


## Docker Deployment

**Quick Start:**
```bash
# Local development
docker-compose up -d --build

# Production with published image
cp .env.production .env
docker-compose up -d

# Unraid deployment
cp .env.unraid .env
docker-compose up -d
```

**Detailed Instructions:**
- **[Docker Deployment Guide](DOCKER-DEPLOYMENT.md)** - Complete Docker setup and configuration
- **[Unraid Installation](UNRAID.md)** - Unraid-specific installation and setup
- **[Backup & Restore](BACKUP-RESTORE.md)** - Backup and restore guide

**Environment Templates:**
- `.env.example` - Template with all configuration options
- `.env.production` - Production deployment using DockerHub image
- `.env.unraid` - Unraid-optimized settings

## API Endpoints

**Main Endpoints:**
- `GET /api/models` - List all models, hidden models included (`?showHidden=false` leaves them out; `?ids=a&ids=b` returns only those). Entries are lightweight: no picture data or `userDefined`; use `GET /api/load-model?id=` for the full record. Changes made outside the app appear after Refresh, a scan or a restart.

Metadata files need an `id` to be listed; files without one are reported above the grid.
- `POST /api/save-model` - Save model changes
- `POST /api/scan-models` - Scan models directory
- `GET /api/validate-3mf` - Validate 3MF & STL file integrity
- `POST /api/delete-models` - Delete models and files
- `POST /api/parse-gcode` - Parse G-code files and extract print metadata including filament colors
- `GET /api/collections` - List collections
- `POST /api/collections` - Create or update a collection (`modelIds` is authoritative; `groups` may only reference models already in the collection)
- `DELETE /api/collections/:id` - Delete a collection
- `GET /models/*` - Static model files (3MF, STL, images, etc.)
- `POST /api/regenerate-munchie-files` - Regenerate munchie.json for specific models (preserves user-managed fields and post-processes files to ensure nested thumbnail/imageOrder defaults)

## File Structure

Each 3MF/STL file gets a corresponding `-munchie.json` metadata file containing extracted information like thumbnails, print settings, and user-defined tags. The system uses MD5 hashing for duplicate detection and preserves user data during rescans.

**Note:** G-code files (`.gcode` and `.gcode.3mf`) do **not** get their own munchie.json files. Instead, G-code data is stored in the parent model's munchie.json via the `gcodeData` field, and the G-code file path is added to the `related_files` array when using "save-and-link" mode.

## G-code Integration

Upload G-code files to automatically extract print metadata including time estimates, filament usage, and material colors.

**Features:**
- Multi-filament/multi-color support
- Automatic weight estimation from filament length
- Color swatch display for multi-material prints
- Configurable storage: parse-only or save-and-link
- Overwrite protection with user prompt

**Data Storage:**
Parsed G-code data is stored in the model's `gcodeData` field in the munchie.json file. G-code files themselves are linked via the `related_files` array (when using save-and-link mode) but do not have separate munchie.json files—all metadata lives in the parent 3MF/STL model's munchie file. Legacy `printTime` and `filamentUsed` fields are preserved for backward compatibility and manual entry.

**Configuration:**
- **Parse only** (default): Extracts data without saving G-code file
- **Save and link**: Saves G-code file alongside model and adds to `related_files`
- **Overwrite behavior**: Prompt user (default) or auto-overwrite existing files

## User-defined metadata (preserved on regeneration)

When `-munchie.json` file metadata is regenerated (via "Regenerate" action in Bulk Edit drawer), the tool preserves user-defined metadata fields so your manual edits are not lost. The backend reads the existing JSON and merges certain user-managed fields into the newly generated metadata before writing the file back out.

The following fields are preserved and will NOT be overwritten by a regeneration:

- `tags` — array of user tags/categories applied to the model
- `isPrinted` — boolean indicating if the model has been printed
- `printTime` — user-entered or measured print time string
- `filamentUsed` — filament usage string (e.g., grams)
- `category` — user-assigned category name
- `notes` — freeform notes and comments
- `license` — user-specified license information
- `hidden` — whether you hid the model from normal listings (collection membership is kept in `collections.json`, not here)
- `source` — optional source/origin information entered by the user
- `price` — user-defined price or cost value
- `related_files` — array of file paths associated with the model for download
- `gcodeData` — parsed G-code metadata (print time, filament usage, colors)
- `userDefined` - user added images, image order, and thumbnail reference

The following fields are computed or extracted from the model file and will be replaced when the munchie JSON is recreated. 

- `hash` — MD5 checksum of the model file (used for duplicate detection)
- `parsedImages` — embedded thumbnail(s) and auxiliary pictures extracted from the 3MF (stored as base64 data URLs)
- `modelUrl` — the path/URL to the model file under the `models/` directory
- `fileSize` — human-readable file size derived from the model file
- `name` — title parsed from the 3MF metadata (or derived from the filename for STLs)
- `description` — description parsed from 3MF metadata
- `printSettings` — parsed printing profile values (for example: `layerHeight`, `infill`, `nozzle`)
- `designer` — designer/author name parsed from 3MF metadata

If you rely on any other custom or non-standard fields, consider exporting a backup before regenerating munchie files; the regeneration process only guarantees preservation of the explicitly listed user-managed fields.

## Troubleshooting

**Common Issues:**
1. **Models not loading**: Check backend server is running (`npm run server`) and files are in `models/` directory
2. **Preview mode errors**: Ensure backend server is running before starting preview mode
3. **3D viewer issues**: Use `/api/validate-3mf?file=path/to/model.3mf` to check file integrity
4. **Build issues**: Run `npm run build:backend` before building frontend
5. **Docker issues**: Check port 3001 availability and volume mounts

**3MF File Requirements:**
- `3D/3dmodel.model` - Main 3D model data
- `[Content_Types].xml` - Content type definitions

## Recent experimental updates

- Added an "Experimental" tab with an integrated generative suggestion workflow supporting Google Gemini
- AI suggestions for categories, tags, and a description can be applied and saved to the munchie JSON.

These features are experimental — back up your metadata before using them in production.

## Google Gemini (Generative AI) setup — short
The Experimental tab can use Google Gemini (Generative Models API) for suggestions (categories, tags, descriptions). For quick setup and how to get an API key, follow the official guide:

- How to get a Gemini API key and set it as an environment variable:

- https://ai.google.dev/gemini-api/docs/api-key

Examples — set the API key in your environment (replace YOUR_KEY):

Windows (cmd.exe):
`SET GOOGLE_API_KEY=YOUR_KEY`

PowerShell:
`$env:GOOGLE_API_KEY = "YOUR_KEY"`

POSIX (macOS / Linux):
`export GOOGLE_API_KEY=YOUR_KEY`

Can also set it in an `.env` file in the project root. Always make sure to and restart the server after changing environment variables.