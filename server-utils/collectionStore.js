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
  if (raw === null) return [];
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
  if (current !== null && current.trim()) keepPrevious(file);
  const tmp = `${file}.tmp`;
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeFileSync(fd, next, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
}

const idsIn = (collections) => new Set(collections.flatMap((c) =>
  (Array.isArray(c.modelIds) ? c.modelIds.filter((id) => typeof id === 'string' && id) : [])));

let cache = { file: null, signature: null, ids: new Set() };

/**
 * The ids of every model that is in some collection. Re-read only when the file
 * changes. While the file is unreadable this answers with what was last known,
 * or with the newest readable backup, so that listing models keeps working.
 */
function memberIds(file) {
  let signature = 'missing';
  try {
    const { mtimeMs, size, ino } = fs.statSync(file);
    signature = `${mtimeMs}:${size}:${ino}`;
  } catch { /* read() tells a missing file from an unreadable one */ }
  if (cache.file === file && cache.signature === signature) return cache.ids;

  let ids;
  try {
    ids = idsIn(read(file));
  } catch (e) {
    console.error('[collections]', e.message);
    ids = cache.file === file ? cache.ids : null;
    for (const backup of ids ? [] : backupFiles(file)) {
      try { ids = idsIn(parse(fs.readFileSync(backup, 'utf8'))); break; } catch { /* try an older one */ }
    }
    ids = ids || new Set();
  }
  cache = { file, signature, ids };
  return ids;
}

module.exports = {
  CollectionsUnreadable,
  read,
  write,
  memberIds,
  backupFiles,
  preUpgradeName,
};
