import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { fetchAdminOverviewApi, runAdminPileInspectionApi } from '../adminApi';
import { AdminOverviewData, CampusSupplySummary } from '../adminTypes';

function renderCampusSupplyCard(
  title: string,
  badge: string,
  supply: CampusSupplySummary
): React.ReactNode {
  const totalCheckedPorts =
    supply.availablePorts + supply.almostFullPorts + supply.busyPorts;
  const availPct =
    totalCheckedPorts > 0 ? Math.round((supply.availablePorts / totalCheckedPorts) * 100) : 0;
  const almostPct =
    totalCheckedPorts > 0 ? Math.round((supply.almostFullPorts / totalCheckedPorts) * 100) : 0;
  const busyPct =
    totalCheckedPorts > 0 ? Math.max(0, 100 - availPct - almostPct) : 0;

  return (
    <div className="p-4 sm:p-5 rounded-xl border border-black/[0.08] bg-white">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h3 className="text-[15px] font-semibold text-[#161617]">{title}</h3>
          <span className="px-2 py-0.5 text-[11px] rounded bg-black/[0.04] text-[#6E6E73]">
            {badge}
          </span>
        </div>
        <span className="text-xs text-[#8E8E93] tabular-nums">
          已缓冲 {supply.bufferedCount}/{supply.activePiles} 台（总台账 {supply.totalPiles}）
        </span>
      </div>

      {supply.bufferedCount === 0 ? (
        <p className="mt-4 text-xs text-[#8E8E93]">
          当前暂无内存缓冲状态，点击右上角「实时采样全校」即可拉取最新占用率。
        </p>
      ) : (
        <>
          <div className="mt-3.5 h-2.5 w-full rounded-full bg-[#F2F2F7] overflow-hidden flex">
            {availPct > 0 && (
              <div
                style={{ width: `${availPct}%` }}
                className="h-full bg-[#428675] transition-all duration-300"
                title={`可用 ${supply.availablePorts}`}
              />
            )}
            {almostPct > 0 && (
              <div
                style={{ width: `${almostPct}%` }}
                className="h-full bg-[#007AFF] transition-all duration-300"
                title={`将满 ${supply.almostFullPorts}`}
              />
            )}
            {busyPct > 0 && (
              <div
                style={{ width: `${busyPct}%` }}
                className="h-full bg-[#AB372F] transition-all duration-300"
                title={`占用/离线 ${supply.busyPorts}`}
              />
            )}
          </div>

          <div className="mt-3 grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs tabular-nums">
            <div>
              <span className="text-[#8E8E93]">可用端口</span>
              <div className="mt-0.5 text-[15px] font-semibold text-[#428675]">
                {supply.availablePorts}{' '}
                <span className="text-[11px] font-normal text-[#8E8E93]">({availPct}%)</span>
              </div>
            </div>
            <div>
              <span className="text-[#8E8E93]">将满浮充</span>
              <div className="mt-0.5 text-[15px] font-semibold text-[#007AFF]">
                {supply.almostFullPorts}{' '}
                <span className="text-[11px] font-normal text-[#8E8E93]">({almostPct}%)</span>
              </div>
            </div>
            <div>
              <span className="text-[#8E8E93]">占用/离线</span>
              <div className="mt-0.5 text-[15px] font-semibold text-[#AB372F]">
                {supply.busyPorts}{' '}
                <span className="text-[11px] font-normal text-[#8E8E93]">({busyPct}%)</span>
              </div>
            </div>
            <div>
              <span className="text-[#8E8E93]">实时总功率</span>
              <div className="mt-0.5 text-[15px] font-semibold text-[#161617]">
                {(supply.totalPowerW / 1000).toFixed(2)} kW
              </div>
            </div>
          </div>

          <div className="mt-2.5 pt-2.5 border-t border-black/[0.05] flex flex-wrap items-center gap-4 text-[11.5px] text-[#6E6E73] tabular-nums">
            <span>在线桩：{supply.onlineCount}</span>
            <span className={supply.offlineCount > 0 ? 'text-[#AB372F] font-medium' : ''}>
              离线桩：{supply.offlineCount}
            </span>
            <span className={supply.faultPortCount > 0 ? 'text-[#AB372F] font-medium' : ''}>
              故障口：{supply.faultPortCount}（涉及 {supply.faultPileCount} 台）
            </span>
          </div>
        </>
      )}
    </div>
  );
}

function renderDistRow(
  label: string,
  segments: Array<{ name: string; count: number; color: string }>
): React.ReactNode {
  const total = segments.reduce((acc, s) => acc + s.count, 0);
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between text-xs">
        <span className="font-medium text-[#161617]">{label}</span>
        <div className="flex flex-wrap items-center gap-3 text-[11.5px] text-[#6E6E73] tabular-nums">
          {segments.map((s) => {
            const pct = total > 0 ? Math.round((s.count / total) * 100) : 0;
            return (
              <span key={s.name} className="inline-flex items-center gap-1">
                <i
                  className="w-2 h-2 rounded-full inline-block"
                  style={{ backgroundColor: s.color }}
                />
                {s.name} {s.count} ({pct}%)
              </span>
            );
          })}
        </div>
      </div>
      <div className="h-2 w-full rounded-full bg-[#F2F2F7] overflow-hidden flex">
        {total > 0 &&
          segments.map((s) => {
            const w = (s.count / total) * 100;
            if (w <= 0) return null;
            return (
              <div
                key={s.name}
                style={{ width: `${w}%`, backgroundColor: s.color }}
                className="h-full"
              />
            );
          })}
      </div>
    </div>
  );
}

export const OverviewTab: React.FC = () => {
  const [data, setData] = useState<AdminOverviewData | null>(null);
  const [loading, setLoading] = useState(true);
  const [sampling, setSampling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [trendRange, setTrendRange] = useState<14 | 30>(14);

  const loadData = useCallback(async () => {
    setError(null);
    try {
      const res = await fetchAdminOverviewApi();
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载运营概览失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleSampleAllCampuses = async () => {
    if (sampling) return;
    setSampling(true);
    setError(null);
    try {
      await runAdminPileInspectionApi('all', false);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : '全校实时采样失败');
    } finally {
      setSampling(false);
    }
  };

  // 构建连续 N 天日期序列（无流量日期自动补 0，确保趋势图横轴严格等距不跳日）
  const chartDays = useMemo(() => {
    const map = new Map<string, { visits: number; regs: number }>();
    for (const item of data?.siteStats.recentDays || []) {
      map.set(item.date, { visits: item.visits, regs: item.registeredUsers });
    }

    const out: Array<{ date: string; shortDate: string; visits: number; regs: number }> = [];
    const now = new Date();
    for (let i = trendRange - 1; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      const key = `${y}-${m}-${day}`;
      const rec = map.get(key) || { visits: 0, regs: 0 };
      out.push({
        date: key,
        shortDate: `${m}/${day}`,
        visits: rec.visits,
        regs: rec.regs,
      });
    }
    return out;
  }, [data, trendRange]);

  const maxVisitsInChart = useMemo(
    () => Math.max(1, ...chartDays.map((d) => d.visits)),
    [chartDays]
  );

  if (loading && !data) {
    return (
      <div className="space-y-4 animate-pulse">
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
          {Array.from({ length: 4 }, (_, i) => (
            <div key={i} className="h-24 rounded-xl bg-black/[0.03]" />
          ))}
        </div>
        <div className="h-64 rounded-xl bg-black/[0.03]" />
      </div>
    );
  }

  if (!data) {
    return (
      <div className="py-12 text-center">
        <p className="text-sm text-[#AB372F]">{error || '暂无数据'}</p>
        <button
          type="button"
          onClick={() => void loadData()}
          className="mt-3 px-4 h-9 rounded-lg bg-[#161617] text-white text-xs font-medium"
        >
          重新加载
        </button>
      </div>
    );
  }

  const totalQueries =
    data.upstream.totalBufferHits +
    data.upstream.totalInflightCoalesced +
    data.upstream.totalUpstreamRequests;
  const savedPct =
    totalQueries > 0
      ? (
          ((data.upstream.totalBufferHits + data.upstream.totalInflightCoalesced) /
            totalQueries) *
          100
        ).toFixed(1)
      : '0.0';

  return (
    <div className="space-y-6">
      {error && (
        <div className="px-4 py-2.5 rounded-lg border border-[#AB372F]/25 bg-[#AB372F]/[0.04] text-xs text-[#AB372F]">
          {error}
        </div>
      )}

      {/* 顶部核心指标卡片 */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="p-4 sm:p-5 rounded-xl border border-black/[0.08] bg-white">
          <div className="text-xs text-[#8E8E93]">累计访问人次</div>
          <div className="mt-1.5 text-2xl font-semibold text-[#161617] tabular-nums">
            {data.siteStats.totalVisits.toLocaleString()}
          </div>
          <div className="mt-1.5 text-xs text-[#428675] tabular-nums">
            今日 +{data.siteStats.today.visits.toLocaleString()} 人次
          </div>
        </div>

        <div className="p-4 sm:p-5 rounded-xl border border-black/[0.08] bg-white">
          <div className="text-xs text-[#8E8E93]">累计注册用户</div>
          <div className="mt-1.5 text-2xl font-semibold text-[#161617] tabular-nums">
            {data.siteStats.cumulativeRegisteredUsers.toLocaleString()}
          </div>
          <div className="mt-1.5 text-xs text-[#6E6E73] tabular-nums">
            正常 {data.siteStats.currentActiveUsers} · 今日 +{data.siteStats.today.registeredUsers}
          </div>
        </div>

        <div className="p-4 sm:p-5 rounded-xl border border-black/[0.08] bg-white">
          <div className="text-xs text-[#8E8E93]">小程序高意向跳转</div>
          <div className="mt-1.5 text-2xl font-semibold text-[#428675] tabular-nums">
            {data.mlDataset.miniprogramLaunches.toLocaleString()}
          </div>
          <div className="mt-1.5 text-xs text-[#6E6E73] tabular-nums">
            总交互样本 {data.mlDataset.behaviorEvents.toLocaleString()} 条
          </div>
        </div>

        <div className="p-4 sm:p-5 rounded-xl border border-black/[0.08] bg-white">
          <div className="text-xs text-[#8E8E93]">5s 并发缓冲节流率</div>
          <div className="mt-1.5 text-2xl font-semibold text-[#161617] tabular-nums">
            {savedPct}%
          </div>
          <div className="mt-1.5 text-xs text-[#6E6E73] tabular-nums">
            上游实查 {data.upstream.totalUpstreamRequests.toLocaleString()} / 总请求{' '}
            {totalQueries.toLocaleString()}
          </div>
        </div>
      </div>

      {/* 南湖 / 文昌实时供需态势 */}
      <section className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-[15px] font-semibold text-[#161617]">双校区实时端口占用态势</h2>
            <p className="text-xs text-[#8E8E93]">
              默认展示当前内存缓冲池快照，点击右侧按钮可主动更新全校 107 台充电桩
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={sampling}
              onClick={() => void handleSampleAllCampuses()}
              className="px-3.5 h-8 rounded-lg bg-[#428675] hover:bg-[#387364] disabled:opacity-55 text-xs font-medium text-white transition-colors"
            >
              {sampling ? '采样巡检中...' : '实时采样全校'}
            </button>
            <button
              type="button"
              onClick={() => void loadData()}
              className="px-3 h-8 rounded-lg border border-black/10 hover:border-black/25 text-xs text-[#161617] transition-colors"
            >
              刷新概览
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {renderCampusSupplyCard('南湖校区', 'NH', data.campusSupply.nh)}
          {renderCampusSupplyCard('文昌校区', 'WC', data.campusSupply.wc)}
        </div>
      </section>

      {/* 访问与注册趋势图 */}
      <section className="p-4 sm:p-5 rounded-xl border border-black/[0.08] bg-white">
        <div className="flex items-center justify-between gap-3 mb-4">
          <div>
            <h2 className="text-[15px] font-semibold text-[#161617]">访问人次与新增注册趋势</h2>
            <p className="text-xs text-[#8E8E93]">绿色柱为每日访问人次，顶部深色徽标为当日新增注册数</p>
          </div>
          <div className="inline-flex p-0.5 rounded-lg bg-black/[0.04] border border-black/[0.06] text-xs">
            {([14, 30] as const).map((days) => (
              <button
                key={days}
                type="button"
                onClick={() => setTrendRange(days)}
                className={`px-2.5 py-1 rounded-md font-medium transition-colors ${
                  trendRange === days
                    ? 'bg-white text-[#161617] shadow-sm'
                    : 'text-[#6E6E73] hover:text-[#161617]'
                }`}
              >
                近 {days} 天
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto pb-1">
          <div className="min-w-[540px] h-48 flex items-end gap-1.5 pt-6 px-1">
            {chartDays.map((item) => {
              const heightPct =
                item.visits > 0 ? Math.max(6, Math.round((item.visits / maxVisitsInChart) * 100)) : 2;
              return (
                <div
                  key={item.date}
                  title={`${item.date}\n访问：${item.visits} 人次\n新注册：${item.regs} 人`}
                  className="flex-1 min-w-0 h-full flex flex-col items-center justify-end group"
                >
                  <div className="mb-1 text-[10px] tabular-nums text-[#6E6E73] opacity-85 group-hover:opacity-100 group-hover:text-[#161617]">
                    {item.regs > 0 ? (
                      <span className="px-1 py-0.5 rounded bg-[#161617] text-white font-medium">
                        +{item.regs}
                      </span>
                    ) : item.visits > 0 ? (
                      item.visits
                    ) : (
                      ''
                    )}
                  </div>
                  <div className="w-full max-w-[26px] flex-1 flex items-end">
                    <div
                      style={{ height: `${heightPct}%` }}
                      className={`w-full rounded-t-md transition-all duration-200 ${
                        item.visits > 0
                          ? 'bg-[#428675]/85 group-hover:bg-[#428675]'
                          : 'bg-black/[0.06]'
                      }`}
                    />
                  </div>
                  <span className="mt-1.5 text-[10px] text-[#8E8E93] tabular-nums truncate max-w-full">
                    {trendRange === 30
                      ? Number(item.shortDate.slice(-2)) % 2 === 1
                        ? item.shortDate
                        : ''
                      : item.shortDate}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* 下半区：左用户偏好分布 + 右热门充电桩排行 */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <section className="lg:col-span-5 p-4 sm:p-5 rounded-xl border border-black/[0.08] bg-white space-y-4">
          <div>
            <h2 className="text-[15px] font-semibold text-[#161617]">注册用户个性化偏好分布</h2>
            <p className="text-xs text-[#8E8E93]">统计云端账户持久化的三大默认入口与排序配置</p>
          </div>

          <div className="space-y-4 pt-1">
            {renderDistRow('起始页默认', [
              { name: '列表', count: data.preferenceStats.defaultPage.home, color: '#428675' },
              { name: '地图', count: data.preferenceStats.defaultPage.map, color: '#007AFF' },
            ])}
            {renderDistRow('排序默认', [
              { name: '距离', count: data.preferenceStats.defaultSort.distance, color: '#428675' },
              {
                name: '字母',
                count: data.preferenceStats.defaultSort.alphabetical,
                color: '#8E8E93',
              },
              {
                name: '频率',
                count: data.preferenceStats.defaultSort.frequency,
                color: '#007AFF',
              },
            ])}
            {renderDistRow('校区默认', [
              {
                name: '按距离',
                count: data.preferenceStats.defaultCampus.distance,
                color: '#428675',
              },
              { name: '南湖', count: data.preferenceStats.defaultCampus.nh, color: '#161617' },
              { name: '文昌', count: data.preferenceStats.defaultCampus.wc, color: '#007AFF' },
            ])}
          </div>
        </section>

        <section className="lg:col-span-7 p-4 sm:p-5 rounded-xl border border-black/[0.08] bg-white">
          <div className="mb-3">
            <h2 className="text-[15px] font-semibold text-[#161617]">热门充电桩互动排行 Top 12</h2>
            <p className="text-xs text-[#8E8E93]">综合小程序扫码跳转、被置顶人数与累计高频查询排序</p>
          </div>

          {data.hotPiles.length === 0 ? (
            <div className="py-8 text-center text-xs text-[#8E8E93]">
              暂未积累足够的置顶或跳转互动排行数据
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs tabular-nums">
                <thead>
                  <tr className="border-b border-black/[0.07] text-[#8E8E93]">
                    <th className="py-2 pr-2 font-medium">#</th>
                    <th className="py-2 pr-3 font-medium">充电桩名称</th>
                    <th className="py-2 pr-3 font-medium">校区</th>
                    <th className="py-2 pr-3 font-medium text-right">小程序跳转</th>
                    <th className="py-2 pr-3 font-medium text-right">置顶用户</th>
                    <th className="py-2 font-medium text-right">累计查询</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-black/[0.05]">
                  {data.hotPiles.map((pile, idx) => (
                    <tr key={pile.suid} className="hover:bg-black/[0.015]">
                      <td className="py-2 pr-2 text-[#8E8E93]">{idx + 1}</td>
                      <td className="py-2 pr-3 font-medium text-[#161617]">{pile.name}</td>
                      <td className="py-2 pr-3 text-[#6E6E73]">
                        {pile.campusCode === 'wc' ? '文昌' : '南湖'}
                      </td>
                      <td className="py-2 pr-3 text-right font-medium text-[#428675]">
                        {pile.miniprogramJumps}
                      </td>
                      <td className="py-2 pr-3 text-right text-[#161617]">{pile.pinCount}</td>
                      <td className="py-2 text-right text-[#6E6E73]">
                        {pile.hitCount} ({pile.activeUsers}人)
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
