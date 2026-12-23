// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { toast } from 'sonner';
import { SettingsPage } from '../../src/components/SettingsPage';
import { ConfigManager } from '../../src/utils/configManager';

vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), loading: vi.fn(), dismiss: vi.fn() }),
}));

const restored = [{ id: 'm1', name: 'Restored model' }];
let restoreAnswer: object;

const json = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as any;

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('fetch', vi.fn(async (input: any) => {
    const url = String(input);
    if (url === '/api/restore-munchie-files/upload') return json(restoreAnswer);
    if (url === '/api/models?pageSize=0') return json(restored);
    if (url === '/api/migration/status') return json({ job: null, snapshots: [] });
    return json({ success: true });
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function restore() {
  const onModelsUpdate = vi.fn();
  const config = ConfigManager.getDefaultConfig();
  const view = render(
    <SettingsPage
      onBack={vi.fn()}
      categories={config.categories}
      onCategoriesUpdate={vi.fn()}
      config={config}
      onConfigUpdate={vi.fn()}
      models={[]}
      onModelsUpdate={onModelsUpdate}
      selectedTab="backup"
      onTabChange={vi.fn()}
    />,
  );
  const picker = view.container.querySelector('input[type="file"][accept*=".gz"]')!;
  fireEvent.change(picker, { target: { files: [new File(['{}'], 'backup.gz')] } });
  return onModelsUpdate;
}

describe('SettingsPage restore', () => {
  it('shows what partly failed and still reloads the models', async () => {
    restoreAnswer = { success: false, summary: '3 restored, 1 failed', error: 'One file could not be written' };
    const onModelsUpdate = await restore();

    await waitFor(() => expect(onModelsUpdate).toHaveBeenCalledWith(restored));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(vi.mocked(toast.error).mock.calls[0][0]).toBe('One file could not be written');
  });

  it('reports a refused restore without reloading', async () => {
    restoreAnswer = { success: false, error: 'Not a backup file' };
    const onModelsUpdate = await restore();

    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(vi.mocked(toast.error).mock.calls[0][0]).toBe('Failed to restore from backup');
    expect(onModelsUpdate).not.toHaveBeenCalled();
  });
});
