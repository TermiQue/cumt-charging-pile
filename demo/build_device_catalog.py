#!/usr/bin/env python3
"""构建中国矿业大学（南湖/文昌校区）专属充电桩设备库，融合多维特征识别与开源项目交叉核验，不保留任何非矿大桩信息。"""
import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import re
import sys
import time
from urllib.error import URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parent
DATA_DIR = ROOT / 'data'
REF_DIR = ROOT / 'reference'

FULL_CATALOG_JSON = DATA_DIR / 'charging_device_catalog.json'
FULL_CATALOG_TXT = DATA_DIR / 'charging_device_catalog.txt'
CAMPUS_CATALOG_JSON = DATA_DIR / 'campus_device_catalog.json'
CAMPUS_CATALOG_TXT = DATA_DIR / 'campus_device_catalog.txt'
OVERRIDES_JSON = DATA_DIR / 'campus_classification_overrides.json'
PUBLIC_STATIONS_JSON = REF_DIR / 'campus_charging_stations.json'
AUDIT_JSON = REF_DIR / 'campus_device_audit.json'
AUDIT_TXT = REF_DIR / 'campus_device_audit.txt'

API_URL = 'https://api.powerliber.com/client/1/device/detail'
BEIJING = timezone(timedelta(hours=8))

# 运营商与矿大高校校区权威机构编号（不含矿大附中 11671、徐海学院符离大道新校区 42718、徐州地铁 39611 等非本部/文昌校区单位）
CHENGPENG_OPERATOR_ID = 12287
CUMT_UNIVERSITY_ORG_IDS = {
    9796: ('中国矿业大学', None),
    30080: ('文昌家属区', 'wc'),
    32562: ('徐海学院', 'wc'),
}
EXCLUDED_NON_CAMPUS_ORG_IDS = {
    11671: '矿大附中',
    42718: '徐海学院新校区',
    39611: '徐州地铁充电',
}

# 南湖与文昌校区真实地理围栏（兼容 WGS-84 与 GCJ-02 偏移）
NANHU_BOUNDS = (117.129, 117.158, 34.205, 34.226)
WENCHANG_BOUNDS = (117.192, 117.216, 34.209, 34.233)

AFFILIATED_RE = re.compile(r'(矿大附中|附属中学|附属小学|矿大附小|附属幼儿园|新校区)')
NANHU_LANDMARK_RE = re.compile(
    r'(南湖|研[一二三123]|松[1-6]|桃[1-6]|杏[1-6]|竹[1-6]|兰[1-6]|梅[1-6]|博[1-6]'
    r'|公教中心|行健|东门停车场|矿科|[一二三]食堂|信控|信电|化工|机电|环测|人文|材料|材物|大创)'
)
WENCHANG_LANDMARK_RE = re.compile(
    r'(文昌|徐海|(?<!大)学\d{1,2}|^教[1-9]|[^科]教[1-9]|^青[1-9]|^单[1-9]|^G\d{1,2}楼'
    r'|^[东西]\d{1,2}|小高层|育超市|家属区)'
)
PHONE_RE = re.compile(r'^1[3-9]\d{9}$')

# 经线上接口、YL13YE/cumt_charge_status、hdh0/where-can-charge、cdz.cumtlive.com 与现场实拍交叉核验的 107 台矿大在用桩元数据
# 字段：(campus_code, region, display_name, extra_aliases, sources)
VERIFIED_CUMT_METADATA = {
    # ==================== 南湖校区（51 台） ====================
    # 1. 兰苑（原研三楼及北车棚，7 台）
    '401011062900007': ('nh', '兰苑', '兰3北（西）', ['研三楼北侧（西2）'], ['api', 'yl13ye', 'hdh0', 'cumtlive']),
    '401011062900001': ('nh', '兰苑', '兰3北（中西）', ['研三楼北侧（西1）'], ['api', 'yl13ye', 'hdh0', 'cumtlive']),
    '401011062900468': ('nh', '兰苑', '兰3北（中东）', ['研三楼北侧（东1）'], ['api', 'yl13ye', 'hdh0', 'cumtlive', 'qr_photo']),
    '401011062900462': ('nh', '兰苑', '兰3北（东）', ['研三楼北侧（东2）'], ['api', 'yl13ye', 'hdh0', 'cumtlive', 'qr_photo']),
    '401013031410773': ('nh', '兰苑', '兰3车棚北（西）', ['研三车棚北（西）'], ['api', 'yl13ye', 'hdh0', 'cumtlive', 'qr_photo']),
    '401013031410760': ('nh', '兰苑', '兰3车棚北（中）', ['研三车棚北（中）'], ['api', 'yl13ye', 'hdh0', 'cumtlive', 'qr_photo']),
    '401013031410774': ('nh', '兰苑', '兰3车棚北（东）', ['研三车棚北（东）'], ['api', 'yl13ye', 'hdh0', 'cumtlive', 'qr_photo']),
    # 2. 竹苑（3 台）
    '401011062900478': ('nh', '竹苑', '竹3北（西）', ['竹3北侧（西）'], ['api', 'yl13ye', 'hdh0', 'cumtlive']),
    '401014031100426': ('nh', '竹苑', '竹3北（中东）', ['竹3北侧（东1）'], ['api', 'yl13ye', 'hdh0', 'cumtlive']),
    '401014031100498': ('nh', '竹苑', '竹3北（东）', ['竹3北侧（东1）'], ['api', 'yl13ye', 'hdh0', 'cumtlive']),
    # 3. 松苑 / 杏苑（4 台）
    '401011062900458': ('nh', '松苑', '松4南/杏1东（西）', ['松4南侧'], ['api', 'yl13ye', 'hdh0', 'cumtlive']),
    '401011082500300': ('nh', '松苑', '松4南/杏1东（中西）', ['松4南侧（东）', '松4南/杏1东（东）[旧]'], ['api', 'yl13ye', 'hdh0', 'cumtlive']),
    '401015030700120': ('nh', '松苑', '松4南/杏1东（中东）', ['松4南侧'], ['api', 'yl13ye', 'cumtlive']),
    '401015032100780': ('nh', '松苑', '松4南/杏1东（东）', ['松4南侧'], ['api', 'yl13ye', 'cumtlive']),
    # 4. 桃苑（5 台）
    '401015030700117': ('nh', '桃苑', '桃2北（西）', ['桃2北侧', '桃2楼北侧（西）'], ['api', 'yl13ye', 'cumtlive']),
    '401012050600079': ('nh', '桃苑', '桃3东（北）', ['桃3东侧（北）'], ['api', 'yl13ye', 'hdh0', 'cumtlive']),
    '401012011800018': ('nh', '桃苑', '桃3东（南）', ['桃3东侧'], ['api', 'yl13ye', 'hdh0', 'cumtlive']),
    '401012011800024': ('nh', '桃苑', '桃5东（北）', ['桃5东侧'], ['api', 'yl13ye', 'hdh0', 'cumtlive']),
    '401015032100777': ('nh', '桃苑', '桃5东（南）', ['桃5东侧', '桃5楼东侧（南）'], ['api', 'yl13ye_hash_replaced', 'cumtlive']),
    # 5. 生活区（6 台）
    '401011062900460': ('nh', '生活', '三食堂南侧（西）', ['三食堂南侧'], ['api', 'yl13ye', 'hdh0', 'cumtlive']),
    '401011062900472': ('nh', '生活', '三食堂南侧（东）', [], ['api', 'yl13ye', 'hdh0', 'cumtlive']),
    '401011062900003': ('nh', '生活', '校医院南（北）', ['南湖校医院南侧'], ['api', 'yl13ye', 'hdh0', 'cumtlive']),
    '401011062900442': ('nh', '生活', '校医院南（南）', ['南湖校医院（南）'], ['api', 'yl13ye', 'hdh0', 'cumtlive']),
    '401013040300598': ('nh', '生活', '博4南（东）', ['公教中心（南）'], ['api', 'yl13ye', 'hdh0', 'cumtlive']),
    '401013040300520': ('nh', '生活', '博4南（西）', ['公教中心（南）'], ['api', 'yl13ye', 'hdh0', 'cumtlive']),
    # 6. 学院区（11 台）
    '401011062900022': ('nh', '学院', '行健楼东南侧', ['行健楼南侧'], ['api', 'yl13ye', 'hdh0', 'cumtlive']),
    '401011062900440': ('nh', '学院', '化工学院南', ['化工学院南侧'], ['api', 'yl13ye', 'hdh0', 'cumtlive']),
    '401012011800016': ('nh', '学院', '信控学院北门', ['信电学院北门'], ['api', 'yl13ye', 'hdh0', 'cumtlive']),
    '401014010200717': ('nh', '学院', '材料与物理学院', [], ['api', 'yl13ye', 'hdh0', 'cumtlive']),
    '401013040300610': ('nh', '学院', '机电学院1', ['机电学院'], ['api', 'yl13ye', 'hdh0', 'cumtlive']),
    '401013040300546': ('nh', '学院', '机电学院2', ['机电学院'], ['api', 'yl13ye', 'hdh0', 'cumtlive']),
    '401012011800010': ('nh', '学院', '机电学院南', ['机电学院南侧'], ['api', 'yl13ye', 'hdh0', 'cumtlive']),
    '401012050600017': ('nh', '学院', '环测学院东（北）', ['环测学院东侧', '环测学院东2'], ['api', 'yl13ye', 'hdh0', 'cumtlive']),
    '401013040300519': ('nh', '学院', '环测学院东（南）', ['环测学院东侧', '环测学院东'], ['api', 'yl13ye', 'hdh0', 'cumtlive']),
    '401012050600080': ('nh', '学院', '人文学院西（北）', ['人文学院西侧（北）'], ['api', 'yl13ye', 'hdh0', 'cumtlive']),
    '401012011800030': ('nh', '学院', '人文学院西（南）', ['人文学院西侧'], ['api', 'yl13ye', 'hdh0', 'cumtlive']),
    # 7. 东门停车场（后台挂在行健楼南侧站点 2~4 号机，3 台）
    '401015032100775': ('nh', '东门', '东门停车场（南2号）', ['行健楼南侧', '东门停车场（南3号）'], ['api', 'yl13ye', 'cumtlive']),
    '401015032100776': ('nh', '东门', '东门停车场（北3号）', ['行健楼南侧', '东门停车场（北1号）'], ['api', 'yl13ye', 'cumtlive']),
    '401015032100779': ('nh', '东门', '东门停车场（北4号）', ['行健楼南侧'], ['api', 'yl13ye', 'cumtlive']),
    # 8. 矿业科学中心（12 台）
    '401011062900024': ('nh', '矿科', '矿科中心广场（西）', ['矿科中心西侧'], ['api', 'yl13ye', 'hdh0', 'cumtlive']),
    '401012011800020': ('nh', '矿科', '矿科中心广场（北）', ['矿科西停车场'], ['api', 'yl13ye', 'hdh0', 'cumtlive']),
    '401013091100131': ('nh', '矿科', '矿科西停车场（南）', ['矿科西停车场'], ['api', 'yl13ye', 'hdh0', 'cumtlive']),
    '401013091100132': ('nh', '矿科', '矿科西停车场（中南）', ['矿科西停车场'], ['api', 'yl13ye', 'hdh0', 'cumtlive']),
    '401013091100155': ('nh', '矿科', '矿科西停车场（北）', ['矿科西停车场'], ['api', 'yl13ye_recovered_suid', 'hdh0', 'cumtlive']),
    '401013091100144': ('nh', '矿科', '矿科西停车场（中北）', ['矿科西停车场'], ['api', 'yl13ye', 'hdh0', 'cumtlive']),
    '401014031100078': ('nh', '矿科', '矿科北（东东）', ['矿科北'], ['api', 'yl13ye', 'hdh0', 'cumtlive']),
    '401014031100425': ('nh', '矿科', '矿科北（东）', ['矿科北'], ['api', 'yl13ye', 'hdh0', 'cumtlive']),
    '401014031100047': ('nh', '矿科', '矿科北（中东）', ['矿科北'], ['api', 'yl13ye', 'hdh0', 'cumtlive']),
    '401014031100061': ('nh', '矿科', '矿科北（中西）', ['矿科北'], ['api', 'yl13ye', 'hdh0', 'cumtlive']),
    '401014031100264': ('nh', '矿科', '矿科北（西）', ['矿科北'], ['api', 'yl13ye', 'hdh0', 'cumtlive']),
    '401014031100077': ('nh', '矿科', '矿科北（西西）', ['矿科北'], ['api', 'yl13ye', 'hdh0', 'cumtlive']),

    # ==================== 文昌校区（56 台） ====================
    # 1. 教学区（8 台）
    '401013031411401': ('wc', '教学', '教4南（东）', ['教4南'], ['api', 'yl13ye_recovered_suid', 'cumtlive']),
    '401013031411150': ('wc', '教学', '教4南（中东）', ['教4南'], ['api', 'yl13ye', 'cumtlive']),
    '401013031411402': ('wc', '教学', '教4南（中西）', ['教4南'], ['api', 'yl13ye', 'cumtlive']),
    '401013031411250': ('wc', '教学', '教4南（西）', ['教4南'], ['api', 'yl13ye', 'cumtlive']),
    '401013040300042': ('wc', '教学', '教5东侧（北）', ['教5东侧'], ['api', 'yl13ye_recovered_suid', 'cumtlive']),
    '401013031411443': ('wc', '教学', '教5东侧（中）', ['教5东侧'], ['api', 'yl13ye', 'cumtlive']),
    '401013040300163': ('wc', '教学', '教5东侧（南）', ['教5东侧'], ['api', 'yl13ye_recovered_suid', 'cumtlive']),
    '401013040300200': ('wc', '教学', '图书馆南侧（文昌）', [], ['api', 'batch_scan']),
    # 2. 宿舍区（10 台）
    '401013040300626': ('wc', '宿舍', '学1前', [], ['api', 'yl13ye_recovered_suid', 'cumtlive']),
    '401011062900454': ('wc', '宿舍', '学7西侧', [], ['api', 'yl13ye', 'cumtlive']),
    '401013091100156': ('wc', '宿舍', '学10', [], ['api', 'batch_scan', 'cumtlive']),
    '401014010200676': ('wc', '宿舍', '学11', [], ['api', 'batch_scan']),
    '401013040300055': ('wc', '宿舍', '学13北（1号机）', ['学13北'], ['api', 'batch_scan']),
    '401013031411391': ('wc', '宿舍', '学13北（2号机）', ['学13北'], ['api', 'batch_scan']),
    '401013040300164': ('wc', '宿舍', '学15车棚', [], ['api', 'yl13ye_recovered_suid', 'cumtlive']),
    '401013040300612': ('wc', '宿舍', '学15西侧', ['学15车棚'], ['api', 'yl13ye_recovered_suid', 'cumtlive']),
    '401013040300625': ('wc', '宿舍', '学16', [], ['api', 'batch_scan']),
    '401012050600083': ('wc', '宿舍', '学21', [], ['api', 'batch_scan', 'cumtlive']),
    # 3. 生活区（13 台）
    '401013032700035': ('wc', '生活', '文昌篮球场（西南）', ['文昌篮球场'], ['api', 'yl13ye', 'cumtlive']),
    '401013032700049': ('wc', '生活', '文昌篮球场（中西北）', ['文昌篮球场'], ['api', 'yl13ye', 'cumtlive']),
    '401013032700036': ('wc', '生活', '文昌篮球场（中东南）', ['文昌篮球场'], ['api', 'yl13ye', 'cumtlive']),
    '401013032700050': ('wc', '生活', '文昌篮球场（东南）', ['文昌篮球场'], ['api', 'yl13ye', 'cumtlive']),
    '401013032700007': ('wc', '生活', '文昌篮球场（中东北）', ['文昌篮球场'], ['api', 'yl13ye', 'cumtlive']),
    '401013040300004': ('wc', '生活', '文昌篮球场（东北）', ['文昌篮球场'], ['api', 'yl13ye', 'cumtlive']),
    '401013040300611': ('wc', '生活', '文昌篮球场（西北）', ['文昌篮球场'], ['api', 'yl13ye', 'cumtlive']),
    '401013040300601': ('wc', '生活', '文昌篮球场（中西南）', ['文昌篮球场'], ['api', 'yl13ye', 'cumtlive']),
    '401011062900465': ('wc', '生活', '文昌篮球场（9号机）', ['文昌篮球场'], ['api', 'batch_scan']),
    '401014031100036': ('wc', '生活', '文昌篮球场（10号机）', ['文昌篮球场'], ['api', 'yl13ye_hash']),
    '401014031100018': ('wc', '生活', '文昌篮球场（11号机）', ['文昌篮球场'], ['api', 'yl13ye_hash']),
    '401014010200501': ('wc', '生活', '体育馆南停车场', [], ['api', 'yl13ye']),
    '401012011800014': ('wc', '生活', '徐海学院北广场', [], ['api', 'batch_scan', 'cumtlive']),
    # 4. 家属区（25 台）
    '401011062900020': ('wc', '家属区', '家属区育超市西侧', [], ['api', 'batch_scan']),
    '401011062900474': ('wc', '家属区', '小高层5号楼北侧', [], ['api', 'batch_scan']),
    '401012050600082': ('wc', '家属区', '单3车棚', [], ['api', 'batch_scan']),
    '401011062900456': ('wc', '家属区', '青4楼南侧', [], ['api', 'batch_scan']),
    '401012050600022': ('wc', '家属区', '青6楼', [], ['api', 'batch_scan']),
    '401014031100048': ('wc', '家属区', 'G4楼', [], ['api', 'batch_scan']),
    '401014031100145': ('wc', '家属区', 'G6楼', [], ['api', 'batch_scan']),
    '401014031100217': ('wc', '家属区', 'G7楼', [], ['api', 'batch_scan']),
    '401014010200718': ('wc', '家属区', 'G8楼', [], ['api', 'batch_scan']),
    '401013031411471': ('wc', '家属区', '东2楼', [], ['api', 'batch_scan']),
    '401013031411385': ('wc', '家属区', '东6楼', [], ['api', 'batch_scan']),
    '401013031411111': ('wc', '家属区', '东8楼', [], ['api', 'batch_scan']),
    '401013031411227': ('wc', '家属区', '东10楼', [], ['api', 'batch_scan']),
    '401014031100263': ('wc', '家属区', '东28', [], ['api', 'batch_scan']),
    '401014031100062': ('wc', '家属区', '东29', [], ['api', 'batch_scan']),
    '401014031100146': ('wc', '家属区', '东30', [], ['api', 'batch_scan']),
    '401013031411140': ('wc', '家属区', '东31', [], ['api', 'batch_scan']),
    '401014010200655': ('wc', '家属区', '西3', [], ['api', 'batch_scan']),
    '401011062900452': ('wc', '家属区', '西7楼东北侧', [], ['api', 'batch_scan']),
    '401014031100195': ('wc', '家属区', '西9', [], ['api', 'batch_scan']),
    '401014031100239': ('wc', '家属区', '西11', [], ['api', 'batch_scan']),
    '401014031100435': ('wc', '家属区', '西19', [], ['api', 'batch_scan']),
    '401014010200656': ('wc', '家属区', '西20', [], ['api', 'batch_scan']),
    '401014031100240': ('wc', '家属区', '西27', [], ['api', 'batch_scan']),
    '401014031100148': ('wc', '家属区', '西28', [], ['api', 'batch_scan']),
}

DEFAULT_CUMT_SUIDS = list(VERIFIED_CUMT_METADATA.keys())
DISPLAY_ORDER = {suid: idx for idx, suid in enumerate(DEFAULT_CUMT_SUIDS)}

# 与 YL13YE/cumt_charge_status 及 hdh0/where-can-charge 的核对差异归档（仅保留矿大校区历史/变更记录）
REFERENCE_RECONCILIATION = {
    'reference_projects': [
        'https://github.com/YL13YE/cumt_charge_status',
        'https://github.com/hdh0/where-can-charge',
        'https://cdz.cumtlive.com/',
    ],
    'recovered_or_fixed_suids': [
        {'device_id': 465808, 'suid': '401013091100155', 'campus': '南湖校区', 'name': '矿科西停车场（北）',
         'note': 'YL13YE/hash.json 误与 465809 重复映射为 401013091100144，实测正确编号为 401013091100155'},
        {'device_id': 418351, 'suid': '401013031411401', 'campus': '文昌校区', 'name': '教4南（东）',
         'note': 'YL13YE/hash.json 缺失该 suid，经同批次扫描补齐'},
        {'device_id': 432210, 'suid': '401013040300042', 'campus': '文昌校区', 'name': '教5东侧（北）',
         'note': 'YL13YE/hash.json 缺失该 suid，经 30403 批次扫描补齐'},
        {'device_id': 432212, 'suid': '401013040300163', 'campus': '文昌校区', 'name': '教5东侧（南）',
         'note': 'YL13YE/hash.json 缺失该 suid，经 30403 批次扫描补齐'},
        {'device_id': 433749, 'suid': '401013040300164', 'campus': '文昌校区', 'name': '学15车棚',
         'note': 'YL13YE/hash.json 缺失该 suid，经 30403 批次扫描补齐'},
        {'device_id': 458726, 'suid': '401013040300612', 'campus': '文昌校区', 'name': '学15西侧',
         'note': 'YL13YE/hash.json 缺失该 suid，经 30403 批次扫描补齐'},
        {'device_id': 487164, 'suid': '401013040300626', 'campus': '文昌校区', 'name': '学1前',
         'note': 'YL13YE/hash.json 缺失该 suid，经 30403 批次扫描补齐'},
    ],
    'replaced_devices': [
        {'old_device_id': 313703, 'new_device_id': 668927, 'suid': '401015032100777',
         'campus': '南湖校区', 'name': '桃5东（南）',
         'note': '原 device_id=313703 已下线（port-list 返回 code=5），同一二维码 401015032100777 现绑定新设备 668927（station_id=50121 2/2 号机）'},
    ],
    'retired_or_offline_historical_devices': [
        {'device_id': 609528, 'former_suid': '401011062900018', 'campus': '南湖校区', 'name': '计算机学院', 'source': 'hdh0 / YL13YE hash.json'},
        {'device_id': 609529, 'former_suid': '401011062900028', 'campus': '南湖校区', 'name': '计算机学院2', 'source': 'hdh0 / YL13YE hash.json'},
        {'device_id': 239034, 'former_suid': '401011062900026', 'campus': '南湖校区', 'name': '大创中心（东）', 'source': 'YL13YE / hdh0'},
        {'device_id': 571273, 'former_suid': '401014031100035', 'campus': '南湖校区', 'name': '大创中心（西）', 'source': 'YL13YE / hdh0'},
        {'device_id': 242042, 'former_suid': '401011082500363', 'campus': '南湖校区', 'name': '竹3北（中）', 'source': 'YL13YE / hdh0'},
        {'device_id': 313847, 'former_suid': '401011062900470', 'campus': '南湖校区', 'name': '竹3北（中西）', 'source': 'YL13YE / hdh0'},
        {'device_id': 245473, 'former_suid': None, 'campus': '文昌校区', 'name': '科创楼东侧', 'source': 'YL13YE'},
        {'device_id': 306872, 'former_suid': None, 'campus': '文昌校区', 'name': '学3前', 'source': 'YL13YE'},
        {'device_id': 371612, 'former_suid': None, 'campus': '文昌校区', 'name': '学2前', 'source': 'YL13YE'},
    ],
    'uncollected_station_placeholders': [
        {'placeholder_id': 'AA000001', 'campus': '南湖校区', 'name': '桃2北（东）',
         'note': '对应桃2北侧（station_id=154320，共3台）尚未采集二维码的机位'},
        {'placeholder_id': 'AA000002', 'campus': '南湖校区', 'name': '桃2北（中）',
         'note': '对应桃2北侧（station_id=154320，共3台）尚未采集二维码的机位'},
    ],
}


def iso_beijing(ts):
    if not ts:
        return None
    try:
        return datetime.fromtimestamp(int(ts), BEIJING).isoformat(timespec='seconds')
    except (ValueError, TypeError, OSError):
        return None


def mask_if_phone(text):
    if not text:
        return text
    s = str(text).strip()
    if PHONE_RE.match(s):
        return s[:3] + '****' + s[-4:]
    return s


def parse_json_field(raw, default):
    if raw is None or raw == '':
        return default
    if isinstance(raw, (dict, list)):
        return raw
    try:
        return json.loads(raw)
    except (ValueError, TypeError):
        return default


def normalize_station_stem(name):
    if not name:
        return ''
    s = re.sub(r'（[^）]*）|\([^)]*\)', '', str(name))
    s = s.replace('南湖校医院', '校医院')
    s = re.sub(r'(车棚|楼|侧)', '', s)
    return re.sub(r'\s+', '', s)


def load_public_stations():
    if not PUBLIC_STATIONS_JSON.exists():
        return []
    with open(PUBLIC_STATIONS_JSON, encoding='utf-8') as f:
        data = json.load(f)
    entries = []
    for st in data.get('stations', []):
        name = st.get('name') or ''
        entries.append({
            'site_station_id': st.get('site_station_id'),
            'name': name,
            'stem': normalize_station_stem(name),
            'campus': st.get('campus'),
            'campus_code': st.get('campus_code'),
            'region': st.get('region'),
        })
    return entries


def load_overrides():
    if not OVERRIDES_JSON.exists():
        return {}
    with open(OVERRIDES_JSON, encoding='utf-8') as f:
        data = json.load(f)
    result = {}
    for item in data.get('devices', []):
        if item.get('suid'):
            result[item['suid']] = item
    return result


def match_geofence(lng, lat):
    if not lng or not lat:
        return None, 'missing'
    try:
        x, y = float(lng), float(lat)
    except (ValueError, TypeError):
        return None, 'missing'
    if x == 0 and y == 0:
        return None, 'missing'
    if NANHU_BOUNDS[0] <= x <= NANHU_BOUNDS[1] and NANHU_BOUNDS[2] <= y <= NANHU_BOUNDS[3]:
        return 'nh', 'on_campus'
    if WENCHANG_BOUNDS[0] <= x <= WENCHANG_BOUNDS[1] and WENCHANG_BOUNDS[2] <= y <= WENCHANG_BOUNDS[3]:
        return 'wc', 'on_campus'
    return None, 'off_campus_registration'


def match_public_stations(names, public_stations):
    matched = []
    seen = set()
    for name in names:
        if not name:
            continue
        stem = normalize_station_stem(name)
        for ps in public_stations:
            if ps['site_station_id'] in seen:
                continue
            if ps['name'] == name:
                seen.add(ps['site_station_id'])
                matched.append({'site_station_id': ps['site_station_id'], 'name': ps['name'],
                                'campus_code': ps['campus_code'], 'match_type': 'exact'})
            elif (len(stem) >= 3 and len(ps['stem']) >= 3
                  and (stem == ps['stem'] or stem in ps['stem'] or ps['stem'] in stem)):
                seen.add(ps['site_station_id'])
                matched.append({'site_station_id': ps['site_station_id'], 'name': ps['name'],
                                'campus_code': ps['campus_code'], 'match_type': 'stem'})
    campuses = sorted({m['campus_code'] for m in matched if m.get('campus_code')})
    return matched, campuses


def detect_landmark_campus(name):
    if not name:
        return None
    nh = bool(NANHU_LANDMARK_RE.search(name))
    wc = bool(WENCHANG_LANDMARK_RE.search(name))
    if nh and not wc:
        return 'nh'
    if wc and not nh:
        return 'wc'
    return None


def classify_device(record, public_stations, overrides):
    suid = record['suid']
    name = record.get('name') or ''
    display_name = record.get('display_name') or name
    ownership = record.get('ownership') or {}
    station = record.get('station') or {}
    billing = record.get('billing') or {}

    org_id = ownership.get('org_id')
    org_name = ownership.get('org_name') or ''
    org_address = ownership.get('org_address') or ''
    operator_id = ownership.get('operator_id')
    address = station.get('address') or ''
    cc_name = billing.get('charge_config_name') or ''

    combined_text = ' '.join([org_name, org_address, name, address, cc_name])

    # 1. 排除矿大附中、徐海新校区、地铁站等一切非矿大南湖/文昌校区的设备
    if org_id in EXCLUDED_NON_CAMPUS_ORG_IDS or AFFILIATED_RE.search(org_name):
        return {
            'scope': 'non_cumt_campus',
            'is_cumt_campus': False,
            'campus': None,
            'campus_code': None,
            'confidence': 'high',
            'audit_status': 'excluded_non_campus',
            'reason': '非矿大南湖/文昌校区设备（已按规则剔除）',
            'signals': {},
            'anomalies': [],
        }

    is_cumt = (
        org_id in CUMT_UNIVERSITY_ORG_IDS
        or suid in VERIFIED_CUMT_METADATA
        or suid in overrides
        or (operator_id == CHENGPENG_OPERATOR_ID and (
            '中国矿业大学' in org_name or '中国矿业大学' in cc_name
            or '南湖校区' in address or '文昌校区' in address
        ))
    )
    if not is_cumt or AFFILIATED_RE.search(combined_text):
        return {
            'scope': 'external',
            'is_cumt_campus': False,
            'campus': None,
            'campus_code': None,
            'confidence': 'high',
            'audit_status': 'excluded_external',
            'reason': '非中国矿业大学设备（已按规则剔除）',
            'signals': {},
            'anomalies': [],
        }

    # 2. 多维特征提取（区分南湖 nh 与文昌 wc）
    org_campus = CUMT_UNIVERSITY_ORG_IDS.get(org_id, (None, None))[1]
    if not org_campus:
        if '文昌' in org_name or '徐海' in org_name or '文昌校区' in org_address:
            org_campus = 'wc'
        elif '南湖' in org_name or '南湖校区' in org_address:
            org_campus = 'nh'

    geofence_campus, location_quality = match_geofence(station.get('longitude'), station.get('latitude'))

    address_campus = None
    if '南湖校区' in address or '中国矿业大学南湖' in address or '中国矿业大学(南湖校区)' in address:
        address_campus = 'nh'
    elif '文昌校区' in address or '中国矿业大学文昌' in address or '继续教育学院' in address:
        address_campus = 'wc'

    landmark_campus = detect_landmark_campus(display_name) or detect_landmark_campus(name)
    pub_matches, pub_campuses = match_public_stations([display_name, name], public_stations)
    public_name_campus = pub_campuses[0] if len(pub_campuses) == 1 else None

    community_meta = VERIFIED_CUMT_METADATA.get(suid)
    community_campus = community_meta[0] if community_meta else None

    name_campus = landmark_campus or public_name_campus
    if landmark_campus and public_name_campus and landmark_campus != public_name_campus:
        name_campus = landmark_campus

    charge_config_campus = None
    if '南湖' in cc_name:
        charge_config_campus = 'nh'
    elif '文昌' in cc_name:
        charge_config_campus = 'wc'

    signals = {
        'org_campus': org_campus,
        'geofence_campus': geofence_campus,
        'location_quality': location_quality,
        'address_campus': address_campus,
        'landmark_campus': landmark_campus,
        'public_name_campuses': pub_campuses,
        'community_verified_campus': community_campus,
        'charge_config_campus': charge_config_campus,
    }

    anomalies = []
    if location_quality == 'off_campus_registration':
        anomalies.append('建站坐标与地址位于校外（%s），系运维录入时定位偏移或异地建站' % (address or '无地址'))
    elif location_quality == 'missing':
        anomalies.append('缺少有效经纬度坐标')

    # 专属校区机构（如 30080 文昌家属区 / 32562 徐海学院）拥有最高物理归属优先级，防止异地录入坐标反客为主
    if org_campus in ('nh', 'wc'):
        if geofence_campus and geofence_campus != org_campus:
            anomalies.append('机构归属%s（%s），但建站定位误录在%s附近（%s）' % (
                '文昌校区' if org_campus == 'wc' else '南湖校区', org_name,
                '南湖校区' if geofence_campus == 'nh' else '其他校区', address or '无地址'
            ))
        physical_signals = {
            k: v for k, v in (
                ('专属机构', org_campus),
                ('楼宇地标', name_campus if name_campus == org_campus else None),
                ('地理围栏', geofence_campus if geofence_campus == org_campus else None),
                ('校区地址', address_campus if address_campus == org_campus else None),
                ('开源项目核验', community_campus if community_campus == org_campus else None),
            ) if v
        }
    else:
        physical_signals = {
            k: v for k, v in (
                ('专属机构', org_campus),
                ('地理围栏', geofence_campus),
                ('校区地址', address_campus),
                ('楼宇地标', name_campus),
                ('开源项目核验', community_campus),
            ) if v
        }

    distinct_physical = set(physical_signals.values())
    campus_code = None
    confidence = 'low'
    audit_status = 'needs_verification'
    reasons = []

    if len(distinct_physical) == 1:
        campus_code = next(iter(distinct_physical))
        matched_dims = '、'.join(physical_signals.keys())
        reasons.append('%s一致指向%s' % (matched_dims, '南湖校区' if campus_code == 'nh' else '文昌校区'))
        if charge_config_campus == campus_code:
            reasons.append('收费配置（%s）相互印证' % cc_name)
            confidence = 'high'
        elif charge_config_campus and charge_config_campus != campus_code:
            anomalies.append('站点实际位于%s，但后台复用了“%s”收费配置模板' %
                             ('文昌校区' if campus_code == 'wc' else '南湖校区', cc_name))
            confidence = 'high' if len(physical_signals) >= 2 else 'medium'
        else:
            confidence = 'high' if len(physical_signals) >= 2 or org_campus else 'medium'
        audit_status = 'confirmed'
    elif len(distinct_physical) == 0 and charge_config_campus:
        campus_code = charge_config_campus
        confidence = 'medium'
        audit_status = 'confirmed'
        reasons.append('物理地址未直接标注校区，依据矿大机构与收费配置（%s）归入%s' %
                       (cc_name, '南湖校区' if campus_code == 'nh' else '文昌校区'))
    else:
        anomalies.append('多维物理信号存在冲突或不足：%s' % json.dumps(physical_signals, ensure_ascii=False))

    override = overrides.get(suid)
    if override:
        ov_code = override.get('campus_code')
        if ov_code in ('nh', 'wc'):
            if campus_code and campus_code != ov_code:
                anomalies.append('自动判定（%s）已被用户确认结果覆盖' % campus_code)
            campus_code = ov_code
            confidence = 'high'
            audit_status = 'confirmed_verified'
            reasons.append('并经用户确认/现场实拍核实')

    campus_name = {'nh': '南湖校区', 'wc': '文昌校区'}.get(campus_code, '校区待核实')
    return {
        'scope': 'cumt_campus',
        'is_cumt_campus': campus_code in ('nh', 'wc'),
        'campus': campus_name,
        'campus_code': campus_code,
        'confidence': confidence,
        'audit_status': audit_status,
        'reason': '；'.join(reasons) if reasons else '存在待核实字段冲突',
        'signals': signals,
        'public_station_matches': pub_matches,
        'anomalies': anomalies,
    }


def apply_metadata_and_classify(record, public_stations, overrides):
    suid = record['suid']
    raw_name = record.get('name') or suid
    meta = VERIFIED_CUMT_METADATA.get(suid)
    if meta:
        _, region, display_name, extra_aliases, sources = meta
        aliases = []
        for candidate in [display_name, raw_name] + list(extra_aliases):
            if candidate and candidate not in aliases:
                aliases.append(candidate)
        record['display_name'] = display_name
        record['region'] = region
        record['aliases'] = aliases
        record['sources'] = list(sources)
    else:
        record['display_name'] = record.get('display_name') or raw_name
        record['region'] = record.get('region') or '未分区'
        record['aliases'] = list(dict.fromkeys([record['display_name'], raw_name]))
        record['sources'] = record.get('sources') or ['api']
    record['classification'] = classify_device(record, public_stations, overrides)
    return record


def extract_device_record(suid, body, public_stations, overrides):
    dev = (body.get('data') or {}).get('device') or {}
    st = dev.get('station') or {}
    dm = dev.get('device_model') or {}
    dm_cfg = parse_json_field(dm.get('config'), {})
    cc = st.get('charge_config') or {}
    op_cfg = dev.get('operator_config') or {}
    ports = parse_json_field(dev.get('port_list'), [])

    power_tiers = parse_json_field(cc.get('list'), [])
    custom_money = []
    if cc.get('customMoney'):
        for part in str(cc['customMoney']).split(','):
            part = part.strip()
            if part.isdigit():
                custom_money.append(int(part))

    port_count = len(ports) if isinstance(ports, list) and ports else (
        dev.get('port_count') or st.get('port_count') or dm.get('port_count')
    )
    operator_raw = st.get('operator_name') or dev.get('user_name') or ''

    record = {
        'suid': suid,
        'device_id': dev.get('id'),
        'uid': dev.get('uid') or None,
        'gateway_uid': dev.get('plug_gateway_uid') or st.get('gateway_id') or None,
        'name': dev.get('station_name') or st.get('name') or suid,
        'display_name': None,
        'region': None,
        'aliases': [],
        'sources': [],
        'node_index': dev.get('node_index'),
        'mark': dev.get('mark') or None,
        'status': dev.get('status'),
        'online_status': dev.get('online_status'),
        'rssi': dev.get('rssi'),
        'port_count': port_count,
        'use_count': dev.get('use_count'),
        'stat_usage_rate': dev.get('stat_usage_rate'),
        'create_time': dev.get('create_time') or None,
        'created_at': iso_beijing(dev.get('create_time')),
        'update_time': dev.get('update_time') or None,
        'updated_at': iso_beijing(dev.get('update_time')),
        'last_active_time': dev.get('last_active_time') or None,
        'last_active_at': iso_beijing(dev.get('last_active_time')),
        'model': {
            'model_id': dm.get('id'),
            'code': dm.get('code') or None,
            'name': dm.get('name') or None,
            'type': dev.get('type'),
            'space': dev.get('space') or None,
            'rated_output_power_w': dm_cfg.get('rated_output_power'),
            'single_port_max_power_w': dm_cfg.get('single_port_max_output_power'),
            'single_port_max_current_a': dm_cfg.get('single_port_max_output_current'),
        },
        'station': {
            'station_id': dev.get('station_id') or st.get('id'),
            'name': st.get('name') or dev.get('station_name') or None,
            'province': st.get('province') or None,
            'city': st.get('city') or None,
            'county': st.get('county') or None,
            'street': st.get('street') or None,
            'address': st.get('address') or None,
            'longitude': st.get('longitude'),
            'latitude': st.get('latitude'),
            'device_count': st.get('device_count'),
            'port_count': st.get('port_count'),
        },
        'ownership': {
            'org_id': dev.get('org_id'),
            'org_name': dev.get('org_name') or st.get('org_name') or None,
            'org_address': dev.get('org_address') or None,
            'operator_id': dev.get('operator_id'),
            'operator_name': mask_if_phone(operator_raw) or None,
        },
        'billing': {
            'charge_config_id': cc.get('id') or op_cfg.get('chargeConfigId') or None,
            'charge_config_name': cc.get('name') or None,
            'mode': cc.get('mode'),
            'unit_name': cc.get('unitName') or None,
            'min_money_fen': cc.get('minMoney'),
            'custom_money_fen': custom_money,
            'power_tiers': power_tiers,
            'pay_methods': dev.get('pay_method_list') or [],
            'charge_full_stop': bool(op_cfg.get('chargeFullEnable')),
            'auto_refund_qrcode': bool(op_cfg.get('autoRefundQrcode')),
        },
    }
    return apply_metadata_and_classify(record, public_stations, overrides)


def fetch_suid(suid, timeout=20, retries=3):
    payload = urlencode(dict(client_id=1, app_id='dd', base_app_uid='dd', suid=suid)).encode()
    for attempt in range(retries):
        try:
            req = Request(API_URL, data=payload, method='POST')
            with urlopen(req, timeout=timeout) as resp:
                return json.load(resp)
        except (URLError, ValueError, TimeoutError, OSError) as err:
            if attempt == retries - 1:
                return {'code': -999, 'error': str(err)}
            time.sleep(0.35 * (attempt + 1))


def expand_range(start_suid, end_suid):
    width = len(start_suid)
    s, e = int(start_suid), int(end_suid)
    if e < s:
        s, e = e, s
    return [str(n).zfill(width) for n in range(s, e + 1)]


def load_existing_cumt_catalog(public_stations, overrides):
    if not FULL_CATALOG_JSON.exists():
        return {}
    with open(FULL_CATALOG_JSON, encoding='utf-8') as f:
        data = json.load(f)
    devices = {}
    raw_devices = data.get('devices') or {}
    if isinstance(raw_devices, dict):
        for suid, rec in raw_devices.items():
            apply_metadata_and_classify(rec, public_stations, overrides)
            if rec['classification'].get('is_cumt_campus'):
                devices[suid] = rec
    return devices


def sort_campus_devices(devices):
    return sorted(
        devices,
        key=lambda d: (
            0 if d['classification']['campus_code'] == 'nh' else 1,
            DISPLAY_ORDER.get(d['suid'], 99999),
            d['suid'],
        ),
    )


def summarize_batches(campus_devices):
    batches = {}
    for d in campus_devices:
        batch = d['suid'][5:10]
        entry = batches.setdefault(batch, {'batch_ymdd': batch, 'total': 0, 'nh': 0, 'wc': 0})
        entry['total'] += 1
        code = d['classification']['campus_code']
        if code in ('nh', 'wc'):
            entry[code] += 1
    return [batches[k] for k in sorted(batches)]


def summarize_regions(group):
    counts = {}
    for d in group:
        reg = d.get('region') or '未分区'
        counts[reg] = counts.get(reg, 0) + 1
    return counts


def write_outputs(cumt_devices_by_suid, now_iso):
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    REF_DIR.mkdir(parents=True, exist_ok=True)

    # 严格仅保留矿大南湖/文昌校区确认设备，彻底剔除一切非矿大设备信息
    campus_devices = sort_campus_devices([
        d for d in cumt_devices_by_suid.values()
        if d['classification'].get('is_cumt_campus')
    ])

    # 对未列入预设别名表但出现重名的同站点设备，自动补充机号区分
    name_counts = {}
    for d in campus_devices:
        key = (d['classification']['campus_code'], d['display_name'])
        name_counts[key] = name_counts.get(key, 0) + 1
    for d in campus_devices:
        key = (d['classification']['campus_code'], d['display_name'])
        if name_counts[key] > 1 and d.get('node_index'):
            d['display_name'] = '%s（%d号机）' % (d['display_name'], d['node_index'])

    nh_devices = [d for d in campus_devices if d['classification']['campus_code'] == 'nh']
    wc_devices = [d for d in campus_devices if d['classification']['campus_code'] == 'wc']
    batch_summaries = summarize_batches(campus_devices)
    nh_regions = summarize_regions(nh_devices)
    wc_regions = summarize_regions(wc_devices)

    # 1. data/charging_device_catalog.{json,txt}（suid -> 矿大专属完整设备字典 + 两项目核对记录）
    full_catalog = {
        'schema_version': 3,
        'scope': 'cumt_only',
        'source': API_URL,
        'updated_at': now_iso,
        'policy': '仅保留中国矿业大学（南湖校区、文昌校区）充电桩设备信息，所有非矿大及校外无关设备均已彻底剔除。',
        'counts': {
            'total_cumt_devices': len(campus_devices),
            'total_ports': sum(d.get('port_count') or 0 for d in campus_devices),
            '南湖校区': len(nh_devices),
            '文昌校区': len(wc_devices),
        },
        'region_counts': {
            '南湖校区': nh_regions,
            '文昌校区': wc_regions,
        },
        'qr_batches': batch_summaries,
        'classification_method': (
            '通过矿大权威机构ID（9796 中国矿业大学 / 30080 文昌家属区 / 32562 徐海学院）锁定矿大高校设备，'
            '剔除一切非矿大及附属中学/异地新校区设备；融合专属机构、校区真实地理围栏、站点校区地址、楼宇地标、'
            '收费配置模板及 YL13YE/cumt_charge_status、hdh0/where-can-charge 实地映射交叉核验。'
        ),
        'privacy_note': '已剔除联系电话并对手机号格式的运营商账号脱敏，不包含任何用户充电订单或非矿大站点数据。',
        'reference_reconciliation': REFERENCE_RECONCILIATION,
        'devices': {d['suid']: d for d in sorted(campus_devices, key=lambda x: x['suid'])},
    }
    with open(FULL_CATALOG_JSON, 'w', encoding='utf-8') as f:
        json.dump(full_catalog, f, ensure_ascii=False, indent=2)
        f.write('\n')

    lines = [
        '中国矿业大学 suid 充电设备完整字典摘要（纯矿大版）',
        '更新时间：%s' % now_iso,
        '收录策略：仅保留中国矿业大学南湖校区与文昌校区在用设备，不保留任何非矿大桩信息。',
        '在用总数：%d 台（共 %d 个端口） | 南湖校区 %d 台 | 文昌校区 %d 台' % (
            len(campus_devices),
            sum(d.get('port_count') or 0 for d in campus_devices),
            len(nh_devices),
            len(wc_devices),
        ),
        '二维码批次（12批）：%s' % '、'.join(
            '%s(%d台)' % (b['batch_ymdd'], b['total']) for b in batch_summaries
        ),
        '',
        '南湖校区（%d台：%s）' % (
            len(nh_devices),
            ' / '.join('%s %d台' % (k, v) for k, v in nh_regions.items()),
        ),
    ]
    for d in nh_devices:
        lines.append(
            '  %s  [%-2s] %-14s  后台名=%-12s  device_id=%-6s  station_id=%-6s (%s/%s)  端口=%s' % (
                d['suid'], d['region'], d['display_name'], d['name'], d['device_id'],
                d['station']['station_id'] or '—', d.get('node_index') or 1,
                d['station'].get('device_count') or 1, d.get('port_count') or '—',
            )
        )
    lines.append('')
    lines.append('文昌校区（%d台：%s）' % (
        len(wc_devices),
        ' / '.join('%s %d台' % (k, v) for k, v in wc_regions.items()),
    ))
    for d in wc_devices:
        lines.append(
            '  %s  [%-3s] %-14s  后台名=%-12s  device_id=%-6s  station_id=%-6s (%s/%s)  org=%s' % (
                d['suid'], d['region'], d['display_name'], d['name'], d['device_id'],
                d['station']['station_id'] or '—', d.get('node_index') or 1,
                d['station'].get('device_count') or 1, d['ownership']['org_name'] or '—',
            )
        )
    with open(FULL_CATALOG_TXT, 'w', encoding='utf-8') as f:
        f.write('\n'.join(lines) + '\n')

    # 2. data/campus_device_catalog.{json,txt}（按校区与分区排序的查询主表）
    campus_catalog = {
        'schema_version': 3,
        'scope': 'cumt_only',
        'source': API_URL,
        'updated_at': now_iso,
        'campus_counts': {
            '南湖校区': len(nh_devices),
            '文昌校区': len(wc_devices),
        },
        'region_counts': {
            '南湖校区': nh_regions,
            '文昌校区': wc_regions,
        },
        'total_confirmed': len(campus_devices),
        'total_ports': sum(d.get('port_count') or 0 for d in campus_devices),
        'devices': campus_devices,
    }
    with open(CAMPUS_CATALOG_JSON, 'w', encoding='utf-8') as f:
        json.dump(campus_catalog, f, ensure_ascii=False, indent=2)
        f.write('\n')

    c_lines = [
        '中国矿业大学已确认校区充电桩设备库',
        '更新时间：%s' % now_iso,
        '确认总数：%d 台（南湖校区 %d 台，文昌校区 %d 台；已彻底清理全部非矿大设备信息）' % (
            len(campus_devices), len(nh_devices), len(wc_devices)
        ),
        '',
    ]
    for title, group, reg_summary in (
        ('南湖校区', nh_devices, nh_regions),
        ('文昌校区', wc_devices, wc_regions),
    ):
        c_lines.append('%s（%d台：%s）' % (
            title, len(group), '、'.join('%s %d台' % (k, v) for k, v in reg_summary.items())
        ))
        for d in group:
            cls = d['classification']
            st = d['station']
            ow = d['ownership']
            bi = d['billing']
            alias_note = ('（后台名：%s）' % d['name']) if d['name'] != d['display_name'] else ''
            c_lines.append(
                '  %s  [%s] %s%s  device_id=%s  uid=%s  station_id=%s  机号=%s/%s  端口=%s  型号=%s' % (
                    d['suid'], d['region'], d['display_name'], alias_note, d['device_id'],
                    d['uid'] or '—', st['station_id'] or '—', d.get('node_index') or 1,
                    st.get('device_count') or 1, d['port_count'] or '—', d['model']['code'] or '—'
                )
            )
            c_lines.append(
                '    机构：%s（org_id=%s） | 运营商：%s（operator_id=%s） | 计费：%s（id=%s）' % (
                    ow['org_name'] or '—', ow['org_id'], ow['operator_name'] or '—',
                    ow['operator_id'], bi['charge_config_name'] or '无/默认', bi['charge_config_id'] or '—'
                )
            )
            coord = ('%.6f, %.6f' % (st['longitude'], st['latitude'])
                     if st.get('longitude') and st.get('latitude') else '无坐标')
            c_lines.append('    建站地址：%s（%s，定位质量=%s）' % (
                st['address'] or '—', coord, cls['signals'].get('location_quality')
            ))
            c_lines.append('    判定依据：%s' % cls['reason'])
            for note in cls.get('anomalies', []):
                c_lines.append('    后台备注：%s' % note)
        c_lines.append('')
    with open(CAMPUS_CATALOG_TXT, 'w', encoding='utf-8') as f:
        f.write('\n'.join(c_lines).rstrip() + '\n')

    # 3. reference/campus_device_audit.{json,txt}（多维复核与开源项目交叉核对报告）
    anomaly_devices = [d for d in campus_devices if d['classification'].get('anomalies')]
    audit_report = {
        'audited_at': now_iso,
        'source': API_URL,
        'reference_projects': REFERENCE_RECONCILIATION['reference_projects'],
        'scope': '中国矿业大学（南湖校区 + 文昌校区）专属充电桩多维识别与开源项目交叉核对报告',
        'total_confirmed': len(campus_devices),
        'campus_counts': {
            '南湖校区': len(nh_devices),
            '文昌校区': len(wc_devices),
        },
        'region_counts': {
            '南湖校区': nh_regions,
            '文昌校区': wc_regions,
        },
        'anomaly_count': len(anomaly_devices),
        'reference_reconciliation': REFERENCE_RECONCILIATION,
        'checks': [
            {
                'suid': d['suid'],
                'device_id': d['device_id'],
                'uid': d['uid'],
                'station_id': d['station']['station_id'],
                'display_name': d['display_name'],
                'backend_name': d['name'],
                'region': d['region'],
                'aliases': d['aliases'],
                'sources': d['sources'],
                'org_id': d['ownership']['org_id'],
                'org_name': d['ownership']['org_name'],
                'operator_id': d['ownership']['operator_id'],
                'operator_name': d['ownership']['operator_name'],
                'address': d['station']['address'],
                'longitude': d['station']['longitude'],
                'latitude': d['station']['latitude'],
                'charge_config_id': d['billing']['charge_config_id'],
                'charge_config_name': d['billing']['charge_config_name'],
                'port_count': d['port_count'],
                'campus': d['classification']['campus'],
                'campus_code': d['classification']['campus_code'],
                'confidence': d['classification']['confidence'],
                'audit_status': d['classification']['audit_status'],
                'audit_reason': d['classification']['reason'],
                'signals': d['classification']['signals'],
                'public_station_matches': d['classification'].get('public_station_matches', []),
                'anomalies': d['classification'].get('anomalies', []),
            }
            for d in campus_devices
        ],
    }
    with open(AUDIT_JSON, 'w', encoding='utf-8') as f:
        json.dump(audit_report, f, ensure_ascii=False, indent=2)
        f.write('\n')

    a_lines = [
        '中国矿业大学充电桩交叉核对与多维复核报告',
        '复核时间：%s' % now_iso,
        '在用确认总数：%d 台（南湖校区 %d 台，文昌校区 %d 台），已彻底移除所有非矿大桩信息。' % (
            len(campus_devices), len(nh_devices), len(wc_devices)
        ),
        '',
        '一、与 YL13YE/cumt_charge_status 及 hdh0/where-can-charge 交叉核对结果',
        '  1. 补齐/修正缺失或误标 suid（%d 台）：' % len(REFERENCE_RECONCILIATION['recovered_or_fixed_suids']),
    ]
    for item in REFERENCE_RECONCILIATION['recovered_or_fixed_suids']:
        a_lines.append('     - %s  device_id=%s  [%s] %s：%s' % (
            item['suid'], item['device_id'], item['campus'], item['name'], item['note']
        ))
    a_lines.append('  2. 同二维码换新设备（%d 台）：' % len(REFERENCE_RECONCILIATION['replaced_devices']))
    for item in REFERENCE_RECONCILIATION['replaced_devices']:
        a_lines.append('     - %s  %s -> %s  [%s] %s：%s' % (
            item['suid'], item['old_device_id'], item['new_device_id'], item['campus'], item['name'], item['note']
        ))
    a_lines.append('  3. 两项目中已下线/停用的历史矿大设备（%d 台，接口与端口列表均确认离线解绑）：' % (
        len(REFERENCE_RECONCILIATION['retired_or_offline_historical_devices'])
    ))
    for item in REFERENCE_RECONCILIATION['retired_or_offline_historical_devices']:
        a_lines.append('     - device_id=%s  原suid=%s  [%s] %s（来源：%s）' % (
            item['device_id'], item['former_suid'] or '未知', item['campus'], item['name'], item['source']
        ))
    a_lines.append('')
    a_lines.append('二、后台录入瑕疵复核（共 %d 台存在异地建站坐标或跨校区计费模板，均已精准归类）' % len(anomaly_devices))
    for d in anomaly_devices:
        cls = d['classification']
        a_lines.append('  %s [%s·%s] %s（后台名：%s）' % (
            d['suid'], cls['campus'], d['region'], d['display_name'], d['name']
        ))
        a_lines.append('    判定依据：%s' % cls['reason'])
        for note in cls['anomalies']:
            a_lines.append('    后台备注：%s' % note)
    with open(AUDIT_TXT, 'w', encoding='utf-8') as f:
        f.write('\n'.join(a_lines).rstrip() + '\n')


def parse_range_arg(raw):
    parts = raw.replace('～', '..').replace('~', '..').replace('-', '..').split('..')
    if len(parts) != 2 or not parts[0].isdigit() or not parts[1].isdigit():
        raise argparse.ArgumentTypeError('区间格式应为 START..END，例如 401015032100770..401015032100790')
    return (parts[0], parts[1])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--range', dest='ranges', type=parse_range_arg, action='append',
                        help='额外扫描的 suid 连续区间（仅筛选保留矿大校区设备，非矿大桩自动丢弃）')
    parser.add_argument('--suid', nargs='+', default=[], help='额外补充核验的一个或多个 suid')
    parser.add_argument('--seed-cache', type=Path, help='可选：从本地原始接口响应缓存 JSON 导入')
    parser.add_argument('--refresh-devices', action='store_true', help='重新在线请求全部矿大设备的最新后台信息')
    parser.add_argument('--reclassify-only', action='store_true', help='不发起网络请求，仅对本地矿大设备库重分类并导出')
    parser.add_argument('--workers', type=int, default=16, help='并发请求线程数（默认16）')
    args = parser.parse_args()

    public_stations = load_public_stations()
    overrides = load_overrides()
    cumt_devices = load_existing_cumt_catalog(public_stations, overrides)

    seed_raw = {}
    if args.seed_cache and args.seed_cache.exists():
        with open(args.seed_cache, encoding='utf-8') as f:
            seed_raw = json.load(f)

    if args.reclassify_only:
        filtered = {}
        for suid, d in cumt_devices.items():
            apply_metadata_and_classify(d, public_stations, overrides)
            if d['classification'].get('is_cumt_campus'):
                filtered[suid] = d
        now_iso = datetime.now(BEIJING).isoformat(timespec='seconds')
        write_outputs(filtered, now_iso)
        print('已完成本地矿大设备重分类：共保留矿大在用设备 %d 台。' % len(filtered))
        return 0

    planned_suids = list(DEFAULT_CUMT_SUIDS)
    for start_s, end_s in (args.ranges or []):
        planned_suids.extend(expand_range(start_s, end_s))
    planned_suids.extend(args.suid)
    planned_suids.extend(overrides.keys())
    planned_suids = list(dict.fromkeys(planned_suids))

    to_query = []
    for suid in planned_suids:
        if suid in seed_raw and seed_raw[suid].get('code') in (0, -2):
            body = seed_raw[suid]
            if body.get('code') == 0:
                rec = extract_device_record(suid, body, public_stations, overrides)
                if rec['classification'].get('is_cumt_campus'):
                    cumt_devices[suid] = rec
                else:
                    cumt_devices.pop(suid, None)
            else:
                cumt_devices.pop(suid, None)
            continue
        if suid in cumt_devices and not args.refresh_devices:
            apply_metadata_and_classify(cumt_devices[suid], public_stations, overrides)
            if not cumt_devices[suid]['classification'].get('is_cumt_campus'):
                cumt_devices.pop(suid, None)
            continue
        to_query.append(suid)

    if to_query:
        print('待在线核验 %d 个 suid（并发=%d）...' % (len(to_query), args.workers), flush=True)
        t0 = time.time()
        errors = []
        with ThreadPoolExecutor(max_workers=args.workers) as executor:
            futures = {executor.submit(fetch_suid, s): s for s in to_query}
            for idx, fut in enumerate(as_completed(futures), 1):
                suid = futures[fut]
                body = fut.result()
                code = body.get('code')
                if code == 0:
                    rec = extract_device_record(suid, body, public_stations, overrides)
                    if rec['classification'].get('is_cumt_campus'):
                        cumt_devices[suid] = rec
                    else:
                        cumt_devices.pop(suid, None)
                elif code == -2:
                    cumt_devices.pop(suid, None)
                else:
                    errors.append((suid, body.get('error') or ('code=%s' % code)))
                if idx % 200 == 0 or idx == len(to_query):
                    print('  进度 %d/%d（%.1fs）' % (idx, len(to_query), time.time() - t0), flush=True)
        if errors:
            print('警告：%d 个编号请求异常（前5条：%s）' % (len(errors), errors[:5]), file=sys.stderr)

    now_iso = datetime.now(BEIJING).isoformat(timespec='seconds')
    write_outputs(cumt_devices, now_iso)

    nh = sum(1 for d in cumt_devices.values() if d['classification']['campus_code'] == 'nh')
    wc = sum(1 for d in cumt_devices.values() if d['classification']['campus_code'] == 'wc')
    print('矿大专属设备库构建完成：共 %d 台（南湖校区 %d 台、文昌校区 %d 台），非矿大设备 0 台。' % (
        nh + wc, nh, wc
    ))
    return 0


if __name__ == '__main__':
    sys.exit(main())
