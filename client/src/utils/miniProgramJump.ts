const PILE_QR_BASE_URL = 'http://iot.rebuildware.com/p/';

const preloadedQrUrls = new Set<string>();

interface WeixinJSBridgeInstance {
  invoke?: (
    api: string,
    params: Record<string, unknown>,
    callback?: (res?: { err_msg?: string }) => void
  ) => void;
}

function getWeixinJSBridge(): WeixinJSBridgeInstance | null {
  if (typeof window === 'undefined') return null;
  const bridge = (window as unknown as { WeixinJSBridge?: WeixinJSBridgeInstance })
    .WeixinJSBridge;
  return bridge && typeof bridge.invoke === 'function' ? bridge : null;
}

export function isWeChatBrowser(ua?: string): boolean {
  const source =
    typeof ua === 'string'
      ? ua
      : typeof navigator !== 'undefined'
      ? navigator.userAgent || ''
      : '';
  return /MicroMessenger/i.test(source);
}

function isMobileOrTabletBrowser(ua?: string): boolean {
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

function buildPileQrPayloadUrl(suid: string): string {
  return `${PILE_QR_BASE_URL}${encodeURIComponent(suid.trim())}`;
}

function buildPileQrCardImageUrl(suid: string): string {
  const pathPart = `/api/piles/${encodeURIComponent(suid.trim())}/qrcode-card.png`;
  if (typeof window !== 'undefined' && window.location?.origin) {
    return `${window.location.origin}${pathPart}`;
  }
  return pathPart;
}

export function buildPileQrImageUrl(suid: string): string {
  const pathPart = `/api/piles/${encodeURIComponent(suid.trim())}/qrcode.png`;
  if (typeof window !== 'undefined' && window.location?.origin) {
    return `${window.location.origin}${pathPart}`;
  }
  return pathPart;
}

/**
 * 在微信环境下静默预热该桩高清卡片 PNG（加载失败自动移除缓存标记以允许后续重试）
 */
export function preloadPileQrImage(suid: string): void {
  if (typeof Image === 'undefined') return;
  const cardUrl = buildPileQrCardImageUrl(suid);
  if (preloadedQrUrls.has(cardUrl)) return;
  if (preloadedQrUrls.size >= 120) {
    preloadedQrUrls.clear();
  }
  preloadedQrUrls.add(cardUrl);
  const img = new Image();
  img.onerror = () => {
    preloadedQrUrls.delete(cardUrl);
  };
  img.src = cardUrl;
}

export function openWeChatNativeQrPreview(
  suid: string,
  onFallback: () => void
): void {
  const cardUrl = buildPileQrCardImageUrl(suid);

  const invokeBridge = (bridge: WeixinJSBridgeInstance) => {
    try {
      bridge.invoke!(
        'imagePreview',
        {
          current: cardUrl,
          urls: [cardUrl],
        },
        (res) => {
          const msg = res?.err_msg || '';
          if (msg && !/ok/i.test(msg) && /fail|denied|no_permission/i.test(msg)) {
            onFallback();
          }
        }
      );
    } catch {
      onFallback();
    }
  };

  const existing = getWeixinJSBridge();
  if (existing) {
    invokeBridge(existing);
    return;
  }

  if (typeof document === 'undefined') {
    onFallback();
    return;
  }

  let handled = false;
  const timer = window.setTimeout(() => {
    if (handled) return;
    handled = true;
    document.removeEventListener('WeixinJSBridgeReady', onReady);
    const lateBridge = getWeixinJSBridge();
    if (lateBridge) {
      invokeBridge(lateBridge);
    } else {
      onFallback();
    }
  }, 180);

  function onReady() {
    if (handled) return;
    handled = true;
    window.clearTimeout(timer);
    document.removeEventListener('WeixinJSBridgeReady', onReady);
    const readyBridge = getWeixinJSBridge();
    if (readyBridge) {
      invokeBridge(readyBridge);
    } else {
      onFallback();
    }
  }

  document.addEventListener('WeixinJSBridgeReady', onReady, false);
}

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
