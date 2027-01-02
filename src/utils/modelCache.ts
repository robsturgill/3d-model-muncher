import { useLoader } from '@react-three/fiber';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader';
import { ThreeMFLoader } from 'three/examples/jsm/loaders/3MFLoader';
import { encodeModelUrl } from './downloadUtils';

/** useLoader caches every parsed model for the life of the page; drop one. */
export function releaseModel(modelUrl: string) {
  const loader = modelUrl.toLowerCase().endsWith('.stl') ? STLLoader : ThreeMFLoader;
  useLoader.clear(loader as any, encodeModelUrl(modelUrl));
}
