import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CampusCode } from '../../types';
import {
  fetchAdminPilesApi,
  runAdminPileInspectionApi,
  updateAdminPileApi,
} from '../adminApi';
import { AdminInspectionResult, AdminPileItem } from '../adminTypes';
import { AlertBanner } from '../components/AlertBanner';
import { SegmentedControl, SegmentOption } from '../components/SegmentedControl';
import { useTransientNotice } from '../components/useTransientNotice';
import { PileEditModal } from './piles/PileEditModal';
import { PilePortTagModal, UpdatedAdminPilePayload } from './piles/PilePortTagModal';
import { PilesTable } from './piles/PilesTable';

type StateFilter = 'all' | 'online' | 'offline' | 'fault' | 'broken' | 'inactive';

const CAMPUS_OPTIONS: ReadonlyArray<SegmentOption<'all' | CampusCode>> = [
  { key: 'all', label: '全校' },
  { key: 'nh', label: '南湖' },
  { key: 'wc', label: '文昌' },
];

const STATE_OPTIONS: ReadonlyArray<SegmentOption<StateFilter>> = [
  { key: 'all', label: '全部状态' },
  { key: 'online', label: '在线' },
  { key: 'offline', label: '离线' },
  { key: 'fault', label: '含故障口' },
  { key: 'broken', label: '含损坏口' },
  { key: 'inactive', label: '已停用' },
];

export const PilesTab: React.FC = () => {
  const [piles, setPiles] = useState<AdminPileItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [inspecting, setInspecting] = useState<'all' | 'nh' | 'wc' | null>(null);
  const [inspectSummary, setInspectSummary] = useState<
    AdminInspectionResult['summary'] | null
  >(null);
  const [error, setError] = useState<string | null>(null);
  const { notice, showNotice } = useTransientNotice<string>();

  const [campusFilter, setCampusFilter] = useState<'all' | CampusCode>('all');
  const [stateFilter, setStateFilter] = useState<StateFilter>('all');
  const [keyword, setKeyword] = useState('');

  // 仅保存弹窗目标引用，表单态隔离在各自 Modal 内部，杜绝编辑输入触发 107 行表格重渲染
  const [portTaggingPile, setPortTaggingPile] = useState<AdminPileItem | null>(null);
  const [editingPile, setEditingPile] = useState<AdminPileItem | null>(null);

  const abortRef = useRef<AbortController | null>(null);

  const loadPiles = useCallback(async () => {
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;

    setError(null);
    try {
      const res = await fetchAdminPilesApi(ac.signal);
      if (ac.signal.aborted) return;
      setPiles(res.items);
    } catch (err) {
      if (ac.signal.aborted) return;
      setError(err instanceof Error ? err.message : '加载充电桩台账失败');
    } finally {
      if (!ac.signal.aborted) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadPiles();
    return () => abortRef.current?.abort();
  }, [loadPiles]);

  const applyUpdatedPileToState = useCallback(
    (suid: string, updatedPile: UpdatedAdminPilePayload) => {
      setPiles((prev) =>
        prev.map((item) =>
          item.suid !== suid
            ? item
            : {
                ...item,
                ...updatedPile,
                liveStatus:
                  updatedPile.liveStatus !== undefined ? updatedPile.liveStatus : item.liveStatus,
              }
        )
      );
    },
    []
  );

  const handleInspect = async (target: 'all' | CampusCode) => {
    if (inspecting) return;
    setInspecting(target);
    setError(null);
    try {
      const res = await runAdminPileInspectionApi(target, true);
      setInspectSummary(res.summary);
      setPiles((prev) =>
        prev.map((p) => (res.statuses[p.suid] ? { ...p, liveStatus: res.statuses[p.suid] } : p))
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : '执行实时巡检失败');
    } finally {
      setInspecting(null);
    }
  };

  const handleQuickToggleActive = useCallback(
    async (pile: AdminPileItem) => {
      setError(null);
      try {
        const res = await updateAdminPileApi(pile.suid, { isActive: !pile.isActive });
        applyUpdatedPileToState(pile.suid, res.pile);
        showNotice(
          `已${res.pile.isActive ? '启用' : '停用'}「${res.pile.displayName}」（前台已即时同步）`,
          2600
        );
      } catch (err) {
        setError(err instanceof Error ? err.message : '切换启用状态失败');
      }
    },
    [applyUpdatedPileToState, showNotice]
  );

  const handleQuickToggleClick = useCallback(
    (pile: AdminPileItem) => {
      void handleQuickToggleActive(pile);
    },
    [handleQuickToggleActive]
  );

  const handlePortTagsSaved = useCallback(
    (suid: string, updated: UpdatedAdminPilePayload, msg: string) => {
      applyUpdatedPileToState(suid, updated);
      setPortTaggingPile(null);
      showNotice(msg, 3200);
    },
    [applyUpdatedPileToState, showNotice]
  );

  const handleEditSaved = useCallback(
    (suid: string, updated: UpdatedAdminPilePayload, msg: string) => {
      applyUpdatedPileToState(suid, updated);
      setEditingPile(null);
      showNotice(msg, 2800);
    },
    [applyUpdatedPileToState, showNotice]
  );

  const handleClosePortTag = useCallback(() => setPortTaggingPile(null), []);
  const handleCloseEdit = useCallback(() => setEditingPile(null), []);

  const totalBrokenPortCount = useMemo(
    () => piles.reduce((acc, p) => acc + (p.brokenPorts?.length || 0), 0),
    [piles]
  );

  const filteredPiles = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    return piles.filter((p) => {
      if (campusFilter !== 'all' && p.campusCode !== campusFilter) return false;
      if (stateFilter === 'inactive' && p.isActive) return false;
      if (stateFilter === 'online' && !p.liveStatus?.online) return false;
      if (stateFilter === 'offline' && (!p.liveStatus || p.liveStatus.online)) return false;
      if (
        stateFilter === 'fault' &&
        !p.liveStatus?.ports?.some((port) => port.statusText === '故障')
      ) {
        return false;
      }
      if (stateFilter === 'broken' && (!p.brokenPorts || p.brokenPorts.length === 0)) {
        return false;
      }
      if (!q) return true;
      return (
        p.displayName.toLowerCase().includes(q) ||
        p.regionName.toLowerCase().includes(q) ||
        p.suid.toLowerCase().includes(q) ||
        p.backendName.toLowerCase().includes(q)
      );
    });
  }, [piles, campusFilter, stateFilter, keyword]);

  return (
    <div className="space-y-4">
      {/* 顶部一键在线巡检操作栏 */}
      <div className="p-4 rounded-xl border border-black/[0.08] bg-white flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-[15px] font-semibold text-[#161617]">
              全校充电桩实时巡检与台账管理（共 {piles.length} 台）
            </h2>
            {totalBrokenPortCount > 0 && (
              <span className="px-2 py-0.5 rounded bg-[#AB372F]/12 text-[#AB372F] text-[11px] font-medium tabular-nums">
                已标注损坏端口 {totalBrokenPortCount} 个
              </span>
            )}
          </div>
          <p className="text-xs text-[#8E8E93] mt-0.5">
            一键强制穿透 5s 缓冲直连上游核验设备状态；支持对单桩具体端口标注「损坏」（前台显示为占用状态，点击显示损坏）
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={inspecting !== null}
            onClick={() => void handleInspect('all')}
            className="px-3.5 h-8 rounded-lg bg-[#428675] hover:bg-[#387364] disabled:opacity-55 text-xs font-medium text-white transition-colors"
          >
            {inspecting === 'all' ? '全校巡检中...' : '一键全校巡检'}
          </button>
          <button
            type="button"
            disabled={inspecting !== null}
            onClick={() => void handleInspect('nh')}
            className="px-3 h-8 rounded-lg border border-black/10 hover:border-black/25 disabled:opacity-50 text-xs text-[#161617] transition-colors"
          >
            {inspecting === 'nh' ? '南湖巡检中...' : '巡检南湖'}
          </button>
          <button
            type="button"
            disabled={inspecting !== null}
            onClick={() => void handleInspect('wc')}
            className="px-3 h-8 rounded-lg border border-black/10 hover:border-black/25 disabled:opacity-50 text-xs text-[#161617] transition-colors"
          >
            {inspecting === 'wc' ? '文昌巡检中...' : '巡检文昌'}
          </button>
        </div>
      </div>

      {inspectSummary && (
        <div className="px-4 py-3 rounded-xl border border-[#428675]/25 bg-[#428675]/[0.04] flex flex-wrap items-center justify-between gap-3 text-xs tabular-nums">
          <div className="flex flex-wrap items-center gap-4">
            <span className="font-semibold text-[#161617]">
              巡检完成（耗时 {(inspectSummary.durationMs / 1000).toFixed(2)}s，检测{' '}
              {inspectSummary.totalChecked} 台）
            </span>
            <span className="text-[#428675] font-medium">在线 {inspectSummary.onlineCount} 台</span>
            <span
              className={
                inspectSummary.offlineCount > 0
                  ? 'text-[#AB372F] font-semibold'
                  : 'text-[#6E6E73]'
              }
            >
              离线 {inspectSummary.offlineCount} 台
            </span>
            <span
              className={
                inspectSummary.faultPortCount > 0
                  ? 'text-[#AB372F] font-semibold'
                  : 'text-[#6E6E73]'
              }
            >
              故障口 {inspectSummary.faultPortCount} 个（{inspectSummary.faultPileCount} 台）
            </span>
            <span className="text-[#6E6E73]">
              可用口 {inspectSummary.availablePorts} / 将满 {inspectSummary.almostFullPorts} / 占用{' '}
              {inspectSummary.busyPorts}
            </span>
            <span className="text-[#161617] font-medium">
              总功率 {(inspectSummary.totalPowerW / 1000).toFixed(2)} kW
            </span>
          </div>
        </div>
      )}

      <AlertBanner tone="success" message={notice} />
      <AlertBanner tone="error" message={error} />

      {/* 筛选与搜索栏 */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <SegmentedControl
            options={CAMPUS_OPTIONS}
            value={campusFilter}
            onChange={setCampusFilter}
          />
          <SegmentedControl
            options={STATE_OPTIONS}
            value={stateFilter}
            onChange={setStateFilter}
          />
        </div>

        <input
          type="search"
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          placeholder="搜索桩名、区域、suid..."
          className="w-full sm:w-64 h-8 px-3 rounded-lg border border-black/10 focus:border-[#161617]/40 focus:outline-none text-xs bg-white"
        />
      </div>

      <PilesTable
        loading={loading}
        piles={filteredPiles}
        onQuickToggleActive={handleQuickToggleClick}
        onOpenPortTag={setPortTaggingPile}
        onOpenEdit={setEditingPile}
      />

      <PilePortTagModal
        pile={portTaggingPile}
        onClose={handleClosePortTag}
        onSaved={handlePortTagsSaved}
      />

      <PileEditModal
        pile={editingPile}
        onClose={handleCloseEdit}
        onSaved={handleEditSaved}
      />
    </div>
  );
};
