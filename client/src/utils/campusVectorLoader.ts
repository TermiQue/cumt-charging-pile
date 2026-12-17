import { useEffect, useState } from 'react';
import { CampusCode } from '../types';

export interface CampusVectorLayer {
  c: string;
  p: string;
  pl?: string;
  w: string;
  cr: string;
  mr?: string;
  fp?: string;
  b: string;
  l: Array<[number, number, string, number?]>;
  piles: Array<[string, number, number]>;
}

const layerCache: Partial<Record<CampusCode, CampusVectorLayer>> = {};
const inflightMap: Partial<Record<CampusCode, Promise<CampusVectorLayer>>> = {};

export function getCachedCampusVectorLayer(campus: CampusCode): CampusVectorLayer | null {
  return layerCache[campus] ?? null;
}

export function loadCampusVectorLayer(campus: CampusCode): Promise<CampusVectorLayer> {
  const cached = layerCache[campus];
  if (cached) return Promise.resolve(cached);

  const pending = inflightMap[campus];
  if (pending) return pending;

  const loader = (
    campus === 'nh'
      ? import('../data/campusMiniMap.nh.json')
      : import('../data/campusMiniMap.wc.json')
  )
    .then((mod) => {
      const geo = mod.default as unknown as CampusVectorLayer;
      layerCache[campus] = geo;
      return geo;
    })
    .finally(() => {
      delete inflightMap[campus];
    });

  inflightMap[campus] = loader;
  return loader;
}

export function useCampusVectorLayer(campus: CampusCode): CampusVectorLayer | null {
  const [layer, setLayer] = useState<CampusVectorLayer | null>(
    () => layerCache[campus] ?? null
  );

  useEffect(() => {
    const cached = layerCache[campus];
    if (cached) {
      setLayer(cached);
      return;
    }
    let cancelled = false;
    void loadCampusVectorLayer(campus).then((loaded) => {
      if (!cancelled) {
        setLayer(loaded);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [campus]);

  return layer;
}
