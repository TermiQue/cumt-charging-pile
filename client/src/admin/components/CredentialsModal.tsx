import React, { useEffect, useState } from 'react';
import { setStoredAdminToken, updateAdminCredentialsApi } from '../adminApi';
import { AdminProfile } from '../adminTypes';
import { AdminModal } from './AdminModal';

interface CredentialsModalProps {
  open: boolean;
  currentUsername: string;
  onClose: () => void;
  onUpdated: (admin: AdminProfile) => void;
}

export const CredentialsModal: React.FC<CredentialsModalProps> = React.memo(
  ({ open, currentUsername, onClose, onUpdated }) => {
    const [currentPw, setCurrentPw] = useState('');
    const [newUsername, setNewUsername] = useState(currentUsername);
    const [newPassword, setNewPassword] = useState('');
    const [saving, setSaving] = useState(false);
    const [notice, setNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

    useEffect(() => {
      if (open) {
        setCurrentPw('');
        setNewUsername(currentUsername);
        setNewPassword('');
        setNotice(null);
      }
    }, [open, currentUsername]);

    const handleSubmit = async (e: React.FormEvent) => {
      e.preventDefault();
      if (saving) return;
      setSaving(true);
      setNotice(null);

      try {
        const res = await updateAdminCredentialsApi({
          currentPassword: currentPw,
          newUsername: newUsername.trim() || undefined,
          newPassword: newPassword || undefined,
        });
        setStoredAdminToken(res.token);
        onUpdated(res.admin);
        setCurrentPw('');
        setNewPassword('');
        setNotice({ type: 'ok', text: '管理员账号凭据已更新并已自动续期当前会话' });
      } catch (err) {
        setNotice({
          type: 'err',
          text: err instanceof Error ? err.message : '修改凭据失败',
        });
      } finally {
        setSaving(false);
      }
    };

    return (
      <AdminModal
        open={open}
        title="修改管理员账号与密码"
        maxWidthClass="max-w-[380px]"
        onClose={onClose}
      >
        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3.5 text-xs">
          <div>
            <label className="block text-[#6E6E73] mb-1">管理员账号名</label>
            <input
              type="text"
              required
              value={newUsername}
              onChange={(e) => setNewUsername(e.target.value)}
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
              value={currentPw}
              onChange={(e) => setCurrentPw(e.target.value)}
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
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder="设置 8 位以上新管理员密码"
              className="w-full h-9 px-3 rounded-lg border border-black/15 focus:border-[#161617] focus:outline-none"
            />
          </div>

          {notice && (
            <p
              className={`text-xs ${
                notice.type === 'ok' ? 'text-[#428675] font-medium' : 'text-[#AB372F]'
              }`}
            >
              {notice.text}
            </p>
          )}

          <div className="pt-2 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 h-9 rounded-lg border border-black/10 text-[#6E6E73] hover:text-[#161617]"
            >
              关闭
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-4 h-9 rounded-lg bg-[#428675] hover:bg-[#387364] disabled:opacity-55 text-white font-medium"
            >
              {saving ? '保存中...' : '保存修改'}
            </button>
          </div>
        </form>
      </AdminModal>
    );
  }
);
CredentialsModal.displayName = 'CredentialsModal';
