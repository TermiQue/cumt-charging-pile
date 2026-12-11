import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  downloadAdminMlDatasetApi,
  fetchAdminMlSummaryApi,
  flushAdminMlQueuesApi,
} from '../adminApi';
import { AdminMlSummaryResponse } from '../adminTypes';

const EVENT_LABELS: Record<string, string> = {
  launch_miniprogram: '跳转微信/支付宝小程序 (5.0)',
  pin_pile: '置顶常用充电桩 (4.0)',
  expand: '展开单桩详情 (3.0)',
  refresh_focus: '聚焦态手动刷新 (2.0)',
  inspect_port: '点击/滑动探查单口 (1.5)',
  map_group: '地图点击组团 (1.5)',
  search_hit: '搜索精准命中 (1.0)',
  collapse_dwell: '收起详情停留时长 (0.5)',
  unpin_pile: '取消置顶 (-1.5)',
  switch_sort: '切换排序方式',
  switch_campus: '切换南湖/文昌校区',
  switch_page: '切换列表/地图模式',
};

export const MlDatasetTab: React.FC = () => {
  const [data, setData] = useState<AdminMlSummaryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [flushing, setFlushing] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [exportTable, setExportTable] = useState<
    'events' | 'sessions' | 'requests' | 'supply'
  >('events');
  const [exportFormat, setExportFormat] = useState<'csv' | 'ndjson'>('csv');
  const [exportDays, setExportDays] = useState<'all' | '30' | '7'>('all');

  const loadSummary = useCallback(async () => {
    setError(null);
    try {
      const res = await fetchAdminMlSummaryApi();
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载推荐数据集统计失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSummary();
  }, [loadSummary]);

  const handleFlushNow = async () => {
    if (flushing) return;
    setFlushing(true);
    setError(null);
    try {
      await flushAdminMlQueuesApi();
      await loadSummary();
      setNotice('已将内存微批缓冲全部刷写落盘至 MySQL');
      window.setTimeout(() => setNotice(null), 2400);
    } catch (err) {
      setError(err instanceof Error ? err.message : '刷写队列失败');
    } finally {
      setFlushing(false);
    }
  };

  const handleDownload = async () => {
    if (exporting) return;
    setExporting(true);
    setError(null);
    try {
      await downloadAdminMlDatasetApi({
        table: exportTable,
        format: exportFormat,
        days: exportDays,
      });
      setNotice('训练数据集文件已开始下载');
      window.setTimeout(() => setNotice(null), 2400);
    } catch (err) {
      setError(err instanceof Error ? err.message : '导出训练数据集失败');
    } finally {
      setExporting(false);
    }
  };

  const maxHourly = useMemo(() => {
    if (!data) return 1;
    return Math.max(1, ...data.hourlyDemand.map((h) => h.requests + h.events));
  }, [data]);

  if (loading && !data) {
    return <div className="p-8 text-center text-xs text-[#8E8E93]">加载推荐模型训练数据统计中...</div>;
  }

  if (!data) {
    return <div className="p-8 text-center text-xs text-[#AB372F]">{error || '暂无数据'}</div>;
  }

  return (
    <div className="space-y-5">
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

      {/* 4 张训练特征表规模卡片 */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5 tabular-nums">
        <div className="p-4 rounded-xl border border-black/[0.08] bg-white">
          <div className="text-xs text-[#8E8E93]">1. 访问会话表 (ml_visit_sessions)</div>
          <div className="mt-1.5 text-2xl font-semibold text-[#161617]">
            {data.counts.visitSessions.toLocaleString()}
          </div>
          <div className="mt-1 text-[11px] text-[#6E6E73]">
            定位授权率 {data.envBreakdown.geoRatePct}%
          </div>
        </div>

        <div className="p-4 rounded-xl border border-black/[0.08] bg-white">
          <div className="text-xs text-[#8E8E93]">2. 请求轨迹表 (ml_request_traces)</div>
          <div className="mt-1.5 text-2xl font-semibold text-[#161617]">
            {data.counts.requestTraces.toLocaleString()}
          </div>
          <div className="mt-1 text-[11px] text-[#6E6E73]">
            待落盘队列 {data.pending.pendingRequests} 条
          </div>
        </div>

        <div className="p-4 rounded-xl border border-black/[0.08] bg-white">
          <div className="text-xs text-[#8E8E93]">3. 交互行为样本 (ml_behavior_events)</div>
          <div className="mt-1.5 text-2xl font-semibold text-[#428675]">
            {data.counts.behaviorEvents.toLocaleString()}
          </div>
          <div className="mt-1 text-[11px] text-[#6E6E73]">
            含小程序强正样本 {data.counts.miniprogramLaunches.toLocaleString()} 条
          </div>
        </div>

        <div className="p-4 rounded-xl border border-black/[0.08] bg-white">
          <div className="text-xs text-[#8E8E93]">4. 供需态势快照 (ml_pile_supply_snapshots)</div>
          <div className="mt-1.5 text-2xl font-semibold text-[#161617]">
            {data.counts.supplySnapshots.toLocaleString()}
          </div>
          <div className="mt-1 text-[11px] text-[#6E6E73]">
            待落盘队列 {data.pending.pendingSupply} 条
          </div>
        </div>
      </div>

      {/* 一键流式导出面板 */}
      <section className="p-4 sm:p-5 rounded-xl border border-black/[0.08] bg-white flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h2 className="text-[15px] font-semibold text-[#161617]">训练数据集流式导出</h2>
          <p className="text-xs text-[#8E8E93]">
            采用主键游标分块流式下载（单次支持至 20 万行且不占服务器内存），导出前自动刷写内存队列
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <select
            value={exportTable}
            onChange={(e) =>
              setExportTable(
                e.target.value as 'events' | 'sessions' | 'requests' | 'supply'
              )
            }
            className="h-9 px-3 rounded-lg border border-black/12 bg-white focus:outline-none"
          >
            <option value="events">交互行为样本表 (ml_behavior_events)</option>
            <option value="sessions">访问会话特征表 (ml_visit_sessions)</option>
            <option value="requests">全量请求轨迹表 (ml_request_traces)</option>
            <option value="supply">充电桩供需快照表 (ml_pile_supply_snapshots)</option>
          </select>

          <select
            value={exportFormat}
            onChange={(e) => setExportFormat(e.target.value as 'csv' | 'ndjson')}
            className="h-9 px-3 rounded-lg border border-black/12 bg-white focus:outline-none"
          >
            <option value="csv">CSV 格式（含 UTF-8 BOM）</option>
            <option value="ndjson">NDJSON 格式（含完整候选集 JSON）</option>
          </select>

          <select
            value={exportDays}
            onChange={(e) => setExportDays(e.target.value as 'all' | '30' | '7')}
            className="h-9 px-3 rounded-lg border border-black/12 bg-white focus:outline-none"
          >
            <option value="all">全部时间</option>
            <option value="30">近 30 天</option>
            <option value="7">近 7 天</option>
          </select>

          <button
            type="button"
            disabled={exporting}
            onClick={() => void handleDownload()}
            className="px-4 h-9 rounded-lg bg-[#428675] hover:bg-[#387364] disabled:opacity-55 text-white font-medium transition-colors"
          >
            {exporting ? '正在导出...' : '导出下载'}
          </button>

          <button
            type="button"
            disabled={flushing}
            onClick={() => void handleFlushNow()}
            className="px-3 h-9 rounded-lg border border-black/12 hover:border-black/25 text-[#161617] transition-colors"
          >
            {flushing ? '刷写中...' : '刷写落盘'}
          </button>
        </div>
      </section>

      {/* 24 小时查桩需求时段分布 */}
      <section className="p-4 sm:p-5 rounded-xl border border-black/[0.08] bg-white">
        <div className="mb-3">
          <h2 className="text-[15px] font-semibold text-[#161617]">24 小时校园查桩活跃时段分布（北京时间）</h2>
          <p className="text-xs text-[#8E8E93]">直观反映早八、午休、晚课前后的用电高峰检索规律</p>
        </div>
        <div className="overflow-x-auto">
          <div className="min-w-[520px] h-36 flex items-end gap-1.5 pt-4">
            {data.hourlyDemand.map((item) => {
              const sum = item.requests + item.events;
              const pct = sum > 0 ? Math.max(6, Math.round((sum / maxHourly) * 100)) : 2;
              return (
                <div
                  key={item.hour}
                  title={`${String(item.hour).padStart(2, '0')}:00 - 请求 ${item.requests} / 交互事件 ${item.events}`}
                  className="flex-1 h-full flex flex-col items-center justify-end group"
                >
                  <div className="w-full max-w-[20px] flex-1 flex items-end">
                    <div
                      style={{ height: `${pct}%` }}
                      className={`w-full rounded-t ${
                        sum > 0
                          ? 'bg-[#428675]/80 group-hover:bg-[#428675]'
                          : 'bg-black/[0.06]'
                      }`}
                    />
                  </div>
                  <span className="mt-1 text-[10px] text-[#8E8E93] tabular-nums">
                    {String(item.hour).padStart(2, '0')}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* 事件类型分布 + 终端环境 */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <section className="lg:col-span-7 p-4 sm:p-5 rounded-xl border border-black/[0.08] bg-white">
          <h2 className="text-[15px] font-semibold text-[#161617] mb-3">行为标签与平均停留时长分布</h2>
          {data.eventBreakdown.length === 0 ? (
            <div className="py-6 text-center text-xs text-[#8E8E93]">暂无采集到的行为样本</div>
          ) : (
            <table className="w-full text-left text-xs tabular-nums">
              <thead>
                <tr className="border-b border-black/[0.07] text-[#8E8E93]">
                  <th className="py-2 pr-3 font-medium">事件类型</th>
                  <th className="py-2 pr-3 font-medium text-right">奖励权重</th>
                  <th className="py-2 pr-3 font-medium text-right">样本条数</th>
                  <th className="py-2 font-medium text-right">平均停留</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-black/[0.05]">
                {data.eventBreakdown.map((ev) => (
                  <tr key={ev.eventType}>
                    <td className="py-2 pr-3">
                      <span className="font-medium text-[#161617]">
                        {EVENT_LABELS[ev.eventType] || ev.eventType}
                      </span>
                      <span className="ml-1.5 font-mono text-[11px] text-[#8E8E93]">
                        ({ev.eventType})
                      </span>
                    </td>
                    <td className="py-2 pr-3 text-right text-[#6E6E73]">{ev.weight}</td>
                    <td className="py-2 pr-3 text-right font-semibold text-[#161617]">
                      {ev.count.toLocaleString()}
                    </td>
                    <td className="py-2 text-right text-[#6E6E73]">
                      {ev.avgDwellMs !== null ? `${(ev.avgDwellMs / 1000).toFixed(1)}s` : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>

        <section className="lg:col-span-5 p-4 sm:p-5 rounded-xl border border-black/[0.08] bg-white space-y-4">
          <h2 className="text-[15px] font-semibold text-[#161617]">访问容器与操作系统画像</h2>
          <div>
            <div className="text-xs text-[#8E8E93] mb-1.5">宿主环境 (container_env)</div>
            <div className="flex flex-wrap gap-2 text-xs tabular-nums">
              {data.envBreakdown.clientEnv.map((item) => (
                <span
                  key={item.label}
                  className="px-2.5 py-1 rounded-md bg-black/[0.04] text-[#161617]"
                >
                  {item.label}: <strong>{item.count}</strong>
                </span>
              ))}
            </div>
          </div>
          <div>
            <div className="text-xs text-[#8E8E93] mb-1.5">操作系统 (os_family)</div>
            <div className="flex flex-wrap gap-2 text-xs tabular-nums">
              {data.envBreakdown.osFamily.map((item) => (
                <span
                  key={item.label}
                  className="px-2.5 py-1 rounded-md bg-black/[0.04] text-[#161617]"
                >
                  {item.label}: <strong>{item.count}</strong>
                </span>
              ))}
            </div>
          </div>
        </section>
      </div>

      {/* 最新 25 条实时行为样本流预览 */}
      <section className="rounded-xl border border-black/[0.08] bg-white overflow-hidden">
        <div className="px-4 py-3 border-b border-black/[0.06] flex items-center justify-between">
          <h2 className="text-[14px] font-semibold text-[#161617]">最近 25 条实时行为样本流</h2>
          <button
            type="button"
            onClick={() => void loadSummary()}
            className="text-xs text-[#428675] hover:underline"
          >
            刷新样本流
          </button>
        </div>
        {data.recentEvents.length === 0 ? (
          <div className="p-6 text-center text-xs text-[#8E8E93]">暂无行为事件样本</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs tabular-nums">
              <thead>
                <tr className="border-b border-black/[0.06] bg-black/[0.015] text-[#8E8E93]">
                  <th className="py-2 px-3 font-medium">时间</th>
                  <th className="py-2 px-3 font-medium">事件</th>
                  <th className="py-2 px-3 font-medium">目标充电桩</th>
                  <th className="py-2 px-3 font-medium">位次 / 距离</th>
                  <th className="py-2 px-3 font-medium">当时空口 (可/满/占)</th>
                  <th className="py-2 px-3 font-medium">附加特征</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-black/[0.05]">
                {data.recentEvents.map((ev) => (
                  <tr key={ev.id} className="hover:bg-black/[0.015]">
                    <td className="py-2 px-3 text-[#8E8E93]">{ev.createdAt.slice(5)}</td>
                    <td className="py-2 px-3">
                      <span
                        className={`font-medium ${
                          ev.eventType === 'launch_miniprogram'
                            ? 'text-[#428675]'
                            : 'text-[#161617]'
                        }`}
                      >
                        {ev.eventType}
                      </span>
                    </td>
                    <td className="py-2 px-3 text-[#161617]">
                      {ev.pileName || ev.targetSuid || '—'}
                    </td>
                    <td className="py-2 px-3 text-[#6E6E73]">
                      {ev.listRank !== null ? `#${ev.listRank + 1}` : '—'}
                      {ev.distanceM !== null ? ` · ${ev.distanceM}m` : ''}
                    </td>
                    <td className="py-2 px-3 text-[#6E6E73]">
                      {ev.availPorts !== null
                        ? `${ev.availPorts} / ${ev.almostFullPorts ?? 0} / ${ev.busyPorts ?? 0}`
                        : '—'}
                    </td>
                    <td className="py-2 px-3 text-[#6E6E73]">
                      {[
                        ev.channel ? `ch=${ev.channel}` : '',
                        ev.searchKeyword ? `kw=${ev.searchKeyword}` : '',
                        ev.dwellMs !== null ? `${(ev.dwellMs / 1000).toFixed(1)}s` : '',
                        ev.userId !== null ? `uid=${ev.userId}` : 'guest',
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};
