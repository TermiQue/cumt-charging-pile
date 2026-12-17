import { useEffect, useState } from 'react';

/**
 * 2-rAF 进场与延迟卸载折叠动效 Hook（复用至 PileRow 详情展开与 TopNav 修改密码表单）
 */
export function useCollapsibleMount(
  open: boolean,
  exitDurationMs = 300,
  onAfterClose?: () => void
): { shouldRender: boolean; isVisible: boolean } {
  const [shouldRender, setShouldRender] = useState(open);
  const [isVisible, setIsVisible] = useState(open);

  useEffect(() => {
    let raf1 = 0;
    let raf2 = 0;
    let exitTimer: number | null = null;

    if (open) {
      setShouldRender(true);
      raf1 = window.requestAnimationFrame(() => {
        raf2 = window.requestAnimationFrame(() => {
          setIsVisible(true);
        });
      });
    } else {
      setIsVisible(false);
      exitTimer = window.setTimeout(() => {
        setShouldRender(false);
        onAfterClose?.();
      }, exitDurationMs);
    }

    return () => {
      if (raf1) window.cancelAnimationFrame(raf1);
      if (raf2) window.cancelAnimationFrame(raf2);
      if (exitTimer !== null) window.clearTimeout(exitTimer);
    };
  }, [open, exitDurationMs, onAfterClose]);

  return { shouldRender, isVisible };
}
