import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChargingPileItem } from '../types';
import {
  buildAlipayJumpTarget,
  buildPileQrImageUrl,
  isWeChatBrowser,
  preloadPileQrImage,
} from '../utils/miniProgramJump';

interface MiniProgramActionsProps {
  pile: Pick<ChargingPileItem, 'suid' | 'name'>;
  layout?: 'stacked' | 'inline';
}

export const MiniProgramActions: React.FC<MiniProgramActionsProps> = React.memo(
  ({ pile, layout = 'stacked' }) => {
    const inWeChat = useMemo(() => isWeChatBrowser(), []);
    const alipayTarget = useMemo(() => buildAlipayJumpTarget(pile.suid), [pile.suid]);
    const qrImageUrl = useMemo(() => buildPileQrImageUrl(pile.suid), [pile.suid]);

    const [qrOpen, setQrOpen] = useState(false);
    const [qrLoaded, setQrLoaded] = useState(false);
    const [qrError, setQrError] = useState(false);

    // 微信环境下提前预加载真实 HTTPS PNG 二维码到浏览器缓存，打开弹窗零延迟呈现
    useEffect(() => {
      setQrLoaded(false);
      setQrError(false);
      if (inWeChat) {
        preloadPileQrImage(pile.suid);
      }
    }, [inWeChat, pile.suid]);

    useEffect(() => {
      if (!qrOpen) return;
      setQrError(false);
      const handleKeyDown = (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
          setQrOpen(false);
        }
      };
      window.addEventListener('keydown', handleKeyDown);
      return () => window.removeEventListener('keydown', handleKeyDown);
    }, [qrOpen, pile.suid]);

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
              onClick={(e) => {
                if (e.target === e.currentTarget) {
                  setQrOpen(false);
                }
              }}
              className="fixed inset-0 z-[75] bg-black/50 flex items-center justify-center px-6 select-none animate-[fadeIn_140ms_ease-out]"
            >
              {/* 卡片容器不绑定 stopPropagation、不附加 transform / backdrop-filter，保证微信 WKWebView 原生手势命中 */}
              <div className="w-full max-w-[280px] bg-white rounded-xl px-5 pt-4 pb-5 shadow-[0_16px_42px_rgba(0,0,0,0.22)] text-center select-none">
                <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-black/[0.06]">
                  <span className="text-[14.5px] font-medium text-[#161617] truncate text-left select-none pointer-events-none">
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

                <div className="py-4 flex items-center justify-center">
                  {qrError ? (
                    <div className="w-[216px] h-[216px] flex items-center justify-center text-[12.5px] text-[#AB372F] select-none">
                      二维码加载失败，请重试
                    </div>
                  ) : (
                    <div className="relative w-[216px] h-[216px] mx-auto">
                      {!qrLoaded && (
                        <div className="absolute inset-0 rounded bg-[#F3F5F3] animate-pulse pointer-events-none" />
                      )}
                      <img
                        ref={(el) => {
                          if (el && el.complete && el.naturalWidth > 0 && !qrLoaded) {
                            setQrLoaded(true);
                          }
                        }}
                        src={qrImageUrl}
                        alt=""
                        draggable={false}
                        onLoad={() => setQrLoaded(true)}
                        onError={() => setQrError(true)}
                        onClick={() => {
                          const bridge = (
                            window as unknown as {
                              WeixinJSBridge?: {
                                invoke?: (
                                  api: string,
                                  params: { current: string; urls: string[] }
                                ) => void;
                              };
                            }
                          ).WeixinJSBridge;
                          if (bridge && typeof bridge.invoke === 'function') {
                            bridge.invoke('imagePreview', {
                              current: qrImageUrl,
                              urls: [qrImageUrl],
                            });
                          }
                        }}
                        className={`wechat-qr-img w-[216px] h-[216px] block bg-white rounded transition-opacity duration-150 ${
                          qrLoaded ? 'opacity-100' : 'opacity-0'
                        }`}
                      />
                    </div>
                  )}
                </div>

                <p className="text-[13px] font-medium text-[#161617] leading-snug select-none pointer-events-none">
                  长按二维码扫描前往微信小程序
                </p>
                <p className="mt-1 text-[11px] text-[#8E8E93] font-mono leading-tight select-none pointer-events-none">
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
