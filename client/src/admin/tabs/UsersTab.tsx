import React, { useCallback, useEffect, useRef, useState } from 'react';
import { fetchAdminUsersApi, updateAdminUserStatusApi } from '../adminApi';
import { AdminUserItem } from '../adminTypes';
import { AlertBanner } from '../components/AlertBanner';
import { SegmentedControl, SegmentOption } from '../components/SegmentedControl';

const PAGE_SIZE = 20;

const PAGE_LABELS: Record<string, string> = {
  home: '列表',
  map: '地图',
};

const SORT_LABELS: Record<string, string> = {
  distance: '距离',
  alphabetical: '字母',
  frequency: '频率',
};

const CAMPUS_LABELS: Record<string, string> = {
  distance: '按距离',
  nh: '南湖',
  wc: '文昌',
};

const STATUS_OPTIONS: ReadonlyArray<SegmentOption<'all' | '1' | '0'>> = [
  { key: 'all', label: '全部用户' },
  { key: '1', label: '正常状态' },
  { key: '0', label: '已禁用' },
];

export const UsersTab: React.FC = () => {
  const [items, setItems] = useState<AdminUserItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [statusFilter, setStatusFilter] = useState<'all' | '1' | '0'>('all');
  const [queryInput, setQueryInput] = useState('');
  const [appliedQuery, setAppliedQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reqSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  const loadUsers = useCallback(async () => {
    const seq = ++reqSeqRef.current;
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;

    setLoading(true);
    setError(null);
    try {
      const res = await fetchAdminUsersApi(
        {
          q: appliedQuery,
          status: statusFilter,
          page,
          pageSize: PAGE_SIZE,
        },
        ac.signal
      );
      if (seq !== reqSeqRef.current || ac.signal.aborted) return;
      setItems(res.items);
      setTotal(res.total);
    } catch (err) {
      if (seq !== reqSeqRef.current || ac.signal.aborted) return;
      setError(err instanceof Error ? err.message : '加载注册用户失败');
    } finally {
      if (seq === reqSeqRef.current && !ac.signal.aborted) {
        setLoading(false);
      }
    }
  }, [appliedQuery, statusFilter, page]);

  useEffect(() => {
    void loadUsers();
    return () => abortRef.current?.abort();
  }, [loadUsers]);

  const handleToggleUserStatus = async (user: AdminUserItem) => {
    if (busyId !== null) return;
    const nextStatus: 0 | 1 = user.status === 1 ? 0 : 1;
    setBusyId(user.id);
    setError(null);
    try {
      await updateAdminUserStatusApi(user.id, nextStatus);
      setItems((prev) =>
        prev.map((u) => (u.id === user.id ? { ...u, status: nextStatus } : u))
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : '修改账号状态失败');
    } finally {
      setBusyId(null);
    }
  };

  const handleStatusFilterChange = useCallback((next: 'all' | '1' | '0') => {
    setStatusFilter(next);
    setPage(1);
  }, []);

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="space-y-4">
      <div className="p-4 rounded-xl border border-black/[0.08] bg-white flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-[15px] font-semibold text-[#161617]">
            注册用户管理（共 {total} 位）
          </h2>
          <p className="text-xs text-[#8E8E93]">
            查看注册账号个性化配置与活跃情况；禁用账号将即时吊销其当前会话缓冲
          </p>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            setPage(1);
            setAppliedQuery(queryInput.trim());
          }}
          className="flex items-center gap-2"
        >
          <input
            type="search"
            value={queryInput}
            onChange={(e) => setQueryInput(e.target.value)}
            placeholder="按邮箱或用户 ID 搜索..."
            className="w-full sm:w-56 h-8 px-3 rounded-lg border border-black/10 focus:border-[#161617]/40 focus:outline-none text-xs bg-white"
          />
          <button
            type="submit"
            className="px-3 h-8 rounded-lg bg-[#161617] text-white text-xs font-medium shrink-0"
          >
            查询
          </button>
        </form>
      </div>

      <AlertBanner tone="error" message={error} />

      <div className="flex items-center justify-between gap-2">
        <SegmentedControl
          options={STATUS_OPTIONS}
          value={statusFilter}
          onChange={handleStatusFilterChange}
        />

        <button
          type="button"
          onClick={() => void loadUsers()}
          className="px-3 h-8 rounded-lg border border-black/10 hover:border-black/25 text-xs text-[#161617]"
        >
          刷新列表
        </button>
      </div>

      <div className="rounded-xl border border-black/[0.08] bg-white overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-xs text-[#8E8E93]">加载注册用户列表中...</div>
        ) : items.length === 0 ? (
          <div className="p-8 text-center text-xs text-[#8E8E93]">暂无匹配的注册用户</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs tabular-nums">
              <thead>
                <tr className="border-b border-black/[0.07] bg-black/[0.015] text-[#8E8E93]">
                  <th className="py-2.5 px-3 font-medium">ID</th>
                  <th className="py-2.5 px-3 font-medium">邮箱账户</th>
                  <th className="py-2.5 px-3 font-medium">个性化默认 (页 / 序 / 校)</th>
                  <th className="py-2.5 px-3 font-medium text-right">置顶数</th>
                  <th className="py-2.5 px-3 font-medium text-right">常查桩 / 累计交互</th>
                  <th className="py-2.5 px-3 font-medium">注册时间 / 最近活跃</th>
                  <th className="py-2.5 px-3 font-medium text-center">状态</th>
                  <th className="py-2.5 px-3 font-medium text-right">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-black/[0.05]">
                {items.map((u) => (
                  <tr
                    key={u.id}
                    className={`hover:bg-black/[0.015] ${
                      u.status === 0 ? 'opacity-60 bg-black/[0.01]' : ''
                    }`}
                  >
                    <td className="py-2.5 px-3 text-[#8E8E93]">#{u.id}</td>
                    <td className="py-2.5 px-3 font-medium text-[#161617]">{u.email}</td>
                    <td className="py-2.5 px-3 text-[#6E6E73]">
                      {PAGE_LABELS[u.defaultPage] || u.defaultPage} ·{' '}
                      {SORT_LABELS[u.defaultSort] || u.defaultSort} ·{' '}
                      {CAMPUS_LABELS[u.defaultCampus] || u.defaultCampus}
                    </td>
                    <td className="py-2.5 px-3 text-right text-[#161617]">{u.pinCount}</td>
                    <td className="py-2.5 px-3 text-right text-[#6E6E73]">
                      {u.interactedPiles} 台 / {u.totalHits} 次
                    </td>
                    <td className="py-2.5 px-3 text-[11px] text-[#6E6E73]">
                      <div>注册 {u.createdAt}</div>
                      <div className="text-[#8E8E93]">
                        活跃 {u.lastActiveAt || '尚无交互记录'}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 text-center">
                      <span
                        className={`px-2 py-0.5 rounded text-[11px] font-medium ${
                          u.status === 1
                            ? 'bg-[#428675]/12 text-[#428675]'
                            : 'bg-[#AB372F]/12 text-[#AB372F]'
                        }`}
                      >
                        {u.status === 1 ? '正常' : '已禁用'}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-right">
                      <button
                        type="button"
                        disabled={busyId === u.id}
                        onClick={() => void handleToggleUserStatus(u)}
                        className={`px-2.5 py-1 rounded-md border text-[11.5px] font-medium transition-colors disabled:opacity-45 ${
                          u.status === 1
                            ? 'border-[#AB372F]/30 text-[#AB372F] hover:bg-[#AB372F]/[0.06]'
                            : 'border-[#428675]/35 text-[#428675] hover:bg-[#428675]/[0.08]'
                        }`}
                      >
                        {u.status === 1 ? '禁用' : '恢复'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {totalPages > 1 && (
          <div className="px-4 py-2.5 border-t border-black/[0.06] flex items-center justify-between text-xs text-[#6E6E73] tabular-nums">
            <span>
              第 {page} / {totalPages} 页（共 {total} 条）
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="px-2.5 py-1 rounded border border-black/10 disabled:opacity-40"
              >
                上一页
              </button>
              <button
                type="button"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="px-2.5 py-1 rounded border border-black/10 disabled:opacity-40"
              >
                下一页
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
