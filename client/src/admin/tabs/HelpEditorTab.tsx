import DOMPurify from 'dompurify';
import 'github-markdown-css/github-markdown-light.css';
import { Marked } from 'marked';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { fetchAdminHelpDocApi, saveAdminHelpDocApi } from '../adminApi';

const previewMarked = new Marked({
  gfm: true,
  breaks: true,
});

export const HelpEditorTab: React.FC = () => {
  const [markdown, setMarkdown] = useState('');
  const [savedBaseline, setSavedBaseline] = useState('');
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [sizeBytes, setSizeBytes] = useState(0);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [mobileView, setMobileView] = useState<'edit' | 'preview'>('edit');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadDoc = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchAdminHelpDocApi();
      setMarkdown(res.markdown);
      setSavedBaseline(res.markdown);
      setUpdatedAt(res.updatedAt);
      setSizeBytes(res.sizeBytes);
    } catch (err) {
      setError(err instanceof Error ? err.message : '读取帮助文档失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDoc();
  }, [loadDoc]);

  const handleSave = async () => {
    if (saving || !markdown.trim()) return;
    setSaving(true);
    setError(null);
    try {
      const res = await saveAdminHelpDocApi(markdown);
      setSavedBaseline(markdown);
      setUpdatedAt(res.updatedAt);
      setSizeBytes(res.sizeBytes);
      setNotice('已保存并热更新至前台「使用帮助」页面（自动留存备份 help.md.bak）');
      window.setTimeout(() => setNotice(null), 2800);
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存帮助文档失败');
    } finally {
      setSaving(false);
    }
  };

  const sanitizedPreview = useMemo(() => {
    if (!markdown) return '';
    const raw = previewMarked.parse(markdown, { async: false }) as string;
    return DOMPurify.sanitize(raw, {
      ADD_TAGS: ['svg', 'path', 'kbd', 'details', 'summary', 'input', 'video', 'source'],
      ADD_ATTR: [
        'viewBox',
        'd',
        'fill',
        'width',
        'height',
        'aria-hidden',
        'class',
        'target',
        'rel',
        'type',
        'checked',
        'disabled',
        'open',
        'align',
        'id',
        'src',
        'poster',
        'controls',
        'playsinline',
        'webkit-playsinline',
        'x5-playsinline',
        'preload',
        'muted',
        'loop',
        'controlslist',
      ],
    });
  }, [markdown]);

  const isDirty = markdown !== savedBaseline;

  return (
    <div className="space-y-4">
      <div className="p-4 rounded-xl border border-black/[0.08] bg-white flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-[15px] font-semibold text-[#161617]">
              帮助文档（help.md）在线编辑与实时预览
            </h2>
            {isDirty && (
              <span className="px-2 py-0.5 rounded bg-[#D97706]/15 text-[#B45309] text-[11px] font-medium">
                有未保存修改
              </span>
            )}
          </div>
          <p className="text-xs text-[#8E8E93] tabular-nums">
            当前大小 {sizeBytes.toLocaleString()} Bytes
            {updatedAt
              ? ` · 上次发布于 ${new Date(updatedAt).toLocaleString('zh-CN', { hour12: false })}`
              : ''}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div className="lg:hidden inline-flex p-0.5 rounded-lg bg-black/[0.04] border border-black/[0.06] text-xs">
            <button
              type="button"
              onClick={() => setMobileView('edit')}
              className={`px-2.5 py-1 rounded-md font-medium ${
                mobileView === 'edit' ? 'bg-white text-[#161617] shadow-sm' : 'text-[#6E6E73]'
              }`}
            >
              编辑源码
            </button>
            <button
              type="button"
              onClick={() => setMobileView('preview')}
              className={`px-2.5 py-1 rounded-md font-medium ${
                mobileView === 'preview' ? 'bg-white text-[#161617] shadow-sm' : 'text-[#6E6E73]'
              }`}
            >
              实时预览
            </button>
          </div>

          <button
            type="button"
            disabled={loading || saving}
            onClick={() => void loadDoc()}
            className="px-3 h-8 rounded-lg border border-black/10 hover:border-black/25 text-xs text-[#161617]"
          >
            重新读取
          </button>
          <button
            type="button"
            disabled={loading || saving || !markdown.trim()}
            onClick={() => void handleSave()}
            className="px-4 h-8 rounded-lg bg-[#428675] hover:bg-[#387364] disabled:opacity-55 text-xs font-medium text-white transition-colors"
          >
            {saving ? '发布中...' : '保存并立即发布'}
          </button>
        </div>
      </div>

      {notice && (
        <div className="px-4 py-2.5 rounded-lg border border-[#428675]/30 bg-[#428675]/[0.06] text-xs text-[#428675] font-medium">
          {notice}
        </div>
      )}
      {error && (
        <div className="px-4 py-2.5 rounded-lg border border-[#AB372F]/25 bg-[#AB372F]/[0.04] text-xs text-[#AB372F]">
          {error}
        </div>
      )}

      {loading ? (
        <div className="p-8 text-center text-xs text-[#8E8E93]">加载 help.md 中...</div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div
            className={`${
              mobileView === 'preview' ? 'hidden lg:flex' : 'flex'
            } flex-col rounded-xl border border-black/[0.08] bg-white overflow-hidden`}
          >
            <div className="px-3.5 py-2 border-b border-black/[0.06] bg-black/[0.015] text-xs font-medium text-[#6E6E73] flex items-center justify-between">
              <span>Markdown 源码</span>
              <span className="text-[11px] text-[#8E8E93] tabular-nums">
                {markdown.length} 字符
              </span>
            </div>
            <textarea
              value={markdown}
              onChange={(e) => setMarkdown(e.target.value)}
              spellCheck={false}
              className="w-full min-h-[540px] flex-1 p-4 font-mono text-[13px] leading-relaxed text-[#161617] focus:outline-none resize-y"
            />
          </div>

          <div
            className={`${
              mobileView === 'edit' ? 'hidden lg:flex' : 'flex'
            } flex-col rounded-xl border border-black/[0.08] bg-white overflow-hidden`}
          >
            <div className="px-3.5 py-2 border-b border-black/[0.06] bg-black/[0.015] text-xs font-medium text-[#6E6E73]">
              前台 GitHub GFM 实时渲染预览
            </div>
            <div className="p-5 max-h-[640px] overflow-y-auto">
              <article
                className="markdown-body !bg-white !text-[#1f2328] text-[14.5px] leading-relaxed"
                dangerouslySetInnerHTML={{ __html: sanitizedPreview }}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
