import * as React from 'react';
import { createRoot, Root } from 'react-dom/client';
import { Canvas, useLoader } from '@react-three/fiber';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader';
import { ThreeMFLoader } from 'three/examples/jsm/loaders/3MFLoader';
import type { Scene } from 'three';
import { SharedModelScene } from '../components/SharedModelScene';
import { ConfigManager } from '../utils/configManager';
import { encodeModelUrl } from './downloadUtils';


// Shared scene for offscreen capture, matching color and material type from config
function OffscreenScene({ modelUrl, onModelLoaded }: { modelUrl?: string; onModelLoaded?: () => void }) {
  let customColor: string | undefined = undefined;
  let materialType: 'standard' | 'normal' = 'standard';
  try {
    const config = ConfigManager.loadConfig();
    customColor = config?.settings?.defaultModelColor || '#aaaaaa';
    if (config?.settings?.defaultMaterialType === 'normal') {
      materialType = 'normal';
    }
  } catch {}
  return (
    <SharedModelScene
      modelUrl={modelUrl}
      customColor={customColor}
      materialType={materialType}
      onModelLoaded={onModelLoaded}
    />
  );
}

// One renderer serves every capture. three.js has module-wide textures that
// keep each renderer they were drawn with alive, so a renderer per model would
// hold on to every model of a bulk run until the page is closed.
class RendererPoolClass {
  private container: HTMLDivElement | null = null;
  private root: Root | null = null;
  private scene: Scene | null = null;
  private captures = 0;

  async ensureMounted() {
    if (this.root) return;
    this.container = document.createElement('div');
    this.container.style.position = 'fixed';
    this.container.style.left = '-9999px';
    this.container.style.top = '0';
    this.container.style.width = '637px';
    this.container.style.height = '637px';
    this.container.setAttribute('aria-hidden', 'true');
    document.body.appendChild(this.container);
    this.root = createRoot(this.container);
  }

  private render(modelUrl?: string, onModelLoaded?: () => void) {
    this.root?.render(
      React.createElement(
        'div',
        { style: { width: 637, height: 637 } },
        React.createElement(
          Canvas,
          {
            shadows: true,
            style: { width: '637px', height: '637px', background: 'transparent' },
            gl: { antialias: true, preserveDrawingBuffer: true, powerPreference: 'high-performance' },
            dpr: Math.min(window.devicePixelRatio, 2),
            frameloop: 'demand',
            onCreated: ({ scene }: { scene: Scene }) => { this.scene = scene; }
          },
          // A new key for each capture, so the camera is fitted from scratch
          modelUrl
            ? React.createElement(OffscreenScene, { key: this.captures, modelUrl, onModelLoaded })
            : null
        )
      )
    );
  }

  /** Take the model out of the scene, then free its GPU buffers. */
  private async removeModel() {
    const meshes: any[] = [];
    this.scene?.traverse((object: any) => { if (object.isMesh) meshes.push(object); });
    this.render();
    // Dispose only once it has left the scene: a frame drawn in between would
    // upload it again
    await new Promise(res => setTimeout(res, 100));
    for (const mesh of meshes) {
      mesh.geometry?.dispose();
      for (const material of [mesh.material].flat()) {
        material?.map?.dispose();
        material?.dispose();
      }
    }
  }

  /** Throw the renderer away; the next capture builds a new one. */
  private destroy() {
    try { this.root?.unmount(); } catch (e) {}
    this.container?.remove();
    this.root = null;
    this.container = null;
    this.scene = null;
  }

  async captureModel(modelUrl?: string, timeout = 20000): Promise<string | null> {
    await this.ensureMounted();
    if (!this.root || !this.container) return null;
    this.captures += 1;

    return await new Promise<string | null>((resolve) => {
      let settled = false;
      const finish = async (data: string | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeoutId);
        if (data) {
          await this.removeModel();
        } else {
          // A file that failed to load can leave the renderer unusable
          this.destroy();
        }
        // useLoader caches every parsed model for the life of the page
        if (modelUrl) {
          const loader = modelUrl.toLowerCase().endsWith('.stl') ? STLLoader : ThreeMFLoader;
          useLoader.clear(loader as any, encodeModelUrl(modelUrl));
        }
        resolve(data);
      };
      const timeoutId = setTimeout(() => finish(null), timeout);

      const grab = (retry: boolean) => {
        if (settled) return;
        const canvas = this.container?.querySelector('canvas');
        if (!canvas && retry) {
          setTimeout(() => grab(false), 300);
          return;
        }
        let data: string | null = null;
        try { data = canvas?.toDataURL('image/png') ?? null; } catch (e) {}
        finish(data);
      };

      // Wait for bounds/camera fit animation to finish (match main viewer zoom-out)
      this.render(modelUrl, () => setTimeout(() => grab(true), 600));
    });
  }
}

export const RendererPool = new RendererPoolClass();

export default RendererPool;
