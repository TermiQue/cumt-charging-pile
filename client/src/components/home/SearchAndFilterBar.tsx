import React, { useEffect, useRef, useState } from 'react';
import { CampusCode, SortMode } from '../../types';
import { SwapCampusIcon } from '../ui/Icons';

interface SearchAndFilterBarProps {
  campus: CampusCode;
  sortBy: SortMode;
  searchQuery: string;
  currentCampusHistory: string[];
  isLocatingSort: boolean;
  clearingFreq: boolean;
  freqClearedFlash: boolean;
  sortNotice: string | null;
  updateTimeText: string;
  searchInputRef: React.RefObject<HTMLInputElement>;
  onSearchQueryChange: (next: string) => void;
  onSubmitSearch: () => void;
  onSelectQuickHistory: (keyword: string) => void;
  onDeleteHistoryKeyword: (campus: CampusCode, keyword: string) => void;
  onSwitchCampus: () => void;
  onSelectSort: (mode: SortMode) => void;
  onClearFrequencyRecords: () => void;
}

export const SearchAndFilterBar: React.FC<SearchAndFilterBarProps> = React.memo(
  ({
    campus,
    sortBy,
    searchQuery,
    currentCampusHistory,
    isLocatingSort,
    clearingFreq,
    freqClearedFlash,
    sortNotice,
    updateTimeText,
    searchInputRef,
    onSearchQueryChange,
    onSubmitSearch,
    onSelectQuickHistory,
    onDeleteHistoryKeyword,
    onSwitchCampus,
    onSelectSort,
    onClearFrequencyRecords,
  }) => {
    const [searchFocused, setSearchFocused] = useState(false);
    const [legendExpanded, setLegendExpanded] = useState(false);
    const blurTimerRef = useRef<number | null>(null);

    useEffect(() => {
      return () => {
        if (blurTimerRef.current !== null) {
          window.clearTimeout(blurTimerRef.current);
        }
      };
    }, []);

    const showQuickSearchHistory =
      searchFocused && !searchQuery && currentCampusHistory.length > 0;

    return (
      <>
        {/* 正文顶部控制区 */}
        <div className="pt-2.5 lg:pt-4 pb-1.5 flex items-center justify-between gap-3 lg:gap-6 bg-white">
          <div className="flex-1 lg:max-w-[460px] min-w-0">
            <form
              role="search"
              autoComplete="off"
              onSubmit={(e) => {
                e.preventDefault();
                onSubmitSearch();
                setSearchFocused(false);
                searchInputRef.current?.blur();
              }}
              className="relative flex items-center h-9 lg:h-10 px-3 rounded-lg border border-black/10 focus-within:border-[#161617]/35 bg-white transition-colors"
            >
              <svg
                width="15"
                height="15"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="text-[#8E8E93] shrink-0 mr-2"
              >
                <circle cx="11" cy="11" r="8" />
                <line x1="21" y1="21" x2="16.65" y2="16.65" />
              </svg>
              <input
                ref={searchInputRef}
                id="cumt-pile-keyword-search"
                name="cumt_pile_filter_q"
                type="search"
                inputMode="search"
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                data-form-type="other"
                data-1p-ignore="true"
                data-lpignore="true"
                value={searchQuery}
                onFocus={() => {
                  if (blurTimerRef.current !== null) {
                    window.clearTimeout(blurTimerRef.current);
                    blurTimerRef.current = null;
                  }
                  setSearchFocused(true);
                }}
                onBlur={() => {
                  blurTimerRef.current = window.setTimeout(() => {
                    setSearchFocused(false);
                    blurTimerRef.current = null;
                  }, 160);
                }}
                onChange={(e) => onSearchQueryChange(e.target.value)}
                placeholder={`搜索${campus === 'nh' ? '南湖' : '文昌'}校区充电桩...`}
                aria-label="搜索充电桩"
                className="w-full bg-white text-[16px] sm:text-[13.5px] text-[#161617] placeholder:text-[#8E8E93] focus:outline-none"
              />
              {!searchQuery && !searchFocused && (
                <kbd className="hidden lg:inline-flex items-center justify-center ml-2 px-1.5 h-5 text-[11px] font-mono text-[#8E8E93] bg-black/[0.03] border border-black/[0.08] rounded select-none pointer-events-none">
                  /
                </kbd>
              )}
              {searchQuery && (
                <button
                  type="button"
                  aria-label="清空搜索"
                  onClick={() => onSearchQueryChange('')}
                  className="ml-1.5 w-5 h-5 flex items-center justify-center text-[#8E8E93] hover:text-[#161617] shrink-0"
                >
                  <svg
                    width="14"
                    height="14"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <line x1="18" y1="6" x2="6" y2="18" />
                    <line x1="6" y1="6" x2="18" y2="18" />
                  </svg>
                </button>
              )}
            </form>
          </div>

          <button
            type="button"
            aria-expanded={legendExpanded}
            aria-label="展开或收起状态图例说明"
            onClick={() => setLegendExpanded((v) => !v)}
            className="shrink-0 flex flex-col lg:flex-row lg:items-center justify-center gap-[3px] lg:gap-4 text-[11px] lg:text-[12px] leading-tight text-[#8E8E93] hover:text-[#161617] active:opacity-70 transition-colors select-none text-left focus:outline-none"
          >
            <span className="inline-flex items-center gap-1.5">
              <i className="w-[3.5px] h-2.5 rounded-full bg-[#428675] inline-block" />
              <span>可用</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <i className="w-[3.5px] h-2.5 rounded-full bg-[#007AFF] inline-block" />
              <span>将满</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <i className="w-[3.5px] h-2.5 rounded-full bg-[#AB372F] inline-block" />
              <span>占用</span>
            </span>
          </button>
        </div>

        {/* 搜索框聚焦时的当前校区最近 5 条搜索记录快捷条 */}
        <div
          aria-hidden={!showQuickSearchHistory}
          className={`grid transition-[grid-template-rows,opacity] duration-[260ms] ease-[cubic-bezier(0.32,0.72,0,1)] bg-white ${
            showQuickSearchHistory ? '' : 'pointer-events-none'
          }`}
          style={{
            gridTemplateRows: showQuickSearchHistory ? '1fr' : '0fr',
            opacity: showQuickSearchHistory ? 1 : 0,
          }}
        >
          <div className="overflow-hidden">
            <div
              className={`pb-2 pt-0.5 flex flex-wrap items-center gap-1.5 bg-white transition-transform duration-[260ms] ease-[cubic-bezier(0.32,0.72,0,1)] ${
                showQuickSearchHistory ? 'translate-y-0' : '-translate-y-1.5'
              }`}
            >
              {currentCampusHistory.map((kw, idx) => (
                <span
                  key={kw}
                  style={{
                    transitionDelay: showQuickSearchHistory ? `${idx * 22}ms` : '0ms',
                  }}
                  className={`inline-flex items-center rounded-md border border-black/[0.08] bg-white text-[12px] text-[#3A3A3C] transition-[opacity,transform] duration-[240ms] ease-[cubic-bezier(0.32,0.72,0,1)] ${
                    showQuickSearchHistory
                      ? 'opacity-100 translate-y-0 scale-100'
                      : 'opacity-0 -translate-y-1 scale-95'
                  }`}
                >
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={(e) => {
                      onSelectQuickHistory(kw);
                      setSearchFocused(false);
                      searchInputRef.current?.blur();
                      e.currentTarget.blur();
                    }}
                    className="pl-2 pr-1 py-0.5 hover:text-[#161617]"
                  >
                    {kw}
                  </button>
                  <button
                    type="button"
                    aria-label={`删除搜索记录 ${kw}`}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => onDeleteHistoryKeyword(campus, kw)}
                    className="px-1.5 py-0.5 text-[#8E8E93] hover:text-[#161617]"
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          </div>
        </div>

        {/* 搜索框下：左对齐排序选项（PC 端附带快捷校区切换标签） + 右对齐数据更新时间 */}
        <div className="pb-2.5 lg:pb-3 pt-0.5 flex items-center justify-between gap-2 bg-white select-none">
          <div className="flex items-center gap-3.5 lg:gap-4 text-[12px] lg:text-[12.5px]">
            <button
              type="button"
              onClick={onSwitchCampus}
              title="点击切换校区"
              className="hidden lg:inline-flex items-center gap-1 pr-3 border-r border-black/[0.08] text-[#161617] hover:text-[#428675] font-medium transition-colors"
            >
              <span>{campus === 'nh' ? '南湖校区' : '文昌校区'}</span>
              <SwapCampusIcon size={12} />
            </button>

            <button
              type="button"
              onClick={() => onSelectSort('distance')}
              className={`relative py-0.5 transition-colors focus:outline-none ${
                sortBy === 'distance'
                  ? 'text-[#161617] font-medium'
                  : 'text-[#8E8E93] hover:text-[#161617]'
              }`}
            >
              {isLocatingSort ? '定位中...' : '按距离'}
              {sortBy === 'distance' && (
                <span className="absolute left-0 right-0 -bottom-0.5 h-[1.5px] rounded-full bg-[#428675]" />
              )}
            </button>
            <button
              type="button"
              onClick={() => onSelectSort('alphabetical')}
              className={`relative py-0.5 transition-colors focus:outline-none ${
                sortBy === 'alphabetical'
                  ? 'text-[#161617] font-medium'
                  : 'text-[#8E8E93] hover:text-[#161617]'
              }`}
            >
              按字母
              {sortBy === 'alphabetical' && (
                <span className="absolute left-0 right-0 -bottom-0.5 h-[1.5px] rounded-full bg-[#428675]" />
              )}
            </button>
            <button
              type="button"
              onClick={() => onSelectSort('frequency')}
              className={`relative py-0.5 transition-colors focus:outline-none ${
                sortBy === 'frequency'
                  ? 'text-[#161617] font-medium'
                  : 'text-[#8E8E93] hover:text-[#161617]'
              }`}
            >
              按频率
              {sortBy === 'frequency' && (
                <span className="absolute left-0 right-0 -bottom-0.5 h-[1.5px] rounded-full bg-[#428675]" />
              )}
            </button>
            {sortBy === 'frequency' && (
              <button
                type="button"
                disabled={clearingFreq}
                onClick={onClearFrequencyRecords}
                className="py-0.5 text-[#8E8E93] hover:text-[#161617] active:text-[#161617] transition-colors focus:outline-none disabled:opacity-50"
              >
                {freqClearedFlash ? '已清空' : '清空频率记录'}
              </button>
            )}
            {sortNotice && <span className="text-[11px] text-[#AB372F]">{sortNotice}</span>}
          </div>

          <div className="text-[11.5px] lg:text-[12px] text-[#8E8E93] tabular-nums text-right shrink-0">
            {updateTimeText}
          </div>
        </div>

        {/* 点击右侧三态图例展开的状态详细说明 */}
        <div
          aria-hidden={!legendExpanded}
          className={`grid transition-[grid-template-rows,opacity] duration-[280ms] ease-[cubic-bezier(0.32,0.72,0,1)] bg-white ${
            legendExpanded ? '' : 'pointer-events-none'
          }`}
          style={{
            gridTemplateRows: legendExpanded ? '1fr' : '0fr',
            opacity: legendExpanded ? 1 : 0,
          }}
        >
          <div className="overflow-hidden">
            <div className="pb-3 pt-1 space-y-1.5 text-[12px] leading-relaxed text-[#6E6E73] border-t border-black/[0.05]">
              <div className="flex items-baseline gap-2">
                <span className="shrink-0 font-medium text-[#428675]">可用</span>
                <span>充电端口在线且空闲，可直接扫码开始充电</span>
              </div>
              <div className="flex items-baseline gap-2">
                <span className="shrink-0 font-medium text-[#007AFF]">将满</span>
                <span>充电端口可能进入涓流浮充阶段，请结合实际情况判断是否可拔下使用</span>
              </div>
              <div className="flex items-baseline gap-2">
                <span className="shrink-0 font-medium text-[#AB372F]">占用</span>
                <span>充电端口正常供电或损坏</span>
              </div>
            </div>
          </div>
        </div>
      </>
    );
  }
);
SearchAndFilterBar.displayName = 'SearchAndFilterBar';
