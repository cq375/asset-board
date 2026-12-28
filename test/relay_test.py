"""转发服务自检：python3 test/relay_test.py（不联网）"""
import hashlib, http.client, importlib.util, json, os, sys, threading, unittest
from http.server import ThreadingHTTPServer
os.environ.update(BOARD_ORIGIN='https://board.example.com', BOARD_KEY_SHA256=hashlib.sha256(b'right').hexdigest())
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location('relay', os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'server', 'relay.py'))
relay = importlib.util.module_from_spec(spec); spec.loader.exec_module(relay)
GOOD = {'method': 'GET', 'url': 'https://api.binance.com/api/v3/account?a=1', 'headers': {'X-MBX-APIKEY': 'k', 'Cookie': 'x', 'Host': 'evil'}}


class T(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.sent = []
        relay.fetch = lambda *a: (cls.sent.append(a), (cls.status, b'{"ok":1}'))[1]
        cls.web = ThreadingHTTPServer(('127.0.0.1', 0), relay.Handler)
        threading.Thread(target=cls.web.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.web.shutdown(); cls.web.server_close()

    def setUp(self):
        T.status = 200; self.sent.clear(); relay.LIMIT = relay.Limiter()

    def call(self, body, key='right', path='/relay', method='POST', **headers):
        c = http.client.HTTPConnection('127.0.0.1', self.web.server_port, timeout=5)
        c.request(method, path, body if isinstance(body, (bytes, type(None))) else json.dumps(body), {'x-board-key': key, **headers})
        r = c.getresponse(); out = r.status, json.loads(r.read()); c.close(); return out

    def test_正常转发且只带需要的请求头(self):
        self.assertEqual(self.call(GOOD), (200, {'status': 200, 'body': '{"ok":1}'}))
        self.assertEqual(self.sent, [('GET', 'api.binance.com', '/api/v3/account?a=1', {'X-MBX-APIKEY': 'k'})])

    def test_口令或来源不对就拒绝(self):
        for k, h in (('wrong', {}), ('', {}), ('right', {'origin': 'https://evil.com'}), ('right', {'origin': 'null'})):
            self.assertEqual(self.call(GOOD, k, **h)[0], 401)
        self.assertEqual(self.call(None, 'wrong', '/relay/ip', 'GET')[0], 401)
        self.assertEqual(self.sent, [])
        self.assertEqual(self.call(GOOD, origin='https://board.example.com')[0], 200)

    def test_名单以外的一律不转发(self):
        b = 'https://api.binance.com'
        for m, u in (('POST', b + '/api/v3/order'), ('POST', b + '/api/v3/account'), ('DELETE', b + '/api/v3/account'), ('POST', b + '/sapi/v1/capital/withdraw/apply'), ('GET', b + '/api/v3/account/../order'),
                     ('GET', b + '/api/v3/account%2f..'), ('GET', 'http://api.binance.com/api/v3/account'), ('GET', b + ':22/api/v3/account'), ('GET', 'https://x@api.binance.com/api/v3/account'), ('GET', 'https://api.binance.com.evil.com/api/v3/account'),
                     ('GET', 'https://127.0.0.1/api/v3/account'), ('GET', b + '/api/v3/account\r\nX: 1'), ('GET', b + '/api/v3/account\n'), ('GET', 'https://169.254.169.254/latest'), ('POST', 'https://api.bybit.com/v5/order/create'),
                     ('GET', 'https://api.zerion.io/v1/wallets/../x/positions/'), ('GET', None), (None, b), (['GET'], b)):
            self.assertEqual(self.call({'method': m, 'url': u})[0], 502, (m, u))
        for bad in (b'', b'[]', b'{', b'"x"'):
            self.assertEqual(self.call(bad)[0], 400)
        self.assertEqual(self.sent, [])

    def test_只有Zerion能带登录头(self):
        z = 'https://api.zerion.io/v1/wallets/0x' + '1' * 40 + '/positions/?currency=usd'
        self.call({'url': z, 'headers': {'authorization': 'Basic a', 'KEY': 'b'}}); self.assertEqual(self.sent[0][3], {'authorization': 'Basic a'})
        self.call({**GOOD, 'headers': {'authorization': 'x', 'KEY': 'a\r\nb: c'}}); self.assertEqual(self.sent[1][3], {})

    def test_对方说太频繁就先停(self):
        T.status = 429; self.assertEqual(self.call(GOOD)[1]['status'], 429)
        T.status = 200; self.assertIn('太频繁', self.call(GOOD)[1]['error']); self.assertEqual(len(self.sent), 1)
        self.assertEqual(self.call({**GOOD, 'url': 'https://api.bybit.com/v5/market/time'})[0], 200)

    def test_总频率有上限(self):
        relay.PER_MINUTE = 3
        try: self.assertEqual([self.call(GOOD)[0] for _ in range(5)], [200, 200, 200, 502, 502])
        finally: relay.PER_MINUTE = 300


REAL_FETCH = relay.fetch


class Reuse(unittest.TestCase):
    def test_连接会复用_对方关掉旧连接时自动换新的(self):
        from http.server import BaseHTTPRequestHandler
        opened, drop = [], []

        class H(BaseHTTPRequestHandler):
            protocol_version = 'HTTP/1.1'
            def log_message(self, *a): pass
            def do_GET(self):
                self.send_response(200); self.send_header('content-length', '2'); self.end_headers(); self.wfile.write(b'ok')
                if drop: self.connection.shutdown(2); self.close_connection = True
        web = ThreadingHTTPServer(('127.0.0.1', 0), H); threading.Thread(target=web.serve_forever, daemon=True).start()

        def dial(host, timeout):
            opened.append(host); c = http.client.HTTPConnection('127.0.0.1', web.server_port, timeout=5); c.connect(); c.auto_open = 0; return c
        old, relay.dial = relay.dial, dial
        try:
            for _ in range(3): self.assertEqual(REAL_FETCH('GET', 'x', '/', {}), (200, b'ok'))
            self.assertEqual(len(opened), 1)
            drop.append(1); REAL_FETCH('GET', 'x', '/', {})
            self.assertEqual(REAL_FETCH('GET', 'x', '/', {}), (200, b'ok')); self.assertEqual(len(opened), 2)
        finally:
            relay.dial = old; web.shutdown(); web.server_close()


class Zip(unittest.TestCase):
    def test_解压正常且防止压缩炸弹(self):
        import gzip
        self.assertEqual(relay.unzip(gzip.compress(b'{"a":1}')), b'{"a":1}')
        old, relay.MAX_REPLY = relay.MAX_REPLY, 1000
        try: self.assertEqual(len(relay.unzip(gzip.compress(b'0' * 10**6))), 1001)
        finally: relay.MAX_REPLY = old
        self.assertRaises(OSError, relay.unzip, b'not gzip')


if __name__ == '__main__':
    unittest.main()
