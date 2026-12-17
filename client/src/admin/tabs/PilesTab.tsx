import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { CampusCode, PortLiveDetail } from '../../types';
import {
  fetchAdminPilesApi,
  runAdminPileInspectionApi,
  updateAdminPileApi,
} from '../adminApi';
import { AdminInspectionResult, AdminPileItem } from '../adminTypes';

function renderPortMiniBars(
  ports: PortLiveDetail[] | undefined,
  brokenPorts: number[],
  portCount = 12
): React.ReactNode {
  const brokenSet = new Set(brokenPorts);

  if (!ports || ports.length === 0) {
    if (brokenSet.size === 0) {
      return <span className="text-[11px] text-[#8E8E93]">未采样</span>;
    }
    return (
      <div className="inline-flex items-center gap-[3px]">
        {Array.from({ length: portCount }, (_, idx) => {
          const portNum = idx + 1;
          const isBroken = brokenSet.has(portNum);
          return (
            <span
              key={portNum}
              title={
                isBroken
                  ? `${String(portNum).padStart(2, '0')}号口：已标注损坏`
                  : `${String(portNum).padStart(2, '0')}号口：未采样`
              }
              className={`w-[5px] h-4 rounded-full inline-block ${
                isBroken
                  ? 'bg-[#AB372F] ring-1 ring-[#161617]/50'
                  : 'bg-[#E5E5EA]'
              }`}
            />
          );
        })}
      </div>
    );
  }

  return (
    <div className="inline-flex items-center gap-[3px]">
      {ports.map((p) => {
        const isBroken = p.statusText === '损坏' || brokenSet.has(p.port);
        const bg = isBroken
          ? 'bg-[#AB372F] ring-1 ring-[#161617]/50'
          : p.statusText === '故障'
          ? 'bg-[#FF3B30] ring-1 ring-[#FF3B30]/40'
          : p.barState === 'available'
          ? 'bg-[#428675]'
          : p.barState === 'almost_full'
          ? 'bg-[#007AFF]'
          : p.statusText === '离线'
          ? 'bg-[#C7C7CC]'
          : 'bg-[#AB372F]';
        return (
          <span
            key={p.port}
            title={`${String(p.port).padStart(2, '0')}号口：${
              isBroken ? '损坏（人工标注）' : p.statusText
            }${!isBroken && p.powerW !== null ? ` (${p.powerW} W)` : ''}`}
            className={`w-[5px] h-4 rounded-full inline-block ${bg}`}
          />
        );
      })}
    </div>
  );
}

export const PilesTab: React.FC = () => {
  const [piles, setPiles] = useState<AdminPileItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [inspecting, setInspecting] = useState<'all' | 'nh' | 'wc' | null>(null);
  const [inspectSummary, setInspectSummary] = useState<
    AdminInspectionResult['summary'] | null
  >(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [campusFilter, setCampusFilter] = useState<'all' | CampusCode>('all');
  const [stateFilter, setStateFilter] = useState<
    'all' | 'online' | 'offline' | 'fault' | 'broken' | 'inactive'
  >('all');
  const [keyword, setKeyword] = useState('');

  // 快捷端口损坏标注弹窗状态
  const [portTaggingPile, setPortTaggingPile] = useState<AdminPileItem | null>(null);
  const [taggingPorts, setTaggingPorts] = useState<number[]>([]);
  const [savingPortTags, setSavingPortTags] = useState(false);

  // 编辑台账弹窗状态
  const [editingPile, setEditingPile] = useState<AdminPileItem | null>(null);
  const [editDisplayName, setEditDisplayName] = useState('');
  const [editRegionName, setEditRegionName] = useState('');
  const [editCampus, setEditCampus] = useState<CampusCode>('nh');
  const [editLng, setEditLng] = useState('');
  const [editLat, setEditLat] = useState('');
  const [editMapX, setEditMapX] = useState('');
  const [editMapY, setEditMapY] = useState('');
  const [editActive, setEditActive] = useState(true);
  const [editBrokenPorts, setEditBrokenPorts] = useState<number[]>([]);
  const [savingEdit, setSavingEdit] = useState(false);

  const loadPiles = useCallback(async () => {
    setError(null);
    try {
      const res = await fetchAdminPilesApi();
      setPiles(res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载充电桩台账失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadPiles();
  }, [loadPiles]);

  const applyUpdatedPileToState = (
    suid: string,
    updatedPile: Omit<AdminPileItem, 'pinCount' | 'hitCount' | 'liveStatus'> & {
      liveStatus?: AdminPileItem['liveStatus'];
    }
  ) => {
    setPiles((prev) =>
      prev.map((item) => {
        if (item.suid !== suid) return item;
        return {
          ...item,
          ...updatedPile,
          liveStatus:
            updatedPile.liveStatus !== undefined ? updatedPile.liveStatus : item.liveStatus,
        };
      })
    );
  };

  const handleInspect = async (target: 'all' | CampusCode) => {
    if (inspecting) return;
    setInspecting(target);
    setError(null);
    try {
      const res = await runAdminPileInspectionApi(target, true);
      setInspectSummary(res.summary);
      setPiles((prev) =>
        prev.map((p) =>
          res.statuses[p.suid] ? { ...p, liveStatus: res.statuses[p.suid] } : p
        )
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : '执行实时巡检失败');
    } finally {
      setInspecting(null);
    }
  };

  const handleQuickToggleActive = async (pile: AdminPileItem) => {
    setError(null);
    try {
      const res = await updateAdminPileApi(pile.suid, { isActive: !pile.isActive });
      applyUpdatedPileToState(pile.suid, res.pile);
      setNotice(
        `已${res.pile.isActive ? '启用' : '停用'}「${res.pile.displayName}」（前台已即时同步）`
      );
      window.setTimeout(() => setNotice(null), 2600);
    } catch (err) {
      setError(err instanceof Error ? err.message : '切换启用状态失败');
    }
  };

  const openPortTagModal = (pile: AdminPileItem) => {
    setPortTaggingPile(pile);
    setTaggingPorts((pile.brokenPorts || []).slice().sort((a, b) => a - b));
  };

  const togglePortInList = (list: number[], portNum: number): number[] => {
    if (list.includes(portNum)) {
      return list.filter((p) => p !== portNum);
    }
    return [...list, portNum].sort((a, b) => a - b);
  };

  const handleSavePortTags = async () => {
    if (!portTaggingPile || savingPortTags) return;
    setSavingPortTags(true);
    setError(null);

    try {
      const res = await updateAdminPileApi(portTaggingPile.suid, {
        brokenPorts: taggingPorts,
      });
      applyUpdatedPileToState(portTaggingPile.suid, res.pile);
      setPortTaggingPile(null);
      const formattedPorts = res.pile.brokenPorts
        .map((n) => `${String(n).padStart(2, '0')}号`)
        .join('、');
      setNotice(
        res.pile.brokenPorts.length > 0
          ? `已将「${res.pile.displayName}」的 ${formattedPorts} 端口标注为损坏（前台已即时显示为占用/点击显示损坏）`
          : `已清除「${res.pile.displayName}」的全部损坏端口标注`
      );
      window.setTimeout(() => setNotice(null), 3200);
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存端口损坏标注失败');
    } finally {
      setSavingPortTags(false);
    }
  };

  const openEditModal = (pile: AdminPileItem) => {
    setEditingPile(pile);
    setEditDisplayName(pile.displayName);
    setEditRegionName(pile.regionName);
    setEditCampus(pile.campusCode);
    setEditLng(String(pile.longitude));
    setEditLat(String(pile.latitude));
    setEditMapX(String(pile.mapX));
    setEditMapY(String(pile.mapY));
    setEditActive(pile.isActive);
    setEditBrokenPorts((pile.brokenPorts || []).slice().sort((a, b) => a - b));
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingPile || savingEdit) return;
    setSavingEdit(true);
    setError(null);

    try {
      const res = await updateAdminPileApi(editingPile.suid, {
        displayName: editDisplayName.trim(),
        regionName: editRegionName.trim(),
        campusCode: editCampus,
        longitude: Number(editLng),
        latitude: Number(editLat),
        mapX: Number(editMapX),
        mapY: Number(editMapY),
        isActive: editActive,
        brokenPorts: editBrokenPorts,
      });
      applyUpdatedPileToState(editingPile.suid, res.pile);
      setEditingPile(null);
      setNotice(`已保存「${res.pile.displayName}」台账与端口状态更新，前台已即时生效`);
      window.setTimeout(() => setNotice(null), 2800);
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存充电桩修改失败');
    } finally {
      setSavingEdit(false);
    }
  };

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
            <span className="text-[#428675] font-medium">
              在线 {inspectSummary.onlineCount} 台
            </span>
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

      {notice && (
        <div className="px-4 py-2.5 rounded-lg border border-[#428675]/30 bg-[#428675]/[0.06] text-xs text-[#428675] font-medium">
          {notice}
        </div>
      )}
      {error && (
        <div className="px-4 py-2.5 rounded-lg border border-[#AB372F]/25 bg-[#AB372F]/[0.04] text-xs text-[#AB372F]">
          {error}
        </div>
      )}

      {/* 筛选与搜索栏 */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex p-0.5 rounded-lg bg-black/[0.04] border border-black/[0.06] text-xs">
            {(
              [
                { key: 'all', label: '全校' },
                { key: 'nh', label: '南湖' },
                { key: 'wc', label: '文昌' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.key}
                type="button"
                onClick={() => setCampusFilter(opt.key)}
                className={`px-2.5 py-1 rounded-md font-medium transition-colors ${
                  campusFilter === opt.key
                    ? 'bg-white text-[#161617] shadow-sm'
                    : 'text-[#6E6E73] hover:text-[#161617]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="inline-flex p-0.5 rounded-lg bg-black/[0.04] border border-black/[0.06] text-xs">
            {(
              [
                { key: 'all', label: '全部状态' },
                { key: 'online', label: '在线' },
                { key: 'offline', label: '离线' },
                { key: 'fault', label: '含故障口' },
                { key: 'broken', label: '含损坏口' },
                { key: 'inactive', label: '已停用' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.key}
                type="button"
                onClick={() => setStateFilter(opt.key)}
                className={`px-2.5 py-1 rounded-md font-medium transition-colors ${
                  stateFilter === opt.key
                    ? 'bg-white text-[#161617] shadow-sm'
                    : 'text-[#6E6E73] hover:text-[#161617]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <input
          type="search"
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          placeholder="搜索桩名、区域、suid..."
          className="w-full sm:w-64 h-8 px-3 rounded-lg border border-black/10 focus:border-[#161617]/40 focus:outline-none text-xs bg-white"
        />
      </div>

      {/* 设备台账表格 */}
      <div className="rounded-xl border border-black/[0.08] bg-white overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-xs text-[#8E8E93]">加载充电桩台账中...</div>
        ) : filteredPiles.length === 0 ? (
          <div className="p-8 text-center text-xs text-[#8E8E93]">当前筛选条件下无匹配充电桩</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs tabular-nums">
              <thead>
                <tr className="border-b border-black/[0.07] bg-black/[0.015] text-[#8E8E93]">
                  <th className="py-2.5 px-3 font-medium">显示名称 / 区域</th>
                  <th className="py-2.5 px-3 font-medium">校区</th>
                  <th className="py-2.5 px-3 font-medium">SUID</th>
                  <th className="py-2.5 px-3 font-medium">12 路状态 / 损坏标注</th>
                  <th className="py-2.5 px-3 font-medium">坐标 (经纬 / 地图)</th>
                  <th className="py-2.5 px-3 font-medium text-right">置顶/查询</th>
                  <th className="py-2.5 px-3 font-medium text-center">前台展示</th>
                  <th className="py-2.5 px-3 font-medium text-right">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-black/[0.05]">
                {filteredPiles.map((pile) => {
                  const st = pile.liveStatus;
                  const faultCount =
                    st?.ports?.filter((p) => p.statusText === '故障').length ?? 0;
                  const brokenPorts = pile.brokenPorts || [];
                  return (
                    <tr
                      key={pile.suid}
                      className={`hover:bg-black/[0.015] ${
                        !pile.isActive ? 'opacity-55 bg-black/[0.01]' : ''
                      }`}
                    >
                      <td className="py-2.5 px-3">
                        <div className="font-medium text-[#161617]">{pile.displayName}</div>
                        <div className="text-[11px] text-[#8E8E93]">{pile.regionName}</div>
                      </td>
                      <td className="py-2.5 px-3 text-[#6E6E73]">
                        {pile.campusCode === 'wc' ? '文昌' : '南湖'}
                      </td>
                      <td className="py-2.5 px-3 font-mono text-[11px] text-[#6E6E73]">
                        {pile.suid}
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="flex flex-wrap items-center gap-2">
                          {renderPortMiniBars(st?.ports, brokenPorts, pile.portCount || 12)}
                          {st && !st.online && (
                            <span className="px-1.5 py-0.5 rounded bg-[#AB372F]/10 text-[#AB372F] text-[10.5px] font-medium">
                              离线
                            </span>
                          )}
                          {faultCount > 0 && (
                            <span className="px-1.5 py-0.5 rounded bg-[#AB372F]/10 text-[#AB372F] text-[10.5px] font-medium">
                              故障×{faultCount}
                            </span>
                          )}
                          {brokenPorts.length > 0 && (
                            <button
                              type="button"
                              onClick={() => openPortTagModal(pile)}
                              className="px-1.5 py-0.5 rounded bg-[#AB372F] text-white text-[10.5px] font-medium hover:bg-[#922E27] transition-colors"
                              title="点击调整损坏端口标注"
                            >
                              损坏:{' '}
                              {brokenPorts.map((n) => String(n).padStart(2, '0')).join(',')}
                            </button>
                          )}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-[11px] text-[#6E6E73]">
                        <div>
                          {pile.longitude.toFixed(5)}, {pile.latitude.toFixed(5)}
                        </div>
                        <div className="text-[#8E8E93]">
                          map ({pile.mapX}, {pile.mapY})
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-right text-[#6E6E73]">
                        {pile.pinCount} / {pile.hitCount}
                      </td>
                      <td className="py-2.5 px-3 text-center">
                        <button
                          type="button"
                          onClick={() => void handleQuickToggleActive(pile)}
                          className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors ${
                            pile.isActive
                              ? 'bg-[#428675]/12 text-[#428675] hover:bg-[#428675]/20'
                              : 'bg-black/[0.06] text-[#8E8E93] hover:bg-black/10'
                          }`}
                        >
                          {pile.isActive ? '启用中' : '已停用'}
                        </button>
                      </td>
                      <td className="py-2.5 px-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openPortTagModal(pile)}
                            className={`px-2.5 py-1 rounded-md border font-medium transition-colors ${
                              brokenPorts.length > 0
                                ? 'border-[#AB372F]/35 bg-[#AB372F]/[0.06] text-[#AB372F] hover:bg-[#AB372F]/12'
                                : 'border-black/10 hover:border-black/25 text-[#161617]'
                            }`}
                          >
                            端口标注
                          </button>
                          <button
                            type="button"
                            onClick={() => openEditModal(pile)}
                            className="px-2.5 py-1 rounded-md border border-black/10 hover:border-black/25 text-[#161617] font-medium transition-colors"
                          >
                            编辑
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* 快捷端口损坏标注弹窗 */}
      {portTaggingPile && (
        <div
          className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4"
          onClick={() => setPortTaggingPile(null)}
        >
          <div
            className="w-full max-w-[440px] rounded-xl bg-white border border-black/10 shadow-xl p-5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3 border-b border-black/[0.08]">
              <div>
                <h3 className="text-[15px] font-semibold text-[#161617]">
                  端口损坏标注 · {portTaggingPile.displayName}
                </h3>
                <p className="text-[11px] font-mono text-[#8E8E93]">
                  {portTaggingPile.suid}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPortTaggingPile(null)}
                className="w-7 h-7 rounded-md text-[#8E8E93] hover:text-[#161617] flex items-center justify-center"
              >
                ✕
              </button>
            </div>

            <p className="mt-3 text-xs text-[#6E6E73] leading-relaxed">
              点击端口号切换<strong className="text-[#AB372F] font-medium">「损坏」</strong>
              状态。被标注损坏的端口在前台色条中显示为红色占用状态，用户点击该端口或展开详情时显示「损坏」。
            </p>

            <div className="mt-4 grid grid-cols-4 gap-2.5 tabular-nums">
              {Array.from(
                { length: portTaggingPile.portCount || 12 },
                (_, idx) => idx + 1
              ).map((portNum) => {
                const isMarkedBroken = taggingPorts.includes(portNum);
                const livePort = portTaggingPile.liveStatus?.ports?.find(
                  (p) => p.port === portNum
                );
                const subLabel = isMarkedBroken
                  ? '损坏'
                  : livePort && livePort.statusText !== '损坏'
                  ? livePort.statusText
                  : '正常';

                return (
                  <button
                    key={portNum}
                    type="button"
                    onClick={() =>
                      setTaggingPorts((prev) => togglePortInList(prev, portNum))
                    }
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

            <div className="mt-5 pt-3 border-t border-black/[0.06] flex items-center justify-between gap-2 text-xs">
              <div>
                {taggingPorts.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => setTaggingPorts([])}
                    className="text-[#AB372F] hover:underline font-medium"
                  >
                    清空全部损坏标注 ({taggingPorts.length})
                  </button>
                ) : (
                  <span className="text-[#8E8E93]">当前无损坏端口标注</span>
                )}
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setPortTaggingPile(null)}
                  className="px-3.5 h-9 rounded-lg border border-black/10 text-[#6E6E73] hover:text-[#161617]"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={savingPortTags}
                  onClick={() => void handleSavePortTags()}
                  className="px-4 h-9 rounded-lg bg-[#428675] hover:bg-[#387364] disabled:opacity-55 text-white font-medium"
                >
                  {savingPortTags ? '保存中...' : '保存标注'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 编辑充电桩台账弹窗 */}
      {editingPile && (
        <div
          className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4"
          onClick={() => setEditingPile(null)}
        >
          <div
            className="w-full max-w-[480px] rounded-xl bg-white border border-black/10 shadow-xl p-5 max-h-[90dvh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3 border-b border-black/[0.08]">
              <div>
                <h3 className="text-[15px] font-semibold text-[#161617]">
                  编辑充电桩台账
                </h3>
                <p className="text-[11px] font-mono text-[#8E8E93]">{editingPile.suid}</p>
              </div>
              <button
                type="button"
                onClick={() => setEditingPile(null)}
                className="w-7 h-7 rounded-md text-[#8E8E93] hover:text-[#161617] flex items-center justify-center"
              >
                ✕
              </button>
            </div>

            <form onSubmit={(e) => void handleSaveEdit(e)} className="mt-4 space-y-3.5 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[#6E6E73] mb-1">前台显示名称</label>
                  <input
                    type="text"
                    required
                    value={editDisplayName}
                    onChange={(e) => setEditDisplayName(e.target.value)}
                    className="w-full h-9 px-3 rounded-lg border border-black/15 focus:border-[#161617] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[#6E6E73] mb-1">所属区域组名</label>
                  <input
                    type="text"
                    required
                    value={editRegionName}
                    onChange={(e) => setEditRegionName(e.target.value)}
                    className="w-full h-9 px-3 rounded-lg border border-black/15 focus:border-[#161617] focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[#6E6E73] mb-1">所属校区</label>
                  <select
                    value={editCampus}
                    onChange={(e) => setEditCampus(e.target.value as CampusCode)}
                    className="w-full h-9 px-2.5 rounded-lg border border-black/15 bg-white focus:border-[#161617] focus:outline-none"
                  >
                    <option value="nh">南湖校区 (nh)</option>
                    <option value="wc">文昌校区 (wc)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[#6E6E73] mb-1">前台可见状态</label>
                  <select
                    value={editActive ? '1' : '0'}
                    onChange={(e) => setEditActive(e.target.value === '1')}
                    className="w-full h-9 px-2.5 rounded-lg border border-black/15 bg-white focus:border-[#161617] focus:outline-none"
                  >
                    <option value="1">启用（前台正常显示）</option>
                    <option value="0">停用（前台隐藏）</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[#6E6E73] mb-1">经度 (Longitude)</label>
                  <input
                    type="number"
                    step="0.000001"
                    required
                    value={editLng}
                    onChange={(e) => setEditLng(e.target.value)}
                    className="w-full h-9 px-3 rounded-lg border border-black/15 focus:border-[#161617] focus:outline-none tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-[#6E6E73] mb-1">纬度 (Latitude)</label>
                  <input
                    type="number"
                    step="0.000001"
                    required
                    value={editLat}
                    onChange={(e) => setEditLat(e.target.value)}
                    className="w-full h-9 px-3 rounded-lg border border-black/15 focus:border-[#161617] focus:outline-none tabular-nums"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[#6E6E73] mb-1">矢量地图 X (map_x)</label>
                  <input
                    type="number"
                    step="0.1"
                    required
                    value={editMapX}
                    onChange={(e) => setEditMapX(e.target.value)}
                    className="w-full h-9 px-3 rounded-lg border border-black/15 focus:border-[#161617] focus:outline-none tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-[#6E6E73] mb-1">矢量地图 Y (map_y)</label>
                  <input
                    type="number"
                    step="0.1"
                    required
                    value={editMapY}
                    onChange={(e) => setEditMapY(e.target.value)}
                    className="w-full h-9 px-3 rounded-lg border border-black/15 focus:border-[#161617] focus:outline-none tabular-nums"
                  />
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-[#6E6E73]">
                    损坏端口标注（点击切换，前台显示占用/点击显示损坏）
                  </label>
                  {editBrokenPorts.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setEditBrokenPorts([])}
                      className="text-[11px] text-[#AB372F] hover:underline"
                    >
                      清空
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-6 gap-1.5 tabular-nums">
                  {Array.from(
                    { length: editingPile.portCount || 12 },
                    (_, idx) => idx + 1
                  ).map((portNum) => {
                    const isBroken = editBrokenPorts.includes(portNum);
                    return (
                      <button
                        key={portNum}
                        type="button"
                        onClick={() =>
                          setEditBrokenPorts((prev) => togglePortInList(prev, portNum))
                        }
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
              </div>

              <div className="pt-2 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditingPile(null)}
                  className="px-3.5 h-9 rounded-lg border border-black/10 text-[#6E6E73] hover:text-[#161617]"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={savingEdit}
                  className="px-4 h-9 rounded-lg bg-[#428675] hover:bg-[#387364] disabled:opacity-55 text-white font-medium"
                >
                  {savingEdit ? '保存中...' : '保存并立即生效'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
