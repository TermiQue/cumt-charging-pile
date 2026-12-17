import React, { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { BrandLogoIcon } from '../components/ui/Icons';
import {
  fetchAdminMeApi,
  getStoredAdminToken,
  setOnAdminUnauthorized,
  setStoredAdminToken,
} from './adminApi';
import { AdminProfile } from './adminTypes';
import { AdminLoginView } from './components/AdminLoginView';
import { CredentialsModal } from './components/CredentialsModal';

const LazyOverviewTab = React.lazy(() =>
  import('./tabs/OverviewTab').then((m) => ({ default: m.OverviewTab }))
);
const LazyPilesTab = React.lazy(() =>
  import('./tabs/PilesTab').then((m) => ({ default: m.PilesTab }))
);
const LazyUsersTab = React.lazy(() =>
  import('./tabs/UsersTab').then((m) => ({ default: m.UsersTab }))
);
const LazyLogsSystemTab = React.lazy(() =>
  import('./tabs/LogsSystemTab').then((m) => ({ default: m.LogsSystemTab }))
);
const LazyMlDatasetTab = React.lazy(() =>
  import('./tabs/MlDatasetTab').then((m) => ({ default: m.MlDatasetTab }))
);
const LazyDatabaseTab = React.lazy(() =>
  import('./tabs/DatabaseTab').then((m) => ({ default: m.DatabaseTab }))
);
const LazyHelpEditorTab = React.lazy(() =>
  import('./tabs/HelpEditorTab').then((m) => ({ default: m.HelpEditorTab }))
);

type AdminTabKey = 'overview' | 'piles' | 'users' | 'logs' | 'ml' | 'database' | 'help';

const ADMIN_TABS: ReadonlyArray<{ key: AdminTabKey; label: string }> = [
  { key: 'overview', label: '数据看板' },
  { key: 'piles', label: '设备巡检' },
  { key: 'users', label: '用户管理' },
  { key: 'logs', label: '日志监控' },
  { key: 'ml', label: '推荐数据' },
  { key: 'database', label: '数据库' },
  { key: 'help', label: '帮助文档' },
];

const VALID_TAB_KEYS = new Set<string>(ADMIN_TABS.map((t) => t.key));

function readInitialTabFromHash(): AdminTabKey {
  if (typeof window === 'undefined') return 'overview';
  const raw = window.location.hash.replace(/^#/, '').trim();
  return VALID_TAB_KEYS.has(raw) ? (raw as AdminTabKey) : 'overview';
}

export const AdminApp: React.FC = () => {
  const [checkingSession, setCheckingSession] = useState(true);
  const [adminUser, setAdminUser] = useState<AdminProfile | null>(null);
  const [activeTab, setActiveTab] = useState<AdminTabKey>(readInitialTabFromHash);
  const [credModalOpen, setCredModalOpen] = useState(false);

  const helpDirtyRef = useRef(false);

  const handleHelpDirtyChange = useCallback((dirty: boolean) => {
    helpDirtyRef.current = dirty;
  }, []);

  useEffect(() => {
    setOnAdminUnauthorized(() => {
      setStoredAdminToken(null);
      setAdminUser(null);
    });
    return () => setOnAdminUnauthorized(null);
  }, []);

  useEffect(() => {
    const token = getStoredAdminToken();
    if (!token) {
      setCheckingSession(false);
      return;
    }

    void fetchAdminMeApi()
      .then((res) => {
        setAdminUser(res.admin);
      })
      .catch(() => {
        setStoredAdminToken(null);
        setAdminUser(null);
      })
      .finally(() => {
        setCheckingSession(false);
      });
  }, []);

  // URL hash 双向同步（支持刷新保持所在 Tab 与浏览器前进/后退）
  useEffect(() => {
    const onHashChange = () => {
      const next = readInitialTabFromHash();
      setActiveTab((prev) => {
        if (prev === 'help' && next !== 'help' && helpDirtyRef.current) {
          if (!window.confirm('帮助文档有未保存的修改，确定放弃并离开吗？')) {
            window.history.replaceState(null, '', `#${prev}`);
            return prev;
          }
          helpDirtyRef.current = false;
        }
        return next;
      });
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (helpDirtyRef.current) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, []);

  const handleSwitchTab = useCallback(
    (next: AdminTabKey) => {
      if (next === activeTab) return;
      if (activeTab === 'help' && helpDirtyRef.current) {
        if (!window.confirm('帮助文档有未保存的修改，确定放弃并切换页面吗？')) {
          return;
        }
        helpDirtyRef.current = false;
      }
      setActiveTab(next);
      if (typeof window !== 'undefined' && window.location.hash !== `#${next}`) {
        window.history.replaceState(null, '', `#${next}`);
      }
    },
    [activeTab]
  );

  const handleLogout = useCallback(() => {
    if (activeTab === 'help' && helpDirtyRef.current) {
      if (!window.confirm('帮助文档有未保存的修改，确定退出登录吗？')) {
        return;
      }
      helpDirtyRef.current = false;
    }
    setStoredAdminToken(null);
    setAdminUser(null);
    setCredModalOpen(false);
  }, [activeTab]);

  if (checkingSession) {
    return (
      <div className="min-h-dvh bg-white flex items-center justify-center text-xs text-[#8E8E93]">
        验证管理员会话中...
      </div>
    );
  }

  if (!adminUser) {
    return <AdminLoginView onSuccess={setAdminUser} />;
  }

  return (
    <div className="min-h-dvh bg-white text-[#161617] flex flex-col">
      {/* 顶部深空黑导航栏 + 移动端横向可滑菜单 */}
      <header className="sticky top-0 z-40 bg-[#161617] text-white select-none">
        <div className="w-full max-w-[1320px] mx-auto px-4 lg:px-8 h-12 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 shrink-0">
            <BrandLogoIcon size={20} gradientId="adminHeaderBrand" className="shrink-0" />
            <span className="text-[15px] font-medium tracking-tight">拉煤车主 Tool</span>
            <span className="px-1.5 py-0.5 rounded bg-[#428675] text-[10.5px] font-semibold tracking-wider text-white">
              ADMIN
            </span>
          </div>

          <nav className="hidden md:flex items-center gap-1">
            {ADMIN_TABS.map((tab) => (
              <button
                key={tab.key}
                type="button"
                onClick={() => handleSwitchTab(tab.key)}
                className={`px-3 h-8 rounded-lg text-[13px] font-medium transition-colors ${
                  activeTab === tab.key
                    ? 'bg-white/[0.14] text-white'
                    : 'text-white/65 hover:text-white hover:bg-white/[0.06]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </nav>

          <div className="flex items-center gap-2.5 shrink-0 text-xs">
            <button
              type="button"
              onClick={() => setCredModalOpen(true)}
              className="px-2.5 h-7 rounded-md bg-white/10 hover:bg-white/20 text-white/90 transition-colors"
            >
              {adminUser.username} · 改密
            </button>
            <button
              type="button"
              onClick={handleLogout}
              className="px-2.5 h-7 rounded-md text-white/65 hover:text-white transition-colors"
            >
              退出
            </button>
          </div>
        </div>

        {/* 手机应急访问横向导航栏 */}
        <nav className="md:hidden px-4 pb-2 flex items-center gap-1.5 overflow-x-auto border-t border-white/10 pt-2">
          {ADMIN_TABS.map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => handleSwitchTab(tab.key)}
              className={`px-3 py-1 rounded-md text-xs font-medium whitespace-nowrap transition-colors ${
                activeTab === tab.key
                  ? 'bg-[#428675] text-white'
                  : 'bg-white/[0.07] text-white/70'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </nav>
      </header>

      {/* 主内容容器（按 Tab 路由懒加载） */}
      <main className="w-full max-w-[1320px] mx-auto px-4 lg:px-8 pt-5 pb-12 flex-1">
        <Suspense
          fallback={
            <div className="py-14 text-center text-xs text-[#8E8E93] animate-pulse">
              加载模块中...
            </div>
          }
        >
          {activeTab === 'overview' && <LazyOverviewTab />}
          {activeTab === 'piles' && <LazyPilesTab />}
          {activeTab === 'users' && <LazyUsersTab />}
          {activeTab === 'logs' && <LazyLogsSystemTab />}
          {activeTab === 'ml' && <LazyMlDatasetTab />}
          {activeTab === 'database' && <LazyDatabaseTab />}
          {activeTab === 'help' && (
            <LazyHelpEditorTab onDirtyChange={handleHelpDirtyChange} />
          )}
        </Suspense>
      </main>

      <footer className="w-full max-w-[1320px] mx-auto px-4 lg:px-8 pb-6 pt-4 text-center text-xs text-[#8E8E93]">
        <div className="pile-divider mb-4" />
        由 TermiQue 开发 · 管理控制台
      </footer>

      <CredentialsModal
        open={credModalOpen}
        currentUsername={adminUser.username}
        onClose={() => setCredModalOpen(false)}
        onUpdated={setAdminUser}
      />
    </div>
  );
};
