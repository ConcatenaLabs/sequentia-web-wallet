#!/usr/bin/env python3
"""The web wallet's page over a live payment-lock network, to be tried by hand in a browser.

Starts what tooling/paylock_webwallet.py runs against (five committee nodes, Bitcoin Core, the
completion service, SeqDEX's relay), two makers (one sells GOLD for BTC, one buys it) and
tooling/paylock-page-server.mjs, then waits for commands on http://127.0.0.1:<PORT+1>/<command>:
  mine?n=1              Bitcoin blocks            info               heights, mempool, balances
  fund?spk=<hex>&btc=2&gold=100                   maker?side=sell&lock=1    (re)starts one
  stop?side=sell        kills a maker             service?on=0|1     the completion service
  hold?txid=<id>        no miner takes it         reorg?n=1          replaces n Bitcoin blocks
  page                  restarts the page's server       quit
The variables are those of paylock_webwallet.py; PORT (8090) is the page's. `pkg/` must hold a web
build of the kit with the payment lock.
"""

import json
import os
import queue
import subprocess
import sys
import threading
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

sys.path.insert(0, os.environ["PAYLOCK_SEQDEX_TEST"])
import paylock_seqdex  # noqa: E402
from paylock_seqdex import COIN, PAYLOCK, PayLockSeqdex  # noqa: E402
from test_framework.util import get_auth_cookie, rpc_port  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
PORT = int(os.environ.get("PORT", "8090"))


class PayLockBrowser(PayLockSeqdex):
    def set_test_params(self):
        super().set_test_params()
        self.makers, self.runs = {}, 0

    def maker_args(self, pay_lock):
        a = super().maker_args(pay_lock)
        a[a.index("-xstate-dir") + 1] = os.path.join(self.options.tmpdir, "maker-state-" + self.side)
        return a

    def do_maker(self, side="sell", lock="1", **_):
        self.do_stop(side)
        self.side, self.runs = side, self.runs + 1
        paylock_seqdex.KEY = {"sell": "11", "buy": "22"}[side] * 32
        self.start_maker("maker-%s-%d" % (side, self.runs), side, pay_lock=lock == "1")
        self.makers[side] = self.maker
        return dict(offer=self.offer)

    def do_stop(self, side="sell", **_):
        p = self.makers.pop(side, None)
        if p and p.poll() is None:
            p.kill()
            p.wait(timeout=30)
        return dict(stopped=bool(p))

    def do_mine(self, n="1", **_):
        return dict(blocks=self.advance(int(n)))

    def do_fund(self, spk, btc="0", gold="0", **_):
        if float(btc):
            self.miner.sendtoaddress(self.btc().decodescript(spk)["address"], btc)
        if float(gold):
            self.w["maker"].sendtoaddress(address=self.node.decodescript(spk)["address"], amount=gold,
                                          assetlabel=self.gold, fee_asset_label="bitcoin")
        return dict(ok=True)

    def do_service(self, on="1", **_):
        if self.svc.poll() is None:
            self.svc.terminate()
            self.svc.wait(timeout=30)
        if on == "1":
            self.start_service()
        return dict(on=on)

    def do_hold(self, txid, **_):
        return dict(held=self.btc().prioritisetransaction(txid, 0, -COIN))

    def do_reorg(self, n="1", **_):
        b = self.btc()
        b.invalidateblock(b.getblockhash(b.getblockcount() - int(n) + 1))
        return dict(blocks=b.generateblock(self.address, [])["hash"], more=[b.generateblock(self.address, [])["hash"] for _ in range(int(n))])

    def do_page(self, **_):
        if self.page:
            self.page.kill()
            self.page.wait(timeout=30)
        with open(os.path.join(self.options.tmpdir, "page.log"), "a") as log:
            self.page = subprocess.Popen([os.environ["NODE"], os.path.join(HERE, "paylock-page-server.mjs")], stdout=log, stderr=log,
                                         env=dict(os.environ, PPS=json.dumps(self.conf)))
        self.procs.append(self.page)
        return {}

    def do_info(self, **_):
        h = self.node.getblockheader(self.node.getbestblockhash())
        return dict(btc=self.btc().getblockcount(), pool=self.btc().getrawmempool(), seq=h["height"], anchor=h["anchorheight"],
                    status=h["posstatus"], seqpool=self.node.getrawmempool(), maker=str(self.balance("maker")),
                    maker_btc=str(self.btc("maker").getbalance()),
                    makers={k: "up" if p.poll() is None else "ended" for k, p in self.makers.items()}, service=self.svc.poll() is None)

    def run_test(self):
        paylock_seqdex.CASES = []
        super().run_test()
        self.do_maker("sell")
        self.do_maker("buy")
        u, p = get_auth_cookie(self.nodes[1].datadir, self.chain)
        conf = dict(port=PORT, relay=self.relay_url, service="http://127.0.0.1:%d" % self.svc_port, policy=self.asset,
                    seq=dict(url="http://127.0.0.1:%d" % rpc_port(1), auth="%s:%s" % (u, p)),
                    btc=dict(url="http://127.0.0.1:%d" % rpc_port(0), auth="%s:%s" % (self.btc_user, self.btc_pass)),
                    assets={self.gold: ["GOLD", "Test gold", 8]}, prices=dict(tBTC=50000, GOLD=1000, tSEQ=0.4, USDX=1))
        self.conf, self.page = conf, None
        self.do_page()
        todo = queue.Queue()

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_):
                pass

            def do_GET(self):
                u = urllib.parse.urlparse(self.path)
                back = queue.Queue()
                todo.put((u.path.strip("/"), dict(urllib.parse.parse_qsl(u.query)), back))
                b = json.dumps(back.get(), default=str).encode()
                self.send_response(200)
                self.send_header("content-length", str(len(b)))
                self.end_headers()
                self.wfile.write(b)

        ctl = ThreadingHTTPServer(("127.0.0.1", PORT + 1), Handler)
        threading.Thread(target=ctl.serve_forever, daemon=True).start()
        self.log.info("READY http://127.0.0.1:%d/wallet/", PORT)
        while True:
            name, args, back = todo.get()
            if name == "quit":
                back.put({})
                return
            try:
                back.put(getattr(self, "do_" + name)(**args))
            except Exception as e:
                back.put(dict(error=repr(e)[:600]))


if __name__ == "__main__":
    PayLockBrowser().main()
