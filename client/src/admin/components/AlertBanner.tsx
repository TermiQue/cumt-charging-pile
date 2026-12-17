import React from 'react';

interface AlertBannerProps {
  tone: 'error' | 'success';
  message: string | null;
}

export const AlertBanner: React.FC<AlertBannerProps> = React.memo(({ tone, message }) => {
  if (!message) return null;
  if (tone === 'success') {
    return (
      <div className="px-4 py-2.5 rounded-lg border border-[#428675]/30 bg-[#428675]/[0.06] text-xs text-[#428675] font-medium">
        {message}
      </div>
    );
  }
  return (
    <div className="px-4 py-2.5 rounded-lg border border-[#AB372F]/25 bg-[#AB372F]/[0.04] text-xs text-[#AB372F]">
      {message}
    </div>
  );
});
AlertBanner.displayName = 'AlertBanner';
