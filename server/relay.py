#!/usr/bin/env python3
"""查询转发服务（可选）。放在自己的服务器上，让交易所密钥可以绑定服务器的固定 IP。

  浏览器（算好签名）→ 本程序 → 交易所

- 只放行下面名单里的查询接口，没有下单、划转、提币。
- Secret 不会经过这里：签名在浏览器里算好。API Key、签名和 Passphrase 只是路过，不保存、不写日志。
- 必须带访问口令才能用，服务器上只存口令的哈希值。
- 只监听本机端口，外面由 Caddy 提供 HTTPS。只用 Python 自带的功能，没有任何依赖。
"""
import hashlib
import hmac
import http.client
import http.server
import json
import os
import re
import socket
import ssl
import sys
import threading
import time
import zlib
from collections import deque
from urllib.parse import urlsplit

PORT = int(os.environ.get('BOARD_PORT', '8787'))
ORIGIN = os.environ.get('BOARD_ORIGIN', '')        # 例如 https://board.example.com
KEY_HASH = os.environ.get('BOARD_KEY_SHA256', '')  # 访问口令的 SHA-256
PER_MINUTE = 300                                   # 每分钟最多转发多少次，避免连累同一个 IP 上的其他程序
MAX_REPLY = 30 * 1024 * 1024

# 允许转发的接口。唯一的 POST 是币安“查询资金账户”，官方规定用 POST。
ALLOW = {
    'api.binance.com': '''GET /api/v3/time|GET /api/v3/ticker/price|GET /api/v3/account|GET /sapi/v1/account/apiRestrictions
        |GET /sapi/v1/simple-earn/locked/position|GET /sapi/v1/margin/account|GET /sapi/v1/margin/isolated/account
        |GET /sapi/v1/asset/wallet/balance|POST /sapi/v1/asset/get-funding-asset''',
    'fapi.binance.com': 'GET /fapi/v3/account',
    'dapi.binance.com': 'GET /dapi/v1/account',
    'papi.binance.com': 'GET /papi/v1/balance|GET /papi/v1/um/positionRisk|GET /papi/v1/cm/positionRisk',
    'www.okx.com': '''GET /api/v5/public/time|GET /api/v5/market/tickers|GET /api/v5/account/config|GET /api/v5/account/balance
        |GET /api/v5/account/positions|GET /api/v5/asset/balances|GET /api/v5/asset/asset-valuation
        |GET /api/v5/finance/savings/balance|GET /api/v5/finance/staking-defi/orders-active''',
    'api.bybit.com': '''GET /v5/market/time|GET /v5/market/tickers|GET /v5/user/query-api|GET /v5/account/wallet-balance
        |GET /v5/asset/transfer/query-account-coins-balance|GET /v5/asset/asset-overview|GET /v5/position/list
        |GET /v5/earn/position|GET /v5/earn/fixed-term/position|GET /v5/earn/advance/position''',
    'api.bitget.com': '''GET /api/v2/public/time|GET /api/v2/spot/market/tickers|GET /api/v2/spot/account/assets
        |GET /api/v2/mix/account/accounts|GET /api/v2/mix/position/all-position|GET /api/v2/earn/account/assets
        |GET /api/v2/account/all-account-balance|GET /api/v3/account/info|GET /api/v3/account/assets
        |GET /api/v3/account/funding-assets|GET /api/v3/position/current-position''',
    'api.gateio.ws': '''GET /api/v4/spot/time|GET /api/v4/spot/tickers|GET /api/v4/account/main_keys|GET /api/v4/wallet/total_balance
        |GET /api/v4/spot/accounts|GET /api/v4/unified/accounts|GET /api/v4/earn/uni/lends
        |GET /api/v4/futures/usdt/accounts|GET /api/v4/futures/btc/accounts
        |GET /api/v4/futures/usdt/positions|GET /api/v4/futures/btc/positions''',
    'fapi.asterdex.com': 'GET /fapi/v1/time|GET /fapi/v4/account',
    'sapi.asterdex.com': 'GET /api/v1/account|GET /api/v1/ticker/price',
}
ALLOW = {host: {rule.strip() for rule in rules.split('|')} for host, rules in ALLOW.items()}
ZERION = re.compile(r'^GET /v1/wallets/[0-9A-Za-z]{26,64}/positions/$')
HEADERS = re.compile(r'^(x-mbx-apikey|ok-access-[a-z]+|x-bapi-[a-z-]+|access-(key|sign|timestamp|passphrase)|key|sign|timestamp)$', re.I)
TLS = ssl.create_default_context()


class RelayError(Exception):
    """能直接给用户看的错误。"""


def check(req):
    """只放行名单里的请求，其他一律拒绝。"""
    method, url, headers = req.get('method', 'GET'), req.get('url'), req.get('headers') or {}
    if not isinstance(url, str) or not re.match(r'^https://[!-~]+\Z', url) or not isinstance(headers, dict):
        raise RelayError('请求格式不对')
    u = urlsplit(url)
    rule = '%s %s' % (method, u.path)
    zerion = u.netloc == 'api.zerion.io' and ZERION.match(rule)
    if not zerion and rule not in ALLOW.get(u.netloc, ()):
        raise RelayError('这个接口不在允许名单里')
    keep = {k: v for k, v in headers.items() if isinstance(v, str) and re.match(r'^[ -~]*\Z', v)
            and (k.lower() == 'authorization' if zerion else HEADERS.match(k))}
    if u.netloc == 'api.bitget.com':
        keep['content-type'] = 'application/json'
    return method, u.netloc, u.path + ('?' + u.query if u.query else ''), keep


class Limiter:
    """控制总频率；哪家说太频繁，就先停一会儿不再去打扰它。"""

    def __init__(self):
        self.lock, self.sent, self.paused = threading.Lock(), deque(), {}

    def enter(self, host):
        now = time.monotonic()
        with self.lock:
            if self.paused.get(host, 0) > now:
                raise RelayError('%s 说请求太频繁，先停两分钟再查' % host)
            while self.sent and self.sent[0] < now - 60:
                self.sent.popleft()
            if len(self.sent) >= PER_MINUTE:
                raise RelayError('查询太频繁，请过一分钟再刷新')
            self.sent.append(now)

    def leave(self, host, status):
        if status in (418, 429):
            with self.lock:
                self.paused[host] = time.monotonic() + 120


LIMIT = Limiter()


def connect(host, timeout):
    """固定走 IPv4：交易所白名单填的是 IPv4，服务器如果也有 IPv6 会对不上。"""
    error = OSError('no address')
    for info in socket.getaddrinfo(host, 443, socket.AF_INET, socket.SOCK_STREAM):
        try:
            return socket.create_connection(info[4], timeout)
        except OSError as e:
            error = e
    raise error


def unzip(data):
    try:
        return zlib.decompressobj(31).decompress(data, MAX_REPLY + 1)
    except zlib.error:
        raise OSError('gzip') from None


class Pool:
    """用过的连接留一小会儿给下次用，省流量也更快。"""

    def __init__(self):
        self.lock, self.idle = threading.Lock(), {}

    def take(self, host):
        with self.lock:
            stock = self.idle.get(host, [])
            while stock:
                conn, since = stock.pop()
                if time.monotonic() - since < 20:
                    return conn
                conn.close()
        return None

    def give(self, host, conn):
        with self.lock:
            stock = self.idle.setdefault(host, [])
            if len(stock) < 4:
                return stock.append((conn, time.monotonic()))
        conn.close()


POOL = Pool()


def dial(host, timeout):
    conn = http.client.HTTPSConnection(host, timeout=timeout)
    conn.auto_open = 0  # 不许它自己重连，否则可能走到 IPv6
    raw = connect(host, 10)
    try:
        raw.settimeout(timeout)
        conn.sock = TLS.wrap_socket(raw, server_hostname=host)
    except BaseException:
        raw.close()
        raise
    return conn


def ask(conn, method, host, target, headers):
    try:
        conn.request(method, target, headers={'user-agent': 'Mozilla/5.0', 'accept': 'application/json', 'accept-encoding': 'gzip', **headers})
        r = conn.getresponse()
        body = r.read(MAX_REPLY + 1)
        if len(body) > MAX_REPLY:
            raise RelayError('%s 返回的内容太大' % host)
    except BaseException:
        conn.close()
        raise
    if not r.will_close:
        POOL.give(host, conn)
    if r.getheader('content-encoding', '').lower() == 'gzip':
        body = unzip(body)
        if len(body) > MAX_REPLY:
            raise RelayError('%s 返回的内容太大' % host)
    return r.status, body


def fetch(method, host, target, headers):
    timeout = 45 if host == 'api.zerion.io' else 20
    conn = POOL.take(host)
    if conn:
        try:
            return ask(conn, method, host, target, headers)
        except socket.timeout:
            raise
        except (OSError, http.client.HTTPException):
            pass  # 对方已经关掉了旧连接，换新的再问一次（都是查询，重复问没有影响）
    return ask(dial(host, timeout), method, host, target, headers)


def relay(req):
    method, host, target, headers = check(req)
    LIMIT.enter(host)
    status, body = fetch(method, host, target, headers)
    LIMIT.leave(host, status)
    return {'status': status, 'body': body.decode('utf-8', 'replace')}


exit_ip = {'ip': None}


def my_ip():
    """交易所会看到的 IP，也就是要填进白名单的那个。"""
    if not exit_ip['ip']:
        _, body = fetch('GET', '1.1.1.1', '/cdn-cgi/trace', {})
        m = re.search(r'^ip=([0-9.]+)$', body.decode('utf-8', 'replace'), re.M)
        if not m:
            raise RelayError('查不到服务器的出口 IP')
        exit_ip['ip'] = m.group(1)
    return dict(exit_ip)


class Handler(http.server.BaseHTTPRequestHandler):
    timeout = 60
    server_version, sys_version = 'relay', ''

    def log_message(self, *a):  # 不留任何访问记录
        pass

    def reply(self, status, data):
        body = json.dumps(data, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header('content-type', 'application/json; charset=utf-8')
        self.send_header('content-length', str(len(body)))
        self.send_header('cache-control', 'no-store')
        self.end_headers()
        self.wfile.write(body)

    def allowed(self):
        origin = self.headers.get('origin')
        key = self.headers.get('x-board-key', '')
        return (origin is None or origin == ORIGIN) and hmac.compare_digest(hashlib.sha256(key.encode('utf-8', 'replace')).hexdigest(), KEY_HASH)

    def attempt(self, fn):
        try:
            data = fn()
        except RelayError as e:
            return self.reply(502, {'error': str(e)})
        except socket.timeout:
            return self.reply(502, {'error': '服务器查询超时，请再刷新一次'})
        except (OSError, http.client.HTTPException):
            return self.reply(502, {'error': '服务器连不上对方，请过一会儿再刷新'})
        return self.reply(200, data)

    def do_GET(self):
        if self.path == '/relay':
            return self.reply(200, {'relay': 1})
        if self.path != '/relay/ip':
            return self.reply(404, {'error': '没有这个地址'})
        return self.attempt(my_ip) if self.allowed() else self.reply(401, {'error': '访问口令不对'})

    def do_POST(self):
        length = self.headers.get('content-length', '')
        if self.path != '/relay' or not length.isdigit() or int(length) > 20000:
            return self.reply(400, {'error': '请求格式不对'})
        raw = self.rfile.read(int(length))
        if not self.allowed():
            return self.reply(401, {'error': '访问口令不对'})
        try:
            req = json.loads(raw)
        except ValueError:
            req = None
        return self.attempt(lambda: relay(req)) if isinstance(req, dict) else self.reply(400, {'error': '请求格式不对'})


class Server(http.server.ThreadingHTTPServer):
    def handle_error(self, *a):  # 连接中途断开属于正常情况，不留记录
        pass


def main():
    if not re.match(r'^https?://[^/]+\Z', ORIGIN) or not re.match(r'^[0-9a-f]{64}\Z', KEY_HASH):
        sys.exit('缺少设置：BOARD_ORIGIN 和 BOARD_KEY_SHA256')
    Server(('127.0.0.1', PORT), Handler).serve_forever()


if __name__ == '__main__':
    main()
