const PILE_QR_BASE_URL = 'http://iot.rebuildware.com/p/';

const preloadedQrUrls = new Set<string>();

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
 * 生成服务端真实 HTTPS PNG 二维码地址（如 https://cdz.termique.top/api/piles/{suid}/qrcode.png）
 * 避免使用 data:image Base64 导致 iOS 微信放弃接管而回退触发 iPhone 系统「共享/拷贝/查询」菜单
 */
export function buildPileQrImageUrl(suid: string): string {
  const pathPart = `/api/piles/${encodeURIComponent(suid.trim())}/qrcode.png`;
  if (typeof window !== 'undefined' && window.location?.origin) {
    return `${window.location.origin}${pathPart}`;
  }
  return pathPart;
}

/**
 * 在微信环境下静默预热该桩 HTTPS PNG 二维码到浏览器缓存，点击弹窗时零等待呈现
 */
export function preloadPileQrImage(suid: string): void {
  if (typeof Image === 'undefined') return;
  const url = buildPileQrImageUrl(suid);
  if (preloadedQrUrls.has(url)) return;
  preloadedQrUrls.add(url);
  const img = new Image();
  img.src = url;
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
