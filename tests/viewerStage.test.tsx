import * as React from 'react';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader';
import { ThreeMFLoader } from 'three/examples/jsm/loaders/3MFLoader';
import { act, cleanup } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ViewerStage } from '../src/utils/viewerStage';
import { ThreeJSManager } from '../src/utils/threeJSManager';

const { clear, canvases, shown, context } = vi.hoisted(() => ({
  context: { lost: false },
  clear: vi.fn(),
  canvases: new Set<Element>(),
  shown: new Set<string>(),
}));

vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children, onCreated }: { children?: React.ReactNode; onCreated: (state: unknown) => void }) => {
    React.useEffect(() => {
      onCreated({ gl: { getContext: () => ({ isContextLost: () => context.lost }) } });
    }, []);
    return (
      <>
        <canvas ref={el => { if (el) canvases.add(el); }} />
        {children}
      </>
    );
  },
  useLoader: Object.assign(vi.fn(), { clear }),
  useThree: () => ({ resetState: vi.fn() }),
}));
vi.mock('../src/components/SharedModelScene', () => ({
  // A "broken" model throws, as useLoader does for a file it cannot parse
  SharedModelScene: ({ modelUrl }: { modelUrl: string }) => {
    if (modelUrl.includes('broken')) throw new Error('cannot parse');
    React.useEffect(() => {
      shown.add(modelUrl);
      return () => { shown.delete(modelUrl); };
    }, [modelUrl]);
    return null;
  },
}));

const settle = () => act(() => new Promise(res => setTimeout(res, 20)));
const newHost = () => document.body.appendChild(document.createElement('div'));
const show = async (host: HTMLElement, modelUrl: string, onError = vi.fn()) => {
  await act(async () => { ViewerStage.show(host, { modelUrl }, onError); });
  await settle();
};
const hide = async (host: HTMLElement) => {
  await act(async () => { ViewerStage.hide(host); });
  await settle();
  host.remove();
};

// The viewer is opened many times in one page, so closing it must keep nothing
describe('ViewerStage', () => {
  beforeEach(() => {
    clear.mockClear();
    shown.clear();
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('moves one renderer between openings of the viewer', async () => {
    canvases.clear();
    const first = newHost();
    await show(first, '/models/one.stl');
    const canvas = ViewerStage.canvas;
    expect(first.contains(canvas)).toBe(true);
    await hide(first);

    const second = newHost();
    await show(second, '/models/two.stl');
    expect(second.contains(canvas)).toBe(true);
    expect(canvases.size).toBe(1);
    await hide(second);
  });

  it('takes the model out and drops it from the loader cache on close', async () => {
    const host = newHost();
    await show(host, '/models/part #1.stl');
    expect([...shown]).toEqual(['/models/part #1.stl']);
    await hide(host);

    expect([...shown]).toEqual([]);
    expect(clear.mock.calls).toEqual([[STLLoader, '/models/part %231.stl']]);
  });

  it('drops the previous model when the viewer changes model', async () => {
    const host = newHost();
    await show(host, '/models/plate.3mf');
    await show(host, '/models/two.stl');

    expect(clear.mock.calls).toEqual([[ThreeMFLoader, '/models/plate.3mf']]);
    await hide(host);
  });

  it('reports a model that fails to load and starts a new renderer', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const onError = vi.fn();
    const first = newHost();
    await show(first, '/models/broken.stl', onError);
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'cannot parse' }));
    expect(clear).toHaveBeenCalledWith(STLLoader, '/models/broken.stl');
    await hide(first);

    const second = newHost();
    await show(second, '/models/two.stl');
    expect([...shown]).toEqual(['/models/two.stl']);
    await hide(second);
  });

  it('replaces a renderer whose context was lost', async () => {
    const first = newHost();
    await show(first, '/models/one.stl');
    const canvas = ViewerStage.canvas;
    await hide(first);

    context.lost = true;
    const second = newHost();
    await show(second, '/models/two.stl');
    context.lost = false;

    expect(ViewerStage.canvas).not.toBe(canvas);
    expect(second.contains(ViewerStage.canvas)).toBe(true);
    await hide(second);
  });

  it('keeps its WebGL context through the cleanup that follows a viewer closing', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const loseContext = vi.fn();
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue({ getExtension: () => ({ loseContext }) } as any);
    const host = newHost();
    await show(host, '/models/one.stl');
    await hide(host);

    ThreeJSManager.register('test');
    ThreeJSManager.unregister('test');
    await new Promise(res => setTimeout(res, 150));

    expect(getContext).not.toHaveBeenCalled();
    expect(loseContext).not.toHaveBeenCalled();
  });
});
