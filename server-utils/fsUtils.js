/**
 * Small file helpers shared by the migration and the backup/restore code.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

const isSidecarName = (name) => name.endsWith('-munchie.json');

/** Whether `target` is below `root`. Also right when `root` is a drive root. */
function isInside(root, target) {
  const relative = path.relative(root, target);
  return relative !== '' && relative.split(path.sep)[0] !== '..' && !path.isAbsolute(relative);
}

/** tmp + rename, so a crash leaves the old content or the new, never half of each. */
function writeFileAtomic(target, content) {
  const tmp = `${target}.tmp`;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  replaceThrough(tmp, target, () => fs.writeFileSync(tmp, content));
}

// A write that fails (disk full) must not leave half a file behind
function replaceThrough(tmp, target, fill) {
  try {
    fill();
    fs.renameSync(tmp, target);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* nothing partial to remove */ }
    throw e;
  }
}

/** As writeFileAtomic, copying another file. */
function copyFileAtomic(source, target) {
  const tmp = `${target}.tmp`;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  replaceThrough(tmp, target, () => fs.copyFileSync(source, tmp));
}

/**
 * A function to await inside long loops: it hands the event loop back once
 * `ms` have passed since it last did, so other requests keep being served.
 */
function makeYielder(ms = 15) {
  let last = Date.now();
  return async () => {
    if (Date.now() - last < ms) return;
    await new Promise((resolve) => setImmediate(resolve));
    last = Date.now();
  };
}

// A volume's own recovery folder, usually readable by root only. The model
// list reads it when it can, so everything else does too.
const isClosedLostAndFound = (dir, error) =>
  path.basename(dir) === 'lost+found' && (error.code === 'EACCES' || error.code === 'EPERM');

/**
 * Every sidecar under `root`.
 * @param {string} root
 * @param {{ skip?: (fullPath: string, name: string) => boolean, onError?: (dir: string, error: Error) => void }} [options]
 *   `skip` leaves a directory out; `onError` takes one that cannot be read,
 *   which otherwise ends the walk
 */
async function* walkSidecars(root, options = {}) {
  const pending = [root];
  while (pending.length > 0) {
    const dir = pending.pop();
    let entries;
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch (e) {
      if (isClosedLostAndFound(dir, e)) continue;
      if (!options.onError || dir === root) throw e;
      options.onError(dir, e);
      continue;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === '.munchie_media') continue;
        if (!options.skip || !options.skip(full, entry.name)) pending.push(full);
      } else if (isSidecarName(entry.name)) {
        yield full;
      }
    }
  }
}

module.exports = {
  sha256,
  isSidecarName,
  isInside,
  isClosedLostAndFound,
  writeFileAtomic,
  copyFileAtomic,
  makeYielder,
  walkSidecars,
};
