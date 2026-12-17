import React, { useEffect, useMemo, useState } from 'react';
import { fetchHelpMarkdown } from '../api';
import { renderSanitizedGfmMarkdown } from '../utils/markdownRenderer';

interface HelpPageProps {
  onBack: () => void;
}

// 会话级内存缓存：重复进入帮助页零延迟渲染，同时后台静默校对服务端最新文案（配合 ETag 304 零带宽）
let cachedHelpMarkdown: string | null = null;

export const HelpPage: React.FC<HelpPageProps> = React.memo(({ onBack }) => {
  const [markdown, setMarkdown] = useState<string>(() => cachedHelpMarkdown ?? '');
  const [loading, setLoading] = useState<boolean>(() => cachedHelpMarkdown === null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    window.scrollTo(0, 0);
    const ac = new AbortController();
    const hadCache = cachedHelpMarkdown !== null;
    if (!hadCache) {
      setLoading(true);
    }
    setError(null);

    void fetchHelpMarkdown(ac.signal)
      .then((res) => {
        if (ac.signal.aborted) return;
        const next = res.markdown || '';
        cachedHelpMarkdown = next;
        setMarkdown(next);
      })
      .catch(() => {
        if (ac.signal.aborted) return;
        if (!hadCache) {
          setError('帮助文档加载失败，请稍后重试');
        }
      })
      .finally(() => {
        if (!ac.signal.aborted) {
          setLoading(false);
        }
      });

    return () => {
      ac.abort();
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onBack();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onBack]);

  const sanitizedHtml = useMemo(() => renderSanitizedGfmMarkdown(markdown), [markdown]);

  return (
    <main className="w-full max-w-[640px] lg:max-w-[880px] mx-auto px-4 lg:px-8 pt-6 lg:pt-9 pb-10 flex-1 bg-white">
      {loading ? (
        <div className="space-y-4 animate-pulse pt-2">
          <div className="h-7 w-52 bg-black/[0.06] rounded" />
          <div className="h-px w-full bg-black/[0.06]" />
          <div className="h-16 w-full bg-black/[0.04] rounded" />
          <div className="h-4 w-3/4 bg-black/[0.05] rounded" />
          <div className="h-4 w-5/6 bg-black/[0.05] rounded" />
          <div className="h-4 w-2/3 bg-black/[0.05] rounded" />
        </div>
      ) : error ? (
        <div className="py-12 text-center text-sm text-[#AB372F]">{error}</div>
      ) : (
        <article
          data-github-markdown="true"
          className="markdown-body !bg-white !text-[#1f2328] text-[15px] leading-relaxed"
          dangerouslySetInnerHTML={{ __html: sanitizedHtml }}
        />
      )}
    </main>
  );
});
HelpPage.displayName = 'HelpPage';
