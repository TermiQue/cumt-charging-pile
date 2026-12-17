import React, { useEffect, useRef, useState } from 'react';
import {
  ApiRequestError,
  changeAccountPassword,
  loginAccount,
  registerAccount,
  resetAccountPassword,
  sendPasswordResetCode,
  sendRegisterCode,
} from '../api';
import {
  AuthSessionResponse,
  AuthUser,
  CampusCode,
  CampusSearchHistory,
  DefaultCampusMode,
  PinnedPileSummary,
  SortMode,
  StartPageMode,
} from '../types';

interface TopNavProps {
  activePage: 'home' | 'map' | 'help';
  lastMainPage: 'home' | 'map';
  menuExpanded: boolean;
  authToken: string | null;
  currentUser: AuthUser | null;
  defaultStartPage: StartPageMode;
  defaultSortMode: SortMode;
  defaultCampusMode: DefaultCampusMode;
  pinnedPiles: PinnedPileSummary[];
  campusPinnedCounts: Record<CampusCode, number>;
  campusPinnedRanks: Map<string, number>;
  searchHistory: CampusSearchHistory;
  pinBusy: boolean;
  onToggleMenu: () => void;
  onToggleHelpPage: () => void;
  onToggleMapPage: () => void;
  onGoHome: () => void;
  onAuthSuccess: (session: AuthSessionResponse) => void;
  onLogout: () => void;
  onChangeDefaultStartPage: (mode: StartPageMode) => void;
  onChangeDefaultSortMode: (mode: SortMode) => void;
  onChangeDefaultCampusMode: (mode: DefaultCampusMode) => void;
  onUnpinPile: (suid: string) => void;
  onMovePinnedPile: (suid: string, direction: 'up' | 'down') => void;
  onSelectHistoryKeyword: (campus: CampusCode, keyword: string) => void;
  onDeleteHistoryKeyword: (campus: CampusCode, keyword: string) => void;
  onClearSearchHistory: () => Promise<void>;
}

export const TopNav: React.FC<TopNavProps> = ({
  activePage,
  lastMainPage,
  menuExpanded,
  authToken,
  currentUser,
  defaultStartPage,
  defaultSortMode,
  defaultCampusMode,
  pinnedPiles,
  campusPinnedCounts,
  campusPinnedRanks,
  searchHistory,
  pinBusy,
  onToggleMenu,
  onToggleHelpPage,
  onToggleMapPage,
  onGoHome,
  onAuthSuccess,
  onLogout,
  onChangeDefaultStartPage,
  onChangeDefaultSortMode,
  onChangeDefaultCampusMode,
  onUnpinPile,
  onMovePinnedPile,
  onSelectHistoryKeyword,
  onDeleteHistoryKeyword,
  onClearSearchHistory,
}) => {
  const [scrolled, setScrolled] = useState(false);
  const [mountMenuBody, setMountMenuBody] = useState(menuExpanded);

  const [authMode, setAuthMode] = useState<'manage' | 'login' | 'register' | 'reset'>('manage');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [verifyCode, setVerifyCode] = useState('');

  const [sendingCode, setSendingCode] = useState(false);
  const [cooldownSec, setCooldownSec] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'info' | 'error'; text: string } | null>(null);

  // 已登录下“修改信息”采用 300ms 平滑展开动效，同时直接保留下方置顶顺序、起始页滑块与搜索历史记录
  const [editingInfo, setEditingInfo] = useState(false);
  const [renderEditForm, setRenderEditForm] = useState(false);
  const [editFormVisible, setEditFormVisible] = useState(false);
  const [currentPw, setCurrentPw] = useState('');
  const [nextPw, setNextPw] = useState('');
  const [savingPw, setSavingPw] = useState(false);
  const [pwNotice, setPwNotice] = useState<{ type: 'info' | 'error'; text: string } | null>(null);
  const [clearedFlash, setClearedFlash] = useState(false);
  const editFormRef = useRef<HTMLFormElement | null>(null);

  // 起始页与排序默认滑块选择器拖拽支持
  const sliderTrackRef = useRef<HTMLDivElement | null>(null);
  const sliderDragRef = useRef<{ active: boolean; pointerId: number; dragged: boolean }>({
    active: false,
    pointerId: -1,
    dragged: false,
  });
  const sortSliderTrackRef = useRef<HTMLDivElement | null>(null);
  const sortSliderDragRef = useRef<{ active: boolean; pointerId: number; dragged: boolean }>({
    active: false,
    pointerId: -1,
    dragged: false,
  });
  const campusSliderTrackRef = useRef<HTMLDivElement | null>(null);
  const campusSliderDragRef = useRef<{ active: boolean; pointerId: number; dragged: boolean }>({
    active: false,
    pointerId: -1,
    dragged: false,
  });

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
      setAuthMode('manage');
    }, 360);
    return () => window.clearTimeout(t);
  }, [menuExpanded]);

  useEffect(() => {
    let raf1 = 0;
    let raf2 = 0;
    let exitTimer: number | null = null;

    if (editingInfo) {
      setPwNotice(null);
      setRenderEditForm(true);
      raf1 = window.requestAnimationFrame(() => {
        raf2 = window.requestAnimationFrame(() => {
          setEditFormVisible(true);
        });
      });
    } else {
      if (
        editFormRef.current &&
        typeof document !== 'undefined' &&
        document.activeElement instanceof HTMLElement &&
        editFormRef.current.contains(document.activeElement)
      ) {
        document.activeElement.blur();
      }
      setEditFormVisible(false);
      // 预留 340ms（略大于 CSS 300ms 过渡 + 首帧延迟），确保高度完全收敛至 0px 后再卸载节点与清空提示，彻底消除收尾抽搐
      exitTimer = window.setTimeout(() => {
        setRenderEditForm(false);
        setPwNotice(null);
        setCurrentPw('');
        setNextPw('');
      }, 340);
    }

    return () => {
      if (raf1) window.cancelAnimationFrame(raf1);
      if (raf2) window.cancelAnimationFrame(raf2);
      if (exitTimer !== null) window.clearTimeout(exitTimer);
    };
  }, [editingInfo]);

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

  // PC 端支持按 Esc 键快捷收起全屏展开菜单
  useEffect(() => {
    if (!menuExpanded) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onToggleMenu();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [menuExpanded, onToggleMenu]);

  const bgStyle: React.CSSProperties = {
    backgroundColor: menuExpanded
      ? 'rgba(22, 22, 23, 1)'
      : scrolled && activePage !== 'map'
      ? 'rgba(22, 22, 23, 0.80)'
      : 'rgba(22, 22, 23, 1)',
    backdropFilter:
      !menuExpanded && scrolled && activePage !== 'map' ? 'saturate(180%) blur(14px)' : 'none',
    WebkitBackdropFilter:
      !menuExpanded && scrolled && activePage !== 'map' ? 'saturate(180%) blur(14px)' : 'none',
    height: menuExpanded ? '100dvh' : '48px',
    transition:
      'height 400ms cubic-bezier(0.32, 0.72, 0, 1), background-color 320ms ease, backdrop-filter 320ms ease',
  };

  const handleSendCode = async (formEl?: HTMLFormElement | null) => {
    const domEmail =
      (formEl?.elements.namedItem('username') as HTMLInputElement | null)?.value ?? email;
    const cleanEmail = (email || domEmail).trim();
    if (!cleanEmail) {
      setFeedback({ type: 'error', text: '请先填写邮箱地址' });
      return;
    }
    if (cleanEmail !== email) {
      setEmail(cleanEmail);
    }
    if (sendingCode || cooldownSec > 0) return;

    setSendingCode(true);
    setFeedback(null);
    try {
      const res =
        authMode === 'reset'
          ? await sendPasswordResetCode(cleanEmail)
          : await sendRegisterCode(cleanEmail);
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

  const handleAuthSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (submitting) return;

    const formEl = e.currentTarget;
    const domEmail =
      (formEl.elements.namedItem('username') as HTMLInputElement | null)?.value ?? '';
    const domPassword =
      (
        (formEl.elements.namedItem('password') ||
          formEl.elements.namedItem('new-password')) as HTMLInputElement | null
      )?.value ?? '';
    const domOtp = (formEl.elements.namedItem('otp') as HTMLInputElement | null)?.value ?? '';

    const cleanEmail = (email || domEmail).trim();
    const effectivePassword = password || domPassword;
    const effectiveOtp = (verifyCode || domOtp).trim();

    if (cleanEmail && cleanEmail !== email) setEmail(cleanEmail);
    if (effectivePassword && effectivePassword !== password) setPassword(effectivePassword);

    if (!cleanEmail) {
      setFeedback({ type: 'error', text: '请输入邮箱地址' });
      return;
    }
    if (!effectivePassword) {
      setFeedback({ type: 'error', text: authMode === 'reset' ? '请设置新密码' : '请输入密码' });
      return;
    }

    setSubmitting(true);
    setFeedback(null);

    try {
      let session: AuthSessionResponse;
      if (authMode === 'register' || authMode === 'reset') {
        if (!/^\d{6}$/.test(effectiveOtp)) {
          setFeedback({ type: 'error', text: '请输入 6 位数字验证码' });
          setSubmitting(false);
          return;
        }
        if (effectivePassword.length < 8) {
          setFeedback({ type: 'error', text: '密码长度不能少于 8 位' });
          setSubmitting(false);
          return;
        }
        session =
          authMode === 'reset'
            ? await resetAccountPassword(cleanEmail, effectiveOtp, effectivePassword)
            : await registerAccount(cleanEmail, effectiveOtp, effectivePassword);
      } else {
        session = await loginAccount(cleanEmail, effectivePassword);
      }

      setPassword('');
      setVerifyCode('');
      setFeedback(null);
      setAuthMode('manage');
      onAuthSuccess(session);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '操作失败，请稍后重试';
      setFeedback({ type: 'error', text: msg });
    } finally {
      setSubmitting(false);
    }
  };

  const handleSavePassword = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!authToken || savingPw) return;

    const formEl = e.currentTarget;
    const domCurrent =
      (formEl.elements.namedItem('current-password') as HTMLInputElement | null)?.value ?? '';
    const domNext =
      (formEl.elements.namedItem('new-password') as HTMLInputElement | null)?.value ?? '';

    const effectiveCurrent = currentPw || domCurrent;
    const effectiveNext = nextPw || domNext;

    if (!effectiveCurrent || !effectiveNext) {
      setPwNotice({ type: 'error', text: '请填写当前密码与新密码' });
      return;
    }
    if (effectiveNext.length < 8) {
      setPwNotice({ type: 'error', text: '新密码不能少于 8 位' });
      return;
    }

    setSavingPw(true);
    setPwNotice(null);
    try {
      await changeAccountPassword(authToken, effectiveCurrent, effectiveNext);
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
    await onClearSearchHistory();
    setClearedFlash(true);
    window.setTimeout(() => setClearedFlash(false), 1400);
  };

  const updateStartPageByClientX = (clientX: number) => {
    const track = sliderTrackRef.current;
    if (!track) return;
    const rect = track.getBoundingClientRect();
    if (rect.width <= 0) return;
    const nextMode: StartPageMode = clientX - rect.left >= rect.width * 0.5 ? 'map' : 'home';
    if (nextMode !== defaultStartPage) {
      onChangeDefaultStartPage(nextMode);
    }
  };

  const handleSliderPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    sliderDragRef.current = {
      active: true,
      pointerId: e.pointerId,
      dragged: false,
    };
  };

  const handleSliderPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const st = sliderDragRef.current;
    if (!st.active || st.pointerId !== e.pointerId) return;
    st.dragged = true;
    try {
      if (!e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.setPointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }
    updateStartPageByClientX(e.clientX);
  };

  const finishSliderPointer = (e: React.PointerEvent<HTMLDivElement>) => {
    const st = sliderDragRef.current;
    if (!st.active || st.pointerId !== e.pointerId) return;
    if (st.dragged) {
      try {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {
        // ignore
      }
    }
    sliderDragRef.current = { active: false, pointerId: -1, dragged: false };
  };

  const updateSortModeByClientX = (clientX: number) => {
    const track = sortSliderTrackRef.current;
    if (!track) return;
    const rect = track.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = (clientX - rect.left) / rect.width;
    const nextSort: SortMode =
      ratio < 1 / 3 ? 'distance' : ratio < 2 / 3 ? 'alphabetical' : 'frequency';
    if (nextSort !== defaultSortMode) {
      onChangeDefaultSortMode(nextSort);
    }
  };

  const handleSortSliderPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    sortSliderDragRef.current = {
      active: true,
      pointerId: e.pointerId,
      dragged: false,
    };
  };

  const handleSortSliderPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const st = sortSliderDragRef.current;
    if (!st.active || st.pointerId !== e.pointerId) return;
    st.dragged = true;
    try {
      if (!e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.setPointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }
    updateSortModeByClientX(e.clientX);
  };

  const finishSortSliderPointer = (e: React.PointerEvent<HTMLDivElement>) => {
    const st = sortSliderDragRef.current;
    if (!st.active || st.pointerId !== e.pointerId) return;
    if (st.dragged) {
      try {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {
        // ignore
      }
    }
    sortSliderDragRef.current = { active: false, pointerId: -1, dragged: false };
  };

  const updateCampusModeByClientX = (clientX: number) => {
    const track = campusSliderTrackRef.current;
    if (!track) return;
    const rect = track.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = (clientX - rect.left) / rect.width;
    const nextCampus: DefaultCampusMode =
      ratio < 1 / 3 ? 'distance' : ratio < 2 / 3 ? 'nh' : 'wc';
    if (nextCampus !== defaultCampusMode) {
      onChangeDefaultCampusMode(nextCampus);
    }
  };

  const handleCampusSliderPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    campusSliderDragRef.current = {
      active: true,
      pointerId: e.pointerId,
      dragged: false,
    };
  };

  const handleCampusSliderPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const st = campusSliderDragRef.current;
    if (!st.active || st.pointerId !== e.pointerId) return;
    st.dragged = true;
    try {
      if (!e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.setPointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }
    updateCampusModeByClientX(e.clientX);
  };

  const finishCampusSliderPointer = (e: React.PointerEvent<HTMLDivElement>) => {
    const st = campusSliderDragRef.current;
    if (!st.active || st.pointerId !== e.pointerId) return;
    if (st.dragged) {
      try {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {
        // ignore
      }
    }
    campusSliderDragRef.current = { active: false, pointerId: -1, dragged: false };
  };

  const hasAnySearchHistory = searchHistory.nh.length > 0 || searchHistory.wc.length > 0;
  const showMenuHistoryBlock = hasAnySearchHistory || clearedFlash;
  const showListModeSwitch =
    activePage === 'map' || (activePage === 'help' && lastMainPage === 'map');

  // 已登录与未登录共用的个性化管理面板（置顶条目顺序管理 + 起始页默认滑块 + 搜索历史管理）
  const managementSection = (
    <div>
      {/* 置顶顺序管理（上移 / 下移 / 删除图标采用几何中心对称 SVG 上下左右严格居中） */}
      {pinnedPiles.length > 0 && (
        <div
          data-menu-scrollable="true"
          className="max-h-[210px] overflow-y-auto divide-y divide-white/10 border-b border-white/10 mb-4"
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
                    className="w-7 h-7 p-0 rounded bg-white/10 hover:bg-white/20 text-white/85 disabled:opacity-25 inline-flex items-center justify-center leading-none transition-colors"
                  >
                    <svg
                      width="13"
                      height="13"
                      viewBox="0 0 16 16"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.65"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      className="block shrink-0"
                    >
                      <path d="M8 12.5V3.5M4.5 7L8 3.5L11.5 7" />
                    </svg>
                  </button>
                  <button
                    type="button"
                    aria-label={`${pile.name} 下移`}
                    disabled={rankInCampus >= totalInCampus - 1 || pinBusy}
                    onClick={() => onMovePinnedPile(pile.suid, 'down')}
                    className="w-7 h-7 p-0 rounded bg-white/10 hover:bg-white/20 text-white/85 disabled:opacity-25 inline-flex items-center justify-center leading-none transition-colors"
                  >
                    <svg
                      width="13"
                      height="13"
                      viewBox="0 0 16 16"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.65"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      className="block shrink-0"
                    >
                      <path d="M8 3.5V12.5M4.5 9L8 12.5L11.5 9" />
                    </svg>
                  </button>
                  <button
                    type="button"
                    aria-label={`取消置顶 ${pile.name}`}
                    disabled={pinBusy}
                    onClick={() => onUnpinPile(pile.suid)}
                    className="w-7 h-7 p-0 rounded bg-white/10 hover:bg-[#AB372F]/45 text-white/75 hover:text-white disabled:opacity-40 inline-flex items-center justify-center leading-none transition-colors"
                  >
                    <svg
                      width="13"
                      height="13"
                      viewBox="0 0 16 16"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.65"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      className="block shrink-0"
                    >
                      <path d="M4.75 4.75L11.25 11.25M11.25 4.75L4.75 11.25" />
                    </svg>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* 个性属性选择 1：起始页默认为列表 OR 地图（采用滑块选择器） */}
      <div className="flex items-center justify-between gap-3 border-b border-white/10 pb-3">
        <span className="text-[13px] text-white/85">起始页默认</span>
        <div
          ref={sliderTrackRef}
          role="radiogroup"
          aria-label="起始页默认为列表或地图"
          onPointerDown={handleSliderPointerDown}
          onPointerMove={handleSliderPointerMove}
          onPointerUp={finishSliderPointer}
          onPointerCancel={finishSliderPointer}
          style={{ touchAction: 'none' }}
          className="relative inline-grid grid-cols-2 p-0.5 rounded-lg bg-white/[0.08] border border-white/15 w-[124px] h-8 select-none cursor-pointer"
        >
          <span
            aria-hidden="true"
            style={{
              transform:
                defaultStartPage === 'map' ? 'translateX(100%)' : 'translateX(0%)',
            }}
            className="absolute top-0.5 bottom-0.5 left-0.5 w-[calc(50%-2px)] rounded-[6px] bg-[#428675] shadow-sm transition-transform duration-[260ms] ease-[cubic-bezier(0.32,0.72,0,1)] pointer-events-none"
          />
          <button
            type="button"
            role="radio"
            aria-checked={defaultStartPage === 'home'}
            onClick={() => onChangeDefaultStartPage('home')}
            className={`relative z-10 flex items-center justify-center text-[12px] font-medium transition-colors duration-200 focus:outline-none ${
              defaultStartPage === 'home'
                ? 'text-white'
                : 'text-white/55 hover:text-white/85'
            }`}
          >
            列表
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={defaultStartPage === 'map'}
            onClick={() => onChangeDefaultStartPage('map')}
            className={`relative z-10 flex items-center justify-center text-[12px] font-medium transition-colors duration-200 focus:outline-none ${
              defaultStartPage === 'map'
                ? 'text-white'
                : 'text-white/55 hover:text-white/85'
            }`}
          >
            地图
          </button>
        </div>
      </div>

      {/* 个性属性选择 2：排序默认为距离 / 字母 / 频率（采用三态滑块选择器） */}
      <div className="flex items-center justify-between gap-3 border-b border-white/10 pt-3 pb-3">
        <span className="text-[13px] text-white/85">排序默认</span>
        <div
          ref={sortSliderTrackRef}
          role="radiogroup"
          aria-label="排序默认为距离、字母或频率"
          onPointerDown={handleSortSliderPointerDown}
          onPointerMove={handleSortSliderPointerMove}
          onPointerUp={finishSortSliderPointer}
          onPointerCancel={finishSortSliderPointer}
          style={{ touchAction: 'none' }}
          className="relative inline-grid grid-cols-3 p-0.5 rounded-lg bg-white/[0.08] border border-white/15 w-[176px] h-8 select-none cursor-pointer"
        >
          <span
            aria-hidden="true"
            style={{
              transform:
                defaultSortMode === 'alphabetical'
                  ? 'translateX(100%)'
                  : defaultSortMode === 'frequency'
                  ? 'translateX(200%)'
                  : 'translateX(0%)',
            }}
            className="absolute top-0.5 bottom-0.5 left-0.5 w-[calc((100%-4px)/3)] rounded-[6px] bg-[#428675] shadow-sm transition-transform duration-[260ms] ease-[cubic-bezier(0.32,0.72,0,1)] pointer-events-none"
          />
          <button
            type="button"
            role="radio"
            aria-checked={defaultSortMode === 'distance'}
            onClick={() => onChangeDefaultSortMode('distance')}
            className={`relative z-10 flex items-center justify-center text-[12px] font-medium transition-colors duration-200 focus:outline-none ${
              defaultSortMode === 'distance'
                ? 'text-white'
                : 'text-white/55 hover:text-white/85'
            }`}
          >
            距离
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={defaultSortMode === 'alphabetical'}
            onClick={() => onChangeDefaultSortMode('alphabetical')}
            className={`relative z-10 flex items-center justify-center text-[12px] font-medium transition-colors duration-200 focus:outline-none ${
              defaultSortMode === 'alphabetical'
                ? 'text-white'
                : 'text-white/55 hover:text-white/85'
            }`}
          >
            字母
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={defaultSortMode === 'frequency'}
            onClick={() => onChangeDefaultSortMode('frequency')}
            className={`relative z-10 flex items-center justify-center text-[12px] font-medium transition-colors duration-200 focus:outline-none ${
              defaultSortMode === 'frequency'
                ? 'text-white'
                : 'text-white/55 hover:text-white/85'
            }`}
          >
            频率
          </button>
        </div>
      </div>

      {/* 个性属性选择 3：校区默认为距离 / 南湖 / 文昌（采用三态滑块选择器） */}
      <div className="flex items-center justify-between gap-3 border-b border-white/10 pt-3 pb-3">
        <span className="text-[13px] text-white/85">校区默认</span>
        <div
          ref={campusSliderTrackRef}
          role="radiogroup"
          aria-label="校区默认为距离、南湖或文昌"
          onPointerDown={handleCampusSliderPointerDown}
          onPointerMove={handleCampusSliderPointerMove}
          onPointerUp={finishCampusSliderPointer}
          onPointerCancel={finishCampusSliderPointer}
          style={{ touchAction: 'none' }}
          className="relative inline-grid grid-cols-3 p-0.5 rounded-lg bg-white/[0.08] border border-white/15 w-[176px] h-8 select-none cursor-pointer"
        >
          <span
            aria-hidden="true"
            style={{
              transform:
                defaultCampusMode === 'nh'
                  ? 'translateX(100%)'
                  : defaultCampusMode === 'wc'
                  ? 'translateX(200%)'
                  : 'translateX(0%)',
            }}
            className="absolute top-0.5 bottom-0.5 left-0.5 w-[calc((100%-4px)/3)] rounded-[6px] bg-[#428675] shadow-sm transition-transform duration-[260ms] ease-[cubic-bezier(0.32,0.72,0,1)] pointer-events-none"
          />
          <button
            type="button"
            role="radio"
            aria-checked={defaultCampusMode === 'distance'}
            onClick={() => onChangeDefaultCampusMode('distance')}
            className={`relative z-10 flex items-center justify-center text-[12px] font-medium transition-colors duration-200 focus:outline-none ${
              defaultCampusMode === 'distance'
                ? 'text-white'
                : 'text-white/55 hover:text-white/85'
            }`}
          >
            距离
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={defaultCampusMode === 'nh'}
            onClick={() => onChangeDefaultCampusMode('nh')}
            className={`relative z-10 flex items-center justify-center text-[12px] font-medium transition-colors duration-200 focus:outline-none ${
              defaultCampusMode === 'nh'
                ? 'text-white'
                : 'text-white/55 hover:text-white/85'
            }`}
          >
            南湖
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={defaultCampusMode === 'wc'}
            onClick={() => onChangeDefaultCampusMode('wc')}
            className={`relative z-10 flex items-center justify-center text-[12px] font-medium transition-colors duration-200 focus:outline-none ${
              defaultCampusMode === 'wc'
                ? 'text-white'
                : 'text-white/55 hover:text-white/85'
            }`}
          >
            文昌
          </button>
        </div>
      </div>

      {/* 搜索历史记录部分（将间距置于 overflow-hidden min-h-0 内部，配合 0fr/1fr 实现零外边距突变的平滑展开/收起） */}
      <div
        aria-hidden={!showMenuHistoryBlock}
        className={`grid transition-[grid-template-rows,opacity] duration-[280ms] ease-[cubic-bezier(0.32,0.72,0,1)] ${
          showMenuHistoryBlock ? '' : 'pointer-events-none'
        }`}
        style={{
          gridTemplateRows: showMenuHistoryBlock ? '1fr' : '0fr',
          opacity: showMenuHistoryBlock ? 1 : 0,
        }}
      >
        <div className="overflow-hidden min-h-0">
          <div className="pt-3.5 pb-0.5 flex items-start justify-between gap-3">
            <div className="flex-1 min-w-0 space-y-2">
              {(
                [
                  { code: 'nh' as CampusCode, label: '南湖', items: searchHistory.nh },
                  { code: 'wc' as CampusCode, label: '文昌', items: searchHistory.wc },
                ] as const
              )
                .filter((g) => g.items.length > 0)
                .map((g) => (
                  <div key={g.code} className="flex flex-wrap items-center gap-1.5 text-xs">
                    <span className="text-white/40 text-[11px] mr-0.5">{g.label}</span>
                    {g.items.map((kw) => (
                      <span
                        key={`${g.code}-${kw}`}
                        className="inline-flex items-center rounded-md bg-white/[0.08] text-white/80 text-[12px] transition-all duration-200"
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

            <button
              type="button"
              onClick={() => void handleClearHistory()}
              className="shrink-0 pt-1 text-[12px] text-white/65 hover:text-white transition-colors"
            >
              {clearedFlash ? '已清空' : '清空历史'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );

  return (
    <header className="fixed top-0 left-0 right-0 z-50 overflow-hidden select-none" style={bgStyle}>
      {/* 顶部 48px 导航条（移动端 640px 容器，PC 端自动对齐 1180px/1260px 平铺双栏容器） */}
      <div className="relative max-w-[640px] lg:max-w-[1180px] xl:max-w-[1260px] mx-auto h-12 px-4 lg:px-8 flex items-center justify-between">
        <button
          type="button"
          onClick={onGoHome}
          className={`group inline-flex items-center gap-2 text-[15px] font-medium tracking-tight text-white/80 hover:text-white active:text-white transition-all duration-200 ${
            menuExpanded ? 'opacity-0 pointer-events-none' : 'opacity-100 delay-150'
          }`}
        >
          <svg
            width="20"
            height="20"
            viewBox="64 64 384 384"
            aria-hidden="true"
            className="block shrink-0 opacity-90 group-hover:opacity-100 group-active:opacity-100 transition-opacity duration-200"
          >
            <defs>
              <linearGradient id="topnavPileDiv" x1="0%" y1="0%" x2="100%" y2="0%">
                <stop offset="0%" stopColor="#161617" stopOpacity="0" />
                <stop offset="16%" stopColor="#161617" stopOpacity="0.12" />
                <stop offset="84%" stopColor="#161617" stopOpacity="0.12" />
                <stop offset="100%" stopColor="#161617" stopOpacity="0" />
              </linearGradient>
            </defs>
            <rect x="76" y="100" width="218" height="312" rx="50" fill="#FFFFFF" />
            <path
              d="M 196 130 L 154 183 H 184 L 174 226 L 216 173 H 186 Z"
              fill="#428675"
              stroke="#428675"
              strokeWidth="7"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <rect x="100" y="248" width="170" height="4" rx="2" fill="url(#topnavPileDiv)" />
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
            <line
              x1="397"
              y1="128"
              x2="397"
              y2="164"
              stroke="#FFFFFF"
              strokeWidth="12"
              strokeLinecap="round"
            />
            <line
              x1="423"
              y1="128"
              x2="423"
              y2="164"
              stroke="#FFFFFF"
              strokeWidth="12"
              strokeLinecap="round"
            />
          </svg>
          <span>拉煤车主 Tool</span>
        </button>

        <div className="flex items-center gap-1 lg:gap-2">
          {/* 帮助按钮：位于列表/地图切换按钮左侧 */}
          <button
            type="button"
            aria-label={activePage === 'help' ? '关闭帮助' : '使用帮助'}
            aria-pressed={activePage === 'help'}
            title={activePage === 'help' ? '返回主视图' : '使用帮助与网站信息'}
            onClick={onToggleHelpPage}
            className={`h-9 px-2 lg:px-2.5 rounded-lg flex items-center justify-center gap-1.5 transition-all duration-200 ${
              activePage === 'help'
                ? 'text-white lg:bg-white/[0.12]'
                : 'text-white/80 hover:text-white lg:hover:bg-white/[0.08] active:text-white'
            } ${menuExpanded ? 'opacity-0 pointer-events-none' : 'opacity-100 delay-150'}`}
          >
            <svg
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <circle cx="12" cy="12" r="9" />
              <path d="M9.35 9.1a2.65 2.65 0 0 1 5.15.9c0 1.75-2.5 2.35-2.5 3.7" />
              <circle cx="12" cy="17.1" r="0.95" fill="currentColor" stroke="none" />
            </svg>
            <span className="hidden lg:inline text-[13px] font-normal">帮助</span>
          </button>

          {/* 列表模式展示地图图标，进入地图界面后切换为列表模式图标（桌面端同时展示精简文字标签） */}
          <button
            type="button"
            aria-label={showListModeSwitch ? '列表界面' : '地图界面'}
            title={showListModeSwitch ? '切换至列表模式' : '切换至地图模式'}
            onClick={onToggleMapPage}
            className={`h-9 px-2 lg:px-2.5 rounded-lg flex items-center justify-center gap-1.5 text-white/80 hover:text-white lg:hover:bg-white/[0.08] active:text-white transition-all duration-200 ${
              menuExpanded ? 'opacity-0 pointer-events-none' : 'opacity-100 delay-150'
            }`}
          >
            {showListModeSwitch ? (
              <>
                <svg
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <circle cx="4.5" cy="6" r="1.15" fill="currentColor" stroke="none" />
                  <line x1="9" y1="6" x2="20" y2="6" />
                  <circle cx="4.5" cy="12" r="1.15" fill="currentColor" stroke="none" />
                  <line x1="9" y1="12" x2="20" y2="12" />
                  <circle cx="4.5" cy="18" r="1.15" fill="currentColor" stroke="none" />
                  <line x1="9" y1="18" x2="20" y2="18" />
                </svg>
                <span className="hidden lg:inline text-[13px] font-normal">列表模式</span>
              </>
            ) : (
              <>
                <svg
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <polygon points="3 6 9 3 15 6 21 3 21 18 15 21 9 18 3 21" />
                  <line x1="9" y1="3" x2="9" y2="18" />
                  <line x1="15" y1="6" x2="15" y2="21" />
                </svg>
                <span className="hidden lg:inline text-[13px] font-normal">地图模式</span>
              </>
            )}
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
          data-menu-scrollable="true"
          className={`w-full h-[calc(100dvh-48px)] overflow-y-auto overscroll-contain flex flex-col items-center justify-between px-6 transition-all ${
            menuExpanded
              ? 'opacity-100 translate-y-0 duration-300 delay-150 pointer-events-auto'
              : 'opacity-0 -translate-y-3 duration-150 delay-0 pointer-events-none'
          }`}
        >
          <div aria-hidden="true" className="h-4 shrink-0" />

          {currentUser ? (
            <div className="w-full max-w-[360px] text-white my-auto py-2">
              {/* 1. 账户：xxxx    修改信息 */}
              <div className="flex items-center justify-between gap-3 border-b border-white/15 pb-3">
                <span className="text-[13.5px] text-white/90 font-medium truncate min-w-0">
                  账户：{currentUser.email}
                </span>
                <button
                  type="button"
                  aria-expanded={editingInfo}
                  onClick={() => {
                    setEditingInfo((v) => !v);
                  }}
                  className="shrink-0 text-[12px] text-white/65 hover:text-white transition-colors"
                >
                  {editingInfo ? '收起' : '修改信息'}
                </button>
              </div>

              {/* 修改信息平滑展开/收起：外层零 margin，顶部间距置于 overflow-hidden min-h-0 内部随 0fr/1fr 同步插值，消除收起尾帧抽搐 */}
              {renderEditForm && (
                <div
                  aria-hidden={!editFormVisible}
                  className={`grid transition-[grid-template-rows,opacity] duration-[300ms] ease-[cubic-bezier(0.32,0.72,0,1)] ${
                    editFormVisible ? '' : 'pointer-events-none'
                  }`}
                  style={{
                    gridTemplateRows: editFormVisible ? '1fr' : '0fr',
                    opacity: editFormVisible ? 1 : 0,
                  }}
                >
                  <div className="overflow-hidden min-h-0">
                    <div className="pt-4">
                      <form
                        ref={editFormRef}
                        action="/api/auth/password"
                        method="post"
                        autoComplete="on"
                        onSubmit={(e) => void handleSavePassword(e)}
                        className="space-y-3 pb-3.5 border-b border-white/10"
                      >
                        {/* 隐藏关联账号字段，便于 Safari Keychain / Chrome / Android 密码管理器识别要更新密码的账户 */}
                        <input
                          type="email"
                          name="username"
                          autoComplete="username"
                          value={currentUser.email}
                          readOnly
                          tabIndex={-1}
                          aria-hidden="true"
                          className="sr-only"
                        />
                        <input
                          id="account-current-password"
                          name="current-password"
                          type="password"
                          autoComplete="current-password"
                          value={currentPw}
                          onChange={(e) => setCurrentPw(e.target.value)}
                          placeholder="当前密码"
                          aria-label="当前密码"
                          className="dark-auth-input w-full h-10 px-3 bg-white/[0.07] border border-white/15 rounded-lg text-[16px] sm:text-sm text-white placeholder:text-white/30 focus:outline-none focus:border-white/50"
                        />
                        <input
                          id="account-new-password"
                          name="new-password"
                          type="password"
                          autoComplete="new-password"
                          value={nextPw}
                          onChange={(e) => setNextPw(e.target.value)}
                          placeholder="新密码（不少于 8 位）"
                          aria-label="新密码"
                          className="dark-auth-input w-full h-10 px-3 bg-white/[0.07] border border-white/15 rounded-lg text-[16px] sm:text-sm text-white placeholder:text-white/30 focus:outline-none focus:border-white/50"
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
                          className="w-full h-10 rounded-lg bg-[#428675] hover:bg-[#387364] disabled:opacity-55 text-sm font-medium text-white transition-colors"
                        >
                          {savingPw ? '保存中...' : '保存修改'}
                        </button>
                      </form>
                    </div>
                  </div>
                </div>
              )}

              {/* 2–4. 置顶顺序管理 + 起始页默认 + 搜索历史记录 */}
              <div className="mt-4">{managementSection}</div>

              {/* 5. 退出登录 */}
              <button
                type="button"
                onClick={onLogout}
                className="w-full h-10 mt-4 rounded-lg border border-white/15 bg-white/[0.06] hover:bg-white/[0.12] active:bg-white/[0.16] text-sm font-medium text-white/90 transition-colors"
              >
                退出登录
              </button>
            </div>
          ) : (
            /* 未登录菜单：「管理 / 登录 / 注册」独立分栏，展开菜单默认进入「管理」 */
            <div className="w-full max-w-[360px] text-white my-auto py-2">
              {authMode === 'reset' ? (
                <div className="flex items-center justify-between border-b border-white/15 pb-3 mb-5">
                  <span className="text-[17px] font-medium text-white">重置密码</span>
                  <button
                    type="button"
                    onClick={() => {
                      setAuthMode('login');
                      setFeedback(null);
                    }}
                    className="text-xs text-white/60 hover:text-white transition-colors"
                  >
                    返回登录
                  </button>
                </div>
              ) : (
                <div className="flex items-center gap-6 border-b border-white/15 pb-3 mb-5">
                  <button
                    type="button"
                    onClick={() => {
                      setAuthMode('manage');
                      setFeedback(null);
                    }}
                    className={`text-[17px] font-medium transition-colors ${
                      authMode === 'manage' ? 'text-white' : 'text-white/50 hover:text-white/80'
                    }`}
                  >
                    管理
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAuthMode('login');
                      setFeedback(null);
                    }}
                    className={`text-[17px] font-medium transition-colors ${
                      authMode === 'login' ? 'text-white' : 'text-white/50 hover:text-white/80'
                    }`}
                  >
                    登录
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAuthMode('register');
                      setFeedback(null);
                    }}
                    className={`text-[17px] font-medium transition-colors ${
                      authMode === 'register' ? 'text-white' : 'text-white/50 hover:text-white/80'
                    }`}
                  >
                    注册
                  </button>
                </div>
              )}

              {authMode === 'manage' ? (
                managementSection
              ) : (
                <form
                  key={authMode}
                  action={
                    authMode === 'login'
                      ? '/api/auth/login'
                      : authMode === 'register'
                      ? '/api/auth/register'
                      : '/api/auth/reset-password'
                  }
                  method="post"
                  autoComplete="on"
                  onSubmit={(e) => void handleAuthSubmit(e)}
                  className="space-y-4"
                >
                  <div>
                    <label
                      htmlFor={`auth-${authMode}-username`}
                      className="block text-xs text-white/60 mb-1.5"
                    >
                      邮箱地址
                    </label>
                    <input
                      id={`auth-${authMode}-username`}
                      name="username"
                      type="email"
                      inputMode="email"
                      autoComplete="username"
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="请输入邮箱地址"
                      className="dark-auth-input w-full h-10 px-3 bg-white/[0.07] border border-white/15 rounded-lg text-[16px] sm:text-sm text-white placeholder:text-white/30 focus:outline-none focus:border-white/50"
                    />
                  </div>

                  {(authMode === 'register' || authMode === 'reset') && (
                    <div>
                      <label
                        htmlFor={`auth-${authMode}-otp`}
                        className="block text-xs text-white/60 mb-1.5"
                      >
                        邮箱验证码
                      </label>
                      <div className="flex gap-2">
                        <input
                          id={`auth-${authMode}-otp`}
                          name="otp"
                          type="text"
                          inputMode="numeric"
                          pattern="[0-9]*"
                          autoComplete="one-time-code"
                          maxLength={6}
                          value={verifyCode}
                          onChange={(e) =>
                            setVerifyCode(e.target.value.replace(/\D/g, '').slice(0, 6))
                          }
                          placeholder="6 位验证码"
                          className="dark-auth-input flex-1 min-w-0 h-10 px-3 bg-white/[0.07] border border-white/15 rounded-lg text-[16px] sm:text-sm text-white placeholder:text-white/30 focus:outline-none focus:border-white/50 tabular-nums"
                        />
                        <button
                          type="button"
                          disabled={sendingCode || cooldownSec > 0}
                          onClick={(e) => void handleSendCode(e.currentTarget.form)}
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
                    <div className="flex items-center justify-between mb-1.5">
                      <label
                        htmlFor={`auth-${authMode}-password`}
                        className="text-xs text-white/60"
                      >
                        {authMode === 'reset' ? '新密码' : '密码'}
                      </label>
                      {authMode === 'login' && (
                        <button
                          type="button"
                          onClick={() => {
                            setAuthMode('reset');
                            setPassword('');
                            setVerifyCode('');
                            setFeedback(null);
                          }}
                          className="text-xs text-white/50 hover:text-white transition-colors"
                        >
                          忘记密码
                        </button>
                      )}
                    </div>
                    <input
                      id={`auth-${authMode}-password`}
                      name={authMode === 'login' ? 'password' : 'new-password'}
                      type="password"
                      autoComplete={authMode === 'login' ? 'current-password' : 'new-password'}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder={
                        authMode === 'login'
                          ? '请输入登录密码'
                          : authMode === 'reset'
                          ? '设置 8 位以上新密码'
                          : '设置 8 位以上登录密码'
                      }
                      className="dark-auth-input w-full h-10 px-3 bg-white/[0.07] border border-white/15 rounded-lg text-[16px] sm:text-sm text-white placeholder:text-white/30 focus:outline-none focus:border-white/50"
                    />
                  </div>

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
                      ? authMode === 'login'
                        ? '登录中...'
                        : authMode === 'reset'
                        ? '重置中...'
                        : '注册中...'
                      : authMode === 'login'
                      ? '邮箱登录'
                      : authMode === 'reset'
                      ? '重置密码'
                      : '验证并注册'}
                  </button>
                </form>
              )}
            </div>
          )}

          <footer className="w-full pb-6 pt-4 text-center text-[12px] text-white/45 tracking-wide shrink-0 space-y-1">
            {!currentUser && authMode === 'manage' && (
              <p className="text-[11.5px] text-white/40">
                个性化配置依赖浏览器缓存，登录后可在云端持久保存
              </p>
            )}
            <p>由 TermiQue 开发</p>
          </footer>
        </div>
      )}
    </header>
  );
};
