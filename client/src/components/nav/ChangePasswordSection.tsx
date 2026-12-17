import React, { useCallback, useEffect, useRef, useState } from 'react';
import { changeAccountPassword } from '../../api';
import { useCollapsibleMount } from '../../hooks/useCollapsibleMount';

interface ChangePasswordSectionProps {
  open: boolean;
  authToken: string | null;
  userEmail: string;
  onClose: () => void;
}

export const ChangePasswordSection: React.FC<ChangePasswordSectionProps> = React.memo(
  ({ open, authToken, userEmail, onClose }) => {
    const [currentPw, setCurrentPw] = useState('');
    const [nextPw, setNextPw] = useState('');
    const [savingPw, setSavingPw] = useState(false);
    const [pwError, setPwError] = useState<string | null>(null);
    const editFormRef = useRef<HTMLFormElement | null>(null);

    const handleAfterClose = useCallback(() => {
      setPwError(null);
      setCurrentPw('');
      setNextPw('');
    }, []);

    const { shouldRender, isVisible } = useCollapsibleMount(open, 340, handleAfterClose);

    useEffect(() => {
      if (open) {
        setPwError(null);
      } else if (
        editFormRef.current &&
        typeof document !== 'undefined' &&
        document.activeElement instanceof HTMLElement &&
        editFormRef.current.contains(document.activeElement)
      ) {
        document.activeElement.blur();
      }
    }, [open]);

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
        setPwError('请填写当前密码与新密码');
        return;
      }
      if (effectiveNext.length < 8) {
        setPwError('新密码不能少于 8 位');
        return;
      }

      setSavingPw(true);
      setPwError(null);
      try {
        await changeAccountPassword(authToken, effectiveCurrent, effectiveNext);
        setCurrentPw('');
        setNextPw('');
        onClose();
      } catch (err) {
        setPwError(err instanceof Error ? err.message : '修改失败');
      } finally {
        setSavingPw(false);
      }
    };

    if (!shouldRender) return null;

    return (
      <div
        aria-hidden={!isVisible}
        className={`grid transition-[grid-template-rows,opacity] duration-[300ms] ease-[cubic-bezier(0.32,0.72,0,1)] ${
          isVisible ? '' : 'pointer-events-none'
        }`}
        style={{
          gridTemplateRows: isVisible ? '1fr' : '0fr',
          opacity: isVisible ? 1 : 0,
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
                value={userEmail}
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
              {pwError && <p className="text-xs text-[#FF8A80]">{pwError}</p>}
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
    );
  }
);
ChangePasswordSection.displayName = 'ChangePasswordSection';
