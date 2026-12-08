#!/usr/bin/env python3
"""查询中国矿业大学充电桩实时状态（默认南湖 51 台，可选文昌 56 台或全部 107 台，支持按分区/关键词筛选，无需 token）。"""
import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import sys
from urllib.error import URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

CATALOG_PATH = Path(__file__).resolve().parent / 'data' / 'campus_device_catalog.json'

FALLBACK_ENTRIES = [
    # 南湖校区（51 台）
    ('401011062900007', 'nh', '兰苑', '兰3北（西）', ['研三楼北侧（西2）']),
    ('401011062900001', 'nh', '兰苑', '兰3北（中西）', ['研三楼北侧（西1）']),
    ('401011062900468', 'nh', '兰苑', '兰3北（中东）', ['研三楼北侧（东1）']),
    ('401011062900462', 'nh', '兰苑', '兰3北（东）', ['研三楼北侧（东2）']),
    ('401013031410773', 'nh', '兰苑', '兰3车棚北（西）', ['研三车棚北（西）']),
    ('401013031410760', 'nh', '兰苑', '兰3车棚北（中）', ['研三车棚北（中）']),
    ('401013031410774', 'nh', '兰苑', '兰3车棚北（东）', ['研三车棚北（东）']),
    ('401011062900478', 'nh', '竹苑', '竹3北（西）', ['竹3北侧（西）']),
    ('401014031100426', 'nh', '竹苑', '竹3北（中东）', ['竹3北侧（东1）']),
    ('401014031100498', 'nh', '竹苑', '竹3北（东）', ['竹3北侧（东1）']),
    ('401011062900458', 'nh', '松苑', '松4南/杏1东（西）', ['松4南侧']),
    ('401011082500300', 'nh', '松苑', '松4南/杏1东（中西）', ['松4南侧（东）']),
    ('401015030700120', 'nh', '松苑', '松4南/杏1东（中东）', ['松4南侧']),
    ('401015032100780', 'nh', '松苑', '松4南/杏1东（东）', ['松4南侧']),
    ('401015030700117', 'nh', '桃苑', '桃2北（西）', ['桃2北侧']),
    ('401012050600079', 'nh', '桃苑', '桃3东（北）', ['桃3东侧（北）']),
    ('401012011800018', 'nh', '桃苑', '桃3东（南）', ['桃3东侧']),
    ('401012011800024', 'nh', '桃苑', '桃5东（北）', ['桃5东侧']),
    ('401015032100777', 'nh', '桃苑', '桃5东（南）', ['桃5东侧']),
    ('401011062900460', 'nh', '生活', '三食堂南侧（西）', ['三食堂南侧']),
    ('401011062900472', 'nh', '生活', '三食堂南侧（东）', []),
    ('401011062900003', 'nh', '生活', '校医院南（北）', ['南湖校医院南侧']),
    ('401011062900442', 'nh', '生活', '校医院南（南）', ['南湖校医院（南）']),
    ('401013040300598', 'nh', '生活', '博4南（东）', ['公教中心（南）']),
    ('401013040300520', 'nh', '生活', '博4南（西）', ['公教中心（南）']),
    ('401011062900022', 'nh', '学院', '行健楼东南侧', ['行健楼南侧']),
    ('401011062900440', 'nh', '学院', '化工学院南', ['化工学院南侧']),
    ('401012011800016', 'nh', '学院', '信控学院北门', ['信电学院北门']),
    ('401014010200717', 'nh', '学院', '材料与物理学院', []),
    ('401013040300610', 'nh', '学院', '机电学院1', ['机电学院']),
    ('401013040300546', 'nh', '学院', '机电学院2', ['机电学院']),
    ('401012011800010', 'nh', '学院', '机电学院南', ['机电学院南侧']),
    ('401012050600017', 'nh', '学院', '环测学院东（北）', ['环测学院东侧']),
    ('401013040300519', 'nh', '学院', '环测学院东（南）', ['环测学院东侧']),
    ('401012050600080', 'nh', '学院', '人文学院西（北）', ['人文学院西侧（北）']),
    ('401012011800030', 'nh', '学院', '人文学院西（南）', ['人文学院西侧']),
    ('401015032100775', 'nh', '东门', '东门停车场（南2号）', ['行健楼南侧']),
    ('401015032100776', 'nh', '东门', '东门停车场（北3号）', ['行健楼南侧']),
    ('401015032100779', 'nh', '东门', '东门停车场（北4号）', ['行健楼南侧']),
    ('401011062900024', 'nh', '矿科', '矿科中心广场（西）', ['矿科中心西侧']),
    ('401012011800020', 'nh', '矿科', '矿科中心广场（北）', ['矿科西停车场']),
    ('401013091100131', 'nh', '矿科', '矿科西停车场（南）', ['矿科西停车场']),
    ('401013091100132', 'nh', '矿科', '矿科西停车场（中南）', ['矿科西停车场']),
    ('401013091100155', 'nh', '矿科', '矿科西停车场（北）', ['矿科西停车场']),
    ('401013091100144', 'nh', '矿科', '矿科西停车场（中北）', ['矿科西停车场']),
    ('401014031100078', 'nh', '矿科', '矿科北（东东）', ['矿科北']),
    ('401014031100425', 'nh', '矿科', '矿科北（东）', ['矿科北']),
    ('401014031100047', 'nh', '矿科', '矿科北（中东）', ['矿科北']),
    ('401014031100061', 'nh', '矿科', '矿科北（中西）', ['矿科北']),
    ('401014031100264', 'nh', '矿科', '矿科北（西）', ['矿科北']),
    ('401014031100077', 'nh', '矿科', '矿科北（西西）', ['矿科北']),
    # 文昌校区（56 台）
    ('401013031411401', 'wc', '教学', '教4南（东）', ['教4南']),
    ('401013031411150', 'wc', '教学', '教4南（中东）', ['教4南']),
    ('401013031411402', 'wc', '教学', '教4南（中西）', ['教4南']),
    ('401013031411250', 'wc', '教学', '教4南（西）', ['教4南']),
    ('401013040300042', 'wc', '教学', '教5东侧（北）', ['教5东侧']),
    ('401013031411443', 'wc', '教学', '教5东侧（中）', ['教5东侧']),
    ('401013040300163', 'wc', '教学', '教5东侧（南）', ['教5东侧']),
    ('401013040300200', 'wc', '教学', '图书馆南侧（文昌）', []),
    ('401013040300626', 'wc', '宿舍', '学1前', []),
    ('401011062900454', 'wc', '宿舍', '学7西侧', []),
    ('401013091100156', 'wc', '宿舍', '学10', []),
    ('401014010200676', 'wc', '宿舍', '学11', []),
    ('401013040300055', 'wc', '宿舍', '学13北（1号机）', ['学13北']),
    ('401013031411391', 'wc', '宿舍', '学13北（2号机）', ['学13北']),
    ('401013040300164', 'wc', '宿舍', '学15车棚', []),
    ('401013040300612', 'wc', '宿舍', '学15西侧', ['学15车棚']),
    ('401013040300625', 'wc', '宿舍', '学16', []),
    ('401012050600083', 'wc', '宿舍', '学21', []),
    ('401013032700035', 'wc', '生活', '文昌篮球场（西南）', ['文昌篮球场']),
    ('401013032700049', 'wc', '生活', '文昌篮球场（中西北）', ['文昌篮球场']),
    ('401013032700036', 'wc', '生活', '文昌篮球场（中东南）', ['文昌篮球场']),
    ('401013032700050', 'wc', '生活', '文昌篮球场（东南）', ['文昌篮球场']),
    ('401013032700007', 'wc', '生活', '文昌篮球场（中东北）', ['文昌篮球场']),
    ('401013040300004', 'wc', '生活', '文昌篮球场（东北）', ['文昌篮球场']),
    ('401013040300611', 'wc', '生活', '文昌篮球场（西北）', ['文昌篮球场']),
    ('401013040300601', 'wc', '生活', '文昌篮球场（中西南）', ['文昌篮球场']),
    ('401011062900465', 'wc', '生活', '文昌篮球场（9号机）', ['文昌篮球场']),
    ('401014031100036', 'wc', '生活', '文昌篮球场（10号机）', ['文昌篮球场']),
    ('401014031100018', 'wc', '生活', '文昌篮球场（11号机）', ['文昌篮球场']),
    ('401014010200501', 'wc', '生活', '体育馆南停车场', []),
    ('401012011800014', 'wc', '生活', '徐海学院北广场', []),
    ('401011062900020', 'wc', '家属区', '家属区育超市西侧', []),
    ('401011062900474', 'wc', '家属区', '小高层5号楼北侧', []),
    ('401012050600082', 'wc', '家属区', '单3车棚', []),
    ('401011062900456', 'wc', '家属区', '青4楼南侧', []),
    ('401012050600022', 'wc', '家属区', '青6楼', []),
    ('401014031100048', 'wc', '家属区', 'G4楼', []),
    ('401014031100145', 'wc', '家属区', 'G6楼', []),
    ('401014031100217', 'wc', '家属区', 'G7楼', []),
    ('401014010200718', 'wc', '家属区', 'G8楼', []),
    ('401013031411471', 'wc', '家属区', '东2楼', []),
    ('401013031411385', 'wc', '家属区', '东6楼', []),
    ('401013031411111', 'wc', '家属区', '东8楼', []),
    ('401013031411227', 'wc', '家属区', '东10楼', []),
    ('401014031100263', 'wc', '家属区', '东28', []),
    ('401014031100062', 'wc', '家属区', '东29', []),
    ('401014031100146', 'wc', '家属区', '东30', []),
    ('401013031411140', 'wc', '家属区', '东31', []),
    ('401014010200655', 'wc', '家属区', '西3', []),
    ('401011062900452', 'wc', '家属区', '西7楼东北侧', []),
    ('401014031100195', 'wc', '家属区', '西9', []),
    ('401014031100239', 'wc', '家属区', '西11', []),
    ('401014031100435', 'wc', '家属区', '西19', []),
    ('401014010200656', 'wc', '家属区', '西20', []),
    ('401014031100240', 'wc', '家属区', '西27', []),
    ('401014031100148', 'wc', '家属区', '西28', []),
]


def load_campus_entries():
    if CATALOG_PATH.exists():
        try:
            with open(CATALOG_PATH, encoding='utf-8') as f:
                data = json.load(f)
            entries = []
            for item in data.get('devices', []):
                code = (item.get('classification') or {}).get('campus_code') or item.get('campus_code')
                suid = item.get('suid')
                if code in ('nh', 'wc') and suid:
                    disp = item.get('display_name') or item.get('name') or suid
                    raw = item.get('name') or disp
                    aliases = item.get('aliases') or list(dict.fromkeys([disp, raw]))
                    entries.append({
                        'suid': suid,
                        'device_id': item.get('device_id'),
                        'campus_code': code,
                        'campus': '南湖校区' if code == 'nh' else '文昌校区',
                        'region': item.get('region') or '未分区',
                        'name': disp,
                        'backend_name': raw,
                        'aliases': aliases,
                    })
            if entries:
                return entries
        except (OSError, ValueError, KeyError, TypeError):
            pass
    return [
        {
            'suid': suid,
            'device_id': None,
            'campus_code': code,
            'campus': '南湖校区' if code == 'nh' else '文昌校区',
            'region': region,
            'name': disp,
            'backend_name': aliases[0] if aliases else disp,
            'aliases': [disp] + list(aliases),
        }
        for suid, code, region, disp, aliases in FALLBACK_ENTRIES
    ]


CATALOG_ENTRIES = load_campus_entries()
ENTRY_BY_SUID = {e['suid']: e for e in CATALOG_ENTRIES}
CAMPUS_DEVICES = {
    'nh': {e['suid']: e['name'] for e in CATALOG_ENTRIES if e['campus_code'] == 'nh'},
    'wc': {e['suid']: e['name'] for e in CATALOG_ENTRIES if e['campus_code'] == 'wc'},
}
DEVICES = dict(CAMPUS_DEVICES['nh'])

BEIJING = timezone(timedelta(hours=8))
FAULTS = ('flag_over_load', 'flag_over_current', 'flag_over_temperature')


def format_time(timestamp):
    return datetime.fromtimestamp(timestamp, BEIJING).isoformat(timespec='seconds') if timestamp else None


def duration(minutes):
    if minutes is None:
        return '—'
    hours, mins = divmod(int(minutes), 60)
    return ('%d小时' % hours if hours else '') + '%d分钟' % mins


def summarize(device, suid):
    ports = device['port_list']
    if isinstance(ports, str):
        ports = json.loads(ports)
    if not isinstance(ports, list) or not ports:
        raise ValueError('接口未返回端口列表')
    details = []
    for p in sorted(ports, key=lambda p: p['port_index']):
        state = {0: '空闲', 1: '充电中'}.get(p.get('charge_status'), '未知')
        if device.get('online_status') != 1 or p.get('online') != 1:
            state = '离线或未知'
        elif any(p.get(k) for k in FAULTS):
            state = '故障'
        minutes = p.get('time_consumed') if state == '充电中' else None
        details.append(dict(
            port=p['port_index'] + 1,
            state=state,
            power_w=p.get('power'),
            charge_minutes=minutes,
            charge_duration=duration(minutes) if minutes is not None else None,
            last_reported_at=format_time(p.get('last_active_time')),
        ))
    meta = ENTRY_BY_SUID.get(suid) or {}
    return dict(
        suid=suid,
        device_id=device.get('id'),
        campus=meta.get('campus'),
        region=meta.get('region'),
        name=meta.get('name') or device.get('station_name') or suid,
        backend_name=device.get('station_name'),
        queried_at=datetime.now(BEIJING).isoformat(timespec='seconds'),
        online=device.get('online_status') == 1,
        port_count=len(details),
        free_ports=[p['port'] for p in details if p['state'] == '空闲'],
        unavailable_ports=[p['port'] for p in details if p['state'] not in ('空闲', '充电中')],
        ports=details,
    )


def query(suid):
    data = urlencode(dict(client_id=1, app_id='dd', base_app_uid='dd', suid=suid))
    request = Request('https://api.powerliber.com/client/1/device/detail',
                      data=data.encode(), method='POST')
    with urlopen(request, timeout=20) as response:
        body = json.load(response)
    if body.get('code') != 0:
        raise ValueError('接口返回错误码：%s' % body.get('code'))
    return summarize(body['data']['device'], suid)


def select_entries(campus, regions=None, keywords=None):
    pool = [
        e for e in CATALOG_ENTRIES
        if campus == 'all' or e['campus_code'] == campus
    ]
    if regions:
        pool = [
            e for e in pool
            if any(r in (e.get('region') or '') or (e.get('region') or '') in r for r in regions)
        ]
    if keywords:
        lowered = [k.lower() for k in keywords]
        filtered = []
        for e in pool:
            haystack = ' '.join([
                e['suid'],
                str(e.get('device_id') or ''),
                e.get('campus') or '',
                e.get('region') or '',
                e.get('name') or '',
                e.get('backend_name') or '',
                ' '.join(e.get('aliases') or []),
            ]).lower()
            if any(k in haystack for k in lowered):
                filtered.append(e)
        pool = filtered
    return pool


def query_one(suid, free_only):
    try:
        result = query(suid)
        if free_only:
            result['ports'] = [p for p in result['ports'] if p['state'] == '空闲']
        return result
    except (URLError, ValueError, KeyError, TypeError, TimeoutError, OSError) as error:
        return dict(suid=suid, error=str(error))


def main():
    nh_cnt = len(CAMPUS_DEVICES['nh'])
    wc_cnt = len(CAMPUS_DEVICES['wc'])
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--campus', choices=('nh', 'wc', 'all'), default='nh',
                        help='查询校区：nh=南湖（默认，%d台）、wc=文昌（%d台）、all=全部（%d台）' % (
                            nh_cnt, wc_cnt, nh_cnt + wc_cnt))
    parser.add_argument('--region', nargs='+',
                        help='按分区筛选（南湖：兰苑/竹苑/松苑/桃苑/生活/学院/东门/矿科；文昌：教学/宿舍/生活/家属区）')
    parser.add_argument('--search', nargs='+',
                        help='按名称、别名（如 研三 / 兰3 / 博4 / 公教 / 东门）、suid 或 device_id 模糊筛选')
    parser.add_argument('--suid', nargs='+', help='直接指定一个或多个二维码编号（覆盖 --campus/--region/--search）')
    parser.add_argument('--list', action='store_true', help='仅列出本地匹配的矿大充电桩目录，不发起在线请求')
    parser.add_argument('--json', action='store_true', help='输出 JSON')
    parser.add_argument('--free-only', action='store_true', help='仅展示存在空闲端口的充电桩及其空闲端口明细')
    parser.add_argument('--workers', type=int, default=12, help='并发查询线程数（默认 12）')
    args = parser.parse_args()

    if args.suid:
        target_suids = list(dict.fromkeys(args.suid))
        matched_entries = [ENTRY_BY_SUID.get(s, {'suid': s, 'name': s, 'region': None, 'campus': None}) for s in target_suids]
    else:
        matched_entries = select_entries(args.campus, args.region, args.search)
        target_suids = [e['suid'] for e in matched_entries]

    if not target_suids:
        print('未匹配到符合筛选条件的矿大充电桩。', file=sys.stderr)
        return 1

    if args.list:
        if args.json:
            print(json.dumps(matched_entries, ensure_ascii=False, indent=2))
        else:
            for e in matched_entries:
                alias_str = ('（后台名：%s）' % e['backend_name']) if e.get('backend_name') and e['backend_name'] != e['name'] else ''
                print('%s  [%s·%s] %s%s' % (
                    e['suid'], e.get('campus') or '未知', e.get('region') or '—', e['name'], alias_str
                ))
            print('\n共 %d 台设备。' % len(matched_entries))
        return 0

    workers = max(1, min(args.workers, len(target_suids)))
    with ThreadPoolExecutor(max_workers=workers) as executor:
        results = list(executor.map(lambda s: query_one(s, args.free_only), target_suids))

    if args.json:
        out = [r for r in results if ('error' in r or not args.free_only or r.get('free_ports'))]
        print(json.dumps(out, ensure_ascii=False, indent=2))
    else:
        shown = 0
        total_free_ports = 0
        for r in results:
            if 'error' in r:
                print('%s：查询失败（%s）' % (r['suid'], r['error']))
                shown += 1
                continue
            total_free_ports += len(r['free_ports'])
            if args.free_only and not r['free_ports']:
                continue
            shown += 1
            prefix = ('[%s] ' % r['region']) if r.get('region') else ''
            print('\n%s%s（%s） 空闲端口：%s' % (
                prefix, r['name'], r['suid'], '、'.join(map(str, r['free_ports'])) or '无'
            ))
            if r['ports']:
                print('端口  状态         功率(W)  已充电时长     最后上报时间（北京时间）')
                for p in r['ports']:
                    power = '—' if p['power_w'] is None else str(p['power_w'])
                    print('%2d    %-6s  %7s  %-10s  %s' % (
                        p['port'], p['state'], power, p['charge_duration'] or '—', p['last_reported_at'] or '未知'
                    ))
        print('\n已查询 %d 台充电桩（当前合计空闲端口 %d 个）。空闲指接口显示在线且未充电，请结合上报时间及现场情况判断。' % (
            len(results), total_free_ports
        ))
    return int(any('error' in r for r in results))


if __name__ == '__main__':
    sys.exit(main())
