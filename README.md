# 拉煤车主 Tool

面向移动端优化的中国矿业大学（南湖校区 51 台 / 文昌校区 56 台）电动自行车充电桩实时查询系统。

## 架构特性

- **主题与交互**：纯白平铺分栏（无卡片设计）、边缘渐消分割线、12 路支持横向滑动的竖向三态色条（`#428675` 可用 / `#AB372F` 占用 / `#007AFF` 将满）、`#161617` 滚动半透明顶栏与全屏下拉菜单过渡动画。
- **并发与按需懒加载**：
  - 服务端无后台空闲轮询（无访问零请求），内置 `AsyncSemaphore` 严格控制上游并发上限。
  - 前端基于双 `IntersectionObserver` 仅请求当前可见列表与预加载缓冲窗口内的充电桩，并在页面前台可见时按心跳间隔刷新当前可见项。
- **定位与双校区切换**：首次进入及手动刷新时单次获取 WGS-84 定位，自动进入最近校区并按距离排序（定位失败自动降级为拼音字母序），左下角提供南湖/文昌半圆角矩形切换，右下角提供联动刷新按钮。
- **技术栈**：React 18 + TypeScript + Tailwind CSS（前端） / Node.js + TypeScript + Express（后端） / MySQL 8（数据库） / Nginx（反向代理与静态加速）。

## 目录结构

- `client/`：React + TypeScript + Tailwind CSS 前端工程
- `server/`：Node.js + TypeScript + MySQL 后端服务（含 `TRACE`～`FATAL` 七级日志与数据库自动迁移）
- `deploy/`：生产环境 Nginx HTTPS 配置与公信 IP SSL 证书自动签发续期组件
- `demo/`：早期原型脚本、设备核验报告与参考底图归档
- `design.md`：产品交互与系统架构设计规范

## 构建与运行

```bash
# 1. 安装前后端依赖并执行生产构建
npm run install:all
npm run build

# 2. 配置 server/.env（参考 server/.env.example）与独立密钥文件 server/secrets.config.json（参考 server/secrets.config.example.json，已加入 .gitignore），启动生产服务
npm start
```
