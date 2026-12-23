// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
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

const json = (body: unknown) => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) }) as any;

function answer(url: URL) {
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
  if (url.pathname === '/api/collections') return json({ success: true, collections });
  if (url.pathname === '/api/load-model') return json(library.find(m => m.id === url.searchParams.get('id')));
  if (url.pathname === '/api/model-errors') return json({ errors: [] });
  return json({ success: true });
}

beforeEach(() => {
  library = Array.from({ length: 200 }, (_, i) => makeModel(i));
  collections = [];
  requests = [];
  const stored = new Map<string, string>([['3d-model-muncher-ui-prefs', JSON.stringify({ defaultView: 'list' })]]);
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => { stored.set(key, String(value)); },
    removeItem: (key: string) => { stored.delete(key); },
  });
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.stubGlobal('fetch', vi.fn(async (input: any) => {
    const url = new URL(String(input), 'http://app.test');
    requests.push(url);
    return answer(url);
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
