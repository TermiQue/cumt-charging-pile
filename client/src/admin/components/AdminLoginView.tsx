import React, { useState } from 'react';
import { BrandLogoIcon } from '../../components/ui/Icons';
import { adminLoginApi, setStoredAdminToken } from '../adminApi';
import { AdminProfile } from '../adminTypes';

interface AdminLoginViewProps {
  onSuccess: (admin: AdminProfile) => void;
}

export const AdminLoginView: React.FC<AdminLoginViewProps> = React.memo(({ onSuccess }) => {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [loggingIn, setLoggingIn] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loggingIn) return;
    setLoggingIn(true);
    setError(null);

    try {
      const res = await adminLoginApi(username.trim(), password);
      setStoredAdminToken(res.token);
      setPassword('');
      onSuccess(res.admin);
    } catch (err) {
      setError(err instanceof Error ? err.message : '登录失败，请检查账号与密码');
    } finally {
      setLoggingIn(false);
    }
  };

  return (
    <div className="min-h-dvh bg-white flex flex-col">
      <header className="h-12 bg-[#161617] px-4 lg:px-8 flex items-center">
        <div className="w-full max-w-[1320px] mx-auto flex items-center gap-2 text-white">
          <BrandLogoIcon size={20} gradientId="adminLoginBrand" className="shrink-0" />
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

          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
            <div>
              <label className="block text-xs text-[#6E6E73] mb-1.5">管理员账号</label>
              <input
                type="text"
                name="username"
                autoComplete="username"
                required
                value={username}
                onChange={(e) => setUsername(e.target.value)}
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
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="请输入管理员密码"
                className="w-full h-10 px-3 rounded-lg border border-black/15 focus:border-[#161617] focus:outline-none text-sm bg-white"
              />
            </div>

            {error && <p className="text-xs text-[#AB372F]">{error}</p>}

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
});
AdminLoginView.displayName = 'AdminLoginView';
