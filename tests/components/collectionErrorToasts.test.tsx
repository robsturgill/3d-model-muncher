// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { toast } from 'sonner';
import CollectionEditDrawer from '../../src/components/CollectionEditDrawer';
import CollectionGroupDrawer from '../../src/components/CollectionGroupDrawer';
import CollectionGrid from '../../src/components/CollectionGrid';

// A refused write (damaged collections.json, say) must reach the user

vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));

const refusal = 'collections.json is damaged, nothing was saved';
const group = { id: 'g1', name: 'Dragons', modelIds: ['m1'] };
const collection = { id: 'c1', name: 'Favourites', modelIds: ['m1', 'm2'], groups: [group] };

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('fetch', vi.fn(async () => ({
    ok: false, status: 409, json: async () => ({ success: false, error: refusal }),
  })));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const editDrawer = (props: object) => (
  <CollectionEditDrawer open onOpenChange={vi.fn()} collection={collection} categories={[]} {...props} />
);
const groupDrawer = (props: object) => (
  <CollectionGroupDrawer open onOpenChange={vi.fn()} collection={collection} {...props} />
);

describe('collection errors', () => {
  it.each([
    ['saving a collection', () => editDrawer({}), /^save/i],
    ['removing from a collection', () => editDrawer({ initialModelIds: ['m1'], removalCollection: collection }), 'Remove selected from collection'],
    ['saving a group', () => groupDrawer({ group }), 'Save group'],
    ['removing from the group drawer', () => groupDrawer({ selectedModelIds: ['m1'] }), 'Remove selected from collection'],
  ])('shows why %s failed', async (_what, element, button) => {
    render(element());
    fireEvent.click(screen.getByRole('button', { name: button }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(refusal));
  });

  it('shows why ungrouping failed', async () => {
    const onCollectionChanged = vi.fn();
    render(
      <CollectionGrid
        name="Favourites"
        modelIds={collection.modelIds}
        models={[{ id: 'm1', name: 'Dragon', tags: [] } as any]}
        onBack={vi.fn()}
        onModelClick={vi.fn()}
        activeCollection={collection}
        onCollectionChanged={onCollectionChanged}
      />,
    );
    fireEvent.click(screen.getByText('Ungroup'));
    fireEvent.click(await screen.findByRole('button', { name: 'Ungroup' }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(refusal));
    expect(onCollectionChanged).not.toHaveBeenCalled();
  });
});
