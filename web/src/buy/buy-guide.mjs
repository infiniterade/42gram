// SPDX-License-Identifier: AGPL-3.0-or-later
// CAW購入ガイド（/buy/）：BNB Chain / Ethereum の USDT から 42 Chain の CAW まで。
// 署名・送金は各サイト（Zaphod Bridge、Dontpanic、QomSwap）で本人が行い、このページは
// 案内・見積もり・チェーンの切り替え・残高の表示だけをします（何も署名させません）。
// 42GRAM の CSP（script-src 'self'）のため、下書きの <script> をここにまとめています。
import './buy-guide.css';
import { fmtUsd, jpBig, priceImpact, quoteForCaw, quoteFromUsdt, readPools, spotCawPerUsdt } from './quote.mjs';

/* ---------- 配色：42GRAM と同じ data-theme（このページは昼と夜。42GRAM の「青」は昼として扱う） ---------- */
(function () {
  let theme = null;
  try { theme = localStorage.getItem('cawGuideTheme.v1'); } catch { /* none */ }
  if (theme !== 'day' && theme !== 'night') {
    let gram = null;
    try { gram = localStorage.getItem('idgram.theme.v1'); } catch { /* none */ }
    theme = gram === 'night' ? 'night' : gram === 'day' || gram === 'blue' ? 'day' :
      (globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'night' : 'day');
  }
  document.documentElement.setAttribute('data-theme', theme);
  // 42GRAM に戻るリンク：同じサイトのトップ。
  for (const a of document.querySelectorAll('[data-gram-home]')) a.setAttribute('href', '/');
})();

/* Day / Night 切替（42GRAM本体と同じ data-theme 方式） */
      (function(){
        "use strict";
        var btn = document.getElementById("themeToggle");
        if (!btn) return;
        function label(){
          var night = document.documentElement.getAttribute("data-theme") === "night";
          btn.textContent = night ? "Day表示に切替" : "Night表示に切替";
        }
        btn.addEventListener("click", function(){
          var next = document.documentElement.getAttribute("data-theme") === "night" ? "day" : "night";
          document.documentElement.setAttribute("data-theme", next);
          try { localStorage.setItem("cawGuideTheme.v1", next); } catch(e){}
          label();
        });
        label();
      })();

/* ---------- 見積もり計算機（プールの残高から。quote.mjs） ---------- */
(function () {
  const $ = (s) => document.querySelector(s);
  const elUsdt = $('#inputUsdt'), elCaw = $('#inputCaw'), elFeePer = $('#bridgeFeePer');
  const status = $('#priceStatus'), linked = $('#linkedStep1');
  let buffer = 0.05;
  let pools = null;

  const parseNum = (v) => { const n = parseFloat(String(v ?? '').replace(/[,\s]/g, '')); return Number.isFinite(n) && n > 0 ? n : null; };
  const parseFee = () => { const n = parseFloat(String(elFeePer?.value ?? '').replace(/,/g, '')); return Number.isFinite(n) && n >= 0 ? n : 0; };
  const cawText = (n) => Number.isFinite(n) ? Math.floor(n).toLocaleString('ja-JP') + ' CAW（約' + jpBig(n) + '）' : '—';

  const STORE_KEY = 'cawGuideState.v1';
  const loadStore = () => { try { const s = JSON.parse(localStorage.getItem(STORE_KEY) || '{}'); return s && typeof s === 'object' ? s : {}; } catch { return {}; } };
  function persistCalc() {
    try { const s = loadStore(); s.calc = { inputCaw: elCaw.value, inputUsdt: elUsdt.value, bridgeFeePer: elFeePer.value, buffer }; localStorage.setItem(STORE_KEY, JSON.stringify(s)); } catch { /* not saved */ }
  }
  (function restoreCalc() {
    const c = loadStore().calc;
    if (!c) return;
    if (typeof c.inputUsdt === 'string') elUsdt.value = c.inputUsdt;
    if (typeof c.inputCaw === 'string') elCaw.value = c.inputCaw;
    if (typeof c.bridgeFeePer === 'string' && c.bridgeFeePer) elFeePer.value = c.bridgeFeePer;
    if ([0.01, 0.03, 0.05, 0.1].includes(c.buffer)) buffer = c.buffer;
    for (const p of document.querySelectorAll('#bufferPills .pill')) p.classList.toggle('active', parseFloat(p.dataset.buffer) === buffer);
  })();

  function setLinked(text, strong) {
    if (!linked) return;
    linked.textContent = '';
    if (!strong) { linked.classList.remove('show'); linked.textContent = text; return; }
    linked.classList.add('show');
    const b = document.createElement('strong');
    b.textContent = strong;
    linked.append('計算機と連動中 — 手順1でブリッジする USDT： ', b, text);
  }

  function clearOut(message) {
    $('#bdQom').textContent = '—'; $('#bdImpact').textContent = '—';
    $('#bdCaw').textContent = message || '—'; $('#bdMin').textContent = '—';
    $('#bdRecommend').textContent = '—';
    setLinked('ブリッジする USDT： ページ上部の計算機で金額を入れると、用意する額がここに出ます。');
  }

  function recalc(source) {
    const feeTotal = parseFee() * 3;
    $('#bdBridgeFeeTotal').textContent = '$' + fmtUsd(feeTotal) + '（$' + fmtUsd(parseFee()) + ' × 3回）';
    persistCalc();
    if (!pools) { clearOut(); return; }
    const spot = spotCawPerUsdt(pools);
    $('#bdSpot').textContent = '1 USDT ≈ ' + jpBig(spot) + ' CAW';

    let usdt = parseNum(elUsdt.value), caw = parseNum(elCaw.value);
    let swapUsdt; // スワップに回す USDT（欲しい枚数から逆算したときは余裕分を上乗せ）
    if (source === 'caw' || (source !== 'usdt' && caw && !usdt)) {
      if (!caw) { elUsdt.value = ''; clearOut(); return; }
      const need = quoteForCaw(caw, pools);
      if (!Number.isFinite(need.usdt)) { elUsdt.value = ''; clearOut('プールにその枚数がありません'); return; }
      usdt = need.usdt;
      swapUsdt = usdt * (1 + buffer);
      elUsdt.value = String(Math.ceil(swapUsdt * 100) / 100);
    } else {
      if (!usdt) { elCaw.value = ''; clearOut(); return; }
      swapUsdt = usdt;
      caw = quoteFromUsdt(usdt, pools).caw;
      elCaw.value = String(Math.floor(caw));
    }
    const got = quoteFromUsdt(swapUsdt, pools);
    $('#bdQom').textContent = jpBig(got.qom) + ' QOM';
    const impact = priceImpact(swapUsdt, got.caw, pools);
    const impactEl = $('#bdImpact');
    impactEl.textContent = (impact * 100).toFixed(1) + '%';
    impactEl.classList.toggle('bad', impact > 0.1);
    $('#bdCaw').textContent = cawText(got.caw);
    $('#bdMin').textContent = cawText(got.caw * (1 - buffer));
    const total = swapUsdt + feeTotal;
    $('#bdRecommend').textContent = fmtUsd(total) + ' USDT';
    setLinked('（スワップ ' + fmtUsd(swapUsdt) + ' ＋ ブリッジ手数料 $' + fmtUsd(feeTotal) + '）＋ ガス代', fmtUsd(total) + ' USDT');
    persistCalc();
  }

  elUsdt.addEventListener('input', () => recalc('usdt'));
  elCaw.addEventListener('input', () => recalc('caw'));
  elFeePer.addEventListener('input', () => recalc('fee'));
  for (const p of document.querySelectorAll('#bufferPills .pill')) {
    p.addEventListener('click', () => {
      for (const x of document.querySelectorAll('#bufferPills .pill')) x.classList.remove('active');
      p.classList.add('active');
      buffer = parseFloat(p.dataset.buffer) || 0;
      recalc(parseNum(elUsdt.value) && document.activeElement !== elCaw ? 'usdt' : 'caw');
    });
  }

  async function load() {
    status.classList.remove('fail', 'ok');
    status.textContent = 'プールの残高を読んでいます…';
    try {
      pools = await readPools();
      status.classList.add('ok');
      status.textContent = 'プールの残高を読みました（' + new Date().toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' }) + ' 時点）。実行する直前に、各サイトの表示でも確かめてください。';
    } catch {
      pools = null;
      status.classList.add('fail');
      status.textContent = 'プールの残高を読めませんでした。少し待って「価格を読み直す」を押してください。';
    }
    recalc('init');
  }
  $('#fetchPriceBtn').addEventListener('click', load);
  load();
})();

(function(){
        "use strict";
        var $ = function(s, r){ return (r||document).querySelector(s); };
        var $$ = function(s, r){ return Array.prototype.slice.call((r||document).querySelectorAll(s)); };

        var CHAINS = {
          eth: { id:"0x1",    dec:1,      name:"Ethereum",   symbol:"ETH" },
          bnb: { id:"0x38",   dec:56,     name:"BNB Chain",  symbol:"BNB" },
          c42: { id:"0x66c9a",dec:421018, name:"42 Chain",   symbol:"42",
                 rpc:"https://evm-rpc.infinitedrive.xyz", explorer:"https://scan.infinitedrive.xyz", fullName:"42 Chain (Infinite Drive)" },
          ql1: { id:"0x2fe",  dec:766,    name:"QL1",        symbol:"QOM",
                 rpc:"https://evm-rpc-ql1.foxxone.one", explorer:"https://scan.qom.one", fullName:"QL1 (QOM Layer One)" }
        };
        function chainByDec(dec){
          for (var k in CHAINS){ if (CHAINS[k].dec === dec) return CHAINS[k]; }
          return null;
        }

        var toastTimer = null;
        function toast(msg){
          var t = $("#toast"); t.textContent = msg; t.classList.add("show");
          clearTimeout(toastTimer);
          toastTimer = setTimeout(function(){ t.classList.remove("show"); }, 2600);
        }

        /* ---------- progress (localStorage に自動保存・再開時に復元) ---------- */
        var STORE_KEY = "cawGuideState.v1";
        function loadStore(){
          try { var s = JSON.parse(localStorage.getItem(STORE_KEY) || "{}"); return (s && typeof s === "object") ? s : {}; }
          catch(e){ return {}; }
        }
        function persistDone(){
          try { var s = loadStore(); s.done = done; localStorage.setItem(STORE_KEY, JSON.stringify(s)); } catch(e){}
        }
        var done = {}; // step number -> true
        (function restoreDone(){
          var saved = loadStore().done;
          if (saved && typeof saved === "object"){
            ["1","2","3","4","5"].forEach(function(k){ if (saved[k]) done[k] = true; });
          }
        })();
        var steps = $$(".step");
        var firstRender = true;
        function renderProgress(){
          var count = Object.keys(done).filter(function(k){ return done[k]; }).length;
          $("#progressText").textContent = count + " / 5 完了";
          $("#progressBar").style.width = (count/5*100) + "%";
          var currentAssigned = false;
          steps.forEach(function(sec){
            var n = sec.getAttribute("data-step");
            var state = $(".state", sec);
            sec.classList.toggle("done", !!done[n]);
            sec.classList.remove("current");
            if (done[n]){ state.textContent = "完了"; }
            else if (!currentAssigned){ sec.classList.add("current"); state.textContent = "次の手順"; currentAssigned = true; }
            else { state.textContent = "未着手"; }
            var btn = $("[data-done]", sec);
            if (btn) btn.textContent = done[n] ? "完了を取り消す" : btn.getAttribute("data-label");
          });
          if (count === 5 && !firstRender) toast("全手順が完了しました。CAW 購入完了です。");
          firstRender = false;
        }
        steps.forEach(function(sec){
          var btn = $("[data-done]", sec);
          btn.setAttribute("data-label", btn.textContent);
          btn.addEventListener("click", function(){
            var n = sec.getAttribute("data-step");
            done[n] = !done[n];
            if (!done[n]) delete done[n];
            persistDone();
            renderProgress();
            if (done[n]){
              var next = steps.filter(function(s){ return !done[s.getAttribute("data-step")]; })[0];
              if (next) next.scrollIntoView({ behavior:"smooth", block:"start" });
            }
          });
        });
        $("#resetBtn").addEventListener("click", function(){
          done = {}; persistDone(); renderProgress(); toast("進捗をリセットしました");
        });
        renderProgress();

        /* ---------- copy ---------- */
        $$("[data-copy]").forEach(function(btn){
          btn.addEventListener("click", function(){
            var text = btn.getAttribute("data-copy");
            function ok(){ toast("コピーしました: " + text.slice(0,10) + "…" + text.slice(-6)); }
            if (navigator.clipboard && navigator.clipboard.writeText){
              navigator.clipboard.writeText(text).then(ok, function(){ fallback(); });
            } else { fallback(); }
            function fallback(){
              var ta = document.createElement("textarea");
              ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0";
              document.body.appendChild(ta); ta.select();
              try { document.execCommand("copy"); ok(); } catch(e){ toast("コピーできませんでした。長押しでコピーしてください"); }
              document.body.removeChild(ta);
            }
          });
        });

        /* ---------- wallet ---------- */
        var account = null;
        var currentChainDec = null;

        function hasWallet(){ return typeof window.ethereum !== "undefined"; }

        function fmtWei(hexWei){
          try {
            var wei = BigInt(hexWei);
            var base = BigInt("1000000000000000000");
            var whole = wei / base;
            var frac = wei % base;
            var fracStr = frac.toString().padStart(18,"0").replace(/0+$/,"");
            if (fracStr.length > 6) fracStr = fracStr.slice(0,6);
            return whole.toString() + (fracStr ? "." + fracStr : "");
          } catch(e){ return "—"; }
        }
        function shortAddr(a){ return a ? a.slice(0,6) + "…" + a.slice(-4) : ""; }
        // 残高は文字として入れる（HTML として読まない。監査 2026-12-10）
        function setBalance(el, value, symbol){
          var unit = document.createElement("span");
          unit.textContent = symbol;
          el.replaceChildren(document.createTextNode(value + " "), unit);
        }

        function rpcBalance(rpcUrl, addr){
          return fetch(rpcUrl, {
            method:"POST",
            headers:{ "Content-Type":"application/json" },
            body: JSON.stringify({ jsonrpc:"2.0", id:1, method:"eth_getBalance", params:[addr, "latest"] })
          }).then(function(r){ return r.json(); })
            .then(function(j){ return j && j.result ? fmtWei(j.result) : "—"; })
            .catch(function(){ return "取得失敗"; });
        }

        function updateChainUI(){
          var el = $("#chainNow");
          if (!account){ el.textContent = "未接続"; el.classList.add("off"); return; }
          var c = chainByDec(currentChainDec);
          el.textContent = "現在のチェーン: " + (c ? c.name + " (" + c.dec + ")" : "不明なチェーン (" + currentChainDec + ")");
          el.classList.remove("off");
        }

        function refreshBalances(){
          if (!account) return;
          $("#balGrid").hidden = false;
          rpcBalance(CHAINS.c42.rpc, account).then(function(v){ setBalance($("#bal42"), v, "42"); });
          rpcBalance(CHAINS.ql1.rpc, account).then(function(v){ setBalance($("#balQom"), v, "QOM"); });
          if (hasWallet()){
            window.ethereum.request({ method:"eth_getBalance", params:[account, "latest"] })
              .then(function(hex){
                var c = chainByDec(currentChainDec);
                setBalance($("#balCur"), fmtWei(hex), c ? c.symbol : "");
              })
              .catch(function(){ $("#balCur").textContent = "取得失敗"; });
          }
        }

        function onAccounts(accs){
          account = (accs && accs.length) ? accs[0] : null;
          var status = $("#walletStatus");
          var addrEl = $("#walletAddr");
          if (account){
            var strong = document.createElement("strong");
            strong.textContent = "接続済み";
            status.replaceChildren(strong, document.createTextNode(" — このアドレスで全手順を進めてください。"));
            addrEl.hidden = false;
            addrEl.textContent = account;
            $("#connectBtn").textContent = "接続済み (" + shortAddr(account) + ")";
            $("#refreshBalBtn").disabled = false;
            refreshBalances();
          } else {
            status.textContent = "ウォレットが切断されました。再度接続してください。";
            addrEl.hidden = true;
            $("#balGrid").hidden = true;
            $("#connectBtn").textContent = "ウォレットを接続";
            $("#refreshBalBtn").disabled = true;
          }
          updateChainUI();
        }

        function onChain(hexId){
          currentChainDec = parseInt(hexId, 16);
          updateChainUI();
          if (account) refreshBalances();
        }

        $("#connectBtn").addEventListener("click", function(){
          if (!hasWallet()){
            toast("EVMウォレット（MetaMask等）が見つかりません。ウォレットのブラウザで開いてください");
            return;
          }
          window.ethereum.request({ method:"eth_requestAccounts" })
            .then(function(accs){
              return window.ethereum.request({ method:"eth_chainId" }).then(function(hex){
                onChain(hex); onAccounts(accs);
                toast("ウォレットを接続しました");
              });
            })
            .catch(function(e){ toast("接続がキャンセルされました"); });
        });

        $("#refreshBalBtn").addEventListener("click", function(){
          refreshBalances(); toast("残高を更新しました");
        });

        function switchChain(key){
          var c = CHAINS[key];
          if (!hasWallet()){
            toast("ウォレットが見つかりません。MetaMask等でこのページを開いてください");
            return;
          }
          window.ethereum.request({ method:"wallet_switchEthereumChain", params:[{ chainId: c.id }] })
            .then(function(){ toast(c.name + " に切り替えました"); })
            .catch(function(err){
              if (err && err.code === 4902 && c.rpc){
                window.ethereum.request({
                  method:"wallet_addEthereumChain",
                  params:[{
                    chainId: c.id,
                    chainName: c.fullName || c.name,
                    rpcUrls: [c.rpc],
                    nativeCurrency: { name: c.symbol, symbol: c.symbol, decimals: 18 },
                    blockExplorerUrls: [c.explorer]
                  }]
                }).then(function(){ toast(c.name + " を追加しました"); })
                  .catch(function(){ toast("ネットワーク追加がキャンセルされました"); });
              } else if (err && err.code === 4001){
                toast("チェーン切替がキャンセルされました");
              } else {
                toast("チェーンを切り替えられませんでした");
              }
            });
        }

        $("#add42Btn").addEventListener("click", function(){ switchChain("c42"); });
        $("#addQl1Btn").addEventListener("click", function(){ switchChain("ql1"); });
        $$("[data-switch]").forEach(function(btn){
          btn.addEventListener("click", function(){ switchChain(btn.getAttribute("data-switch")); });
        });

        if (hasWallet()){
          window.ethereum.request({ method:"eth_accounts" })
            .then(function(accs){
              if (accs && accs.length){
                window.ethereum.request({ method:"eth_chainId" }).then(function(hex){ onChain(hex); onAccounts(accs); });
              }
            }).catch(function(){});
          if (window.ethereum.on){
            window.ethereum.on("accountsChanged", onAccounts);
            window.ethereum.on("chainChanged", onChain);
          }
        }
      })();
