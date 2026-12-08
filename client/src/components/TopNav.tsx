import React, { useEffect, useState } from 'react';

interface TopNavProps {
  activePage: 'home' | 'map';
  menuExpanded: boolean;
  onToggleMenu: () => void;
  onToggleMapPage: () => void;
  onGoHome: () => void;
}

export const TopNav: React.FC<TopNavProps> = ({
  activePage,
  menuExpanded,
  onToggleMenu,
  onToggleMapPage,
  onGoHome,
}) => {
  const [scrolled, setScrolled] = useState(false);
  const [authTab, setAuthTab] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [verifyCode, setVerifyCode] = useState('');
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    const handleScroll = () => {
      setScrolled(window.scrollY > 8);
    };
    handleScroll();
    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => window.removeEventListener('scroll', handleScroll);
  }, []);

  // 菜单展开时通过拦截触摸/滚轮事件锁定底层滚动（避免设置 body overflow:hidden 导致 iOS Safari 弹出黑色底栏）
  useEffect(() => {
    if (!menuExpanded) {
      setNotice(null);
      return;
    }

    const preventBgScroll = (e: Event) => {
      e.preventDefault();
    };

    window.addEventListener('wheel', preventBgScroll, { passive: false });
    window.addEventListener('touchmove', preventBgScroll, { passive: false });

    return () => {
      window.removeEventListener('wheel', preventBgScroll);
      window.removeEventListener('touchmove', preventBgScroll);
    };
  }, [menuExpanded]);

  // 顶部实色 #161617；下滑后附加 80% 透明度；点击展开后平滑渐实并延伸覆盖完整大视口（100lvh + 安全区）以消除 Safari 底栏断层
  const bgStyle: React.CSSProperties = {
    backgroundColor: menuExpanded
      ? 'rgba(22, 22, 23, 1)'
      : scrolled
      ? 'rgba(22, 22, 23, 0.80)'
      : 'rgba(22, 22, 23, 1)',
    backdropFilter: !menuExpanded && scrolled ? 'saturate(180%) blur(14px)' : 'none',
    WebkitBackdropFilter: !menuExpanded && scrolled ? 'saturate(180%) blur(14px)' : 'none',
    height: menuExpanded ? 'calc(100lvh + env(safe-area-inset-bottom, 0px))' : '48px',
    transition:
      'height 420ms cubic-bezier(0.32, 0.72, 0, 1), background-color 320ms ease, backdrop-filter 320ms ease',
  };

  const handleAuthSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setNotice('账号登录与阿里云邮件验证码服务暂未开放，当前免登录即可查询全部充电桩。');
  };

  return (
    <header className="fixed top-0 left-0 right-0 z-50 overflow-hidden select-none" style={bgStyle}>
      {/* 顶部 48px 导航条 */}
      <div className="relative max-w-[640px] mx-auto h-12 px-4 flex items-center justify-between">
        {/* 左居中标题：展开菜单时平滑渐消 */}
        <button
          type="button"
          onClick={onGoHome}
          className={`text-[15px] font-medium tracking-tight text-white/80 hover:text-white active:text-white transition-all duration-200 ${
            menuExpanded ? 'opacity-0 pointer-events-none' : 'opacity-100 delay-150'
          }`}
        >
          拉煤车主 Tool
        </button>

        {/* 展开菜单置顶居中提示：开发中... */}
        <span
          aria-hidden={!menuExpanded}
          className={`absolute left-1/2 -translate-x-1/2 text-[13px] text-white/55 tracking-wide pointer-events-none transition-opacity ${
            menuExpanded ? 'opacity-100 duration-300 delay-150' : 'opacity-0 duration-150 delay-0'
          }`}
        >
          开发中...
        </span>

        {/* 右居中选项：从右往左依次为【展开菜单】与【地图】 */}
        <div className="flex items-center gap-1">
          {/* 地图切换选项（位于展开按钮左侧，展开菜单时渐消） */}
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

          {/* 最右侧：展开菜单 / 关闭叉号变形按钮 */}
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

      {/* 全屏下拉菜单主体：中间登录与注册，底部居中署名（关闭时快速渐隐，展开时延迟淡入） */}
      <div
        className={`w-full h-[calc(100dvh-48px)] flex flex-col items-center justify-between px-6 transition-all ${
          menuExpanded
            ? 'opacity-100 translate-y-0 duration-300 delay-150 pointer-events-auto'
            : 'opacity-0 -translate-y-3 duration-150 delay-0 pointer-events-none'
        }`}
      >
        <div aria-hidden="true" className="h-4 shrink-0" />

        <div className="w-full max-w-[340px] text-white">
          <div className="flex items-center gap-6 border-b border-white/15 pb-3 mb-6">
            <button
              type="button"
              onClick={() => {
                setAuthTab('login');
                setNotice(null);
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
                setNotice(null);
              }}
              className={`text-[17px] font-medium transition-colors ${
                authTab === 'register' ? 'text-white' : 'text-white/50 hover:text-white/80'
              }`}
            >
              注册
            </button>
          </div>

          <form onSubmit={handleAuthSubmit} className="space-y-4">
            <div>
              <label className="block text-xs text-white/60 mb-1.5">邮箱地址</label>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="name@cumt.edu.cn"
                className="w-full h-10 px-3 bg-white/[0.07] border border-white/15 rounded-lg text-sm text-white placeholder:text-white/30 focus:outline-none focus:border-white/50"
              />
            </div>

            {authTab === 'register' && (
              <div>
                <label className="block text-xs text-white/60 mb-1.5">邮箱验证码</label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={verifyCode}
                    onChange={(e) => setVerifyCode(e.target.value)}
                    placeholder="6 位验证码"
                    className="flex-1 h-10 px-3 bg-white/[0.07] border border-white/15 rounded-lg text-sm text-white placeholder:text-white/30 focus:outline-none focus:border-white/50"
                  />
                  <button
                    type="button"
                    onClick={() => setNotice('阿里云 DirectMail 邮箱验证码接口暂未开放。')}
                    className="px-3 h-10 bg-white/10 hover:bg-white/20 text-xs text-white/90 rounded-lg whitespace-nowrap transition-colors"
                  >
                    发送验证码
                  </button>
                </div>
              </div>
            )}

            <div>
              <label className="block text-xs text-white/60 mb-1.5">密码</label>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={authTab === 'login' ? '请输入登录密码' : '设置 8 位以上登录密码'}
                className="w-full h-10 px-3 bg-white/[0.07] border border-white/15 rounded-lg text-sm text-white placeholder:text-white/30 focus:outline-none focus:border-white/50"
              />
            </div>

            {notice && (
              <p className="text-xs leading-relaxed text-[#007AFF] bg-[#007AFF]/15 px-3 py-2 rounded-lg">
                {notice}
              </p>
            )}

            <button
              type="submit"
              className="w-full h-10 mt-2 rounded-lg bg-[#428675] hover:bg-[#387364] active:opacity-90 text-sm font-medium text-white transition-colors"
            >
              {authTab === 'login' ? '邮箱登录' : '验证并注册'}
            </button>
          </form>
        </div>

        <footer
          style={{ paddingBottom: 'max(24px, calc(env(safe-area-inset-bottom, 0px) + 16px))' }}
          className="w-full pt-4 text-center text-[12px] text-white/45 tracking-wide shrink-0"
        >
          由 TermiQue 开发
        </footer>
      </div>
    </header>
  );
};
