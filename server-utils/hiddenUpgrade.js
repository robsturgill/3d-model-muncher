/**
 * One-time bookkeeping for libraries made when collections wrote `hidden: true`
 * into the sidecars of their members. Membership is now computed from
 * collections.json (see `inCollection` in server.js), and `hidden` means only
 * "hidden by hand".
 *
 * The two kinds of flag look the same, so nothing is ever un-hidden and no
 * sidecar is written:
 *   - hidden and in a collection: the model is out of the grid because it is a
 *     member. The sidecar keeps `hidden: true`, since it may also be a manual
 *     hide. It is only listed in the marker.
 *   - hidden and in no collection: left alone.
 *
 * Known ambiguity: a model that was both hidden by hand and in a collection, or
 * that only carries a leftover flag from a collection, returns to the grid only
 * when the user removes it from its collections AND un-hides it.
 *
 * `<models>/.munchie-hidden-upgrade.json` records that this ran and which members
 * carried the flag, so it runs once and the upgrade can be audited.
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
    return JSON.parse(raw);
  } catch {
    return {}; // damaged, but it did run: do not run again
  }
}

const isDone = (root) => fs.existsSync(markerPath(root));

/**
 * Record the members that carry `hidden: true`, once. Writes nothing but the marker.
 * @param {object} options
 * @param {string} options.root - models folder
 * @param {() => Array<{id: string, jsonPath: string}>} options.candidates - hidden models that are in a collection
 * @returns {object | null} the marker written, or null when it had run before
 */
function run({ root, candidates }) {
  if (isDone(root)) return null;
  const relative = (file) => path.relative(root, file).replace(/\\/g, '/');
  const marker = {
    version: 2,
    upgradedAt: new Date().toISOString(),
    // Members whose sidecar says hidden=true; left as they were
    keptHidden: candidates().map(({ id, jsonPath }) => ({ path: relative(jsonPath), id })),
  };
  writeFileAtomic(markerPath(root), JSON.stringify(marker, null, 2));
  console.log(`[hidden-upgrade] ${marker.keptHidden.length} collection member(s) carry hidden=true in their sidecar; ` +
    `left unchanged (they may have been hidden by hand). No sidecar was modified. Listed in ${MARKER_NAME}.`);
  return marker;
}

module.exports = { MARKER_NAME, isDone, readMarker, run };
