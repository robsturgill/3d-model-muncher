/**
 * Containment for paths that come from a request or a backup. Use the returned
 * value for the file system call, never the input.
 *
 * A linked folder that leads out of the root is refused: the library does not
 * list what is inside one. A linked file is followed, as it is listed.
 */

const fs = require('fs');
const path = require('path');
const { isInside } = require('./fsUtils');

/**
 * `requested` (relative to `root`, or absolute) as an absolute path inside
 * `root`, or null when it is not one.
 * @param {string} root
 * @param {unknown} requested
 * @param {{ allowRoot?: boolean }} [options] - whether the root itself counts
 * @returns {string | null}
 */
function resolveInside(root, requested, { allowRoot = false } = {}) {
  if (typeof requested !== 'string' || requested.includes('\0')) return null;
  const base = path.resolve(root);
  const full = path.resolve(base, requested);
  if (full === base) return allowRoot ? base : null;
  const prefix = base.endsWith(path.sep) ? base : base + path.sep;
  // Keep this a plain startsWith on the resolved value: CodeQL reads it as the guard
  if (!full.startsWith(prefix)) return null;
  return linkedOut(base, full) ? null : full;
}

const isFolder = (file) => {
  try { return fs.statSync(file).isDirectory(); } catch { return false; }
};

// Whether the folder `full` is, or the one holding it, is really somewhere
// outside `base`. Only the nearest one that exists matters: what is missing
// cannot be a link.
function linkedOut(base, full) {
  const start = isFolder(full) ? full : path.dirname(full);
  for (let dir = start; dir !== base && isInside(base, dir); dir = path.dirname(dir)) {
    let real;
    try {
      real = fs.realpathSync(dir);
    } catch (e) {
      if (e.code === 'ENOENT' || e.code === 'ENOTDIR') continue;
      return true;
    }
    const realBase = fs.realpathSync(base);
    return real !== realBase && !isInside(realBase, real);
  }
  return false;
}

module.exports = { resolveInside };
