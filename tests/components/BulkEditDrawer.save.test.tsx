// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { toast } from 'sonner';
import { BulkEditDrawer } from '../../src/components/BulkEditDrawer';
import type { Model } from '../../src/types/model';
import { RendererPool } from '../../src/utils/rendererPool';

import { BULK_SAVE_TIMEOUT_MS } from '../../src/constants/bulkSave';

vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));

const makeModel = (i: number) => ({
  id: `m${i}`,
  name: `Model ${i}`,
  filePath: `lib/m${i}.3mf`,
  modelUrl: `/models/lib/m${i}.3mf`,
  tags: [`own${i}`, 'shared'],
  designer: `designer ${i}`,
  isPrinted: false,
  hidden: false,
}) as unknown as Model;

interface Call { body: any; signal?: AbortSignal | null; ok: () => Promise<void>; fail: (error?: string) => Promise<void>; drop: () => Promise<void> }
let calls: Call[];
let answered: number;
let peak: number;

beforeEach(() => {
  calls = [];
  answered = 0;
  peak = 0;
  let open = 0;
  vi.mocked(toast).mockClear();
  vi.mocked(toast.error).mockClear();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.stubGlobal('fetch', vi.fn((_url: string, init: RequestInit) => new Promise((resolve, reject) => {
    peak = Math.max(peak, ++open);
    const settle = (finish: () => void) => act(async () => { open--; finish(); await new Promise(r => setTimeout(r, 0)); });
    // As the real fetch does, an aborted request rejects
    init.signal?.addEventListener('abort', () => { open--; reject(new DOMException('The operation was aborted.', 'AbortError')); });
    calls.push({
      body: JSON.parse(String(init.body)),
      signal: init.signal,
      ok: () => settle(() => resolve({ ok: true, status: 200, json: async () => ({ success: true }) })),
      fail: (error = 'disk full') => settle(() => resolve({ ok: false, status: 500, json: async () => ({ success: false, error }) })),
      drop: () => settle(() => reject(new TypeError('Failed to fetch'))),
    });
  })));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function setup(count: number) {
  const props = {
    models: Array.from({ length: count }, (_, i) => makeModel(i)),
    isOpen: true,
    onClose: vi.fn(),
    onBulkUpdate: vi.fn(),
    onBulkSaved: vi.fn(),
    categories: [],
  };
  const view = render(<BulkEditDrawer {...props} />);
  return { props, view };
}

function addTag(tag: string) {
  fireEvent.click(screen.getByRole('button', { name: 'Tags' }));
  const input = screen.getByPlaceholderText('Add a tag...');
  fireEvent.change(input, { target: { value: tag } });
  fireEvent.keyDown(input, { key: 'Enter' });
}
const save = () => act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Save Changes' })[0]); });
const click = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
/** Answer every unanswered request, including the ones started by answering. */
async function answerAll(answer: (call: Call, index: number) => Promise<void> = call => call.ok()) {
  for (; answered < calls.length; answered++) await answer(calls[answered], answered);
}
const unload = () => {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};

describe('BulkEditDrawer saving', () => {
  it('stays open and counts progress, saving at most 4 at a time', async () => {
    const { props } = setup(10);
    addTag('new');
    await save();

    expect(screen.getByText('Saving 0 of 10')).toBeInTheDocument();
    expect(calls).toHaveLength(4);
    await calls[0].ok();
    await calls[1].ok();
    answered = 2;
    expect(screen.getByText('Saving 2 of 10')).toBeInTheDocument();
    expect(props.onClose).not.toHaveBeenCalled();
    expect(props.onBulkUpdate).not.toHaveBeenCalled();

    await answerAll();
    expect(calls).toHaveLength(10);
    expect(peak).toBe(4);
  });

  it('gives the progress bar a name and a value', async () => {
    setup(4);
    addTag('new');
    await save();
    const bar = screen.getByRole('progressbar', { name: 'Bulk save progress' });
    expect(bar).toHaveAttribute('aria-valuenow', '0');
    await calls[0].ok();
    answered = 1;
    expect(bar).toHaveAttribute('aria-valuenow', '25');
  });

  it('keeps the heading a heading, and announces progress only every tenth and at the end', async () => {
    setup(40);
    addTag('new');
    await save();
    expect(screen.getByRole('heading', { name: 'Saving 0 of 40' })).toBeInTheDocument();
    const status = screen.getByRole('status');
    expect(status).toHaveClass('sr-only');
    const heard = [status.textContent];
    const listen = () => { if (status.textContent !== heard[heard.length - 1]) heard.push(status.textContent); };
    await answerAll(async (call, i) => { await (i === 39 ? call.fail() : call.ok()); listen(); });
    expect(heard).toEqual([
      'Saving 40 models',
      ...[10, 20, 30, 40, 50, 60, 70, 80, 90].map(p => `Saving: ${p}% done`),
      'Saving finished. Saved 39 of 40, 1 failed',
    ]);
    expect(screen.getByRole('heading', { name: 'Saved 39 of 40, 1 failed' })).toBeInTheDocument();
  });

  it("reports success only after the last save has finished", async () => {
    const { props } = setup(6);
    addTag('new');
    await save();
    for (; answered < 5; answered++) await calls[answered].ok();
    expect(screen.getByText('Saving 5 of 6')).toBeInTheDocument();
    expect(props.onBulkUpdate).not.toHaveBeenCalled();
    expect(props.onClose).not.toHaveBeenCalled();

    await calls[5].ok();
    await waitFor(() => expect(props.onClose).toHaveBeenCalled());
    expect(props.onBulkUpdate).toHaveBeenCalledTimes(1);
    expect(props.onBulkUpdate.mock.calls[0][1]).toBe(6);
    expect(props.onBulkSaved.mock.calls[0][0]).toHaveLength(6);
  });

  it("keeps each model's own tags: adds and removes, sends no other field", async () => {
    setup(3);
    addTag('new');
    fireEvent.click(screen.getByText('shared'));
    await save();
    await answerAll();
    expect(calls.map(c => c.body)).toEqual([0, 1, 2].map(i => ({
      id: `m${i}`,
      filePath: `lib/m${i}-munchie.json`,
      tags: [`own${i}`, 'new'],
    })));
  });

  it('hands the parent the saved models with their original file paths', async () => {
    const { props } = setup(2);
    addTag('new');
    await save();
    await answerAll();
    expect(props.onBulkSaved.mock.calls[0][0].map((m: Model) => m.filePath)).toEqual(['lib/m0.3mf', 'lib/m1.3mf']);
    expect(props.onBulkSaved.mock.calls[0][1]).toEqual({ keepSelection: true });
  });

  it('lists failures with names and reasons, and retries only those', async () => {
    const { props } = setup(6);
    addTag('new');
    await save();
    await answerAll((call, i) => (i === 1 ? call.fail('disk full') : i === 4 ? call.drop() : call.ok()));

    expect(screen.getByText('Saved 4 of 6, 2 failed')).toBeInTheDocument();
    expect(screen.getByText('Model 1')).toBeInTheDocument();
    expect(screen.getByText('disk full')).toBeInTheDocument();
    expect(screen.getByText('Model 4')).toBeInTheDocument();
    expect(screen.getByText('Failed to fetch')).toBeInTheDocument();
    expect(props.onBulkUpdate).not.toHaveBeenCalled();
    expect(props.onClose).not.toHaveBeenCalled();
    expect(props.onBulkSaved.mock.calls[0][0].map((m: Model) => m.id)).toEqual(['m0', 'm2', 'm3', 'm5']);
    expect(toast).toHaveBeenCalledWith('4 saved, 2 failed', expect.anything());

    await click('Retry failed (2)');
    expect(screen.getByText('Saving 4 of 6')).toBeInTheDocument();
    await answerAll();
    expect(calls.slice(6).map(c => c.body)).toEqual([calls[1].body, calls[4].body]);
    await waitFor(() => expect(props.onClose).toHaveBeenCalled());
    expect(props.onBulkUpdate).toHaveBeenCalledTimes(1);
    expect(props.onBulkUpdate.mock.calls[0][1]).toBe(6);
    expect(props.onBulkSaved.mock.calls[1][0].map((m: Model) => m.id)).toEqual(['m1', 'm4']);
  });

  it('shows where each failed model is, so namesakes can be told apart', async () => {
    const { props, view } = setup(2);
    const models = props.models.map((m, i) => ({ ...m, name: 'Vase', filePath: `${['old', 'new'][i]}/vase.3mf` }));
    view.rerender(<BulkEditDrawer {...props} models={models} />);
    addTag('new');
    await save();
    await answerAll(call => call.fail());
    expect(screen.getAllByRole('listitem').map(li => li.textContent)).toEqual([
      'Vaseold/vase.3mfdisk full',
      'Vasenew/vase.3mfdisk full',
    ]);
  });

  it('starts one run however fast Save and Retry are clicked twice', async () => {
    setup(10);
    addTag('new');
    const button = screen.getAllByRole('button', { name: 'Save Changes' })[0];
    // both clicks land before React has rendered the disabled button
    await act(async () => { fireEvent.click(button); fireEvent.click(button); });
    expect(calls).toHaveLength(4);
    await answerAll((call, i) => (i < 6 ? call.fail() : call.ok()));
    expect(calls).toHaveLength(10);

    const retry = screen.getByRole('button', { name: 'Retry failed (6)' });
    await act(async () => { fireEvent.click(retry); fireEvent.click(retry); });
    expect(calls).toHaveLength(14);
  });

  it('says what the server answered when the reply is not JSON', async () => {
    setup(1);
    addTag('new');
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 502, json: async () => { throw new SyntaxError('Unexpected token <'); } })));
    await save();
    expect(screen.getByText('The server answered 502')).toBeInTheDocument();
  });

  it('lists the first 200 failures and counts the rest', async () => {
    setup(203);
    addTag('new');
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 500, json: async () => ({ success: false, error: 'disk full' }) })));
    await save();
    await waitFor(() => expect(screen.getByText('Saved 0 of 203, 203 failed')).toBeInTheDocument());
    const rows = screen.getAllByRole('listitem');
    expect(rows).toHaveLength(201);
    expect(rows[199].textContent).toContain('Model 199');
    expect(rows[200].textContent).toBe('and 3 more');
    expect(screen.getByRole('button', { name: 'Retry failed (203)' })).toBeInTheDocument();
  }, 30000);

  it('keeps the failure list and the edit when the parent re-renders with fresh model objects', async () => {
    const { props, view } = setup(2);
    addTag('new');
    await save();
    await answerAll((call, i) => (i === 1 ? call.fail() : call.ok()));
    view.rerender(<BulkEditDrawer {...props} models={props.models.map(m => ({ ...m }))} />);
    expect(screen.getByText('Saved 1 of 2, 1 failed')).toBeInTheDocument();
    await click('Retry failed (1)');
    expect(calls[2].body.tags).toEqual(['own1', 'shared', 'new']);
  });

  it('keeps the form as filled in when the parent re-renders the same selection', () => {
    const { props, view } = setup(2);
    addTag('new');
    view.rerender(<BulkEditDrawer {...props} models={props.models.map(m => ({ ...m }))} />);
    expect(screen.getByPlaceholderText('Add a tag...')).toBeInTheDocument();
    expect(screen.getByText('new')).toBeInTheDocument();
  });

  it('Cancel aborts the saves in flight, starts no others, and can finish the rest', async () => {
    const { props } = setup(10);
    addTag('new');
    await save();
    await calls[0].ok();
    await click('Cancel');

    expect(calls).toHaveLength(5); // the first four, plus the one started by the first answer
    expect(calls.slice(1).every(c => c.signal?.aborted)).toBe(true);
    expect(screen.getByText('Stopped. Saved 1 of 10, 9 not saved')).toBeInTheDocument();
    expect(screen.getByText('4 saves were stopped before the server answered and may still have been written. Saving them again is safe.')).toBeInTheDocument();
    expect(screen.queryByText(/failed/)).not.toBeInTheDocument();
    expect(toast).toHaveBeenCalledWith('Stopped: 1 of 10 saved', expect.anything());
    expect(props.onBulkUpdate).not.toHaveBeenCalled();
    expect(props.onClose).not.toHaveBeenCalled();
    expect(props.onBulkSaved.mock.calls[0][0]).toHaveLength(1);

    answered = 5;
    await click('Save remaining (9)');
    await answerAll();
    expect(calls.slice(5).map(c => c.body.id).sort()).toEqual(Array.from({ length: 9 }, (_, i) => `m${i + 1}`));
    await waitFor(() => expect(props.onBulkUpdate).toHaveBeenCalledTimes(1));
  });

  it("cannot be closed while saving; Close afterwards leaves the parent's selection alone", async () => {
    const { props } = setup(2);
    addTag('new');
    await save();
    const x = screen.getByText('Close', { selector: '.sr-only' }).closest('button')!;
    fireEvent.click(x);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(props.onClose).not.toHaveBeenCalled();

    await answerAll(call => call.fail());
    fireEvent.click(screen.getByTestId('bulk-save-close'));
    expect(props.onClose).toHaveBeenCalledTimes(1);
    expect(props.onBulkUpdate).not.toHaveBeenCalled();
  });

  it.each([
    ['a successful run', (call: Call) => call.ok()],
    ['a failed run', (call: Call) => call.fail()],
  ])('shows the form again when reopened after %s', async (_name, answer) => {
    const { props, view } = setup(2);
    props.onClose.mockImplementation(() => view.rerender(<BulkEditDrawer {...props} isOpen={false} />));
    addTag('new');
    await save();
    await answerAll(answer);
    const close = screen.queryByTestId('bulk-save-close');
    if (close) fireEvent.click(close);
    view.rerender(<BulkEditDrawer {...props} />);
    expect(screen.getAllByRole('button', { name: 'Save Changes' })).not.toHaveLength(0);
  });

  it('warns before the tab is closed only while saves are running', async () => {
    setup(2);
    addTag('new');
    expect(unload()).toBe(false);
    await save();
    expect(unload()).toBe(true);
    await calls[0].ok();
    expect(unload()).toBe(true);
    await calls[1].fail();
    answered = 2;
    expect(unload()).toBe(false);
    await click('Retry failed (1)');
    expect(unload()).toBe(true);
    await answerAll();
    expect(unload()).toBe(false);
  });

  it('removes the warning if the drawer goes away', async () => {
    const { view } = setup(2);
    addTag('new');
    await save();
    view.unmount();
    expect(unload()).toBe(false);
  });
});

describe('BulkEditDrawer saves that get no answer', () => {
  const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true }); });
  afterEach(() => { vi.useRealTimers(); });

  it('gives up on a save after the timeout, lists it and can retry it', async () => {
    const { props } = setup(3);
    addTag('new');
    await save();
    await calls[0].ok();
    await calls[2].ok();
    await wait(BULK_SAVE_TIMEOUT_MS - 1000);
    expect(screen.getByText('Saving 2 of 3')).toBeInTheDocument();
    await wait(1000);

    expect(calls[1].signal?.aborted).toBe(true);
    expect(screen.getByText('Saved 2 of 3, 1 failed')).toBeInTheDocument();
    expect(screen.getByText('timed out')).toBeInTheDocument();
    expect(screen.getByText(/may still have been written/)).toBeInTheDocument();
    answered = 3;
    await click('Retry failed (1)');
    await answerAll();
    expect(calls[3].body).toEqual(calls[1].body);
    await waitFor(() => expect(props.onClose).toHaveBeenCalled());
  });

  it('says timed out when the reply stops half way', async () => {
    setup(1);
    addTag('new');
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => ({
      ok: true,
      status: 200,
      json: () => new Promise((_resolve, reject) => init.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))),
    })));
    await save();
    await wait(BULK_SAVE_TIMEOUT_MS);
    expect(screen.getByText('timed out')).toBeInTheDocument();
  });

  it('leaves no timer behind for a save that was answered', async () => {
    setup(1);
    addTag('new');
    await save();
    await calls[0].ok();
    await wait(BULK_SAVE_TIMEOUT_MS);
    expect(calls[0].signal?.aborted).toBe(false);
  });
});

describe('BulkEditDrawer related files', () => {
  const tickRelated = () => fireEvent.click(screen.getByRole('button', { name: 'Related Files' }));

  it('saves the same related files, hidden flags and tags for each model', async () => {
    const { props, view } = setup(4);
    const models = props.models.map((m, i) => (i === 2 ? { ...m, filePath: 'lib/m2.stl', modelUrl: '/models/lib/m2.stl' } : m));
    view.rerender(<BulkEditDrawer {...props} models={models} />);
    addTag('new');
    tickRelated();
    // leave Model 3 out of the group, make Model 1 the primary and hide the others
    fireEvent.click(screen.getByText('Model 3', { selector: 'span.text-sm' }).previousElementSibling!);
    fireEvent.click(screen.getByRole('button', { name: 'Model 1' }));
    fireEvent.click(screen.getByText('Hide all other models (only primary remains visible)'));
    await save();
    await answerAll();
    const [a, b, c] = ['/lib/m0.3mf', '/lib/m1.3mf', '/lib/m2.stl'];
    expect(calls.map(call => call.body)).toEqual([
      { id: 'm0', filePath: 'lib/m0-munchie.json', tags: ['own0', 'shared', 'new'], related_files: [b, c], hidden: true },
      { id: 'm1', filePath: 'lib/m1-munchie.json', tags: ['own1', 'shared', 'new'], related_files: [a, c] },
      { id: 'm2', filePath: 'lib/m2-stl-munchie.json', tags: ['own2', 'shared', 'new'], related_files: [a, b], hidden: true },
      { id: 'm3', filePath: 'lib/m3-munchie.json', tags: ['own3', 'shared', 'new'], related_files: [a, b, c] },
    ]);
  });

  it('works out each edit as it is saved, not all of them before the first request', async () => {
    const count = 60;
    const { props, view } = setup(count);
    let reads = 0;
    let atFirstRequest = -1;
    const models = props.models.map(m => {
      const url = m.modelUrl;
      return Object.defineProperty({ ...m }, 'modelUrl', { enumerable: true, get: () => { reads++; return url; } });
    });
    view.rerender(<BulkEditDrawer {...props} models={models} />);
    tickRelated();
    const send = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn((url: string, init: RequestInit) => {
      if (atFirstRequest < 0) atFirstRequest = reads;
      return send(url, init);
    }));
    reads = 0;
    await save();
    // one pass over the selection, not one for every pair of models
    expect(atFirstRequest).toBeGreaterThan(0);
    expect(atFirstRequest).toBeLessThan(count * 20);
    await answerAll();
    expect(calls).toHaveLength(count);
    expect(calls[59].body.related_files).toHaveLength(59);
  });
});

describe('BulkEditDrawer regenerate and generate images', () => {
  /** Regeneration answers at once; saves stay under the test's control. */
  function answerRegenerate() {
    const save = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn((url: string, init: RequestInit) =>
      url === '/api/regenerate-munchie-files'
        ? Promise.resolve({ ok: true, json: async () => ({ success: true, processed: 2 }) })
        : save(url, init)));
    vi.spyOn(console, 'log').mockImplementation(() => {});
  }

  it('keeps the selection after regenerating until the other edits have saved', async () => {
    answerRegenerate();
    const onClearSelections = vi.fn();
    const onRefresh = vi.fn(async () => {});
    const { props, view } = setup(2);
    view.rerender(<BulkEditDrawer {...props} onClearSelections={onClearSelections} onRefresh={onRefresh} />);
    addTag('new');
    fireEvent.click(screen.getByRole('button', { name: 'Regenerate Munchie Files' }));
    await save();
    await answerAll((call, i) => (i === 1 ? call.fail() : call.ok()));
    expect(onClearSelections).not.toHaveBeenCalled();
    expect(onRefresh).toHaveBeenCalledTimes(2);

    await click('Retry failed (1)');
    await answerAll();
    expect(onClearSelections).toHaveBeenCalledTimes(1);
  });

  it('clears the selection and closes when regenerating is the only edit', async () => {
    answerRegenerate();
    const onClearSelections = vi.fn();
    const { props, view } = setup(2);
    view.rerender(<BulkEditDrawer {...props} onClearSelections={onClearSelections} />);
    fireEvent.click(screen.getByRole('button', { name: 'Regenerate Munchie Files' }));
    await save();
    await waitFor(() => expect(props.onClose).toHaveBeenCalled());
    expect(onClearSelections).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(0);
  });

  async function generateImages() {
    fireEvent.click(screen.getByRole('button', { name: 'Generate Images' }));
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Generate Images' })[1]); });
    await waitFor(() => expect(calls).toHaveLength(1));
  }
  /** Each image is saved after the one before, so wait for every request. */
  async function answerImages(count: number, answer: (call: Call, i: number) => Promise<void>) {
    for (let i = 0; i < count; i++, answered++) {
      await waitFor(() => expect(calls.length).toBeGreaterThan(i));
      await answer(calls[i], i);
    }
  }

  it('keeps the selection when some generated images fail to save, lists them and retries them', async () => {
    vi.spyOn(RendererPool, 'captureModel').mockResolvedValue('data:image/png;base64,AAAA');
    const { props, view } = setup(3);
    const models = props.models.map(m => ({ ...m, userDefined: {} }));
    view.rerender(<BulkEditDrawer {...props} models={models} />);
    await generateImages();
    await answerImages(3, (call, i) => (i === 1 ? call.fail('disk full') : call.ok()));

    await waitFor(() => expect(screen.getByText('Saved 2 of 3, 1 failed')).toBeInTheDocument());
    expect(screen.getByText('Generated images for 3 models.')).toBeInTheDocument();
    expect(screen.getByText('Model 1')).toBeInTheDocument();
    expect(screen.getByText('disk full')).toBeInTheDocument();
    expect(props.onClose).not.toHaveBeenCalled();
    expect(props.onBulkSaved.mock.calls[0]).toEqual([[expect.objectContaining({ id: 'm0' }), expect.objectContaining({ id: 'm2' })], { keepSelection: true }]);
    // the model that was not saved must not look as if it has a picture
    expect(models[1].userDefined).toEqual({});

    await click('Retry failed (1)');
    expect(calls[3].body).toEqual(calls[1].body);
    answered = 3;
    await answerAll();
    await waitFor(() => expect(props.onClose).toHaveBeenCalled());
    expect(props.onBulkUpdate).toHaveBeenCalledWith({}, 3);
  });

  it('sends only the pictures and their order, not the rest of what the user stored', async () => {
    vi.spyOn(RendererPool, 'captureModel').mockResolvedValue('data:image/png;base64,AAAA');
    const { props, view } = setup(1);
    const userDefined = { description: 'mine', images: ['data:old'], imageOrder: ['user:0'] };
    view.rerender(<BulkEditDrawer {...props} models={[{ ...props.models[0], userDefined } as any]} />);
    // a model with a picture is skipped, so take its pictures out of the listing's view
    userDefined.images = [];
    userDefined.imageOrder = [];
    await generateImages();
    expect(calls[0].body.userDefined).toEqual({ images: ['data:image/png;base64,AAAA'], imageOrder: ['user:0'] });
    await calls[0].ok();
  });

  it('merges what the server says it saved when an image retry succeeds', async () => {
    vi.spyOn(RendererPool, 'captureModel').mockResolvedValue('data:image/png;base64,AAAA');
    const { props } = setup(1);
    await generateImages();
    await answerImages(1, call => call.fail());
    await waitFor(() => expect(screen.getByText('Saved 0 of 1, 1 failed')).toBeInTheDocument());
    const refreshedModel = { id: 'm0', thumbnail: '/media/new.png' };
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ success: true, refreshedModel }) })));
    await click('Retry failed (1)');
    await waitFor(() => expect(props.onClose).toHaveBeenCalled());
    expect(props.onBulkSaved.mock.calls.at(-1)![0]).toEqual([refreshedModel]);
  });

  it('Cancel aborts the generated image being saved', async () => {
    vi.spyOn(RendererPool, 'captureModel').mockResolvedValue('data:image/png;base64,AAAA');
    const { props } = setup(2);
    fireEvent.click(screen.getByRole('button', { name: 'Generate Images' }));
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Generate Images' })[1]); });
    await waitFor(() => expect(calls).toHaveLength(1));
    await click('Cancel');
    expect(calls[0].signal?.aborted).toBe(true);
    await waitFor(() => expect(screen.getByText('Stopped. Saved 0 of 1, 1 not saved')).toBeInTheDocument());
    expect(calls).toHaveLength(1);
    expect(toast.error).not.toHaveBeenCalled();
    expect(props.onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Save remaining (1)' })).toBeInTheDocument();
  });

  it.each([
    [
      'some models failed', 200,
      { success: false, processed: 1, errors: [{ modelId: 'm1', error: 'Model file not found' }], message: 'Regenerated 1 munchie files with 1 errors' },
      'Regenerated 1 munchie files with 1 errors. 1 failed, first: Model file not found',
    ],
    [
      'the server failed', 500,
      { success: false, message: 'Failed to regenerate munchie files.', error: 'disk full' },
      'Failed to regenerate munchie files. disk full',
    ],
    ['the reply is not JSON', 502, null, 'The server answered 502'],
  ])('says what went wrong and refreshes the grid when regeneration fails: %s', async (_name, status, reply, description) => {
    const send = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn((url: string, init: RequestInit) =>
      url === '/api/regenerate-munchie-files'
        ? Promise.resolve({ ok: status < 400, status, json: async () => { if (!reply) throw new SyntaxError('<'); return reply; } })
        : send(url, init)));
    const onRefresh = vi.fn(async () => {});
    const onClearSelections = vi.fn();
    const { props, view } = setup(2);
    view.rerender(<BulkEditDrawer {...props} onRefresh={onRefresh} onClearSelections={onClearSelections} />);
    addTag('new');
    fireEvent.click(screen.getByRole('button', { name: 'Regenerate Munchie Files' }));
    await save();

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Bulk edit failed', { description }));
    expect(onRefresh).toHaveBeenCalledTimes(1);
    // as before, nothing else is applied and the selection stays
    expect(calls).toHaveLength(0);
    expect(onClearSelections).not.toHaveBeenCalled();
    expect(props.onClose).not.toHaveBeenCalled();
  });

  it('does not report generated images that failed to save', async () => {
    vi.spyOn(RendererPool, 'captureModel').mockResolvedValue('data:image/png;base64,AAAA');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { props } = setup(2);
    fireEvent.click(screen.getByRole('button', { name: 'Generate Images' }));
    // The first is the field's checkbox, the second starts generation
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Generate Images' })[1]); });
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(unload()).toBe(true);
    await calls[0].fail();
    await waitFor(() => expect(calls).toHaveLength(2));
    await calls[1].ok();

    await waitFor(() => expect(props.onBulkSaved).toHaveBeenCalled());
    expect(props.onBulkSaved.mock.calls[0][0].map((m: Model) => m.id)).toEqual(['m1']);
    expect(toast.error).toHaveBeenCalledWith('1 generated image could not be saved');
    expect(unload()).toBe(false);
  });
});
