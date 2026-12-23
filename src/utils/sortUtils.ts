export type SortKey = 'none' | 'modified_desc' | 'modified_asc' | 'name_asc' | 'name_desc';

export const getModelTimestamp = (m: any): number => {
  const v = m?.lastModified || m?.created || '';
  const t = Date.parse(v || '');
  return isNaN(t) ? 0 : t;
};

export const sortModels = (models: any[], sortBy: SortKey = 'none') => {
  if (!sortBy || sortBy === 'none') return models;
  const copy = models.slice();
  switch (sortBy) {
    case 'modified_desc':
      copy.sort((a, b) => getModelTimestamp(b) - getModelTimestamp(a));
      break;
    case 'modified_asc':
      copy.sort((a, b) => getModelTimestamp(a) - getModelTimestamp(b));
      break;
    case 'name_asc':
      copy.sort((a, b) => (a?.name || '').localeCompare(b?.name || ''));
      break;
    case 'name_desc':
      copy.sort((a, b) => (b?.name || '').localeCompare(a?.name || ''));
      break;
    default:
      break;
  }
  return copy;
};

// Collections have similar fields (name, created, lastModified); provide a parallel sorter
export const getCollectionTimestamp = (c: any): number => {
  const v = c?.lastModified || c?.created || '';
  const t = Date.parse(v || '');
  return isNaN(t) ? 0 : t;
};

export const sortCollections = (collections: any[], sortBy: SortKey = 'none') => {
  if (!sortBy || sortBy === 'none') return collections;
  const copy = collections.slice();
  switch (sortBy) {
    case 'modified_desc':
      copy.sort((a, b) => getCollectionTimestamp(b) - getCollectionTimestamp(a));
      break;
    case 'modified_asc':
      copy.sort((a, b) => getCollectionTimestamp(a) - getCollectionTimestamp(b));
      break;
    case 'name_asc':
      copy.sort((a, b) => (a?.name || '').localeCompare(b?.name || ''));
      break;
    case 'name_desc':
      copy.sort((a, b) => (b?.name || '').localeCompare(a?.name || ''));
      break;
    default:
      break;
  }
  return copy;
};

/**
 * Compare two named, dated items (models or collections) for a sort order.
 * Must match `sortModels` in server-utils/modelQuery.js.
 */
export const compareBySort = (a: any, b: any, sortBy: SortKey): number => {
  const byName = () => (a?.name || '').localeCompare(b?.name || '');
  switch (sortBy) {
    case 'name_asc':
      return byName();
    case 'name_desc':
      return -byName();
    case 'modified_asc':
      return getModelTimestamp(a) - getModelTimestamp(b) || byName();
    case 'modified_desc':
      return getModelTimestamp(b) - getModelTimestamp(a) || byName();
    default:
      return 0;
  }
};

/**
 * The collection cards belonging on one page of a server-paged, sorted library:
 * those sorting after the previous page's last model and not after this page's.
 * Unsorted, every page leads with all of them.
 */
export const collectionsOnPage = <C,>(
  collections: C[],
  page: { models: unknown[]; page: number; totalPages: number; previous?: unknown } | null,
  sortBy: SortKey
): C[] => {
  if (sortBy === 'none') return collections;
  if (!page) return [];
  const last = page.models[page.models.length - 1];
  return collections.filter(c =>
    (page.page <= 1 || !page.previous || compareBySort(c, page.previous, sortBy) > 0) &&
    (page.page >= page.totalPages || !last || compareBySort(c, last, sortBy) <= 0)
  );
};
