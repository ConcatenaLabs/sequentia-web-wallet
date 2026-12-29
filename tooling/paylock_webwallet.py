#!/usr/bin/env python3
"""The web wallet as the taker of a payment-lock swap, against SeqDEX's maker on real nodes.

The network, the maker and the relay are those of SeqDEX's daemon/test/paylock/paylock_seqdex.py
(five committee members with explicit finality, Bitcoin Core, the completion service). The taker
is tooling/paylock-regtest-taker.mjs: the page's own modules.

Cases (PAYLOCK_WEB_CASES, all by default); none needs another, so they can run at the same time
with their own --tmpdir and --portseed:
  buy      buys part of an offer; the asset arrives and the maker is paid;
  closed   the page closes once the payment is out: the service delivers the asset;
  resumed  the page closes before it pays, and opens again: the swap goes on and pays once;
  alone    the service dies once the payment is out: the page claims the asset by itself;
  late     the payment does not confirm in time: the wallet takes it back;
  sell     sells the asset; the bitcoin ends at an ordinary address of the wallet;
  refund   sells to a maker that disappears: the asset comes home;
  older    a maker without the payment lock: said so, and nothing committed.

Run from anywhere:
  NODE=<node 22> LWK_PKG=<nodejs build of lwk_wasm> PAYLOCK_SEQDEX_TEST=<seqdex>/daemon/test/paylock \\
    ... and the variables of paylock_seqdex.py ... \\
    python3 paylock_webwallet.py --configfile <node>/test/config.ini --tmpdir <dir>
"""

import json
import os
import subprocess
import sys
from decimal import Decimal

sys.path.insert(0, os.environ["PAYLOCK_SEQDEX_TEST"])
from paylock_seqdex import COIN, SATS, WHOLE, PayLockSeqdex  # noqa: E402
from test_framework.util import assert_equal, get_auth_cookie, rpc_port  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
CASES = os.environ.get("PAYLOCK_WEB_CASES", "buy,closed,resumed,alone,late,sell,refund,older").split(",")
MNEMONIC = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about"


class PayLockWebWallet(PayLockSeqdex):
    def set_test_params(self):
        super().set_test_params()

    def params(self, **kw):
        u, p = get_auth_cookie(self.nodes[1].datadir, self.chain)
        return dict(dict(
            seq=dict(url="http://127.0.0.1:%d" % rpc_port(1), auth="%s:%s" % (u, p)),
            btc=dict(url="http://127.0.0.1:%d" % rpc_port(0), auth="%s:%s" % (self.btc_user, self.btc_pass)),
            policy=self.asset, rates={self.asset: COIN, self.gold: COIN}, mnemonic=MNEMONIC, base=self.gold,
            services=["http://127.0.0.1:%d" % self.svc_port], relay=getattr(self, "relay_url", ""),
            store=os.path.join(self.options.tmpdir, "web-store.json")), **kw)

    def web(self, name, **kw):
        log = open(os.path.join(self.options.tmpdir, name + ".log"), "w")
        p = subprocess.Popen([os.environ["NODE"], os.path.join(HERE, "paylock-regtest-taker.mjs")], stdout=log, stderr=log,
                             env=dict(os.environ, PLT=json.dumps(self.params(**kw))))
        p.log = log.name
        self.procs.append(p)
        return p

    def ask(self, cmd):
        out = subprocess.run([os.environ["NODE"], os.path.join(HERE, "paylock-regtest-taker.mjs")], capture_output=True, text=True,
                             env=dict(os.environ, PLT=json.dumps(self.params(cmd=cmd))), timeout=60)
        assert out.returncode == 0, out.stderr[-1500:]
        return json.loads(out.stdout.strip().split("\n")[-1])

    def fund(self):
        super().fund()
        spk = self.ask("spk")
        self.miner.sendtoaddress(self.btc().decodescript(spk["btc"])["address"], 2)
        t = self.w["maker"].sendtoaddress(address=self.node.decodescript(spk["seq"])["address"], amount=100,
                                          assetlabel=self.gold, fee_asset_label="bitcoin")
        self.wait_until(lambda: self.height_of(t), timeout=60)
        self.advance(8)     # under seven Bitcoin blocks, so a buyer accepts a lock funded from it
        tip = self.btc().getblockcount()
        self.wait_until(lambda: self.node.getblockheader(self.node.getbestblockhash())["anchorheight"] >= tip, timeout=60)
        self.start = self.ask("balance")
        assert_equal(self.start, {"seq": {self.gold: 100 * COIN}, "btc": 2 * COIN})

    def swap(self):
        with open(os.path.join(self.options.tmpdir, "web-store.json"), encoding="utf8") as f:
            swaps = json.load(f)
        assert_equal(len(swaps), 1)
        return swaps[0]

    def paid(self):
        """The one payment waiting to be mined is the page's."""
        self.wait_until(lambda: self.btc().getrawmempool(), timeout=120)
        pool = self.btc().getrawmempool()
        assert_equal(pool, [self.swap()["payment"]["txid"]])
        return pool[0]

    def bought(self, atoms, sats):
        self.wait_until(lambda: self.ask("balance")["seq"][self.gold] > self.start["seq"][self.gold], timeout=60)
        b = self.ask("balance")
        got = b["seq"][self.gold] - self.start["seq"][self.gold]
        assert atoms * 0.998 < got < atoms, got
        spent = self.start["btc"] - b["btc"]
        assert sats < spent < sats + 2000, spent     # once, and the network's fee

    def ended(self, p, status, timeout=120):
        code, out = self.end(p, timeout)
        assert code == 0 and "END " + status in out, out[-2500:]

    # ----------------------------------------------------------------------- cases
    def case_buy(self):
        self.start_maker("maker", "sell")
        t = self.web("web", cmd="run", side="buy", offer=self.offer, atoms=WHOLE // 4)
        self.paid()
        raw = self.btc().getrawtransaction(self.swap()["payment"]["txid"], True)
        assert raw["locktime"] >= self.swap()["terms"]["floor"], raw["locktime"]
        self.advance(1)
        self.ended(t, "done")
        self.wait_said(self.maker, "PAYMENT-LOCK SWAP SETTLED")
        self.bought(WHOLE // 4, SATS // 4)

    def case_closed(self):
        self.start_maker("maker", "sell")
        code, out = self.end(self.web("web", cmd="run", side="buy", offer=self.offer, stopAt="paid"))
        assert code == 0 and "PAGE CLOSED" in out, out[-2500:]
        self.paid()
        self.advance(1)
        self.bought(WHOLE, SATS)
        self.ended(self.web("again", cmd="resume"), "done")

    def case_resumed(self):
        self.start_maker("maker", "sell")
        code, out = self.end(self.web("web", cmd="run", side="buy", offer=self.offer, stopAt="locked"))
        assert code == 0 and "PAGE CLOSED" in out, out[-2500:]
        assert not self.btc().getrawmempool()
        assert_equal(self.swap()["status"], "agreed")
        t = self.web("again", cmd="resume")
        self.paid()
        self.advance(1)
        self.ended(t, "done")
        self.bought(WHOLE, SATS)

    def case_alone(self):
        self.start_maker("maker", "sell")
        t = self.web("web", cmd="run", side="buy", offer=self.offer)
        self.paid()
        self.wait_said(t, "paid: Payment sent")
        self.svc.kill()
        self.svc.wait(timeout=30)
        self.maker.kill()           # nobody else holds the claims
        self.maker.wait(timeout=30)
        self.advance(1)
        self.bought(WHOLE, SATS)
        self.advance(6)
        self.ended(t, "done")

    def case_late(self):
        self.start_maker("maker", "sell")
        t = self.web("web", cmd="run", side="buy", offer=self.offer)
        pay = self.paid()
        self.btc().prioritisetransaction(pay, 0, -COIN)      # no miner takes it
        s = self.swap()
        self.advance(s["terms"]["deadline"] - 2 - self.btc().getblockcount())
        self.wait_until(lambda: s["payment"]["cancel_txid"] in self.btc().getrawmempool(), timeout=60)
        self.advance(1)
        self.ended(t, "cancelled")
        b = self.ask("balance")
        assert self.start["btc"] - 5000 < b["btc"] < self.start["btc"], b
        assert_equal(b["seq"], self.start["seq"])

    def case_sell(self):
        self.start_maker("maker", "buy")
        t = self.web("web", cmd="run", side="sell", offer=self.offer)
        self.payment("maker")
        self.advance(1)
        self.wait_until(lambda: self.btc().getrawmempool(), timeout=60)      # the wallet moves its bitcoin
        self.advance(6)
        self.ended(t, "done")
        b = self.ask("balance")
        assert SATS - 1000 < b["btc"] - self.start["btc"] < SATS, b
        sold = self.start["seq"][self.gold] - b["seq"][self.gold]
        assert WHOLE < sold < WHOLE * 1.001, sold
        self.wait_until(lambda: self.balance("maker") > Decimal("719.9"), timeout=60)

    def case_refund(self):
        self.start_maker("maker", "buy")
        code, out = self.end(self.web("web", cmd="run", side="sell", offer=self.offer, stopAt="locking"))
        assert code == 0 and "PAGE CLOSED" in out, out[-2500:]     # written down, and not even sent
        self.maker.kill()
        self.maker.wait(timeout=30)
        t = self.web("again", cmd="resume")
        s = self.swap()
        self.wait_until(lambda: self.mined(s["lock"]["txid"]), timeout=60)
        d = s["terms"]["deadline"]
        self.advance(d - self.btc().getblockcount())
        first = self.first_anchored(d)
        self.ended(t, "refunded", timeout=480)
        at = self.height_of(self.swap()["refund_txid"])
        assert at >= first + 60, (at, first)
        b = self.ask("balance")
        assert 0 < self.start["seq"][self.gold] - b["seq"][self.gold] < WHOLE * 0.001, b
        assert_equal(b["btc"], self.start["btc"])

    def case_older(self):
        for side, mine, reply in (("sell", "buy", "terms"), ("buy", "sell", "refused")):
            self.start_maker("older-" + side, side, pay_lock=False)
            code, out = self.end(self.web("web-" + mine, cmd="run", side=mine, offer=self.offer))
            assert code == 3 and "UNSUPPORTED " + reply in out, out[-2500:]
            self.maker.kill()
            self.maker.wait(timeout=30)
        assert not os.path.exists(os.path.join(self.options.tmpdir, "web-store.json"))
        assert_equal(self.ask("balance"), self.start)

    def run_test(self):
        import paylock_seqdex
        paylock_seqdex.CASES = CASES
        super().run_test()


if __name__ == "__main__":
    PayLockWebWallet().main()
