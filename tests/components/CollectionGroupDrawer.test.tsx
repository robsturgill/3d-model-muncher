// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { fireEvent, render, screen, waitFor, cleanup } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import React from 'react';
import CollectionGroupDrawer from '../../src/components/CollectionGroupDrawer';

const collection = {
  id: 'col-1',
  name: 'Set',
  modelIds: ['m1', 'm2', 'm3'],
  groups: [
    { id: 'g1', name: 'Emptied', modelIds: ['m1'] },
    { id: 'g2', name: 'Already empty', modelIds: [] },
  ],
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function postedBy(action: () => void) {
  const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
    ({ ok: true, json: async () => ({ success: true, collection }) }) as any);
  vi.stubGlobal('fetch', fetchMock);
  render(<CollectionGroupDrawer open onOpenChange={vi.fn()} collection={collection} selectedModelIds={['m1']} />);
  action();
  await waitFor(() => expect(fetchMock).toHaveBeenCalled());
  return JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
}

describe('CollectionGroupDrawer keeps empty groups, like the server', () => {
  it('when selected models are removed from the collection', async () => {
    const body = await postedBy(() => fireEvent.click(screen.getByText('Remove selected from collection')));
    expect(body.modelIds).toEqual(['m2', 'm3']);
    expect(body.groups.map((g: any) => [g.name, g.modelIds])).toEqual([['Emptied', []], ['Already empty', []]]);
  });

  it('when selected models move into a new group', async () => {
    const body = await postedBy(() => {
      fireEvent.change(screen.getAllByRole('textbox')[0], { target: { value: 'Fresh' } });
      fireEvent.click(screen.getByText('Save group'));
    });
    expect(body.groups.map((g: any) => g.name)).toEqual(['Emptied', 'Already empty', 'Fresh']);
  });
});
