import React, { useCallback, useEffect, useState } from 'react';
import { AuthSessionResponse, AuthUser } from '../../types';
import { AuthFormMode, AuthForms } from './AuthForms';
import { ChangePasswordSection } from './ChangePasswordSection';
import { PreferencesPanel, PreferencesPanelProps } from './PreferencesPanel';

export interface MenuDrawerProps extends PreferencesPanelProps {
  menuExpanded: boolean;
  authToken: string | null;
  currentUser: AuthUser | null;
  onAuthSuccess: (session: AuthSessionResponse) => void;
  onLogout: () => void;
}

export const MenuDrawer: React.FC<MenuDrawerProps> = React.memo(
  ({
    menuExpanded,
    authToken,
    currentUser,
    onAuthSuccess,
    onLogout,
    defaultStartPage,
    defaultSortMode,
    defaultCampusMode,
    pinnedPiles,
    campusPinnedCounts,
    campusPinnedRanks,
    searchHistory,
    pinBusy,
    onChangeDefaultStartPage,
    onChangeDefaultSortMode,
    onChangeDefaultCampusMode,
    onUnpinPile,
    onMovePinnedPile,
    onSelectHistoryKeyword,
    onDeleteHistoryKeyword,
    onClearSearchHistory,
  }) => {
    const [tab, setTab] = useState<'manage' | AuthFormMode>('manage');
    const [editingInfo, setEditingInfo] = useState(false);

    useEffect(() => {
      if (!menuExpanded) {
        setEditingInfo(false);
      }
    }, [menuExpanded]);

    const handleCloseEdit = useCallback(() => {
      setEditingInfo(false);
    }, []);

    const handleAuthSuccess = useCallback(
      (session: AuthSessionResponse) => {
        setTab('manage');
        onAuthSuccess(session);
      },
      [onAuthSuccess]
    );

    const preferencesProps: PreferencesPanelProps = {
      defaultStartPage,
      defaultSortMode,
      defaultCampusMode,
      pinnedPiles,
      campusPinnedCounts,
      campusPinnedRanks,
      searchHistory,
      pinBusy,
      onChangeDefaultStartPage,
      onChangeDefaultSortMode,
      onChangeDefaultCampusMode,
      onUnpinPile,
      onMovePinnedPile,
      onSelectHistoryKeyword,
      onDeleteHistoryKeyword,
      onClearSearchHistory,
    };

    return (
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
                onClick={() => setEditingInfo((v) => !v)}
                className="shrink-0 text-[12px] text-white/65 hover:text-white transition-colors"
              >
                {editingInfo ? '收起' : '修改信息'}
              </button>
            </div>

            <ChangePasswordSection
              open={editingInfo}
              authToken={authToken}
              userEmail={currentUser.email}
              onClose={handleCloseEdit}
            />

            <div className="mt-4">
              <PreferencesPanel {...preferencesProps} />
            </div>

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
            {tab === 'reset' ? (
              <div className="flex items-center justify-between border-b border-white/15 pb-3 mb-5">
                <span className="text-[17px] font-medium text-white">重置密码</span>
                <button
                  type="button"
                  onClick={() => setTab('login')}
                  className="text-xs text-white/60 hover:text-white transition-colors"
                >
                  返回登录
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-6 border-b border-white/15 pb-3 mb-5">
                {(
                  [
                    { key: 'manage', label: '管理' },
                    { key: 'login', label: '登录' },
                    { key: 'register', label: '注册' },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => setTab(item.key)}
                    className={`text-[17px] font-medium transition-colors ${
                      tab === item.key ? 'text-white' : 'text-white/50 hover:text-white/80'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            )}

            {tab === 'manage' ? (
              <PreferencesPanel {...preferencesProps} />
            ) : (
              <AuthForms
                mode={tab}
                onModeChange={setTab}
                onAuthSuccess={handleAuthSuccess}
              />
            )}
          </div>
        )}

        <footer className="w-full pb-6 pt-4 text-center text-[12px] text-white/45 tracking-wide shrink-0 space-y-1">
          {!currentUser && tab === 'manage' && (
            <p className="text-[11.5px] text-white/40">
              访客配置已关联当前设备，登录后可跨设备云端同步
            </p>
          )}
          <p>由 TermiQue 开发</p>
        </footer>
      </div>
    );
  }
);
MenuDrawer.displayName = 'MenuDrawer';
