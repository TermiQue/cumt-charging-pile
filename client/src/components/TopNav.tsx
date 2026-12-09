import React, { useEffect, useState } from 'react';
import {
  ApiRequestError,
  changeAccountPassword,
  loginAccount,
  registerAccount,
  sendRegisterCode,
} from '../api';
import {
  AuthSessionResponse,
  AuthUser,
  CampusCode,
  CampusSearchHistory,
  PinnedPileSummary,
} from '../types';

interface TopNavProps {
  activePage: 'home' | 'map';
  menuExpanded: boolean;
  authToken: string | null;
  currentUser: AuthUser | null;
  pinnedPiles: PinnedPileSummary[];
  campusPinnedCounts: Record<CampusCode, number>;
  campusPinnedRanks: Map<string, number>;
  searchHistory: CampusSearchHistory;
  pinBusy: boolean;
  onToggleMenu: () => void;
  onToggleMapPage: () => void;
  onGoHome: () => void;
  onAuthSuccess: (session: AuthSessionResponse) => void;
  onLogout: () => void;
  onUnpinPile: (suid: string) => void;
  onMovePinnedPile: (suid: string, direction: 'up' | 'down') => void;
  onSelectHistoryKeyword: (campus: CampusCode, keyword: string) => void;
  onDeleteHistoryKeyword: (campus: CampusCode, keyword: string) => void;
  onClearAllHistory: () => Promise<void>;
}

export const TopNav: React.FC<TopNavProps> = ({
  activePage,
  menuExpanded,
  authToken,
  currentUser,
  pinnedPiles,
  campusPinnedCounts,
  campusPinnedRanks,
  searchHistory,
  pinBusy,
  onToggleMenu,
  onToggleMapPage,
  onGoHome,
  onAuthSuccess,
  onLogout,
  onUnpinPile,
  onMovePinnedPile,
  onSelectHistoryKeyword,
  onDeleteHistoryKeyword,
  onClearAllHistory,
}) => {
  const [scrolled, setScrolled] = useState(false);
  // 菜单关闭后完全卸载内部表单与密码输入框 DOM，彻底杜绝 Safari 将首页搜索框误判为账号框弹出密码填充
  const [mountMenuBody, setMountMenuBody] = useState(menuExpanded);

  const [authTab, setAuthTab] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [verifyCode, setVerifyCode] = useState('');

  const [sendingCode, setSendingCode] = useState(false);
  const [cooldownSec, setCooldownSec] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'info' | 'error'; text: string } | null>(null);

  // 已登录状态下的“修改信息”与“清空历史”交互状态
  const [editingInfo, setEditingInfo] = useState(false);
  const [currentPw, setCurrentPw] = useState('');
  const [nextPw, setNextPw] = useState('');
  const [savingPw, setSavingPw] = useState(false);
  const [pwNotice, setPwNotice] = useState<{ type: 'info' | 'error'; text: string } | null>(null);
  const [clearedFlash, setClearedFlash] = useState(false);

  useEffect(() => {
    const handleScroll = () => {
      setScrolled(window.scrollY > 8);
    };
    handleScroll();
    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => window.removeEventListener('scroll', handleScroll);
  }, []);

  useEffect(() => {
    if (menuExpanded) {
      setMountMenuBody(true);
      return;
    }
    setFeedback(null);
    setEditingInfo(false);
    setCurrentPw('');
    setNextPw('');
    setPwNotice(null);
    const t = window.setTimeout(() => {
      setMountMenuBody(false);
    }, 360);
    return () => window.clearTimeout(t);
  }, [menuExpanded]);

  // 动态同步浏览器 theme-color：主界面保持 #ffffff（消除 Chrome 键盘黑底纹与 Safari 底栏色差），菜单全屏时同步为 #161617
  useEffect(() => {
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute('content', menuExpanded ? '#161617' : '#ffffff');
    }
  }, [menuExpanded]);

  useEffect(() => {
    if (cooldownSec <= 0) return;
    const timer = window.setInterval(() => {
      setCooldownSec((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldownSec]);

  useEffect(() => {
    if (!menuExpanded) return;

    const preventBgScroll = (e: Event) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('[data-menu-scrollable="true"]')) {
        return;
      }
      e.preventDefault();
    };

    window.addEventListener('wheel', preventBgScroll, { passive: false });
    window.addEventListener('touchmove', preventBgScroll, { passive: false });

    return () => {
      window.removeEventListener('wheel', preventBgScroll);
      window.removeEventListener('touchmove', preventBgScroll);
    };
  }, [menuExpanded]);

  const bgStyle: React.CSSProperties = {
    backgroundColor: menuExpanded
      ? 'rgba(22, 22, 23, 1)'
      : scrolled
      ? 'rgba(22, 22, 23, 0.80)'
      : 'rgba(22, 22, 23, 1)',
    backdropFilter: !menuExpanded && scrolled ? 'saturate(180%) blur(14px)' : 'none',
    WebkitBackdropFilter: !menuExpanded && scrolled ? 'saturate(180%) blur(14px)' : 'none',
    height: menuExpanded ? '100dvh' : '48px',
    transition:
      'height 400ms cubic-bezier(0.32, 0.72, 0, 1), background-color 320ms ease, backdrop-filter 320ms ease',
  };

  const handleSendCode = async () => {
    const cleanEmail = email.trim();
    if (!cleanEmail) {
      setFeedback({ type: 'error', text: '请先填写邮箱地址' });
      return;
    }
    if (sendingCode || cooldownSec > 0) return;

    setSendingCode(true);
    setFeedback(null);
    try {
      const res = await sendRegisterCode(cleanEmail);
      setCooldownSec(res.cooldownSeconds || 60);
      setFeedback({
        type: 'info',
        text: `已发送（${res.expireMinutes || 10}分钟有效）`,
      });
    } catch (err) {
      if (err instanceof ApiRequestError) {
        if (err.cooldownSeconds) {
          setCooldownSec(err.cooldownSeconds);
        }
        setFeedback({ type: 'error', text: err.message });
      } else {
        setFeedback({ type: 'error', text: '发送失败，请稍后重试' });
      }
    } finally {
      setSendingCode(false);
    }
  };

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;

    const cleanEmail = email.trim();
    if (!cleanEmail) {
      setFeedback({ type: 'error', text: '请输入邮箱地址' });
      return;
    }
    if (!password) {
      setFeedback({ type: 'error', text: '请输入密码' });
      return;
    }

    setSubmitting(true);
    setFeedback(null);

    try {
      let session: AuthSessionResponse;
      if (authTab === 'register') {
        const cleanCode = verifyCode.trim();
        if (!/^\d{6}$/.test(cleanCode)) {
          setFeedback({ type: 'error', text: '请输入 6 位数字验证码' });
          setSubmitting(false);
          return;
        }
        if (password.length < 8) {
          setFeedback({ type: 'error', text: '密码长度不能少于 8 位' });
          setSubmitting(false);
          return;
        }
        session = await registerAccount(cleanEmail, cleanCode, password);
      } else {
        session = await loginAccount(cleanEmail, password);
      }

      setPassword('');
      setVerifyCode('');
      setFeedback(null);
      onAuthSuccess(session);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '操作失败，请稍后重试';
      setFeedback({ type: 'error', text: msg });
    } finally {
      setSubmitting(false);
    }
  };

  const handleSavePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!authToken || savingPw) return;
    if (!currentPw || !nextPw) {
      setPwNotice({ type: 'error', text: '请填写当前密码与新密码' });
      return;
    }
    if (nextPw.length < 8) {
      setPwNotice({ type: 'error', text: '新密码不能少于 8 位' });
      return;
    }

    setSavingPw(true);
    setPwNotice(null);
    try {
      await changeAccountPassword(authToken, currentPw, nextPw);
      setCurrentPw('');
      setNextPw('');
      setEditingInfo(false);
    } catch (err) {
      setPwNotice({
        type: 'error',
        text: err instanceof Error ? err.message : '修改失败',
      });
    } finally {
      setSavingPw(false);
    }
  };

  const handleClearHistory = async () => {
    await onClearAllHistory();
    setClearedFlash(true);
    window.setTimeout(() => setClearedFlash(false), 1400);
  };

  const hasAnySearchHistory = searchHistory.nh.length > 0 || searchHistory.wc.length > 0;

  const renderSearchHistoryChips = () => {
    if (!hasAnySearchHistory) return null;
    const groups: Array<{ code: CampusCode; label: string; items: string[] }> = [
      { code: 'nh' as CampusCode, label: '南湖', items: searchHistory.nh },
      { code: 'wc' as CampusCode, label: '文昌', items: searchHistory.wc },
    ].filter((g) => g.items.length > 0);

    return (
      <div className="space-y-2 pt-1">
        {groups.map((g) => (
          <div key={g.code} className="flex flex-wrap items-center gap-1.5 text-xs">
            <span className="text-white/40 text-[11px] mr-0.5">{g.label}</span>
            {g.items.map((kw) => (
              <span
                key={`${g.code}-${kw}`}
                className="inline-flex items-center rounded-md bg-white/[0.08] text-white/80 text-[12px]"
              >
                <button
                  type="button"
                  onClick={() => onSelectHistoryKeyword(g.code, kw)}
                  className="pl-2 pr-1 py-1 hover:text-white transition-colors"
                >
                  {kw}
                </button>
                <button
                  type="button"
                  aria-label={`删除搜索记录 ${kw}`}
                  onClick={() => onDeleteHistoryKeyword(g.code, kw)}
                  className="px-1.5 py-1 text-white/40 hover:text-white transition-colors"
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        ))}
      </div>
    );
  };

  return (
    <header className="fixed top-0 left-0 right-0 z-50 overflow-hidden select-none" style={bgStyle}>
      {/* 顶部 48px 导航条 */}
      <div className="relative max-w-[640px] mx-auto h-12 px-4 flex items-center justify-between">
        <button
          type="button"
          onClick={onGoHome}
          className={`text-[15px] font-medium tracking-tight text-white/80 hover:text-white active:text-white transition-all duration-200 ${
            menuExpanded ? 'opacity-0 pointer-events-none' : 'opacity-100 delay-150'
          }`}
        >
          拉煤车主 Tool
        </button>

        <div className="flex items-center gap-1">
          <button
            type="button"
            aria-label="地图界面"
            onClick={onToggleMapPage}
            className={`w-9 h-9 flex items-center justify-center transition-all duration-200 ${
              activePage === 'map' ? 'text-white' : 'text-white/80 hover:text-white active:text-white'
            } ${menuExpanded ? 'opacity-0 pointer-events-none' : 'opacity-100 delay-150'}`}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <polygon points="3 6 9 3 15 6 21 3 21 18 15 21 9 18 3 21" />
              <line x1="9" y1="3" x2="9" y2="18" />
              <line x1="15" y1="6" x2="15" y2="21" />
            </svg>
          </button>

          <button
            type="button"
            aria-label={menuExpanded ? '关闭菜单' : '展开菜单'}
            aria-expanded={menuExpanded}
            onClick={onToggleMenu}
            className="w-9 h-9 flex items-center justify-center text-white/80 hover:text-white active:text-white transition-colors duration-150"
          >
            <span className="relative w-[18px] h-[18px] block">
              <span
                className="absolute left-0 w-[18px] h-[1.6px] bg-current rounded-full transition-all duration-300 ease-out"
                style={{
                  top: menuExpanded ? '8.2px' : '5px',
                  transform: menuExpanded ? 'rotate(45deg)' : 'rotate(0deg)',
                }}
              />
              <span
                className="absolute left-0 w-[18px] h-[1.6px] bg-current rounded-full transition-all duration-300 ease-out"
                style={{
                  top: menuExpanded ? '8.2px' : '11.5px',
                  transform: menuExpanded ? 'rotate(-45deg)' : 'rotate(0deg)',
                }}
              />
            </span>
          </button>
        </div>
      </div>

      {/* 全屏下拉菜单主体 */}
      {mountMenuBody && (
        <div
          className={`w-full h-[calc(100dvh-48px)] flex flex-col items-center justify-between px-6 transition-all ${
            menuExpanded
              ? 'opacity-100 translate-y-0 duration-300 delay-150 pointer-events-auto'
              : 'opacity-0 -translate-y-3 duration-150 delay-0 pointer-events-none'
          }`}
        >
          <div aria-hidden="true" className="h-4 shrink-0" />

          {currentUser ? (
            <div className="w-full max-w-[360px] text-white space-y-4">
              {/* 1. 账户：xxxx    修改信息 清空历史 */}
              <div className="flex items-center justify-between gap-3 border-b border-white/15 pb-3">
                <span className="text-[13.5px] text-white/90 font-medium truncate min-w-0">
                  账户：{currentUser.email}
                </span>
                <div className="flex items-center gap-3 shrink-0 text-[12px]">
                  <button
                    type="button"
                    onClick={() => {
                      setEditingInfo((v) => !v);
                      setPwNotice(null);
                    }}
                    className="text-white/65 hover:text-white transition-colors"
                  >
                    {editingInfo ? '返回' : '修改信息'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleClearHistory()}
                    className="text-white/65 hover:text-white transition-colors"
                  >
                    {clearedFlash ? '已清空' : '清空历史'}
                  </button>
                </div>
              </div>

              {/* 2. 修改信息表单 或 置顶条目与搜索记录管理 */}
              {editingInfo ? (
                <form onSubmit={(e) => void handleSavePassword(e)} className="space-y-3">
                  <input
                    type="password"
                    autoComplete="current-password"
                    value={currentPw}
                    onChange={(e) => setCurrentPw(e.target.value)}
                    placeholder="当前密码"
                    className="w-full h-10 px-3 bg-white/[0.07] border border-white/15 rounded-lg text-[16px] sm:text-sm text-white placeholder:text-white/30 focus:outline-none focus:border-white/50"
                  />
                  <input
                    type="password"
                    autoComplete="new-password"
                    value={nextPw}
                    onChange={(e) => setNextPw(e.target.value)}
                    placeholder="新密码（不少于 8 位）"
                    className="w-full h-10 px-3 bg-white/[0.07] border border-white/15 rounded-lg text-[16px] sm:text-sm text-white placeholder:text-white/30 focus:outline-none focus:border-white/50"
                  />
                  {pwNotice && (
                    <p
                      className={`text-xs ${
                        pwNotice.type === 'error' ? 'text-[#FF8A80]' : 'text-white/80'
                      }`}
                    >
                      {pwNotice.text}
                    </p>
                  )}
                  <button
                    type="submit"
                    disabled={savingPw}
                    className="w-full h-9 rounded-lg bg-[#428675] hover:bg-[#387364] disabled:opacity-55 text-xs font-medium text-white transition-colors"
                  >
                    {savingPw ? '保存中...' : '保存密码'}
                  </button>
                </form>
              ) : (
                <>
                  {pinnedPiles.length > 0 && (
                    <div
                      data-menu-scrollable="true"
                      className="max-h-[220px] overflow-y-auto divide-y divide-white/10 border-b border-white/10"
                    >
                      {pinnedPiles.map((pile) => {
                        const rankInCampus = campusPinnedRanks.get(pile.suid) ?? 0;
                        const totalInCampus = campusPinnedCounts[pile.campusCode] ?? 1;
                        return (
                          <div
                            key={pile.suid}
                            className="py-2.5 flex items-center justify-between gap-2 text-xs"
                          >
                            <span className="text-white/90 font-medium truncate min-w-0">
                              {pile.name}
                            </span>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                aria-label={`${pile.name} 上移`}
                                disabled={rankInCampus <= 0 || pinBusy}
                                onClick={() => onMovePinnedPile(pile.suid, 'up')}
                                className="w-7 h-7 rounded bg-white/10 hover:bg-white/20 text-white/85 disabled:opacity-25 flex items-center justify-center transition-colors"
                              >
                                ↑
                              </button>
                              <button
                                type="button"
                                aria-label={`${pile.name} 下移`}
                                disabled={rankInCampus >= totalInCampus - 1 || pinBusy}
                                onClick={() => onMovePinnedPile(pile.suid, 'down')}
                                className="w-7 h-7 rounded bg-white/10 hover:bg-white/20 text-white/85 disabled:opacity-25 flex items-center justify-center transition-colors"
                              >
                                ↓
                              </button>
                              <button
                                type="button"
                                aria-label={`取消置顶 ${pile.name}`}
                                disabled={pinBusy}
                                onClick={() => onUnpinPile(pile.suid)}
                                className="w-7 h-7 rounded bg-white/10 hover:bg-[#AB372F]/45 text-white/75 hover:text-white disabled:opacity-40 flex items-center justify-center transition-colors"
                              >
                                ×
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {renderSearchHistoryChips()}
                </>
              )}

              {/* 3. 退出登录 */}
              <button
                type="button"
                onClick={onLogout}
                className="w-full h-10 rounded-lg border border-white/15 bg-white/[0.06] hover:bg-white/[0.12] active:bg-white/[0.16] text-sm font-medium text-white/90 transition-colors"
              >
                退出登录
              </button>
            </div>
          ) : (
            <div className="w-full max-w-[340px] text-white space-y-5">
              <div>
                <div className="flex items-center gap-6 border-b border-white/15 pb-3 mb-6">
                  <button
                    type="button"
                    onClick={() => {
                      setAuthTab('login');
                      setFeedback(null);
                    }}
                    className={`text-[17px] font-medium transition-colors ${
                      authTab === 'login' ? 'text-white' : 'text-white/50 hover:text-white/80'
                    }`}
                  >
                    登录
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAuthTab('register');
                      setFeedback(null);
                    }}
                    className={`text-[17px] font-medium transition-colors ${
                      authTab === 'register' ? 'text-white' : 'text-white/50 hover:text-white/80'
                    }`}
                  >
                    注册
                  </button>
                </div>

                <form onSubmit={(e) => void handleAuthSubmit(e)} className="space-y-4">
                  <div>
                    <label className="block text-xs text-white/60 mb-1.5">邮箱地址</label>
                    <input
                      type="email"
                      inputMode="email"
                      autoComplete="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="请输入邮箱地址"
                      className="w-full h-10 px-3 bg-white/[0.07] border border-white/15 rounded-lg text-[16px] sm:text-sm text-white placeholder:text-white/30 focus:outline-none focus:border-white/50"
                    />
                  </div>

                  {authTab === 'register' && (
                    <div>
                      <label className="block text-xs text-white/60 mb-1.5">邮箱验证码</label>
                      <div className="flex gap-2">
                        <input
                          type="text"
                          inputMode="numeric"
                          autoComplete="one-time-code"
                          maxLength={6}
                          value={verifyCode}
                          onChange={(e) =>
                            setVerifyCode(e.target.value.replace(/\D/g, '').slice(0, 6))
                          }
                          placeholder="6 位验证码"
                          className="flex-1 min-w-0 h-10 px-3 bg-white/[0.07] border border-white/15 rounded-lg text-[16px] sm:text-sm text-white placeholder:text-white/30 focus:outline-none focus:border-white/50 tabular-nums"
                        />
                        <button
                          type="button"
                          disabled={sendingCode || cooldownSec > 0}
                          onClick={() => void handleSendCode()}
                          className="px-3 h-10 bg-white/10 hover:bg-white/20 disabled:opacity-45 disabled:cursor-not-allowed text-xs text-white/90 rounded-lg whitespace-nowrap transition-colors tabular-nums"
                        >
                          {sendingCode
                            ? '发送中...'
                            : cooldownSec > 0
                            ? `${cooldownSec}s`
                            : '发送验证码'}
                        </button>
                      </div>
                    </div>
                  )}

                  <div>
                    <label className="block text-xs text-white/60 mb-1.5">密码</label>
                    <input
                      type="password"
                      autoComplete={authTab === 'login' ? 'current-password' : 'new-password'}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder={authTab === 'login' ? '请输入登录密码' : '设置 8 位以上登录密码'}
                      className="w-full h-10 px-3 bg-white/[0.07] border border-white/15 rounded-lg text-[16px] sm:text-sm text-white placeholder:text-white/30 focus:outline-none focus:border-white/50"
                    />
                  </div>

                  {/* 无底纹纯文字提示：白色小字展示「已发送（10分钟有效）」 */}
                  {feedback && (
                    <p
                      className={`text-xs leading-normal ${
                        feedback.type === 'error' ? 'text-[#FF8A80]' : 'text-white/80'
                      }`}
                    >
                      {feedback.text}
                    </p>
                  )}

                  <button
                    type="submit"
                    disabled={submitting}
                    className="w-full h-10 mt-2 rounded-lg bg-[#428675] hover:bg-[#387364] active:opacity-90 disabled:opacity-55 text-sm font-medium text-white transition-colors"
                  >
                    {submitting
                      ? authTab === 'login'
                        ? '登录中...'
                        : '注册中...'
                      : authTab === 'login'
                      ? '邮箱登录'
                      : '验证并注册'}
                  </button>
                </form>
              </div>

              {renderSearchHistoryChips()}
            </div>
          )}

          <footer className="w-full pb-6 pt-4 text-center text-[12px] text-white/45 tracking-wide shrink-0">
            由 TermiQue 开发
          </footer>
        </div>
      )}
    </header>
  );
};
