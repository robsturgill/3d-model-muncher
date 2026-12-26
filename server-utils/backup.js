/**
 * App backup and restore: sidecars, collections and the pictures they use.
 *
 * A backup is one gzipped JSON document with one record per line:
 *
 *   {"version":"1.1.0","layout":"lines","timestamp":...,"files":[
 *   {sidecar},
 *   {sidecar}
 *   ],"media":[
 *   {"name":...,"data":<base64>}
 *   ],"collections":[...]}
 *
 * The line breaks let a large backup be written and read without ever holding
 * it as one string. Older backups (version 1.0.0, no media) are read as before.
 *
 * A restore never destroys what it replaces: the old sidecars, collections and
 * no-longer-used pictures go to data/backups/pre-restore-<date>/.
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const { StringDecoder } = require('string_decoder');
const collectionStore = require('./collectionStore');
const mediaStore = require('./mediaStore');
const { sha256, isSidecarName, writeFileAtomic, makeYielder, walkSidecars } = require('./fsUtils');
const { resolveInside } = require('./safePath');

const RESTORABLE_MEDIA = /\.(png|jpe?g|gif|webp|bmp|avif|tiff?)$/i;

/** The media files a sidecar or collection actually shows. */
function imageNames(record) {
  const values = [
    ...(Array.isArray(record.parsedImages) ? record.parsedImages : []),
    ...(record.userDefined && Array.isArray(record.userDefined.images) ? record.userDefined.images : []),
    ...(Array.isArray(record.images) ? record.images : []),
  ];
  return values
    .map((v) => (v && typeof v === 'object' ? v.data || v.file : v))
    .filter((v) => typeof v === 'string' && !v.startsWith('data:'))
    .filter((v) => record.imageVersion === 2 || v.startsWith(mediaStore.MEDIA_URL_PREFIX))
    .map((v) => mediaStore.toMediaName(v))
    .filter(Boolean);
}

/** undefined without a file; throws for a damaged one, so it is reported rather than backed up as empty. */
function parseCollections(collectionsFile) {
  return fs.existsSync(collectionsFile) ? collectionStore.read(collectionsFile) : undefined;
}

// --- backup -----------------------------------------------------------------

/**
 * Stream a backup to `output`.
 * @returns counts, plus the files that could not be included
 */
async function createBackup({ modelsRoot, collectionsFile, backupRoot, output, timestamp = new Date().toISOString() }) {
  const summary = { files: 0, media: 0, collections: 0, unreadable: [], missingMedia: [] };
  const mediaDir = mediaStore.getMediaDir(modelsRoot);
  const referenced = new Set();
  const shown = new Set();
  const skipBackups = { skip: (full) => path.resolve(full) === path.resolve(backupRoot) };

  async function* records() {
    const yieldNow = makeYielder();
    yield `{"version":"1.1.0","layout":"lines","timestamp":${JSON.stringify(timestamp)},"files":[\n`;
    let separator = '';
    const walkOptions = {
      ...skipBackups,
      onError: (dir) => summary.unreadable.push(path.relative(modelsRoot, dir).replace(/\\/g, '/')),
    };
    for await (const file of walkSidecars(modelsRoot, walkOptions)) {
      await yieldNow();
      const relativePath = path.relative(modelsRoot, file).replace(/\\/g, '/');
      let line;
      try {
        const text = fs.readFileSync(file, 'utf8');
        const content = JSON.parse(text);
        for (const name of mediaStore.mediaReferences(content)) referenced.add(name);
        for (const name of imageNames(content)) shown.add(name);
        line = JSON.stringify({
          relativePath,
          originalPath: relativePath,
          content,
          hash: content.hash || null,
          size: Buffer.byteLength(text, 'utf8'),
        });
      } catch (e) {
        console.error('[backup] Cannot include %s:', file, e.message);
        summary.unreadable.push(relativePath);
        continue;
      }
      summary.files++;
      yield separator + line;
      separator = ',\n';
    }

    let collections;
    try {
      collections = parseCollections(collectionsFile);
      for (const name of mediaStore.mediaReferences(collections || [])) referenced.add(name);
      summary.collections = collections ? collections.length : 0;
    } catch (e) {
      console.warn('[backup] Cannot include collections.json:', e.message);
      summary.unreadable.push('collections.json');
    }

    yield '\n],"media":[\n';
    separator = '';
    for (const name of referenced) {
      await yieldNow();
      let data;
      try {
        data = fs.readFileSync(path.join(mediaDir, name));
      } catch {
        // `referenced` is generous; only report what a model actually shows
        if (shown.has(name)) summary.missingMedia.push(name);
        continue;
      }
      summary.media++;
      yield separator + JSON.stringify({ name, data: data.toString('base64') });
      separator = ',\n';
    }

    const tail = { collections, unreadable: summary.unreadable, missingMedia: summary.missingMedia };
    yield `\n],${JSON.stringify(tail).slice(1)}\n`;
  }

  await pipeline(Readable.from(records()), zlib.createGzip(), output);
  return summary;
}

// --- reading a backup -------------------------------------------------------

async function* linesOf(stream) {
  const decoder = new StringDecoder('utf8');
  let parts = [];
  for await (const chunk of stream) {
    const text = decoder.write(chunk);
    let start = 0;
    for (let end = text.indexOf('\n'); end !== -1; end = text.indexOf('\n', start)) {
      parts.push(text.slice(start, end));
      yield parts.join('');
      parts = [];
      start = end + 1;
    }
    parts.push(text.slice(start));
  }
  parts.push(decoder.end());
  const rest = parts.join('');
  if (rest) yield rest;
}

function* recordsOf(backup) {
  if (!backup || !Array.isArray(backup.files)) throw new InvalidBackup('Invalid backup structure');
  for (const entry of backup.files) yield { type: 'file', entry };
  for (const entry of Array.isArray(backup.media) ? backup.media : []) yield { type: 'media', entry };
  yield { type: 'end', collections: backup.collections, unreadable: backup.unreadable };
}

class InvalidBackup extends Error {}

/** Records from a backup file on disk, gzipped or not. */
async function* fileRecords(file) {
  const head = Buffer.alloc(2);
  const fd = fs.openSync(file, 'r');
  try { fs.readSync(fd, head, 0, 2, 0); } finally { fs.closeSync(fd); }
  const gzipped = head[0] === 0x1f && head[1] === 0x8b;

  const source = fs.createReadStream(file);
  let stream = source;
  if (gzipped) {
    stream = zlib.createGunzip();
    source.on('error', (e) => stream.destroy(e));
    source.pipe(stream);
  }

  try {
    let section = null;
    let whole = null;
    let complete = false;
    for await (const line of linesOf(stream)) {
      if (whole) { whole.push(line); continue; }
      if (section === null) {
        if (line.startsWith('{"version"') && line.includes('"layout":"lines"') && line.endsWith('"files":[')) section = 'file';
        else whole = [line];
      } else if (line === '],"media":[') {
        section = 'media';
      } else if (line.startsWith('],')) {
        const tail = JSON.parse(`{${line.slice(2)}`);
        complete = true;
        yield { type: 'end', collections: tail.collections, unreadable: tail.unreadable };
      } else if (line) {
        yield { type: section, entry: JSON.parse(line.endsWith(',') ? line.slice(0, -1) : line) };
      }
    }
    if (whole) yield* recordsOf(JSON.parse(whole.join('\n')));
    else if (!complete) throw new InvalidBackup('The backup file is incomplete');
  } catch (e) {
    if (e instanceof InvalidBackup) throw e;
    throw new InvalidBackup(gzipped && e.code && String(e.code).startsWith('Z_')
      ? 'Failed to decompress backup file'
      : 'Invalid backup file format');
  } finally {
    source.destroy();
  }
}

// --- restore ----------------------------------------------------------------

/** Write one picture from a backup. Returns the name it ended up under. */
function restoreMedia({ name, data }, mediaDir, created) {
  if (mediaStore.toMediaName(name) !== name || !RESTORABLE_MEDIA.test(name)) {
    throw new Error('not a picture file name');
  }
  const bytes = Buffer.from(String(data), 'base64');
  const hash = sha256(bytes);
  const namedByContent = /^[0-9a-f]{64}\./.test(name);
  if (namedByContent && !name.startsWith(hash)) throw new Error('damaged in the backup');

  let target = name;
  let existing = null;
  try { existing = fs.readFileSync(path.join(mediaDir, name)); } catch { /* not there yet */ }
  if (existing && existing.equals(bytes)) return name;
  // Another picture holds this older-style name: store ours under its content
  if (existing && !namedByContent) target = `${hash}${path.extname(name).toLowerCase()}`;
  if (target !== name && fs.existsSync(path.join(mediaDir, target))) return target;

  writeFileAtomic(path.join(mediaDir, target), bytes);
  if (!existing || target !== name) created.add(target);
  return target;
}

function renameMedia(value, renamed) {
  if (typeof value === 'string') {
    const name = mediaStore.toMediaName(value);
    if (!name || !renamed.has(name)) return value;
    return value.startsWith(mediaStore.MEDIA_URL_PREFIX)
      ? mediaStore.MEDIA_URL_PREFIX + renamed.get(name)
      : renamed.get(name);
  }
  if (Array.isArray(value)) return value.map((v) => renameMedia(v, renamed));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, renameMedia(v, renamed)]));
  }
  return value;
}

const modelPathFor = (sidecar) =>
  sidecar.replace(/-stl-munchie\.json$/i, '.stl').replace(/-munchie\.json$/i, '.3mf');

/** The model file beside a sidecar path, trying the upper-case STL spelling too. */
function modelFileFor(sidecar) {
  const model = modelPathFor(sidecar);
  if (fs.existsSync(model)) return model;
  const upper = model.replace(/\.stl$/, '.STL');
  return upper !== model && fs.existsSync(upper) ? upper : null;
}

/** Whether this sidecar holds notes, tags or pictures of a model other than `id`. */
function holdsOthersData(sidecar, id) {
  let data;
  try {
    data = JSON.parse(fs.readFileSync(sidecar, 'utf8'));
  } catch (e) {
    return e.code !== 'ENOENT'; // damaged: it may be all there is
  }
  if (!data || data.id === id) return false;
  return !!(data.notes || data.tags?.length || data.userDefined?.images?.length || data.userDefined?.description);
}

/**
 * Choose where each backed-up sidecar goes. No two go to the same place, so
 * identical models in different folders each get their own back.
 * @returns {Array<{ target?: string, reason: string }>} in the order of `files`
 */
async function planTargets(files, modelsRoot, strategy, computeMD5) {
  const yieldNow = makeYielder();
  const claimed = new Set();
  const plan = new Array(files.length);
  const inLibrary = (originalPath) => {
    const target = resolveInside(modelsRoot, String(originalPath));
    return target && isSidecarName(target) ? target : null;
  };
  const hashes = new Map();
  const hashOf = (file) => {
    if (!hashes.has(file)) {
      let hash = null;
      try { hash = computeMD5(file); } catch (e) { console.warn('[restore] Cannot hash %s:', file, e.message); }
      hashes.set(file, hash);
    }
    return hashes.get(file);
  };
  const assign = (i, target, reason) => {
    claimed.add(target);
    plan[i] = { target, reason };
  };

  // 1. Sidecars whose model is still where it was, and unchanged
  for (let i = 0; i < files.length; i++) {
    await yieldNow();
    const { originalPath, hash } = files[i];
    const target = inLibrary(originalPath);
    if (!target) {
      plan[i] = { reason: 'Not a sidecar path inside the models folder' };
    } else if (claimed.has(target)) {
      // A second write would replace the copy kept of what was there before
      plan[i] = { reason: 'Another entry in this backup restores to the same file' };
    } else if (strategy === 'force') {
      assign(i, target, 'Force restore to original path');
    } else if (strategy === 'path-match') {
      if (fs.existsSync(target) || modelFileFor(target)) assign(i, target, 'Path match');
      else plan[i] = { reason: 'Original path not found' };
    } else {
      const model = modelFileFor(target);
      if (model && (!hash || hashOf(model) === hash)) assign(i, target, 'Path and hash match');
    }
  }

  // 2. Moved or renamed models, found by content
  const open = files.map((_, i) => i).filter((i) => !plan[i]);
  if (open.length === 0) return plan;
  const byHash = new Map();
  if (open.some((i) => files[i].hash)) {
    const pending = [modelsRoot];
    while (pending.length > 0) {
      const dir = pending.pop();
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== '.munchie_media' && entry.name !== 'lost+found') pending.push(full);
          continue;
        }
        const sidecar = full.replace(/\.3mf$/i, '-munchie.json').replace(/\.stl$/i, '-stl-munchie.json');
        if (sidecar === full || claimed.has(sidecar)) continue;
        await yieldNow();
        const hash = hashOf(full);
        if (!byHash.has(hash)) byHash.set(hash, []);
        byHash.get(hash).push({ sidecar, model: full });
      }
    }
  }
  const blocked = new Set();
  for (const i of open) {
    const { hash, id } = files[i];
    const free = hash ? (byHash.get(hash) || []).filter((m) => !claimed.has(m.sidecar)) : [];
    // An identical copy with its own notes is another model, not this one moved
    const match = free.find((m) => !holdsOthersData(m.sidecar, id));
    if (free.length && !match) blocked.add(i);
    if (match) assign(i, match.sidecar, `Hash match: ${hash.substring(0, 8)}... -> ${path.basename(match.model)}`);
  }

  // 3. The original place, where the model has changed since the backup
  for (const i of open) {
    if (plan[i]) continue;
    const target = inLibrary(files[i].originalPath);
    if (!claimed.has(target) && (fs.existsSync(target) || modelFileFor(target))) {
      assign(i, target, 'Path match (no hash match found)');
    } else {
      plan[i] = {
        reason: blocked.has(i)
          ? 'The only matching model has notes, tags or pictures of its own'
          : 'No matching file found (hash or path)',
      };
    }
  }
  return plan;
}

function moveFile(source, target) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  try {
    fs.renameSync(source, target);
  } catch (e) {
    if (e.code !== 'EXDEV') throw e;
    fs.copyFileSync(source, target);
    fs.unlinkSync(source);
  }
}

/**
 * @param {object} options
 * @param {() => AsyncIterable|Iterable} options.open - the backup's records; called twice
 * @param {(collections: any) => any[]} options.checkCollections - throws on anything not safe to store; returns what to restore
 * @param {(restored: any[], errors: any[]) => object} options.restoreCollections - stores them; throws on failure
 */
async function restore({ open, modelsRoot, collectionsFile, backupRoot, strategy, computeMD5, checkCollections = (c) => c, restoreCollections }) {
  const root = path.resolve(modelsRoot);
  const mediaDir = mediaStore.getMediaDir(root);
  const yieldNow = makeYielder();
  const results = { restored: [], skipped: [], errors: [], missingImages: [], notInBackup: [], unusedPicturesMoved: 0, previousVersions: null };
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const previousDir = path.join(backupRoot, `pre-restore-${stamp}`);
  const keepPrevious = () => { results.previousVersions = path.basename(previousDir); };

  const created = new Set();
  const dropped = new Set();
  const renamed = new Map();
  const files = [];
  let collections;

  try {
    // Pass 1: check the whole backup and write its pictures before any sidecar
    for await (const record of open()) {
      await yieldNow();
      if (record.type === 'file') {
        const { originalPath, hash, content } = record.entry || {};
        // Found before anything but pictures is written
        if (typeof originalPath !== 'string') throw new InvalidBackup('The backup holds a damaged file entry');
        files.push({ originalPath, hash, id: content?.id });
      } else if (record.type === 'media') {
        try {
          const name = restoreMedia(record.entry, mediaDir, created);
          if (name !== record.entry.name) renamed.set(record.entry.name, name);
        } catch (e) {
          results.errors.push({ originalPath: `.munchie_media/${record.entry && record.entry.name}`, error: e.message });
        }
      } else {
        collections = record.collections;
        if (Array.isArray(record.unreadable)) results.notInBackup = record.unreadable;
      }
    }

    const plan = await planTargets(files, root, strategy, computeMD5);

    // The collections are checked, and written, before any sidecar is touched: a
    // backup with a fault in them, or a collections.json that cannot be replaced
    // safely, changes nothing (the pictures written above are removed again below)
    if (collections !== undefined && collections !== null) {
      const checked = checkCollections(collections);
      if (fs.existsSync(collectionsFile)) {
        const previous = parseCollections(collectionsFile); // throws if damaged: never written over
        writeFileAtomic(path.join(previousDir, 'collections.json'), fs.readFileSync(collectionsFile));
        keepPrevious();
        for (const name of mediaStore.mediaReferences(previous)) dropped.add(name);
      }
      results.collections = restoreCollections(renameMedia(checked, renamed), results.errors);
    }

    // Pass 2: the sidecars
    let i = -1;
    for await (const record of open()) {
      if (record.type !== 'file') continue;
      await yieldNow();
      i++;
      const { originalPath, size, content } = record.entry;
      const { target, reason } = plan[i];
      if (!target) {
        results.skipped.push({ originalPath, reason });
        continue;
      }
      try {
        if (!content || typeof content !== 'object') throw new Error('No content in the backup');
        const restored = renameMedia(content, renamed);
        const bytes = Buffer.from(JSON.stringify(restored, null, 2), 'utf8');
        const relative = path.relative(root, target).replace(/\\/g, '/');
        let old = null;
        try { old = fs.readFileSync(target); } catch { /* new file */ }
        if (old && !old.equals(bytes)) {
          writeFileAtomic(path.join(previousDir, 'files', relative), old);
          keepPrevious();
          try {
            for (const name of mediaStore.mediaReferences(JSON.parse(old.toString('utf8')))) dropped.add(name);
          } catch { /* damaged: the copy is all we can keep */ }
        }
        writeFileAtomic(target, bytes);
        for (const name of imageNames(restored)) {
          if (!fs.existsSync(path.join(mediaDir, name))) results.missingImages.push({ path: relative, name });
        }
        results.restored.push({ originalPath, restoredPath: relative, reason, size });
      } catch (e) {
        results.errors.push({ originalPath, error: e.message });
      }
    }
  } finally {
    // Leave no orphans: discard unused pictures this restore wrote, and move
    // aside those only the replaced files used
    // collections.json.bak and its elders are there to be copied back
    const others = [collectionsFile, ...collectionStore.backupFiles(collectionsFile)];
    await mediaStore.primeReferences(root, [...created, ...dropped]);
    for (const name of mediaStore.findUnreferenced(created, root, others)) {
      try { fs.unlinkSync(path.join(mediaDir, name)); } catch (e) { console.warn('[restore]', e.message); }
    }
    for (const name of mediaStore.findUnreferenced(dropped, root, others)) {
      try {
        moveFile(path.join(mediaDir, name), path.join(previousDir, 'media', name));
        keepPrevious();
        results.unusedPicturesMoved++;
      } catch (e) {
        console.warn('[restore] Could not move an unused picture:', e.message);
      }
    }
  }
  return results;
}

module.exports = {
  createBackup,
  restore,
  fileRecords,
  recordsOf,
  InvalidBackup,
};
