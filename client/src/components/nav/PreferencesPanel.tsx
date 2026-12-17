import React, { useEffect, useRef, useState } from 'react';
import {
  CampusCode,
  CampusSearchHistory,
  DefaultCampusMode,
  PinnedPileSummary,
  SortMode,
  StartPageMode,
} from '../../types';
import { SegmentedSlider, SliderOption } from '../ui/SegmentedSlider';

const START_PAGE_OPTIONS: ReadonlyArray<SliderOption<StartPageMode>> = [
  { value: 'home', label: '列表' },
  { value: 'map', label: '地图' },
];

const SORT_MODE_OPTIONS: ReadonlyArray<SliderOption<SortMode>> = [
  { value: 'distance', label: '距离' },
  { value: 'alphabetical', label: '字母' },
  { value: 'frequency', label: '频率' },
];

const CAMPUS_MODE_OPTIONS: ReadonlyArray<SliderOption<DefaultCampusMode>> = [
  { value: 'distance', label: '距离' },
  { value: 'nh', label: '南湖' },
  { value: 'wc', label: '文昌' },
];

export interface PreferencesPanelProps {
  defaultStartPage: StartPageMode;
  defaultSortMode: SortMode;
  defaultCampusMode: DefaultCampusMode;
  pinnedPiles: PinnedPileSummary[];
  campusPinnedCounts: Record<CampusCode, number>;
  campusPinnedRanks: Map<string, number>;
  searchHistory: CampusSearchHistory;
  pinBusy: boolean;
  onChangeDefaultStartPage: (mode: StartPageMode) => void;
  onChangeDefaultSortMode: (mode: SortMode) => void;
  onChangeDefaultCampusMode: (mode: DefaultCampusMode) => void;
  onUnpinPile: (suid: string) => void;
  onMovePinnedPile: (suid: string, direction: 'up' | 'down') => void;
  onSelectHistoryKeyword: (campus: CampusCode, keyword: string) => void;
  onDeleteHistoryKeyword: (campus: CampusCode, keyword: string) => void;
  onClearSearchHistory: () => Promise<void>;
}

export const PreferencesPanel: React.FC<PreferencesPanelProps> = React.memo(
  ({
    defaultStartPage,
    defaultSortMode,
    defaultCampusMode,
    pinnedPiles,
    campusPinnedCounts,
    campusPinnedRanks,
    searchHistory,
    pinBusy,
    onChangeDefaultStartPage,
    onChangeDefaultSortMode,
    onChangeDefaultCampusMode,
    onUnpinPile,
    onMovePinnedPile,
    onSelectHistoryKeyword,
    onDeleteHistoryKeyword,
    onClearSearchHistory,
  }) => {
    const [clearedFlash, setClearedFlash] = useState(false);
    const clearedTimerRef = useRef<number | null>(null);

    useEffect(() => {
      return () => {
        if (clearedTimerRef.current !== null) {
          window.clearTimeout(clearedTimerRef.current);
          clearedTimerRef.current = null;
        }
      };
    }, []);

    const handleClearHistory = async () => {
      await onClearSearchHistory();
      setClearedFlash(true);
      if (clearedTimerRef.current !== null) {
        window.clearTimeout(clearedTimerRef.current);
      }
      clearedTimerRef.current = window.setTimeout(() => {
        setClearedFlash(false);
        clearedTimerRef.current = null;
      }, 1400);
    };

    const hasAnySearchHistory = searchHistory.nh.length > 0 || searchHistory.wc.length > 0;
    const showMenuHistoryBlock = hasAnySearchHistory || clearedFlash;

    return (
      <div>
        {/* 置顶顺序管理（上移 / 下移 / 删除图标采用几何中心对称 SVG 上下左右严格居中） */}
        {pinnedPiles.length > 0 && (
          <div
            data-menu-scrollable="true"
            className="max-h-[210px] overflow-y-auto divide-y divide-white/10 border-b border-white/10 mb-4"
          >
            {pinnedPiles.map((pile) => {
              const rankInCampus = campusPinnedRanks.get(pile.suid) ?? 0;
              const totalInCampus = campusPinnedCounts[pile.campusCode] ?? 1;
              return (
                <div
                  key={pile.suid}
                  className="py-2.5 flex items-center justify-between gap-2 text-xs"
                >
                  <span className="text-white/90 font-medium truncate min-w-0">
                    {pile.name}
                  </span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      aria-label={`${pile.name} 上移`}
                      disabled={rankInCampus <= 0 || pinBusy}
                      onClick={() => onMovePinnedPile(pile.suid, 'up')}
                      className="w-7 h-7 p-0 rounded bg-white/10 hover:bg-white/20 text-white/85 disabled:opacity-25 inline-flex items-center justify-center leading-none transition-colors"
                    >
                      <svg
                        width="13"
                        height="13"
                        viewBox="0 0 16 16"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.65"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        className="block shrink-0"
                      >
                        <path d="M8 12.5V3.5M4.5 7L8 3.5L11.5 7" />
                      </svg>
                    </button>
                    <button
                      type="button"
                      aria-label={`${pile.name} 下移`}
                      disabled={rankInCampus >= totalInCampus - 1 || pinBusy}
                      onClick={() => onMovePinnedPile(pile.suid, 'down')}
                      className="w-7 h-7 p-0 rounded bg-white/10 hover:bg-white/20 text-white/85 disabled:opacity-25 inline-flex items-center justify-center leading-none transition-colors"
                    >
                      <svg
                        width="13"
                        height="13"
                        viewBox="0 0 16 16"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.65"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        className="block shrink-0"
                      >
                        <path d="M8 3.5V12.5M4.5 9L8 12.5L11.5 9" />
                      </svg>
                    </button>
                    <button
                      type="button"
                      aria-label={`取消置顶 ${pile.name}`}
                      disabled={pinBusy}
                      onClick={() => onUnpinPile(pile.suid)}
                      className="w-7 h-7 p-0 rounded bg-white/10 hover:bg-[#AB372F]/45 text-white/75 hover:text-white disabled:opacity-40 inline-flex items-center justify-center leading-none transition-colors"
                    >
                      <svg
                        width="13"
                        height="13"
                        viewBox="0 0 16 16"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.65"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        className="block shrink-0"
                      >
                        <path d="M4.75 4.75L11.25 11.25M11.25 4.75L4.75 11.25" />
                      </svg>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* 个性属性选择 1：起始页默认为列表 OR 地图 */}
        <div className="flex items-center justify-between gap-3 border-b border-white/10 pb-3">
          <span className="text-[13px] text-white/85">起始页默认</span>
          <SegmentedSlider
            ariaLabel="起始页默认为列表或地图"
            options={START_PAGE_OPTIONS}
            value={defaultStartPage}
            onChange={onChangeDefaultStartPage}
          />
        </div>

        {/* 个性属性选择 2：排序默认为距离 / 字母 / 频率 */}
        <div className="flex items-center justify-between gap-3 border-b border-white/10 pt-3 pb-3">
          <span className="text-[13px] text-white/85">排序默认</span>
          <SegmentedSlider
            ariaLabel="排序默认为距离、字母或频率"
            options={SORT_MODE_OPTIONS}
            value={defaultSortMode}
            onChange={onChangeDefaultSortMode}
          />
        </div>

        {/* 个性属性选择 3：校区默认为距离 / 南湖 / 文昌 */}
        <div className="flex items-center justify-between gap-3 border-b border-white/10 pt-3 pb-3">
          <span className="text-[13px] text-white/85">校区默认</span>
          <SegmentedSlider
            ariaLabel="校区默认为距离、南湖或文昌"
            options={CAMPUS_MODE_OPTIONS}
            value={defaultCampusMode}
            onChange={onChangeDefaultCampusMode}
          />
        </div>

        {/* 搜索历史记录部分 */}
        <div
          aria-hidden={!showMenuHistoryBlock}
          className={`grid transition-[grid-template-rows,opacity] duration-[280ms] ease-[cubic-bezier(0.32,0.72,0,1)] ${
            showMenuHistoryBlock ? '' : 'pointer-events-none'
          }`}
          style={{
            gridTemplateRows: showMenuHistoryBlock ? '1fr' : '0fr',
            opacity: showMenuHistoryBlock ? 1 : 0,
          }}
        >
          <div className="overflow-hidden min-h-0">
            <div className="pt-3.5 pb-0.5 flex items-start justify-between gap-3">
              <div className="flex-1 min-w-0 space-y-2">
                {(
                  [
                    { code: 'nh' as CampusCode, label: '南湖', items: searchHistory.nh },
                    { code: 'wc' as CampusCode, label: '文昌', items: searchHistory.wc },
                  ] as const
                )
                  .filter((g) => g.items.length > 0)
                  .map((g) => (
                    <div key={g.code} className="flex flex-wrap items-center gap-1.5 text-xs">
                      <span className="text-white/40 text-[11px] mr-0.5">{g.label}</span>
                      {g.items.map((kw) => (
                        <span
                          key={`${g.code}-${kw}`}
                          className="inline-flex items-center rounded-md bg-white/[0.08] text-white/80 text-[12px] transition-all duration-200"
                        >
                          <button
                            type="button"
                            onClick={() => onSelectHistoryKeyword(g.code, kw)}
                            className="pl-2 pr-1 py-1 hover:text-white transition-colors"
                          >
                            {kw}
                          </button>
                          <button
                            type="button"
                            aria-label={`删除搜索记录 ${kw}`}
                            onClick={() => onDeleteHistoryKeyword(g.code, kw)}
                            className="px-1.5 py-1 text-white/40 hover:text-white transition-colors"
                          >
                            ×
                          </button>
                        </span>
                      ))}
                    </div>
                  ))}
              </div>

              <button
                type="button"
                onClick={() => void handleClearHistory()}
                className="shrink-0 pt-1 text-[12px] text-white/65 hover:text-white transition-colors"
              >
                {clearedFlash ? '已清空' : '清空历史'}
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }
);
PreferencesPanel.displayName = 'PreferencesPanel';
