import React, { useMemo } from 'react';
import { PortLiveDetail } from '../../../types';

interface BrokenPortPickerProps {
  portCount: number;
  selectedPorts: number[];
  livePorts?: PortLiveDetail[];
  variant: 'detailed' | 'compact';
  onChange: (nextPorts: number[]) => void;
}

function togglePortInList(list: number[], portNum: number): number[] {
  if (list.includes(portNum)) {
    return list.filter((p) => p !== portNum);
  }
  return [...list, portNum].sort((a, b) => a - b);
}

/**
 * 复用型损坏端口选择器：同时服务于快捷标注弹窗（4 列带实时口况）与台账编辑弹窗（6 列紧凑网格）
 */
export const BrokenPortPicker: React.FC<BrokenPortPickerProps> = React.memo(
  ({ portCount, selectedPorts, livePorts, variant, onChange }) => {
    const selectedSet = useMemo(() => new Set(selectedPorts), [selectedPorts]);
    const livePortMap = useMemo(() => {
      const m = new Map<number, PortLiveDetail>();
      for (const p of livePorts || []) {
        m.set(p.port, p);
      }
      return m;
    }, [livePorts]);

    const portNumbers = useMemo(
      () => Array.from({ length: portCount || 12 }, (_, idx) => idx + 1),
      [portCount]
    );

    if (variant === 'compact') {
      return (
        <div className="grid grid-cols-6 gap-1.5 tabular-nums">
          {portNumbers.map((portNum) => {
            const isBroken = selectedSet.has(portNum);
            return (
              <button
                key={portNum}
                type="button"
                onClick={() => onChange(togglePortInList(selectedPorts, portNum))}
                className={`h-8 rounded-md border font-mono text-xs font-medium transition-colors ${
                  isBroken
                    ? 'border-[#AB372F] bg-[#AB372F] text-white'
                    : 'border-black/12 bg-[#FAFAFC] text-[#161617] hover:border-black/25'
                }`}
              >
                {String(portNum).padStart(2, '0')}
              </button>
            );
          })}
        </div>
      );
    }

    return (
      <div className="grid grid-cols-4 gap-2.5 tabular-nums">
        {portNumbers.map((portNum) => {
          const isMarkedBroken = selectedSet.has(portNum);
          const livePort = livePortMap.get(portNum);
          const subLabel = isMarkedBroken
            ? '损坏'
            : livePort && livePort.statusText !== '损坏'
            ? livePort.statusText
            : '正常';

          return (
            <button
              key={portNum}
              type="button"
              onClick={() => onChange(togglePortInList(selectedPorts, portNum))}
              className={`h-14 rounded-lg border flex flex-col items-center justify-center transition-colors ${
                isMarkedBroken
                  ? 'border-[#AB372F] bg-[#AB372F] text-white shadow-sm'
                  : 'border-black/10 bg-[#FAFAFC] hover:border-black/25 text-[#161617]'
              }`}
            >
              <span className="text-[13px] font-semibold font-mono">
                {String(portNum).padStart(2, '0')}
              </span>
              <span
                className={`text-[10.5px] mt-0.5 ${
                  isMarkedBroken
                    ? 'text-white/90 font-medium'
                    : livePort?.barState === 'available'
                    ? 'text-[#428675]'
                    : livePort?.barState === 'almost_full'
                    ? 'text-[#007AFF]'
                    : 'text-[#8E8E93]'
                }`}
              >
                {subLabel}
              </span>
            </button>
          );
        })}
      </div>
    );
  }
);
BrokenPortPicker.displayName = 'BrokenPortPicker';
