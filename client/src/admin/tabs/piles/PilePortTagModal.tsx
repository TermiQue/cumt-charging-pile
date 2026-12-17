import React, { useEffect, useState } from 'react';
import { updateAdminPileApi } from '../../adminApi';
import { AdminPileItem } from '../../adminTypes';
import { AdminModal } from '../../components/AdminModal';
import { BrokenPortPicker } from './BrokenPortPicker';

export type UpdatedAdminPilePayload = Omit<AdminPileItem, 'pinCount' | 'hitCount' | 'liveStatus'> & {
  liveStatus?: AdminPileItem['liveStatus'];
};

interface PilePortTagModalProps {
  pile: AdminPileItem | null;
  onClose: () => void;
  onSaved: (suid: string, updated: UpdatedAdminPilePayload, noticeText: string) => void;
}

export const PilePortTagModal: React.FC<PilePortTagModalProps> = React.memo(
  ({ pile, onClose, onSaved }) => {
    const [taggingPorts, setTaggingPorts] = useState<number[]>([]);
    const [saving, setSaving] = useState(false);
    const [modalError, setModalError] = useState<string | null>(null);

    useEffect(() => {
      if (pile) {
        setTaggingPorts((pile.brokenPorts || []).slice().sort((a, b) => a - b));
        setModalError(null);
      }
    }, [pile]);

    const handleSave = async () => {
      if (!pile || saving) return;
      setSaving(true);
      setModalError(null);
      try {
        const res = await updateAdminPileApi(pile.suid, { brokenPorts: taggingPorts });
        const formattedPorts = res.pile.brokenPorts
          .map((n) => `${String(n).padStart(2, '0')}号`)
          .join('、');
        const msg =
          res.pile.brokenPorts.length > 0
            ? `已将「${res.pile.displayName}」的 ${formattedPorts} 端口标注为损坏（前台已即时显示为占用/点击显示损坏）`
            : `已清除「${res.pile.displayName}」的全部损坏端口标注`;
        onSaved(pile.suid, res.pile, msg);
      } catch (err) {
        setModalError(err instanceof Error ? err.message : '保存端口损坏标注失败');
      } finally {
        setSaving(false);
      }
    };

    return (
      <AdminModal
        open={Boolean(pile)}
        title={pile ? `端口损坏标注 · ${pile.displayName}` : '端口损坏标注'}
        subtitle={pile?.suid}
        maxWidthClass="max-w-[440px]"
        onClose={onClose}
      >
        {pile && (
          <>
            <p className="text-xs text-[#6E6E73] leading-relaxed">
              点击端口号切换<strong className="text-[#AB372F] font-medium">「损坏」</strong>
              状态。被标注损坏的端口在前台色条中显示为红色占用状态，用户点击该端口或展开详情时显示「损坏」。
            </p>

            <div className="mt-4">
              <BrokenPortPicker
                portCount={pile.portCount || 12}
                selectedPorts={taggingPorts}
                livePorts={pile.liveStatus?.ports}
                variant="detailed"
                onChange={setTaggingPorts}
              />
            </div>

            {modalError && (
              <p className="mt-3 text-xs text-[#AB372F]">{modalError}</p>
            )}

            <div className="mt-5 pt-3 border-t border-black/[0.06] flex items-center justify-between gap-2 text-xs">
              <div>
                {taggingPorts.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => setTaggingPorts([])}
                    className="text-[#AB372F] hover:underline font-medium"
                  >
                    清空全部损坏标注 ({taggingPorts.length})
                  </button>
                ) : (
                  <span className="text-[#8E8E93]">当前无损坏端口标注</span>
                )}
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-3.5 h-9 rounded-lg border border-black/10 text-[#6E6E73] hover:text-[#161617]"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleSave()}
                  className="px-4 h-9 rounded-lg bg-[#428675] hover:bg-[#387364] disabled:opacity-55 text-white font-medium"
                >
                  {saving ? '保存中...' : '保存标注'}
                </button>
              </div>
            </div>
          </>
        )}
      </AdminModal>
    );
  }
);
PilePortTagModal.displayName = 'PilePortTagModal';
