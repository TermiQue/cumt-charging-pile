import React, { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { renderSanitizedGfmMarkdown } from '../../utils/markdownRenderer';
import { fetchAdminHelpDocApi, saveAdminHelpDocApi } from '../adminApi';
import { AlertBanner } from '../components/AlertBanner';
import { SegmentedControl, SegmentOption } from '../components/SegmentedControl';
import { useTransientNotice } from '../components/useTransientNotice';

const MOBILE_VIEW_OPTIONS: ReadonlyArray<SegmentOption<'edit' | 'preview'>> = [
  { key: 'edit', label: '编辑源码' },
  { key: 'preview', label: '实时预览' },
];

interface HelpEditorTabProps {
  onDirtyChange?: (dirty: boolean) => void;
}

export const HelpEditorTab: React.FC<HelpEditorTabProps> = ({ onDirtyChange }) => {
  const [markdown, setMarkdown] = useState('');
  const [savedBaseline, setSavedBaseline] = useState('');
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [sizeBytes, setSizeBytes] = useState(0);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [mobileView, setMobileView] = useState<'edit' | 'preview'>('edit');
  const [error, setError] = useState<string | null>(null);
  const { notice, showNotice } = useTransientNotice<string>();

  const abortRef = useRef<AbortController | null>(null);

  const loadDoc = useCallback(async () => {
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;

    setLoading(true);
    setError(null);
    try {
      const res = await fetchAdminHelpDocApi(ac.signal);
      if (ac.signal.aborted) return;
      setMarkdown(res.markdown);
      setSavedBaseline(res.markdown);
      setUpdatedAt(res.updatedAt);
      setSizeBytes(res.sizeBytes);
    } catch (err) {
      if (ac.signal.aborted) return;
      setError(err instanceof Error ? err.message : '读取帮助文档失败');
    } finally {
      if (!ac.signal.aborted) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadDoc();
    return () => abortRef.current?.abort();
  }, [loadDoc]);

  const isDirty = markdown !== savedBaseline;

  useEffect(() => {
    onDirtyChange?.(isDirty);
    return () => onDirtyChange?.(false);
  }, [isDirty, onDirtyChange]);

  const handleSave = async () => {
    if (saving || !markdown.trim()) return;
    setSaving(true);
    setError(null);
    try {
      const res = await saveAdminHelpDocApi(markdown);
      setSavedBaseline(markdown);
      setUpdatedAt(res.updatedAt);
      setSizeBytes(res.sizeBytes);
      showNotice('已保存并热更新至前台「使用帮助」页面（自动留存备份 help.md.bak）', 2800);
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存帮助文档失败');
    } finally {
      setSaving(false);
    }
  };

  // 使用 useDeferredValue 延迟解析大文档，保证编辑区高速敲击零卡顿且与前台 GFM Alerts 渲染 100% 一致
  const deferredMarkdown = useDeferredValue(markdown);
  const sanitizedPreview = useMemo(
    () => renderSanitizedGfmMarkdown(deferredMarkdown),
    [deferredMarkdown]
  );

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
          <div className="lg:hidden">
            <SegmentedControl
              options={MOBILE_VIEW_OPTIONS}
              value={mobileView}
              onChange={setMobileView}
            />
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

      <AlertBanner tone="success" message={notice} />
      <AlertBanner tone="error" message={error} />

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
