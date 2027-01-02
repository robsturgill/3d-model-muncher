import * as React from 'react';
import { createRoot, Root } from 'react-dom/client';
import type { WebGLRenderer } from 'three';
import { Canvas, useThree } from '@react-three/fiber';
import { SharedModelScene } from '../components/SharedModelScene';
import { releaseModel } from './modelCache';
import { Skeleton } from '../components/ui/skeleton';

export interface ViewerStageProps {
  modelUrl?: string;
  autoRotate?: boolean;
  materialType?: 'standard' | 'normal';
  customColor?: string;
  isWireframe?: boolean;
  onModelLoaded?: () => void;
}

class StageErrorBoundary extends React.Component<{ onError: (error: Error) => void; children?: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: Error) { this.props.onError(error); }
  render() { return this.state.failed ? null : this.props.children; }
}

// The renderer remembers the buffers it bound last, which would keep the last
// model viewed. Runs after the model's own cleanup has disposed of it.
function ForgetLastModel() {
  const gl = useThree(state => state.gl);
  React.useEffect(() => { gl.resetState(); }, [gl]);
  return null;
}

// The 3D viewer's one renderer. three.js has module-wide textures that keep
// every renderer they were drawn with alive, along with the last model it drew,
// so a <Canvas> per opening of the viewer is never freed. This one is mounted
// once and moved into whichever element is showing it.
class ViewerStageClass {
  private container: HTMLDivElement | null = null;
  private root: Root | null = null;
  private renderer: WebGLRenderer | null = null;
  private modelUrl?: string;
  private views = 0;

  get canvas(): HTMLCanvasElement | null {
    return this.container?.querySelector('canvas') ?? null;
  }

  show(host: HTMLElement, props: ViewerStageProps, onError: (error: Error) => void) {
    // A context the browser took away may never come back: start again
    if (this.renderer?.getContext().isContextLost()) this.destroy();
    if (!this.container || !this.root) {
      this.container = document.createElement('div');
      // Stops ThreeJSManager's cleanup from taking the WebGL context away
      this.container.setAttribute('data-three-active', 'true');
      this.root = createRoot(this.container);
    }
    if (this.container.parentElement !== host) {
      this.views += 1;
      this.container.removeAttribute('aria-hidden');
      this.container.style.cssText = 'width:100%;height:100%';
      host.appendChild(this.container);
    }
    if (this.modelUrl && this.modelUrl !== props.modelUrl) releaseModel(this.modelUrl);
    this.modelUrl = props.modelUrl;
    this.render(props, (error) => {
      // A file that failed to load can leave the renderer unusable
      this.destroy();
      onError(error);
    });
  }

  /** Take the model out of the scene and move the canvas out of `host`. */
  hide(host: HTMLElement) {
    if (!this.container || this.container.parentElement !== host) return;
    // Parked off screen rather than detached: a canvas without a size is not
    // updated, which would leave the model in the scene
    this.container.setAttribute('aria-hidden', 'true');
    this.container.style.cssText = 'position:fixed;left:-9999px;top:0;width:300px;height:300px';
    document.body.appendChild(this.container);
    this.render();
    if (this.modelUrl) releaseModel(this.modelUrl);
    this.modelUrl = undefined;
  }

  private render(props?: ViewerStageProps, onError: (error: Error) => void = () => this.destroy()) {
    this.root?.render(
      <StageErrorBoundary onError={onError}>
        {/* Covers the canvas while the environment map is loading */}
        <React.Suspense fallback={<Skeleton className="w-full h-full" />}>
          <Canvas
            shadows
            gl={{
              antialias: true,
              alpha: true,
              // set to true to allow capturing the canvas via toDataURL()
              preserveDrawingBuffer: true,
              powerPreference: 'high-performance',
              stencil: false,
              depth: true,
            }}
            style={{ background: 'transparent' }}
            dpr={Math.min(window.devicePixelRatio, 2)}
            frameloop="demand"
            // Scroll tracking would hold on to the elements around the first host
            resize={{ scroll: false }}
            onCreated={({ gl }) => { this.renderer = gl; }}
          >
            {/* A new key for each view, so camera and controls start afresh */}
            {props ? <SharedModelScene key={this.views} {...props} /> : <ForgetLastModel />}
          </Canvas>
        </React.Suspense>
      </StageErrorBoundary>
    );
  }

  private destroy() {
    const { root, container, modelUrl } = this;
    this.root = null;
    this.container = null;
    this.renderer = null;
    this.modelUrl = undefined;
    if (modelUrl) releaseModel(modelUrl);
    // Not while React is still committing the failed render
    setTimeout(() => {
      root?.unmount();
      container?.remove();
    });
  }
}

export const ViewerStage = new ViewerStageClass();
