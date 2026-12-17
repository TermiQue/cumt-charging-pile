import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  fetchAdminLogsApi,
  fetchAdminSystemApi,
  updateAdminLogLevelApi,
} from '../adminApi';
import {
  AdminLogsResponse,
  AdminSystemSnapshot,
  LogLevelName,
} from '../adminTypes';
import { AlertBanner } from '../components/AlertBanner';
import { KpiCard } from '../components/KpiCard';

const LOG_LEVELS: ReadonlyArray<LogLevelName> = [
  'TRACE',
  'DEBUG',
  'INFO',
  'WARN',
  'ERROR',
  'FATAL',
];

const RUNTIME_LEVEL_CHOICES: ReadonlyArray<LogLevelName> = ['DEBUG', 'INFO', 'WARN', 'ERROR'];

function formatUptime(sec: number): string {
  const days = Math.floor(sec / 86400);
  const hours = Math.floor((sec % 86400) / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m ${sec % 60}s`;
}

function levelBadgeClass(level: LogLevelName): string {
  if (level === 'ERROR' || level === 'FATAL') {
    return 'bg-[#AB372F]/12 text-[#AB372F]';
  }
  if (level === 'WARN') {
    return 'bg-[#D97706]/15 text-[#B45309]';
  }
  if (level === 'DEBUG' || level === 'TRACE') {
    return 'bg-[#007AFF]/12 text-[#007AFF]';
  }
  return 'bg-[#428675]/12 text-[#428675]';
}

export const LogsSystemTab: React.FC = () => {
  const [system, setSystem] = useState<AdminSystemSnapshot | null>(null);
  const [logsData, setLogsData] = useState<AdminLogsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // 即时生效筛选条件
  const [stream, setStream] = useState<'app' | 'error'>('app');
  const [minLevel, setMinLevel] = useState<LogLevelName>('INFO');
  const [scope, setScope] = useState('');
  const [targetDate, setTargetDate] = useState('');
  const [limit, setLimit] = useState(80);
  const [autoRefresh, setAutoRefresh] = useState(false);

  // 文本输入筛选条件（350ms 防抖同步至 debouncedFilters，避免逐键触发网络风暴）
  const [reqIdInput, setReqIdInput] = useState('');
  const [userIdInput, setUserIdInput] = useState('');
  const [keywordInput, setKeywordInput] = useState('');
  const [debouncedText, setDebouncedText] = useState({ reqId: '', userId: '', keyword: '' });

  const reqSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedText({
        reqId: reqIdInput.trim(),
        userId: userIdInput.trim(),
        keyword: keywordInput.trim(),
      });
    }, 350);
    return () => window.clearTimeout(timer);
  }, [reqIdInput, userIdInput, keywordInput]);

  const loadAll = useCallback(
    async (overrideText?: { reqId: string; userId: string; keyword: string }) => {
      const seq = ++reqSeqRef.current;
      abortRef.current?.abort();
      const ac = new AbortController();
      abortRef.current = ac;

      const textFilters = overrideText ?? debouncedText;
      setError(null);
      try {
        const [sysRes, logRes] = await Promise.all([
          fetchAdminSystemApi(ac.signal),
          fetchAdminLogsApi(
            {
              stream,
              level: minLevel,
              scope: scope.trim() || undefined,
              reqId: textFilters.reqId || undefined,
              userId: textFilters.userId || undefined,
              q: textFilters.keyword || undefined,
              date: targetDate || undefined,
              limit,
            },
            ac.signal
          ),
        ]);
        if (seq !== reqSeqRef.current || ac.signal.aborted) return;
        setSystem(sysRes);
        setLogsData(logRes);
      } catch (err) {
        if (seq !== reqSeqRef.current || ac.signal.aborted) return;
        setError(err instanceof Error ? err.message : '加载系统监控与日志失败');
      } finally {
        if (seq === reqSeqRef.current && !ac.signal.aborted) {
          setLoading(false);
        }
      }
    },
    [stream, minLevel, scope, targetDate, limit, debouncedText]
  );

  useEffect(() => {
    void loadAll();
    return () => abortRef.current?.abort();
  }, [loadAll]);

  useEffect(() => {
    if (!autoRefresh) return;
    const timer = window.setInterval(() => {
      void loadAll();
    }, 5000);
    return () => window.clearInterval(timer);
  }, [autoRefresh, loadAll]);

  const handleImmediateSearch = () => {
    const next = {
      reqId: reqIdInput.trim(),
      userId: userIdInput.trim(),
      keyword: keywordInput.trim(),
    };
    setDebouncedText(next);
    void loadAll(next);
  };

  const handleSwitchRuntimeLevel = async (next: LogLevelName) => {
    setError(null);
    try {
      const res = await updateAdminLogLevelApi(next);
      setSystem((prev) => (prev ? { ...prev, runtimeLogLevel: res.currentLevel } : prev));
      void loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : '切换日志级别失败');
    }
  };

  // 预序列化 meta JSON，避免输入筛选词时反复 JSON.stringify 全部 400 条日志
  const formattedEntries = useMemo(() => {
    if (!logsData) return [];
    return logsData.entries.map((entry) => ({
      entry,
      timeText: entry.ts.replace('T', ' ').slice(0, 23),
      metaText: entry.meta ? JSON.stringify(entry.meta) : null,
    }));
  }, [logsData]);

  return (
    <div className="space-y-4">
      <AlertBanner tone="error" message={error} />

      {/* 系统运行监控指标卡片 */}
      {system && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5 tabular-nums">
          <KpiCard
            compact
            label="进程运行时长"
            value={formatUptime(system.uptimeSeconds)}
            subText={`PID ${system.pid} · ${system.nodeVersion} · ${system.storageMode}`}
          />
          <KpiCard
            compact
            label="Node 内存水位"
            value={
              <>
                {system.memory.rssMB} MB{' '}
                <span className="text-xs font-normal text-[#8E8E93]">RSS</span>
              </>
            }
            subText={`Heap ${system.memory.heapUsedMB} / ${system.memory.heapTotalMB} MB`}
          />
          <KpiCard
            compact
            label="上游并发缓冲引擎"
            value={`节省 ${system.upstream.bufferSavedPct}%`}
            valueColorClass="text-[#428675]"
            subText={`已缓冲 ${system.upstream.bufferedPiles} 台 · 并发 ${system.upstream.activeUpstream} · 异常 ${system.upstream.totalUpstreamErrors}`}
          />
          <div className="p-4 rounded-xl border border-black/[0.08] bg-white">
            <div className="text-xs text-[#8E8E93]">运行时日志输出级别（动态热切）</div>
            <div className="mt-2 flex flex-wrap items-center gap-1">
              {RUNTIME_LEVEL_CHOICES.map((lvl) => (
                <button
                  key={lvl}
                  type="button"
                  onClick={() => void handleSwitchRuntimeLevel(lvl)}
                  className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors ${
                    system.runtimeLogLevel === lvl
                      ? 'bg-[#161617] text-white'
                      : 'bg-black/[0.05] text-[#6E6E73] hover:text-[#161617]'
                  }`}
                >
                  {lvl}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* 结构化日志检索过滤器 */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          handleImmediateSearch();
        }}
        className="p-4 rounded-xl border border-black/[0.08] bg-white space-y-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h2 className="text-[15px] font-semibold text-[#161617]">结构化日志检索中心</h2>
            {logsData && (
              <span className="text-xs text-[#8E8E93] tabular-nums">
                匹配 {logsData.count} 条（源：{logsData.source}）
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setAutoRefresh((v) => !v)}
              className={`px-3 h-8 rounded-lg border text-xs font-medium transition-colors ${
                autoRefresh
                  ? 'border-[#428675] bg-[#428675]/10 text-[#428675]'
                  : 'border-black/10 text-[#6E6E73] hover:text-[#161617]'
              }`}
            >
              {autoRefresh ? '自动刷新中 (5s)' : '开启 5s 自动刷新'}
            </button>
            <button
              type="submit"
              className="px-3 h-8 rounded-lg bg-[#161617] text-white text-xs font-medium"
            >
              立即检索
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2.5 text-xs">
          <select
            value={stream}
            onChange={(e) => {
              const next = e.target.value as 'app' | 'error';
              setStream(next);
              if (next === 'error' && (minLevel === 'INFO' || minLevel === 'DEBUG')) {
                setMinLevel('WARN');
              }
            }}
            className="h-8 px-2.5 rounded-lg border border-black/12 bg-white focus:outline-none"
          >
            <option value="app">主运行流 (app)</option>
            <option value="error">警告错误流 (error)</option>
          </select>

          <select
            value={minLevel}
            onChange={(e) => setMinLevel(e.target.value as LogLevelName)}
            className="h-8 px-2.5 rounded-lg border border-black/12 bg-white focus:outline-none"
          >
            {LOG_LEVELS.map((l) => (
              <option key={l} value={l}>
                最低 {l}
              </option>
            ))}
          </select>

          <select
            value={scope}
            onChange={(e) => setScope(e.target.value)}
            className="h-8 px-2.5 rounded-lg border border-black/12 bg-white focus:outline-none"
          >
            <option value="">全部模块</option>
            <option value="AdminAPI,AdminAuth">Admin 后台</option>
            <option value="AuthAPI,MailService">用户认证与邮件</option>
            <option value="Powerliber">Powerliber 上游</option>
            <option value="HTTP">HTTP 访问</option>
            <option value="Monitor">Monitor 周期摘要</option>
            <option value="Database,PileRepo">数据库与桩库</option>
          </select>

          <input
            type="date"
            value={targetDate}
            onChange={(e) => setTargetDate(e.target.value)}
            className="h-8 px-2.5 rounded-lg border border-black/12 bg-white focus:outline-none tabular-nums"
          />

          <input
            type="text"
            value={reqIdInput}
            onChange={(e) => setReqIdInput(e.target.value)}
            placeholder="请求追踪 reqId"
            className="h-8 px-2.5 rounded-lg border border-black/12 bg-white focus:outline-none font-mono"
          />

          <input
            type="text"
            value={userIdInput}
            onChange={(e) => setUserIdInput(e.target.value.replace(/\D/g, ''))}
            placeholder="用户 ID"
            className="h-8 px-2.5 rounded-lg border border-black/12 bg-white focus:outline-none tabular-nums"
          />

          <input
            type="search"
            value={keywordInput}
            onChange={(e) => setKeywordInput(e.target.value)}
            placeholder="关键词模糊搜索..."
            className="col-span-2 sm:col-span-1 h-8 px-2.5 rounded-lg border border-black/12 bg-white focus:outline-none"
          />
        </div>

        {/* 日志文件体积摘要 */}
        {logsData && logsData.files.length > 0 && (
          <div className="pt-1 flex flex-wrap items-center gap-2 text-[11px] text-[#8E8E93] tabular-nums">
            <span>磁盘日志归档：</span>
            {logsData.files.slice(0, 6).map((f) => (
              <span
                key={f.name}
                className="px-2 py-0.5 rounded bg-black/[0.035] text-[#6E6E73] font-mono"
              >
                {f.name} ({(f.sizeBytes / 1024).toFixed(1)} KB)
              </span>
            ))}
            <select
              value={limit}
              onChange={(e) => setLimit(Number(e.target.value))}
              className="ml-auto px-2 py-0.5 rounded border border-black/10 bg-white text-[11px] text-[#161617]"
            >
              <option value={80}>展示 80 条</option>
              <option value={200}>展示 200 条</option>
              <option value={400}>展示 400 条</option>
            </select>
          </div>
        )}
      </form>

      {/* 日志条目列表 */}
      <div className="rounded-xl border border-black/[0.08] bg-white overflow-hidden">
        {loading && !logsData ? (
          <div className="p-8 text-center text-xs text-[#8E8E93]">检索日志中...</div>
        ) : formattedEntries.length === 0 ? (
          <div className="p-8 text-center text-xs text-[#8E8E93]">
            当前筛选条件下暂无匹配日志
          </div>
        ) : (
          <div className="max-h-[580px] overflow-y-auto divide-y divide-black/[0.05] font-mono text-[11.5px]">
            {formattedEntries.map(({ entry, timeText, metaText }, idx) => (
              <div key={`${entry.ts}-${idx}`} className="px-3.5 py-2.5 hover:bg-black/[0.015]">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[#8E8E93] tabular-nums">{timeText}</span>
                  <span
                    className={`px-1.5 py-0.5 rounded text-[10.5px] font-semibold ${levelBadgeClass(
                      entry.level
                    )}`}
                  >
                    {entry.level}
                  </span>
                  <span className="px-1.5 py-0.5 rounded bg-black/[0.045] text-[#161617] font-medium">
                    {entry.scope}
                  </span>
                  <span className="font-sans text-xs text-[#161617] break-all">{entry.msg}</span>
                  {entry.reqId && (
                    <button
                      type="button"
                      onClick={() => {
                        const id = entry.reqId || '';
                        setReqIdInput(id);
                        setDebouncedText((prev) => ({ ...prev, reqId: id }));
                      }}
                      title="点击按此 reqId 串联追踪"
                      className="ml-auto text-[10.5px] text-[#428675] hover:underline"
                    >
                      req={entry.reqId}
                    </button>
                  )}
                </div>
                {(metaText || entry.userId !== undefined || entry.ip) && (
                  <div className="mt-1 text-[11px] text-[#6E6E73] break-all">
                    {entry.userId !== undefined && (
                      <span className="mr-3">userId={entry.userId}</span>
                    )}
                    {entry.ip && <span className="mr-3">ip={entry.ip}</span>}
                    {metaText && <span>{metaText}</span>}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
