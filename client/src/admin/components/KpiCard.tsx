import React from 'react';

interface KpiCardProps {
  label: string;
  value: React.ReactNode;
  subText?: React.ReactNode;
  valueColorClass?: string;
  subColorClass?: string;
  compact?: boolean;
}

export const KpiCard: React.FC<KpiCardProps> = React.memo(
  ({
    label,
    value,
    subText,
    valueColorClass = 'text-[#161617]',
    subColorClass = 'text-[#6E6E73]',
    compact = false,
  }) => (
    <div
      className={`${
        compact ? 'p-4' : 'p-4 sm:p-5'
      } rounded-xl border border-black/[0.08] bg-white tabular-nums`}
    >
      <div className="text-xs text-[#8E8E93]">{label}</div>
      <div
        className={`${compact ? 'mt-1 text-lg' : 'mt-1.5 text-2xl'} font-semibold ${valueColorClass}`}
      >
        {value}
      </div>
      {subText !== undefined && (
        <div className={`${compact ? 'mt-1 text-[11px]' : 'mt-1.5 text-xs'} ${subColorClass}`}>
          {subText}
        </div>
      )}
    </div>
  )
);
KpiCard.displayName = 'KpiCard';
