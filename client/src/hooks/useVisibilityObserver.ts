import { RefObject, useEffect } from 'react';

type ObserveCallback = (suid: string, isNear: boolean, isStrictlyVisible: boolean) => void;

interface ObservedRecord {
  suid: string;
  near: boolean;
  visible: boolean;
  callback: ObserveCallback;
}

const registry = new Map<Element, ObservedRecord>();
let sharedPreloadObserver: IntersectionObserver | null = null;
let sharedVisibleObserver: IntersectionObserver | null = null;

function ensureObservers(): {
  preload: IntersectionObserver;
  visible: IntersectionObserver;
} {
  if (!sharedPreloadObserver) {
    sharedPreloadObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const rec = registry.get(entry.target);
          if (!rec) continue;
          rec.near = entry.isIntersecting;
          rec.callback(rec.suid, rec.near || rec.visible, rec.visible);
        }
      },
      { rootMargin: '320px 0px' }
    );
  }

  if (!sharedVisibleObserver) {
    sharedVisibleObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const rec = registry.get(entry.target);
          if (!rec) continue;
          rec.visible = entry.isIntersecting;
          rec.callback(rec.suid, rec.near || rec.visible, rec.visible);
        }
      },
      { rootMargin: '0px' }
    );
  }

  return {
    preload: sharedPreloadObserver,
    visible: sharedVisibleObserver,
  };
}

function disposeObserversIfIdle(): void {
  if (registry.size > 0) return;
  sharedPreloadObserver?.disconnect();
  sharedPreloadObserver = null;
  sharedVisibleObserver?.disconnect();
  sharedVisibleObserver = null;
}

/**
 * 全局共享双 IntersectionObserver 单例池（空闲时自动释放 Observer 实例避免残留）
 */
export function usePileVisibilityObserver(
  ref: RefObject<HTMLElement | null>,
  suid: string,
  onObserveChange: ObserveCallback
): void {
  useEffect(() => {
    const node = ref.current;
    if (!node || typeof IntersectionObserver === 'undefined') return;

    const { preload, visible } = ensureObservers();
    registry.set(node, {
      suid,
      near: false,
      visible: false,
      callback: onObserveChange,
    });

    preload.observe(node);
    visible.observe(node);

    return () => {
      preload.unobserve(node);
      visible.unobserve(node);
      registry.delete(node);
      onObserveChange(suid, false, false);
      disposeObserversIfIdle();
    };
  }, [ref, suid, onObserveChange]);
}
