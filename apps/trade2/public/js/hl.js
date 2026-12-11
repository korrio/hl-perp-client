/*
 * hl.js — Hyperliquid L1 action signing + wire helpers.
 * Mirrors hyperliquid-python-sdk 0.24.1 (hyperliquid/utils/signing.py) exactly.
 * Works in the browser (globals `ethers`, `MessagePack`) and in node (require).
 * No network calls happen here except in HL.Client, and only to the two
 * official Hyperliquid API hosts.
 */
(function (root, factory) {
  const HL = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = HL;
  else root.HL = HL;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  const API = {
    mainnet: 'https://api.hyperliquid.xyz',
    testnet: 'https://api.hyperliquid-testnet.xyz',
  };
  const ZERO_ADDR = '0x0000000000000000000000000000000000000000';
  const MAX_DECIMALS_PERP = 6;

  function E() {
    const e = root.ethers;
    if (!e) throw new Error('ethers not loaded');
    return e;
  }
  function M() {
    const m = root.MessagePack;
    if (!m) throw new Error('msgpack not loaded');
    return m;
  }

  // ---------- number formatting (float_to_wire) ----------
  // Python: rounded = f"{x:.8f}"; reject if it loses precision; Decimal(rounded).normalize() -> f"{:f}"
  function floatToWire(x) {
    if (typeof x !== 'number' || !isFinite(x)) throw new Error('floatToWire: bad number ' + x);
    let s = x.toFixed(8);
    if (Math.abs(parseFloat(s) - x) >= 1e-12) throw new Error('floatToWire causes rounding: ' + x);
    if (s.indexOf('.') >= 0) s = s.replace(/0+$/, '').replace(/\.$/, '');
    if (s === '-0') s = '0'; // Python only maps the literal "-0"; ".8f" never yields it, kept for parity
    return s;
  }

  // Python round(x, n): correctly rounded on the EXACT binary value, ties to even.
  // x.toFixed(100) yields the exact decimal expansion of a double (for |x| < 1e21),
  // so we round that digit string ourselves. Number.toFixed alone rounds ties up,
  // which differed from the SDK on e.g. 20.625 -> 2dp.
  function roundTo(x, decimals) {
    if (decimals < 0) decimals = 0;
    if (!isFinite(x) || Math.abs(x) >= 1e21) return x;
    const neg = x < 0;
    const exact = Math.abs(x).toFixed(100);
    const [ip, fp] = exact.split('.');
    const keep = fp.slice(0, decimals), rest = fp.slice(decimals);
    let n = BigInt(ip + keep);
    const first = rest.charCodeAt(0) - 48;
    const tail = /[1-9]/.test(rest.slice(1));
    if (first > 5 || (first === 5 && (tail || (n & 1n) === 1n))) n += 1n;
    let str = n.toString().padStart(decimals + 1, '0');
    if (decimals > 0) str = str.slice(0, str.length - decimals) + '.' + str.slice(str.length - decimals);
    const v = Number(str);
    return neg ? -v : v;
  }

  // Price: max 5 significant figures, at most (6 - szDecimals) decimals (perps).
  // Same recipe as the SDK's _slippage_price: round(float(f"{px:.5g}"), 6 - szDecimals)
  function roundPx(px, szDecimals) {
    if (!(px > 0)) throw new Error('price must be > 0');
    const sig5 = Number(px.toPrecision(5));
    return roundTo(sig5, MAX_DECIMALS_PERP - szDecimals);
  }

  // Size: round DOWN to szDecimals (never exceed the margin the user chose).
  function roundSzDown(sz, szDecimals) {
    const f = Math.pow(10, szDecimals);
    return Number((Math.floor(sz * f + 1e-9) / f).toFixed(szDecimals));
  }
  // Size: nearest, for converting an existing position size (already on the grid).
  function roundSz(sz, szDecimals) {
    return roundTo(sz, szDecimals);
  }

  // ---------- action builders (key order matters for msgpack) ----------
  function orderTypeToWire(t) {
    if (t.limit) return { limit: { tif: t.limit.tif } };
    if (t.trigger) {
      return {
        trigger: {
          isMarket: !!t.trigger.isMarket,
          triggerPx: floatToWire(t.trigger.triggerPx),
          tpsl: t.trigger.tpsl,
        },
      };
    }
    throw new Error('invalid order type');
  }

  // o = {asset, isBuy, limitPx, sz, reduceOnly, orderType, cloid?}
  function orderWire(o) {
    const w = {
      a: o.asset,
      b: !!o.isBuy,
      p: floatToWire(o.limitPx),
      s: floatToWire(o.sz),
      r: !!o.reduceOnly,
      t: orderTypeToWire(o.orderType),
    };
    if (o.cloid) w.c = o.cloid;
    return w;
  }

  function orderAction(wires, grouping) {
    return { type: 'order', orders: wires, grouping: grouping || 'na' };
  }
  function cancelAction(cancels) {
    return { type: 'cancel', cancels: cancels.map((c) => ({ a: c.asset, o: c.oid })) };
  }
  function updateLeverageAction(asset, isCross, leverage) {
    return { type: 'updateLeverage', asset: asset, isCross: !!isCross, leverage: leverage };
  }

  // ---------- intent builders (used by the app AND by the parity test) ----------
  const TRIGGER_SLIPPAGE = 0.10; // limit bound for market TP/SL triggers (same as HL frontend)

  // SDK _slippage_price: px *= (1 +/- slippage); round(float(f"{px:.5g}"), 6 - szDecimals)
  function marketPx(mid, isBuy, slippage, szDecimals) {
    return roundPx(mid * (isBuy ? 1 + slippage : 1 - slippage), szDecimals);
  }

  // Reduce-only market trigger orders that close a position of side `posIsLong`.
  function tpslWires(p) { // {asset, posIsLong, sz, szDecimals, tpPx?, slPx?}
    const closeBuy = !p.posIsLong;
    const out = [];
    for (const [kind, px] of [['tp', p.tpPx], ['sl', p.slPx]]) {
      if (!px) continue;
      out.push(orderWire({
        asset: p.asset, isBuy: closeBuy, sz: p.sz, reduceOnly: true,
        limitPx: marketPx(px, closeBuy, TRIGGER_SLIPPAGE, p.szDecimals),
        orderType: { trigger: { isMarket: true, triggerPx: px, tpsl: kind } },
      }));
    }
    return out;
  }

  // Market (IOC) or Limit (Gtc/Alo) entry, optionally with TP/SL attached (grouping normalTpsl).
  function buildOpen(p) { // {asset, isBuy, sz, mid, slippage, szDecimals, tpPx?, slPx?, limitPx?, tif?}
    const isLimit = p.limitPx != null;
    const entry = orderWire({
      asset: p.asset, isBuy: p.isBuy, sz: p.sz, reduceOnly: false,
      limitPx: isLimit ? roundPx(p.limitPx, p.szDecimals) : marketPx(p.mid, p.isBuy, p.slippage, p.szDecimals),
      orderType: { limit: { tif: isLimit ? (p.tif || 'Gtc') : 'Ioc' } },
    });
    const tpsl = tpslWires({ asset: p.asset, posIsLong: p.isBuy, sz: p.sz, szDecimals: p.szDecimals, tpPx: p.tpPx, slPx: p.slPx });
    return orderAction([entry].concat(tpsl), tpsl.length ? 'normalTpsl' : 'na');
  }

  // TP/SL for an existing position (grouping positionTpsl).
  function buildPositionTpsl(p) { // {asset, posIsLong, sz, szDecimals, tpPx?, slPx?}
    return orderAction(tpslWires(p), 'positionTpsl');
  }

  // Reduce-only IOC market close of `sz` (positive) for a position of side posIsLong.
  function buildClose(p) { // {asset, posIsLong, sz, mid, slippage, szDecimals}
    const isBuy = !p.posIsLong;
    return orderAction([orderWire({
      asset: p.asset, isBuy: isBuy, sz: p.sz, reduceOnly: true,
      limitPx: marketPx(p.mid, isBuy, p.slippage, p.szDecimals),
      orderType: { limit: { tif: 'Ioc' } },
    })], 'na');
  }

  // ---------- signing ----------
  function u64be(n) {
    const b = new Uint8Array(8);
    let v = BigInt(n);
    for (let i = 7; i >= 0; i--) { b[i] = Number(v & 0xffn); v >>= 8n; }
    return b;
  }
  function concat(parts) {
    let len = 0; for (const p of parts) len += p.length;
    const out = new Uint8Array(len); let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  }

  function actionHash(action, vaultAddress, nonce, expiresAfter) {
    const ethers = E();
    const parts = [M().encode(action), u64be(nonce)];
    if (vaultAddress == null) parts.push(new Uint8Array([0]));
    else { parts.push(new Uint8Array([1])); parts.push(ethers.getBytes(vaultAddress)); }
    if (expiresAfter != null) { parts.push(new Uint8Array([0])); parts.push(u64be(expiresAfter)); }
    return ethers.keccak256(concat(parts));
  }

  const L1_DOMAIN = { chainId: 1337, name: 'Exchange', verifyingContract: ZERO_ADDR, version: '1' };
  const AGENT_TYPES = { Agent: [{ name: 'source', type: 'string' }, { name: 'connectionId', type: 'bytes32' }] };

  // Python to_hex(int): "0x" + minimal hex (no zero padding)
  function intHex(h) { return '0x' + BigInt(h).toString(16); }

  // signer: ethers.Wallet or ethers.SigningKey or hex private key
  function signL1Action(signer, action, vaultAddress, nonce, expiresAfter, isMainnet) {
    const ethers = E();
    const sk = typeof signer === 'string' ? new ethers.SigningKey(signer)
      : (signer.signingKey || signer);
    const connectionId = actionHash(action, vaultAddress, nonce, expiresAfter);
    const agent = { source: isMainnet ? 'a' : 'b', connectionId: connectionId };
    const digest = ethers.TypedDataEncoder.hash(L1_DOMAIN, AGENT_TYPES, agent);
    const sig = sk.sign(digest);
    return { r: intHex(sig.r), s: intHex(sig.s), v: sig.v };
  }

  // ---------- response parsing ----------
  const TH = [
    [/does not exist/i, 'ไม่พบบัญชี/กุญแจ API นี้ในเครือข่ายที่เลือก (ตรวจว่าอนุมัติ agent แล้ว และเลือก Mainnet/Testnet ถูก)'],
    [/insufficient margin|Insufficient margin/i, 'มาร์จิ้นไม่พอ'],
    [/minimum value of \$?10|min(imum)? .*\$10|Order must have minimum value/i, 'มูลค่าคำสั่งขั้นต่ำ $10'],
    [/Reduce only order would increase position/i, 'คำสั่งลดโพซิชันจะเพิ่มโพซิชัน (ไม่มีโพซิชันให้ปิด?)'],
    [/could not immediately match/i, 'ไม่มีคู่ซื้อขายในราคานี้ (ลองเพิ่ม slippage)'],
    [/Post only order would have immediately matched|post only/i, 'Post-only ไม่ตั้งให้ เพราะราคานี้จะจับคู่ทันที (ไม่ใช่ Maker)'],
    [/Price must be divisible by tick size|tick size/i, 'ราคาไม่ตรงขั้นราคา (tick size)'],
    [/Invalid leverage|leverage/i, 'ตั้งเลเวอเรจไม่ได้'],
    [/Order has invalid price|invalid price/i, 'ราคาไม่ถูกต้อง (ห่างจากราคาตลาดเกินไป?)'],
    [/Nonce|nonce/i, 'nonce ไม่ถูกต้อง (ลองใหม่อีกครั้ง)'],
    [/Order was never placed|Cancel failed|already canceled|filled/i, 'ยกเลิกไม่ได้ (คำสั่งอาจถูกจับคู่หรือยกเลิกไปแล้ว)'],
  ];
  function thaiFor(msg) {
    for (const [re, th] of TH) if (re.test(msg)) return th;
    return 'เกิดข้อผิดพลาด';
  }

  // Returns [{ok, kind, th, en}] — one per order/cancel status, or one for a top-level error.
  function describeResponse(resp) {
    if (!resp) return [{ ok: false, kind: 'error', th: 'ไม่มีการตอบกลับ', en: 'no response' }];
    if (resp.status !== 'ok') {
      const en = typeof resp.response === 'string' ? resp.response : JSON.stringify(resp);
      return [{ ok: false, kind: 'error', th: thaiFor(en), en: en }];
    }
    const r = resp.response || {};
    const statuses = (r.data && r.data.statuses) || null;
    if (!statuses) return [{ ok: true, kind: 'ok', th: 'สำเร็จ', en: r.type || 'ok' }];
    return statuses.map((s) => {
      if (s === 'success') return { ok: true, kind: 'success', th: 'สำเร็จ', en: 'success' };
      if (typeof s === 'string') return { ok: true, kind: s, th: s === 'waitingForFill' ? 'รอจับคู่' : s === 'waitingForTrigger' ? 'รอถึงราคาทริกเกอร์' : s, en: s };
      if (s.filled) return { ok: true, kind: 'filled', th: `จับคู่แล้ว ${s.filled.totalSz} @ ${s.filled.avgPx}`, en: `filled ${s.filled.totalSz} @ ${s.filled.avgPx} (oid ${s.filled.oid})` };
      if (s.resting) return { ok: true, kind: 'resting', th: `ตั้งคำสั่งแล้ว (oid ${s.resting.oid})`, en: `resting (oid ${s.resting.oid})` };
      if (s.error) return { ok: false, kind: 'error', th: thaiFor(s.error), en: s.error };
      return { ok: true, kind: 'other', th: JSON.stringify(s), en: JSON.stringify(s) };
    });
  }

  // ---------- client ----------
  function Client(opts) {
    this.isMainnet = opts.network === 'mainnet';
    this.base = this.isMainnet ? API.mainnet : API.testnet;
    this.signer = opts.signer || null; // ethers.Wallet (agent)
    this.lastNonce = 0;
    this.fetch = opts.fetch || (root.fetch && root.fetch.bind(root));
  }
  Client.prototype.info = async function (body) {
    const res = await this.fetch(this.base + '/info', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store',
    });
    if (!res.ok) throw new Error('info HTTP ' + res.status);
    return res.json();
  };
  Client.prototype.nextNonce = function () {
    let n = Date.now();
    if (n <= this.lastNonce) n = this.lastNonce + 1;
    this.lastNonce = n;
    return n;
  };
  Client.prototype.exchange = async function (action) {
    if (!this.signer) throw new Error('no signer');
    const nonce = this.nextNonce();
    const signature = signL1Action(this.signer, action, null, nonce, null, this.isMainnet);
    const payload = { action: action, nonce: nonce, signature: signature, vaultAddress: null, expiresAfter: null };
    const res = await this.fetch(this.base + '/exchange', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
      credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store',
    });
    const text = await res.text();
    try { return JSON.parse(text); } catch (e) { return { status: 'err', response: 'HTTP ' + res.status + ': ' + text }; }
  };

  return {
    API, floatToWire, roundPx, roundSz, roundSzDown, orderTypeToWire, orderWire, orderAction,
    cancelAction, updateLeverageAction, actionHash, marketPx, tpslWires, buildOpen, buildPositionTpsl,
    buildClose, TRIGGER_SLIPPAGE, signL1Action, describeResponse, thaiFor, Client,
  };
});
