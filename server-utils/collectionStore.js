/**
 * Reading and writing collections.json without ever losing it.
 *
 * - A file that cannot be read or parsed is an error, never "no collections",
 *   and is never written over.
 * - Before every write the previous version is kept as `<file>.bak`, the ones
 *   before it as `<file>.bak.1` ... `<file>.bak.4`.
 * - Writes go to a temporary file that is flushed and renamed into place.
 */

const fs = require('fs');
const path = require('path');
const { copyFileAtomic } = require('./fsUtils');

const BACKUP_COUNT = 5;

class CollectionsUnreadable extends Error {
  constructor(file, reason) {
    super(`${path.basename(file)} cannot be read (${reason}). It has been left untouched: ` +
      `repair it, or copy ${path.basename(file)}.bak over it.`);
    this.name = 'CollectionsUnreadable';
  }
}

const backupName = (file, age) => (age === 0 ? `${file}.bak` : `${file}.bak.${age}`);

/** Kept once, before an upgrade rewrites the file; rotation never removes it. */
const preUpgradeName = (file) => `${file}.pre-upgrade`;

/** Every kept earlier version, newest first. */
function backupFiles(file) {
  const names = Array.from({ length: BACKUP_COUNT }, (_, age) => backupName(file, age));
  return names.concat(preUpgradeName(file)).filter((name) => fs.existsSync(name));
}

/** The list in a collections file's text. Throws on anything else. */
function parse(raw) {
  const parsed = JSON.parse(raw);
  const list = Array.isArray(parsed) ? parsed : parsed && parsed.collections;
  if (!Array.isArray(list) || !list.every((c) => c && typeof c === 'object' && !Array.isArray(c))) {
    throw new Error('not a list of collections');
  }
  return list;
}

/** The file's text, or null if there is no file. */
function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw new CollectionsUnreadable(file, e.code || e.message);
  }
}

/** @returns {object[]} the stored collections; empty if there is no file yet */
function read(file) {
  const raw = readText(file);
  if (raw === null) {
    // Nor do they delete it
    if (backupFiles(file).length > 0) throw new CollectionsUnreadable(file, 'the file is missing');
    return [];
  }
  if (!raw.trim()) {
    // Our writes never leave an empty file, so with history behind it this is damage
    if (backupFiles(file).length > 0) throw new CollectionsUnreadable(file, 'the file is empty');
    return [];
  }
  try {
    return parse(raw);
  } catch (e) {
    throw new CollectionsUnreadable(file, e.message);
  }
}

function keepPrevious(file) {
  // Already kept by a save that then failed: rotating again would only push
  // older versions out
  const newest = backupName(file, 0);
  if (fs.existsSync(newest) && fs.readFileSync(newest).equals(fs.readFileSync(file))) return;
  for (let age = BACKUP_COUNT - 1; age > 0; age--) {
    const newer = backupName(file, age - 1);
    if (fs.existsSync(newer)) fs.renameSync(newer, backupName(file, age));
  }
  copyFileAtomic(file, backupName(file, 0));
}

/** Replace the stored collections. Throws, changing nothing, if the current file is unreadable. */
function write(file, collections) {
  read(file);
  const next = JSON.stringify(collections, null, 2);
  const current = readText(file);
  if (current === next) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  try {
    // The new content is complete on disk before anything is rotated or replaced
    const fd = fs.openSync(tmp, 'w');
    try {
      fs.writeFileSync(fd, next, 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    if (current !== null && current.trim()) keepPrevious(file);
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* nothing partial to remove */ }
    throw e;
  }
}

/**
 * Like read(), but as a value: `{ ok: true, collections }` or
 * `{ ok: false, error }` (a CollectionsUnreadable). Any other failure still throws.
 */
function load(file) {
  try {
    return { ok: true, collections: read(file) };
  } catch (e) {
    if (e instanceof CollectionsUnreadable) return { ok: false, error: e };
    throw e;
  }
}

/** The one place the collections file location is decided (COLLECTIONS_FILE overrides it). */
function resolveFile(env = process.env, cwd = process.cwd()) {
  const override = typeof env.COLLECTIONS_FILE === 'string' ? env.COLLECTIONS_FILE.trim() : '';
  if (override) return path.isAbsolute(override) ? override : path.join(cwd, override);
  return path.join(cwd, 'data', env.NODE_ENV === 'test' ? 'collections.test.json' : 'collections.json');
}

// modelId -> Set of the ids of the collections it is in. Computed from
// collections.json only; nothing about membership is stored in model sidecars.
const membershipOf = (collections) => {
  const map = new Map();
  for (const c of collections) {
    if (!c || !Array.isArray(c.modelIds)) continue;
    for (const id of c.modelIds) {
      if (typeof id !== 'string' || !id) continue;
      if (!map.has(id)) map.set(id, new Set());
      map.get(id).add(c.id);
    }
  }
  return map;
};

let cache = { file: null, signature: null, map: new Map(), ids: null };

/**
 * Which collections each model is in: Map<modelId, Set<collectionId>>. Rebuilt
 * only when the file changes. While the file is unreadable this answers with
 * what was last known, or with the newest readable backup, so that listing
 * models keeps working.
 */
function membership(file) {
  let signature = 'missing';
  try {
    const { mtimeMs, size, ino } = fs.statSync(file);
    signature = `${mtimeMs}:${size}:${ino}`;
  } catch { /* read() tells a missing file from an unreadable one */ }
  if (cache.file === file && cache.signature === signature) return cache.map;

  let map;
  try {
    map = membershipOf(read(file));
  } catch (e) {
    console.error('[collections]', e.message);
    map = cache.file === file ? cache.map : null;
    for (const backup of map ? [] : backupFiles(file)) {
      try { map = membershipOf(parse(fs.readFileSync(backup, 'utf8'))); break; } catch { /* try an older one */ }
    }
    map = map || new Map();
  }
  cache = { file, signature, map, ids: null };
  return map;
}

/** The ids of every model that is in some collection. */
function memberIds(file) {
  const map = membership(file);
  if (!cache.ids || cache.map !== map) cache.ids = new Set(map.keys());
  return cache.ids;
}

module.exports = {
  CollectionsUnreadable,
  BACKUP_COUNT,
  resolveFile,
  parse,
  read,
  load,
  write,
  membership,
  memberIds,
  backupFiles,
  preUpgradeName,
};
