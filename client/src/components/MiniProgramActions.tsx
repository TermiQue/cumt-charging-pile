import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChargingPileItem } from '../types';
import {
  buildAlipayJumpTarget,
  generatePileQrDataUrl,
  isWeChatBrowser,
} from '../utils/miniProgramJump';

interface MiniProgramActionsProps {
  pile: Pick<ChargingPileItem, 'suid' | 'name'>;
  layout?: 'stacked' | 'inline';
}

export const MiniProgramActions: React.FC<MiniProgramActionsProps> = React.memo(
  ({ pile, layout = 'stacked' }) => {
    const inWeChat = useMemo(() => isWeChatBrowser(), []);
    const alipayTarget = useMemo(() => buildAlipayJumpTarget(pile.suid), [pile.suid]);

    const [qrOpen, setQrOpen] = useState(false);
    const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
    const [qrError, setQrError] = useState(false);

    // 微信环境下提前预热该桩二维码，点击「前往微信小程序」时零延迟呈现
    useEffect(() => {
      if (!inWeChat && !qrOpen) return;
      let cancelled = false;
      setQrError(false);

      generatePileQrDataUrl(pile.suid)
        .then((url) => {
          if (!cancelled) {
            setQrDataUrl(url);
          }
        })
        .catch(() => {
          if (!cancelled) {
            setQrError(true);
          }
        });

      return () => {
        cancelled = true;
      };
    }, [inWeChat, qrOpen, pile.suid]);

    useEffect(() => {
      if (!qrOpen) return;
      const handleKeyDown = (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
          setQrOpen(false);
        }
      };
      window.addEventListener('keydown', handleKeyDown);
      return () => window.removeEventListener('keydown', handleKeyDown);
    }, [qrOpen]);

    const textBtnClass =
      'group inline-flex items-center gap-0.5 text-left text-[12px] leading-snug text-[#161617]/85 hover:text-[#161617] active:opacity-60 transition-opacity whitespace-nowrap focus:outline-none';

    return (
      <>
        <div
          className={
            layout === 'inline'
              ? 'flex flex-wrap items-center gap-x-4 gap-y-1'
              : 'flex flex-col items-start gap-1 py-1'
          }
        >
          {inWeChat && (
            <button
              type="button"
              data-action="open-wechat-mp-qr"
              onClick={() => setQrOpen(true)}
              className={textBtnClass}
            >
              <span className="underline decoration-black/20 underline-offset-[3px] group-hover:decoration-black/55">
                前往微信小程序
              </span>
              <span
                aria-hidden="true"
                className="text-[12px] text-[#8E8E93] group-hover:text-[#161617]"
              >
                ›
              </span>
            </button>
          )}

          <a
            href={alipayTarget.href}
            data-action="open-alipay-mp"
            target={alipayTarget.openInNewTab ? '_blank' : undefined}
            rel={alipayTarget.openInNewTab ? 'noopener noreferrer' : undefined}
            className={textBtnClass}
          >
            <span className="underline decoration-black/20 underline-offset-[3px] group-hover:decoration-black/55">
              前往支付宝小程序
            </span>
            <span
              aria-hidden="true"
              className="text-[12px] text-[#8E8E93] group-hover:text-[#161617]"
            >
              ›
            </span>
          </a>
        </div>

        {qrOpen &&
          typeof document !== 'undefined' &&
          createPortal(
            <div
              role="dialog"
              aria-modal="true"
              aria-label={`${pile.name} 微信小程序二维码`}
              onClick={() => setQrOpen(false)}
              className="fixed inset-0 z-[75] bg-black/45 backdrop-blur-[2px] flex items-center justify-center px-6 animate-[fadeIn_160ms_ease-out]"
            >
              <div
                onClick={(e) => e.stopPropagation()}
                className="w-full max-w-[276px] bg-white rounded-xl px-5 pt-4 pb-5 shadow-[0_16px_42px_rgba(0,0,0,0.2)] text-center animate-[modalPop_180ms_cubic-bezier(0.32,0.72,0,1)]"
              >
                <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-black/[0.06]">
                  <span className="text-[14.5px] font-medium text-[#161617] truncate text-left">
                    {pile.name}
                  </span>
                  <button
                    type="button"
                    aria-label="关闭二维码"
                    onClick={() => setQrOpen(false)}
                    className="w-7 h-7 -mr-1 rounded-md flex items-center justify-center text-[#8E8E93] hover:text-[#161617] active:bg-black/[0.05] transition-colors shrink-0 focus:outline-none"
                  >
                    <svg
                      width="14"
                      height="14"
                      viewBox="0 0 16 16"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.8"
                      strokeLinecap="round"
                    >
                      <path d="M4 4l8 8M12 4l-8 8" />
                    </svg>
                  </button>
                </div>

                <div className="pt-3.5 pb-2.5 flex items-center justify-center">
                  {qrDataUrl ? (
                    <img
                      src={qrDataUrl}
                      alt={`${pile.name} 微信充电二维码`}
                      style={{
                        WebkitTouchCallout: 'default',
                        userSelect: 'auto',
                      }}
                      className="w-[196px] h-[196px] block mx-auto bg-white rounded"
                    />
                  ) : qrError ? (
                    <div className="w-[196px] h-[196px] flex items-center justify-center text-[12.5px] text-[#AB372F]">
                      二维码生成失败，请重试
                    </div>
                  ) : (
                    <div className="w-[196px] h-[196px] rounded bg-[#F3F5F3] animate-pulse" />
                  )}
                </div>

                <p className="text-[13px] font-medium text-[#161617] leading-snug select-none">
                  长按二维码扫描前往微信小程序
                </p>
                <p className="mt-1 text-[11px] text-[#8E8E93] font-mono leading-tight select-none">
                  {pile.suid}
                </p>
              </div>
            </div>,
            document.body
          )}
      </>
    );
  }
);
MiniProgramActions.displayName = 'MiniProgramActions';
