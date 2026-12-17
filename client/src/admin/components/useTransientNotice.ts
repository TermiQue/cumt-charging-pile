import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * 定时自动消失提示 Hook：每次重触发先清除旧定时器，组件卸载时可靠清理，彻底消除提示闪烁竞态与内存泄漏
 */
export function useTransientNotice<T = string>() {
  const [notice, setNotice] = useState<T | null>(null);
  const timerRef = useRef<number | null>(null);

  const clearNotice = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setNotice(null);
  }, []);

  const showNotice = useCallback((value: T, durationMs = 2600) => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }
    setNotice(value);
    timerRef.current = window.setTimeout(() => {
      setNotice(null);
      timerRef.current = null;
    }, durationMs);
  }, []);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  return { notice, showNotice, clearNotice };
}
