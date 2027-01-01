// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { ModelCard } from '../../src/components/ModelCard';
import type { Model } from '../../src/types/model';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('ModelCard related files menu', () => {
  it('downloads a file with # or % in its name from the escaped address', async () => {
    const clicked: { href: string | null; download: string }[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicked.push({ href: this.getAttribute('href'), download: this.download });
    });
    const model = {
      id: 'm', name: 'Sculpture', tags: [], modelUrl: '/models/m.3mf',
      related_files: ['sub/S-#02 (100%).gcode'],
    } as unknown as Model;
    const onClick = vi.fn();

    render(<ModelCard model={model} onClick={onClick} />);
    // Under vitest the menu content is always rendered, so there is nothing to open
    fireEvent.click(screen.getByText('S-#02 (100%).gcode'));

    expect(clicked).toEqual([
      { href: '/models/sub/S-%2302 (100%25).gcode', download: 'S-#02 (100%).gcode' },
    ]);
    expect(onClick).not.toHaveBeenCalled();
  });
});
