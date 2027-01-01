/**
 * The v1 -> v2 image migration, with a way back.
 *
 *   dryRun   reports what would happen and changes nothing
 *   start    snapshots every sidecar, then converts them one at a time
 *   rollback puts the converted sidecars back from the snapshot
 *
 * Each run has a directory, data/backups/pre-migrate-<date>/:
 *   manifest.json  where the run is up to
 *   files/         the sidecars as they were (hard links where possible)
 *   collections.json
 *   journal.ndjson one line per sidecar rewritten, written before the rewrite
 *
 * A run that is killed is picked up again by the next `start`. Snapshots are
 * never deleted by the app.
 *
 * Each sidecar is handled without yielding, so no other request can write it
 * between it being read and being replaced.
 */

const fs = require('fs');
const path = require('path');
const mediaStore = require('./mediaStore');
const imageExtractor = require('./imageExtractor');
const modelIndex = require('./modelIndex');
const { sha256, writeFileAtomic, copyFileAtomic, makeYielder, walkSidecars } = require('./fsUtils');
const { resolveInside } = require('./safePath');

const RUN_PREFIX = 'pre-migrate-';
const MAX_LISTED = 100;
const UNFINISHED = ['snapshotting', 'migrating', 'failed'];

/** Replaced by tests to simulate a full disk, a volume without hard links or a kill. */
const hooks = {
  freeBytes: null, // (dir) => number
  link: null, // (source, target) => void
  beforeVerify: null, // (mediaFile) => void
  afterWrite: null, // (sidecarsWritten) => void
};

// --- one job at a time ------------------------------------------------------

let busyWith = null;
let job = null;

/**
 * Claim the library for an operation that rewrites many files.
 * @returns {(() => void) | null} release, or null if something else holds it
 */
function acquire(name) {
  if (busyWith) return null;
  busyWith = name;
  return () => { busyWith = null; };
}

const busy = () => busyWith;

class MigrationError extends Error {
  constructor(message, status = 500, details = {}) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

function claim(name) {
  const release = acquire(name);
  if (!release) throw new MigrationError(`Another operation is running (${busyWith}). Try again when it has finished.`, 409);
  return release;
}

// --- space ------------------------------------------------------------------

function existingAncestor(dir) {
  let current = path.resolve(dir);
  while (!fs.existsSync(current) && path.dirname(current) !== current) current = path.dirname(current);
  return current;
}

function freeBytes(dir) {
  const existing = existingAncestor(dir);
  if (hooks.freeBytes) return hooks.freeBytes(existing);
  const stats = fs.statfsSync(existing);
  return stats.bavail * stats.bsize;
}

const withMargin = (bytes) => (bytes > 0 ? Math.ceil(bytes * 1.02) + 16 * 1024 * 1024 : 0);

const formatBytes = (bytes) => `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

function assertSpace(dir, bytes, what) {
  const free = freeBytes(dir);
  if (free < bytes) {
    throw new MigrationError(
      `Not enough free space for ${what}: ${formatBytes(bytes)} needed, ${formatBytes(free)} free.`,
      507,
      { required: bytes, free }
    );
  }
}

// --- reading sidecars -------------------------------------------------------

/** A sidecar's bytes and contents, or why it cannot be used. */
function readSidecar(file) {
  let bytes;
  try {
    bytes = fs.readFileSync(file);
  } catch (e) {
    return { bytes: null, error: `cannot be read (${e.code || e.message})` };
  }
  const text = bytes.toString('utf8');
  if (!text.trim()) return { bytes, error: 'empty file' };
  try {
    const model = JSON.parse(text);
    if (!model || typeof model !== 'object' || Array.isArray(model)) return { bytes, error: 'not a model record' };
    return { bytes, model };
  } catch (e) {
    return { bytes, error: `not valid JSON: ${e.message}` };
  }
}

/** The image slots of a sidecar, in an order externalizeImages keeps. */
function imageSlots(model) {
  const parsed = Array.isArray(model.parsedImages) ? model.parsedImages : [];
  const user = model.userDefined && Array.isArray(model.userDefined.images) ? model.userDefined.images : [];
  return [
    ...parsed,
    ...user.map((entry) => (entry && typeof entry === 'object' ? entry.data || entry.file : entry)),
  ];
}

const isDataUrl = (value) => typeof value === 'string' && value.startsWith('data:');

/**
 * Picture file names in a sidecar that does not say it is converted: the app
 * would not look for them in .munchie_media/.
 */
function lacksVersion(model, root) {
  const mediaDir = mediaStore.getMediaDir(root);
  return model.imageVersion !== 2 && imageSlots(model).some((value) =>
    typeof value === 'string' && mediaStore.toMediaName(value) === value && fs.existsSync(path.join(mediaDir, value)));
}

/** Sort a sidecar's images into those that can be moved, cannot, or already are. */
function inspectImages(model) {
  const movable = [];
  let bad = 0;
  let files = 0;
  imageSlots(model).forEach((value, slot) => {
    if (isDataUrl(value)) {
      const image = mediaStore.decodeDataUrl(value);
      if (image) movable.push({ slot, image, length: value.length });
      else bad++;
    } else if (typeof value === 'string' && value) {
      files++;
    }
  });
  return { movable, bad, files };
}

// --- runs on disk -----------------------------------------------------------

const manifestPath = (dir) => path.join(dir, 'manifest.json');
const journalPath = (dir) => path.join(dir, 'journal.ndjson');

function saveManifest(run) {
  writeFileAtomic(manifestPath(run.dir), JSON.stringify(run.manifest, null, 2));
}

/** Every run for this library, newest first. */
function listRuns(backupRoot, modelsRoot) {
  let names = [];
  try { names = fs.readdirSync(backupRoot); } catch { return []; }
  const runs = [];
  for (const name of names) {
    if (!name.startsWith(RUN_PREFIX)) continue;
    const dir = path.join(backupRoot, name);
    try {
      const manifest = JSON.parse(fs.readFileSync(manifestPath(dir), 'utf8'));
      if (manifest.modelsRoot === path.resolve(modelsRoot)) runs.push({ name, dir, manifest });
    } catch { /* not a run, or not readable */ }
  }
  return runs.sort((a, b) => String(b.manifest.createdAt).localeCompare(String(a.manifest.createdAt)) || b.name.localeCompare(a.name));
}

function createRun(backupRoot, modelsRoot) {
  const createdAt = new Date().toISOString();
  const base = `${RUN_PREFIX}${createdAt.slice(0, 19).replace(/:/g, '-')}`;
  fs.mkdirSync(backupRoot, { recursive: true });
  let name = base;
  for (let n = 2; fs.existsSync(path.join(backupRoot, name)); n++) name = `${base}-${n}`;
  const dir = path.join(backupRoot, name);
  fs.mkdirSync(dir);
  const run = { name, dir, manifest: { createdAt, modelsRoot: path.resolve(modelsRoot), state: 'snapshotting' } };
  saveManifest(run);
  return run;
}

/** relative path -> hash of what was last written there */
function readJournal(run) {
  const written = new Map();
  let text = '';
  try { text = fs.readFileSync(journalPath(run.dir), 'utf8'); } catch { return written; }
  for (const line of text.split('\n')) {
    if (!line) continue;
    // A kill mid-append leaves a partial line; its rewrite never happened
    try {
      const { p, after } = JSON.parse(line);
      written.set(p, after);
    } catch { /* ignore */ }
  }
  return written;
}

function appendJournal(run, entry) {
  // Leading newline, so a partial last line cannot swallow this one
  fs.appendFileSync(journalPath(run.dir), `\n${JSON.stringify(entry)}`);
}

/** Keep `source` as `target`: a hard link if the volume allows it, else a copy. */
function linkOrCopy(source, target) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.tmp`;
  if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
  try {
    (hooks.link || fs.linkSync)(source, tmp);
  } catch (e) {
    if (e.code === 'ENOSPC') throw e;
    assertSpace(path.dirname(target), withMargin(fs.statSync(source).size), 'the snapshot');
    fs.copyFileSync(source, tmp);
  }
  fs.renameSync(tmp, target);
}

// --- dry run ----------------------------------------------------------------

const skipFor = (backupRoot) => ({
  // Hidden directories are not part of the library (as in the model index)
  skip: (full, name) => name.startsWith('.') || path.resolve(full) === path.resolve(backupRoot),
});

/** Groups with more than one member, as a count and a few examples. */
function groupsOfSeveral(map) {
  const groups = [...map].filter(([, paths]) => paths.length > 1);
  return {
    count: groups.length,
    examples: groups.slice(0, 20).map(([key, paths]) => ({ key, paths: paths.slice(0, 10) })),
  };
}

const add = (map, key, value) => { if (map.has(key)) map.get(key).push(value); else map.set(key, [value]); };

/**
 * What a migration would do. Writes nothing.
 * @param {{ modelsRoot: string, backupRoot: string }} options
 */
async function dryRun({ modelsRoot, backupRoot }) {
  const root = path.resolve(modelsRoot);
  const yieldNow = makeYielder();
  const report = {
    total: 0,
    toMigrate: 0,
    imagesToMove: 0,
    alreadyMigrated: 0,
    noImages: 0,
    brokenCount: 0,
    broken: [],
    badImageCount: 0,
    badImages: [],
  };
  const byHash = new Map();
  const byName = new Map();
  const newImages = new Set();
  let mediaBytes = 0;
  let rewriteBytes = 0;
  let snapshotBytes = 0;
  let sample = null;

  const unreadable = (dir, error) => {
    report.brokenCount++;
    const relative = path.relative(root, dir).replace(/\\/g, '/');
    if (report.broken.length < MAX_LISTED) report.broken.push({ path: relative, error: `cannot be read (${error.code})` });
  };

  for await (const file of walkSidecars(root, { ...skipFor(backupRoot), onError: unreadable })) {
    await yieldNow();
    const relative = path.relative(root, file).replace(/\\/g, '/');
    report.total++;
    sample = sample || file;
    const { bytes, model, error } = readSidecar(file);
    snapshotBytes += bytes ? bytes.length : 0;
    if (error) {
      report.brokenCount++;
      if (report.broken.length < MAX_LISTED) report.broken.push({ path: relative, error });
      continue;
    }
    if (typeof model.hash === 'string' && model.hash) add(byHash, model.hash, relative);
    add(byName, path.basename(file).replace(/(-stl)?-munchie\.json$/i, '').toLowerCase(), relative);

    const { movable, bad, files } = inspectImages(model);
    if (bad > 0) {
      report.badImageCount += bad;
      if (report.badImages.length < MAX_LISTED) report.badImages.push({ path: relative, count: bad });
    }
    if (movable.length > 0 || lacksVersion(model, root)) {
      report.toMigrate++;
      report.imagesToMove += movable.length;
      rewriteBytes += bytes.length - movable.reduce((sum, m) => sum + m.length, 0) + movable.length * 100;
      for (const { image } of movable) {
        const name = `${sha256(image.bytes)}.${image.ext}`;
        if (newImages.has(name)) continue;
        newImages.add(name);
        if (!fs.existsSync(path.join(mediaStore.getMediaDir(root), name))) mediaBytes += image.bytes.length;
      }
    } else if (files > 0) {
      report.alreadyMigrated++;
    } else if (bad === 0) {
      report.noImages++;
    }
  }

  report.duplicateGroups = groupsOfSeveral(byHash);
  report.sameNameGroups = groupsOfSeveral(byName);
  report.space = spaceNeeded(root, backupRoot, sample, { mediaBytes, rewriteBytes: Math.max(0, rewriteBytes), snapshotBytes });
  return report;
}

/**
 * Whether the snapshot can hard link `sample`. Tried rather than guessed: two
 * Docker mounts of one disk share a device id and still refuse. The probe link
 * is removed at once.
 */
function canLink(sample, backupRoot) {
  const probe = path.join(existingAncestor(backupRoot), `.link-probe-${process.pid}`);
  try {
    (hooks.link || fs.linkSync)(sample, probe);
  } catch {
    return false;
  }
  fs.unlinkSync(probe);
  return true;
}

function spaceNeeded(root, backupRoot, sample, { mediaBytes, rewriteBytes, snapshotBytes }) {
  const isCopy = !!sample && !canLink(sample, backupRoot);
  const libraryBytes = withMargin(mediaBytes + rewriteBytes);
  const backupBytes = isCopy ? withMargin(snapshotBytes) : 0;
  const libraryFree = freeBytes(root);
  const backupFree = freeBytes(backupRoot);
  // On one disk the two needs come out of the same free space
  const shared = fs.statSync(root).dev === fs.statSync(existingAncestor(backupRoot)).dev;
  const ok = shared
    ? libraryFree >= libraryBytes + backupBytes
    : libraryFree >= libraryBytes && backupFree >= backupBytes;
  return {
    mediaBytes,
    rewriteBytes,
    snapshotBytes,
    snapshotIsCopy: isCopy,
    library: { required: libraryBytes, free: libraryFree },
    backups: { required: backupBytes, free: backupFree },
    ok,
  };
}

// --- migration --------------------------------------------------------------

function newJob(type, phase) {
  return {
    type, state: 'running', phase,
    done: 0, total: 0, migrated: 0, skipped: 0,
    errorCount: 0, errors: [],
    snapshot: null, message: null,
  };
}

function report(current, relative, error) {
  current.errorCount++;
  if (current.errors.length < MAX_LISTED) current.errors.push({ path: relative, error });
}

/**
 * Convert one sidecar. Nothing is replaced unless every image that was moved
 * reads back byte for byte.
 */
function migrateSidecar(run, root, file, journal, current) {
  const relative = path.relative(root, file).replace(/\\/g, '/');
  const { bytes, model, error } = readSidecar(file);
  if (error) {
    current.skipped++;
    report(current, relative, `left unchanged: ${error}`);
    return false;
  }
  const { movable, bad } = inspectImages(model);
  if (bad > 0) report(current, relative, `${bad} image(s) are damaged and were left inside the file`);
  if (movable.length === 0 && !lacksVersion(model, root)) {
    current.skipped++;
    return false;
  }

  const snapshot = path.join(run.dir, 'files', relative);
  // New since the snapshot, or edited since and still in the old format
  if (!fs.existsSync(snapshot) || (model.imageVersion !== 2 && !fs.readFileSync(snapshot).equals(bytes))) {
    linkOrCopy(file, snapshot);
  }

  const mediaDir = mediaStore.getMediaDir(root);
  // A file whose bytes do not match its own name is damaged, and would block
  // the picture from being written. Keep it in the run directory instead.
  for (const { image } of movable) {
    const name = `${sha256(image.bytes)}.${image.ext}`;
    const target = path.join(mediaDir, name);
    if (fs.existsSync(target) && !fs.readFileSync(target).equals(image.bytes)) {
      copyFileAtomic(target, path.join(run.dir, 'damaged-media', name));
      fs.unlinkSync(target);
    }
  }

  if (typeof model.id === 'string' && model.id) model.id = modelIndex.resolveId(file, model.id);
  imageExtractor.externalizeImages(model, root);
  model.imageVersion = 2;

  const after = imageSlots(model);
  for (const { slot, image } of movable) {
    const name = after[slot];
    let stored = null;
    if (typeof name === 'string' && !isDataUrl(name)) {
      if (hooks.beforeVerify) hooks.beforeVerify(path.join(mediaDir, name));
      try { stored = fs.readFileSync(path.join(mediaDir, name)); } catch { /* reported below */ }
    }
    if (!stored || !stored.equals(image.bytes)) {
      // Just written and wrong: remove it, so a later attempt writes it again
      if (stored && !name.startsWith(sha256(stored))) fs.unlinkSync(path.join(mediaDir, name));
      // Running out of space affects every remaining sidecar: stop here
      assertSpace(root, image.bytes.length, 'the pictures');
      report(current, relative, 'left unchanged: a picture could not be written and verified');
      return false;
    }
  }

  const content = Buffer.from(JSON.stringify(model, null, 2), 'utf8');
  const tmp = `${file}.tmp`;
  try {
    fs.writeFileSync(tmp, content);
    appendJournal(run, { p: relative, after: sha256(content) });
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* never written */ }
    throw e;
  }
  journal.set(relative, sha256(content));
  current.migrated++;
  modelIndex.refresh(file);
  return true;
}

async function migrate(run, root, backupRoot, collectionsFile, current) {
  const yieldNow = makeYielder();
  const files = [];
  const unreadable = (dir, e) =>
    report(current, path.relative(root, dir).replace(/\\/g, '/'), `cannot be read (${e.code})`);
  for await (const file of walkSidecars(root, { ...skipFor(backupRoot), onError: unreadable })) files.push(file);
  // One file or folder that may not be touched is reported, not the end of the run
  const skipped = new Set();
  const attempt = (file, work) => {
    try {
      return work();
    } catch (e) {
      if (!['EACCES', 'EPERM', 'EBUSY', 'EROFS', 'ENOENT'].includes(e.code)) throw e;
      skipped.add(file);
      report(current, path.relative(root, file).replace(/\\/g, '/'), `left unchanged: ${e.message}`);
      return false;
    }
  };

  current.phase = 'snapshot';
  current.total = files.length;
  run.manifest.state = 'snapshotting';
  saveManifest(run);
  const savedCollections = path.join(run.dir, 'collections.json');
  if (collectionsFile && fs.existsSync(collectionsFile) && !fs.existsSync(savedCollections)) {
    copyFileAtomic(collectionsFile, savedCollections);
  }
  for (const file of files) {
    await yieldNow();
    const snapshot = path.join(run.dir, 'files', path.relative(root, file));
    // Never replaced here: on a resumed run it holds the original
    if (!fs.existsSync(snapshot) && fs.existsSync(file)) attempt(file, () => linkOrCopy(file, snapshot));
    current.done++;
  }

  current.phase = 'converting';
  current.done = 0;
  run.manifest.state = 'migrating';
  saveManifest(run);
  if (modelIndex.size() === 0 || modelIndex.getModelsRoot() !== root) modelIndex.buildIndex(root);
  const journal = readJournal(run);
  let written = 0;
  for (const file of files) {
    await yieldNow();
    // Deleted while the run was going
    if (!skipped.has(file) && fs.existsSync(file) && attempt(file, () => migrateSidecar(run, root, file, journal, current))) {
      written++;
      if (hooks.afterWrite) hooks.afterWrite(written);
    }
    current.done++;
  }

  run.manifest.state = 'complete';
  run.manifest.completedAt = new Date().toISOString();
  run.manifest.migrated = journal.size;
  saveManifest(run);
}

/**
 * Check, then convert in the background. Resolves once the checks have passed;
 * `finished` resolves when the conversion is over.
 */
async function start({ modelsRoot, backupRoot, collectionsFile }) {
  const release = claim('image conversion');
  const previousJob = job;
  const current = newJob('migrate', 'checking');
  job = current;
  let run;
  try {
    const root = path.resolve(modelsRoot);
    const runs = listRuns(backupRoot, root);
    if (runs.some((r) => r.manifest.state === 'rolling-back')) {
      throw new MigrationError('An undo did not finish. Run the undo again before converting.', 409);
    }
    run = runs.find((r) => UNFINISHED.includes(r.manifest.state));
    const check = await dryRun({ modelsRoot: root, backupRoot });
    if (check.toMigrate === 0 && !run) {
      job = previousJob;
      release();
      return { started: false, job: null, report: check, finished: Promise.resolve() };
    }
    if (!check.space.ok) {
      const { library, backups } = check.space;
      throw new MigrationError(
        `Not enough free space: ${formatBytes(library.required)} needed in the models folder (${formatBytes(library.free)} free)` +
          ` and ${formatBytes(backups.required)} in the data folder (${formatBytes(backups.free)} free). Nothing was changed.`,
        507,
        { space: check.space }
      );
    }
    run = run || createRun(backupRoot, root);
    current.snapshot = run.name;

    const finished = migrate(run, root, path.resolve(backupRoot), collectionsFile, current)
      .then(() => {
        current.state = 'complete';
        current.phase = 'done';
      })
      .catch((e) => {
        current.state = 'failed';
        current.message = e.message;
        console.error('[migration] Stopped:', e.message);
        try {
          run.manifest.state = 'failed';
          run.manifest.error = e.message;
          saveManifest(run);
        } catch { /* the manifest still says it is unfinished */ }
      })
      .finally(release);
    return { started: true, job: current, report: check, finished };
  } catch (e) {
    job = previousJob;
    release();
    throw e;
  }
}

// --- rollback ---------------------------------------------------------------

/** Whether the sidecar now at this path describes another model file than the snapshot does. */
function isAnotherModel(model, before) {
  try {
    const old = JSON.parse(before.toString('utf8'));
    return !!(model && model.hash && old.hash && model.hash !== old.hash);
  } catch {
    return false;
  }
}

/** How many converted files a damaged journal no longer lists. */
function lostFromJournal(run, journal) {
  return Math.max(0, (run.manifest.migrated || 0) - journal.size);
}

/** Runs whose manifest is damaged: their copies exist but cannot be offered. */
function unreadableRuns(backupRoot) {
  let names = [];
  try { names = fs.readdirSync(backupRoot); } catch { return []; }
  return names.filter((name) => {
    if (!name.startsWith(RUN_PREFIX)) return false;
    try {
      JSON.parse(fs.readFileSync(manifestPath(path.join(backupRoot, name)), 'utf8'));
      return false;
    } catch {
      return true;
    }
  });
}

/** Sidecars that an undo set aside before replacing them. */
function keptCopies(backupRoot) {
  const found = [];
  let pending = [];
  try {
    pending = fs.readdirSync(backupRoot)
      .filter((name) => name.startsWith(RUN_PREFIX))
      .map((name) => path.join(backupRoot, name, 'replaced-by-rollback'));
  } catch { /* no runs yet */ }
  while (pending.length > 0) {
    const dir = pending.pop();
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) pending.push(full);
      else found.push(full);
    }
  }
  return found;
}

/**
 * Whether undoing this run can still change anything. A run that was undone
 * except for files that were not there comes back once one of them does, so
 * that a model deleted for good does not stand in front of older runs.
 */
function canUndo(run, root) {
  const { state, missing = [] } = run.manifest;
  if (state === 'rolled-back' || readJournal(run).size === 0) return false;
  return state !== 'partly-rolled-back' || missing.some((relative) => fs.existsSync(path.resolve(root, relative)));
}

/**
 * Put the converted sidecars of the newest run back as they were. Pictures stay
 * in .munchie_media/, and a sidecar changed since it was converted is kept in
 * the run directory before being replaced. One that now describes another model
 * file (same name, new model) is left alone.
 */
async function rollback({ modelsRoot, backupRoot }) {
  const release = claim('undoing the image conversion');
  const current = newJob('rollback', 'restoring');
  try {
    const root = path.resolve(modelsRoot);
    const run = listRuns(backupRoot, root)
      .find((r) => canUndo(r, root));
    if (!run) throw new MigrationError('There is no conversion to undo.', 404);

    job = current;
    current.snapshot = run.name;
    const journal = readJournal(run);
    current.total = journal.size;
    run.manifest.state = 'rolling-back';
    saveManifest(run);

    const result = { snapshot: run.name, restored: 0, unchanged: 0, missing: [], replaced: [], changedSince: [], unusable: [], errors: [] };
    result.untracked = lostFromJournal(run, journal);
    const keepDir = path.join(run.dir, 'replaced-by-rollback', new Date().toISOString().replace(/[:.]/g, '-'));
    const yieldNow = makeYielder();
    if (modelIndex.getModelsRoot() !== root) modelIndex.buildIndex(root);

    for (const [relative, written] of journal) {
      await yieldNow();
      current.done++;
      const target = resolveInside(root, relative);
      const snapshot = path.join(run.dir, 'files', relative);
      try {
        if (!target) throw new Error('outside the models folder');
        if (!fs.existsSync(target)) { result.missing.push(relative); continue; }
        const now = readSidecar(target);
        // Checked before it is written over anything: trying again cannot mend it
        const saved = readSidecar(snapshot);
        const before = saved.bytes;
        // Already in the old format (never rewritten, or restored from a backup)
        if (now.bytes && ((before && now.bytes.equals(before)) || (now.model && now.model.imageVersion !== 2))) {
          result.unchanged++;
          continue;
        }
        if (saved.error) { result.unusable.push(relative); continue; }
        if (now.bytes && sha256(now.bytes) !== written) {
          if (isAnotherModel(now.model, before)) { result.replaced.push(relative); continue; }
          copyFileAtomic(target, path.join(keepDir, relative));
          result.changedSince.push(relative);
        }
        copyFileAtomic(snapshot, target);
        modelIndex.refresh(target);
        result.restored++;
      } catch (e) {
        result.errors.push({ path: relative, error: e.message });
      }
    }

    // Left as 'rolling-back' after errors, so the undo can be run again. Files
    // that were not there (unmounted share, moved folders) can be undone later.
    if (result.errors.length === 0) {
      run.manifest.state = result.missing.length > 0 ? 'partly-rolled-back' : 'rolled-back';
      run.manifest.missing = result.missing;
      run.manifest.rolledBackAt = new Date().toISOString();
      saveManifest(run);
    }
    if (result.changedSince.length > 0) result.keptIn = path.relative(backupRoot, keepDir);
    current.state = result.errors.length === 0 ? 'complete' : 'failed';
    current.phase = 'done';
    return result;
  } catch (e) {
    if (job === current) {
      current.state = 'failed';
      current.message = e.message;
    }
    throw e;
  } finally {
    release();
  }
}

/** The running or last job, and the snapshots on disk. */
function status({ modelsRoot, backupRoot }) {
  const running = !!job && job.state === 'running';
  const runs = listRuns(backupRoot, modelsRoot).map((run) => {
    const { state, createdAt, completedAt, error } = run.manifest;
    const journal = readJournal(run);
    const converted = journal.size;
    return {
      journalDamaged: lostFromJournal(run, journal) > 0,
      name: run.name,
      state,
      createdAt,
      completedAt: completedAt || null,
      error: error || null,
      converted,
      canUndo: canUndo(run, path.resolve(modelsRoot)),
      interrupted: !(running && job.snapshot === run.name) && (UNFINISHED.includes(state) || state === 'rolling-back'),
    };
  });
  return { job, busy: busyWith, snapshots: runs, unreadableRuns: unreadableRuns(backupRoot) };
}

module.exports = {
  dryRun,
  start,
  rollback,
  status,
  acquire,
  busy,
  keptCopies,
  linkOrCopy,
  MigrationError,
  hooks,
};
