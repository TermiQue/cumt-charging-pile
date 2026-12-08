#!/usr/bin/env python3
"""中国矿业大学充电桩实时网页看板本地服务（纯 Python 3 标准库，提供 16 线程并发聚合与秒级缓存加速）。"""
import argparse
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import mimetypes
from pathlib import Path
import sys
import threading
import time
from urllib.error import URLError
from urllib.parse import parse_qs, urlencode, urlparse
from urllib.request import Request, urlopen
import webbrowser

ROOT = Path(__file__).resolve().parent
WEB_DIR = ROOT / 'web'
REF_DIR = ROOT / 'reference'
CATALOG_JSON = ROOT / 'data' / 'campus_device_catalog.json'
WEB_DATA_JS = WEB_DIR / 'data.js'

API_URL = 'https://api.powerliber.com/client/1/device/detail'
FAULT_KEYS = ('flag_over_load', 'flag_over_current', 'flag_over_temperature')
CACHE_TTL_SEC = 15.0
MIN_FORCE_REFRESH_SEC = 3.0

_cache_lock = threading.Lock()
_status_cache = {}  # suid -> (timestamp, normalized_dict)


def load_catalog_devices():
    if not CATALOG_JSON.exists():
        return []
    with open(CATALOG_JSON, encoding='utf-8') as f:
        data = json.load(f)
    return data.get('devices') or []


def sync_web_data_if_needed():
    """若 data/campus_device_catalog.json 比 web/data.js 更新，自动同步设备元数据而保留地图矢量。"""
    if not CATALOG_JSON.exists() or not WEB_DATA_JS.exists():
        return
    if CATALOG_JSON.stat().st_mtime <= WEB_DATA_JS.stat().st_mtime:
        return
    try:
        raw_js = WEB_DATA_JS.read_text(encoding='utf-8')
        prefix = 'window.CUMT_DASHBOARD_DATA = '
        if not raw_js.startswith(prefix):
            return
        existing = json.loads(raw_js[len(prefix):].rstrip().rstrip(';'))
        with open(CATALOG_JSON, encoding='utf-8') as f:
            catalog = json.load(f)

        old_map_by_suid = {
            d['suid']: d.get('map')
            for d in existing.get('devices', [])
            if d.get('suid') and d.get('map')
        }
        billing_templates = {}
        devices_out = []
        for d in catalog.get('devices', []):
            bi = d.get('billing') or {}
            cc_id = str(bi.get('charge_config_id') or 'default')
            if cc_id not in billing_templates and bi.get('charge_config_id'):
                billing_templates[cc_id] = {
                    'id': bi.get('charge_config_id'),
                    'name': bi.get('charge_config_name'),
                    'mode': bi.get('mode'),
                    'unit_name': bi.get('unit_name'),
                    'min_money_fen': bi.get('min_money_fen'),
                    'custom_money_fen': bi.get('custom_money_fen') or [],
                    'power_tiers': bi.get('power_tiers') or [],
                }
            st = d.get('station') or {}
            ow = d.get('ownership') or {}
            md = d.get('model') or {}
            cls = d.get('classification') or {}
            devices_out.append({
                'suid': d['suid'],
                'device_id': d['device_id'],
                'uid': d.get('uid'),
                'campus_code': cls.get('campus_code'),
                'campus': cls.get('campus'),
                'region': d.get('region'),
                'name': d.get('display_name') or d.get('name'),
                'backend_name': d.get('name'),
                'aliases': d.get('aliases') or [],
                'node_index': d.get('node_index') or 1,
                'station_id': st.get('station_id'),
                'station_device_count': st.get('device_count') or 1,
                'port_count': d.get('port_count') or 12,
                'model_code': md.get('code') or 'BL12-KGN',
                'rated_power_w': md.get('rated_output_power_w'),
                'max_port_power_w': md.get('single_port_max_power_w'),
                'org_name': ow.get('org_name'),
                'operator_name': ow.get('operator_name'),
                'billing_id': cc_id if cc_id in billing_templates else None,
                'created_at': d.get('created_at'),
                'map': old_map_by_suid.get(d['suid']),
            })

        existing['updated_at'] = catalog.get('updated_at')
        existing['campus_counts'] = catalog.get('campus_counts')
        existing['region_counts'] = catalog.get('region_counts')
        existing['total_confirmed'] = catalog.get('total_confirmed')
        existing['total_ports'] = catalog.get('total_ports')
        existing['billing_templates'] = billing_templates
        existing['devices'] = devices_out
        WEB_DATA_JS.write_text(
            prefix + json.dumps(existing, ensure_ascii=False, separators=(',', ':')) + ';\n',
            encoding='utf-8',
        )
    except (OSError, ValueError, KeyError, TypeError):
        pass


def normalize_live_device(suid, dev, fallback_ports=12):
    ports = dev.get('port_list')
    if isinstance(ports, str):
        try:
            ports = json.loads(ports)
        except ValueError:
            ports = []
    if not isinstance(ports, list):
        ports = []

    dev_online = dev.get('online_status') == 1
    norm_ports = []
    for p in sorted(ports, key=lambda x: x.get('port_index', 0)):
        port_num = int(p.get('port_index', 0)) + 1
        p_online = dev_online and p.get('online') == 1
        has_fault = any(bool(p.get(k)) for k in FAULT_KEYS)
        power_w = float(p['power']) if p.get('power') is not None else None
        mins = int(p['time_consumed']) if (p.get('charge_status') == 1 and p.get('time_consumed') is not None) else None

        if not p_online:
            kind, label = 'off', '离线'
        elif has_fault:
            kind, label = 'fault', '故障'
        elif p.get('charge_status') == 0:
            kind, label = 'free', '空闲'
        elif p.get('charge_status') == 1:
            if power_w is not None and power_w < 35 and ((mins is not None and mins >= 30) or power_w < 15):
                kind, label = 'soon', '将满'
            else:
                kind, label = 'busy', '充电'
        else:
            kind, label = 'off', '未知'

        norm_ports.append({
            'port': port_num,
            'kind': kind,
            'label': label,
            'power_w': power_w,
            'minutes': mins,
            'last_active_time': p.get('last_active_time') or dev.get('last_active_time'),
        })

    free_ports = [p['port'] for p in norm_ports if p['kind'] == 'free']
    soon_ports = [p['port'] for p in norm_ports if p['kind'] == 'soon']
    busy_ports = [p for p in norm_ports if p['kind'] in ('busy', 'soon')]
    total_power = round(sum(p['power_w'] for p in busy_ports if p['power_w'] and p['power_w'] > 0), 1)

    return {
        'suid': suid,
        'online': dev_online,
        'rssi': dev.get('rssi'),
        'port_count': len(norm_ports) or fallback_ports,
        'free_ports': free_ports,
        'soon_ports': soon_ports,
        'busy_count': len(busy_ports),
        'total_power_w': total_power,
        'last_active_time': dev.get('last_active_time'),
        'ports': norm_ports,
    }


def fetch_one_suid(suid, force_refresh=False):
    now = time.time()
    ttl = MIN_FORCE_REFRESH_SEC if force_refresh else CACHE_TTL_SEC
    with _cache_lock:
        cached = _status_cache.get(suid)
        if cached and (now - cached[0]) <= ttl:
            return cached[1]

    payload = urlencode(dict(client_id=1, app_id='dd', base_app_uid='dd', suid=suid)).encode()
    try:
        req = Request(API_URL, data=payload, method='POST')
        with urlopen(req, timeout=15) as resp:
            body = json.load(resp)
        if body.get('code') == 0 and (body.get('data') or {}).get('device'):
            result = normalize_live_device(suid, body['data']['device'])
        else:
            result = {
                'suid': suid, 'online': False, 'error': 'code=%s' % body.get('code'),
                'port_count': 12, 'free_ports': [], 'soon_ports': [],
                'busy_count': 0, 'total_power_w': 0, 'ports': [],
            }
    except (URLError, ValueError, TimeoutError, OSError) as err:
        result = {
            'suid': suid, 'online': False, 'error': str(err),
            'port_count': 12, 'free_ports': [], 'soon_ports': [],
            'busy_count': 0, 'total_power_w': 0, 'ports': [],
        }

    with _cache_lock:
        _status_cache[suid] = (time.time(), result)
    return result


class DashboardHandler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        sys.stderr.write('[dashboard] %s - %s\n' % (self.address_string(), fmt % args))

    def send_json(self, obj, status=200):
        raw = json.dumps(obj, ensure_ascii=False).encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(raw)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(raw)

    def serve_static_file(self, base_dir, rel_path):
        target = (base_dir / rel_path).resolve()
        if not str(target).startswith(str(base_dir.resolve())) or not target.is_file():
            self.send_error(404, 'Not Found')
            return
        ctype, _ = mimetypes.guess_type(str(target))
        if target.suffix == '.js':
            ctype = 'application/javascript; charset=utf-8'
        elif target.suffix == '.css':
            ctype = 'text/css; charset=utf-8'
        elif target.suffix == '.html':
            ctype = 'text/html; charset=utf-8'
        elif target.suffix == '.svg':
            ctype = 'image/svg+xml'
        raw = target.read_bytes()
        self.send_response(200)
        self.send_header('Content-Type', ctype or 'application/octet-stream')
        self.send_header('Content-Length', str(len(raw)))
        self.send_header('Cache-Control', 'no-cache')
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path

        if path == '/api/catalog':
            if not CATALOG_JSON.exists():
                self.send_json({'error': 'catalog not found'}, status=404)
                return
            with open(CATALOG_JSON, encoding='utf-8') as f:
                self.send_json(json.load(f))
            return

        if path == '/api/status':
            qs = parse_qs(parsed.query)
            campus = (qs.get('campus') or ['nh'])[0]
            force_refresh = (qs.get('refresh') or ['0'])[0] == '1'
            suids_param = qs.get('suids')

            devices = load_catalog_devices()
            valid_suids = {d['suid'] for d in devices if d.get('suid')}
            if suids_param:
                wanted = [
                    s.strip() for part in suids_param for s in part.split(',')
                    if s.strip() in valid_suids
                ]
            elif campus in ('nh', 'wc'):
                wanted = [
                    d['suid'] for d in devices
                    if (d.get('classification') or {}).get('campus_code') == campus
                ]
            else:
                wanted = [d['suid'] for d in devices if d.get('suid')]

            wanted = list(dict.fromkeys(wanted))
            workers = max(1, min(16, len(wanted)))
            with ThreadPoolExecutor(max_workers=workers) as pool:
                items = list(pool.map(lambda s: fetch_one_suid(s, force_refresh), wanted))

            self.send_json({
                'mode': 'local_server',
                'campus': campus,
                'count': len(items),
                'queried_at': int(time.time()),
                'devices': {item['suid']: item for item in items},
            })
            return

        if path.startswith('/reference/'):
            rel = path[len('/reference/'):]
            self.serve_static_file(REF_DIR, rel)
            return

        rel = 'index.html' if path in ('/', '') else path.lstrip('/')
        self.serve_static_file(WEB_DIR, rel)


class ReusableThreadingHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--host', default='127.0.0.1', help='监听地址（默认 127.0.0.1）')
    parser.add_argument('--port', type=int, default=8765, help='监听端口（默认 8765）')
    parser.add_argument('--open', action='store_true', help='启动后自动在默认浏览器打开看板')
    args = parser.parse_args()

    sync_web_data_if_needed()
    server = ReusableThreadingHTTPServer((args.host, args.port), DashboardHandler)
    url = 'http://%s:%d' % (args.host, args.port)
    print('矿大充电桩实时网页看板已启动：%s' % url, flush=True)
    if args.open:
        webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print('\n已停止看板服务。')
    finally:
        server.server_close()
    return 0


if __name__ == '__main__':
    sys.exit(main())
