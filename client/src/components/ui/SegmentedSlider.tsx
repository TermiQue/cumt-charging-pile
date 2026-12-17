import React, { useRef } from 'react';

export interface SliderOption<T extends string> {
  value: T;
  label: string;
}

interface SegmentedSliderProps<T extends string> {
  ariaLabel: string;
  options: ReadonlyArray<SliderOption<T>>;
  value: T;
  onChange: (next: T) => void;
  widthClass?: string;
}

/**
 * 通用 N 态可滑动分段滑块（替代 TopNav 中 3 份完全重复的指针拖拽实现，并在 pointerdown 时缓存轨道 rect 消除拖拽重排）
 */
export function SegmentedSlider<T extends string>({
  ariaLabel,
  options,
  value,
  onChange,
  widthClass,
}: SegmentedSliderProps<T>) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{
    active: boolean;
    pointerId: number;
    dragged: boolean;
    rectLeft: number;
    rectWidth: number;
  }>({
    active: false,
    pointerId: -1,
    dragged: false,
    rectLeft: 0,
    rectWidth: 0,
  });

  const activeIdx = Math.max(
    0,
    options.findIndex((o) => o.value === value)
  );
  const count = options.length;

  const updateByClientX = (clientX: number) => {
    const st = dragRef.current;
    if (st.rectWidth <= 0 || count === 0) return;
    const ratio = Math.min(0.9999, Math.max(0, (clientX - st.rectLeft) / st.rectWidth));
    const idx = Math.floor(ratio * count);
    const nextOption = options[idx];
    if (nextOption && nextOption.value !== value) {
      onChange(nextOption.value);
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const rect = trackRef.current?.getBoundingClientRect();
    dragRef.current = {
      active: true,
      pointerId: e.pointerId,
      dragged: false,
      rectLeft: rect?.left ?? 0,
      rectWidth: rect?.width ?? 0,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const st = dragRef.current;
    if (!st.active || st.pointerId !== e.pointerId) return;
    st.dragged = true;
    try {
      if (!e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.setPointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }
    updateByClientX(e.clientX);
  };

  const finishPointer = (e: React.PointerEvent<HTMLDivElement>) => {
    const st = dragRef.current;
    if (!st.active || st.pointerId !== e.pointerId) return;
    if (st.dragged) {
      try {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {
        // ignore
      }
    }
    dragRef.current = {
      active: false,
      pointerId: -1,
      dragged: false,
      rectLeft: 0,
      rectWidth: 0,
    };
  };

  const gridColsClass = count === 2 ? 'grid-cols-2' : 'grid-cols-3';
  const thumbWidthStyle = count === 2 ? 'calc(50% - 2px)' : `calc((100% - 4px) / ${count})`;

  return (
    <div
      ref={trackRef}
      role="radiogroup"
      aria-label={ariaLabel}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={finishPointer}
      onPointerCancel={finishPointer}
      style={{ touchAction: 'none' }}
      className={`relative inline-grid ${gridColsClass} p-0.5 rounded-lg bg-white/[0.08] border border-white/15 ${
        widthClass || (count === 2 ? 'w-[124px]' : 'w-[176px]')
      } h-8 select-none cursor-pointer`}
    >
      <span
        aria-hidden="true"
        style={{
          width: thumbWidthStyle,
          transform: `translateX(${activeIdx * 100}%)`,
        }}
        className="absolute top-0.5 bottom-0.5 left-0.5 rounded-[6px] bg-[#428675] shadow-sm transition-transform duration-[260ms] ease-[cubic-bezier(0.32,0.72,0,1)] pointer-events-none"
      />
      {options.map((opt) => {
        const selected = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={selected}
            onClick={() => onChange(opt.value)}
            className={`relative z-10 flex items-center justify-center text-[12px] font-medium transition-colors duration-200 focus:outline-none ${
              selected ? 'text-white' : 'text-white/55 hover:text-white/85'
            }`}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}
