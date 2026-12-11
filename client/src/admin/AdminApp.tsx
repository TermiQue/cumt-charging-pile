import React, { useEffect, useState } from 'react';
import {
  adminLoginApi,
  fetchAdminMeApi,
  getStoredAdminToken,
  setOnAdminUnauthorized,
  setStoredAdminToken,
  updateAdminCredentialsApi,
} from './adminApi';
import { AdminProfile } from './adminTypes';
import { DatabaseTab } from './tabs/DatabaseTab';
import { HelpEditorTab } from './tabs/HelpEditorTab';
import { LogsSystemTab } from './tabs/LogsSystemTab';
import { MlDatasetTab } from './tabs/MlDatasetTab';
import { OverviewTab } from './tabs/OverviewTab';
import { PilesTab } from './tabs/PilesTab';
import { UsersTab } from './tabs/UsersTab';

type AdminTabKey = 'overview' | 'piles' | 'users' | 'logs' | 'ml' | 'database' | 'help';

const ADMIN_TABS: Array<{ key: AdminTabKey; label: string }> = [
  { key: 'overview', label: '数据看板' },
  { key: 'piles', label: '设备巡检' },
  { key: 'users', label: '用户管理' },
  { key: 'logs', label: '日志监控' },
  { key: 'ml', label: '推荐数据' },
  { key: 'database', label: '数据库' },
  { key: 'help', label: '帮助文档' },
];

const BrandLogoIcon: React.FC = () => (
  <svg width="20" height="20" viewBox="64 64 384 384" aria-hidden="true" className="shrink-0">
    <rect x="76" y="100" width="218" height="312" rx="50" fill="#FFFFFF" />
    <path
      d="M 196 130 L 154 183 H 184 L 174 226 L 216 173 H 186 Z"
      fill="#428675"
      stroke="#428675"
      strokeWidth="7"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <rect x="122.5" y="276" width="27" height="96" rx="13.5" fill="#428675" />
    <rect x="171.5" y="276" width="27" height="96" rx="13.5" fill="#007AFF" />
    <rect x="220.5" y="276" width="27" height="96" rx="13.5" fill="#AB372F" />
    <path
      d="M 286 290 H 303 A 37 37 0 0 1 340 327 V 342 A 35 35 0 0 0 410 342 V 206"
      fill="none"
      stroke="#FFFFFF"
      strokeWidth="24"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <path
      d="M 392 160 H 428 A 10 10 0 0 1 438 170 V 186 A 28 28 0 0 1 382 186 V 170 A 10 10 0 0 1 392 160 Z"
      fill="#FFFFFF"
    />
  </svg>
);

export const AdminApp: React.FC = () => {
  const [checkingSession, setCheckingSession] = useState(true);
  const [adminUser, setAdminUser] = useState<AdminProfile | null>(null);
  const [activeTab, setActiveTab] = useState<AdminTabKey>('overview');

  // 登录表单状态
  const [loginUsername, setLoginUsername] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [loggingIn, setLoggingIn] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);

  // 修改管理员凭据弹窗
  const [credModalOpen, setCredModalOpen] = useState(false);
  const [credCurrentPw, setCredCurrentPw] = useState('');
  const [credNewUsername, setCredNewUsername] = useState('');
  const [credNewPassword, setCredNewPassword] = useState('');
  const [savingCred, setSavingCred] = useState(false);
  const [credNotice, setCredNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(
    null
  );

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

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loggingIn) return;
    setLoggingIn(true);
    setLoginError(null);

    try {
      const res = await adminLoginApi(loginUsername.trim(), loginPassword);
      setStoredAdminToken(res.token);
      setAdminUser(res.admin);
      setLoginPassword('');
    } catch (err) {
      setLoginError(err instanceof Error ? err.message : '登录失败，请检查账号与密码');
    } finally {
      setLoggingIn(false);
    }
  };

  const handleLogout = () => {
    setStoredAdminToken(null);
    setAdminUser(null);
    setCredModalOpen(false);
  };

  const openCredModal = () => {
    setCredCurrentPw('');
    setCredNewUsername(adminUser?.username || '');
    setCredNewPassword('');
    setCredNotice(null);
    setCredModalOpen(true);
  };

  const handleSaveCredentials = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingCred) return;
    setSavingCred(true);
    setCredNotice(null);

    try {
      const res = await updateAdminCredentialsApi({
        currentPassword: credCurrentPw,
        newUsername: credNewUsername.trim() || undefined,
        newPassword: credNewPassword || undefined,
      });
      setStoredAdminToken(res.token);
      setAdminUser(res.admin);
      setCredCurrentPw('');
      setCredNewPassword('');
      setCredNotice({ type: 'ok', text: '管理员账号凭据已更新并已自动续期当前会话' });
    } catch (err) {
      setCredNotice({
        type: 'err',
        text: err instanceof Error ? err.message : '修改凭据失败',
      });
    } finally {
      setSavingCred(false);
    }
  };

  if (checkingSession) {
    return (
      <div className="min-h-dvh bg-white flex items-center justify-center text-xs text-[#8E8E93]">
        验证管理员会话中...
      </div>
    );
  }

  // 未登录：独立极简高对比登录页
  if (!adminUser) {
    return (
      <div className="min-h-dvh bg-white flex flex-col">
        <header className="h-12 bg-[#161617] px-4 lg:px-8 flex items-center">
          <div className="w-full max-w-[1320px] mx-auto flex items-center gap-2 text-white">
            <BrandLogoIcon />
            <span className="text-[15px] font-medium tracking-tight">拉煤车主 Tool</span>
            <span className="px-1.5 py-0.5 rounded bg-white/15 text-[10.5px] font-medium tracking-wider text-white/90">
              ADMIN
            </span>
          </div>
        </header>

        <main className="flex-1 flex items-center justify-center px-4 py-12">
          <div className="w-full max-w-[360px]">
            <div className="mb-6">
              <h1 className="text-xl font-semibold text-[#161617]">管理员控制台登录</h1>
              <p className="mt-1 text-xs text-[#8E8E93]">
                请使用独立管理员账号与密码登录系统后台
              </p>
            </div>

            <form onSubmit={(e) => void handleLoginSubmit(e)} className="space-y-4">
              <div>
                <label className="block text-xs text-[#6E6E73] mb-1.5">管理员账号</label>
                <input
                  type="text"
                  name="username"
                  autoComplete="username"
                  required
                  value={loginUsername}
                  onChange={(e) => setLoginUsername(e.target.value)}
                  placeholder="请输入管理员账号"
                  className="w-full h-10 px-3 rounded-lg border border-black/15 focus:border-[#161617] focus:outline-none text-sm bg-white"
                />
              </div>

              <div>
                <label className="block text-xs text-[#6E6E73] mb-1.5">登录密码</label>
                <input
                  type="password"
                  name="password"
                  autoComplete="current-password"
                  required
                  value={loginPassword}
                  onChange={(e) => setLoginPassword(e.target.value)}
                  placeholder="请输入管理员密码"
                  className="w-full h-10 px-3 rounded-lg border border-black/15 focus:border-[#161617] focus:outline-none text-sm bg-white"
                />
              </div>

              {loginError && (
                <p className="text-xs text-[#AB372F]">{loginError}</p>
              )}

              <button
                type="submit"
                disabled={loggingIn}
                className="w-full h-10 rounded-lg bg-[#428675] hover:bg-[#387364] disabled:opacity-55 text-sm font-medium text-white transition-colors"
              >
                {loggingIn ? '验证中...' : '进入管理后台'}
              </button>
            </form>
          </div>
        </main>

        <footer className="py-5 text-center text-xs text-[#8E8E93]">
          拉煤车主 Tool 管理后台 · 由 TermiQue 开发
        </footer>
      </div>
    );
  }

  return (
    <div className="min-h-dvh bg-white text-[#161617] flex flex-col">
      {/* 顶部深空黑导航栏 + 移动端横向可滑菜单 */}
      <header className="sticky top-0 z-40 bg-[#161617] text-white select-none">
        <div className="w-full max-w-[1320px] mx-auto px-4 lg:px-8 h-12 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 shrink-0">
            <BrandLogoIcon />
            <span className="text-[15px] font-medium tracking-tight">拉煤车主 Tool</span>
            <span className="px-1.5 py-0.5 rounded bg-[#428675] text-[10.5px] font-semibold tracking-wider text-white">
              ADMIN
            </span>
          </div>

          {/* PC 桌面端一级模块导航 */}
          <nav className="hidden md:flex items-center gap-1">
            {ADMIN_TABS.map((tab) => (
              <button
                key={tab.key}
                type="button"
                onClick={() => setActiveTab(tab.key)}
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
              onClick={openCredModal}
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
              onClick={() => setActiveTab(tab.key)}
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

      {/* 主内容容器 */}
      <main className="w-full max-w-[1320px] mx-auto px-4 lg:px-8 pt-5 pb-12 flex-1">
        {activeTab === 'overview' && <OverviewTab />}
        {activeTab === 'piles' && <PilesTab />}
        {activeTab === 'users' && <UsersTab />}
        {activeTab === 'logs' && <LogsSystemTab />}
        {activeTab === 'ml' && <MlDatasetTab />}
        {activeTab === 'database' && <DatabaseTab />}
        {activeTab === 'help' && <HelpEditorTab />}
      </main>

      <footer className="w-full max-w-[1320px] mx-auto px-4 lg:px-8 pb-6 pt-4 text-center text-xs text-[#8E8E93]">
        <div className="pile-divider mb-4" />
        由 TermiQue 开发 · 管理控制台
      </footer>

      {/* 修改管理员账号与密码弹窗 */}
      {credModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-4"
          onClick={() => setCredModalOpen(false)}
        >
          <div
            className="w-full max-w-[380px] rounded-xl bg-white border border-black/10 shadow-xl p-5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3 border-b border-black/[0.08]">
              <h3 className="text-[15px] font-semibold text-[#161617]">
                修改管理员账号与密码
              </h3>
              <button
                type="button"
                onClick={() => setCredModalOpen(false)}
                className="w-7 h-7 rounded-md text-[#8E8E93] hover:text-[#161617] flex items-center justify-center"
              >
                ✕
              </button>
            </div>

            <form
              onSubmit={(e) => void handleSaveCredentials(e)}
              className="mt-4 space-y-3.5 text-xs"
            >
              <div>
                <label className="block text-[#6E6E73] mb-1">管理员账号名</label>
                <input
                  type="text"
                  required
                  value={credNewUsername}
                  onChange={(e) => setCredNewUsername(e.target.value)}
                  placeholder="3~32 位字母、数字或 _ . -"
                  className="w-full h-9 px-3 rounded-lg border border-black/15 focus:border-[#161617] focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-[#6E6E73] mb-1">当前密码（必填校验）</label>
                <input
                  type="password"
                  required
                  autoComplete="current-password"
                  value={credCurrentPw}
                  onChange={(e) => setCredCurrentPw(e.target.value)}
                  placeholder="请输入当前管理员密码"
                  className="w-full h-9 px-3 rounded-lg border border-black/15 focus:border-[#161617] focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-[#6E6E73] mb-1">
                  新密码（不少于 8 位，留空则仅修改账号名）
                </label>
                <input
                  type="password"
                  autoComplete="new-password"
                  value={credNewPassword}
                  onChange={(e) => setCredNewPassword(e.target.value)}
                  placeholder="设置 8 位以上新管理员密码"
                  className="w-full h-9 px-3 rounded-lg border border-black/15 focus:border-[#161617] focus:outline-none"
                />
              </div>

              {credNotice && (
                <p
                  className={`text-xs ${
                    credNotice.type === 'ok' ? 'text-[#428675] font-medium' : 'text-[#AB372F]'
                  }`}
                >
                  {credNotice.text}
                </p>
              )}

              <div className="pt-2 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setCredModalOpen(false)}
                  className="px-3.5 h-9 rounded-lg border border-black/10 text-[#6E6E73] hover:text-[#161617]"
                >
                  关闭
                </button>
                <button
                  type="submit"
                  disabled={savingCred}
                  className="px-4 h-9 rounded-lg bg-[#428675] hover:bg-[#387364] disabled:opacity-55 text-white font-medium"
                >
                  {savingCred ? '保存中...' : '保存修改'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
