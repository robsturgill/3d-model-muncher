import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { ImageMigrationPanel } from '../../src/components/settings/ImageMigrationPanel';

const report = {
  total: 5, toMigrate: 3, imagesToMove: 4, alreadyMigrated: 1, noImages: 0,
  brokenCount: 1, broken: [{ path: 'cut-stl-munchie.json', error: 'not valid JSON' }],
  badImageCount: 0, badImages: [],
  duplicateGroups: { count: 1, examples: [] }, sameNameGroups: { count: 0, examples: [] },
  space: { ok: true, snapshotIsCopy: false, library: { required: 1048576, free: 1e10 }, backups: { required: 0, free: 1e10 } },
};
const snapshot = { name: 'pre-migrate-x', state: 'complete', createdAt: '', converted: 3, canUndo: true, interrupted: false };
const job = { type: 'migrate', state: 'running', phase: 'converting', done: 1, total: 4, migrated: 1, errorCount: 0, errors: [], message: null };

/** A server that answers from `routes`; records what was called. */
function serve(routes: Record<string, () => unknown>) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const body: any = routes[url]?.() ?? {};
    return { ok: !body.error, status: body.error ? 507 : 200, json: async () => body };
  }));
  return { calls, called: (url: string) => calls.filter((c) => c.url === url).length };
}

const idle = () => ({ job: null, snapshots: [] });

afterEach(() => vi.unstubAllGlobals());

describe('ImageMigrationPanel', () => {
  it('offers to convert only after a check, and only once confirmed', async () => {
    const user = userEvent.setup();
    let started = false;
    const server = serve({
      '/api/migration/status': () => (started ? { job, snapshots: [] } : idle()),
      '/api/migration/dry-run': () => ({ report }),
      '/api/migration/start': () => { started = true; return { started: true }; },
    });
    render(<ImageMigrationPanel />);
    expect(screen.queryByTestId('migration-convert-button')).not.toBeInTheDocument();

    await user.click(screen.getByTestId('migration-check-button'));
    expect(await screen.findByTestId('migration-report')).toHaveTextContent('3 to convert');
    expect(screen.getByTestId('migration-report')).toHaveTextContent('1 damaged');
    expect(screen.getByText(/cut-stl-munchie.json/)).toBeInTheDocument();

    await user.click(screen.getByTestId('migration-convert-button'));
    expect(screen.getByRole('alertdialog')).toHaveTextContent('This rewrites your metadata files');
    expect(server.called('/api/migration/start')).toBe(0);

    await user.click(screen.getByTestId('migration-confirm-button'));
    expect(await screen.findByTestId('migration-progress')).toHaveTextContent('Moving pictures: 1 of 4');
    const call = server.calls.find((c) => c.url === '/api/migration/start')!;
    expect(JSON.parse(String(call.init!.body))).toEqual({ confirm: true });
  });

  it('cannot convert without enough space', async () => {
    const user = userEvent.setup();
    serve({
      '/api/migration/status': idle,
      '/api/migration/dry-run': () => ({ report: { ...report, space: { ...report.space, ok: false } } }),
    });
    render(<ImageMigrationPanel />);

    await user.click(screen.getByTestId('migration-check-button'));

    expect(await screen.findByTestId('migration-convert-button')).toBeDisabled();
    expect(screen.getByTestId('migration-report')).toHaveTextContent('Free some space first');
  });

  it('undoes after confirmation and tells the page the library changed', async () => {
    const user = userEvent.setup();
    const onLibraryChanged = vi.fn();
    const server = serve({
      '/api/migration/status': () => ({ job: null, snapshots: [snapshot] }),
      '/api/migration/rollback': () => ({ restored: 3, changedSince: [], missing: [], errors: [] }),
    });
    render(<ImageMigrationPanel onLibraryChanged={onLibraryChanged} />);

    await user.click(await screen.findByTestId('migration-undo-button'));
    expect(server.called('/api/migration/rollback')).toBe(0);
    await user.click(screen.getByTestId('migration-confirm-button'));

    expect(await screen.findByTestId('migration-message')).toHaveTextContent('Put back 3 metadata file(s).');
    await waitFor(() => expect(onLibraryChanged).toHaveBeenCalled());
    const call = server.calls.find((c) => c.url === '/api/migration/rollback')!;
    expect(JSON.parse(String(call.init!.body))).toEqual({ confirm: true });
  });

  it('says what an undo left undone', async () => {
    const user = userEvent.setup();
    serve({
      '/api/migration/status': () => ({ job: null, snapshots: [snapshot] }),
      '/api/migration/rollback': () => ({
        restored: 3,
        changedSince: ['a'], keptIn: 'kept-x',
        missing: ['a', 'b'],
        replaced: ['a', 'b', 'c'],
        errors: ['a', 'b', 'c', 'd'],
        unusable: ['a', 'b', 'c', 'd', 'e'],
        untracked: 6, snapshot: 'pre-migrate-x',
      }),
    });
    render(<ImageMigrationPanel />);

    await user.click(await screen.findByTestId('migration-undo-button'));
    await user.click(screen.getByTestId('migration-confirm-button'));

    const message = await screen.findByTestId('migration-message');
    expect(message).toHaveTextContent('1 had been edited since converting');
    expect(message).toHaveTextContent('data/backups/kept-x.');
    expect(message).toHaveTextContent('2 were not found');
    expect(message).toHaveTextContent('3 now belong to a different model file');
    expect(message).toHaveTextContent('4 could not be restored');
    expect(message).toHaveTextContent('5 have a missing or damaged saved copy');
    expect(message).toHaveTextContent('6 converted file(s) are no longer listed');
    expect(message).toHaveTextContent('data/backups/pre-migrate-x/files');
  });

  it('warns when the record of a conversion is damaged, naming the runs', async () => {
    serve({
      '/api/migration/status': () => ({
        job: null,
        unreadableRuns: ['pre-migrate-unreadable'],
        snapshots: [{ ...snapshot, name: 'pre-migrate-damaged', journalDamaged: true }, snapshot],
      }),
    });
    render(<ImageMigrationPanel />);

    const warning = await screen.findByRole('alert');
    expect(warning).toHaveTextContent('record of an earlier conversion is damaged (pre-migrate-unreadable, pre-migrate-damaged)');
  });

  it('says when a conversion did not finish', async () => {
    serve({ '/api/migration/status': () => ({ job: null, snapshots: [{ ...snapshot, state: 'migrating', interrupted: true }] }) });
    render(<ImageMigrationPanel />);

    expect(await screen.findByTestId('migration-interrupted')).toHaveTextContent('did not finish');
  });
});
