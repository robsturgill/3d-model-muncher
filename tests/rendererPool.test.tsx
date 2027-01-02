import * as React from 'react';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader';
import { ThreeMFLoader } from 'three/examples/jsm/loaders/3MFLoader';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RendererPool } from '../src/utils/rendererPool';

const { clear, canvases } = vi.hoisted(() => ({ clear: vi.fn(), canvases: new Set<Element>() }));

vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children }: { children?: React.ReactNode }) => (
    <>
      <canvas ref={el => { if (el) canvases.add(el); }} />
      {children}
    </>
  ),
  useLoader: Object.assign(vi.fn(), { clear }),
}));
vi.mock('../src/components/SharedModelScene', () => ({
  // A "broken" model never reports that it loaded
  SharedModelScene: ({ modelUrl, onModelLoaded }: { modelUrl: string; onModelLoaded: () => void }) => {
    React.useEffect(() => {
      if (!modelUrl.includes('broken')) onModelLoaded();
    }, []);
    return null;
  },
}));

// The pool renders outside React's test scheduler, as it does in the browser
const capture = (url: string) => RendererPool.captureModel(url, 1500);

// Bulk generation captures hundreds of models in one page, so nothing may be
// kept from one capture to the next
describe('RendererPool.captureModel', () => {
  const actEnvironment = (globalThis as any).IS_REACT_ACT_ENVIRONMENT;

  beforeEach(() => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = false;
    clear.mockClear();
    canvases.clear();
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,AAAA');
  });
  afterEach(() => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = actEnvironment;
    vi.restoreAllMocks();
  });

  it('uses one renderer for successive captures', async () => {
    expect(await capture('/models/one.stl')).toBe('data:image/png;base64,AAAA');
    expect(await capture('/models/two.stl')).toBe('data:image/png;base64,AAAA');

    // No more than one, whether or not an earlier test left it mounted
    expect(canvases.size).toBeLessThanOrEqual(1);
  });

  it('keeps its WebGL context when the 3D viewer closes', async () => {
    await capture('/models/one.stl');
    const canvas = document.querySelector('canvas')!;

    // ThreeJSManager's cleanup drops the context of any canvas without this
    expect(canvas.closest('[data-three-active="true"]')).not.toBeNull();
  });

  it('releases each model from the loader cache', async () => {
    await capture('/models/a folder/part #1.stl');
    await capture('/models/plate.3MF');

    expect(clear.mock.calls).toEqual([
      [STLLoader, '/models/a folder/part %231.stl'],
      [ThreeMFLoader, '/models/plate.3MF'],
    ]);
  });

  it('starts a new renderer after a model fails to load', async () => {
    await capture('/models/one.stl');
    const [first] = canvases;
    expect(await capture('/models/broken.stl')).toBeNull();
    canvases.clear();
    expect(await capture('/models/two.stl')).toBe('data:image/png;base64,AAAA');

    expect(canvases.size).toBe(1);
    expect(canvases.has(first)).toBe(false);
    expect(clear).toHaveBeenCalledWith(STLLoader, '/models/broken.stl');
  });
});
