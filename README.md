# 拉煤车主 Tool

中国矿业大学（南湖校区 51 台 / 文昌校区 56 台）电动自行车充电桩高并发按需实时查询系统（线上域名：[https://cdz.termique.top](https://cdz.termique.top)），兼顾移动端单手触控与 PC 桌面端平铺双栏体验。

## 核心架构特性

- **多用户高并发缓冲与合并（Singleflight + 5s 单桩缓冲）**：
  - 单座充电桩内置 **5 秒硬缓冲窗口**（`UPSTREAM_PILE_BUFFER_MS=5000`），5 秒内多用户的全部并发请求（懒加载、心跳、手动刷新）直接 `O(1)` 共享同一缓冲结果，零重复上游查询。
  - 缓冲过期瞬间的并发穿透通过 **Singleflight 在途 Promise 合并** 聚为单次请求，配合有界队列 `AsyncSemaphore` 与最近有效状态回退（Last-Known-Good Fallback），防止上游抖动引发雪崩。
- **双端自适应纯白平铺设计**：
  - **移动端（`< 1024px`）**：单列极简手风琴展开、视口顶部平滑锁定、12 路端口横向滑动擦选、全屏组团地图上滑面板（66px 大热区手柄、展开详情自动缩图至 12%）。
  - **PC 桌面端（`>= 1024px`）**：1260px 纯白平铺双栏（左列表鼠标悬停零点击端口预览 + 右粘性实时详情/校区组团概览分栏）、全屏地图右侧可调宽抽屉、左上缩放/全图复位控件以及 `/`、`Esc` 键盘快捷键。
- **高性能存储与高内聚分层**：
  - 服务端划分为 `domain/`（地理与组团纯逻辑）、`db/database.ts`（连接池、事务与幂等覆盖索引迁移）、`db/pileRepository.ts`（零 SQL 往返内存预索引目录）、`db/authRepository.ts`（身份鉴权与 15s 会话缓存）、`db/userActivityRepository.ts`（单条批量 SQL 原子更新置顶、搜索历史与 14 天半衰期频率分值）。
  - 前端拆分为 `React.memo` 隔离组件、全局仅 2 个实例的共享 `IntersectionObserver` 单例池以及按需分包的矢量地图数据块。

## 目录结构

- `client/`：React 18 + TypeScript + Tailwind CSS 前端工程
- `server/`：Node.js + TypeScript + MySQL 8 后端服务
- `help.md`：使用帮助与网站信息 Markdown 文档（替换或修改后服务端热更新即时生效）
- `deploy/`：Nginx 域名规范化与 Keep-Alive 反向代理配置，以及 Let's Encrypt 域名/IP 双证书自动续期服务
- `demo/`：早期原型脚本与设备核验归档
- `design.md`：产品交互与系统架构设计规范

## 构建与运行

```bash
npm run install:all
npm run build
npm start
```
