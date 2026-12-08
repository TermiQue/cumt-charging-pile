矿大充电桩查询、专属设备库与实时网页看板

一、网页实时看板（支持南湖 51 台 + 文昌 56 台、实时空位地图联动、浮充将满识别与空位提醒）：
  1. 本地并发加速模式（推荐，仅依赖 Python 3 标准库）：
     python3 dashboard_server.py                  # 启动本地服务：http://127.0.0.1:8765
     python3 dashboard_server.py --open           # 启动并自动在默认浏览器中打开
     python3 dashboard_server.py --port 9000      # 自定义端口
  2. 纯静态零服务模式：
     直接用浏览器打开 web/index.html，或将 web/ 目录部署到任意静态网站托管，前端会自动切换为浏览器并发直连模式。

二、命令行实时查询（仅依赖 Python 3 标准库，无需 token）：
  python3 charging_query.py                        # 默认并发查询南湖校区全部 51 台设备
  python3 charging_query.py --campus wc            # 查询文昌校区全部 56 台设备
  python3 charging_query.py --campus all           # 查询两校区全部 107 台设备
  python3 charging_query.py --region 兰苑 桃苑     # 按分区筛选（南湖：兰苑/竹苑/松苑/桃苑/生活/学院/东门/矿科；文昌：教学/宿舍/生活/家属区）
  python3 charging_query.py --search 研三 博4      # 按名称或新旧别名（如 研三/兰3、公教/博4、东门）模糊搜索
  python3 charging_query.py --free-only            # 仅展示有空闲端口的充电桩及空闲插口
  python3 charging_query.py --list                 # 查看本地匹配的充电桩目录（不发起网络请求）
  python3 charging_query.py --json                 # 输出 JSON 格式
  python3 charging_query.py --suid 401013031410760 # 指定一个或多个二维码编号查询

三、设备库构建与校对更新（严格仅保留矿大校区设备，自动剔除一切非矿大桩信息）：
  python3 build_device_catalog.py --refresh-devices      # 在线刷新全部 107 台矿大设备的后台信息
  python3 build_device_catalog.py --suid 401013031410760 # 补充核验新二维码编号
  python3 build_device_catalog.py --range START..END     # 扫描新号段（仅筛选保留矿大设备）
  python3 build_device_catalog.py --reclassify-only      # 仅对本地矿大设备库重新分类与导出

四、目录说明：
  web/        中国矿业大学充电桩实时网页看板前端（无第三方 CDN 依赖，内网/校园网即开即用）。
  data/       矿大专属充电桩设备库（共 107 台、1,284 个端口：南湖校区 51 台、文昌校区 56 台，不含任何非矿大设备），
              融合了来点电后台字段与 YL13YE/cumt_charge_status、hdh0/where-can-charge、cdz.cumtlive.com 的实地命名及分区。
  reference/  多维特征复核与开源项目交叉核对报告（含补齐的 7 个缺失/误标 suid、1 台换新设备及 9 台已停用历史桩说明），
              以及南湖校区高清充电桩分布图（nanhu_charging_map.png/.svg）与纯净无标注底图（nanhu_campus_basemap.png/.svg）。
  archive/    早期矿大校区核实记录与状态快照，日常查询以 data/ 中的最新设备库为准。
