// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { toast } from 'sonner';
import App from '../../src/App';
import { ConfigManager } from '../../src/utils/configManager';
// The server's own filtering, so the fake API answers as the real one does
// @ts-expect-error plain CommonJS module without types
import { filterModels, sortModels } from '../../server-utils/modelQuery';

vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }), Toaster: () => null }));
vi.mock('../../src/components/ui/sonner', () => ({ Toaster: () => null }));

const pad = (i: number) => String(i).padStart(3, '0');
const makeModel = (i: number) => ({
  id: `m${pad(i)}`,
  name: `Model ${pad(i)}`,
  filePath: `lib/m${pad(i)}.${i % 2 ? '3mf' : 'stl'}`,
  modelUrl: `/models/lib/m${pad(i)}.${i % 2 ? '3mf' : 'stl'}`,
  tags: i < 5 ? ['rare'] : ['common'],
  category: 'Utility',
  license: '',
  isPrinted: i % 10 === 0,
  hidden: i >= 198,
  hasImages: true,
  created: '2024-01-01T00:00:00.000Z',
  lastModified: '2024-01-01T00:00:00.000Z',
  printSettings: { layerHeight: '', infill: '', nozzle: '' },
});

let library: any[];
let collections: any[];
let requests: URL[];
let saved: any[]; // bodies of POST /api/save-model
let collectionsFailure: string | null;

const json = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) }) as any;

function answer(url: URL, init?: RequestInit) {
  if (url.pathname === '/api/save-model') {
    const body = JSON.parse(String(init!.body));
    saved.push(body);
    // Kept, so that the next listing shows it
    const { id, filePath: _sidecar, ...changes } = body;
    library = library.map(m => (m.id === id ? { ...m, ...changes } : m));
    return json({ success: true });
  }
  if (url.pathname === '/api/models/delete') {
    const ids: string[] = JSON.parse(String(init!.body)).modelIds;
    library = library.filter(m => !ids.includes(m.id));
    return json({ success: true, deleted: ids.map(modelId => ({ modelId, type: 'json' })), errors: [] });
  }
  const query: Record<string, any> = {};
  for (const key of new Set(url.searchParams.keys())) {
    const all = url.searchParams.getAll(key);
    query[key] = all.length > 1 ? all : all[0];
  }
  const members = query.collectionId ? collections.find(c => c.id === query.collectionId)?.modelIds ?? [] : null;
  if (url.pathname === '/api/models') {
    const found = sortModels(filterModels(library, query, members), query.sort);
    const pageSize = Number(query.pageSize || 0);
    if (!pageSize) return json(found);
    const page = Number(query.page || 1);
    const start = (page - 1) * pageSize;
    return json({
      models: found.slice(start, start + pageSize),
      total: found.length,
      page,
      pageSize,
      totalPages: Math.ceil(found.length / pageSize),
      previous: start > 0 ? found[Math.min(start, found.length) - 1] : null,
    });
  }
  if (url.pathname === '/api/models/meta') {
    const scope = members ? filterModels(library, {}, members) : library;
    return json({ tags: Array.from(new Set(scope.flatMap((m: any) => m.tags))).sort() });
  }
  if (url.pathname === '/api/collections/cover-models') return json({ success: true, models: [] });
  if (url.pathname === '/api/collections') {
    return collectionsFailure
      ? json({ success: false, error: collectionsFailure }, 500)
      : json({ success: true, collections });
  }
  if (url.pathname === '/api/load-model') return json(library.find(m => m.id === url.searchParams.get('id')));
  if (url.pathname === '/api/model-errors') return json({ errors: [] });
  return json({ success: true });
}

beforeEach(() => {
  library = Array.from({ length: 200 }, (_, i) => makeModel(i));
  collections = [];
  requests = [];
  saved = [];
  collectionsFailure = null;
  vi.clearAllMocks();
  const stored = new Map<string, string>([['3d-model-muncher-ui-prefs', JSON.stringify({ defaultView: 'list' })]]);
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => { stored.set(key, String(value)); },
    removeItem: (key: string) => { stored.delete(key); },
  });
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.stubGlobal('fetch', vi.fn(async (input: any, init?: RequestInit) => {
    const url = new URL(String(input), 'http://app.test');
    requests.push(url);
    return answer(url, init);
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const modelRequests = () => requests.filter(u => u.pathname === '/api/models');
const lastModelRequest = () => modelRequests()[modelRequests().length - 1].searchParams;
const rows = () => screen.queryAllByTestId(/^row-/).map(row => row.getAttribute('data-testid')!.slice(4));
const select = (testId: string, value: string) =>
  fireEvent.change(screen.getByTestId(testId).closest('select')!, { target: { value } });

async function start() {
  render(<App />);
  // The release notes dialog covers the page until it is closed
  fireEvent.click(await screen.findByRole('button', { name: 'Close' }));
  await screen.findByTestId('row-m000');
}

describe('App with a server-paged library', () => {
  // jsdom has no layout, so this can only check that the height cap and scrolling are set
  it('keeps the release notes scrollable so Close stays reachable', async () => {
    render(<App />);
    expect(await screen.findByRole('alertdialog')).toHaveClass('max-h-[90vh]', 'overflow-y-auto');
  });

  it('asks for one page only and shows the server total', async () => {
    await start();
    expect(rows()).toHaveLength(60);
    expect(screen.getByText('198 models · page 1 of 4')).toBeInTheDocument();
    for (const url of modelRequests()) expect(url.searchParams.get('pageSize')).toBe('60');
    expect(lastModelRequest().get('showHidden')).toBe('false');
  });

  it('fetches the next page', async () => {
    await start();
    fireEvent.click(screen.getByRole('button', { name: /Next/ }));
    await screen.findByTestId('row-m060');
    expect(rows()).not.toContain('m000');
    expect(lastModelRequest().get('page')).toBe('2');
  });

  it('sends the filters to the server and starts again at page 1', async () => {
    await start();
    fireEvent.click(screen.getByRole('button', { name: /Next/ }));
    await screen.findByTestId('row-m060');

    fireEvent.change(screen.getByRole('textbox', { name: 'Search models' }), { target: { value: 'model 00' } });
    await waitFor(() => expect(rows()).toHaveLength(10));
    expect(lastModelRequest().get('search')).toBe('model 00');
    expect(lastModelRequest().get('page')).toBe('1');

    fireEvent.click(screen.getAllByText('rare')[0]);
    await waitFor(() => expect(rows()).toHaveLength(5));
    expect(lastModelRequest().getAll('tag')).toEqual(['rare']);

    select('filter-file-type-select', 'stl');
    await waitFor(() => expect(rows()).toEqual(['m000', 'm002', 'm004']));

    select('filter-print-status-select', 'printed');
    await waitFor(() => expect(rows()).toEqual(['m000']));

    select('filter-sort-select', 'name_desc');
    await waitFor(() => expect(lastModelRequest().get('sort')).toBe('name_desc'));
  });

  it('includes hidden models when Show Hidden is on', async () => {
    await start();
    fireEvent.click(screen.getAllByRole('switch')[0]);
    await screen.findByText('200 models · page 1 of 4');
    expect(lastModelRequest().get('showHidden')).toBeNull();
  });

  it('keeps the page when the details drawer is opened and closed', async () => {
    await start();
    fireEvent.click(screen.getByRole('button', { name: /Next/ }));
    fireEvent.click(await screen.findByTestId('row-m060'));
    const drawer = await screen.findByRole('dialog');
    const before = modelRequests().length;
    fireEvent.keyDown(drawer, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(rows()[0]).toBe('m060');
    expect(modelRequests()).toHaveLength(before);
  });

  it('selects only the page until asked for every matching model', async () => {
    await start();
    fireEvent.click(screen.getByTestId('selection-mode-enter-button'));
    fireEvent.click(screen.getByTitle('Select all visible models'));
    expect(screen.getByText('60 selected')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Select all 198 matching models' }));
    await screen.findByText('198 selected');
    expect(lastModelRequest().get('pageSize')).toBe('0');
    expect(lastModelRequest().get('showHidden')).toBe('false');
  });

  it('keeps a selection across pages and drops what a new filter excludes', async () => {
    await start();
    fireEvent.click(screen.getByTestId('selection-mode-enter-button'));
    fireEvent.click(screen.getByTestId('row-m000'));
    fireEvent.click(screen.getByRole('button', { name: /Next/ }));
    fireEvent.click(await screen.findByTestId('row-m060'));
    expect(screen.getByText('2 selected')).toBeInTheDocument();

    fireEvent.click(screen.getAllByText('rare')[0]);
    await screen.findByText('1 selected');
  });

  it('shows each collection card once, on the page where it sorts', async () => {
    collections = [{ id: 'c1', name: 'Model 100 and a bit', modelIds: [], tags: [] }];
    await start();
    select('filter-sort-select', 'name_asc');
    await waitFor(() => expect(lastModelRequest().get('sort')).toBe('name_asc'));
    expect(screen.queryByText('Model 100 and a bit', { selector: 'h3, div, span' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Next/ }));
    await screen.findByTestId('row-m060');
    expect(await screen.findAllByText('Model 100 and a bit')).not.toHaveLength(0);
  });

  it('filters by collection on the server', async () => {
    collections = [{ id: 'c1', name: 'Favourites', modelIds: ['m007', 'm199'], tags: [] }];
    await start();
    select('filter-collection-select', 'c1');
    await waitFor(() => expect(rows()).toEqual(['m007']));
    expect(lastModelRequest().get('collectionId')).toBe('c1');
  });

  it('loads every member, hidden ones included, in a collection view', async () => {
    collections = [{ id: 'c1', name: 'Favourites', modelIds: ['m007', 'm199'], tags: [] }];
    await start();
    fireEvent.click(screen.getByText('Collections', { selector: 'div' }));
    fireEvent.click(await screen.findByRole('button', { name: /Favourites/ }));
    await waitFor(() => expect(rows().length + screen.queryAllByText(/^Model (007|199)$/).length).toBeGreaterThan(1));
    expect(await screen.findByText('2 items')).toBeInTheDocument();
    expect(requests.some(u => u.pathname === '/api/models' && u.searchParams.get('collectionId') === 'c1' && u.searchParams.get('pageSize') === '0')).toBe(true);
  });

  it('shows every member even when default filters are configured', async () => {
    collections = [{ id: 'c1', name: 'Favourites', modelIds: ['m007', 'm010'], tags: [] }];
    const config = ConfigManager.getDefaultConfig();
    config.filters = { ...config.filters, defaultPrintStatus: 'printed' };
    localStorage.setItem('3d-model-muncher-config', JSON.stringify(config));
    localStorage.setItem('3d-model-muncher-ui-prefs', JSON.stringify({ defaultView: 'list' }));

    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Close' }));
    await screen.findByTestId('row-m000'); // printed, so in the filtered library
    fireEvent.click(screen.getByText('Collections', { selector: 'div' }));
    fireEvent.click(await screen.findByRole('button', { name: /Favourites/ }));
    expect(await screen.findByText('2 items')).toBeInTheDocument();
  });

  it('has the server re-read the disk when Refresh is chosen', async () => {
    await start();
    fireEvent.click(screen.getByText('Refresh'));
    await waitFor(() => expect(requests.map(u => u.pathname)).toContain('/api/rebuild-index'));
  });

  it('loads the whole library only for Settings', async () => {
    await start();
    const unpaged = () => modelRequests().filter(u => u.searchParams.get('pageSize') === '0');
    expect(unpaged()).toHaveLength(0);
    fireEvent.click(screen.getByText('File Check', { selector: 'div' }));
    await waitFor(() => expect(unpaged()).toHaveLength(1));
    expect(unpaged()[0].searchParams.get('showHidden')).toBeNull();
  });
});

/** Keep back the answers to matching requests until released. */
function holdBack(matches: (url: URL) => boolean) {
  const waiting: Array<() => void> = [];
  const server = globalThis.fetch;
  vi.stubGlobal('fetch', vi.fn((input: any, init?: RequestInit) => {
    const response = server(input, init);
    if (!matches(new URL(String(input), 'http://app.test'))) return response;
    return new Promise<Response>(resolve => waiting.push(() => resolve(response)));
  }));
  return {
    count: () => waiting.length,
    release: () => act(async () => {
      waiting.splice(0).forEach(send => send());
      await new Promise(resolve => setTimeout(resolve, 0));
    }),
  };
}

const unpagedList = (url: URL) => url.pathname === '/api/models' && url.searchParams.get('pageSize') === '0';
const enterSelectionMode = () => fireEvent.click(screen.getByTestId('selection-mode-enter-button'));
const selectVisible = () => fireEvent.click(screen.getByTitle('Select all visible models'));
const goToPage = async (name: RegExp | string, firstRow: string) => {
  fireEvent.click(screen.getByRole('button', { name }));
  await screen.findByTestId(`row-${firstRow}`);
};

describe('App paging guards', () => {
  it('drops a page that arrives after a newer one was asked for', async () => {
    await start();
    const second = holdBack(url => url.searchParams.get('page') === '2');
    fireEvent.click(screen.getByRole('button', { name: '2' }));
    await goToPage('3', 'm120');
    expect(second.count()).toBe(1);

    await second.release();
    expect(rows()[0]).toBe('m120');
  });

  it.each([
    ['the filters changed', () => fireEvent.click(screen.getAllByText('rare')[0]), '5 selected'],
    ['Deselect all', () => fireEvent.click(screen.getByTitle('Deselect all models')), '0 selected'],
  ])('ignores a late "select all matching" after %s', async (_when, change, count) => {
    await start();
    enterSelectionMode();
    selectVisible();
    const all = holdBack(unpagedList);
    fireEvent.click(screen.getByRole('button', { name: 'Select all 198 matching models' }));
    change();
    await screen.findByText(count);

    await all.release();
    expect(screen.getByText(count)).toBeInTheDocument();
  });

  it('re-reads models selected on other pages before bulk editing them', async () => {
    await start();
    enterSelectionMode();
    fireEvent.click(screen.getByTestId('row-m000'));
    // Changed by someone else after page 1 was loaded
    library[0] = { ...library[0], tags: ['rare', 'added-elsewhere'] };
    await goToPage(/Next/, 'm060');
    fireEvent.click(screen.getByTestId('row-m060'));

    fireEvent.click(screen.getByTestId('selection-mode-edit-button'));
    fireEvent.click(await screen.findByRole('button', { name: 'Tags' }));
    const input = screen.getByPlaceholderText('Add a tag...');
    fireEvent.change(input, { target: { value: 'new' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.click(screen.getAllByRole('button', { name: 'Save Changes' })[0]);

    await waitFor(() => expect(saved).toHaveLength(2));
    expect(saved.find(body => body.id === 'm000').tags).toEqual(['rare', 'added-elsewhere', 'new']);
  }, 20000);

  it('keeps the selection when a bulk save partly fails, and reports success after the retry', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const server = globalThis.fetch;
    let broken = true;
    vi.stubGlobal('fetch', vi.fn(async (input: any, init?: RequestInit) =>
      broken && String(input).endsWith('/api/save-model') && JSON.parse(String(init!.body)).id === 'm001'
        ? json({ success: false, error: 'disk full' }, 500)
        : server(input, init)));
    await start();
    enterSelectionMode();
    selectVisible();

    fireEvent.click(screen.getByTestId('selection-mode-edit-button'));
    fireEvent.click(await screen.findByRole('button', { name: 'Tags' }));
    const input = screen.getByPlaceholderText('Add a tag...');
    fireEvent.change(input, { target: { value: 'new' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.click(screen.getAllByRole('button', { name: 'Save Changes' })[0]);

    await screen.findByText('Saved 59 of 60, 1 failed');
    expect(toast).not.toHaveBeenCalledWith('Updated 60 models', expect.anything());
    fireEvent.click(screen.getByTestId('bulk-save-close'));
    expect(screen.getByText('60 selected')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('selection-mode-edit-button'));
    broken = false;
    saved = [];
    fireEvent.click(await screen.findByRole('button', { name: 'Tags' }));
    fireEvent.change(screen.getByPlaceholderText('Add a tag...'), { target: { value: 'newer' } });
    fireEvent.keyDown(screen.getByPlaceholderText('Add a tag...'), { key: 'Enter' });
    fireEvent.click(screen.getAllByRole('button', { name: 'Save Changes' })[0]);

    await waitFor(() => expect(toast).toHaveBeenCalledWith('Updated 60 models', expect.anything()));
    expect(screen.queryByTestId('selection-mode-edit-button')).not.toBeInTheDocument();
    // The models that were saved the first time kept their first tag
    expect(saved.find(body => body.id === 'm000').tags).toEqual(['rare', 'new', 'newer']);
    expect(saved.find(body => body.id === 'm001').tags).toEqual(['rare', 'newer']);
  }, 20000);

  it('takes models that no longer match the filter off the grid after a bulk save', async () => {
    await start();
    fireEvent.click(screen.getAllByText('rare')[0]);
    await waitFor(() => expect(rows()).toHaveLength(5));
    enterSelectionMode();
    selectVisible();

    fireEvent.click(screen.getByTestId('selection-mode-edit-button'));
    fireEvent.click(await screen.findByRole('button', { name: 'Tags' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByText('rare'));
    fireEvent.click(screen.getAllByRole('button', { name: 'Save Changes' })[0]);

    await waitFor(() => expect(toast).toHaveBeenCalledWith('Updated 5 models', expect.anything()));
    await waitFor(() => expect(rows()).toHaveLength(0));
    expect(screen.getAllByText('No items found').length).toBeGreaterThan(0);
  }, 20000);

  it('does not open bulk edit when the other pages cannot be re-read', async () => {
    await start();
    enterSelectionMode();
    fireEvent.click(screen.getByTestId('row-m000'));
    await goToPage(/Next/, 'm060');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const server = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn(async (input: any, init?: RequestInit) =>
      unpagedList(new URL(String(input), 'http://app.test')) ? json({}, 500) : server(input, init)));

    fireEvent.click(screen.getByTestId('selection-mode-edit-button'));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Could not load the selected models', expect.anything()));
    expect(screen.queryByRole('button', { name: 'Save Changes' })).not.toBeInTheDocument();
  });

  it('adds the page to the selection on "Select all", keeping other pages', async () => {
    await start();
    enterSelectionMode();
    fireEvent.click(screen.getByTestId('row-m000'));
    await goToPage(/Next/, 'm060');
    selectVisible();
    expect(screen.getByText('61 selected')).toBeInTheDocument();
  });

  it('scrolls the grid, not the sidebar, to the top on a page change', async () => {
    await start();
    const viewports = Array.from(document.querySelectorAll('[data-radix-scroll-area-viewport]'));
    const grid = viewports.find(v => v.contains(screen.getByTestId('row-m000')))!;
    const others = viewports.filter(v => v !== grid);
    expect(others.length).toBeGreaterThan(0);
    // jsdom has no layout, so give each a position to lose
    viewports.forEach(v => Object.defineProperty(v, 'scrollTop', { value: 500, writable: true }));

    fireEvent.click(screen.getByRole('button', { name: /Next/ }));
    expect(grid.scrollTop).toBe(0);
    others.forEach(v => expect(v.scrollTop).toBe(500));
  });

  it('moves back to the last page when the library shrinks under it', async () => {
    await start();
    await goToPage('4', 'm180');
    library = library.slice(0, 100);
    fireEvent.click(screen.getByText('Refresh'));
    await screen.findByText('100 models · page 2 of 2');
    await screen.findByTestId('row-m060');
  });

  it('sends one search request once typing pauses', async () => {
    await start();
    const box = screen.getByRole('textbox', { name: 'Search models' });
    for (const value of ['m', 'mo', 'model 00']) fireEvent.change(box, { target: { value } });
    await waitFor(() => expect(rows()).toHaveLength(10));
    const searches = modelRequests().map(u => u.searchParams.get('search')).filter(Boolean);
    expect(searches).toEqual(['model 00']);
  });

  it('takes deleted models off the page without waiting for the reload', async () => {
    await start();
    enterSelectionMode();
    fireEvent.click(screen.getByTestId('row-m000'));
    fireEvent.click(screen.getByTestId('selection-mode-delete-button'));
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const reload = holdBack(url => url.pathname === '/api/models');
    fireEvent.click(screen.getByRole('button', { name: 'Delete Metadata Only' }));

    await screen.findByText('197 models · page 1 of 4');
    expect(rows()).not.toContain('m000');
    await waitFor(() => expect(reload.count()).toBeGreaterThan(0));
  });
});

describe('App with collections', () => {
  const banner = () => screen.queryByTestId('collections-error');
  const collectionsChanged = () => act(async () => { window.dispatchEvent(new Event('collection-updated')); });

  it('says why the collections could not be read, until they can be', async () => {
    collectionsFailure = 'collections.json is damaged';
    await start();
    expect(await screen.findByTestId('collections-error')).toHaveTextContent('collections.json is damaged');

    collectionsFailure = null;
    await collectionsChanged();
    await waitFor(() => expect(banner()).not.toBeInTheDocument());

    collectionsFailure = 'damaged again';
    await collectionsChanged();
    expect(await screen.findByTestId('collections-error')).toHaveTextContent('damaged again');
  });

  it('keeps showing and selecting members with Show Hidden off', async () => {
    collections = [{ id: 'c1', name: 'Favourites', modelIds: ['m007', 'm010', 'm199'], tags: [] }];
    library[7].inCollection = true;
    library[10].inCollection = true;
    await start(); // m199 is hidden by hand, the others only as members
    fireEvent.click(screen.getByText('Collections', { selector: 'div' }));
    fireEvent.click(await screen.findByRole('button', { name: /Favourites/ }));
    await screen.findByText('Model 199');
    enterSelectionMode();
    selectVisible();
    expect(screen.getByText('3 selected')).toBeInTheDocument();

    fireEvent.click(screen.getAllByRole('switch')[0]);

    await waitFor(() => expect(screen.queryByText('Model 199')).not.toBeInTheDocument());
    expect(screen.getByText('Model 007')).toBeInTheDocument();
    expect(screen.getByText('Model 010')).toBeInTheDocument();
    expect(screen.getByText('2 selected')).toBeInTheDocument();
  });
});
