import { render, screen } from '@testing-library/react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { ModelErrorsBanner } from '../../src/components/ModelErrorsBanner';

afterEach(() => vi.unstubAllGlobals());

describe('ModelErrorsBanner', () => {
  it('lists damaged metadata files', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({ errors: [{ path: 'a-munchie.json', error: 'empty file' }] }),
    })));
    render(<ModelErrorsBanner models={[]} />);

    expect(await screen.findByTestId('model-errors-banner')).toHaveTextContent('a-munchie.json: empty file');
  });
});
