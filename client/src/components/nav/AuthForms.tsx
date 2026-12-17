import React, { useEffect, useState } from 'react';
import {
  ApiRequestError,
  loginAccount,
  registerAccount,
  resetAccountPassword,
  sendPasswordResetCode,
  sendRegisterCode,
} from '../../api';
import { AuthSessionResponse } from '../../types';

export type AuthFormMode = 'login' | 'register' | 'reset';

interface AuthFormsProps {
  mode: AuthFormMode;
  onModeChange: (mode: AuthFormMode) => void;
  onAuthSuccess: (session: AuthSessionResponse) => void;
}

export const AuthForms: React.FC<AuthFormsProps> = React.memo(
  ({ mode, onModeChange, onAuthSuccess }) => {
    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');
    const [verifyCode, setVerifyCode] = useState('');
    const [sendingCode, setSendingCode] = useState(false);
    const [cooldownSec, setCooldownSec] = useState(0);
    const [submitting, setSubmitting] = useState(false);
    const [feedback, setFeedback] = useState<{ type: 'info' | 'error'; text: string } | null>(null);

    // 切换模式时清空上一次错误提示
    useEffect(() => {
      setFeedback(null);
    }, [mode]);

    // 仅在进入/退出冷却区间时建立/销毁一次 interval（避免原先按 cooldownSec 依赖每秒重建 60 次定时器）
    const isCoolingDown = cooldownSec > 0;
    useEffect(() => {
      if (!isCoolingDown) return;
      const timer = window.setInterval(() => {
        setCooldownSec((prev) => (prev <= 1 ? 0 : prev - 1));
      }, 1000);
      return () => window.clearInterval(timer);
    }, [isCoolingDown]);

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
          mode === 'reset'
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

    const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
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
        setFeedback({ type: 'error', text: mode === 'reset' ? '请设置新密码' : '请输入密码' });
        return;
      }

      setSubmitting(true);
      setFeedback(null);

      try {
        let session: AuthSessionResponse;
        if (mode === 'register' || mode === 'reset') {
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
            mode === 'reset'
              ? await resetAccountPassword(cleanEmail, effectiveOtp, effectivePassword)
              : await registerAccount(cleanEmail, effectiveOtp, effectivePassword);
        } else {
          session = await loginAccount(cleanEmail, effectivePassword);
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

    return (
      <form
        key={mode}
        action={
          mode === 'login'
            ? '/api/auth/login'
            : mode === 'register'
            ? '/api/auth/register'
            : '/api/auth/reset-password'
        }
        method="post"
        autoComplete="on"
        onSubmit={(e) => void handleSubmit(e)}
        className="space-y-4"
      >
        <div>
          <label htmlFor={`auth-${mode}-username`} className="block text-xs text-white/60 mb-1.5">
            邮箱地址
          </label>
          <input
            id={`auth-${mode}-username`}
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

        {(mode === 'register' || mode === 'reset') && (
          <div>
            <label htmlFor={`auth-${mode}-otp`} className="block text-xs text-white/60 mb-1.5">
              邮箱验证码
            </label>
            <div className="flex gap-2">
              <input
                id={`auth-${mode}-otp`}
                name="otp"
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                autoComplete="one-time-code"
                maxLength={6}
                value={verifyCode}
                onChange={(e) => setVerifyCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="6 位验证码"
                className="dark-auth-input flex-1 min-w-0 h-10 px-3 bg-white/[0.07] border border-white/15 rounded-lg text-[16px] sm:text-sm text-white placeholder:text-white/30 focus:outline-none focus:border-white/50 tabular-nums"
              />
              <button
                type="button"
                disabled={sendingCode || cooldownSec > 0}
                onClick={(e) => void handleSendCode(e.currentTarget.form)}
                className="px-3 h-10 bg-white/10 hover:bg-white/20 disabled:opacity-45 disabled:cursor-not-allowed text-xs text-white/90 rounded-lg whitespace-nowrap transition-colors tabular-nums"
              >
                {sendingCode ? '发送中...' : cooldownSec > 0 ? `${cooldownSec}s` : '发送验证码'}
              </button>
            </div>
          </div>
        )}

        <div>
          <div className="flex items-center justify-between mb-1.5">
            <label htmlFor={`auth-${mode}-password`} className="text-xs text-white/60">
              {mode === 'reset' ? '新密码' : '密码'}
            </label>
            {mode === 'login' && (
              <button
                type="button"
                onClick={() => {
                  setPassword('');
                  setVerifyCode('');
                  setFeedback(null);
                  onModeChange('reset');
                }}
                className="text-xs text-white/50 hover:text-white transition-colors"
              >
                忘记密码
              </button>
            )}
          </div>
          <input
            id={`auth-${mode}-password`}
            name={mode === 'login' ? 'password' : 'new-password'}
            type="password"
            autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder={
              mode === 'login'
                ? '请输入登录密码'
                : mode === 'reset'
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
            ? mode === 'login'
              ? '登录中...'
              : mode === 'reset'
              ? '重置中...'
              : '注册中...'
            : mode === 'login'
            ? '邮箱登录'
            : mode === 'reset'
            ? '重置密码'
            : '验证并注册'}
        </button>
      </form>
    );
  }
);
AuthForms.displayName = 'AuthForms';
