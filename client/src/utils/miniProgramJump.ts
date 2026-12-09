const PILE_QR_BASE_URL = 'http://iot.rebuildware.com/p/';

const qrDataUrlCache = new Map<string, Promise<string>>();

/**
 * 判断当前是否处于微信内置浏览器环境（MicroMessenger）
 */
export function isWeChatBrowser(ua?: string): boolean {
  const source =
    typeof ua === 'string'
      ? ua
      : typeof navigator !== 'undefined'
      ? navigator.userAgent || ''
      : '';
  return /MicroMessenger/i.test(source);
}

/**
 * 判断当前是否为移动/平板触屏终端（含 iPadOS 桌面级 UA 兼容）
 */
export function isMobileOrTabletBrowser(ua?: string): boolean {
  const source =
    typeof ua === 'string'
      ? ua
      : typeof navigator !== 'undefined'
      ? navigator.userAgent || ''
      : '';
  if (/Android|iPhone|iPad|iPod|HarmonyOS|Mobile/i.test(source)) {
    return true;
  }
  if (
    typeof navigator !== 'undefined' &&
    navigator.platform === 'MacIntel' &&
    navigator.maxTouchPoints > 1
  ) {
    return true;
  }
  return false;
}

/**
 * 生成实体充电桩对应的原始扫码规则地址：http://iot.rebuildware.com/p/{suid}
 */
export function buildPileQrPayloadUrl(suid: string): string {
  return `${PILE_QR_BASE_URL}${encodeURIComponent(suid.trim())}`;
}

/**
 * 生成支付宝小程序跳转目标：
 * - 手机外部浏览器（Safari / Chrome 等）：直接调用 alipays:// 扫码路由协议一步唤起支付宝对应充电桩，不离开当前页面
 * - 微信内置浏览器 / PC 桌面浏览器：使用支付宝官方 https://ds.alipay.com/?scheme=... 中转页，避免协议被静默拦截或桌面弹窗报错
 */
export function buildAlipayJumpTarget(suid: string): {
  href: string;
  openInNewTab: boolean;
} {
  const qrPayload = buildPileQrPayloadUrl(suid);
  const alipayScheme = `alipays://platformapi/startapp?saId=10000007&qrcode=${encodeURIComponent(
    qrPayload
  )}`;
  const inWeChat = isWeChatBrowser();
  const isMobile = isMobileOrTabletBrowser();

  if (isMobile && !inWeChat) {
    return {
      href: alipayScheme,
      openInNewTab: false,
    };
  }

  return {
    href: `https://ds.alipay.com/?scheme=${encodeURIComponent(alipayScheme)}`,
    openInNewTab: !isMobile && !inWeChat,
  };
}

/**
 * 按需加载 qrcode 库并在本地生成高清 PNG DataURL（必须为真实 PNG <img> 才可触发微信长按识别二维码）
 */
export function generatePileQrDataUrl(suid: string): Promise<string> {
  const normalized = suid.trim();
  const cached = qrDataUrlCache.get(normalized);
  if (cached) {
    return cached;
  }

  const task = import('qrcode')
    .then((mod) => {
      const toDataURL = mod.toDataURL ?? mod.default?.toDataURL;
      if (typeof toDataURL !== 'function') {
        throw new Error('QRCode.toDataURL unavailable');
      }
      return toDataURL(buildPileQrPayloadUrl(normalized), {
        type: 'image/png',
        width: 360,
        margin: 3,
        errorCorrectionLevel: 'M',
        color: {
          dark: '#161617',
          light: '#FFFFFF',
        },
      });
    })
    .catch((err) => {
      qrDataUrlCache.delete(normalized);
      throw err;
    });

  qrDataUrlCache.set(normalized, task);
  return task;
}
