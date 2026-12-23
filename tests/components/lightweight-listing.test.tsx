// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { ModelDetailsDrawer } from '../../src/components/ModelDetailsDrawer';
import ExperimentalTab from '../../src/components/settings/ExperimentalTab';

// The library listing is lightweight: views that need more must fetch it, and
// must not keep showing an older copy after the model changes.

const listed = { id: 'm1', name: 'Model one', filePath: 'm1.stl', modelUrl: '/models/m1.stl', tags: [], isPrinted: false };
const json = (body: unknown) => ({ ok: true, status: 200, json: async () => body, blob: async () => new Blob() }) as any;

let requests: string[];

function serve(routes: Record<string, unknown>) {
  vi.stubGlobal('fetch', vi.fn(async (input: any) => {
    const url = String(input);
    requests.push(url);
    const route = Object.keys(routes).find(prefix => url.startsWith(prefix));
    return route ? json(routes[route]) : json({ success: true, collections: [] });
  }));
}

const drawer = (model: any, onModelUpdate = vi.fn()) => (
  <ModelDetailsDrawer model={model} isOpen onClose={vi.fn()} onModelUpdate={onModelUpdate} categories={[]} />
);

beforeEach(() => {
  requests = [];
  vi.spyOn(console, 'debug').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('details drawer opened from the lightweight listing', () => {
  it('shows the model as updated, not the copy it fetched on opening', async () => {
    const full = { ...listed, parsedImages: [], related_files: ['old.txt'] };
    serve({ '/api/load-model?id=m1': full });
    const view = render(drawer(listed));
    await screen.findByText('old.txt');

    // What the app passes back after a G-code upload
    view.rerender(drawer({ ...full, related_files: ['old.txt', 'new.gcode'] }));
    expect(await screen.findByText('new.gcode')).toBeInTheDocument();
  });

  it('leaves no loading cover behind when closed while still loading', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: any) => (String(input).startsWith('/api/load-model')
      ? new Promise(() => {})
      : json({ success: true, collections: [] }))));
    const view = render(drawer(listed));
    expect(await screen.findByText('Loading model details...')).toBeInTheDocument();
    view.rerender(<ModelDetailsDrawer model={listed as any} isOpen={false} onClose={vi.fn()} onModelUpdate={vi.fn()} categories={[]} />);
    view.rerender(drawer({ ...listed, id: 'other', parsedImages: [] }));
    expect(screen.queryByText('Loading model details...')).not.toBeInTheDocument();
  });

  it('opens a related model through the API, with its picture addresses', async () => {
    const full = { ...listed, parsedImages: [], related_files: ['m2.stl'] };
    const onDisk = { id: 'm2', name: 'Two', imageVersion: 2, parsedImages: ['abc.png'] };
    const fromApi = { ...onDisk, filePath: 'm2.stl', parsedImages: ['/api/media/abc.png'] };
    serve({
      '/api/load-model?id=m1': full,
      '/api/load-model?id=m2': fromApi,
      '/api/load-model?filePath=m2-stl-munchie.json': { ...onDisk, parsedImages: ['/api/media/abc.png'] },
      '/models/m2-stl-munchie.json': onDisk,
    });
    const onModelUpdate = vi.fn();
    render(drawer(listed, onModelUpdate));

    fireEvent.click(await screen.findByRole('button', { name: 'View' }));
    await waitFor(() => expect(onModelUpdate).toHaveBeenCalledWith(fromApi));
  });
  // A list entry has no picture arrays: saving an edit made from one would
  // delete every picture the model has
  it('does not allow editing when the full model cannot be loaded, until a retry works', async () => {
    let status = 503;
    const full = { ...listed, parsedImages: ['/api/media/abc.png'] };
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn(async (input: any) => {
      if (!String(input).startsWith('/api/load-model')) return json({ success: true, collections: [] });
      return status === 200 ? json(full) : { ok: false, status, json: async () => ({}) } as any;
    }));
    render(drawer(listed));

    expect(await screen.findByText(/Could not load the model details/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit' })).toBeDisabled();

    status = 200;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Edit' })).toBeEnabled());
    expect(screen.queryByText(/Could not load the model details/)).not.toBeInTheDocument();
  });

  it('does not allow editing while the full model is still loading', () => {
    vi.stubGlobal('fetch', vi.fn(async (input: any) => (String(input).startsWith('/api/load-model')
      ? new Promise(() => {})
      : json({ success: true, collections: [] }))));
    render(drawer(listed));
    expect(screen.getByRole('button', { name: 'Edit' })).toBeDisabled();
  });

  it('does not allow editing an older full copy when reloading the updated model fails', async () => {
    let fail = false;
    const full = { ...listed, parsedImages: [], related_files: ['old.txt'] };
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn(async (input: any) => {
      if (!String(input).startsWith('/api/load-model')) return json({ success: true, collections: [] });
      if (fail) throw new Error('offline');
      return json(full);
    }));
    const view = render(drawer(listed));
    await screen.findByText('old.txt');

    fail = true;
    view.rerender(drawer({ ...listed }));
    expect(await screen.findByText(/Could not load the model details/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit' })).toBeDisabled();
  });
});

describe('experimental tab', () => {
  it('shows the thumbnail the listing points at', async () => {
    serve({ '/api/models?pageSize=0': [{ ...listed, thumbnailUrl: '/api/media/abc.png', hasImages: true }] });
    render(<ExperimentalTab />);
    expect(await screen.findByRole('img', { name: 'Model one' })).toHaveAttribute('src', '/api/media/abc.png');
  });
});
