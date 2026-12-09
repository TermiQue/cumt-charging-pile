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
 * 生成自带桩名与长按提示语的高清卡片 PNG 地址（专供微信原生 imagePreview 全屏预览长按识别）
 */
export function buildPileQrCardImageUrl(suid: string): string {
  const pathPart = `/api/piles/${encodeURIComponent(suid.trim())}/qrcode-card.png`;
  if (typeof window !== 'undefined' && window.location?.origin) {
    return `${window.location.origin}${pathPart}`;
  }
  return pathPart;
}

/**
 * 生成纯二维码 HTTPS PNG 地址（供非 Bridge 降级弹窗使用）
 */
export function buildPileQrImageUrl(suid: string): string {
  const pathPart = `/api/piles/${encodeURIComponent(suid.trim())}/qrcode.png`;
  if (typeof window !== 'undefined' && window.location?.origin) {
    return `${window.location.origin}${pathPart}`;
  }
  return pathPart;
}

/**
 * 在微信环境下静默预热该桩高清卡片 PNG，调起原生预览时零等待
 */
export function preloadPileQrImage(suid: string): void {
  if (typeof Image === 'undefined') return;
  const cardUrl = buildPileQrCardImageUrl(suid);
  if (preloadedQrUrls.has(cardUrl)) return;
  preloadedQrUrls.add(cardUrl);
  const img = new Image();
  img.src = cardUrl;
}

/**
 * 优先调用微信原生全屏图片查看器（WeixinJSBridge imagePreview）展示二维码卡片：
 * 原生预览运行在微信客户端独立 UIViewController 中，完全脱离 iOS WKWebView 容器，
 * 从根源上杜绝 iPhone 系统 VisionKit / 实况文本抢先弹出「共享 / 拷贝 / 查询」菜单。
 * 若当前环境无 WeixinJSBridge，则回调 onFallback 弹出网页层二维码。
 */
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
