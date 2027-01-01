import type { FilterState } from './filterUtils';
import type { SortKey } from './sortUtils';

/** Models per page in the library grid. Divides evenly into 1–6 columns. */
export const PAGE_SIZE = 60;

export type ModelFilters = FilterState & { sortBy?: string };

export interface ModelPage<T> {
  models: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  /** The model just before this page in sort order, for placing collection cards */
  previous?: { name?: string; created?: string; lastModified?: string } | null;
}

/**
 * The `GET /api/models` URL for a set of sidebar filters. `pageSize` 0 asks for
 * every match as a plain array.
 */
export function buildModelsUrl(filters: ModelFilters, page: number, pageSize: number): string {
  const params = new URLSearchParams();
  const search = (filters.search || '').trim();
  if (search) params.set('search', search);
  const set = (key: string, value?: string) => {
    if (value && value !== 'all') params.set(key, value);
  };
  set('category', filters.category);
  set('printStatus', filters.printStatus);
  set('license', filters.license);
  set('fileType', filters.fileType?.toLowerCase());
  set('collectionId', filters.collectionId);
  (filters.tags || []).forEach(tag => params.append('tag', tag));
  if (!filters.showHidden) params.set('showHidden', 'false');
  if (filters.showMissingImages) params.set('showMissingImages', 'true');
  const sort = (filters.sortBy || 'none') as SortKey;
  if (sort !== 'none') params.set('sort', sort);
  if (pageSize > 0) params.set('page', String(page));
  params.set('pageSize', String(pageSize));
  return `/api/models?${params.toString()}`;
}

/** The list entries of the given model files, without loading the whole library. */
export async function fetchModelsByPath(filePaths: string[]): Promise<any[]> {
  const found: any[] = [];
  // In batches, to keep each URL a reasonable length
  for (let i = 0; i < filePaths.length; i += 40) {
    const params = new URLSearchParams();
    filePaths.slice(i, i + 40).forEach(p => params.append('filePath', p));
    const response = await fetch(`/api/models?${params.toString()}&pageSize=0`);
    if (response.ok) found.push(...(await response.json()));
  }
  return found;
}
