import React from 'react';

interface MapPagePlaceholderProps {
  onBackHome: () => void;
}

export const MapPagePlaceholder: React.FC<MapPagePlaceholderProps> = ({ onBackHome }) => {
  return (
    <section className="min-h-[calc(100dvh-48px)] bg-white flex flex-col items-center justify-center px-6 text-center">
      <div className="w-11 h-11 rounded-full bg-black/[0.04] flex items-center justify-center text-[#8E8E93] mb-4">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
          <polygon points="3 6 9 3 15 6 21 3 21 18 15 21 9 18 3 21" />
          <line x1="9" y1="3" x2="9" y2="18" />
          <line x1="15" y1="6" x2="15" y2="21" />
        </svg>
      </div>
      <h1 className="text-[16px] font-medium text-[#161617]">区域地图模式开发中</h1>
      <p className="mt-1.5 text-[13px] text-[#8E8E93] max-w-[280px] leading-relaxed">
        独立地图页将支持按校区片区点击筛选该区域全部充电桩。当前可在列表页点击各桩右侧三点查看局部小地图。
      </p>
      <button
        type="button"
        onClick={onBackHome}
        className="mt-6 px-4 h-9 rounded-[10px] bg-[#161617] text-white text-[13px] font-medium active:scale-95 transition"
      >
        返回充电桩列表
      </button>
    </section>
  );
};
