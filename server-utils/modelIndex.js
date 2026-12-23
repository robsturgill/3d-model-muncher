/**
 * In-memory metadata index for fast model lookups.
 *
 * Builds a lightweight Map of model metadata on startup so that
 * /api/models no longer needs to recursively read every munchie.json
 * on every request.  The index is kept in sync via explicit
 * update/add/remove calls from the mutation endpoints.
 *
 * Entries are keyed by the sidecar (munchie.json) path, so two files with the
 * same name, or two sidecars carrying the same `id`, are both listed.
 *
 * Clients still address models by id, which therefore has to be unique:
 *   - a sidecar whose `id` nobody else uses keeps it unchanged;
 *   - when several share one, the oldest (`created`, then shortest path) keeps
 *     it and the others are listed as `<id>~<8 hex chars of their path>`.
 * Building the index never writes to disk. The suffixed id is stored in the
 * sidecar the next time the app writes that file (see `resolveId`), so it
 * stays put once anything such as a collection refers to it.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { toMediaName } = require('./mediaStore');

/** @type {Map<string, object>} sidecar path -> lightweight entry */
let entries = new Map();

/** @type {Map<string, Set<string>>} id as stored on disk -> sidecar paths */
let pathsByStoredId = new Map();

/** @type {Map<string, string>} id as listed -> sidecar path */
let pathById = new Map();

/** @type {Map<string, string>} path of a sidecar that cannot be listed -> why */
let brokenByPath = new Map();

/** Absolute path to the models root directory */
let modelsRoot = '';

/**
 * Extract a lightweight entry from a full munchie.json object.
 * Strips out parsedImages and userDefined.images (the heavy base64 blobs)
 * but keeps everything else needed for listings, filtering, and sorting.
 */
function toLightweight(model, munchieJsonPath) {
  const entry = {
    id: model.id,
    name: model.name,
    filePath: model.filePath,
    modelUrl: model.modelUrl,
    tags: Array.isArray(model.tags) ? model.tags : [],
    isPrinted: !!model.isPrinted,
    printTime: model.printTime || '',
    filamentUsed: model.filamentUsed || '',
    category: model.category || '',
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

/** Order in which sidecars sharing an id get to keep it. */
function compareClaim(a, b) {
  const created = (p) => entries.get(p).created || '\uffff';
  return String(created(a)).localeCompare(String(created(b))) || a.length - b.length || a.localeCompare(b);
}

/** (Re)assign the listed ids of every sidecar that stores `storedId`. */
function assignIds(storedId) {
  const paths = Array.from(pathsByStoredId.get(storedId) || []).sort(compareClaim);
  paths.forEach((p, position) => {
    const entry = entries.get(p);
    entry.id = position === 0 ? storedId : suffixedId(storedId, p);
    entry.thumbnailUrl = entry.hasImages
      ? entry._resolvedThumbnailUrl || `/api/model-thumbnail/${encodeURIComponent(entry.id)}`
      : '';
    pathById.set(entry.id, p);
  });
}

/** Forget a sidecar without reassigning the ids of the others that share its id. */
function detach(key) {
  const entry = entries.get(key);
  if (!entry) return null;
  const siblings = pathsByStoredId.get(entry._storedId);
  for (const p of siblings) pathById.delete(entries.get(p).id);
  siblings.delete(key);
  if (siblings.size === 0) pathsByStoredId.delete(entry._storedId);
  entries.delete(key);
  return entry._storedId;
}

function attach(key, entry) {
  entries.set(key, entry);
  if (!pathsByStoredId.has(entry._storedId)) pathsByStoredId.set(entry._storedId, new Set());
  pathsByStoredId.get(entry._storedId).add(key);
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
      console.error(`[modelIndex] Error reading ${munchieJsonPath}:`, e.message);
      brokenByPath.set(munchieJsonPath, e instanceof SyntaxError ? `not valid JSON: ${e.message}` : e.message);
    }
    return null;
  }
}

/**
 * Recursively scan `directory` for munchie.json files and add each to the index.
 */
function scanDirectory(directory) {
  let dirents;
  try {
    dirents = fs.readdirSync(directory, { withFileTypes: true });
  } catch (e) {
    console.warn(`[modelIndex] Unable to read directory ${directory}:`, e.message);
    return;
  }

  for (const entry of dirents) {
    const fullPath = path.join(directory, entry.name);

    if (entry.isDirectory()) {
      // Skip hidden directories (like .munchie_media)
      if (entry.name.startsWith('.')) continue;
      scanDirectory(fullPath);
    } else if (entry.name.endsWith('-munchie.json') || entry.name.endsWith('-stl-munchie.json')) {
      const lightweight = readEntry(fullPath);
      if (lightweight) attach(fullPath, lightweight);
    }
  }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Build (or rebuild) the full index from disk.
 * @param {string} absoluteModelsPath - absolute path to the models root
 */
function buildIndex(absoluteModelsPath) {
  const start = Date.now();
  modelsRoot = path.resolve(absoluteModelsPath);
  entries = new Map();
  pathsByStoredId = new Map();
  pathById = new Map();
  brokenByPath = new Map();
  scanDirectory(modelsRoot);
  for (const storedId of pathsByStoredId.keys()) assignIds(storedId);
  console.log(`[modelIndex] Index built: ${entries.size} model(s) in ${Date.now() - start}ms`);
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
  const { _munchieJsonPath, _storedId, _resolvedThumbnailUrl, ...clientEntry } = entry;
  return clientEntry;
}

/**
 * Get all lightweight entries as an array (for /api/models).
 * Strips internal bookkeeping fields before returning.
 */
function getAll() {
  return Array.from(entries.values(), toClientEntry);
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
  brokenByPath.delete(key);
  const lightweight = readEntry(key);
  const previousStoredId = detach(key);
  if (lightweight) attach(key, lightweight);
  if (previousStoredId) assignIds(previousStoredId);
  if (lightweight && lightweight._storedId !== previousStoredId) assignIds(lightweight._storedId);
  return lightweight ? lightweight.id : null;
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
  assignIds(detach(key));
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
  return Array.from(entries.keys());
}

module.exports = {
  buildIndex,
  rebuild,
  getAll,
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
