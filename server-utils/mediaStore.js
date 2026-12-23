/**
 * The image files in <models>/.munchie_media/.
 *
 * A file is named after its own bytes (`<sha256>.<ext>`), so identical images
 * share one file, different images never collide, and an existing file never
 * needs rewriting. Files written under the older `{hash12}_{source}_{index}`
 * scheme stay readable: a sidecar simply stores the file name.
 *
 * Because files are shared, one is deleted only after checking that no sidecar
 * (and not collections.json) still names it.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { makeYielder, walkSidecars, isClosedLostAndFound } = require('./fsUtils');

const MEDIA_DIR_NAME = '.munchie_media';
const MEDIA_URL_PREFIX = '/api/media/';

function getMediaDir(modelsRoot) {
  return path.join(modelsRoot, MEDIA_DIR_NAME);
}

/** The extension for what the bytes actually are, or null if not a supported image. */
function sniffExtension(bytes) {
  const startsWith = (hex, offset = 0) =>
    bytes.subarray(offset, offset + hex.length / 2).toString('hex') === hex;
  if (startsWith('89504e470d0a1a0a')) return 'png';
  if (startsWith('ffd8ff')) return 'jpg';
  if (startsWith('474946383761') || startsWith('474946383961')) return 'gif';
  if (startsWith('52494646') && startsWith('57454250', 8)) return 'webp';
  if (startsWith('424d')) return 'bmp';
  if (startsWith('6674797061766966', 4)) return 'avif';
  return null;
}

/**
 * Decode a base64 image data URL. Returns null for anything that is not intact:
 * Buffer.from() silently drops bad characters, which would replace the original
 * with garbage.
 * @returns {{ bytes: Buffer, ext: string } | null}
 */
function decodeDataUrl(dataUrl) {
  const header = /^data:image\/[\w.+-]+(?:;[\w-]+=[\w-]+)*;base64,/i.exec(dataUrl);
  if (!header) return null;
  const payload = dataUrl.slice(header[0].length).replace(/\s+/g, '');
  if (!payload || payload.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(payload)) return null;
  const bytes = Buffer.from(payload, 'base64');
  const ext = sniffExtension(bytes);
  return ext ? { bytes, ext } : null;
}

/**
 * Store the image in a data URL and return its file name, or null if the data is
 * invalid or cannot be written (the caller then keeps the data URL where it is).
 */
function storeDataUrl(dataUrl, modelsRoot) {
  try {
    return writeImage(dataUrl, modelsRoot);
  } catch (e) {
    console.warn('[mediaStore] Cannot store an image, leaving it inline:', e.message);
    return null;
  }
}

function writeImage(dataUrl, modelsRoot) {
  const image = decodeDataUrl(dataUrl);
  if (!image) return null;

  const name = `${crypto.createHash('sha256').update(image.bytes).digest('hex')}.${image.ext}`;
  const mediaDir = getMediaDir(modelsRoot);
  const target = path.join(mediaDir, name);
  fs.mkdirSync(mediaDir, { recursive: true });

  if (fs.existsSync(target)) {
    if (fs.readFileSync(target).equals(image.bytes)) return name;
    console.warn(`[mediaStore] ${name} exists with different content; leaving the image inline`);
    return null;
  }
  // tmp + rename, so a crash cannot leave a partial file under the final name
  const tmp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, image.bytes);
  fs.renameSync(tmp, target);
  return name;
}

/** A sidecar value as a bare media file name, or null if it cannot be one. */
function toMediaName(value) {
  if (typeof value !== 'string' || !value) return null;
  let name = value;
  if (name.startsWith(MEDIA_URL_PREFIX)) {
    try { name = decodeURIComponent(name.slice(MEDIA_URL_PREFIX.length)); } catch { return null; }
  }
  if (name.length > 255 || /[/\\]/.test(name) || name.startsWith('data:')) return null;
  // Any extension: the older naming scheme derived it from the data URL's MIME type
  return /\.[\w+-]{1,16}$/.test(name) ? name : null;
}

/**
 * Every string in a sidecar (or collections file) that could name a media file.
 * Deliberately generous: a false match only keeps a file that could have gone.
 */
function mediaReferences(value, found = new Set()) {
  if (typeof value === 'string') {
    const name = toMediaName(value);
    if (name) found.add(name);
  } else if (value && typeof value === 'object') {
    for (const child of Object.values(value)) mediaReferences(child, found);
  }
  return found;
}

/** path -> { signature, refs }, so unchanged files are only stat'ed, not re-read. */
let referenceCache = new Map();

/** References held by one JSON file. Throws if it cannot be read or parsed. */
function referencesIn(file, nextCache) {
  const { mtimeMs, size, ino } = fs.statSync(file);
  const signature = `${mtimeMs}:${size}:${ino}`;
  let cached = referenceCache.get(file);
  if (!cached || cached.signature !== signature) {
    cached = { signature, refs: [...mediaReferences(JSON.parse(fs.readFileSync(file, 'utf8')))] };
  }
  nextCache.set(file, cached);
  return cached.refs;
}

/**
 * Read every sidecar's references in slices, so that the next
 * `findUnreferenced` only has to stat them and blocks much more briefly. The
 * check itself stays synchronous: nothing can add a reference halfway through.
 * Does nothing when none of `candidates` exists, as there is then no check.
 */
async function primeReferences(modelsRoot, candidates) {
  const mediaDir = getMediaDir(modelsRoot);
  const exists = (value) => {
    const name = toMediaName(value);
    return !!name && fs.existsSync(path.join(mediaDir, name));
  };
  if (![...candidates].some(exists)) return;
  const yieldNow = makeYielder();
  try {
    for await (const file of walkSidecars(modelsRoot)) {
      try { referencesIn(file, referenceCache); } catch { /* findUnreferenced reports it */ }
      await yieldNow();
    }
  } catch (e) {
    console.warn('[mediaStore] Cannot read the library ahead:', e.message);
  }
}

const isFolder = (file) => {
  try { return fs.statSync(file).isDirectory(); } catch { return false; }
};

/**
 * Those of `candidates` that exist and that nothing on disk refers to.
 *
 * Every sidecar is checked, including ones the model list skips. If any of them
 * cannot be read, the answer is "none": a leftover file is harmless, a missing
 * one is not.
 *
 * @param {Iterable<string>} candidates - media file names
 * @param {string} modelsRoot
 * @param {string[]} [otherJsonFiles] - further files that may refer to media
 * @returns {string[]}
 */
function findUnreferenced(candidates, modelsRoot, otherJsonFiles = []) {
  const unused = new Set([...candidates].map(toMediaName).filter(Boolean));
  const mediaDir = getMediaDir(modelsRoot);
  for (const name of unused) {
    if (!fs.existsSync(path.join(mediaDir, name))) unused.delete(name);
  }
  if (unused.size === 0) return [];
  const nextCache = new Map();
  try {
    const keep = (file) => {
      for (const name of referencesIn(file, nextCache)) unused.delete(name);
    };
    const walk = (dir) => {
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch (e) {
        if (isClosedLostAndFound(dir, e)) return;
        throw e;
      }
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        // What a linked folder holds is not followed, so it could use anything
        if (entry.isSymbolicLink() && isFolder(full)) throw new Error(`${entry.name} is a linked folder`);
        if (entry.isDirectory()) {
          if (entry.name !== MEDIA_DIR_NAME) walk(full);
        } else if (entry.name.endsWith('-munchie.json')) {
          keep(full);
        }
      }
    };
    walk(modelsRoot);
    for (const file of otherJsonFiles) {
      if (fs.existsSync(file)) keep(file);
    }
  } catch (e) {
    console.warn('[mediaStore] Cannot check every reference, keeping unused images:', e.message);
    return [];
  }
  referenceCache = nextCache;

  return [...unused];
}

/**
 * Delete those of `candidates` that nothing on disk refers to any more.
 * Call it after the change that dropped the references has been written.
 * @returns {string[]} the deleted names
 */
function removeUnreferenced(candidates, modelsRoot, otherJsonFiles = []) {
  const mediaDir = getMediaDir(modelsRoot);
  const removed = [];
  for (const name of findUnreferenced(candidates, modelsRoot, otherJsonFiles)) {
    try {
      fs.unlinkSync(path.join(mediaDir, name));
      removed.push(name);
    } catch (e) {
      console.warn('[mediaStore] Failed to delete unused media file:', name, e.message);
    }
  }
  return removed;
}

module.exports = {
  MEDIA_DIR_NAME,
  MEDIA_URL_PREFIX,
  getMediaDir,
  decodeDataUrl,
  storeDataUrl,
  toMediaName,
  mediaReferences,
  primeReferences,
  findUnreferenced,
  removeUnreferenced,
};
