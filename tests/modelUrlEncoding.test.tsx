/* @vitest-environment jsdom */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render } from '@testing-library/react';

const loaded: string[] = [];
vi.mock('@react-three/fiber', () => ({
  useLoader: (_loader: unknown, url: string) => {
    loaded.push(url);
    throw new Error('stop after the request');
  },
}));

import { triggerDownload } from '../src/utils/downloadUtils';
import { ModelMesh } from '../src/components/ModelMesh';

afterEach(() => {
  vi.restoreAllMocks();
  loaded.length = 0;
});

// '#' starts a fragment, '?' a query and '%' an escape: all must be escaped in a request
const raw = '/models/sub/Sculpture-#02 (100%)?.3mf';
const escaped = '/models/sub/Sculpture-%2302 (100%25)%3F.3mf';

describe('model files with #, ? or % in the name', () => {
  it('downloads from the escaped address and keeps the file name', () => {
    const clicked: { href: string | null; download: string }[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicked.push({ href: this.getAttribute('href'), download: this.download });
    });

    triggerDownload(raw);

    expect(clicked).toEqual([{ href: escaped, download: 'Sculpture-#02 (100%)?.3mf' }]);
  });

  it('leaves absolute and data addresses alone in the 3D viewer', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const url of [raw, 'blob:http://host/abc#x.stl']) {
      expect(() => render(<ModelMesh modelUrl={url} />)).toThrow('stop after the request');
    }
    expect([...new Set(loaded)]).toEqual([escaped, 'blob:http://host/abc#x.stl']);
  });
});
