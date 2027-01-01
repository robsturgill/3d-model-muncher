/**
 * Containment for paths that come from a request or a backup. Use the returned
 * value for the file system call, never the input.
 *
 * A linked folder that leads out of the root is refused: the library does not
 * list what is inside one. A linked file is followed, as it is listed. Code
 * that writes in place must refuse a linked file itself (see isLink).
 */

const fs = require('fs');
const path = require('path');
const { isInside } = require('./fsUtils');

// Every folder in a path is looked at, synchronously, so what a request can ask
// for is bounded. No file system takes a longer path than this (PATH_MAX), and
// no library nests this deep.
const MAX_PATH_LENGTH = 4096;
const MAX_PATH_SEGMENTS = 256;

/** Whether `value` is a string too long or too deep to be looked at. */
function isOversizedPath(value) {
  if (typeof value !== 'string') return false;
  // The length first, so that a huge string is not even split
  return value.length > MAX_PATH_LENGTH || value.split(/[\\/]+/).filter(Boolean).length > MAX_PATH_SEGMENTS;
}

/** Whether `file` is itself a link, which may lead nowhere yet. */
function isLink(file) {
  try {
    return fs.lstatSync(file).isSymbolicLink();
  } catch (e) {
    if (e.code === 'ENOENT') return false;
    throw e;
  }
}

/**
 * `requested` (relative to `root`, or absolute) as an absolute path inside
 * `root`, or null when it is not one.
 * @param {string} root
 * @param {unknown} requested
 * @param {{ allowRoot?: boolean }} [options] - whether the root itself counts
 * @returns {string | null}
 */
function resolveInside(root, requested, { allowRoot = false } = {}) {
  // The length first: resolving a huge string is work too
  if (typeof requested !== 'string' || requested.length > MAX_PATH_LENGTH || requested.includes('\0')) return null;
  const base = path.resolve(root);
  const full = path.resolve(base, requested);
  if (full === base) return allowRoot ? base : null;
  const prefix = base.endsWith(path.sep) ? base : base + path.sep;
  // Keep this a plain startsWith on the resolved value: CodeQL reads it as the guard
  if (!full.startsWith(prefix)) return null;
  // Depth counts below the root, however the request wrote the path
  if (full.length > MAX_PATH_LENGTH || isOversizedPath(full.slice(prefix.length))) return null;
  return linkedOut(base, full) ? null : full;
}

// Whether the deepest folder on the way to `full` (itself included) is really
// somewhere outside `base`. Walked from the top, once, up to the first name that
// is not a folder: what is missing cannot be a link.
function linkedOut(base, full) {
  let deepest = base;
  let end = base.endsWith(path.sep) ? base.length - 1 : base.length;
  try {
    while (end < full.length) {
      const next = full.indexOf(path.sep, end + 1);
      end = next === -1 ? full.length : next;
      const folder = full.slice(0, end);
      if (!fs.statSync(folder).isDirectory()) break;
      deepest = folder;
    }
  } catch (e) {
    // Nothing by that name, or one too long to exist. Otherwise we cannot tell
    if (!['ENOENT', 'ENOTDIR', 'ENAMETOOLONG'].includes(e.code)) return true;
  }
  if (deepest === base) return false;
  try {
    const real = fs.realpathSync(deepest);
    const realBase = fs.realpathSync(base);
    return real !== realBase && !isInside(realBase, real);
  } catch {
    return true;
  }
}

module.exports = { resolveInside, isOversizedPath, isLink };
