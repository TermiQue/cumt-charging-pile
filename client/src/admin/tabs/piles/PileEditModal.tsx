import React, { useEffect, useState } from 'react';
import { CampusCode } from '../../../types';
import { updateAdminPileApi } from '../../adminApi';
import { AdminPileItem } from '../../adminTypes';
import { AdminModal } from '../../components/AdminModal';
import { BrokenPortPicker } from './BrokenPortPicker';
import { UpdatedAdminPilePayload } from './PilePortTagModal';

interface PileEditModalProps {
  pile: AdminPileItem | null;
  onClose: () => void;
  onSaved: (suid: string, updated: UpdatedAdminPilePayload, noticeText: string) => void;
}

export const PileEditModal: React.FC<PileEditModalProps> = React.memo(
  ({ pile, onClose, onSaved }) => {
    const [displayName, setDisplayName] = useState('');
    const [regionName, setRegionName] = useState('');
    const [campusCode, setCampusCode] = useState<CampusCode>('nh');
    const [lng, setLng] = useState('');
    const [lat, setLat] = useState('');
    const [mapX, setMapX] = useState('');
    const [mapY, setMapY] = useState('');
    const [isActive, setIsActive] = useState(true);
    const [brokenPorts, setBrokenPorts] = useState<number[]>([]);
    const [saving, setSaving] = useState(false);
    const [modalError, setModalError] = useState<string | null>(null);

    useEffect(() => {
      if (pile) {
        setDisplayName(pile.displayName);
        setRegionName(pile.regionName);
        setCampusCode(pile.campusCode);
        setLng(String(pile.longitude));
        setLat(String(pile.latitude));
        setMapX(String(pile.mapX));
        setMapY(String(pile.mapY));
        setIsActive(pile.isActive);
        setBrokenPorts((pile.brokenPorts || []).slice().sort((a, b) => a - b));
        setModalError(null);
      }
    }, [pile]);

    const handleSubmit = async (e: React.FormEvent) => {
      e.preventDefault();
      if (!pile || saving) return;
      setSaving(true);
      setModalError(null);

      try {
        const res = await updateAdminPileApi(pile.suid, {
          displayName: displayName.trim(),
          regionName: regionName.trim(),
          campusCode,
          longitude: Number(lng),
          latitude: Number(lat),
          mapX: Number(mapX),
          mapY: Number(mapY),
          isActive,
          brokenPorts,
        });
        onSaved(
          pile.suid,
          res.pile,
          `已保存「${res.pile.displayName}」台账与端口状态更新，前台已即时生效`
        );
      } catch (err) {
        setModalError(err instanceof Error ? err.message : '保存充电桩修改失败');
      } finally {
        setSaving(false);
      }
    };

    return (
      <AdminModal
        open={Boolean(pile)}
        title="编辑充电桩台账"
        subtitle={pile?.suid}
        maxWidthClass="max-w-[480px]"
        onClose={onClose}
      >
        {pile && (
          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3.5 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[#6E6E73] mb-1">前台显示名称</label>
                <input
                  type="text"
                  required
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  className="w-full h-9 px-3 rounded-lg border border-black/15 focus:border-[#161617] focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-[#6E6E73] mb-1">所属区域组名</label>
                <input
                  type="text"
                  required
                  value={regionName}
                  onChange={(e) => setRegionName(e.target.value)}
                  className="w-full h-9 px-3 rounded-lg border border-black/15 focus:border-[#161617] focus:outline-none"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[#6E6E73] mb-1">所属校区</label>
                <select
                  value={campusCode}
                  onChange={(e) => setCampusCode(e.target.value as CampusCode)}
                  className="w-full h-9 px-2.5 rounded-lg border border-black/15 bg-white focus:border-[#161617] focus:outline-none"
                >
                  <option value="nh">南湖校区 (nh)</option>
                  <option value="wc">文昌校区 (wc)</option>
                </select>
              </div>
              <div>
                <label className="block text-[#6E6E73] mb-1">前台可见状态</label>
                <select
                  value={isActive ? '1' : '0'}
                  onChange={(e) => setIsActive(e.target.value === '1')}
                  className="w-full h-9 px-2.5 rounded-lg border border-black/15 bg-white focus:border-[#161617] focus:outline-none"
                >
                  <option value="1">启用（前台正常显示）</option>
                  <option value="0">停用（前台隐藏）</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[#6E6E73] mb-1">经度 (Longitude)</label>
                <input
                  type="number"
                  step="0.000001"
                  required
                  value={lng}
                  onChange={(e) => setLng(e.target.value)}
                  className="w-full h-9 px-3 rounded-lg border border-black/15 focus:border-[#161617] focus:outline-none tabular-nums"
                />
              </div>
              <div>
                <label className="block text-[#6E6E73] mb-1">纬度 (Latitude)</label>
                <input
                  type="number"
                  step="0.000001"
                  required
                  value={lat}
                  onChange={(e) => setLat(e.target.value)}
                  className="w-full h-9 px-3 rounded-lg border border-black/15 focus:border-[#161617] focus:outline-none tabular-nums"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[#6E6E73] mb-1">矢量地图 X (map_x)</label>
                <input
                  type="number"
                  step="0.1"
                  required
                  value={mapX}
                  onChange={(e) => setMapX(e.target.value)}
                  className="w-full h-9 px-3 rounded-lg border border-black/15 focus:border-[#161617] focus:outline-none tabular-nums"
                />
              </div>
              <div>
                <label className="block text-[#6E6E73] mb-1">矢量地图 Y (map_y)</label>
                <input
                  type="number"
                  step="0.1"
                  required
                  value={mapY}
                  onChange={(e) => setMapY(e.target.value)}
                  className="w-full h-9 px-3 rounded-lg border border-black/15 focus:border-[#161617] focus:outline-none tabular-nums"
                />
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="text-[#6E6E73]">
                  损坏端口标注（点击切换，前台显示占用/点击显示损坏）
                </label>
                {brokenPorts.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setBrokenPorts([])}
                    className="text-[11px] text-[#AB372F] hover:underline"
                  >
                    清空
                  </button>
                )}
              </div>
              <BrokenPortPicker
                portCount={pile.portCount || 12}
                selectedPorts={brokenPorts}
                variant="compact"
                onChange={setBrokenPorts}
              />
            </div>

            {modalError && <p className="text-xs text-[#AB372F]">{modalError}</p>}

            <div className="pt-2 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-3.5 h-9 rounded-lg border border-black/10 text-[#6E6E73] hover:text-[#161617]"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-4 h-9 rounded-lg bg-[#428675] hover:bg-[#387364] disabled:opacity-55 text-white font-medium"
              >
                {saving ? '保存中...' : '保存并立即生效'}
              </button>
            </div>
          </form>
        )}
      </AdminModal>
    );
  }
);
PileEditModal.displayName = 'PileEditModal';
