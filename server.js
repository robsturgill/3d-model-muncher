// Simple Express server for 3D Model Muncher backend API
const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const os = require('os');
const multer = require('multer');
try { require('dotenv').config(); } catch (e) { /* dotenv not installed or not needed in production */ }
const { scanDirectory } = require('./dist-backend/utils/threeMFToJson');
const { ConfigManager } = require('./dist-backend/utils/configManager');
const modelIndex = require('./server-utils/modelIndex');
const modelQuery = require('./server-utils/modelQuery');
const imageExtractor = require('./server-utils/imageExtractor');
const hiddenUpgrade = require('./server-utils/hiddenUpgrade');
const crypto = require('crypto');
const collectionStore = require('./server-utils/collectionStore');
const mediaStore = require('./server-utils/mediaStore');
const migration = require('./server-utils/migration');
const backupStore = require('./server-utils/backup');
const { resolveInside, isOversizedPath, isLink } = require('./server-utils/safePath');
const { makeYielder, walkSidecars, copyFileAtomic } = require('./server-utils/fsUtils');

const app = express();
const PORT = process.env.PORT || 3001;

// Startup diagnostic: show which GenAI env vars are present (sanitized)
safeLog('GenAI env presence:', {
  GEMINI_PROVIDER: !!process.env.GEMINI_PROVIDER,
  GOOGLE_API_KEY: !!process.env.GOOGLE_API_KEY,
  GOOGLE_APPLICATION_CREDENTIALS: !!process.env.GOOGLE_APPLICATION_CREDENTIALS,
  OPENAI_API_KEY: !!process.env.OPENAI_API_KEY
});

// Helper: sanitize objects before logging to avoid dumping large base64 images
function sanitizeForLog(value, options = {}) {
  const maxStringLength = options.maxStringLength || 200; // truncate long strings
  const base64Pattern = /^(data:\w+\/[\w+.-]+;base64,)?[A-Za-z0-9+/=\s]{200,}$/; // heuristic

  function sanitize(v, seen = new Set()) {
    if (v == null) return v;
    if (typeof v === 'string') {
      // If looks like base64 or very long, truncate and replace
      const trimmed = v.trim();
      if (trimmed.length > maxStringLength || base64Pattern.test(trimmed)) {
        return trimmed.substring(0, 64) + '...[TRUNCATED ' + trimmed.length + ' chars]';
      }
      return v;
    }
    if (typeof v === 'number' || typeof v === 'boolean') return v;
    if (Array.isArray(v)) {
      return v.map(i => sanitize(i, seen));
    }
    if (typeof v === 'object') {
      if (seen.has(v)) return '[Circular]';
      seen.add(v);
      const out = {};
      for (const k of Object.keys(v)) {
        // Skip very large keys that commonly contain image data
        if (/(thumbnail|image|data|base64)/i.test(k) && typeof v[k] === 'string') {
          const s = v[k].trim();
          if (s.length > 40 || base64Pattern.test(s)) {
            out[k] = '[BASE64 TRUNCATED ' + s.length + ' chars]';
            continue;
          }
        }
        out[k] = sanitize(v[k], seen);
      }
      return out;
    }
    return v;
  }

  try {
    return sanitize(value);
  } catch (e) {
    return '[Unable to sanitize]';
  }
}

function safeLog(...args) {
  const sanitized = args.map(a => {
    if (typeof a === 'object' && a !== null) return sanitizeForLog(a);
    if (typeof a === 'string' && a.length > 400) return a.substring(0, 200) + '...[TRUNCATED ' + a.length + ' chars]';
    return a;
  });
  console.log.apply(console, sanitized);
}

// Resolve server-side config path, supporting per-test worker overrides to avoid
// concurrent test interference. If a worker-specific config exists, prefer it;
// otherwise fall back to the global data/config.json.
function getServerConfigPath() {
  try {
    const dataDir = path.join(process.cwd(), 'data');
    const globalPath = path.join(dataDir, 'config.json');
    // Prefer Vitest worker-specific config when available
    const vitestWorkerId = process.env.VITEST_WORKER_ID;
    if (vitestWorkerId) {
      const workerPath = path.join(dataDir, `config.vitest-${vitestWorkerId}.json`);
      if (fs.existsSync(workerPath)) return workerPath;
    }
    // Fallback: Jest worker (not used here, but safe to include)
    const jestWorkerId = process.env.JEST_WORKER_ID;
    if (jestWorkerId) {
      const workerPath = path.join(dataDir, `config.jest-${jestWorkerId}.json`);
      if (fs.existsSync(workerPath)) return workerPath;
    }
    return globalPath;
  } catch (e) {
    // On error, fall back to default global path
    return path.join(process.cwd(), 'data', 'config.json');
  }
}

// Helper: conditional debug logging controlled by server-side config (data/config.json)
function isServerDebugEnabled() {
  try {
    const cfgPath = getServerConfigPath();
    if (fs.existsSync(cfgPath)) {
      const raw = fs.readFileSync(cfgPath, 'utf8');
      const parsed = JSON.parse(raw || '{}');
      return !!(parsed && parsed.settings && parsed.settings.verboseScanLogs);
    }
  } catch (e) {
    // ignore parse/read errors and fall back
  }
  try {
    const cfg = ConfigManager.loadConfig();
    return !!(cfg && cfg.settings && cfg.settings.verboseScanLogs);
  } catch (e) {
    return false;
  }
}

function serverDebug(...args) {
  if (isServerDebugEnabled()) {
    const sanitized = args.map(a => (typeof a === 'object' && a !== null) ? sanitizeForLog(a) : a);
    console.debug.apply(console, sanitized);
  }
}

// Configure multer for backup file uploads
// Increase fileSize limit to support larger model files (1GB by default)
// This can be overridden with the environment variable MAX_UPLOAD_BYTES (bytes)
const MAX_UPLOAD_BYTES = process.env.MAX_UPLOAD_BYTES ? parseInt(process.env.MAX_UPLOAD_BYTES, 10) : (1 * 1024 * 1024 * 1024);
const upload = multer({ 
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES } // configurable via env MAX_UPLOAD_BYTES
});

app.use(cors());
app.use(express.json({ limit: '100mb' })); // Increased limit for large model payloads

// Collections storage helpers (persist under data/collections.json)
// Allow override via env var and use a test-specific file when running under Vitest/Node test env.
// All reads and writes go through server-utils/collectionStore.js
const collectionsFilePath = collectionStore.resolveFile();

function uniqueStringArray(values) {
  if (!Array.isArray(values)) return [];
  return Array.from(new Set(values.filter(value => typeof value === 'string' && value.trim() !== '')));
}

// Guards so an unbounded client payload can't be persisted into collections.json.
const MAX_GROUPS_PER_COLLECTION = 200;
const MAX_MODELS_PER_GROUP = 5000;
const MAX_GROUP_TEXT_LENGTH = 500;

// Thrown by the group helpers so the route handler can turn these into 400s.
class CollectionValidationError extends Error {}

function normalizeGroupText(value, fallback) {
  const text = typeof value === 'string' && value.trim() ? value.trim() : fallback;
  if (text.length > MAX_GROUP_TEXT_LENGTH) {
    throw new CollectionValidationError(`Group name and description must be ${MAX_GROUP_TEXT_LENGTH} characters or fewer`);
  }
  return text;
}

function normalizeGroupId(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : makeId('grp');
}

// The UI addresses groups by id, so a repeat within one collection gets a new one.
// The replacement follows from the order, so reading twice gives the same answer.
function uniqueGroupIds(groups) {
  const taken = new Set(groups.map(group => group && group.id));
  const seen = new Set();
  return groups.map(group => {
    if (!group || !group.id || !seen.has(group.id)) {
      if (group) seen.add(group.id);
      return group;
    }
    let n = 2;
    while (taken.has(`${group.id}-${n}`)) n++;
    const id = `${group.id}-${n}`;
    taken.add(id);
    seen.add(id);
    return { ...group, id };
  });
}

// Normalize a client-supplied groups array against the collection's modelIds.
// `modelIds` is the single source of truth for membership: a group can only
// reference models that are already in the collection, and never adds any.
// Empty groups are kept so a group that loses its last member keeps its name.
function normalizeCollectionGroups(groups, allowedModelIds) {
  if (!Array.isArray(groups) || groups.length === 0) return [];
  if (groups.length > MAX_GROUPS_PER_COLLECTION) {
    throw new CollectionValidationError(`A collection cannot have more than ${MAX_GROUPS_PER_COLLECTION} groups`);
  }

  const allowed = new Set(uniqueStringArray(allowedModelIds));
  const claimedBy = new Map();
  const normalized = [];

  for (const group of groups) {
    if (!group || typeof group !== 'object') continue;

    const name = normalizeGroupText(group.name, 'Untitled group');
    const description = typeof group.description === 'string' ? normalizeGroupText(group.description, '') : '';
    const modelIds = uniqueStringArray(group.modelIds);

    if (modelIds.length > MAX_MODELS_PER_GROUP) {
      throw new CollectionValidationError(`A group cannot contain more than ${MAX_MODELS_PER_GROUP} models`);
    }

    for (const modelId of modelIds) {
      if (!allowed.has(modelId)) {
        throw new CollectionValidationError(`Group "${name}" references model ${modelId}, which is not in the collection`);
      }
      const owner = claimedBy.get(modelId);
      if (owner !== undefined) {
        throw new CollectionValidationError(`Model ${modelId} cannot belong to more than one group ("${owner}" and "${name}")`);
      }
      claimedBy.set(modelId, name);
    }

    // Built key by key rather than spread, so unexpected client keys never persist.
    normalized.push({ id: normalizeGroupId(group.id), name, description, modelIds });
  }

  return uniqueGroupIds(normalized);
}

// Used when a request omits `groups`: drop members that are no longer in the
// collection, so removing a model also removes it from whichever group held it.
function reconcileCollectionGroups(groups, allowedModelIds) {
  if (!Array.isArray(groups) || groups.length === 0) return [];
  const allowed = new Set(uniqueStringArray(allowedModelIds));
  return uniqueGroupIds(groups
    .filter(group => group && typeof group === 'object')
    .map(group => ({
      id: normalizeGroupId(group.id),
      name: typeof group.name === 'string' && group.name.trim() ? group.name.trim() : 'Untitled group',
      description: typeof group.description === 'string' ? group.description : '',
      modelIds: uniqueStringArray(group.modelIds).filter(modelId => allowed.has(modelId)),
    })));
}

// Limits and checks for what a client (or a backup file) may put in a collection.
// Anything outside them is refused with a 400 before a byte is written.
const MAX_COLLECTIONS = 10000;
const MAX_MODELS_PER_COLLECTION = 100000;
const MAX_COLLECTION_NAME_LENGTH = 500;
const MAX_COLLECTION_DESCRIPTION_LENGTH = 5000;
const MAX_COLLECTION_TAGS = 200;
const MAX_COLLECTION_TAG_LENGTH = 100;
const MAX_COLLECTION_IMAGES = 50;

function requireText(value, label, max, { required = false } = {}) {
  if (value === undefined || value === null) {
    if (required) throw new CollectionValidationError(`${label} is required`);
    return '';
  }
  if (typeof value !== 'string') throw new CollectionValidationError(`${label} must be a string`);
  const text = value.trim();
  if (required && !text) throw new CollectionValidationError(`${label} is required`);
  if (text.length > max) throw new CollectionValidationError(`${label} must be ${max} characters or fewer`);
  return text;
}

// Every entry must be a non-blank string; nothing is dropped quietly.
function requireStringList(value, label, max, maxEntryLength) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new CollectionValidationError(`${label} must be an array`);
  if (value.length > max) throw new CollectionValidationError(`${label} cannot have more than ${max} entries`);
  for (const entry of value) {
    if (typeof entry !== 'string' || entry.trim() === '') {
      throw new CollectionValidationError(`${label} must contain only non-empty strings`);
    }
    if (maxEntryLength && entry.length > maxEntryLength) {
      throw new CollectionValidationError(`Each entry of ${label} must be ${maxEntryLength} characters or fewer`);
    }
  }
  return Array.from(new Set(value));
}

/**
 * The checked, trimmed fields of a collection from a request or a backup.
 * `modelIds` is left out of the result when the input has none, so an update can
 * tell "leave membership alone" from "clear it". Empty collections and empty
 * groups are valid. Throws CollectionValidationError.
 *
 * `stored` is for data the app already holds (a backup): earlier versions set no
 * size limits and allowed blank tags and pictures, so those are not refused.
 */
function checkCollectionFields(input, { stored = false, previous = [] } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new CollectionValidationError('A collection must be an object');
  if (input.coverModelId !== undefined && input.coverModelId !== null && typeof input.coverModelId !== 'string') {
    throw new CollectionValidationError('coverModelId must be a string');
  }
  if (input.groups !== undefined && input.groups !== null && !Array.isArray(input.groups)) {
    throw new CollectionValidationError('groups must be an array when provided');
  }
  // What is already held is not held to limits added later
  const held = key => stored ||
    previous.some(record => JSON.stringify(record[key] ?? null) === JSON.stringify(input[key] ?? null));
  const limit = (key, max) => (held(key) ? Infinity : max);
  const withoutBlanks = key => (held(key) && Array.isArray(input[key])
    ? input[key].filter(entry => typeof entry !== 'string' || entry.trim() !== '')
    : input[key]);
  const fields = {
    name: requireText(input.name, 'Name', limit('name', MAX_COLLECTION_NAME_LENGTH), { required: true }),
    description: requireText(input.description, 'description', limit('description', MAX_COLLECTION_DESCRIPTION_LENGTH)),
    category: requireText(input.category, 'category', limit('category', MAX_COLLECTION_NAME_LENGTH)),
    tags: requireStringList(withoutBlanks('tags'), 'tags', limit('tags', MAX_COLLECTION_TAGS), limit('tags', MAX_COLLECTION_TAG_LENGTH)),
    images: requireStringList(withoutBlanks('images'), 'images', limit('images', MAX_COLLECTION_IMAGES)),
  };
  if (input.modelIds !== undefined) fields.modelIds = requireStringList(input.modelIds, 'modelIds', MAX_MODELS_PER_COLLECTION);
  return fields;
}

/**
 * A backup's collections, checked as a whole: the first fault refuses all of
 * them. Each needs a name and a string id, and groups follow the same rules as
 * on save. A repeated id is kept, as loading keeps it (and warns). Returns what
 * is safe to store.
 */
function validateRestoredCollections(incoming) {
  if (!Array.isArray(incoming)) throw new CollectionValidationError('The collections in this backup are not a list');
  if (incoming.length > MAX_COLLECTIONS) throw new CollectionValidationError(`A backup cannot hold more than ${MAX_COLLECTIONS} collections`);
  return incoming.map((entry, i) => {
    const where = `Collection ${i + 1}${entry && typeof entry.name === 'string' ? ` ("${entry.name.slice(0, 40)}")` : ''}`;
    try {
      const fields = checkCollectionFields(entry, { stored: true });
      if (typeof entry.id !== 'string' || !entry.id.trim()) throw new CollectionValidationError('it has no id');
      const modelIds = fields.modelIds || [];
      const collection = {
        ...entry,
        ...fields,
        modelIds,
        groups: normalizeCollectionGroups(entry.groups, modelIds),
      };
      if (collection.coverModelId == null || !modelIds.includes(collection.coverModelId)) delete collection.coverModelId;
      return collection;
    } catch (e) {
      if (e instanceof CollectionValidationError) throw new CollectionValidationError(`${where}: ${e.message}`);
      throw e;
    }
  });
}

// What is wrong, but stored, in a collections file that was loaded. Nothing is changed or dropped.
function collectionWarnings(collections) {
  const warnings = [];
  const counts = new Map();
  for (const collection of collections) {
    if (collection && typeof collection.id === 'string') counts.set(collection.id, (counts.get(collection.id) || 0) + 1);
    const groupIds = new Map();
    for (const group of (collection && Array.isArray(collection.groups) ? collection.groups : [])) {
      if (group && group.id) groupIds.set(group.id, (groupIds.get(group.id) || 0) + 1);
    }
    for (const [id, count] of groupIds) {
      if (count > 1) warnings.push({ code: 'duplicate_group_id', collectionId: collection.id, id, count });
    }
  }
  for (const [id, count] of counts) {
    if (count > 1) warnings.push({ code: 'duplicate_collection_id', id, count });
  }
  return warnings;
}

// Collection pictures are stored like model pictures: as files in .munchie_media,
// named in collections.json. A picture that cannot be stored stays inline.
function storeCollectionImages(images) {
  const modelsRoot = getAbsoluteModelsPath();
  return images.map(image => {
    if (typeof image !== 'string') return image;
    if (image.startsWith('data:')) return mediaStore.storeDataUrl(image, modelsRoot) || image;
    if (image.startsWith(mediaStore.MEDIA_URL_PREFIX)) return mediaStore.toMediaName(image) || image;
    return image;
  });
}

// A stored file name as the URL the client can show; anything else as it is
const collectionImageUrl = image => (typeof image === 'string' && mediaStore.toMediaName(image) === image
  ? mediaStore.MEDIA_URL_PREFIX + encodeURIComponent(image)
  : image);

// Move pictures still inline in collections.json into files. The file as it was
// is kept beside it, as `.pre-upgrade`.
function externalizeStoredCollectionImages() {
  let changed = false;
  const next = loadCollections().map(collection => {
    const inline = image => typeof image === 'string' && image.startsWith('data:');
    if (!Array.isArray(collection.images) || !collection.images.some(inline)) return collection;
    const images = storeCollectionImages(collection.images);
    if (images.every((image, i) => image === collection.images[i])) return collection;
    changed = true;
    return { ...collection, images };
  });
  if (!changed) return;
  const original = collectionStore.preUpgradeName(collectionsFilePath);
  if (!fs.existsSync(original)) copyFileAtomic(collectionsFilePath, original);
  saveCollections(next);
}

// Shape a collection for an API response without persisting anything. Read paths
// must not rewrite stored data: normalizing inside loadCollections() meant a write
// to one collection silently rewrote every other collection on disk.
function toCollectionView(collection) {
  if (!collection || typeof collection !== 'object') return collection;
  return {
    ...collection,
    modelIds: uniqueStringArray(collection.modelIds),
    groups: Array.isArray(collection.groups) ? uniqueGroupIds(collection.groups) : [],
    ...(Array.isArray(collection.images) ? { images: collection.images.map(collectionImageUrl) } : {}),
  };
}

// Throws CollectionsUnreadable rather than answering "none" for a damaged file
const loadCollections = () => collectionStore.read(collectionsFilePath);

// Keeps the previous version as .bak and refuses to write over a damaged file
const saveCollections = (collections) => collectionStore.write(collectionsFilePath, collections);

function sendCollectionsError(res, error, fallback) {
  if (error instanceof collectionStore.CollectionsUnreadable) {
    console.error('[collections]', error.message);
    return res.status(500).json({ success: false, code: 'collections_unreadable', error: error.message });
  }
  return res.status(500).json({ success: false, error: fallback });
}

function collectionMemberIds(collectionId) {
  const collection = loadCollections().find(c => c && c.id === collectionId);
  return collection ? toCollectionView(collection).modelIds : [];
}

// Build the index if it is empty, or was built for a different models directory.
function ensureModelIndex() {
  const root = path.resolve(getAbsoluteModelsPath());
  if (modelIndex.size() === 0 || modelIndex.getModelsRoot() !== root) modelIndex.buildIndex(root);
  upgradeLibrary();
}

let upgradedRoot = null;

// See server-utils/hiddenUpgrade.js. Must run before any collection is written.
function upgradeLibrary() {
  const root = modelIndex.getModelsRoot();
  // No models may mean a share that is not mounted yet: wait until there are some
  if (!root || root === upgradedRoot || modelIndex.size() === 0) return;
  let members;
  try {
    members = new Set(loadCollections().flatMap(c => uniqueStringArray(c.modelIds)));
  } catch {
    return; // reported by the collection routes; tried again once it is readable
  }
  upgradedRoot = root;
  try {
    externalizeStoredCollectionImages();
  } catch (e) {
    console.error('[collections] Pictures stay inline:', e.message);
  }
  try {
    hiddenUpgrade.run({ root, candidates: () => modelIndex.getHidden().filter(m => members.has(m.id)) });
  } catch (e) {
    console.error('[hidden-upgrade] Not run:', e.message);
  }
}

// Index entries with `inCollection` set from collections.json. Membership is
// worked out here and never stored in sidecars.
function listedModels() {
  const members = collectionStore.memberIds(collectionsFilePath);
  const models = modelIndex.getAll();
  for (const model of models) if (members.has(model.id)) model.inCollection = true;
  return models;
}

// Atomically replace a sidecar that already exists.
function writeSidecar(jsonPath, data) {
  const safeTarget = protectModelFileWrite(jsonPath);
  const tmp = safeTarget + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, safeTarget);
  try { postProcessMunchieFile(safeTarget); } catch {}
  return safeTarget;
}

// Pick up whatever changed on disk, reading only new, changed and removed sidecars.
const syncModelIndex = (options) => modelIndex.sync(getAbsoluteModelsPath(), options);

// Collection changes can hand the event loop back, so they queue up.
let collectionQueue = Promise.resolve();
const oneAtATime = (handler) => (req, res) => {
  const run = collectionQueue.then(() => handler(req, res));
  collectionQueue = run.catch(() => {});
  return run;
};

// Ids held by collections must keep meaning the same model. A suffixed id (two
// sidecars storing one id) is written to its sidecar for that; nothing about
// membership is. Returns the ids that match no model, so they can be reported.
async function recordMembers(modelIds) {
  if (modelIds.length === 0) return [];
  ensureModelIndex();
  // A miss may be a model added outside the app since the index was built.
  if (modelIds.some(id => !modelIndex.getMunchieJsonPath(id))) await syncModelIndex();
  // Resolve every path before writing: a write can change what the index holds.
  const targets = modelIds.map(id => [id, modelIndex.getMunchieJsonPath(id)]);
  const yieldNow = makeYielder();
  for (const [mid, jsonPath] of targets) {
    if (!jsonPath || !mid.includes('~')) continue;
    await yieldNow();
    try {
      const data = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
      const id = modelIndex.resolveId(jsonPath, data.id);
      if (data.id === id) continue;
      data.id = id;
      modelIndex.refresh(writeSidecar(jsonPath, data));
    } catch (e) {
      console.warn('Failed to store the id of a collection member:', mid, e && e.message ? e.message : e);
    }
  }
  const unresolved = targets.filter(([, jsonPath]) => !jsonPath).map(([mid]) => mid);
  if (unresolved.length > 0) console.warn('[collections] No model found for ids:', unresolved);
  return unresolved;
}

// Returns why it could not, so that a delete still succeeds and can say so.
function pruneModelsFromCollections(modelIds) {
  try {
    pruneCollections(modelIds);
    return null;
  } catch (e) {
    console.error('[collections] Could not remove deleted models:', e.message);
    return e.message;
  }
}

function pruneCollections(modelIds) {
  const gone = new Set(modelIds);
  if (gone.size === 0) return;
  const has = list => Array.isArray(list) && list.some(id => gone.has(id));
  let changed = false;
  const next = loadCollections().map(collection => {
    const affected = collection && (has(collection.modelIds) || gone.has(collection.coverModelId) ||
      (Array.isArray(collection.groups) && collection.groups.some(group => group && has(group.modelIds))));
    if (!affected) return collection;
    changed = true;
    const updated = { ...collection, lastModified: new Date().toISOString() };
    if (Array.isArray(updated.modelIds)) updated.modelIds = updated.modelIds.filter(id => !gone.has(id));
    if (Array.isArray(updated.groups)) {
      updated.groups = updated.groups.map(group => group && Array.isArray(group.modelIds)
        ? { ...group, modelIds: group.modelIds.filter(id => !gone.has(id)) }
        : group);
    }
    if (gone.has(updated.coverModelId)) delete updated.coverModelId;
    return updated;
  });
  if (changed) saveCollections(next);
}

function makeId(prefix = 'col') {
  const ts = Date.now().toString(36);
  const rnd = Math.random().toString(36).slice(2, 7);
  return `${prefix}-${ts}-${rnd}`;
}

// Health check endpoint for Docker/Unraid
app.get('/api/health', (req, res) => {
  res.json({ 
    status: 'healthy', 
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
    version: '0.1.0'
  });
});

// --- Collections API ---
// List all collections
app.get('/api/collections', (req, res) => {
  try {
    const cols = loadCollections();
    const warnings = collectionWarnings(cols);
    res.json({ success: true, collections: cols.map(toCollectionView), ...(warnings.length > 0 ? { warnings } : {}) });
  } catch (e) {
    sendCollectionsError(res, e, 'Failed to load collections');
  }
});

// The models whose thumbnails collection covers show, so the client does not need
// the whole library to draw them: the chosen cover and the first few with a picture.
app.get('/api/collections/cover-models', (req, res) => {
  try {
    ensureModelIndex();
    const byId = new Map(modelIndex.getAll().map(m => [m.id, m]));
    const wanted = new Map();
    for (const collection of loadCollections().map(toCollectionView)) {
      const cover = byId.get(collection.coverModelId);
      if (cover) wanted.set(cover.id, cover);
      let pictures = 0;
      for (const id of collection.modelIds) {
        if (pictures >= 4) break;
        const model = byId.get(id);
        if (model && model.thumbnailUrl) {
          wanted.set(id, model);
          pictures++;
        }
      }
    }
    res.json({ success: true, models: Array.from(wanted.values()) });
  } catch (e) {
    console.error('/api/collections/cover-models error:', e);
    sendCollectionsError(res, e, 'Failed to load collection covers');
  }
});

// Create or update a collection
app.post('/api/collections', oneAtATime(async (req, res) => {
  try {
    const body = req.body || {};
    const { id, coverModelId, groups } = body;
    if (id !== undefined && id !== null && typeof id !== 'string') {
      return res.status(400).json({ success: false, error: 'id must be a string' });
    }
    // Everything is checked before anything is written. An empty collection
    // (no models) and an empty group are valid here, in restore and in the UI.
    const current = id ? loadCollections().find(c => c.id === id) : undefined;
    // The client holds the view form (picture URLs), the file the stored one
    const fields = checkCollectionFields(body, { previous: current ? [current, toCollectionView(current)] : [] });
    const { name, description, category, tags, images } = fields;

    const now = new Date().toISOString();
    const hasGroupsPayload = Object.prototype.hasOwnProperty.call(body, 'groups') && groups !== undefined;
    // An absent `modelIds` means "leave membership alone"; an empty array means "clear it".
    const hasModelIdsPayload = fields.modelIds !== undefined;

    ensureModelIndex(); // upgrades an older library before its collections change
    const cols = loadCollections();
    let result;
    let unresolvedModelIds = [];
    if (id) {
      const idx = cols.findIndex(c => c.id === id);
      if (idx === -1) {
        return res.status(404).json({ success: false, error: 'Collection not found' });
      }
      const prev = cols[idx] || { modelIds: [] };
      const normalizedIds = hasModelIdsPayload ? fields.modelIds : uniqueStringArray(prev.modelIds);
      const nextGroups = hasGroupsPayload
        ? normalizeCollectionGroups(groups, normalizedIds)
        : reconcileCollectionGroups(prev.groups, normalizedIds);
      const updated = { ...prev, name, description, modelIds: normalizedIds, coverModelId, groups: nextGroups, lastModified: now };
      // Left out of the request means unchanged
      if (Object.prototype.hasOwnProperty.call(body, 'category')) updated.category = category;
      if (Object.prototype.hasOwnProperty.call(body, 'tags')) updated.tags = tags;
      if (Object.prototype.hasOwnProperty.call(body, 'images')) updated.images = storeCollectionImages(images);
      cols[idx] = updated;
      saveCollections(cols);
      try {
        const before = new Set(Array.isArray(prev.modelIds) ? prev.modelIds : []);
        unresolvedModelIds = await recordMembers(updated.modelIds.filter(mid => !before.has(mid)));
      } catch (e) {
        console.warn('Error while checking new collection members:', e && e.message ? e.message : e);
      }
      result = updated;
    } else {
      const normalizedIds = fields.modelIds || [];
      const normalizedGroups = normalizeCollectionGroups(groups, normalizedIds);
      // Ids are made here, never taken from the client; draw again on a clash
      const taken = new Set(cols.map(c => c && c.id));
      let newId = makeId();
      while (taken.has(newId)) newId = makeId();
      const newCol = { id: newId, name, description, modelIds: normalizedIds, groups: normalizedGroups, coverModelId, category, tags, images: storeCollectionImages(images), created: now, lastModified: now };
      cols.push(newCol);
      saveCollections(cols);
      try {
        unresolvedModelIds = await recordMembers(normalizedIds);
      } catch (e) {
        console.warn('Error while checking new collection members:', e && e.message ? e.message : e);
      }
      result = newCol;
    }
    const warnings = collectionWarnings(cols);
    res.json({
      success: true,
      collection: toCollectionView(result),
      ...(unresolvedModelIds.length > 0 ? { unresolvedModelIds } : {}),
      ...(warnings.length > 0 ? { warnings } : {}),
    });
  } catch (e) {
    if (e instanceof CollectionValidationError) {
      return res.status(400).json({ success: false, error: e.message });
    }
    console.error('/api/collections error:', e);
    sendCollectionsError(res, e, 'Failed to save collection');
  }
}));

// Delete a collection
app.delete('/api/collections/:id', oneAtATime(async (req, res) => {
  try {
    const { id } = req.params;
    ensureModelIndex();
    const cols = loadCollections();
    const idx = cols.findIndex(c => c.id === id);
    if (idx === -1) return res.status(404).json({ success: false, error: 'Not found' });
    const removed = cols.splice(idx, 1)[0];
    saveCollections(cols);
    res.json({ success: true, deleted: toCollectionView(removed) });
  } catch (e) {
    sendCollectionsError(res, e, 'Failed to delete collection');
  }
}));

// Serve model files from the models directory. The configured directory can be
// updated at runtime by saving `data/config.json`. We create a small wrapper
// that ensures the static handler points at the current configured directory.
let currentModelsStaticHandler = null;
let currentModelsPath = null;

function ensureModelsStaticHandler() {
  try {
    const abs = getAbsoluteModelsPath();
    if (currentModelsPath !== abs) {
      console.log(`Updating /models static handler to serve from: ${abs}`);
      currentModelsPath = abs;
      currentModelsStaticHandler = express.static(abs);
    }
  } catch (e) {
    console.warn('Failed to ensure models static handler:', e);
    currentModelsStaticHandler = (req, res, next) => next();
  }
}

app.use('/models', (req, res, next) => {
  ensureModelsStaticHandler();
  return currentModelsStaticHandler(req, res, next);
});

// Serve extracted images from .munchie_media/ at /api/media/:filename
let currentMediaStaticHandler = null;
let currentMediaRootPath = null;
app.use('/api/media', (req, res, next) => {
  try {
    const mediaDir = imageExtractor.getMediaDir(getAbsoluteModelsPath());
    if (currentMediaRootPath !== mediaDir) {
      currentMediaRootPath = mediaDir;
      currentMediaStaticHandler = express.static(mediaDir, { maxAge: 86400000 });
    }
    return currentMediaStaticHandler(req, res, next);
  } catch (e) {
    next();
  }
});

// Helper function to get the models directory (always from source)
function getModelsDirectory() {
  // Prefer server-side `data/config.json` when present (written by /api/save-config).
  try {
    const serverConfigPath = getServerConfigPath();
    if (fs.existsSync(serverConfigPath)) {
      const raw = fs.readFileSync(serverConfigPath, 'utf8');
      const parsed = JSON.parse(raw || '{}');
      if (parsed && parsed.settings && typeof parsed.settings.modelDirectory === 'string' && parsed.settings.modelDirectory.trim() !== '') {
        return parsed.settings.modelDirectory;
      }
    }
  } catch (e) {
    console.warn('Failed to read server-side data/config.json:', e);
  }
  const config = ConfigManager.loadConfig();
  return (config.settings && config.settings.modelDirectory) || './models';
}

function getAbsoluteModelsPath() {
  const dir = getModelsDirectory();
  return path.isAbsolute(dir) ? dir : path.join(process.cwd(), dir);
}

// Helper to ensure we never write directly to .3mf or .stl files. If a caller
// provides a target path that points at a model file, map it to the
// corresponding munchie JSON filename instead and return that path. This
// centralizes the protection so restore/upload code won't accidentally
// overwrite raw model files.
function protectModelFileWrite(targetPath) {
  try {
    if (!targetPath || typeof targetPath !== 'string') return targetPath;
    if (/\.3mf$/i.test(targetPath)) {
      const mapped = targetPath.replace(/\.3mf$/i, '-munchie.json');
      console.warn('Attempted write to .3mf detected; remapping to munchie JSON:', targetPath, '->', mapped);
      return mapped;
    }
    if (/\.stl$/i.test(targetPath)) {
      const mapped = targetPath.replace(/\.stl$/i, '-stl-munchie.json');
      console.warn('Attempted write to .stl detected; remapping to -stl-munchie JSON:', targetPath, '->', mapped);
      return mapped;
    }
  } catch (e) {
    // If anything goes wrong, fall back to returning original so caller can
    // make a final decision; avoid throwing here to not break restore flows.
    console.warn('protectModelFileWrite error:', e && e.message ? e.message : e);
  }
  return targetPath;
}

// A restore or undo is writing sidecars back. Anything that adds, changes or
// removes them meanwhile would be silently overwritten, or bring files back.
function rewritingLibrary() {
  return ['restore', 'undoing the image conversion'].includes(migration.busy());
}

// Answered before anything else is done with such a path
function pathTooLong(res) {
  return res.status(400).json({ success: false, error: 'Path is too long' });
}

function notWhileRewriting(req, res, next) {
  return rewritingLibrary() ? libraryBusy(res) : next();
}

/**
 * Delete those media files that no sidecar or collection refers to any more.
 * `keptBy` is the sidecar that replaced the one naming them, which spares a
 * library-wide check when nothing was dropped.
 */
async function removeUnusedMedia(names, keptBy) {
  // A restore or undo is about to write sidecars that may name these pictures:
  // an unused file left behind is harmless, a missing one is not
  const rewriting = rewritingLibrary;
  for (const name of mediaStore.mediaReferences(keptBy)) names.delete(name);
  if (names.size === 0 || rewriting()) return;
  // Copies an undo set aside keep their pictures
  for (const copy of migration.keptCopies(getBackupRoot())) {
    for (const name of mediaOf(copy)) names.delete(name);
  }
  const modelsDir = getAbsoluteModelsPath();
  // Reads the sidecars in slices first, so the check itself is quick
  await mediaStore.primeReferences(modelsDir, names);
  if (rewriting()) return;
  // Earlier versions count too, so that restoring one does not lose its pictures
  mediaStore.removeUnreferenced(names, modelsDir,
    [collectionsFilePath, ...collectionStore.backupFiles(collectionsFilePath)]);
}

/** Media files named by a sidecar, to check once it has been changed or removed. */
function mediaOf(munchieJsonPath) {
  try {
    return mediaStore.mediaReferences(JSON.parse(fs.readFileSync(munchieJsonPath, 'utf8')));
  } catch {
    return new Set();
  }
}

/** Write a freshly generated sidecar in the v2 format. */
// A sidecar about to be rewritten. A missing or empty one holds nothing; one
// that cannot be parsed may hold the user's only copy, so it is left alone.
function readSidecarForRewrite(jsonPath) {
  if (!jsonPath || !fs.existsSync(jsonPath)) return {};
  const raw = fs.readFileSync(jsonPath, 'utf8');
  if (!raw.trim()) return {};
  try {
    const data = JSON.parse(raw);
    if (data && typeof data === 'object' && !Array.isArray(data)) return data;
  } catch { /* reported below */ }
  const error = new Error(`${path.basename(jsonPath)} is damaged, so it was left as it is. Repair or remove it first.`);
  error.code = 'DAMAGED_SIDECAR';
  throw error;
}

/**
 * `parsed:N` names a picture by position. Returns a function that rewrites such a
 * descriptor from the old list of pictures to the new one. A picture that is gone
 * keeps its position, unless a picture that moved has taken it (then null).
 * Anything else is returned unchanged.
 */
function followPictures(oldPictures, newPictures, modelsRoot) {
  const md5 = bytes => crypto.createHash('md5').update(bytes).digest('hex');
  const contents = value => {
    if (typeof value !== 'string') return value;
    const inline = mediaStore.decodeDataUrl(value);
    if (inline) return md5(inline.bytes);
    const name = mediaStore.toMediaName(value);
    try {
      if (name) return md5(fs.readFileSync(path.join(mediaStore.getMediaDir(modelsRoot), name)));
    } catch { /* a missing file matches nothing */ }
    return value;
  };
  const before = (Array.isArray(oldPictures) ? oldPictures : []).map(contents);
  const after = (Array.isArray(newPictures) ? newPictures : []).map(contents);
  const taken = new Set();
  const moved = before.map((picture, i) => {
    const j = after[i] === picture && !taken.has(i) ? i : after.findIndex((other, k) => other === picture && !taken.has(k));
    if (j === -1) return null;
    taken.add(j);
    return j;
  });
  return descriptor => {
    const match = /^parsed:(\d+)$/.exec(descriptor);
    if (!match || Number(match[1]) >= before.length) return descriptor;
    const i = Number(match[1]);
    if (moved[i] !== null) return `parsed:${moved[i]}`;
    return taken.has(i) ? null : descriptor;
  };
}

// What the user wrote or set in `current`, laid over freshly parsed metadata
function keepUserFields(parsed, current) {
  const kept = {
    ...parsed,
    tags: current.tags || [],
    isPrinted: current.isPrinted || false,
    printTime: current.printTime || '',
    filamentUsed: current.filamentUsed || '',
    category: current.category || '',
    notes: current.notes || '',
    license: current.license || '',
    hidden: current.hidden || false,
    source: current.source || '',
    price: current.price || 0,
    related_files: Array.isArray(current.related_files) ? current.related_files : [],
    userDefined: current.userDefined && typeof current.userDefined === 'object' ? current.userDefined : {}
  };
  // These may come from the model file, but what the sidecar has wins
  for (const key of ['name', 'designer', 'gcodeData', 'created']) {
    if (current[key]) kept[key] = current[key];
  }
  return kept;
}

// Another model file sharing this name, apart from the extension's case,
// owns the same sidecar
function sidecarOwnerExists(targetPath) {
  const { dir, name, ext } = path.parse(targetPath);
  return fs.readdirSync(dir).some((entry) => {
    const other = path.parse(entry);
    return other.name === name && other.ext.toLowerCase() === ext.toLowerCase();
  });
}

function sidecarPathFor(modelFilePath) {
  return modelFilePath.replace(/\.3mf$/i, '-munchie.json').replace(/\.stl$/i, '-stl-munchie.json');
}

function writeNewSidecar(jsonPath, metadata) {
  imageExtractor.externalizeImages(metadata, getAbsoluteModelsPath());
  metadata.imageVersion = 2;
  const tmpPath = `${jsonPath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(metadata, null, 2), 'utf8');
  fs.renameSync(tmpPath, jsonPath);
}

  // Helper: ensure munchie JSON has userDefined.thumbnail and imageOrder when appropriate
async function postProcessMunchieFile(absoluteFilePath) {
  try {
    if (!fs.existsSync(absoluteFilePath)) return;
    const raw = fs.readFileSync(absoluteFilePath, 'utf8');
    if (!raw || raw.trim().length === 0) return;
    let data;
    try { data = JSON.parse(raw); } catch (e) { return; }

    const parsedImages = Array.isArray(data.parsedImages) ? data.parsedImages : (Array.isArray(data.images) ? data.images : []);
  // Normalize legacy userDefined shapes:
  // - array (old generator produced [ { ... } ])
  // - object that contains numeric keys like '0' (previous saves produced object with '0')
  let changed = false;
  let udExists = data.userDefined && typeof data.userDefined === 'object';
  try {
    if (Array.isArray(data.userDefined)) {
      // Convert array -> single object using first entry
      data.userDefined = data.userDefined.length > 0 && typeof data.userDefined[0] === 'object' ? { ...(data.userDefined[0]) } : {};
      udExists = true;
      changed = true;
    } else if (udExists && Object.prototype.hasOwnProperty.call(data.userDefined, '0')) {
      // Convert object with numeric '0' key into normal object shape
      const zero = data.userDefined['0'] && typeof data.userDefined['0'] === 'object' ? { ...(data.userDefined['0']) } : {};
      // preserve any top-level fields (images, thumbnail, imageOrder) that exist
      const imgs = Array.isArray(data.userDefined.images) ? data.userDefined.images : undefined;
      const thumb = typeof data.userDefined.thumbnail !== 'undefined' ? data.userDefined.thumbnail : undefined;
      const order = Array.isArray(data.userDefined.imageOrder) ? data.userDefined.imageOrder : undefined;
      const normalized = { ...zero };
      if (typeof imgs !== 'undefined') normalized.images = imgs;
      if (typeof thumb !== 'undefined') normalized.thumbnail = thumb;
      if (typeof order !== 'undefined') normalized.imageOrder = order;
      data.userDefined = normalized;
      udExists = true;
      changed = true;
    }
  } catch (e) {
    // if normalization fails, don't block post-processing
    console.warn('Failed to normalize legacy userDefined shape:', e);
  }

    if (parsedImages && parsedImages.length > 0) {
      // Ensure userDefined object exists
      if (!udExists) {
        data.userDefined = {};
        changed = true;
      }
      // Ensure thumbnail descriptor exists
      if (!data.userDefined.thumbnail) {
        data.userDefined.thumbnail = 'parsed:0';
        changed = true;
      }
      // Ensure imageOrder exists and lists parsed images first
      if (!Array.isArray(data.userDefined.imageOrder) || data.userDefined.imageOrder.length === 0) {
        const imageOrder = [];
        for (let i = 0; i < parsedImages.length; i++) imageOrder.push(`parsed:${i}`);
        const userImgs = Array.isArray(data.userDefined.images) ? data.userDefined.images : [];
        for (let i = 0; i < userImgs.length; i++) imageOrder.push(`user:${i}`);
        data.userDefined.imageOrder = imageOrder;
        changed = true;
      }
    }

    if (changed) {
      // Protect against accidental writes to raw model files
      const safeTarget = protectModelFileWrite(absoluteFilePath);
      const tmpPath = safeTarget + '.tmp';
      fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
      fs.renameSync(tmpPath, safeTarget);
      console.log('Post-processed munchie file to include userDefined.thumbnail/imageOrder:', safeTarget);
    }
  } catch (e) {
    console.warn('postProcessMunchieFile error for', absoluteFilePath, e);
  }
}

// API endpoint to save a model to its munchie.json file
app.post('/api/save-model', async (req, res) => {
  let { filePath, id, ...changes } = req.body || {};

  // Require at least an id or a filePath so we know where to save
  if (!filePath && !id) {
    console.log('No filePath or id provided');
    return res.status(400).json({ success: false, error: 'No filePath or id provided' });
  }
  if (isOversizedPath(filePath)) return pathTooLong(res);

  // A restore or undo would silently write over this save
  if (rewritingLibrary()) return libraryBusy(res);

  // If filePath is a model file (.stl/.3mf), convert to munchie.json
  if (filePath && /\.stl$/i.test(filePath)) {
    filePath = filePath.replace(/\.stl$/i, '-stl-munchie.json');
  } else if (filePath && /\.3mf$/i.test(filePath)) {
    filePath = filePath.replace(/\.3mf$/i, '-munchie.json');
  }

  // Refuse to write to raw model files
  if (filePath && (/\.stl$/i.test(filePath) || /\.3mf$/i.test(filePath))) {
    console.error('Refusing to write to model file:', filePath);
    return res.status(400).json({ success: false, error: 'Refusing to write to model file' });
  }
  try {
    // If an id was provided without a filePath, use the in-memory index for fast lookup
    let absoluteFilePath;
    ensureModelIndex();
    if (!filePath && id) {
      let indexedPath = modelIndex.getMunchieJsonPath(id);
      if (indexedPath && !fs.existsSync(indexedPath)) indexedPath = null;
      // Fallback to filesystem walk if not in index (e.g. tests, stale index)
      if (!indexedPath) {
        const modelsRoot = getAbsoluteModelsPath();
        function walkForId(dir) {
          let entries;
          try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return null; }
          for (const entry of entries) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) { const r = walkForId(full); if (r) return r; }
            else if (entry.name.endsWith('-munchie.json') || entry.name.endsWith('-stl-munchie.json')) {
              try {
                const raw = fs.readFileSync(full, 'utf8');
                if (!raw) continue;
                const parsed = JSON.parse(raw);
                if (parsed && parsed.id === id) return full;
              } catch (e) { /* ignore */ }
            }
          }
          return null;
        }
        indexedPath = walkForId(modelsRoot);
      }
      if (!indexedPath) {
        return res.status(404).json({ success: false, error: 'Model id not found' });
      }
      absoluteFilePath = indexedPath;
      const modelsRoot = getAbsoluteModelsPath();
      filePath = path.relative(modelsRoot, indexedPath).replace(/\\/g, '/');
      } else {
        // Relative to the models folder, or absolute; resolved by the check below
        absoluteFilePath = filePath;
      }

    // Require relative filePath and ensure the target is inside the configured models directory
    if (path.isAbsolute(filePath) && !(filePath && filePath.startsWith('./') === false)) {
      // If the client sent an absolute filePath string, reject it outright for safety
      console.warn('Rejected absolute filePath in /api/save-model:', filePath);
      return res.status(400).json({ success: false, error: 'Absolute file paths are not allowed' });
    }

    // Everything below uses the checked path, never the one from the request
    const checkedPath = resolveInside(getAbsoluteModelsPath(), absoluteFilePath);
    if (!checkedPath) {
      console.warn('Attempt to save model outside models directory blocked:', absoluteFilePath);
      return res.status(403).json({ success: false, error: 'Access denied' });
    }
    // Only sidecars are written here: the models folder is also served as-is
    if (!/\.json$/i.test(checkedPath)) {
      return res.status(400).json({ success: false, error: 'Only munchie JSON files can be saved' });
    }
    absoluteFilePath = checkedPath;
    console.log('Resolved file path for saving:', absoluteFilePath);

    // Load existing model JSON (be defensive against corrupt or partial files)
    let existing;
    try {
      existing = readSidecarForRewrite(absoluteFilePath);
    } catch (e) {
      if (e.code !== 'DAMAGED_SIDECAR') throw e;
      return res.status(409).json({ success: false, error: e.message });
    }

    // Migration: if an existing file accidentally contains a top-level `changes` object
    // (caused by the previous API mismatch where the client sent { filePath, changes: {...} }),
    // merge that object into the top-level and remove the wrapper so the file doesn't
    // continue to contain a "changes" wrapper.
    if (existing && typeof existing === 'object' && !Array.isArray(existing) && existing.changes && typeof existing.changes === 'object') {
      try {
        const migrated = { ...existing, ...existing.changes };
        delete migrated.changes;
        existing = migrated;
        console.log(`Migrated embedded 'changes' object for ${absoluteFilePath}`);
      } catch (e) {
        console.warn("Failed to migrate embedded 'changes' for path:", absoluteFilePath, e);
      }
    }
    
    // Some clients send { filePath, changes: { ... } } while others send flattened top-level change fields.
    // Support both shapes: prefer req.body.changes when present, otherwise use the flattened rest.
    let incomingChanges = changes;
    if (req.body && req.body.changes && typeof req.body.changes === 'object') {
      incomingChanges = req.body.changes;
    }

    // Remove filePath and other computed properties from incomingChanges to prevent them from being saved
    const { filePath: _, modelUrl: __, inCollection: ___, ...cleanChanges } = incomingChanges;

    // Determine target type based on the resolved filePath (3MF vs STL munchie)
    const targetIsStlMunchie = typeof filePath === 'string' && /-stl-munchie\.json$/i.test(filePath);
    const targetIs3mfMunchie = typeof filePath === 'string' && /-munchie\.json$/i.test(filePath) && !/-stl-munchie\.json$/i.test(filePath);

    // Business rule: print settings (layerHeight, infill, nozzle, etc.) are only user-editable for STL models.
    // For 3MF models, these values are derived from the .3mf and should not be overridden by saves.
    if (targetIs3mfMunchie && cleanChanges && typeof cleanChanges === 'object' && cleanChanges.printSettings) {
      // Drop any attempted edits to printSettings for 3MF targets
      try {
        delete cleanChanges.printSettings;
      } catch (e) {
        // ignore
      }
    }
    // Sanitize and log the cleaned changes to help debug whether nested thumbnails
    // were included by the client. Avoid printing base64 images directly.
    try {
      const preview = JSON.parse(JSON.stringify(cleanChanges, (k, v) => {
        if (typeof v === 'string' && v.length > 200) return `[long string ${v.length} chars]`;
        if (Array.isArray(v) && v.length > 0 && v.every(it => typeof it === 'string' && it.startsWith('data:'))) return `[${v.length} base64 images]`;
        return v;
      }));
      // console.log('[server] cleanChanges preview:', preview);
    } catch (e) {
      console.warn('[server] Failed to build cleanChanges preview', e);
    }
    
    // Normalize tags if provided: trim and dedupe case-insensitively while preserving
    // the original casing of the first occurrence.
    function normalizeTags(tags) {
      if (!Array.isArray(tags)) return tags;
      const seen = new Set();
      const out = [];
      for (const t of tags) {
        if (typeof t !== 'string') continue;
        const trimmed = t.trim();
        const key = trimmed.toLowerCase();
        if (!seen.has(key) && trimmed !== '') {
          seen.add(key);
          out.push(trimmed);
        }
      }
      return out;
    }

    if (cleanChanges.tags) {
      cleanChanges.tags = normalizeTags(cleanChanges.tags);
    }

    function normalizeRelatedFiles(arr) {
      const cleaned = [];
      const rejected = [];
      if (!Array.isArray(arr)) return { cleaned, rejected };
      const seen = new Set();
      for (let raw of arr) {
        if (typeof raw !== 'string') continue;
        let s = raw.trim();
        if (s === '') {
          rejected.push(raw);
          continue; // drop empty entries
        }

        // Reject path traversal
        if (s.includes('..')) {
          rejected.push(raw);
          continue;
        }

        // Normalize backslashes to forward slashes for consistent URLs
        s = s.replace(/\\/g, '/');

        // Reject UNC paths (starting with //) for security reasons
        if (s.startsWith('//')) {
          rejected.push(raw);
          continue;
        }

        // Reject absolute Windows drive paths (e.g., C:/ or C:\) for security
        if (/^[a-zA-Z]:\//.test(s) || /^[a-zA-Z]:\\/.test(raw)) {
          // treat as rejected
          rejected.push(raw);
          continue;
        } else {
          // Strip a single leading slash if present to make it relative to /models when used
          if (s.startsWith('/')) s = s.substring(1);
          if (s.startsWith('/')) s = s.substring(1); // double-check
        }

        // Deduplicate by normalized form
        const key = s.toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          cleaned.push(s);
        } else {
          // duplicate silently dropped
        }
      }
      return { cleaned, rejected };
    }

    let rejectedRelatedFiles = [];
    if (cleanChanges.related_files) {
      const nf = normalizeRelatedFiles(cleanChanges.related_files);
      cleanChanges.related_files = nf.cleaned;
      rejectedRelatedFiles = nf.rejected;
    }

    // Normalize incoming userDefined shape (accept array, object-with-'0', or object)
    try {
      if (cleanChanges.userDefined) {
        if (Array.isArray(cleanChanges.userDefined) && cleanChanges.userDefined.length > 0) {
          cleanChanges.userDefined = cleanChanges.userDefined[0];
        } else if (typeof cleanChanges.userDefined === 'object' && Object.prototype.hasOwnProperty.call(cleanChanges.userDefined, '0')) {
          // Merge numeric '0' into top-level and keep other top-level fields
          const zero = cleanChanges.userDefined['0'] && typeof cleanChanges.userDefined['0'] === 'object' ? { ...(cleanChanges.userDefined['0']) } : {};
          const imgs = Array.isArray(cleanChanges.userDefined.images) ? cleanChanges.userDefined.images : undefined;
          const thumb = typeof cleanChanges.userDefined.thumbnail !== 'undefined' ? cleanChanges.userDefined.thumbnail : undefined;
          const order = Array.isArray(cleanChanges.userDefined.imageOrder) ? cleanChanges.userDefined.imageOrder : undefined;
          const normalized = { ...zero };
          if (typeof imgs !== 'undefined') normalized.images = imgs;
          if (typeof thumb !== 'undefined') normalized.thumbnail = thumb;
          if (typeof order !== 'undefined') normalized.imageOrder = order;
          cleanChanges.userDefined = normalized;
        }
      }

    } catch (e) {
      console.warn('Failed to normalize incoming userDefined in save-model:', e);
    }

    // At this point we've computed the cleaned changes. Log a concise message:
    const hasUserImages = cleanChanges.userDefined && (
      (Array.isArray(cleanChanges.userDefined.images) && cleanChanges.userDefined.images.length > 0) ||
      (Array.isArray(cleanChanges.userDefined.imageOrder) && cleanChanges.userDefined.imageOrder.length > 0)
    );

    // Ensure userDefined.thumbnail is set if images are present and thumbnail is missing
    if (hasUserImages && cleanChanges.userDefined && !cleanChanges.userDefined.thumbnail) {
      cleanChanges.userDefined.thumbnail = 'user:0';
    }

    if (!cleanChanges || Object.keys(cleanChanges).length === 0) {
      if (hasUserImages) {
        // safeLog('Save model request: Forcing save for userDefined.images/imageOrder', { filePath });
      } else {
        // safeLog('Save model request: No changes to apply for', { filePath });
        console.log('No changes to apply for', absoluteFilePath);
        return res.json({ success: true, message: 'No changes' });
      }
    } else {
      // Only log the cleaned changes (no computed props) to avoid noisy or nested payloads
      // safeLog('Save model request:', { filePath, changes: sanitizeForLog(cleanChanges) });
    }

    // Merge changes carefully. We specially merge `userDefined` so that
    // we don't blindly overwrite existing user data (which could strip images
    // or imageOrder). The client is expected to write descriptors into
    // `userDefined.imageOrder` (no legacy top-level imageOrder support).
    const updated = { ...existing };
    for (const key of Object.keys(cleanChanges)) {
      if (key === 'userDefined') continue; // handle after loop
      updated[key] = cleanChanges[key];
    }

    // Merge userDefined carefully. Support legacy cases where existing.userDefined
    // might be an array (generation produced [ { ... } ]) and where the client
    // may send either an array or an object. Normalize both sides to a single
    // object by using the first element of any array as the base object.
    if (cleanChanges.userDefined) {
      // Build base from existing data
      let existingUDObj = {};
      try {
        if (Array.isArray(existing.userDefined) && existing.userDefined.length > 0 && typeof existing.userDefined[0] === 'object') {
          existingUDObj = { ...(existing.userDefined[0] || {}) };
        } else if (existing.userDefined && typeof existing.userDefined === 'object') {
          existingUDObj = { ...(existing.userDefined) };
        }
      } catch (e) {
        existingUDObj = {};
      }

      // Build incoming object (accept array or object)
      let incomingUDObj = {};
      try {
        if (Array.isArray(cleanChanges.userDefined) && cleanChanges.userDefined.length > 0 && typeof cleanChanges.userDefined[0] === 'object') {
          incomingUDObj = { ...(cleanChanges.userDefined[0] || {}) };
        } else if (cleanChanges.userDefined && typeof cleanChanges.userDefined === 'object') {
          incomingUDObj = { ...(cleanChanges.userDefined) };
        }
      } catch (e) {
        incomingUDObj = {};
      }

      // Shallow merge: incoming fields override existing ones; arrays like
      // images and imageOrder will be replaced if provided by incomingUDObj.
      const mergedUDObj = { ...existingUDObj, ...incomingUDObj };
      // Special handling: client can request clearing the nested description
      // by sending description: null. If so, delete the property from the
      // merged object so the saved file no longer contains it.
      try {
        if (Object.prototype.hasOwnProperty.call(incomingUDObj, 'description') && incomingUDObj.description === null) {
          if (Object.prototype.hasOwnProperty.call(mergedUDObj, 'description')) delete mergedUDObj.description;
        }
      } catch (e) {
        // ignore
      }
      updated.userDefined = mergedUDObj;
    }

    // Ensure the directory exists
    const dir = path.dirname(absoluteFilePath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

    // REMOVE LEGACY FIELDS: Remove top-level thumbnail and images from the final saved data
    // These fields are deprecated in favor of parsedImages (for parsed content) 
    // and userDefined.images (for user-added content)
    if (updated.hasOwnProperty('thumbnail')) {
      console.log('Removing deprecated top-level thumbnail field from saved data');
      delete updated.thumbnail;
    }
    if (updated.hasOwnProperty('images')) {
      console.log('Removing deprecated top-level images field from saved data');
      delete updated.images;
    }

    // Set created if missing and update lastModified
    try {
      const now = new Date().toISOString();
      if (!existing || !existing.created) {
        updated.created = now;
      } else if (existing.created) {
        updated.created = existing.created;
      }
      updated.lastModified = now;
    } catch (e) {
      // ignore timestamp errors
    }

    // Write atomically: write to a temp file then rename it into place to avoid
    // readers seeing a truncated/partial file during concurrent writes.
    // Protect against accidental writes to raw model files
    const safeTargetPath = protectModelFileWrite(absoluteFilePath);
    // Persist a suffixed id while we are writing this sidecar anyway
    if (updated.id) updated.id = modelIndex.resolveId(safeTargetPath, updated.id);
    // Images go to .munchie_media/, which also upgrades a v1 sidecar to v2
    imageExtractor.externalizeImages(updated, getAbsoluteModelsPath());
    const tmpPath = safeTargetPath + '.tmp';
    fs.writeFileSync(tmpPath, JSON.stringify(updated, null, 2), 'utf8');
    fs.renameSync(tmpPath, safeTargetPath);
    console.log('Model updated and saved to:', safeTargetPath);
    // Ensure newly saved munchie is post-processed to have canonical userDefined
    try {
      await postProcessMunchieFile(safeTargetPath);
    } catch (e) {
      console.warn('postProcessMunchieFile failed after save for', safeTargetPath, e);
    }
    // Read back the saved file and return it as the authoritative refreshed model
    let refreshedModel = undefined;
    try {
      const rawAfter = fs.readFileSync(safeTargetPath, 'utf8');
      refreshedModel = rawAfter ? JSON.parse(rawAfter) : undefined;
    } catch (e) {
      console.warn('Failed to read back refreshed model after save:', e);
      refreshedModel = undefined;
    }

    // Keep the in-memory index in sync after save
    modelIndex.refresh(safeTargetPath);

    // Images this save dropped go too, unless something else still uses them
    await removeUnusedMedia(mediaStore.mediaReferences(existing), updated);

    // Return cleaned/rejected related_files and refreshedModel for client feedback
    res.json({ success: true, cleaned_related_files: cleanChanges.related_files || [], rejected_related_files: rejectedRelatedFiles, refreshedModel: imageExtractor.translateV2ToUrls(refreshedModel) });
  } catch (err) {
    console.error('Error saving model:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// API endpoint to get model data with optional server-side filtering, sorting, and pagination.
// Query params:
//   page (default 1), pageSize (default 50, 0 = all),
//   search, category, printStatus (all|printed|unprinted|not-printed), license, fileType (all|3mf|stl),
//   tags (comma-separated), showHidden (true|false), showMissingImages (true|false),
//   ids (repeatable: ?ids=a&ids=b — only those models), filePath (repeatable),
//   collectionId (only that collection's members), tag (repeatable, may contain commas),
//   sort (none|name_asc|name_desc|modified_asc|modified_desc)
app.get('/api/models', async (req, res) => {
  try {
    // Covers a first request before startup finished, tests that import app
    // without calling buildIndex, and a changed models directory.
    ensureModelIndex();

    const { sort, page, pageSize: pageSizeParam, collectionId } = req.query;

    let memberIds = null;
    if (typeof collectionId === 'string' && collectionId && collectionId !== 'all') {
      memberIds = collectionMemberIds(collectionId);
    }
    const models = modelQuery.sortModels(
      modelQuery.filterModels(listedModels(), req.query, memberIds),
      sort
    );

    const total = models.length;

    // --- Pagination ---
    // When pageSize is explicitly provided, paginate. Otherwise return a flat array
    // for backwards compatibility (existing clients, tests, etc.).
    if (pageSizeParam !== undefined && pageSizeParam !== null) {
      const ps = parseInt(pageSizeParam, 10);
      const actualPageSize = isNaN(ps) || ps < 0 ? 50 : ps;

      if (actualPageSize > 0) {
        const p = parseInt(page, 10);
        const actualPage = isNaN(p) || p < 1 ? 1 : p;
        const start = (actualPage - 1) * actualPageSize;
        const paginatedModels = models.slice(start, start + actualPageSize);
        // What the page follows in sort order, so the client can place collection cards
        const before = start > 0 ? models[Math.min(start, models.length) - 1] : null;

        console.log(`API /models served page ${actualPage} (${paginatedModels.length}/${total} models)`);
        res.json({
          models: paginatedModels,
          total,
          page: actualPage,
          pageSize: actualPageSize,
          totalPages: Math.ceil(total / actualPageSize),
          previous: before ? { name: before.name, created: before.created, lastModified: before.lastModified } : null,
        });
      } else {
        // pageSize=0: return all as flat array
        console.log(`API /models served ${total} model(s) from index (no pagination)`);
        res.json(models);
      }
    } else {
      // No pageSize param: return flat array (backwards-compatible)
      console.log(`API /models served ${total} model(s) from index`);
      res.json(models);
    }
  } catch (error) {
    console.error('Error loading models:', error);
    res.status(500).json({ success: false, message: 'Failed to load models', error: error.message });
  }
});

// Aggregate metadata endpoint — provides all tags, total model count, etc.
// needed by the filter sidebar without loading all models.
app.get('/api/models/meta', (req, res) => {
  try {
    ensureModelIndex();
    const all = listedModels();
    const tagSet = new Set();
    let totalModels = all.length;
    let printedCount = 0;
    let hiddenCount = 0;
    for (const m of all) {
      if (m.isPrinted) printedCount++;
      if (m.hidden || m.inCollection) hiddenCount++;
      if (Array.isArray(m.tags)) {
        for (const t of m.tags) { if (t) tagSet.add(t); }
      }
    }
    res.json({
      totalModels,
      printedCount,
      hiddenCount,
      tags: Array.from(tagSet).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' })),
    });
  } catch (error) {
    console.error('Error computing models meta:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// API endpoint to trigger model directory scan and JSON generation
app.post('/api/scan-models', notWhileRewriting, async (req, res) => {
  try {
    const { fileType = "3mf", stream = false } = req.body; // "3mf" or "stl" only
    const dir = getModelsDirectory();
    const result = await scanDirectory(dir, fileType, {
      onEntry: makeYielder(),
      // New sidecars are v2 from the start; existing ones are not migrated here
      beforeWrite: (metadata) => {
        imageExtractor.externalizeImages(metadata, getAbsoluteModelsPath());
        metadata.imageVersion = 2;
      },
    });

    // After scanning, also run legacy image migration on munchie files so that
    // generated files do not contain top-level `thumbnail` or `images` fields.
    const modelsDir = getAbsoluteModelsPath();
  const migrated = [];
    const skipped = [];
    const errors = [];

    // Helper to perform migration for a single file (returns true if changed)
    function migrateFile(full) {
      try {
        const raw = fs.readFileSync(full, 'utf8');
        if (!raw || raw.trim().length === 0) { skipped.push({ file: full, reason: 'empty' }); return false; }
        let data = JSON.parse(raw);
        let changed = false;

        // Legacy top-level images -> parsedImages
        if (Array.isArray(data.images) && (!Array.isArray(data.parsedImages) || data.parsedImages.length === 0)) {
          data.parsedImages = data.images.slice();
          try { delete data.images; } catch (e) { }
          changed = true;
        }

        // Legacy top-level thumbnail handling
        if (data.thumbnail && typeof data.thumbnail === 'string') {
          if (data.thumbnail.startsWith('data:')) {
            if (!Array.isArray(data.parsedImages)) data.parsedImages = [];
            const existingIdx = data.parsedImages.findIndex(p => p === data.thumbnail || (p && p.data === data.thumbnail));
            if (existingIdx !== -1) data.parsedImages.splice(existingIdx, 1);
            data.parsedImages.unshift(data.thumbnail);
            try { delete data.thumbnail; } catch (e) { }
            changed = true;
          } else if (!data.userDefined) {
            if (/^parsed:\d+|^user:\d+/.test(data.thumbnail)) {
              data.userDefined = { thumbnail: data.thumbnail };
            } else if (Array.isArray(data.parsedImages) && data.parsedImages.indexOf(data.thumbnail) !== -1) {
              const idx = data.parsedImages.indexOf(data.thumbnail);
              data.userDefined = { thumbnail: `parsed:${idx}` };
            } else {
              data.userDefined = { thumbnail: data.thumbnail };
            }
            try { delete data.thumbnail; } catch (e) { }
            changed = true;
          } else {
            try { delete data.thumbnail; } catch (e) { }
            changed = true;
          }
        }

        // Ensure userDefined.images exists
        if (data.userDefined && typeof data.userDefined === 'object') {
          if (!Array.isArray(data.userDefined.images)) data.userDefined.images = [];
        }

        // Reuse existing postProcess logic to ensure userDefined.thumbnail and imageOrder
        const parsedImages = Array.isArray(data.parsedImages) ? data.parsedImages : (Array.isArray(data.images) ? data.images : []);
        let udExists = data.userDefined && typeof data.userDefined === 'object';
        // Normalize legacy userDefined shapes
        if (Array.isArray(data.userDefined)) {
          data.userDefined = data.userDefined.length > 0 && typeof data.userDefined[0] === 'object' ? { ...(data.userDefined[0]) } : {};
          udExists = true;
          changed = true;
        } else if (udExists && Object.prototype.hasOwnProperty.call(data.userDefined, '0')) {
          const zero = data.userDefined['0'] && typeof data.userDefined['0'] === 'object' ? { ...(data.userDefined['0']) } : {};
          const imgs = Array.isArray(data.userDefined.images) ? data.userDefined.images : undefined;
          const thumb = typeof data.userDefined.thumbnail !== 'undefined' ? data.userDefined.thumbnail : undefined;
          const order = Array.isArray(data.userDefined.imageOrder) ? data.userDefined.imageOrder : undefined;
          const normalized = { ...zero };
          if (typeof imgs !== 'undefined') normalized.images = imgs;
          if (typeof thumb !== 'undefined') normalized.thumbnail = thumb;
          if (typeof order !== 'undefined') normalized.imageOrder = order;
          data.userDefined = normalized;
          udExists = true;
          changed = true;
        }

        if (parsedImages && parsedImages.length > 0) {
          if (!udExists) {
            data.userDefined = {};
            udExists = true;
            changed = true;
          }
          if (!data.userDefined.thumbnail) {
            data.userDefined.thumbnail = 'parsed:0';
            changed = true;
          }
          if (!Array.isArray(data.userDefined.imageOrder) || data.userDefined.imageOrder.length === 0) {
            const order = [];
            for (let i = 0; i < parsedImages.length; i++) order.push(`parsed:${i}`);
            const userImgs = Array.isArray(data.userDefined.images) ? data.userDefined.images : [];
            for (let i = 0; i < userImgs.length; i++) order.push(`user:${i}`);
            data.userDefined.imageOrder = order;
            changed = true;
          }
        }

        // Remove any lingering legacy top-level fields
        if (Object.prototype.hasOwnProperty.call(data, 'images')) {
          try { delete data.images; changed = true; } catch (e) { }
        }
        if (Object.prototype.hasOwnProperty.call(data, 'thumbnail')) {
          try { delete data.thumbnail; changed = true; } catch (e) { }
        }

        if (changed) {
          const tmp = full + '.tmp';
          fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
          fs.renameSync(tmp, full);
          migrated.push(full);
          return true;
        } else {
          skipped.push(full);
          return false;
        }
      } catch (e) {
        errors.push({ file: full, error: e.message || String(e) });
        return false;
      }
    }

    // Migrate each sidecar and hand the event loop back between them: `each`
    // runs after a file has been looked at.
    async function migrateAll(each) {
      const yieldNow = makeYielder();
      const sidecars = [];
      for await (const full of walkSidecars(modelsDir)) sidecars.push(full);
      for (const full of sidecars) {
        await yieldNow();
        if (fs.existsSync(full)) each(full, migrateFile(full)); // may have been deleted meanwhile
      }
    }

    if (stream) {
      // Stream NDJSON progress lines to the client
      res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
      // Start with an initial line containing scan result
      res.write(JSON.stringify({ type: 'scan-complete', processed: result.processed, skipped: result.skipped }) + '\n');
      try {
        await migrateAll((full, changed) => {
          // Send a progress line per file
          try {
            res.write(JSON.stringify({ type: 'migrate-file', file: path.relative(modelsDir, full).replace(/\\/g, '/'), changed: !!changed }) + '\n');
          } catch (e) { /* ignore write errors */ }
        });
      } catch (e) {
        console.warn('Migration during scan failed:', e);
        res.write(JSON.stringify({ type: 'error', error: String(e) }) + '\n');
      }
      // Index what the scan found before telling the client it is done
      try { await syncModelIndex(); } catch (e) { console.warn('[scan-models] Index update failed:', e.message); }
      // Final summary
      res.write(JSON.stringify({ type: 'done', success: true, processed: result.processed, skipped: result.skipped, skippedFiles: skipped.length, errors }) + '\n');
      return res.end();
    } else {
      // Non-streaming: run migration and respond with final JSON
      // Detect orphan munchie.json files (munchie exists but corresponding .3mf/.stl missing)
      const orphanMunchies = [];
      try {
        await migrateAll((full) => {
          // compute expected model filename
          const stem = path.basename(full).replace(/-munchie\.json$/i, '');
          // "X-stl" belongs to X.stl, or to a 3MF that is itself named X-stl
          const names = /-stl$/i.test(stem)
            ? [`${stem.slice(0, -4)}.stl`, `${stem.slice(0, -4)}.STL`, `${stem}.3mf`]
            : [`${stem}.3mf`];
          if (!names.some(name => fs.existsSync(path.join(path.dirname(full), name)))) {
            orphanMunchies.push(path.relative(modelsDir, full).replace(/\\/g, '/'));
          }
        });
      } catch (e) {
        console.warn('Migration during scan failed:', e);
      }

      try { await syncModelIndex(); } catch (e) { console.warn('[scan-models] Index update failed:', e.message); }

      res.json({ success: true, message: 'Model JSON files generated and updated successfully.', processed: result.processed, skipped: result.skipped, skippedFiles: skipped.length, errors, orphanMunchies });
    }
  } catch (error) {
    console.error('Model JSON generation error:', error);
    res.status(500).json({ success: false, message: 'Failed to generate model JSON files.', error: error.message });
  }
});

// NOTE: Migration of legacy images is now performed as part of /api/scan-models
// The old /api/migrate-legacy-images endpoint has been removed.

// API endpoint to save app configuration to data/config.json
app.post('/api/save-config', (req, res) => {
  try {
    const config = req.body;
    console.log('[server] POST /api/save-config called, incoming lastModified=', config && config.lastModified);
    if (!config) {
      return res.status(400).json({ success: false, error: 'No configuration provided' });
    }

    const dataDir = path.join(process.cwd(), 'data');
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }

    // During tests, prefer writing to a per-worker config to avoid clobbering the real config.json
    let configPath = (function() {
      try {
        const vitestWorkerId = process.env.VITEST_WORKER_ID;
        if (vitestWorkerId) return path.join(dataDir, `config.vitest-${vitestWorkerId}.json`);
        const jestWorkerId = process.env.JEST_WORKER_ID;
        if (jestWorkerId) return path.join(dataDir, `config.jest-${jestWorkerId}.json`);
      } catch {}
      return path.join(dataDir, 'config.json');
    })();
    // Ensure lastModified is updated on server-side save
    const finalConfig = { ...config, lastModified: new Date().toISOString() };
    fs.writeFileSync(configPath, JSON.stringify(finalConfig, null, 2), 'utf8');
    console.log('[server] Saved configuration to', configPath, 'server lastModified=', finalConfig.lastModified);
    res.json({ success: true, path: configPath, config: finalConfig });
  } catch (err) {
    console.error('Failed to save config to data/config.json:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// API endpoint to load config.json from the data directory
app.get('/api/load-config', (req, res) => {
  try {
    // Mirror getServerConfigPath behavior: prefer per-worker file when present
    const dataDir = path.join(process.cwd(), 'data');
    let configPath;
    try {
      const vitestWorkerId = process.env.VITEST_WORKER_ID;
      if (vitestWorkerId) {
        const workerPath = path.join(dataDir, `config.vitest-${vitestWorkerId}.json`);
        if (fs.existsSync(workerPath)) configPath = workerPath;
      }
      if (!configPath) {
        const jestWorkerId = process.env.JEST_WORKER_ID;
        if (jestWorkerId) {
          const workerPath = path.join(dataDir, `config.jest-${jestWorkerId}.json`);
          if (fs.existsSync(workerPath)) configPath = workerPath;
        }
      }
    } catch {}
    if (!configPath) configPath = path.join(dataDir, 'config.json');
    if (!fs.existsSync(configPath)) {
      return res.status(404).json({ success: false, error: 'No server-side config found' });
    }

    const raw = fs.readFileSync(configPath, 'utf8');
    const parsed = JSON.parse(raw);
    console.log('[server] GET /api/load-config served, server lastModified=', parsed.lastModified);
    res.json({ success: true, config: parsed });
  } catch (err) {
    console.error('Failed to load config from data/config.json:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// API endpoint to regenerate munchie files for specific models
app.post('/api/regenerate-munchie-files', notWhileRewriting, async (req, res) => {
  try {
    const { modelIds, filePaths } = req.body || {};
    if ((!Array.isArray(modelIds) || modelIds.length === 0) && (!Array.isArray(filePaths) || filePaths.length === 0)) {
      return res.status(400).json({ success: false, error: 'No model IDs or file paths provided' });
    }

    const modelsDir = getAbsoluteModelsPath();
    const { parse3MF, parseSTL, computeMD5 } = require('./dist-backend/utils/threeMFToJson');
    let processed = 0;
    let errors = [];

    // Models the index does not list are looked for on disk, once
    let allModels = null;
    function readModel(fullPath) {
      try {
        const model = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
        const relativePath = path.relative(modelsDir, fullPath);
        if (fullPath.endsWith('-stl-munchie.json')) {
          model.filePath = relativePath.replace('-stl-munchie.json', '.stl');
          // Linux and Docker tell `.STL` from `.stl`
          if (!fs.existsSync(path.join(modelsDir, model.filePath))) {
            const upper = model.filePath.replace(/\.stl$/, '.STL');
            if (fs.existsSync(path.join(modelsDir, upper))) model.filePath = upper;
          }
        } else {
          model.filePath = relativePath.replace('-munchie.json', '.3mf');
        }
        model.jsonPath = fullPath;
        return model;
      } catch (e) {
        console.warn('Skipping invalid munchie file during regenerate scan:', fullPath, e);
        return null;
      }
    }
    function scanForModels(directory) {
      const entries = fs.readdirSync(directory, { withFileTypes: true });
      for (const entry of entries) {
        const fullPath = path.join(directory, entry.name);
        if (entry.isDirectory()) {
          scanForModels(fullPath);
        } else if (entry.name.endsWith('-munchie.json') || entry.name.endsWith('-stl-munchie.json')) {
          const model = readModel(fullPath);
          if (model) allModels.push(model);
        }
      }
    }
    function findUnlisted(modelId) {
      if (!allModels) {
        allModels = [];
        scanForModels(modelsDir);
      }
      return allModels.find(m => m.id === modelId);
    }

    ensureModelIndex();
    // Looked up before any file changes, so ids mean what the client last saw
    const requestedPaths = new Map((Array.isArray(modelIds) ? modelIds : [])
      .map(id => [id, modelIndex.getMunchieJsonPath(id)]));

    // Pictures the old sidecars named; checked once, after everything is rewritten
    const replacedMedia = new Set();

    // Helper to regenerate from an absolute model file path and target jsonPath
    async function regenerateFromPaths(modelFilePath, jsonPath, idForModel) {
      try {
        if (!fs.existsSync(modelFilePath)) {
          return { error: 'Model file not found' };
        }

        const buffer = fs.readFileSync(modelFilePath);
        const hash = computeMD5(buffer);
        let newMetadata;
        if (modelFilePath.toLowerCase().endsWith('.3mf')) {
          newMetadata = await parse3MF(modelFilePath, idForModel, hash);
        } else if (modelFilePath.toLowerCase().endsWith('.stl')) {
          newMetadata = await parseSTL(modelFilePath, idForModel, hash);
        } else {
          return { error: 'Unsupported file type' };
        }

        const currentData = readSidecarForRewrite(jsonPath);

        // Preserve STL printSettings (user-managed) but let 3MF refresh them from parsed metadata
        // Keep the id the model already has: collections refer to it
        const stableId = currentData.id
          ? modelIndex.resolveId(jsonPath, currentData.id)
          : modelIndex.idForNewModel(idForModel, jsonPath);
        let mergedMetadata = { ...keepUserFields(newMetadata, currentData), id: stableId, hash };
        try {
          const lower = String(modelFilePath).toLowerCase();
          if (lower.endsWith('.stl')) {
            // If existing STL had printSettings, prefer those; otherwise keep newMetadata defaults
            const cd = currentData && currentData.printSettings && typeof currentData.printSettings === 'object' ? currentData.printSettings : undefined;
            const nd = newMetadata && newMetadata.printSettings && typeof newMetadata.printSettings === 'object' ? newMetadata.printSettings : {};
            const prefer = (a, b) => {
              const sa = typeof a === 'string' ? a : '';
              const sb = typeof b === 'string' ? b : '';
              return sa.trim() !== '' ? sa : (sb.trim() !== '' ? sb : '');
            };
            mergedMetadata.printSettings = {
              layerHeight: prefer(cd && cd.layerHeight, nd.layerHeight),
              infill: prefer(cd && cd.infill, nd.infill),
              nozzle: prefer(cd && cd.nozzle, nd.nozzle),
              printer: (() => {
                const cp = cd && cd.printer;
                const np = nd && nd.printer;
                return typeof cp === 'string' && cp.trim() !== ''
                  ? cp
                  : (typeof np === 'string' && np.trim() !== '' ? np : undefined);
              })()
            };
          } else if (lower.endsWith('.3mf')) {
            // For 3MF, ensure printSettings come from parsed data, ignoring any previous user-edits
            // Nothing to do; mergedMetadata already pulls from newMetadata which is parsed.
          }
        } catch (e) {
          // ignore preservation error
        }
        // Ensure created/lastModified timestamps for regenerated file
        try {
          const now = new Date().toISOString();
          if (!mergedMetadata.created) mergedMetadata.created = now;
          mergedMetadata.lastModified = now;
        } catch (e) {
          // ignore
        }

        // Rebuild imageOrder so descriptors point to correct indexes
        try {
          const parsed = Array.isArray(mergedMetadata.parsedImages) ? mergedMetadata.parsedImages : (Array.isArray(mergedMetadata.images) ? mergedMetadata.images : []);
          const userArr = Array.isArray(mergedMetadata.userDefined?.images) ? mergedMetadata.userDefined.images : [];
          const getUserImageData = (entry) => {
            if (!entry) return '';
            if (typeof entry === 'string') return entry;
            if (typeof entry === 'object' && typeof entry.data === 'string') return entry.data;
            return '';
          };

          const available = [];
          for (let i = 0; i < parsed.length; i++) available.push(`parsed:${i}`);
          for (let i = 0; i < userArr.length; i++) available.push(`user:${i}`);
          // The user's order first, then pictures it does not mention
          const chosen = Array.isArray(currentData.userDefined?.imageOrder) ? currentData.userDefined.imageOrder : [];
          // The file may yield other pictures than last time: choices follow the picture, not the position
          const follow = followPictures(currentData.parsedImages || currentData.images, parsed, getAbsoluteModelsPath());
          const rebuiltOrder = [...new Set([...chosen.map(follow).filter(d => available.includes(d)), ...available])];

          if (!mergedMetadata.userDefined || typeof mergedMetadata.userDefined !== 'object') mergedMetadata.userDefined = {};
          mergedMetadata.userDefined = { ...(mergedMetadata.userDefined || {}), imageOrder: rebuiltOrder };
          if (mergedMetadata.userDefined.thumbnail !== undefined) {
            const thumbnail = follow(mergedMetadata.userDefined.thumbnail);
            if (thumbnail === null) delete mergedMetadata.userDefined.thumbnail;
            else mergedMetadata.userDefined.thumbnail = thumbnail;
          }
        } catch (e) {
          console.warn('Failed to rebuild userDefined.imageOrder during regeneration:', e);
        }

        // Ensure target jsonPath is defined
        if (!jsonPath) {
          return { error: 'No target JSON path provided' };
        }

        // Ensure directory exists for jsonPath
        const dir = path.dirname(jsonPath);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

        // Write the regenerated file and post-process
        writeNewSidecar(jsonPath, mergedMetadata);
        const keptMedia = mediaStore.mediaReferences(mergedMetadata);
        for (const name of mediaStore.mediaReferences(currentData)) {
          if (!keptMedia.has(name)) replacedMedia.add(name);
        }
        await postProcessMunchieFile(jsonPath);
        modelIndex.refresh(jsonPath);

        return { success: true };
      } catch (error) {
        return { error: error && error.message ? error.message : String(error) };
      }
    }

    const yieldNow = makeYielder();

    // First, handle any requested modelIds (existing munchie-based regeneration)
    if (Array.isArray(modelIds) && modelIds.length > 0) {
      for (const modelId of modelIds) {
        await yieldNow();
        const indexedPath = requestedPaths.get(modelId);
        const model = indexedPath ? readModel(indexedPath) : findUnlisted(modelId);
        if (!model) {
          errors.push({ modelId, error: 'Model not found' });
          continue;
        }

        try {
          const modelFilePath = path.join(modelsDir, model.filePath);
          if (!fs.existsSync(modelFilePath)) {
            errors.push({ modelId, error: 'Model file not found' });
            continue;
          }

          const resObj = await regenerateFromPaths(modelFilePath, model.jsonPath, model.id);
          if (resObj && resObj.error) errors.push({ modelId, error: resObj.error }); else processed++;
        } catch (error) {
          console.error('Error regenerating munchie file for model:', modelId, error);
          errors.push({ modelId, error: error.message });
        }
      }
    }

    // Next, handle any provided filePaths (relative to models dir)
    if (Array.isArray(filePaths) && filePaths.length > 0) {
      for (const rawPath of filePaths) {
        await yieldNow();
        try {
          if (!rawPath || typeof rawPath !== 'string') { errors.push({ filePath: rawPath, error: 'Invalid path' }); continue; }
          let rel = rawPath.replace(/\\/g, '/').replace(/^\//, '');
          if (rel.includes('..')) { errors.push({ filePath: rawPath, error: 'Path traversal not allowed' }); continue; }

          const modelFilePath = resolveInside(modelsDir, path.join(modelsDir, rel));
          if (!modelFilePath) { errors.push({ filePath: rawPath, error: 'Path traversal not allowed' }); continue; }

          if (!fs.existsSync(modelFilePath)) { errors.push({ filePath: rawPath, error: 'Model file not found' }); continue; }

          // Compute expected JSON path
          let jsonRel;
          if (rel.toLowerCase().endsWith('.3mf')) jsonRel = rel.replace(/\.3mf$/i, '-munchie.json');
          else if (rel.toLowerCase().endsWith('.stl')) jsonRel = rel.replace(/\.stl$/i, '-stl-munchie.json');
          else { errors.push({ filePath: rawPath, error: 'Unsupported file type' }); continue; }

          const jsonPath = resolveInside(modelsDir, path.join(modelsDir, jsonRel));
          if (!jsonPath) { errors.push({ filePath: rawPath, error: 'Path traversal not allowed' }); continue; }
          // Derive a sensible id from filename if none exists
          const derivedId = path.basename(rel).replace(/\.3mf$/i, '').replace(/\.stl$/i, '');

          const resObj = await regenerateFromPaths(modelFilePath, jsonPath, derivedId);
          if (resObj && resObj.error) errors.push({ filePath: rawPath, error: resObj.error }); else processed++;
        } catch (error) {
          errors.push({ filePath: rawPath, error: error && error.message ? error.message : String(error) });
        }
      }
    }

    await removeUnusedMedia(replacedMedia);

    res.json({ success: errors.length === 0, processed, errors, message: `Regenerated ${processed} munchie files${errors.length > 0 ? ` with ${errors.length} errors` : ''}` });
  } catch (error) {
    console.error('Munchie file regeneration error:', error);
    res.status(500).json({ success: false, message: 'Failed to regenerate munchie files.', error: error.message });
  }
});

// API endpoint to upload .3mf / .stl files and generate their munchie.json files
app.post('/api/upload-models', notWhileRewriting, upload.array('files'), async (req, res) => {
  try {
    const files = req.files || [];
    if (!Array.isArray(files) || files.length === 0) return res.status(400).json({ success: false, error: 'No files uploaded' });

    const modelsDir = getAbsoluteModelsPath();
    const uploadsDir = path.join(modelsDir, 'uploads');
    if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true });

    const { parse3MF, parseSTL, computeMD5 } = require('./dist-backend/utils/threeMFToJson');
    ensureModelIndex();

  const saved = [];
  const processed = [];
  const errors = [];

    // Parse optional destinations JSON (array aligned with files order)
    let destinations = null;
    try {
      if (req.body && req.body.destinations) {
        destinations = JSON.parse(req.body.destinations);
        if (!Array.isArray(destinations)) destinations = null;
      }
    } catch (e) {
      destinations = null;
    }

    for (let fileIndex = 0; fileIndex < files.length; fileIndex++) {
      const f = files[fileIndex];
      try {
        // multer memoryStorage provides buffer
        const buffer = f.buffer;
        const original = (f.originalname || 'upload').replace(/\\/g, '/');
        // sanitize filename
        let base = path.basename(original).replace(/[^a-zA-Z0-9_.\- ]/g, '_');
        
        // Check for G-code archives FIRST before general .3mf check (order matters!)
        const lowerBase = base.toLowerCase();
        if (lowerBase.endsWith('.gcode.3mf') || lowerBase.endsWith('.3mf.gcode')) {
          errors.push({ file: original, error: 'G-code archives (.gcode.3mf) should be uploaded via the G-code analysis dialog, not the model upload dialog' });
          continue;
        }
        
        // Now check for valid extensions
        if (!/\.3mf$/i.test(base) && !/\.stl$/i.test(base)) {
          errors.push({ file: original, error: 'Unsupported file extension' });
          continue;
        }
        // Determine destination folder (if provided) relative to models dir
        let destFolder = 'uploads';
        if (destinations && Array.isArray(destinations) && typeof destinations[fileIndex] === 'string' && destinations[fileIndex].trim() !== '') {
          // normalize and prevent traversal
          let candidate = destinations[fileIndex].replace(/\\/g, '/').replace(/^\/*/, '');
          if (candidate.includes('..')) candidate = 'uploads';
          destFolder = candidate || 'uploads';
        }

        const destDir = resolveInside(modelsDir, path.join(modelsDir, destFolder), { allowRoot: true });
        if (!destDir) {
          errors.push({ file: original, error: 'Access denied: destination is outside the models folder' });
          continue;
        }
        if (!fs.existsSync(destDir)) fs.mkdirSync(destDir, { recursive: true });

        let targetPath = path.join(destDir, base);
        // avoid collisions by appending timestamp when necessary. A sidecar
        // left by a removed model file is taken over, unless it is damaged.
        let leftover = {};
        let taken = fs.existsSync(targetPath) || sidecarOwnerExists(targetPath);
        if (!taken) {
          try {
            leftover = readSidecarForRewrite(sidecarPathFor(targetPath));
          } catch (e) {
            if (e.code !== 'DAMAGED_SIDECAR') throw e;
            taken = true;
          }
        }
        if (taken) {
          const name = base.replace(/(\.[^.]+)$/, '');
          const ext = path.extname(base);
          const ts = Date.now();
          base = `${name}-${ts}${ext}`;
          targetPath = path.join(destDir, base);
        }

        // Write uploaded file atomically: write to tmp then rename. Protect
        // against a race where another process creates the same filename
        // between our exists-check and the rename. If the target exists at
        // rename-time, pick a new unique name and rename there instead.
        const tmpUploadPath = targetPath + '.tmp';
        fs.writeFileSync(tmpUploadPath, buffer);

        // If targetPath was created between our earlier exists check and now,
        // avoid overwriting: choose a new name with a timestamp/random suffix.
        if (fs.existsSync(targetPath)) {
          leftover = {};
          const name = base.replace(/(\.[^.]+)$/, '');
          const ext = path.extname(base);
          const ts = Date.now();
          const rnd = Math.floor(Math.random() * 10000);
          base = `${name}-${ts}-${rnd}${ext}`;
          targetPath = path.join(destDir, base);
        }
        fs.renameSync(tmpUploadPath, targetPath);
        saved.push(path.relative(modelsDir, targetPath).replace(/\\/g, '/'));

        // Now generate munchie.json for the saved file (reuse regeneration logic)
        try {
          const modelFilePath = targetPath;
          const rel = path.relative(modelsDir, modelFilePath).replace(/\\/g, '/');
          let jsonRel;
          if (rel.toLowerCase().endsWith('.3mf')) jsonRel = rel.replace(/\.3mf$/i, '-munchie.json');
          else if (rel.toLowerCase().endsWith('.stl')) jsonRel = rel.replace(/\.stl$/i, '-stl-munchie.json');
          else {
            errors.push({ file: rel, error: 'Unsupported file type for processing' });
            continue;
          }

          const jsonPath = path.join(modelsDir, jsonRel);
          // The file name, unless a model elsewhere already uses it as its id
          const derivedId = leftover.id
            ? modelIndex.resolveId(jsonPath, leftover.id)
            : modelIndex.idForNewModel(path.basename(rel).replace(/\.3mf$/i, '').replace(/\.stl$/i, ''), jsonPath);

          const fileBuf = fs.readFileSync(modelFilePath);
          const hash = computeMD5(fileBuf);
          let newMetadata;
          if (modelFilePath.toLowerCase().endsWith('.3mf')) {
            newMetadata = await parse3MF(modelFilePath, derivedId, hash);
          } else {
            newMetadata = await parseSTL(modelFilePath, derivedId, hash);
          }

          const mergedMetadata = {
            ...(Object.keys(leftover).length ? keepUserFields(newMetadata, leftover) : newMetadata),
            id: derivedId,
            hash
          };
          // Ensure created/lastModified timestamps for newly uploaded file
          try {
            const now = new Date().toISOString();
            if (!mergedMetadata.created) mergedMetadata.created = now;
            mergedMetadata.lastModified = now;
          } catch (e) { /* ignore */ }

          // Rebuild imageOrder similar to regeneration logic
          try {
            const parsed = Array.isArray(mergedMetadata.parsedImages) ? mergedMetadata.parsedImages : (Array.isArray(mergedMetadata.images) ? mergedMetadata.images : []);
            const userArr = Array.isArray(mergedMetadata.userDefined?.images) ? mergedMetadata.userDefined.images : [];
            const rebuiltOrder = [];
            for (let i = 0; i < parsed.length; i++) rebuiltOrder.push(`parsed:${i}`);
            for (let i = 0; i < userArr.length; i++) rebuiltOrder.push(`user:${i}`);
            if (!mergedMetadata.userDefined || typeof mergedMetadata.userDefined !== 'object') mergedMetadata.userDefined = {};
            mergedMetadata.userDefined = { ...(mergedMetadata.userDefined || {}), imageOrder: rebuiltOrder };
          } catch (e) {
            console.warn('Failed to rebuild userDefined.imageOrder during upload processing:', e);
          }

          // Ensure directory exists for jsonPath
          const jdir = path.dirname(jsonPath);
          if (!fs.existsSync(jdir)) fs.mkdirSync(jdir, { recursive: true });
          writeNewSidecar(jsonPath, mergedMetadata);
          await postProcessMunchieFile(jsonPath);
          // Visible to the id check for the next file in this batch
          modelIndex.refresh(jsonPath);
          processed.push(jsonRel);
        } catch (e) {
          errors.push({ file: base, error: e && e.message ? e.message : String(e) });
        }
      } catch (e) {
        errors.push({ file: f.originalname || 'unknown', error: e && e.message ? e.message : String(e) });
      }
    }

    // Also covers a file that was saved but could not be processed
    for (const rel of saved) {
      modelIndex.refresh(path.join(modelsDir, rel.replace(/\.3mf$/i, '-munchie.json').replace(/\.stl$/i, '-stl-munchie.json')));
    }

    res.json({ success: errors.length === 0, saved, processed, errors });
  } catch (e) {
    console.error('Upload processing error:', e);
    res.status(500).json({ success: false, error: e && e.message ? e.message : String(e) });
  }
});

// API endpoint to parse G-code files and extract metadata
app.post('/api/parse-gcode', upload.single('file'), async (req, res) => {
  try {
    const { modelFilePath, modelFileUrl, storageMode, overwrite, gcodeFilePath } = req.body;
    
    if (!modelFilePath || typeof modelFilePath !== 'string') {
      return res.status(400).json({ success: false, error: 'modelFilePath is required' });
    }
    if ([modelFilePath, modelFileUrl, gcodeFilePath].some(isOversizedPath)) return pathTooLong(res);
    
    if (!storageMode || !['parse-only', 'save-and-link'].includes(storageMode)) {
      return res.status(400).json({ success: false, error: 'storageMode must be "parse-only" or "save-and-link"' });
    }
    
    const modelsDir = getAbsoluteModelsPath();
    const { parseGcode, extractGcodeFrom3MF } = require('./dist-backend/utils/gcodeParser');
    
    let gcodeContent = '';
    let targetGcodePath = null;
    const warnings = [];
    
    // Case 1: Re-analyzing existing G-code file
    if (gcodeFilePath && typeof gcodeFilePath === 'string') {
      // Path traversal validation: reject paths containing '..'
      if (gcodeFilePath.includes('..')) {
        return res.status(403).json({ success: false, error: 'Access denied: invalid G-code file path' });
      }
      
      // Reject absolute paths (only relative paths within models directory are allowed)
      if (path.isAbsolute(gcodeFilePath)) {
        return res.status(403).json({ success: false, error: 'Access denied: absolute paths not allowed' });
      }
      
      // Reject UNC paths (starting with //)
      if (gcodeFilePath.startsWith('//') || gcodeFilePath.startsWith('\\\\')) {
        return res.status(403).json({ success: false, error: 'Access denied: UNC paths not allowed' });
      }
      
      // Reject Windows drive paths (e.g., C:/ or C:\)
      if (/^[a-zA-Z]:[/\\]/.test(gcodeFilePath)) {
        return res.status(403).json({ success: false, error: 'Access denied: absolute paths not allowed' });
      }
      
      // Resolve path relative to modelsDir and validate it stays within
      const absGcodePath = resolveInside(modelsDir, gcodeFilePath);
      if (!absGcodePath) {
        return res.status(403).json({ success: false, error: 'Access denied: path outside models directory' });
      }
      
      if (!fs.existsSync(absGcodePath)) {
        return res.status(404).json({ success: false, error: 'G-code file not found' });
      }
      
      gcodeContent = fs.readFileSync(absGcodePath, 'utf8');
      targetGcodePath = gcodeFilePath;
    }
    // Case 2: New file upload
    else if (req.file && req.file.buffer) {
      const buffer = req.file.buffer;
      const originalName = req.file.originalname || 'upload.gcode';
      
      // Check if it's a .gcode.3mf file (must check this before generic .3mf check)
      if (originalName.toLowerCase().endsWith('.gcode.3mf') || originalName.toLowerCase().endsWith('.3mf.gcode')) {
        try {
          // Extract G-code for parsing, but keep the original buffer for saving
          gcodeContent = extractGcodeFrom3MF(buffer);
        } catch (error) {
          return res.status(400).json({ 
            success: false, 
            error: `Failed to extract G-code from 3MF: ${error.message}` 
          });
        }
      } else {
        gcodeContent = buffer.toString('utf8');
      }
      
      // If save-and-link mode, determine target path and check for existing file
      if (storageMode === 'save-and-link') {
        // Use modelFileUrl (the actual .3mf/.stl path) if provided, otherwise fall back to modelFilePath
        const modelPathForGcode = modelFileUrl || modelFilePath;
        serverDebug('[G-code Save] modelFileUrl:', modelFileUrl);
        serverDebug('[G-code Save] modelFilePath:', modelFilePath);
        serverDebug('[G-code Save] Using path:', modelPathForGcode);
        
        // Normalize the path: remove leading /models/ or models/ prefix
        let normalizedPath = modelPathForGcode.replace(/^\/models\//, '').replace(/^models\//, '');
        serverDebug('[G-code Save] Normalized path:', normalizedPath);
        
        // Path traversal validation for modelPathForGcode
        if (normalizedPath.includes('..')) {
          return res.status(403).json({ success: false, error: 'Access denied: invalid model file path' });
        }
        if (/^[a-zA-Z]:[/\\]/.test(normalizedPath) || normalizedPath.startsWith('//') || normalizedPath.startsWith('\\\\')) {
          return res.status(403).json({ success: false, error: 'Access denied: absolute paths not allowed' });
        }
        
        // A model file strictly inside modelsDir: the G-code goes beside it, so
        // the folder itself would put the file next to the library, not in it
        const absModelPath = resolveInside(modelsDir, normalizedPath);
        serverDebug('[G-code Save] Absolute model path:', absModelPath);
        if (!absModelPath) {
          return res.status(403).json({ success: false, error: 'Access denied: path outside models directory' });
        }
        
        const modelDir = path.dirname(absModelPath);
        const modelBasename = path.basename(absModelPath, path.extname(absModelPath));
        
        // Determine the G-code file extension based on uploaded filename
        // If user uploaded .gcode.3mf, preserve that; otherwise use .gcode
        const uploadedName = originalName.toLowerCase();
        const gcodeExtension = uploadedName.endsWith('.gcode.3mf') || uploadedName.endsWith('.3mf.gcode') 
          ? '.gcode.3mf' 
          : '.gcode';
        
        // It is written in place, so it must not be a link: that would write
        // whatever the link leads to
        targetGcodePath = resolveInside(modelsDir, path.join(modelDir, `${modelBasename}${gcodeExtension}`));
        if (!targetGcodePath || isLink(targetGcodePath)) {
          return res.status(403).json({ success: false, error: 'Access denied: the G-code file is a link or is outside the models folder' });
        }
        serverDebug('[G-code Save] Target G-code path:', targetGcodePath);
        
        // Check if file exists and overwrite not explicitly approved
        if (fs.existsSync(targetGcodePath) && overwrite !== 'true' && overwrite !== true) {
          serverDebug('[G-code Save] File exists, prompting for overwrite');
          return res.json({ 
            success: false, 
            fileExists: true,
            existingPath: path.relative(modelsDir, targetGcodePath).replace(/\\/g, '/')
          });
        }
        
        // Save the G-code file
        serverDebug('[G-code Save] Writing file to:', targetGcodePath);
        
        // Ensure the directory exists
        const targetDir = path.dirname(targetGcodePath);
        if (!fs.existsSync(targetDir)) {
          serverDebug('[G-code Save] Creating directory:', targetDir);
          fs.mkdirSync(targetDir, { recursive: true });
        }
        
        // Write the file: use original buffer for .gcode.3mf, or gcodeContent for plain .gcode
        // uploadedName already declared above when determining gcodeExtension
        if ((uploadedName.endsWith('.gcode.3mf') || uploadedName.endsWith('.3mf.gcode')) && buffer) {
          // Preserve the original .gcode.3mf archive as binary
          fs.writeFileSync(targetGcodePath, buffer);
          serverDebug('[G-code Save] Saved original .gcode.3mf archive');
        } else {
          // Save plain text G-code
          fs.writeFileSync(targetGcodePath, gcodeContent, 'utf8');
          serverDebug('[G-code Save] Saved plain text G-code');
        }
        serverDebug('[G-code Save] File written successfully');
        targetGcodePath = path.relative(modelsDir, targetGcodePath).replace(/\\/g, '/');
        serverDebug('[G-code Save] Saved successfully, relative path:', targetGcodePath);
      }
    } else {
      return res.status(400).json({ success: false, error: 'No file uploaded or gcodeFilePath provided' });
    }
    
    // Parse the G-code content
    let gcodeData;
    try {
      gcodeData = parseGcode(gcodeContent);
    } catch (error) {
      return res.status(400).json({ 
        success: false, 
        error: `Failed to parse G-code: ${error.message}` 
      });
    }
    
    // Add gcodeFilePath to the result if we saved it
    if (targetGcodePath) {
      gcodeData.gcodeFilePath = targetGcodePath;
    }
    
    res.json({ 
      success: true, 
      gcodeData,
      fileExists: false,
      warnings
    });
    
  } catch (error) {
    console.error('G-code parsing error:', error);
    res.status(500).json({ 
      success: false, 
      error: error && error.message ? error.message : String(error) 
    });
  }
});

// API endpoint to list model folders (for upload destination selection)
app.get('/api/model-folders', (req, res) => {
  try {
    const modelsDir = getAbsoluteModelsPath();
    const folders = [];

    function walk(dir, rel = '') {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isDirectory()) {
          const subRel = rel ? (rel + '/' + entry.name) : entry.name;
          folders.push(subRel);
          try { walk(path.join(dir, entry.name), subRel); } catch (e) { /* ignore */ }
        }
      }
    }

    // include root 'uploads' by default
    folders.push('uploads');
    if (fs.existsSync(modelsDir)) {
      walk(modelsDir);
    }
    // Deduplicate and sort
    const uniq = Array.from(new Set(folders)).sort();
    res.json({ success: true, folders: uniq });
  } catch (e) {
    console.error('Failed to list model folders:', e);
    res.status(500).json({ success: false, error: e && e.message ? e.message : String(e) });
  }
});

// API endpoint to create a new folder under the models directory
app.post('/api/create-model-folder', express.json(), (req, res) => {
  try {
    const { folder } = req.body || {};
    if (!folder || typeof folder !== 'string' || folder.trim() === '') return res.status(400).json({ success: false, error: 'No folder provided' });
    if (isOversizedPath(folder)) return pathTooLong(res);
    // sanitize and validate: ensure folder is within modelsDir
    const modelsDir = getAbsoluteModelsPath();
    // Remove leading/trailing whitespace and slashes
    // (split rather than a trailing-slash regex, which backtracks on long input)
    const candidate = folder.trim().replace(/\\/g, '/').split('/').filter(Boolean).join('/');
    const target = resolveInside(modelsDir, candidate, { allowRoot: true });
    if (!target) {
      return res.status(400).json({ success: false, error: 'Invalid folder path' });
    }
    if (fs.existsSync(target)) return res.json({ success: true, created: false, path: path.relative(modelsDir, target).replace(/\\/g, '/') });
    fs.mkdirSync(target, { recursive: true });
    res.json({ success: true, created: true, path: path.relative(modelsDir, target).replace(/\\/g, '/') });
  } catch (e) {
    console.error('Failed to create model folder:', e);
    res.status(500).json({ success: false, error: e && e.message ? e.message : String(e) });
  }
});

// --- API: Get all -munchie.json files and their hashes ---
app.get('/api/munchie-files', (req, res) => {
  const modelsDir = getAbsoluteModelsPath();
  try { console.log('[debug] /api/munchie-files scanning modelsDir=', modelsDir); } catch (e) {}
  let result = [];
  
  function scanDirectory(dir) {
    try {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          scanDirectory(fullPath);
        } else if (entry.name.toLowerCase().endsWith('-munchie.json')) {
          try {
            const data = fs.readFileSync(fullPath, 'utf8');
            const json = JSON.parse(data);
            // Get path relative to models directory for the URL
            const relativePath = path.relative(modelsDir, fullPath);
            const item = {
              fileName: entry.name,
              hash: json.hash,
              modelUrl: '/models/' + relativePath.replace(/\\/g, '/')
            };
            try { console.log('[debug] /api/munchie-files item', { fileName: item.fileName, hash: item.hash, modelUrl: item.modelUrl }); } catch (e) {}
            result.push(item);
          } catch (e) {
            // skip unreadable or invalid files
            console.error('Error reading file %s:', fullPath, e);
          }
        }
      }
    } catch (e) {
      console.error('Error scanning directory %s:', dir, e);
    }
  }

  try {
    scanDirectory(modelsDir);
    try { console.log('[debug] /api/munchie-files found', Array.isArray(result) ? result.length : 0, 'items'); } catch (e) {}
    res.json(result);
  } catch (e) {
    res.status(500).json({ error: 'Failed to read models directory' });
  }
});

// --- API: Hash check for all .3mf files and their -munchie.json ---
app.post('/api/hash-check', async (req, res) => {
  try {
    const { fileType = "3mf" } = req.body; // "3mf" or "stl" only
    const modelsDir = getAbsoluteModelsPath();
    try { console.log('[debug] /api/hash-check fileType=', fileType, 'modelsDir=', modelsDir); } catch (e) {}
    const { computeMD5 } = require('./dist-backend/utils/threeMFToJson');
    let result = [];
    let seenHashes = new Set();
    let hashToFiles = {};
    let errors = [];
    let modelMap = {};

    // Recursively scan directories
    function scanDirectory(dir) {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          scanDirectory(fullPath);
        } else {
          const relativePath = path.relative(modelsDir, fullPath);
          
          if (fileType === "3mf") {
            // Only process 3MF files and their JSON companions
            const lowerPath = relativePath.toLowerCase();
            // Skip G-code archives (.gcode.3mf and .3mf.gcode)
            if ((lowerPath.endsWith('.gcode.3mf') || lowerPath.endsWith('.3mf.gcode'))) {
              continue;
            }
            if (lowerPath.endsWith('.3mf')) {
              const base = relativePath.replace(/\.3mf$/i, '');
              modelMap[base] = modelMap[base] || {};
              modelMap[base].threeMF = relativePath;
            } else if (lowerPath.endsWith('-munchie.json')) {
              const base = relativePath.replace(/-munchie\.json$/i, '');
              modelMap[base] = modelMap[base] || {};
              modelMap[base].json = relativePath;
            }
          } else if (fileType === "stl") {
            // Only process STL files and their JSON companions
            if (relativePath.toLowerCase().endsWith('.stl')) {
              const base = relativePath.replace(/\.stl$/i, '');
              modelMap[base] = modelMap[base] || {};
              modelMap[base].stl = relativePath;
            } else if (relativePath.toLowerCase().endsWith('-stl-munchie.json')) {
              const base = relativePath.replace(/-stl-munchie\.json$/i, '');
              modelMap[base] = modelMap[base] || {};
              modelMap[base].json = relativePath;
            }
          }
        }
      }
    }

  // Start recursive scan
  scanDirectory(modelsDir);

    // Clean up the modelMap to only include entries that have the expected file type
    const cleanedModelMap = {};
    for (const base in modelMap) {
      const entry = modelMap[base];
      if (fileType === "3mf" && entry.threeMF) {
        // Only include 3MF entries when in 3MF mode
        cleanedModelMap[base] = entry;
      } else if (fileType === "stl" && entry.stl) {
        // Only include STL entries when in STL mode
        cleanedModelMap[base] = entry;
      }
    }

    // Process all found models
    try { console.log('[debug] /api/hash-check base entries count=', Object.keys(cleanedModelMap).length); } catch (e) {}
    const yieldNow = makeYielder();
    for (const base in cleanedModelMap) {
      await yieldNow();
      const entry = cleanedModelMap[base];
      const threeMFPath = entry.threeMF ? path.join(modelsDir, entry.threeMF) : null;
      const stlPath = entry.stl ? path.join(modelsDir, entry.stl) : null;
      const jsonPath = entry.json ? path.join(modelsDir, entry.json) : null;
      const modelPath = threeMFPath || stlPath; // Prefer 3MF, but use STL if no 3MF
      let status = 'ok';
      let details = '';
      let hash = null;
      let storedHash = null;

      try {
        if (!modelPath || !fs.existsSync(modelPath)) {
          status = 'missing';
          details = 'Model file not found';
        } else {
          const buffer = fs.readFileSync(modelPath);
          try {
            hash = computeMD5(buffer);
          } catch (e) {
            hash = null;
            status = 'error';
            details = 'Failed to compute hash: ' + (e && e.message ? e.message : String(e));
          }

          // Try reading stored hash from munchie JSON if present
          if (jsonPath && fs.existsSync(jsonPath)) {
            try {
              const raw = fs.readFileSync(jsonPath, 'utf8');
              if (raw && raw.trim().length > 0) {
                const parsed = JSON.parse(raw);
                // Common stored hash field names: hash, md5, fileHash
                storedHash = parsed && (parsed.hash || parsed.md5 || parsed.fileHash || null);
              }
            } catch (e) {
              // ignore parse errors, but record details
              if (!details) details = 'Failed to read munchie JSON: ' + (e && e.message ? e.message : String(e));
            }
          } else {
            // munchie JSON is missing for this model
            if (!details) {
              details = 'Munchie JSON file missing';
            }
            if (status === 'ok') {
              status = 'missing_munchie';
            }
          }

          // Compare hashes if both present
          if (hash && storedHash && hash !== storedHash) {
            status = 'changed';
            details = details ? details + '; hash mismatch' : 'Hash mismatch: file changed since last recorded';
          }
        }
      } catch (e) {
        status = 'error';
        details = e && e.message ? e.message : String(e);
      }

      // Store hash for duplicate checking (but don't change status for duplicates)
      if (hash) {
        if (hashToFiles[hash]) {
          hashToFiles[hash].push(base);
        } else {
          hashToFiles[hash] = [base];
        }
      }

      result.push({
        baseName: base,
        threeMF: entry.threeMF || null,
        stl: entry.stl || null,
        json: entry.json || null,
        hash,
        storedHash,
        status,
        details
      });
    }

    // Add info about which files share duplicate hashes
    result.forEach(r => {
      if (r.hash && hashToFiles[r.hash] && hashToFiles[r.hash].length > 1) {
        r.duplicates = hashToFiles[r.hash].filter(b => b !== r.baseName);
      }
    });

    res.json({ success: true, results: result });
  } catch (e) {
    console.error('Hash check error:', e);
    res.status(500).json({ success: false, error: e.message });
  }
});

// API endpoint to load a model from a munchie.json file
app.get('/api/load-model', async (req, res) => {
  try {
    const { filePath, id } = req.query;
    if (isOversizedPath(filePath)) return pathTooLong(res);
    const modelsDir = path.resolve(getModelsDirectory());

    // Fast path: use the in-memory index for id-based lookups
    if (id && typeof id === 'string' && id.trim().length > 0) {
      ensureModelIndex();
      const jsonPath = modelIndex.getMunchieJsonPath(id);
      if (jsonPath) {
        try {
          const content = fs.readFileSync(jsonPath, 'utf8');
          const parsed = JSON.parse(content);
          // Ensure filePath/modelUrl are set (index knows them)
          const indexed = modelIndex.get(id);
          if (indexed) {
            parsed.id = indexed.id;
            parsed.filePath = indexed.filePath;
            parsed.modelUrl = indexed.modelUrl;
          }
          return res.json(imageExtractor.translateV2ToUrls(parsed));
        } catch (e) {
          console.error('[load-model] Error reading indexed path, falling through:', e.message);
        }
      }
      // Not in index — fallback to filesystem walk (handles tests and out-of-sync index)
      function findById(dir) {
        let entries;
        try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return null; }
        for (const entry of entries) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            const r = findById(full);
            if (r) return r;
          } else if (entry.name.endsWith('-munchie.json') || entry.name.endsWith('-stl-munchie.json')) {
            try {
              const raw = fs.readFileSync(full, 'utf8');
              if (!raw || raw.trim().length === 0) continue;
              const parsed = JSON.parse(raw);
              if (parsed && parsed.id === id) return full;
            } catch (e) { /* ignore */ }
          }
        }
        return null;
      }
      const found = findById(modelsDir);
      if (found) {
        const content = fs.readFileSync(found, 'utf8');
        return res.json(imageExtractor.translateV2ToUrls(JSON.parse(content)));
      }
      return res.status(404).json({ success: false, error: 'Model not found for id' });
    }

    console.log('Load model request for filePath:', filePath, 'id:', id);

    if (!filePath || typeof filePath !== 'string') {
      return res.status(400).json({ success: false, error: 'Missing file path' });
    }

    // If filePath is absolute, resolve it directly. If relative, treat it as relative to the models directory
    let fullPath;
    if (path.isAbsolute(filePath)) {
      fullPath = path.resolve(filePath);
    } else {
      // Normalize incoming slashes and strip leading slash if present
      let rel = filePath.replace(/\\/g, '/').replace(/^\//, '');
      // Prevent traversal attempts
      // Only a ".." folder climbs out; "Vase..final" is an ordinary name
      if (rel.split('/').includes('..')) return res.status(400).json({ success: false, error: 'Invalid relative path' });
      fullPath = path.join(modelsDir, rel);
    }
    safeLog('Resolved path for /api/load-model', { resolved: fullPath });

    // Ensure the path is within the models directory for security
    fullPath = resolveInside(modelsDir, fullPath);
    if (!fullPath) {
      return res.status(403).json({ success: false, error: 'Access denied' });
    }

    // Check if file exists
    if (!fs.existsSync(fullPath)) {
      console.log('File not found:', fullPath);
      return res.status(404).json({ success: false, error: 'File not found' });
    }

    // Validate that we're only loading JSON files
    if (!fullPath.toLowerCase().endsWith('.json')) {
      console.log('Attempt to load non-JSON file as model data:', fullPath);
      return res.status(400).json({ success: false, error: 'Only JSON files can be loaded as model data' });
    }

    // Read the file content first to check if it's valid
    const fileContent = fs.readFileSync(fullPath, 'utf8');
    if (fileContent.trim().length === 0) {
      console.log('Empty file detected:', fullPath);
      return res.status(400).json({ success: false, error: 'Empty file' });
    }

    // Read and parse the JSON file
    const modelData = JSON.parse(fileContent);
    if (modelData && modelData.id) modelData.id = modelIndex.resolveId(fullPath, modelData.id);
    res.json(imageExtractor.translateV2ToUrls(modelData));
  } catch (error) {
    console.error('Error loading model:', error);
    res.status(500).json({ success: false, error: 'Failed to load model data' });
  }
});

app.post('/api/delete-models', notWhileRewriting, async (req, res) => {
  const { files } = req.body; // array of file paths relative to models dir
  if (!Array.isArray(files)) {
    return res.status(400).json({ success: false, error: 'No files provided' });
  }
  const modelsDir = getAbsoluteModelsPath();
  let deleted = [];
  let errors = [];
  const removedMedia = new Set();
  ensureModelIndex();
  // Sidecar -> listed id (or null) for everything these files belong to, taken up front
  const affected = new Map();
  // Only files inside the models folder take part, here and in the index below
  const requested = files.map(file => [file, resolveInside(modelsDir, file)]);
  for (const [, filePath] of requested) {
    if (!filePath) continue;
    const jsonPath = filePath
      .replace(/\.3mf$/i, '-munchie.json')
      .replace(/\.stl$/i, '-stl-munchie.json');
    affected.set(jsonPath, modelIndex.getIdForPath(jsonPath));
  }
  requested.forEach(([file, filePath]) => {
    if (!filePath) {
      errors.push({ file, error: 'Access denied' });
      return;
    }
    try {
      if (fs.existsSync(filePath)) {
        if (filePath.endsWith('-munchie.json')) mediaOf(filePath).forEach(name => removedMedia.add(name));
        fs.unlinkSync(filePath);
        deleted.push(file);
      }
    } catch (err) {
      errors.push({ file, error: err.message });
    }
  });
  let collectionsWarning = null;
  if (deleted.length > 0) {
    const gone = [];
    for (const [jsonPath, id] of affected) {
      if (modelIndex.refresh(jsonPath) === null && id) gone.push(id);
    }
    collectionsWarning = pruneModelsFromCollections(gone);
    await removeUnusedMedia(removedMedia);
  }
  res.json({ success: errors.length === 0, deleted, errors, ...(collectionsWarning ? { collectionsWarning } : {}) });
});

// API endpoint to verify a related file path (used by frontend Verify button)
app.post('/api/verify-file', (req, res) => {
  try {
    const { path: incomingPath } = req.body || {};
    if (!incomingPath || typeof incomingPath !== 'string') {
      return res.status(400).json({ success: false, error: 'Path required' });
    }
    if (isOversizedPath(incomingPath)) return pathTooLong(res);

    // Basic normalization similar to other server helpers
    let s = incomingPath.trim();
    if (s === '') return res.status(400).json({ success: false, error: 'Empty path' });
    // Strip quotes
    if (/^['"].*['"]$/.test(s)) s = s.replace(/^['"]|['"]$/g, '').trim();
    // Reject traversal
    if (s.includes('..')) return res.status(400).json({ success: false, error: 'Path traversal not allowed' });
    // Normalize slashes
    s = s.replace(/\\/g, '/');
    // Reject UNC
    if (s.startsWith('//')) return res.status(400).json({ success: false, error: 'UNC paths not allowed' });
    // Reject Windows drive-letter absolutes
    if (/^[a-zA-Z]:\//.test(s) || /^[a-zA-Z]:\\/.test(incomingPath)) return res.status(400).json({ success: false, error: 'Absolute Windows paths not allowed' });
    // Strip leading slash to make relative
    if (s.startsWith('/')) s = s.substring(1);

    const modelsDir = getAbsoluteModelsPath();
    // Ensure the path is within models dir
    const resolved = resolveInside(modelsDir, path.join(modelsDir, s), { allowRoot: true });
    if (!resolved) {
      return res.status(403).json({ success: false, error: 'Access denied' });
    }

    if (!fs.existsSync(resolved)) {
      return res.json({ success: true, exists: false, path: s });
    }

    const stat = fs.statSync(resolved);
    return res.json({ success: true, exists: true, isFile: stat.isFile(), isDirectory: stat.isDirectory(), size: stat.size, path: s });
  } catch (err) {
    console.error('verify-file error:', err);
    return res.status(500).json({ success: false, error: 'Server error' });
  }
});

// API endpoint to validate a specific 3MF file
app.get('/api/validate-3mf', async (req, res) => {
  const { file } = req.query;
  
  if (!file) {
    return res.status(400).json({ error: 'File path required' });
  }
  if (isOversizedPath(file)) return pathTooLong(res);

  try {
    const { parse3MF } = require('./dist-backend/utils/threeMFToJson');
    const modelsDir = getAbsoluteModelsPath();
    const normalizedFile = file.replace(/\\/g, '/').replace(/^\/+/, '');
    // Containment check: reject paths that escape the models directory
    const filePath = resolveInside(modelsDir, normalizedFile);
    if (!filePath) {
      return res.status(403).json({ error: 'Access denied' });
    }

    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ error: 'File not found' });
    }

    // Try to parse the 3MF file
    const metadata = await parse3MF(filePath, 0);
    
    res.json({ 
      valid: true, 
      file: file,
      size: fs.statSync(filePath).size,
      metadata: {
        name: metadata.name,
        thumbnail: metadata.thumbnail ? 'present' : 'missing',
        fileSize: metadata.fileSize
      }
    });
  } catch (error) {
    console.error('3MF validation error:', error.message);
    res.json({ 
      valid: false, 
      file: file,
      error: error.message,
      suggestion: error.message.includes('rels') || error.message.includes('relationship') 
        ? 'This 3MF file appears to be missing relationship files. Try re-exporting from your 3D software.'
        : 'This 3MF file may be corrupted or in an unsupported format.'
    });
  }
});

// Helper function to get all models
async function getAllModels(modelsDirectory) {
  const absolutePath = modelsDirectory;
  let models = [];
  
  // Function to recursively scan directories
  function scanForModels(directory) {
    const entries = fs.readdirSync(directory, { withFileTypes: true });
    
    for (const entry of entries) {
      const fullPath = path.join(directory, entry.name);
      
      if (entry.isDirectory()) {
        // Recursively scan subdirectories
        scanForModels(fullPath);
      } else if (entry.name.endsWith('-munchie.json')) {
        // Load and parse each munchie file
        try {
          const fileContent = fs.readFileSync(fullPath, 'utf8');
          const model = JSON.parse(fileContent);
          // Add relative path information for proper URL construction
          const relativePath = path.relative(absolutePath, fullPath);
          model.modelUrl = '/models/' + relativePath.replace(/\\/g, '/').replace('-munchie.json', '.3mf');
          
          // Set the filePath property for deletion purposes
          model.filePath = relativePath.replace('-munchie.json', '.3mf');
          
          models.push(model);
        } catch (error) {
          console.error('Error reading model file %s:', fullPath, error);
        }
      }
    }
  }
  
  if (fs.existsSync(absolutePath)) {
    scanForModels(absolutePath);
  }
  
  return models;
}

// API endpoint: Gemini suggestion (provider-backed with mock fallback)
app.post('/api/gemini-suggest', async (req, res) => {
  try {
    const { imageBase64, mimeType, prompt } = req.body || {};

    if (!prompt || typeof prompt !== 'string') {
      return res.status(400).json({ success: false, error: 'Prompt is required' });
    }

    // imageBase64 is optional; validate shape if provided
    if (imageBase64 && typeof imageBase64 !== 'string') {
      return res.status(400).json({ success: false, error: 'imageBase64 must be a base64 string' });
    }

    const requestedProvider = (req.body && req.body.provider) || process.env.GEMINI_PROVIDER;
    safeLog('Received /api/gemini-suggest request', { prompt, mimeType, provider: requestedProvider });

    // Try provider adapter (pass requested provider)
    let genaiResult = null;
    try {
      // Resolve relative to this file's directory so the module loads regardless of process.cwd()
      const adapterPath = path.join(__dirname, 'server-utils', 'genaiAdapter');
      const adapter = require(adapterPath);
      genaiResult = await adapter.suggest({ prompt, imageBase64, mimeType, provider: requestedProvider });
    } catch (e) {
      console.warn('GenAI adapter error or not configured:', e && e.message);
      genaiResult = null;
    }

    if (genaiResult) {
      // Normalize result
      const suggestion = {
        description: genaiResult.description || '',
        category: genaiResult.category || '',
        tags: Array.isArray(genaiResult.tags) ? genaiResult.tags : []
      };
      return res.json({ success: true, suggestion, raw: genaiResult.raw || null });
    }

    // Fallback mock behavior (previous heuristic)
    const lower = prompt.toLowerCase();
    const words = Array.from(new Set(lower.replace(/[\W_]+/g, ' ').split(/\s+/).filter(w => w.length > 3)));
    const tags = words.slice(0, 6);
    const description = `AI suggestion (mock) based on prompt: ${prompt}`;
    const category = tags.length ? tags[0] : '';

    const suggestion = {
      description,
      category,
      tags
    };

    return res.json({ success: true, suggestion, raw: null });
  } catch (err) {
    console.error('/api/gemini-suggest error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});


// API endpoint to delete models by ID (deletes specified file types)
app.delete('/api/models/delete', notWhileRewriting, async (req, res) => {
  const { modelIds, fileTypes } = req.body;
  
  if (!Array.isArray(modelIds) || modelIds.length === 0) {
    return res.status(400).json({ success: false, error: 'No model IDs provided' });
  }

  // Default to deleting both file types if not specified (backward compatibility)
  const typesToDelete = Array.isArray(fileTypes) && fileTypes.length > 0 ? fileTypes : ['3mf', 'json'];
  console.log(`File types to delete: ${typesToDelete.join(', ')}`);

  try {
    const modelsDir = getAbsoluteModelsPath();
    let deleted = [];
    let errors = [];

    // Models the index does not list are looked for on disk, once, with the same
    // logic as the main API
    let allModels = null;
    
    function scanForModels(directory) {
      const entries = fs.readdirSync(directory, { withFileTypes: true });
      
      for (const entry of entries) {
        const fullPath = path.join(directory, entry.name);
        
        if (entry.isDirectory()) {
          scanForModels(fullPath);
        } else if (entry.name.endsWith('-munchie.json') || entry.name.endsWith('-stl-munchie.json')) {
          try {
            const fileContent = fs.readFileSync(fullPath, 'utf8');
            const model = JSON.parse(fileContent);
            const relativePath = path.relative(modelsDir, fullPath);
            
            // Set the correct filePath based on model type
            if (entry.name.endsWith('-stl-munchie.json')) {
              // STL model
              model.filePath = relativePath.replace('-stl-munchie.json', '.stl');
            } else {
              // 3MF model
              model.filePath = relativePath.replace('-munchie.json', '.3mf');
            }
            
            allModels.push(model);
          } catch (error) {
            console.error('Error reading model file %s:', fullPath, error);
          }
        }
      }
    }
    
    function findUnlisted(modelId) {
      if (!allModels) {
        allModels = [];
        scanForModels(modelsDir);
      }
      return allModels.find(m => m.id === modelId);
    }

    ensureModelIndex();
    // Files moved or removed outside the app: look at the disk again first
    const outdated = modelIds.some(modelId => {
      const jsonPath = modelIndex.getMunchieJsonPath(modelId);
      if (!jsonPath) return false;
      return !fs.existsSync(jsonPath) || !fs.existsSync(path.resolve(modelsDir, modelIndex.get(modelId).filePath));
    });
    if (outdated) await syncModelIndex();

    // Resolve every id before deleting anything: removing one sidecar can change
    // the listed id of another that shares its stored id.
    const targets = modelIds.map(modelId => {
      const jsonPath = modelIndex.getMunchieJsonPath(modelId);
      const indexed = jsonPath && modelIndex.get(modelId);
      if (indexed) return { modelId, jsonPath, model: { name: indexed.name, filePath: indexed.filePath } };
      // Sidecars the index skips (e.g. model file already gone)
      return { modelId, jsonPath: null, model: findUnlisted(modelId) };
    });
    const removedMedia = new Set();
    const gone = [];
    const yieldNow = makeYielder();

    for (const { modelId, model, jsonPath: indexedJsonPath } of targets) {
      await yieldNow();
      console.log(`Processing model ID: ${modelId}`);
      
      if (!model) {
        console.log(`Model not found for ID: ${modelId}`);
        errors.push({ modelId, error: 'Model not found' });
        continue;
      }

      console.log(`Found model: ${model.name}, filePath: ${model.filePath}`);

      const filesToDelete = [];
      
      // Check if model has a valid filePath
      if (!model.filePath) {
        console.log(`Model ${modelId} has no file path`);
        errors.push({ modelId, error: 'Model has no file path' });
        continue;
      }
      
      // Add the .3mf file only if requested and model is a 3MF model
      if (typesToDelete.includes('3mf') && model.filePath.endsWith('.3mf')) {
        const threeMfPath = path.isAbsolute(model.filePath) 
          ? model.filePath 
          : path.join(modelsDir, model.filePath);
        filesToDelete.push({ type: '3mf', path: threeMfPath });
      }
      
      // Add the .stl file only if requested and model is an STL model
      if (typesToDelete.includes('stl') && (model.filePath.endsWith('.stl') || model.filePath.endsWith('.STL'))) {
        const stlPath = path.isAbsolute(model.filePath) 
          ? model.filePath 
          : path.join(modelsDir, model.filePath);
        filesToDelete.push({ type: 'stl', path: stlPath });
      }
      
      // Add the corresponding munchie.json file only if requested
      if (typesToDelete.includes('json')) {
        let jsonFileName;
        if (indexedJsonPath) {
          jsonFileName = indexedJsonPath;
        } else if (model.filePath.endsWith('.3mf')) {
          jsonFileName = model.filePath.replace(/\.3mf$/i, '-munchie.json');
        } else if (model.filePath.endsWith('.stl') || model.filePath.endsWith('.STL')) {
          jsonFileName = model.filePath.replace(/\.stl$/i, '-stl-munchie.json').replace(/\.STL$/i, '-stl-munchie.json');
        }
        
        if (jsonFileName) {
          const jsonPath = path.isAbsolute(jsonFileName)
            ? jsonFileName
            : path.join(modelsDir, jsonFileName);
          filesToDelete.push({ type: 'json', path: jsonPath });
        }
      }

      console.log('Files to delete for model:', modelId, filesToDelete);
      const sidecar = indexedJsonPath || filesToDelete.find(f => f.type === 'json')?.path;

      const before = deleted.length + errors.length;

      // Delete each file
      for (const fileInfo of filesToDelete) {
        try {
          console.log(`Attempting to delete file: ${fileInfo.path}`);
          if (fs.existsSync(fileInfo.path)) {
            if (fileInfo.type === 'json') mediaOf(fileInfo.path).forEach(name => removedMedia.add(name));
            fs.unlinkSync(fileInfo.path);
            console.log(`Successfully deleted: ${fileInfo.path}`);
            deleted.push({ modelId, type: fileInfo.type, path: path.relative(modelsDir, fileInfo.path) });
          } else {
            console.log(`File does not exist: ${fileInfo.path}`);
          }
        } catch (err) {
          console.error('Error deleting file %s:', fileInfo.path, err.message);
          errors.push({ modelId, type: fileInfo.type, error: err.message });
        }
      }

      if (deleted.length + errors.length === before) {
        errors.push({ modelId, error: 'Nothing was deleted: no file of the requested type was found' });
        continue;
      }

      // Drop it from the index right away if it is no longer listed
      if (sidecar && modelIndex.refresh(sidecar) === null) gone.push(modelId);
    }

    // ... and from collections
    const collectionsWarning = pruneModelsFromCollections(gone);
    await removeUnusedMedia(removedMedia);

  console.log(`Deletion summary: ${deleted.length} files deleted, ${errors.length} errors`);
  safeLog('Deleted files:', deleted);
  safeLog('Errors:', errors);

    res.json({ 
      success: errors.length === 0, 
      deleted, 
      errors,
      ...(collectionsWarning ? { collectionsWarning } : {}),
      summary: `Deleted ${deleted.length} files for ${modelIds.length} models`
    });
    
  } catch (error) {
    console.error('Error deleting models:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// Where migration and restore keep the previous versions of what they change
function getBackupRoot() {
  if (process.env.MUNCHIE_BACKUP_DIR) return path.resolve(process.env.MUNCHIE_BACKUP_DIR);
  if (process.env.NODE_ENV === 'test') return path.join(os.tmpdir(), 'mmm-test-backups');
  return path.join(process.cwd(), 'data', 'backups');
}

const libraryBusy = (res) =>
  res.status(409).json({ success: false, error: `Another operation is running (${migration.busy()}). Try again when it has finished.` });

// Back up all munchie.json files, collections and the pictures they use
app.post('/api/backup-munchie-files', async (req, res) => {
  if (migration.busy()) return libraryBusy(res);
  try {
    const modelsDir = getAbsoluteModelsPath();
    fs.readdirSync(modelsDir); // fail with a JSON error before the download starts

    const timestamp = new Date().toISOString();
    res.setHeader('Content-Type', 'application/gzip');
    res.setHeader('Content-Disposition',
      `attachment; filename="munchie-backup-${timestamp.replace(/[:.]/g, '-').slice(0, 19)}.gz"`);
    ensureModelIndex();
    const summary = await backupStore.createBackup({
      modelsRoot: modelsDir,
      collectionsFile: collectionsFilePath,
      backupRoot: getBackupRoot(),
      output: res,
      timestamp,
    });
    console.log(`Backup created: ${summary.files} munchie.json files, ${summary.media} pictures, ${summary.collections} collections`);
    if (summary.unreadable.length || summary.missingMedia.length) {
      console.warn('[backup] Not included:', summary.unreadable.concat(summary.missingMedia));
    }
  } catch (error) {
    console.error('Backup creation error:', error);
    if (!res.headersSent) res.status(500).json({ success: false, error: error.message });
    else res.destroy();
  }
});

/**
 * Merge or replace collections.json with those from a backup. They have been
 * checked already (validateRestoredCollections), so this only decides what the
 * file holds and writes it in one atomic step that keeps the old file as .bak.
 * Throws, writing nothing, if the current file cannot be replaced safely.
 */
function restoreCollections(incoming, strategy) {
  const counts = { restored: incoming.length, skipped: 0, strategy };
  const current = loadCollections();
  let next;
  if (strategy === 'replace') {
    next = incoming.map(collection => ({ ...collection, images: storeCollectionImages(collection.images) }));
  } else {
    // merge by id (the backup wins). A repeated id is matched up in order: the
    // first restored one replaces the first stored one, and none is dropped.
    const byId = new Map();
    for (const collection of incoming) {
      if (!byId.has(collection.id)) byId.set(collection.id, []);
      byId.get(collection.id).push({ ...collection, images: storeCollectionImages(collection.images) });
    }
    next = current.map(stored => byId.get(stored.id)?.shift() || stored);
    next.push(...[...byId.values()].flat());
  }
  saveCollections(next);
  const warnings = collectionWarnings(next);
  if (warnings.length > 0) counts.warnings = warnings;
  return counts;
}

/** `open` returns the backup's records; restore reads them twice. */
const RESTORE_STRATEGIES = ['hash-match', 'path-match', 'force'];
const COLLECTION_STRATEGIES = ['merge', 'replace'];

async function runRestore(res, open, { strategy, collectionsStrategy }) {
  strategy = strategy || 'hash-match';
  collectionsStrategy = collectionsStrategy || 'merge';
  if (!RESTORE_STRATEGIES.includes(strategy)) {
    return res.status(400).json({ success: false, error: `strategy must be one of: ${RESTORE_STRATEGIES.join(', ')}` });
  }
  if (!COLLECTION_STRATEGIES.includes(collectionsStrategy)) {
    return res.status(400).json({ success: false, error: `collectionsStrategy must be one of: ${COLLECTION_STRATEGIES.join(', ')}` });
  }
  const release = migration.acquire('restore');
  if (!release) return libraryBusy(res);
  const modelsDir = getAbsoluteModelsPath();
  try {
    const { computeMD5 } = require('./dist-backend/utils/threeMFToJson');
    ensureModelIndex(); // the library as it is gets upgraded before the backup lands on it
    let results;
    try {
      results = await backupStore.restore({
        open,
        modelsRoot: modelsDir,
        collectionsFile: collectionsFilePath,
        backupRoot: getBackupRoot(),
        strategy,
        computeMD5,
        checkCollections: validateRestoredCollections,
        restoreCollections: (incoming) => restoreCollections(incoming, collectionsStrategy),
      });
    } finally {
      // Also after a failure: some sidecars may already have been replaced
      try { await modelIndex.sync(modelsDir); } catch (e) { console.warn('[restore] Index update failed:', e.message); }
    }
    if (results.collections?.restored > 0) {
      // Say which restored members have no model here
      const unresolved = await recordMembers(uniqueStringArray(loadCollections().flatMap(c => c.modelIds || [])));
      if (unresolved.length > 0) results.collections.unresolvedModelIds = unresolved;
    }
    const summary = `Restored ${results.restored.length} files, skipped ${results.skipped.length}, ${results.errors.length} errors` +
      (results.missingImages.length ? `, ${results.missingImages.length} pictures missing` : '') +
      (results.notInBackup.length ? `, ${results.notInBackup.length} damaged file(s) were not in the backup` : '');
    const failed = results.errors.length > 0;
    res.json({
      success: !failed,
      ...(failed ? { error: `The restore is incomplete. ${summary}` } : {}),
      strategy,
      collections: { restored: 0, skipped: 0, strategy: collectionsStrategy },
      ...results,
      summary,
    });
    console.log(`Restore completed: ${summary}`);
  } catch (error) {
    console.error('Restore error:', error);
    const invalid = error instanceof backupStore.InvalidBackup || error instanceof CollectionValidationError;
    res.status(invalid ? 400 : 500).json({
      success: false,
      error: error.message,
      ...(error instanceof collectionStore.CollectionsUnreadable ? { code: 'collections_unreadable' } : {}),
    });
  } finally {
    release();
  }
}

// API endpoint to restore munchie.json files from backup
app.post('/api/restore-munchie-files', async (req, res) => {
  const { backupData, strategy, collectionsStrategy } = req.body || {};
  if (!backupData) {
    return res.status(400).json({ success: false, error: 'No backup data provided' });
  }
  let backup;
  try {
    backup = typeof backupData === 'string' ? JSON.parse(backupData) : backupData;
  } catch (error) {
    return res.status(400).json({ success: false, error: 'Invalid backup data format' });
  }
  if (!Array.isArray(backup.files)) {
    return res.status(400).json({ success: false, error: 'Invalid backup structure' });
  }
  await runRestore(res, () => backupStore.recordsOf(backup), { strategy, collectionsStrategy });
});

// Backups carry pictures, so they are spooled to disk rather than held in
// memory, and have no size limit unless MAX_BACKUP_BYTES is set
const backupUpload = multer({
  storage: multer.diskStorage({
    destination: (req, file, done) => {
      const dir = path.join(getBackupRoot(), '.uploads');
      fs.mkdir(dir, { recursive: true }, (error) => done(error, dir));
    },
  }),
  limits: process.env.MAX_BACKUP_BYTES ? { fileSize: parseInt(process.env.MAX_BACKUP_BYTES, 10) } : undefined,
});

// API endpoint to restore munchie.json files from uploaded backup file
app.post('/api/restore-munchie-files/upload', backupUpload.single('backupFile'), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ success: false, error: 'No backup file provided' });
  }
  // multer names the file itself; checked all the same before it is opened or removed
  const spooled = resolveInside(path.join(getBackupRoot(), '.uploads'), path.resolve(req.file.path));
  if (!spooled) return res.status(400).json({ success: false, error: 'Invalid upload' });
  try {
    const { strategy, collectionsStrategy } = req.body;
    await runRestore(res, () => backupStore.fileRecords(spooled), { strategy, collectionsStrategy });
  } finally {
    try { fs.unlinkSync(spooled); } catch (e) { console.warn('[restore-upload] Could not remove the upload:', e.message); }
  }
});

// API endpoint to serve a model's thumbnail image on demand (avoids sending
// all base64 images in the listing response).
app.get('/api/model-thumbnail/:id', (req, res) => {
  try {
    const { id } = req.params;
    ensureModelIndex();
    const jsonPath = modelIndex.getMunchieJsonPath(id);
    if (!jsonPath) return res.status(404).end();

    const raw = fs.readFileSync(jsonPath, 'utf8');
    if (!raw || raw.trim().length === 0) return res.status(404).end();
    const model = JSON.parse(raw);

    // Resolve the thumbnail using the same descriptor logic as the frontend
    let thumbData = '';
    const desc = model.userDefined?.thumbnail;
    if (desc && typeof desc === 'string') {
      if (desc.startsWith('parsed:')) {
        const idx = parseInt(desc.split(':')[1] || '', 10);
        if (!isNaN(idx) && Array.isArray(model.parsedImages) && model.parsedImages[idx]) {
          thumbData = model.parsedImages[idx];
        }
      } else if (desc.startsWith('user:')) {
        const idx = parseInt(desc.split(':')[1] || '', 10);
        const userImages = model.userDefined?.images;
        if (!isNaN(idx) && Array.isArray(userImages) && userImages[idx]) {
          const entry = userImages[idx];
          thumbData = typeof entry === 'string' ? entry : (entry && (entry.data || entry.file)) || '';
        }
      } else if (desc.startsWith('data:')) {
        thumbData = desc;
      }
    }
    // Fallback to first parsed image
    if (!thumbData && Array.isArray(model.parsedImages) && model.parsedImages.length > 0) {
      thumbData = model.parsedImages[0];
    }
    const firstUserImage = model.userDefined?.images?.[0];
    if (!thumbData && firstUserImage) {
      thumbData = typeof firstUserImage === 'string' ? firstUserImage : firstUserImage.data || firstUserImage.file || '';
    }
    // Fallback to legacy fields
    if (!thumbData && model.thumbnail) thumbData = model.thumbnail;
    if (!thumbData && Array.isArray(model.images) && model.images.length > 0) thumbData = model.images[0];

    if (!thumbData) return res.status(404).end();

    if (thumbData.startsWith('data:')) {
      // v1: inline base64 data URL
      // Raster pictures only: the type comes from the file, and anything a
      // browser could run (HTML, SVG) must never be served from this origin
      const match = thumbData.match(/^data:(image\/(?:png|jpe?g|gif|webp|bmp|avif));base64,(.+)$/is);
      if (!match) return res.status(404).end();
      res.set('Content-Type', match[1].toLowerCase());
      res.set('X-Content-Type-Options', 'nosniff');
      res.set('Cache-Control', 'public, max-age=86400');
      res.send(Buffer.from(match[2], 'base64'));
    } else {
      // v2: filename reference — read from .munchie_media/
      const name = mediaStore.toMediaName(thumbData);
      const mediaDir = mediaStore.getMediaDir(getAbsoluteModelsPath());
      if (!name || !fs.existsSync(path.join(mediaDir, name))) return res.status(404).end();
      res.set('Cache-Control', 'public, max-age=86400');
      // `root` matters: send() refuses a path that itself contains a dot directory
      res.sendFile(name, { root: path.resolve(mediaDir) });
    }
  } catch (e) {
    console.error('[model-thumbnail] Error:', e.message);
    res.status(500).end();
  }
});

// API endpoint to manually rebuild the in-memory model index
app.post('/api/rebuild-index', async (req, res) => {
  try {
    // Every sidecar is read again, in slices so the server stays responsive
    await syncModelIndex({ force: true });
    res.json({ success: true, count: modelIndex.size() });
  } catch (e) {
    console.error('Index rebuild error:', e);
    res.status(500).json({ success: false, error: e.message });
  }
});

// --- v1 -> v2 image migration (see server-utils/migration.js) ---

const migrationPaths = () => ({
  modelsRoot: getAbsoluteModelsPath(),
  backupRoot: getBackupRoot(),
  collectionsFile: collectionsFilePath,
});

function sendMigrationError(res, error) {
  console.error('[migration]', error.message);
  res.status(error.status || 500).json({ success: false, error: error.message, ...error.details });
}

// What a migration would do; changes nothing
app.get('/api/migration/dry-run', async (req, res) => {
  try {
    res.json({ success: true, report: await migration.dryRun(migrationPaths()) });
  } catch (e) {
    sendMigrationError(res, e);
  }
});

// Snapshot, then convert in the background. Poll /api/migration/status.
app.post('/api/migration/start', async (req, res) => {
  if (!req.body || req.body.confirm !== true) {
    return res.status(400).json({ success: false, error: 'Send { "confirm": true } after reviewing /api/migration/dry-run' });
  }
  try {
    const { started, job, report } = await migration.start(migrationPaths());
    res.status(started ? 202 : 200).json({ success: true, started, job, report });
  } catch (e) {
    sendMigrationError(res, e);
  }
});

app.get('/api/migration/status', (req, res) => {
  try {
    res.json({ success: true, ...migration.status(migrationPaths()) });
  } catch (e) {
    sendMigrationError(res, e);
  }
});

// Put the converted sidecars back as they were
app.post('/api/migration/rollback', async (req, res) => {
  // Undo discards edits made since converting. Requiring a JSON body also makes
  // a browser ask before another site can send this.
  if (!req.body || req.body.confirm !== true) {
    return res.status(400).json({ success: false, error: 'Send { "confirm": true } to undo the conversion' });
  }
  try {
    const result = await migration.rollback(migrationPaths());
    res.json({ success: result.errors.length === 0 && result.untracked === 0, ...result });
  } catch (e) {
    sendMigrationError(res, e);
  }
});

// Damaged sidecars, which the model list cannot include
app.get('/api/model-errors', (req, res) => {
  try {
    ensureModelIndex();
    res.json({ success: true, errors: modelIndex.getErrors() });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// Serve static files from the build directory
app.use(express.static(path.join(__dirname, 'build')));

// Error handler for multipart/form-data upload errors (Multer)
// This ensures clients receive JSON errors (e.g., file too large) instead of an HTML error page.
app.use(function (err, req, res, next) {
  try {
    if (err) {
      // Multer exposes a MulterError type with code property
      if (err.name === 'MulterError' || err.code === 'LIMIT_FILE_SIZE' || err.code === 'LIMIT_PART_COUNT' || err.code === 'LIMIT_FILE_COUNT') {
        const message = err.message || 'File upload error';
        console.warn('Multer error during upload:', err.code || err.name, err.message);
        return res.status(413).json({ success: false, error: message, code: err.code || err.name });
      }

      // For other errors, pass through to default handler
      console.error('Unhandled error in middleware:', err && err.message ? err.message : err);
      return res.status(500).json({ success: false, error: err.message || String(err) });
    }
  } catch (handlerErr) {
    console.error('Error handler failed:', handlerErr);
    return res.status(500).json({ success: false, error: 'Internal server error' });
  }
  return next();
});

// Handle React Router - catch all GET requests that aren't API or model routes
app.get(/^(?!\/api|\/models).*$/, (req, res) => {
  res.sendFile(path.join(__dirname, 'build', 'index.html'));
});

/**
 * Delete what a killed process left behind: spooled backup uploads, which can be
 * as large as a backup, and half-written index caches.
 */
function removeLeftovers(uploadDirs, indexCache) {
  const remove = file => { try { fs.unlinkSync(file); } catch (e) { console.warn('[startup] Could not remove', file, e.message); } };
  const list = dir => { try { return fs.readdirSync(dir); } catch { return []; } };
  for (const dir of uploadDirs) for (const name of list(dir)) remove(path.join(dir, name));
  const prefix = `${path.basename(indexCache)}.`;
  for (const name of list(path.dirname(indexCache))) {
    if (name.startsWith(prefix) && name.endsWith('.tmp')) remove(path.join(path.dirname(indexCache), name));
  }
}

/** Half-written sidecars and pictures from before this process started. */
async function removeStaleWrites(modelsDir) {
  const startedAt = Date.now() - process.uptime() * 1000;
  const pending = [modelsDir];
  while (pending.length > 0) {
    const dir = pending.pop();
    let entries = [];
    try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { continue; }
    const inMedia = path.basename(dir) === mediaStore.MEDIA_DIR_NAME;
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) pending.push(full);
      else if (entry.name.endsWith(inMedia ? '.tmp' : '-munchie.json.tmp')) {
        try {
          if ((await fs.promises.stat(full)).mtimeMs < startedAt) await fs.promises.unlink(full);
        } catch (e) {
          console.warn('[startup] Could not remove', full, e.message);
        }
      }
    }
  }
}

if (require.main === module) {
  const indexCache = process.env.MUNCHIE_INDEX_CACHE || path.join(process.cwd(), 'data', 'index-cache.json');
  // Build the in-memory model index before accepting requests. The cache file
  // spares re-reading unchanged sidecars; deleting it is always safe.
  try {
    const absoluteModelsPath = getAbsoluteModelsPath();
    modelIndex.configureCache(indexCache);
    modelIndex.loadIndex(absoluteModelsPath);
    upgradeLibrary();
  } catch (e) {
    console.warn('[startup] Failed to build model index:', e.message);
  }

  app.listen(PORT, (error) => {
    // Only once the port is ours: another instance may be using these files
    if (!error) {
      removeLeftovers([path.join(getBackupRoot(), '.uploads')], indexCache);
      removeStaleWrites(getAbsoluteModelsPath()).catch(e => console.warn('[startup]', e.message));
    }
    console.log(`3D Model Muncher backend API running on port ${PORT}`);
    console.log(`Frontend served from build directory`);
  });
}

// Export app for testing (so tests can import and run requests against it)
module.exports = app;
