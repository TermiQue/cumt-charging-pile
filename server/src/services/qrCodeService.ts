import { Resvg } from '@resvg/resvg-js';
import crypto from 'crypto';
import QRCode from 'qrcode';
import { CampusCode } from '../types';

export interface CachedImageAsset {
  buffer: Buffer;
  etag: string;
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function makeAsset(buffer: Buffer): CachedImageAsset {
  const hash = crypto.createHash('sha1').update(buffer).digest('base64url').slice(0, 16);
  return {
    buffer,
    etag: `W/"${buffer.length}-${hash}"`,
  };
}

function renderPileQrCardPng(suid: string, pileName: string, campusCode: CampusCode): Buffer {
  const payloadUrl = `http://iot.rebuildware.com/p/${encodeURIComponent(suid)}`;
  const qr = QRCode.create(payloadUrl, { errorCorrectionLevel: 'M' });
  const moduleCount = qr.modules.size;
  const data = qr.modules.data;

  const cardW = 720;
  const cardH = 840;
  const modulePx = Math.max(10, Math.floor(420 / moduleCount));
  const qrSize = moduleCount * modulePx;
  const qrX = Math.floor((cardW - qrSize) / 2);
  const qrY = 224;

  const pathParts: string[] = [];
  for (let row = 0; row < moduleCount; row++) {
    let col = 0;
    while (col < moduleCount) {
      if (data[row * moduleCount + col]) {
        const startCol = col;
        while (col < moduleCount && data[row * moduleCount + col]) {
          col++;
        }
        const x = qrX + startCol * modulePx;
        const y = qrY + row * modulePx;
        const w = (col - startCol) * modulePx;
        pathParts.push(`M${x} ${y}h${w}v${modulePx}H${x}z`);
      } else {
        col++;
      }
    }
  }

  const campusLabel = campusCode === 'wc' ? '文昌校区' : '南湖校区';
  const safeName = escapeXml(pileName);
  const safeSuid = escapeXml(suid);
  const cjkFont =
    "'PingFang SC', 'Hiragino Sans GB', 'WenQuanYi Micro Hei', 'Noto Sans CJK SC', sans-serif";
  const monoFont =
    "'SF Mono', 'Menlo', 'WenQuanYi Micro Hei Mono', 'DejaVu Sans Mono', monospace";

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${cardW}" height="${cardH}" viewBox="0 0 ${cardW} ${cardH}">
  <rect width="${cardW}" height="${cardH}" fill="#FFFFFF"/>
  <text x="360" y="96" text-anchor="middle" font-family="${cjkFont}" font-size="36" font-weight="600" fill="#161617">${safeName}</text>
  <text x="360" y="138" text-anchor="middle" font-family="${cjkFont}" font-size="22" fill="#8E8E93">${campusLabel}</text>
  <line x1="88" y1="172" x2="632" y2="172" stroke="#EBEBEF" stroke-width="1.5"/>
  <path d="${pathParts.join('')}" fill="#000000" shape-rendering="crispEdges"/>
  <text x="360" y="704" text-anchor="middle" font-family="${cjkFont}" font-size="28" font-weight="600" fill="#161617">长按二维码扫描前往微信小程序</text>
  <text x="360" y="748" text-anchor="middle" font-family="${monoFont}" font-size="21" fill="#8E8E93">${safeSuid}</text>
  <text x="360" y="792" text-anchor="middle" font-family="${cjkFont}" font-size="19" fill="#AEAEB2">轻点画面即可返回</text>
</svg>`;

  const resvg = new Resvg(svg, {
    background: '#FFFFFF',
    font: {
      loadSystemFonts: true,
      defaultFontFamily: 'WenQuanYi Micro Hei',
    },
  });
  return resvg.render().asPng();
}

/**
 * 充电桩微信扫码二维码与高清预览卡片渲染服务（带内存缓存、ETag 与 Singleflight 去重，解除路由间耦合）
 */
class QrCodeService {
  private readonly qrPngCache = new Map<string, CachedImageAsset>();
  private readonly qrCardCache = new Map<string, CachedImageAsset>();
  private readonly qrPngInflight = new Map<string, Promise<CachedImageAsset>>();

  invalidate(suid?: string): void {
    if (suid) {
      this.qrPngCache.delete(suid);
      this.qrCardCache.delete(suid);
    } else {
      this.qrPngCache.clear();
      this.qrCardCache.clear();
    }
  }

  getOrRenderQrCard(
    suid: string,
    pileName: string,
    campusCode: CampusCode
  ): CachedImageAsset {
    const cached = this.qrCardCache.get(suid);
    if (cached) return cached;

    const asset = makeAsset(renderPileQrCardPng(suid, pileName, campusCode));
    this.qrCardCache.set(suid, asset);
    return asset;
  }

  async getOrRenderQrPng(suid: string): Promise<CachedImageAsset> {
    const cached = this.qrPngCache.get(suid);
    if (cached) return cached;

    const existing = this.qrPngInflight.get(suid);
    if (existing) return existing;

    const task = (async () => {
      const payloadUrl = `http://iot.rebuildware.com/p/${encodeURIComponent(suid)}`;
      const buffer = await QRCode.toBuffer(payloadUrl, {
        type: 'png',
        width: 440,
        margin: 4,
        errorCorrectionLevel: 'M',
        color: {
          dark: '#000000',
          light: '#FFFFFF',
        },
      });
      const asset = makeAsset(buffer);
      this.qrPngCache.set(suid, asset);
      return asset;
    })().finally(() => {
      this.qrPngInflight.delete(suid);
    });

    this.qrPngInflight.set(suid, task);
    return task;
  }
}

export const qrCodeService = new QrCodeService();
