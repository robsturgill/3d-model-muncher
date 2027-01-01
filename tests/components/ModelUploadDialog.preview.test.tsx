// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, screen, waitFor, cleanup } from '@testing-library/react';
import { ModelUploadDialog } from '../../src/components/ModelUploadDialog';
import { RendererPool } from '../../src/utils/rendererPool';

vi.mock('../../src/utils/rendererPool', () => ({
  RendererPool: { captureModel: vi.fn().mockResolvedValue('data:image/png;base64,AAAA') },
}));
vi.mock('../../src/components/TagsInput', () => ({ default: () => null }));

const json = (body: unknown) => ({ ok: true, json: async () => body, text: async () => '' });

/** Upload one 3MF with "generate previews" on; `entry` is what the list returns for it. */
async function upload(entry: Record<string, unknown>) {
  const saves: any[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, opts?: any) => {
    if (url === '/api/upload-models') return json({ success: true, saved: ['uploads/star.3mf'] });
    if (url.startsWith('/api/models')) {
      return json([{ id: 'star', filePath: 'uploads/star.3mf', modelUrl: '/models/uploads/star.3mf', tags: [], ...entry }]);
    }
    if (url === '/api/save-model') saves.push(JSON.parse(opts.body));
    return json({ success: true, folders: [], collections: [] });
  }));

  const onClose = vi.fn();
  render(<ModelUploadDialog isOpen onClose={onClose} />);
  const input = document.querySelector('input[type="file"]') as HTMLInputElement;
  fireEvent.change(input, { target: { files: [new File(['x'], 'star.3mf')] } });
  fireEvent.click(screen.getByRole('button', { name: /^upload/i }));
  await waitFor(() => expect(onClose).toHaveBeenCalled(), { timeout: 3000 });
  return saves;
}

describe('ModelUploadDialog preview generation', () => {
  beforeEach(() => vi.mocked(RendererPool.captureModel).mockClear());
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('keeps the thumbnail parsed from the file', async () => {
    const saves = await upload({ hasImages: true, imageCount: 1 });
    expect(RendererPool.captureModel).not.toHaveBeenCalled();
    expect(saves.some(save => save.userDefined)).toBe(false);
  });

  it('captures a preview for a model with no image', async () => {
    const saves = await upload({ hasImages: false, imageCount: 0 });
    expect(RendererPool.captureModel).toHaveBeenCalledWith('/models/uploads/star.3mf');
    expect(saves.find(save => save.userDefined)?.userDefined.thumbnail).toBe('user:0');
  });
});
