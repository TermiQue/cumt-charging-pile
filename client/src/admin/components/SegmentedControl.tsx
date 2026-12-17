import React from 'react';

export interface SegmentOption<T extends string | number> {
  key: T;
  label: string;
}

interface SegmentedControlProps<T extends string | number> {
  options: ReadonlyArray<SegmentOption<T>>;
  value: T;
  onChange: (value: T) => void;
  className?: string;
}

export function SegmentedControl<T extends string | number>({
  options,
  value,
  onChange,
  className = '',
}: SegmentedControlProps<T>) {
  return (
    <div
      className={`inline-flex flex-wrap items-center gap-0.5 p-0.5 rounded-lg bg-black/[0.04] border border-black/[0.06] text-xs ${className}`}
    >
      {options.map((opt) => (
        <button
          key={String(opt.key)}
          type="button"
          onClick={() => onChange(opt.key)}
          className={`px-2.5 py-1 rounded-md font-medium transition-colors ${
            value === opt.key
              ? 'bg-white text-[#161617] shadow-sm'
              : 'text-[#6E6E73] hover:text-[#161617]'
          }`}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}
