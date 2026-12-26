/**
 * In-memory metadata index for fast model lookups.
 *
 * Builds a lightweight Map of model metadata on startup so that
 * /api/models no longer needs to recursively read every munchie.json
 * on every request.  It is kept up to date one sidecar at a time: whoever
 * writes or deletes a sidecar or model file calls `refresh`, and `sync`
 * picks up changes made outside the app. Both read what is on disk at that
 * moment, so they can safely overlap.
 *
 * Optionally persisted to a cache file (`configureCache`), so that a restart
 * only reads the sidecars whose size or modification time changed. The cache
 * is disposable: missing, damaged or from another version means a full build.
 *
 * Entries are keyed by the sidecar (munchie.json) path, so two files with the
 * same name, or two sidecars carrying the same `id`, are both listed.
 *
 * Clients still address models by id, which therefore has to be unique:
 *   - a sidecar whose `id` nobody else uses keeps it unchanged;
 *   - when several share one, the oldest (`created`, then shortest path) keeps
 *     it and the others are listed as `<id>~<8 hex chars of their path>`.
 * Building the index never writes to sidecars. The suffixed id is stored in the
 * sidecar the next time the app writes that file (see `resolveId`), so it
 * stays put once anything such as a collection refers to it.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { toMediaName, MEDIA_DIR_NAME } = require('./mediaStore');
const { isSidecarName, isInside, makeYielder } = require('./fsUtils');

/** How long changes are collected before the cache file is rewritten. */
const SAVE_DELAY_MS = 2000;

/** @type {Map<string, object>} sidecar path -> lightweight entry */
let entries = new Map();

/** @type {Map<string, Set<string>>} id as stored on disk -> sidecar paths */
let pathsByStoredId = new Map();

/** @type {Map<string, string>} id as listed -> sidecar path */
let pathById = new Map();

/** @type {Map<string, string>} path of a sidecar that cannot be listed -> why */
let brokenByPath = new Map();

/**
 * What each sidecar looked like on disk when it was last read. Damaged ones are
 * left out, so they are always read again.
 * @type {Map<string, { mtimeMs: number, size: number, listed: string|false }>}
 */
let known = new Map();

/** Listed sidecar paths in the order a directory walk finds them; null when stale. */
let order = null;

/** Absolute path to the models root directory */
let modelsRoot = '';

let cacheFile = null;
let cacheChanged = false;
let saveTimer = null;
let saving = null;

/**
 * Extract a lightweight entry from a full munchie.json object.
 * Strips out parsedImages and userDefined.images (the heavy base64 blobs)
 * but keeps everything else needed for listings, filtering, and sorting.
 */
function toLightweight(model, munchieJsonPath) {
  const entry = {
    id: model.id,
    // Hand-edited or API-written sidecars may hold a number here; search and sort need text
    name: model.name == null ? model.name : String(model.name),
    filePath: model.filePath,
    modelUrl: model.modelUrl,
    tags: Array.isArray(model.tags) ? model.tags : [],
    isPrinted: !!model.isPrinted,
    printTime: model.printTime || '',
    filamentUsed: model.filamentUsed || '',
    category: String(model.category || ''),
    description: model.description || '',
    fileSize: model.fileSize || '',
    license: model.license || '',
    designer: model.designer || '',
    notes: model.notes || '',
    source: model.source || '',
    price: model.price || 0,
    hidden: !!model.hidden,
    hash: model.hash || '',
    created: model.created || '',
    lastModified: model.lastModified || '',
    related_files: model.related_files || [],
    printSettings: model.printSettings || { layerHeight: '', infill: '', nozzle: '' },
    gcodeData: model.gcodeData || undefined,
    // Image metadata (counts/descriptors, not the actual blobs)
    hasImages: false,
    imageCount: 0,
    thumbnailDescriptor: '',
    // URL for the thumbnail endpoint (used by frontend grid view)
    thumbnailUrl: '',
    // Internal bookkeeping — not sent to the client
    _munchieJsonPath: munchieJsonPath,
    _storedId: model.id,
    _resolvedThumbnailUrl: '',
  };

  entry.imageVersion = model.imageVersion || 1;

  // Compute image metadata
  const parsedCount = Array.isArray(model.parsedImages) ? model.parsedImages.length : 0;
  const userImages = model.userDefined && Array.isArray(model.userDefined.images) ? model.userDefined.images : [];
  entry.imageCount = parsedCount + userImages.length;
  entry.hasImages = entry.imageCount > 0;
  entry.thumbnailDescriptor = (model.userDefined && model.userDefined.thumbnail) || (parsedCount > 0 ? 'parsed:0' : '');
  if (entry.hasImages && model.imageVersion === 2) {
    // Resolve the thumbnail filename directly from image arrays (available now, not stored in index)
    const desc = entry.thumbnailDescriptor;
    let mediaFile = null;
    if (desc.startsWith('parsed:')) {
      const idx = parseInt(desc.split(':')[1] || '', 10);
      if (!isNaN(idx) && Array.isArray(model.parsedImages) && model.parsedImages[idx]) {
        mediaFile = model.parsedImages[idx];
      }
    } else if (desc.startsWith('user:')) {
      const idx = parseInt(desc.split(':')[1] || '', 10);
      if (!isNaN(idx) && Array.isArray(model.userDefined && model.userDefined.images) && model.userDefined.images[idx]) {
        const imgEntry = model.userDefined.images[idx];
        mediaFile = (typeof imgEntry === 'object' && imgEntry.file) ? imgEntry.file : null;
      }
    }
    // An image left inline has no file; the thumbnail endpoint decodes it
    mediaFile = toMediaName(mediaFile);
    if (mediaFile) entry._resolvedThumbnailUrl = `/api/media/${encodeURIComponent(mediaFile)}`;
  }

  return entry;
}

/**
 * Given a munchie.json filename and the models root, derive the model file
 * path (filePath) and URL (modelUrl), validating the model file exists.
 * Returns null if the corresponding model file is missing.
 */
function deriveModelPaths(munchieFileName, munchieFullPath, absoluteModelsPath) {
  const relativePath = path.relative(absoluteModelsPath, munchieFullPath);

  if (munchieFileName.endsWith('-stl-munchie.json')) {
    if (munchieFileName.includes('-stl-munchie.json_')) return null; // malformed

    const baseFilePath = relativePath.replace('-stl-munchie.json', '');
    // Try both .stl and .STL extensions
    let stlFilePath = baseFilePath + '.stl';
    let absoluteStlPath = path.join(absoluteModelsPath, stlFilePath);

    if (!fs.existsSync(absoluteStlPath)) {
      stlFilePath = baseFilePath + '.STL';
      absoluteStlPath = path.join(absoluteModelsPath, stlFilePath);
    }

    if (!fs.existsSync(absoluteStlPath)) return null;

    return {
      filePath: stlFilePath,
      modelUrl: '/models/' + stlFilePath.replace(/\\/g, '/'),
    };
  }

  // 3MF
  if (munchieFileName.includes('-munchie.json_')) return null; // malformed

  const threeMfFilePath = relativePath.replace('-munchie.json', '.3mf');
  const absoluteThreeMfPath = path.join(absoluteModelsPath, threeMfFilePath);

  if (!fs.existsSync(absoluteThreeMfPath)) return null;

  return {
    filePath: threeMfFilePath,
    modelUrl: '/models/' + threeMfFilePath.replace(/\\/g, '/'),
  };
}

/** The id a sidecar gets when `id` is already taken by another one. */
function suffixedId(id, munchieJsonPath) {
  const relative = path.relative(modelsRoot, munchieJsonPath).replace(/\\/g, '/');
  return `${id}~${crypto.createHash('md5').update(relative).digest('hex').slice(0, 8)}`;
}

/**
 * Order in which sidecars sharing an id get to keep it: first the one that
 * already has it, so a copy made later cannot take it over.
 */
function compareClaim(a, b) {
  const held = (p) => (entries.get(p)._holdsId ? 0 : 1);
  if (held(a) !== held(b)) return held(a) - held(b);
  const created = (p) => entries.get(p).created || '\uffff';
  return String(created(a)).localeCompare(String(created(b))) || a.length - b.length || a.localeCompare(b);
}

/** Which sidecar is listed under each stored id. */
function currentHolders() {
  const holders = new Map();
  for (const [file, entry] of entries) if (entry._holdsId) holders.set(entry._storedId, file);
  return holders;
}

/**
 * Settle clashes after a pass over many sidecars: the order it happened to read
 * them in decides nothing, only `holders` from before it.
 */
function restoreHolders(holders) {
  for (const entry of entries.values()) entry._holdsId = false;
  for (const [storedId, file] of holders) {
    const entry = entries.get(file);
    if (entry && entry._storedId === storedId) entry._holdsId = true;
  }
  for (const storedId of pathsByStoredId.keys()) assignIds(storedId);
}

/** (Re)assign the listed ids of every sidecar that stores `storedId`. */
function assignIds(storedId) {
  const paths = Array.from(pathsByStoredId.get(storedId) || []).sort(compareClaim);
  for (const p of paths) if (pathById.get(entries.get(p).id) === p) pathById.delete(entries.get(p).id);
  paths.forEach((p, position) => {
    const entry = entries.get(p);
    entry.id = position === 0 ? storedId : suffixedId(storedId, p);
    entry._holdsId = position === 0;
    entry.thumbnailUrl = entry.hasImages
      ? entry._resolvedThumbnailUrl || `/api/model-thumbnail/${encodeURIComponent(entry.id)}`
      : '';
    pathById.set(entry.id, p);
  });
}

function attach(key, entry) {
  if (!entries.has(key)) order = null;
  entries.set(key, entry);
  if (!pathsByStoredId.has(entry._storedId)) pathsByStoredId.set(entry._storedId, new Set());
  pathsByStoredId.get(entry._storedId).add(key);
}

/** Put `entry` in place of whatever is listed for this sidecar (null removes it). */
function replace(key, entry) {
  const previous = entries.get(key);
  if (previous) {
    const siblings = pathsByStoredId.get(previous._storedId);
    for (const p of siblings) pathById.delete(entries.get(p).id);
    siblings.delete(key);
    if (siblings.size === 0) pathsByStoredId.delete(previous._storedId);
    if (!entry) {
      entries.delete(key);
      order = null;
    }
  }
  if (entry) {
    if (previous && previous._holdsId && previous._storedId === entry._storedId) entry._holdsId = true;
    attach(key, entry);
  }
  if (previous) assignIds(previous._storedId);
  if (entry && (!previous || previous._storedId !== entry._storedId)) assignIds(entry._storedId);
}

/** Read one sidecar into a lightweight entry, or null if it should not be listed. */
function readEntry(munchieJsonPath) {
  try {
    const raw = fs.readFileSync(munchieJsonPath, 'utf8');
    if (!raw || raw.trim().length === 0) {
      brokenByPath.set(munchieJsonPath, 'empty file');
      return null;
    }
    const model = JSON.parse(raw);
    if (!model || typeof model !== 'object' || Array.isArray(model)) {
      brokenByPath.set(munchieJsonPath, 'not a model record');
      return null;
    }

    const paths = deriveModelPaths(path.basename(munchieJsonPath), munchieJsonPath, modelsRoot);
    if (!paths) return null;

    model.filePath = paths.filePath;
    model.modelUrl = paths.modelUrl;

    const lightweight = toLightweight(model, munchieJsonPath);
    if (lightweight.id) return lightweight;
    brokenByPath.set(munchieJsonPath, 'has no id');
    return null;
  } catch (e) {
    if (e.code !== 'ENOENT') {
      console.error('[modelIndex] Error reading %s:', munchieJsonPath, e.message);
      brokenByPath.set(munchieJsonPath, e instanceof SyntaxError ? `not valid JSON: ${e.message}` : e.message);
    }
    return null;
  }
}

function statOf(file) {
  try {
    const stat = fs.statSync(file);
    return stat.isFile() ? stat : null;
  } catch {
    return null;
  }
}

/** Read a sidecar and remember what it looked like. Returns its entry or null. */
function load(key, stat) {
  brokenByPath.delete(key);
  // The signature was taken before reading: a write in between is noticed later
  const entry = readEntry(key);
  if (brokenByPath.has(key)) known.delete(key);
  else known.set(key, { mtimeMs: stat.mtimeMs, size: stat.size, listed: listedAs(entry) });
  return entry;
}

/**
 * The model file of this sidecar in the directory listing `names`, or false. The
 * name matters: renaming .stl to .STL must not leave the old path cached.
 */
function modelFileName(names, sidecarName) {
  if (sidecarName.endsWith('-stl-munchie.json')) {
    const base = sidecarName.slice(0, -'-stl-munchie.json'.length);
    return [`${base}.stl`, `${base}.STL`].find((name) => names.has(name)) || false;
  }
  const name = sidecarName.replace('-munchie.json', '.3mf');
  return names.has(name) && name;
}

const listedAs = (entry) => (entry ? path.basename(entry.filePath) : false);

function isUnchanged(file, state, stat, modelPresent) {
  if (!state || !stat || state.mtimeMs !== stat.mtimeMs || state.size !== stat.size) return false;
  if (state.listed === modelPresent) return true;
  // A case-insensitive volume finds x.STL under the name x.stl: still the same file
  return !!state.listed && !!modelPresent && state.listed.toLowerCase() === modelPresent.toLowerCase() &&
    fs.existsSync(path.join(path.dirname(file), state.listed));
}

/**
 * Call `visit` for every sidecar below `directory`, yielding after each one so
 * the caller can hand the event loop back. The picture store is skipped.
 */
function* walk(directory, visit) {
  let dirents;
  try {
    dirents = fs.readdirSync(directory, { withFileTypes: true });
  } catch (e) {
    console.warn('[modelIndex] Unable to read directory %s:', directory, e.message);
    return;
  }

  let names;
  for (const dirent of dirents) {
    const fullPath = path.join(directory, dirent.name);
    if (dirent.isDirectory()) {
      // Only our own picture store: earlier versions listed other dot folders
      if (dirent.name !== MEDIA_DIR_NAME) yield* walk(fullPath, visit);
    } else if (isSidecarName(dirent.name)) {
      names = names || new Set(dirents.map((d) => d.name));
      visit(fullPath, modelFileName(names, dirent.name));
      yield;
    }
  }
}

/** Whether a walk of the models root would come across this path. */
function isSidecarPath(key) {
  const relative = path.relative(modelsRoot, key);
  if (path.isAbsolute(relative)) return false; // another drive
  if (!isInside(modelsRoot, key)) return false;
  const parts = relative.split(path.sep);
  const name = parts.pop();
  return isSidecarName(name) && !parts.includes(MEDIA_DIR_NAME);
}

function reset(absoluteModelsPath) {
  modelsRoot = path.resolve(absoluteModelsPath);
  entries = new Map();
  pathsByStoredId = new Map();
  pathById = new Map();
  brokenByPath = new Map();
  known = new Map();
  order = null;
}

/**
 * Fill the empty index, taking unchanged sidecars from `cached`. `holders` maps
 * stored ids to the sidecar listed under them before.
 */
function fill(cached, holders = new Map()) {
  const stats = { reused: 0, read: 0, removed: 0 };
  const steps = walk(modelsRoot, (file, modelPresent) => {
    const stat = statOf(file);
    if (!stat) return;
    const record = cached.get(file);
    cached.delete(file);
    if (record && isUnchanged(file, record.state, stat, modelPresent)) {
      known.set(file, record.state);
      if (record.entry) attach(file, record.entry);
      stats.reused++;
    } else {
      const entry = load(file, stat);
      if (entry) {
        const old = record && record.entry;
        if (old && old._holdsId && old._storedId === entry._storedId) entry._holdsId = true;
        attach(file, entry);
      }
      stats.read++;
    }
  });
  while (!steps.next().done) { /* run to the end */ }
  stats.removed = cached.size;
  // Entries from the cache bring their own claim
  for (const entry of entries.values()) {
    if (entry._holdsId && !holders.has(entry._storedId)) holders.set(entry._storedId, entry._munchieJsonPath);
  }
  restoreHolders(holders);
  return stats;
}

// ---------------------------------------------------------------------------
// Cache file
// ---------------------------------------------------------------------------

/** Changes whenever the way entries are built does, which discards older caches. */
const CACHE_VERSION = `1-${crypto.createHash('md5')
  .update(`${toLightweight}${deriveModelPaths}`)
  .digest('hex').slice(0, 8)}`;

function scheduleSave() {
  if (!cacheFile) return;
  cacheChanged = true;
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    saveCache();
  }, SAVE_DELAY_MS);
  if (saveTimer.unref) saveTimer.unref();
}

function parseRecord([relative, mtimeMs, size, entry]) {
  const valid = typeof relative === 'string' && typeof mtimeMs === 'number' && typeof size === 'number' &&
    (entry === null || (!!entry && !!entry._storedId && Array.isArray(entry.tags) &&
      typeof entry._resolvedThumbnailUrl === 'string'));
  if (!valid) throw new Error('unexpected record');
  const key = path.join(modelsRoot, relative);
  return [key, {
    state: { mtimeMs, size, listed: listedAs(entry) },
    entry: entry && { id: entry._storedId, ...entry, thumbnailUrl: '', _munchieJsonPath: key },
  }];
}

/** The cached records for the current models root; empty if unusable. */
function readCache() {
  if (!cacheFile) return new Map();
  try {
    const cache = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    if (cache.version !== CACHE_VERSION || cache.root !== modelsRoot) return new Map();
    return new Map(cache.records.map(parseRecord));
  } catch (e) {
    if (e.code !== 'ENOENT') console.warn(`[modelIndex] Ignoring the index cache: ${e.message}`);
    return new Map();
  }
}

async function writeCache(target) {
  const root = modelsRoot;
  const yieldNow = makeYielder();
  const records = [];
  for (const [file, state] of known) {
    let record = null;
    const entry = entries.get(file);
    if (entry) {
      // Derived again on load
      const { id, thumbnailUrl, _munchieJsonPath, ...stored } = entry;
      record = stored;
    }
    records.push(JSON.stringify([path.relative(root, file), state.mtimeMs, state.size, record]));
    await yieldNow();
    if (root !== modelsRoot) return; // another library was loaded meanwhile
  }
  const header = JSON.stringify({ version: CACHE_VERSION, root }).slice(0, -1);
  const tmp = `${target}.${process.pid}.tmp`;
  try {
    await fs.promises.mkdir(path.dirname(target), { recursive: true });
    await fs.promises.writeFile(tmp, `${header},"records":[\n${records.join(',\n')}\n]}\n`);
    await fs.promises.rename(tmp, target);
  } catch (e) {
    await fs.promises.unlink(tmp).catch(() => {});
    throw e;
  }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Where to persist the index, or null to keep it in memory only.
 * @param {string|null} file
 */
function configureCache(file) {
  clearTimeout(saveTimer);
  saveTimer = null;
  cacheChanged = false;
  cacheFile = file;
}

/** Write the cache file now. Failing to is logged, never thrown. */
async function saveCache() {
  if (saving) {
    await saving;
    if (!cacheChanged) return;
  }
  if (!cacheFile || !modelsRoot) return;
  clearTimeout(saveTimer);
  saveTimer = null;
  cacheChanged = false;
  saving = writeCache(cacheFile)
    .catch((e) => console.warn(`[modelIndex] Could not save the index cache: ${e.message}`))
    .finally(() => { saving = null; });
  await saving;
}

/**
 * Build (or rebuild) the full index from disk, reading every sidecar.
 * @param {string} absoluteModelsPath - absolute path to the models root
 */
function buildIndex(absoluteModelsPath) {
  const start = Date.now();
  const holders = entries && path.resolve(absoluteModelsPath) === modelsRoot ? currentHolders() : new Map();
  reset(absoluteModelsPath);
  fill(new Map(), holders);
  scheduleSave();
  console.log(`[modelIndex] Index built: ${entries.size} model(s) in ${Date.now() - start}ms`);
}

/**
 * Build the index, reading only the sidecars the cache file does not cover.
 * @returns {{ reused: number, read: number, removed: number }}
 */
function loadIndex(absoluteModelsPath) {
  const start = Date.now();
  reset(absoluteModelsPath);
  const stats = fill(readCache());
  if (stats.read || stats.removed) scheduleSave();
  console.log(`[modelIndex] Index loaded: ${entries.size} model(s) in ${Date.now() - start}ms ` +
    `(${stats.reused} from cache, ${stats.read} read)`);
  return stats;
}

/**
 * Bring the index in line with the disk without blocking the server: only new,
 * changed and removed sidecars are read, unless `force` is set.
 * @param {string} absoluteModelsPath
 * @param {{ force?: boolean, yieldNow?: () => Promise<void> }} [options]
 * @returns {Promise<{ read: number, removed: number }>}
 */
async function sync(absoluteModelsPath, { force = false, yieldNow = makeYielder() } = {}) {
  if (path.resolve(absoluteModelsPath) !== modelsRoot) reset(absoluteModelsPath);
  const stats = { read: 0, removed: 0 };
  const visited = new Set();
  const holders = currentHolders();
  const steps = walk(modelsRoot, (file, modelPresent) => {
    visited.add(file);
    if (!force && isUnchanged(file, known.get(file), statOf(file), modelPresent)) return;
    refresh(file);
    stats.read++;
  });
  while (!steps.next().done) await yieldNow();
  // Not seen by the walk: gone, or added while it ran. refresh() tells which.
  for (const file of new Set([...known.keys(), ...brokenByPath.keys()])) {
    if (visited.has(file)) continue;
    if (refresh(file) === null && !known.has(file)) stats.removed++;
    await yieldNow();
  }
  if (stats.read || stats.removed) restoreHolders(holders);
  return stats;
}

/** Alias for buildIndex — rebuild the entire index from scratch. */
function rebuild() {
  if (!modelsRoot) {
    console.warn('[modelIndex] Cannot rebuild: no modelsRoot set. Call buildIndex first.');
    return;
  }
  buildIndex(modelsRoot);
}

function toClientEntry(entry) {
  const { _munchieJsonPath, _storedId, _holdsId, _resolvedThumbnailUrl, ...clientEntry } = entry;
  return clientEntry;
}

/** Listed sidecar paths, in the order a rebuild would list them. */
function listedPaths() {
  if (!order) {
    order = Array.from(entries.keys(), (p) => [p.split(path.sep).join('\0'), p])
      .sort((a, b) => (a[0] < b[0] ? -1 : 1))
      .map(([, p]) => p);
  }
  return order;
}

/**
 * Get all lightweight entries as an array (for /api/models).
 * Strips internal bookkeeping fields before returning.
 */
function getAll() {
  return listedPaths().map((p) => toClientEntry(entries.get(p)));
}

/** Id and sidecar path of every model flagged hidden. */
function getHidden() {
  const hidden = [];
  for (const [jsonPath, entry] of entries) {
    if (entry.hidden) hidden.push({ id: entry.id, jsonPath });
  }
  return hidden;
}

/**
 * Sidecars that exist but cannot be listed because they are damaged.
 * @returns {Array<{ path: string, error: string }>} paths relative to the models root
 */
function getErrors() {
  return Array.from(brokenByPath, ([p, error]) => ({ p, error }))
    .filter(({ p }) => fs.existsSync(p))
    .map(({ p, error }) => ({ path: path.relative(modelsRoot, p).replace(/\\/g, '/'), error }));
}

/** Get a single lightweight entry by id. */
function get(id) {
  const entry = entries.get(pathById.get(id));
  return entry ? toClientEntry(entry) : null;
}

/** Get the absolute munchie.json path for a model id (for fast file lookup). */
function getMunchieJsonPath(id) {
  return pathById.get(id) || null;
}

/** The id under which the sidecar at this path is listed, or null. */
function getIdForPath(munchieJsonPath) {
  const entry = entries.get(path.resolve(munchieJsonPath));
  return entry ? entry.id : null;
}

/**
 * The id a sidecar should be read or written with, given the one it stores.
 * Differs from `storedId` only when another sidecar holds that id.
 */
function resolveId(munchieJsonPath, storedId) {
  const entry = entries.get(path.resolve(munchieJsonPath));
  return entry && entry._storedId === storedId ? entry.id : storedId;
}

/** An id for a sidecar about to be created at `munchieJsonPath`. */
function idForNewModel(preferredId, munchieJsonPath) {
  const key = path.resolve(munchieJsonPath);
  const takenElsewhere =
    Array.from(pathsByStoredId.get(preferredId) || []).some(p => p !== key) ||
    (pathById.has(preferredId) && pathById.get(preferredId) !== key);
  return takenElsewhere ? suffixedId(preferredId, key) : preferredId;
}

/**
 * Re-read one sidecar: adds it, updates it, or drops it when the sidecar or its
 * model file is gone. Returns the listed id, or null.
 * @param {string} munchieJsonPath
 */
function refresh(munchieJsonPath) {
  const key = path.resolve(munchieJsonPath);
  const stat = modelsRoot && isSidecarPath(key) ? statOf(key) : null;
  let entry = null;
  if (stat) {
    entry = load(key, stat);
  } else {
    known.delete(key);
    brokenByPath.delete(key);
  }
  replace(key, entry);
  scheduleSave();
  return entry ? entry.id : null;
}

/**
 * Update an existing entry from disk.
 * @param {string} id
 * @param {string} [munchieJsonPath] - if known, skip the lookup
 */
function updateFromDisk(id, munchieJsonPath) {
  const jsonPath = munchieJsonPath || getMunchieJsonPath(id);
  return !!jsonPath && refresh(jsonPath) !== null;
}

/**
 * Add a new model to the index from its munchie.json path.
 * @param {string} munchieJsonPath - absolute path
 */
function addFromDisk(munchieJsonPath) {
  return refresh(munchieJsonPath);
}

/** Remove a model from the index by id. */
function remove(id) {
  const key = pathById.get(id);
  if (!key) return false;
  known.delete(key);
  replace(key, null);
  scheduleSave();
  return true;
}

/** Return the current number of indexed models. */
function size() {
  return entries.size;
}

/** Get the models root path. */
function getModelsRoot() {
  return modelsRoot;
}

/** Get all munchie.json absolute paths tracked by the index. */
function getAllMunchieJsonPaths() {
  return [...listedPaths()];
}

module.exports = {
  configureCache,
  saveCache,
  buildIndex,
  loadIndex,
  sync,
  rebuild,
  getAll,
  getHidden,
  getErrors,
  get,
  getMunchieJsonPath,
  getAllMunchieJsonPaths,
  getIdForPath,
  resolveId,
  idForNewModel,
  refresh,
  updateFromDisk,
  addFromDisk,
  remove,
  size,
  getModelsRoot,
};
