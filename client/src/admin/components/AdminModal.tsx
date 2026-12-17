import React, { useEffect } from 'react';
import { CloseIcon } from '../../components/ui/Icons';

interface AdminModalProps {
  open: boolean;
  title: string;
  subtitle?: string;
  maxWidthClass?: string;
  headerRight?: React.ReactNode;
  noPaddingBody?: boolean;
  onClose: () => void;
  children: React.ReactNode;
}

export const AdminModal: React.FC<AdminModalProps> = ({
  open,
  title,
  subtitle,
  maxWidthClass = 'max-w-[440px]',
  headerRight,
  noPaddingBody = false,
  onClose,
  children,
}) => {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className={`w-full ${maxWidthClass} max-h-[90dvh] rounded-xl bg-white border border-black/10 shadow-xl flex flex-col overflow-hidden`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-3.5 border-b border-black/[0.08] flex items-center justify-between gap-3 bg-[#FAFAFC] shrink-0">
          <div className="min-w-0">
            <h3 className="text-[15px] font-semibold text-[#161617] truncate">{title}</h3>
            {subtitle && (
              <p className="text-[11px] font-mono text-[#8E8E93] truncate">{subtitle}</p>
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {headerRight}
            <button
              type="button"
              aria-label="关闭弹窗"
              onClick={onClose}
              className="w-7 h-7 rounded-md text-[#8E8E93] hover:text-[#161617] hover:bg-black/[0.04] flex items-center justify-center transition-colors"
            >
              <CloseIcon size={14} strokeWidth={1.8} />
            </button>
          </div>
        </div>

        <div className={`overflow-y-auto flex-1 ${noPaddingBody ? '' : 'p-5'}`}>{children}</div>
      </div>
    </div>
  );
};
