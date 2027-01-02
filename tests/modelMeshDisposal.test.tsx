import * as THREE from 'three';
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ModelMesh } from '../src/components/ModelMesh';

const { files } = vi.hoisted(() => ({ files: new Map<string, unknown>() }));

vi.mock('@react-three/fiber', () => ({
  useLoader: (_loader: unknown, url: string) => files.get(url),
}));

// The viewer's renderer outlives each model, so GPU memory is only freed here
describe('ModelMesh GPU resources', () => {
  let geometry: THREE.BufferGeometry;
  let next: THREE.BufferGeometry;
  const materialDispose = () => vi.spyOn(THREE.Material.prototype, 'dispose');

  beforeEach(() => {
    geometry = new THREE.BoxGeometry();
    next = new THREE.BoxGeometry();
    files.set('/models/one.stl', geometry);
    files.set('/models/two.stl', next);
    // <primitive> means nothing to react-dom
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('keeps the geometry uploaded while the model is restyled', () => {
    const dispose = vi.spyOn(geometry, 'dispose');
    const { rerender } = render(<ModelMesh modelUrl="/models/one.stl" customColor="#ff0000" />);
    rerender(<ModelMesh modelUrl="/models/one.stl" customColor="#00ff00" />);
    rerender(<ModelMesh modelUrl="/models/one.stl" materialType="normal" />);

    expect(dispose).not.toHaveBeenCalled();
  });

  it('frees the geometry and every material used when it leaves the scene', () => {
    const dispose = vi.spyOn(geometry, 'dispose');
    const materials = materialDispose();
    const { rerender, unmount } = render(<ModelMesh modelUrl="/models/one.stl" customColor="#ff0000" />);
    rerender(<ModelMesh modelUrl="/models/one.stl" customColor="#00ff00" />);
    unmount();

    expect(dispose).toHaveBeenCalledTimes(1);
    expect(materials).toHaveBeenCalledTimes(2);
  });

  it('frees the previous model when another takes its place', () => {
    const dispose = vi.spyOn(geometry, 'dispose');
    const nextDispose = vi.spyOn(next, 'dispose');
    const { rerender } = render(<ModelMesh modelUrl="/models/one.stl" />);
    rerender(<ModelMesh modelUrl="/models/two.stl" />);

    expect(dispose).toHaveBeenCalledTimes(1);
    expect(nextDispose).not.toHaveBeenCalled();
  });
});
