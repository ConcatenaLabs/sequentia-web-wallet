#!/usr/bin/env python3
"""The web wallet as the taker of a payment-lock swap, against SeqDEX's maker on real nodes.

The network, the maker and the relay are those of SeqDEX's daemon/test/paylock/paylock_seqdex.py
(five committee members with explicit finality, Bitcoin Core, the completion service). The taker
is tooling/paylock-regtest-taker.mjs: the page's own modules.

Cases (PAYLOCK_WEB_CASES, all by default); none needs another, so they can run at the same time
with their own --tmpdir and --portseed:
  buy      buys part of an offer; the asset arrives and the maker is paid;
  closed   the page closes once the payment is out: the service delivers the asset;
  gone     the same, and the payment does not confirm in time: the service takes it back;
  resumed  the page closes before it pays, and opens again: the swap goes on and pays once;
  alone    the service dies once the payment is out: the page claims the asset by itself;
  late     the payment does not confirm in time: the wallet takes it back;
  sell     sells the asset; the bitcoin ends at an ordinary address of the wallet;
  refund   sells to a maker that disappears: the asset comes home;
  older    a maker without the payment lock: said so, and nothing committed;
  lost     sells, and every record is gone: the wallet restored from its phrase finds the sale
           with the service's note, and is paid;
  lostpaid the same, once the buyer has claimed and with no service left: the bitcoin is found
           from the chain alone;
  lostback the same, and nobody pays: the service sends the refund with every wallet closed, and
           a restored wallet holds the asset;
  noservice no service takes the refund: nothing is locked.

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
from test_framework.authproxy import JSONRPCException  # noqa: E402
from test_framework.util import assert_equal, get_auth_cookie, rpc_port  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
CASES = os.environ.get("PAYLOCK_WEB_CASES", "buy,closed,gone,resumed,alone,late,sell,refund,older,lost,lostpaid,lostback,noservice,aside,rested").split(",")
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

    def ask(self, cmd, **kw):
        out = subprocess.run([os.environ["NODE"], os.path.join(HERE, "paylock-regtest-taker.mjs")], capture_output=True, text=True,
                             env=dict(os.environ, PLT=json.dumps(self.params(cmd=cmd, **kw))), timeout=60)
        assert out.returncode == 0, out.stderr[-1500:]
        return json.loads(out.stdout.strip().split("\n")[-1])

    def fund(self):
        super().fund()
        spk = self.ask("spk")
        self.miner.sendtoaddress(self.btc().decodescript(spk["btc"])["address"], 2)
        t = self.w["maker"].sendtoaddress(address=self.node.decodescript(spk["seq"])["address"], amount=100,
                                          assetlabel=self.gold, fee_asset_label="bitcoin")
        self.wait_until(lambda: self.mined(t), timeout=60)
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

    def unpaid_lock(self):
        """A purchase the seller locked for and nobody pays, by a browser that forgets it."""
        self.start_maker("maker", "sell")
        code, out = self.end(self.web("web", cmd="run", side="buy", offer=self.offer, atoms=WHOLE // 4, stopAt="locked"))
        assert code == 0 and "PAGE CLOSED" in out, out[-2500:]
        s = self.swap()
        assert len(s["aside"]) == 1, s["aside"]
        self.wait_until(lambda: self.mined(s["lock"]["txid"]), timeout=60)
        os.remove(self.store())
        return s

    def refused(self, name, words):
        code, out = self.end(self.web(name, cmd="run", side="buy", offer=self.offer, atoms=WHOLE // 4))
        assert code == 1 and words in out, out[-2500:]
        assert not self.btc().getrawmempool()
        os.remove(self.store())

    def case_aside(self):
        self.unpaid_lock()
        self.refused("same", "set aside for another swap that is still open")
        # Another maker, with its own key and records, hears of it from the relay.
        self.start_maker("maker2", "sell", True, "-maker-priv", "22" * 32, "-xstate-dir", os.path.join(self.options.tmpdir, "maker2-state"))
        self.refused("other", "set aside for another swap that is still open")
        for to in (1, 2):       # the same bitcoin at new addresses of the wallet
            self.ask("move", to=to)
            self.advance(1)
        self.refused("moved", "set aside for another swap that is still open")
        # Bitcoin that arrived after the lock and has nothing to do with it.
        spk = self.ask("spk")
        self.miner.sendtoaddress(self.btc().decodescript(spk["btc"])["address"], 3)
        self.advance(1)
        before = self.ask("balance")
        t = self.web("fresh", cmd="run", side="buy", offer=self.offer, atoms=WHOLE // 4)
        self.paid()
        self.advance(1)
        self.ended(t, "done")
        assert self.ask("balance")["seq"][self.gold] > before["seq"][self.gold]

    def case_rested(self):
        s = self.unpaid_lock()
        self.advance(s["terms"]["deadline"] - self.btc().getblockcount())
        self.wait_said(self.maker, "refunded in", timeout=480)
        self.refused("again", "not paid in time, so sellers do not accept it again for a day")

    def case_closed(self):
        self.start_maker("maker", "sell")
        code, out = self.end(self.web("web", cmd="run", side="buy", offer=self.offer, stopAt="paid"))
        assert code == 0 and "PAGE CLOSED" in out, out[-2500:]
        self.paid()
        self.advance(1)
        self.bought(WHOLE, SATS)
        self.ended(self.web("again", cmd="resume"), "done")

    def case_gone(self):
        self.start_maker("maker", "sell")
        code, out = self.end(self.web("web", cmd="run", side="buy", offer=self.offer, stopAt="paid"))
        assert code == 0 and "PAGE CLOSED" in out, out[-2500:]
        pay = self.paid()
        self.btc().prioritisetransaction(pay, 0, -COIN)      # no miner takes it
        s = self.swap()
        cancel = s["payment"]["cancel_txid"]
        try:
            self.btc().sendrawtransaction(s["payment"]["cancel"], 0)
            raise AssertionError("Bitcoin took the cancel before its time")
        except JSONRPCException as e:
            assert "non-final" in e.error["message"], e.error
        self.advance(s["terms"]["deadline"] - 2 - self.btc().getblockcount())
        self.wait_until(lambda: cancel in self.btc().getrawmempool(), timeout=60)
        self.advance(1)
        b = self.ask("balance")
        assert self.start["btc"] - 5000 < b["btc"] < self.start["btc"], b
        self.ended(self.web("again", cmd="resume"), "cancelled")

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

    def lose(self):
        """A sale whose lock is mined, and then a browser that forgets everything."""
        self.start_maker("maker", "buy")
        t = self.web("web", cmd="run", side="sell", offer=self.offer)
        self.wait_until(lambda: os.path.exists(self.store()) and self.swap().get("lock") and self.mined(self.swap()["lock"]["txid"]), timeout=90)
        t.kill()
        t.wait(timeout=30)
        s = self.swap()
        os.remove(self.store())
        return s

    def store(self):
        return os.path.join(self.options.tmpdir, "web-store.json")

    def paid_for(self):
        b = self.ask("balance")
        assert SATS - 1000 < b["btc"] - self.start["btc"] < SATS, b

    def case_lost(self):
        s = self.lose()
        t = self.web("restored", cmd="restore")
        self.wait_said(t, "FOUND 1")
        self.wait_until(lambda: os.path.exists(self.store()), timeout=30)
        assert_equal(self.swap()["terms"], s["terms"])
        self.payment("maker")
        self.advance(1)
        self.wait_until(lambda: self.swap().get("collected"), timeout=90)
        self.advance(6)
        self.ended(t, "done")
        self.paid_for()

    def case_lostpaid(self):
        s = self.lose()
        self.payment("maker")
        self.advance(1)
        self.wait_until(lambda: self.balance("maker") > Decimal("719.9"), timeout=90)   # claimed
        self.svc.kill()
        self.svc.wait(timeout=30)
        t = self.web("restored", cmd="restore")
        self.wait_said(t, "FOUND 1")
        self.wait_until(lambda: os.path.exists(self.store()) and self.swap().get("collected"), timeout=90)
        assert_equal(self.swap()["terms"], s["terms"])
        self.advance(6)
        self.ended(t, "done")
        self.paid_for()
        os.remove(self.store())
        code, out = self.end(self.web("again", cmd="restore"))
        assert code == 0 and "FOUND 0" in out, out[-1500:]       # not found twice

    def case_lostback(self):
        self.start_maker("maker", "buy")
        code, out = self.end(self.web("web", cmd="run", side="sell", offer=self.offer, stopAt="locking"))
        assert code == 0 and "PAGE CLOSED" in out, out[-2500:]
        self.maker.kill()                       # the buyer vanishes
        self.maker.wait(timeout=30)
        s = self.swap()
        self.node.sendrawtransaction(s["lock"]["hex"])
        self.wait_until(lambda: self.mined(s["lock"]["txid"]), timeout=60)
        os.remove(self.store())
        self.svc.kill()                         # and the service is restarted meanwhile
        self.svc.wait(timeout=30)
        self.start_service()
        d = s["terms"]["deadline"]
        self.advance(d - self.btc().getblockcount())
        first = self.first_anchored(d)
        self.wait_until(lambda: any(self.mined(r) for r in s["refund_ids"]), timeout=480)
        at = [self.height_of(r) for r in s["refund_ids"] if self.mined(r)]
        assert len(at) == 1 and at[0] >= first + 60, (at, first)
        b = self.ask("balance")
        assert 0 < self.start["seq"][self.gold] - b["seq"][self.gold] < WHOLE * 0.001, b
        code, out = self.end(self.web("restored", cmd="restore"))
        assert code == 0 and "FOUND 0" in out, out[-1500:]

    def case_noservice(self):
        self.start_maker("maker", "buy")
        self.svc.kill()
        self.svc.wait(timeout=30)
        code, out = self.end(self.web("web", cmd="run", side="sell", offer=self.offer))
        assert code == 1 and "FAILED" in out, out[-1500:]
        assert not os.path.exists(self.store())
        assert_equal(self.ask("balance"), self.start)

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
