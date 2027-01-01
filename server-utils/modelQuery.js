/**
 * Filtering and ordering of index entries for GET /api/models.
 *
 * The sort order must match `compareBySort` in src/utils/sortUtils.ts: the UI
 * uses it to place collection cards between the models of a page.
 */

/** A query parameter that may be repeated, as an array. */
const asList = (value) => (value === undefined ? [] : [].concat(value)).filter(v => typeof v === 'string');

const normalizePath = (p) => String(p || '').replace(/\\/g, '/').toLowerCase();

const text = (value) => (typeof value === 'string' && value !== 'all' ? value : '');

/**
 * @param models index entries (not modified)
 * @param query request query
 * @param memberIds ids in the collection named by `collectionId`, or null
 */
function filterModels(models, query, memberIds) {
  const { search, category, printStatus, license, fileType, tags, tag, showHidden, showMissingImages, ids, filePath } = query;
  const tests = [];

  if (ids !== undefined) {
    const wanted = new Set(asList(ids));
    tests.push(m => wanted.has(m.id));
  }
  if (filePath !== undefined) {
    const wanted = new Set(asList(filePath).map(normalizePath));
    tests.push(m => wanted.has(normalizePath(m.filePath)));
  }
  if (memberIds) {
    const members = new Set(memberIds);
    tests.push(m => members.has(m.id));
  }
  // Models hidden by hand and collection members are included unless the caller
  // opts out: the client needs members for collection views and covers.
  if (showHidden === 'false') tests.push(m => !m.hidden && !m.inCollection);
  if (showMissingImages === 'true') tests.push(m => !m.hasImages);

  // search — matches name or tags
  const q = typeof search === 'string' ? search.toLowerCase().trim() : '';
  if (q) {
    tests.push(m =>
      (m.name || '').toLowerCase().includes(q) ||
      (m.tags || []).some(t => String(t).toLowerCase().includes(q))
    );
  }

  const wantedCategory = text(category).toLowerCase();
  if (wantedCategory) tests.push(m => (m.category || '').toLowerCase() === wantedCategory);

  if (printStatus === 'printed') tests.push(m => m.isPrinted);
  else if (printStatus === 'unprinted' || printStatus === 'not-printed') tests.push(m => !m.isPrinted);

  const wantedLicense = text(license);
  if (wantedLicense) tests.push(m => m.license === wantedLicense);

  const ext = text(fileType).toLowerCase();
  if (ext) tests.push(m => (m.filePath || m.modelUrl || '').toLowerCase().endsWith('.' + ext));

  // AND logic. `tag` is repeatable and keeps commas; `tags` is comma-separated.
  const wantedTags = [
    ...asList(tag),
    ...(typeof tags === 'string' ? tags.split(',') : []),
  ].map(t => t.trim().toLowerCase()).filter(Boolean);
  if (wantedTags.length > 0) {
    tests.push(m => {
      const own = (m.tags || []).map(t => String(t).toLowerCase());
      return wantedTags.every(t => own.includes(t));
    });
  }

  return models.filter(m => tests.every(test => test(m)));
}

const timestamp = (m) => {
  const t = Date.parse(m.lastModified || m.created || '');
  return isNaN(t) ? 0 : t;
};

const byName = (a, b) => (a.name || '').localeCompare(b.name || '');

/** Sort in place; `none` and unknown keys keep the index order. */
function sortModels(models, sortKey) {
  switch (sortKey) {
    case 'name_asc':
      return models.sort(byName);
    case 'name_desc':
      return models.sort((a, b) => byName(b, a));
    case 'modified_asc':
    case 'modified_desc': {
      const direction = sortKey === 'modified_asc' ? 1 : -1;
      // Parse each date once: large libraries compare each entry many times
      const times = new Map(models.map(m => [m, timestamp(m)]));
      return models.sort((a, b) => (times.get(a) - times.get(b)) * direction || byName(a, b));
    }
    default:
      return models;
  }
}

module.exports = { filterModels, sortModels };
