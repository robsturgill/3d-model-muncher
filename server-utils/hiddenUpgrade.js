/**
 * One-time upgrade of libraries made when collections wrote `hidden: true` into
 * the sidecars of their members. Membership is now worked out from
 * collections.json, and `hidden` means only "hidden by hand".
 *
 * The two kinds of flag look the same, so only this rule is safe:
 *   - hidden and in a collection: the flag is taken to be the collection's and
 *     is cleared. The model stays out of the grid because it is a member.
 *   - hidden and in no collection: left alone.
 * No model becomes visible by upgrading.
 *
 * `<models>/.munchie-hidden-upgrade.json` records that the upgrade ran and which
 * sidecars it changed. Without it a later start would clear flags the user has
 * set on members since.
 */

const fs = require('fs');
const path = require('path');
const { writeFileAtomic } = require('./fsUtils');

const MARKER_NAME = '.munchie-hidden-upgrade.json';
const markerPath = (root) => path.join(root, MARKER_NAME);

/** The record of an upgrade that ran here, or null. */
function readMarker(root) {
  let raw;
  try {
    raw = fs.readFileSync(markerPath(root), 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
  try {
    const marker = JSON.parse(raw);
    return { ...marker, cleared: marker.cleared || [], pending: marker.pending || [] };
  } catch {
    return { cleared: [], pending: [] }; // damaged, but it did run: change nothing more
  }
}

const isDone = (root) => fs.existsSync(markerPath(root));

/**
 * Run the upgrade, or finish the sidecars it could not write last time.
 * @param {object} options
 * @param {string} options.root - models folder
 * @param {() => string[]} options.candidates - sidecars that are hidden and in a collection
 * @param {(file: string) => string | null} options.clear - clear one flag; returns the model id
 */
function run({ root, candidates, clear }) {
  let marker = readMarker(root);
  if (marker && marker.pending.length === 0) return;
  const relative = (file) => path.relative(root, file).replace(/\\/g, '/');
  const save = () => writeFileAtomic(markerPath(root), JSON.stringify(marker, null, 2));
  if (!marker) {
    marker = { version: 1, upgradedAt: new Date().toISOString(), cleared: [], pending: candidates().map(relative) };
  }
  save(); // before the first change, so an interrupted run is finished, not repeated

  const failed = [];
  for (const file of marker.pending) {
    try {
      const id = clear(path.join(root, file));
      if (id) marker.cleared.push({ path: file, id });
    } catch (e) {
      if (e.code !== 'ENOENT') {
        console.warn(`[hidden-upgrade] Could not update ${file}:`, e.message);
        failed.push(file);
      }
    }
  }
  marker.pending = failed;
  save();
  if (marker.cleared.length > 0) {
    console.log(`[hidden-upgrade] ${marker.cleared.length} collection member(s) no longer carry hidden=true; ` +
      `they stay out of the grid as members. Listed in ${MARKER_NAME}.`);
  }
}

module.exports = { MARKER_NAME, isDone, readMarker, run };
