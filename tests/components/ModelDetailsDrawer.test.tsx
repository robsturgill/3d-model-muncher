// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { toast } from 'sonner';
import { ModelDetailsDrawer } from '../../src/components/ModelDetailsDrawer';
import type { Model } from '../../src/types/model';

vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));

const mockModel: Model = {
  id: 'test-model-1',
  name: 'Test Model',
  fileName: 'test.stl',
  fileType: 'stl',
  filePath: '/models/test.stl',
  tags: [],
  isPrinted: false,
  hidden: false,
  price: 9.99,
};

const baseProps = {
  model: mockModel,
  isOpen: true,
  onClose: vi.fn(),
  onModelUpdate: vi.fn(),
  categories: [],
};

beforeEach(() => {
  // @ts-ignore
  global.fetch = vi.fn().mockResolvedValue({
    ok: true,
    json: () => Promise.resolve({ success: true, collections: [] }),
  });
});

describe('ModelDetailsDrawer currency symbol', () => {
  it('displays $ before price by default', () => {
    render(<ModelDetailsDrawer {...baseProps} currencySymbol="$" />);
    expect(screen.getByText('$9.99')).toBeInTheDocument();
  });

  it('displays € before price when currencySymbol is €', () => {
    render(<ModelDetailsDrawer {...baseProps} currencySymbol="€" />);
    expect(screen.getByText('€9.99')).toBeInTheDocument();
  });

  it('does not show price section when price is 0', () => {
    const modelNoPrice = { ...mockModel, price: 0 };
    render(<ModelDetailsDrawer {...baseProps} model={modelNoPrice} currencySymbol="$" />);
    expect(screen.queryByText('Price')).not.toBeInTheDocument();
  });
});

describe('ModelDetailsDrawer collection actions', () => {
  it('opens the shared collection drawer even when no collections exist yet', async () => {
    render(<ModelDetailsDrawer {...baseProps} />);

    const button = await screen.findByRole('button', { name: /add current to collection/i });
    expect(button).toBeEnabled();

    fireEvent.click(button);

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Collection' })).toBeInTheDocument();
    });
    expect(screen.getByPlaceholderText('Collection name')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Existing' })).toBeInTheDocument();
  });
});

describe('ModelDetailsDrawer related files', () => {
  const related = { ...mockModel, related_files: ['sub/S-#02 (100%).stl'] };
  const escaped = '/models/sub/S-%2302 (100%25)-stl-munchie.json';
  const answer = { ok: true, json: () => Promise.resolve({ success: true, collections: [] }) };

  it('checks for the metadata of a file with # or % at the escaped address', async () => {
    render(<ModelDetailsDrawer {...baseProps} model={related} />);

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(escaped, { method: 'HEAD', cache: 'no-store' });
    });
  });

  it('uses the same address when it has to fall back to GET', async () => {
    // @ts-ignore
    global.fetch = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'HEAD') throw new Error('HEAD not allowed');
      return answer;
    });

    render(<ModelDetailsDrawer {...baseProps} model={related} />);

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(escaped, { method: 'GET', cache: 'no-store' });
    });
  });
});

describe('ModelDetailsDrawer save failure', () => {
  it('says why the save failed and keeps the edit open', async () => {
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    // @ts-ignore
    global.fetch = vi.fn(async (url: string) => ({
      ok: true,
      json: async () => (url === '/api/save-model'
        ? { success: false, error: 'The disk is full' }
        : { success: true, collections: [] }),
    }));
    const onModelUpdate = vi.fn();
    // With picture arrays it is a full model, so it can be edited at once
    render(<ModelDetailsDrawer {...baseProps} model={{ ...mockModel, parsedImages: [] }} onModelUpdate={onModelUpdate} />);

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByPlaceholderText(/add your personal notes/i), { target: { value: 'Print at 0.2' } });
    fireEvent.click(screen.getAllByRole('button', { name: /save/i })[0]);

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('The disk is full'));
    expect(screen.getByDisplayValue('Print at 0.2')).toBeInTheDocument();
    expect(onModelUpdate).not.toHaveBeenCalled();
  });
});

