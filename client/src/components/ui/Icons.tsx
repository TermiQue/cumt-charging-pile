import React from 'react';

export const BrandLogoIcon: React.FC<{
  size?: number;
  gradientId?: string;
  className?: string;
}> = React.memo(({ size = 20, gradientId = 'brandPileDiv', className }) => (
  <svg
    width={size}
    height={size}
    viewBox="64 64 384 384"
    aria-hidden="true"
    className={className}
  >
    <defs>
      <linearGradient id={gradientId} x1="0%" y1="0%" x2="100%" y2="0%">
        <stop offset="0%" stopColor="#161617" stopOpacity="0" />
        <stop offset="16%" stopColor="#161617" stopOpacity="0.12" />
        <stop offset="84%" stopColor="#161617" stopOpacity="0.12" />
        <stop offset="100%" stopColor="#161617" stopOpacity="0" />
      </linearGradient>
    </defs>
    <rect x="76" y="100" width="218" height="312" rx="50" fill="#FFFFFF" />
    <path
      d="M 196 130 L 154 183 H 184 L 174 226 L 216 173 H 186 Z"
      fill="#428675"
      stroke="#428675"
      strokeWidth="7"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <rect x="100" y="248" width="170" height="4" rx="2" fill={`url(#${gradientId})`} />
    <rect x="122.5" y="276" width="27" height="96" rx="13.5" fill="#428675" />
    <rect x="171.5" y="276" width="27" height="96" rx="13.5" fill="#007AFF" />
    <rect x="220.5" y="276" width="27" height="96" rx="13.5" fill="#AB372F" />
    <path
      d="M 286 290 H 303 A 37 37 0 0 1 340 327 V 342 A 35 35 0 0 0 410 342 V 206"
      fill="none"
      stroke="#FFFFFF"
      strokeWidth="24"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <path
      d="M 392 160 H 428 A 10 10 0 0 1 438 170 V 186 A 28 28 0 0 1 382 186 V 170 A 10 10 0 0 1 392 160 Z"
      fill="#FFFFFF"
    />
    <line
      x1="397"
      y1="128"
      x2="397"
      y2="164"
      stroke="#FFFFFF"
      strokeWidth="12"
      strokeLinecap="round"
    />
    <line
      x1="423"
      y1="128"
      x2="423"
      y2="164"
      stroke="#FFFFFF"
      strokeWidth="12"
      strokeLinecap="round"
    />
  </svg>
));
BrandLogoIcon.displayName = 'BrandLogoIcon';

export const PinIcon: React.FC<{ filled?: boolean; size?: number }> = React.memo(
  ({ filled = false, size = 16.5 }) => (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={filled ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth={filled ? '1.5' : '1.85'}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M16 3l-1.8 1.8 1.4 5.6 2.1 2.1H6.3l2.1-2.1 1.4-5.6L8 3h8z" />
      <line x1="12" y1="14.5" x2="12" y2="21" />
    </svg>
  )
);
PinIcon.displayName = 'PinIcon';

export const CloseIcon: React.FC<{ size?: number; strokeWidth?: number; className?: string }> =
  React.memo(({ size = 14, strokeWidth = 1.75, className }) => (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      className={className}
    >
      <path d="M4 4l8 8M12 4l-8 8" />
    </svg>
  ));
CloseIcon.displayName = 'CloseIcon';

export const SwapCampusIcon: React.FC<{ size?: number; className?: string }> = React.memo(
  ({ size = 16, className }) => (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
    >
      <polyline points="17 2 21 6 17 10" />
      <path d="M3 11v-1a4 4 0 0 1 4-4h14" />
      <polyline points="7 22 3 18 7 14" />
      <path d="M21 13v1a4 4 0 0 1-4 4H3" />
    </svg>
  )
);
SwapCampusIcon.displayName = 'SwapCampusIcon';
