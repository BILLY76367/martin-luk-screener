(function () {
  "use strict";

  const STRATEGIES = [
    {
      id: "pullbackLong",
      label: "🟢 9/21 EMA 回調 (主力80%)",
      desc: "Martin Luk 2026 最核心多頭策略：Leading 強勢領頭股 (企穩 50/150 EMA) 回調貼近 9 EMA 或 21 EMA，配合縮量或日內 Undercut & Reclaim (U&R) 提供極窄止蝕位。",
      filter: (s) => s.screens.pullbackLong
    },
    {
      id: "emaCluster",
      label: "⚡ EMA 集結起飛",
      desc: "9 / 21 / 50 EMA 緊密糾纏集結並剛轉向上 (Cluster Spread ≤ 6%)，屬於 Martin 最愛嘅大底起飛「Sweet Spot」。",
      filter: (s) => s.screens.emaCluster
    },
    {
      id: "potent",
      label: "🚀 每日 Potent 異動",
      desc: "模擬 Martin 每日香港早晨跑嘅 Potent Scan：捕捉上一個交易日強勢放量大升、收市貼近全日高位嘅最新領頭股。",
      filter: (s) => s.screens.potent
    },
    {
      id: "parabolic",
      label: "🔴 拋物線過熱 (空)",
      desc: "遠離週線 9 EMA (≥ +15% 或 ≥ 3.5 倍 ADR)，屬於 Martin 沽空黃金/白銀及高潮股嘅過熱警戒區（等跳空高開跌穿開市 AVWAP）。",
      filter: (s) => s.screens.parabolic
    },
    {
      id: "shortPullback",
      label: "🔻 弱勢反彈遇阻 (空)",
      desc: "跌穿 50 EMA 或處於弱勢趨勢，反彈撞返落下跌緊嘅 9 / 21 / 50 EMA 或 60 日高位 AVWAP 阻力（如 SOXX / CRWV / SNDK 沽空型態）。",
      filter: (s) => s.screens.shortPullback
    },
    {
      id: "focus",
      label: "⭐ 我的 Focus List",
      desc: "你親自加星標記嘅每日重點觀察名單（Martin 建議旺市保持 10–20 隻，淡市收窄至 ≤ 5 隻）。",
      filter: (s) => state.focusSet.has(s.symbol)
    },
    {
      id: "all",
      label: "📋 全部 / 分班檢視",
      desc: "完整檢視所有股票，配合下方「分班 (Leading / Mediocre / Lagging / Pillar)」及「成交額分組」模擬 Martin 每日肉眼掃圖流程。",
      filter: () => true
    }
  ];

  const state = {
    strategy: "pullbackLong",
    search: "",
    grade: "ALL",
    dvol: "GTE100M",
    minAdr: 0,
    minRs: 0,
    sort: "score",
    tf: "daily",
    bars: 85,
    cols: 3,
    indicators: { ema9: true, ema21: true, ema50: true, ema150: true, avwap: false },
    focusSet: new Set(JSON.parse(localStorage.getItem("ml_focus_list") || "[]")),
    activeModalStock: null
  };

  const DATA = window.SCREENER_DATA;
  if (!DATA || !Array.isArray(DATA.stocks)) {
    document.getElementById("chartGrid").innerHTML =
      '<div class="empty-state"><h3>未搵到數據檔 (data.js)</h3><p style="margin-top:8px">請先雙擊執行資料夾入面嘅 <strong>Update_And_Open.bat</strong> 抓取最新陰陽燭數據！</p></div>';
    return;
  }

  const stockMap = new Map(DATA.stocks.map((s) => [s.symbol, s]));
  const renderedCharts = [];

  function saveFocus() {
    localStorage.setItem("ml_focus_list", JSON.stringify(Array.from(state.focusSet)));
  }

  function fmtVol(v) {
    if (v >= 1e9) return (v / 1e9).toFixed(2) + "B";
    if (v >= 1e6) return (v / 1e6).toFixed(1) + "M";
    if (v >= 1e3) return (v / 1e3).toFixed(0) + "K";
    return String(v);
  }

  function fmtDVol(m) {
    if (m >= 1000) return "$" + (m / 1000).toFixed(1) + "B";
    return "$" + Math.round(m) + "M";
  }

  function fmtPct(v, showPlus = true) {
    if (v === null || v === undefined || Number.isNaN(v)) return "--";
    const sign = showPlus && v > 0 ? "+" : "";
    return sign + v.toFixed(1) + "%";
  }

  // Render Top Metadata & Market Pulse
  function renderHeader() {
    document.getElementById("metaMarketDate").textContent = DATA.latestMarketDate || "--";
    document.getElementById("metaUpdatedAt").textContent = DATA.updatedAt || "--";
    document.getElementById("metaCount").textContent = DATA.totalTickers;

    const pulseEl = document.getElementById("marketPulseGrid");
    pulseEl.innerHTML = DATA.marketPulse
      .map((p) => {
        const cls = p.chgPct >= 0 ? "pos" : "neg";
        const gCls = p.grade === "Leading" ? "badge-leading" : p.grade === "Lagging" ? "badge-lagging" : "badge-mediocre";
        return `
          <div class="pulse-card" data-sym="${p.symbol}">
            <div class="pulse-top">
              <span>${p.symbol}</span>
              <span class="badge ${gCls}">${p.grade}</span>
            </div>
            <div class="pulse-price">
              <span>${p.price.toFixed(2)}</span>
              <span class="${cls}">${p.chgPct >= 0 ? "+" : ""}${p.chgPct.toFixed(2)}%</span>
            </div>
            <div class="pulse-sub">50E: ${fmtPct(p.distE50)} | W9: ${fmtPct(p.distWE9)}</div>
          </div>`;
      })
      .join("");

    pulseEl.querySelectorAll(".pulse-card").forEach((el) => {
      el.addEventListener("click", () => {
        const st = stockMap.get(el.dataset.sym);
        if (st) openModal(st);
      });
    });

    const b = DATA.breadth;
    document.getElementById("breadthNumbers").innerHTML =
      `<span class="pos">Leading ${b.leading} (${b.leadingPct}%)</span> · ` +
      `<span style="color:#fde047">Mediocre ${b.mediocre} (${b.mediocrePct}%)</span> · ` +
      `<span class="neg">Lagging ${b.lagging} (${b.laggingPct}%)</span>`;
    document.getElementById("barLead").style.width = b.leadingPct + "%";
    document.getElementById("barMed").style.width = b.mediocrePct + "%";
    document.getElementById("barLag").style.width = b.laggingPct + "%";

    const alertEl = document.getElementById("macroAlertBox");
    alertEl.textContent = b.macroAlert;
    alertEl.className = "macro-alert " + (b.macroLevel || "neutral");
  }

  function passesSecondaryFilters(s) {
    if (state.search) {
      const q = state.search.toLowerCase();
      const hay = `${s.symbol} ${s.name} ${s.theme} ${s.tags.join(" ")}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    if (state.grade !== "ALL") {
      if (state.grade === "Pillar") {
        if (!s.pillar) return false;
      } else if (s.grade !== state.grade) {
        return false;
      }
    }
    if (state.dvol !== "ALL" && state.strategy !== "focus") {
      if (state.dvol === "GTE100M") {
        if (!s.foreign && s.avgDVolM < 100) return false;
      } else if (s.dvolTier !== state.dvol) {
        return false;
      }
    }
    if (state.minAdr > 0 && s.adrPct < state.minAdr) return false;
    if (state.minRs > 0 && s.rsRank < state.minRs) return false;
    return true;
  }

  function getFilteredStocks() {
    const strat = STRATEGIES.find((x) => x.id === state.strategy) || STRATEGIES[0];
    const list = DATA.stocks.filter((s) => strat.filter(s) && passesSecondaryFilters(s));

    list.sort((a, b) => {
      switch (state.sort) {
        case "rs": return b.rsRank - a.rsRank;
        case "chg": return b.chgPct - a.chgPct;
        case "chgAsc": return a.chgPct - b.chgPct;
        case "adr": return b.adrPct - a.adrPct;
        case "dvol": return b.avgDVolM - a.avgDVolM;
        case "nearE9": return Math.abs(a.distE9) - Math.abs(b.distE9);
        case "distWE9": return b.distWE9 - a.distWE9;
        default: return b.setupScore - a.setupScore || b.rsRank - a.rsRank;
      }
    });
    return list;
  }

  function renderTabs() {
    const container = document.getElementById("strategyTabs");
    container.innerHTML = STRATEGIES.map((st) => {
      const count = DATA.stocks.filter((s) => st.filter(s) && passesSecondaryFilters(s)).length;
      const active = st.id === state.strategy ? "active" : "";
      return `<button class="tab-btn ${active}" data-id="${st.id}">${st.label}<span class="tab-count">${count}</span></button>`;
    }).join("");

    container.querySelectorAll(".tab-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.strategy = btn.dataset.id;
        // Auto-adjust sort for parabolic/short tabs so the best candidates appear first
        if (state.strategy === "parabolic") state.sort = "distWE9";
        else if (state.strategy === "potent") state.sort = "chg";
        else if (state.strategy === "shortPullback") state.sort = "score";
        else state.sort = "score";
        document.getElementById("sortSelect").value = state.sort;
        renderAll();
      });
    });

    const cur = STRATEGIES.find((x) => x.id === state.strategy);
    document.getElementById("strategyDescText").textContent = cur ? cur.desc : "";
  }

  // =========================================================================
  // High-DPI TradingView-Style HTML5 Canvas Candlestick Chart Renderer
  // =========================================================================
  function drawCandlestickChart(canvas, stock, tf, maxBars, indicators, hoverIdx, readoutEl) {
    const raw = tf === "weekly" ? stock.weekly : stock.daily;
    if (!raw || raw.length === 0) return null;

    const bars = raw.slice(Math.max(0, raw.length - (tf === "weekly" ? Math.min(raw.length, 65) : maxBars)));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = canvas.getBoundingClientRect();
    const W = Math.max(200, Math.floor(rect.width));
    const H = Math.max(150, Math.floor(rect.height));

    if (canvas.width !== Math.floor(W * dpr) || canvas.height !== Math.floor(H * dpr)) {
      canvas.width = Math.floor(W * dpr);
      canvas.height = Math.floor(H * dpr);
    }

    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Clear background
    ctx.fillStyle = "#0c121e";
    ctx.fillRect(0, 0, W, H);

    const padLeft = 6;
    const padRight = 50;
    const padTop = 22;
    const padBottom = 18;
    const volHeight = Math.floor((H - padTop - padBottom) * 0.21);
    const priceTop = padTop;
    const priceBottom = H - padBottom - volHeight - 4;
    const priceH = Math.max(40, priceBottom - priceTop);
    const chartW = W - padLeft - padRight;

    // Price & Volume min/max
    let minP = Infinity;
    let maxP = -Infinity;
    let maxV = 1;
    for (let i = 0; i < bars.length; i++) {
      const b = bars[i];
      if (b[3] < minP) minP = b[3];
      if (b[2] > maxP) maxP = b[2];
      if (b[5] > maxV) maxV = b[5];
      if (tf === "daily") {
        if (indicators.ema9 && b[6]) { minP = Math.min(minP, b[6]); maxP = Math.max(maxP, b[6]); }
        if (indicators.ema21 && b[7]) { minP = Math.min(minP, b[7]); maxP = Math.max(maxP, b[7]); }
        if (indicators.ema50 && b[8]) { minP = Math.min(minP, b[8]); maxP = Math.max(maxP, b[8]); }
        // Only expand axis for 150 EMA if reasonably near price so candles stay readable
        if (indicators.ema150 && b[9] && b[9] > minP * 0.72 && b[9] < maxP * 1.28) {
          minP = Math.min(minP, b[9]); maxP = Math.max(maxP, b[9]);
        }
      } else {
        if (indicators.ema9 && b[6]) { minP = Math.min(minP, b[6]); maxP = Math.max(maxP, b[6]); }
        if (indicators.ema21 && b[7]) { minP = Math.min(minP, b[7]); maxP = Math.max(maxP, b[7]); }
      }
    }

    const pPad = (maxP - minP) * 0.06 || 1;
    minP -= pPad;
    maxP += pPad;

    const yPrice = (p) => priceTop + ((maxP - p) / (maxP - minP)) * priceH;
    const step = chartW / bars.length;
    const candleW = Math.max(1.6, Math.min(10, step * 0.68));
    const xBar = (i) => padLeft + (i + 0.5) * step;

    // Horizontal gridlines & right price axis
    ctx.strokeStyle = "rgba(51, 65, 85, 0.35)";
    ctx.lineWidth = 1;
    ctx.font = "10px ui-monospace, Consolas, monospace";
    ctx.fillStyle = "#64748b";
    ctx.textAlign = "left";
    const gridSteps = 4;
    for (let g = 0; g <= gridSteps; g++) {
      const py = priceTop + (priceH * g) / gridSteps;
      const pv = maxP - ((maxP - minP) * g) / gridSteps;
      ctx.beginPath();
      ctx.moveTo(padLeft, py);
      ctx.lineTo(W - padRight, py);
      ctx.stroke();
      const pTxt = pv >= 1000 ? pv.toFixed(0) : pv >= 100 ? pv.toFixed(1) : pv.toFixed(2);
      ctx.fillText(pTxt, W - padRight + 4, py + 3);
    }

    // Volume separator
    ctx.strokeStyle = "rgba(51, 65, 85, 0.45)";
    ctx.beginPath();
    ctx.moveTo(padLeft, priceBottom + 2);
    ctx.lineTo(W - padRight, priceBottom + 2);
    ctx.stroke();

    // Draw Volume Histogram
    const volBaseY = H - padBottom;
    for (let i = 0; i < bars.length; i++) {
      const b = bars[i];
      const up = b[4] >= b[1];
      const vh = Math.max(1, (b[5] / maxV) * volHeight);
      ctx.fillStyle = up ? "rgba(34, 197, 94, 0.32)" : "rgba(239, 68, 68, 0.32)";
      ctx.fillRect(xBar(i) - candleW / 2, volBaseY - vh, candleW, vh);
    }

    // Draw Candlesticks
    for (let i = 0; i < bars.length; i++) {
      const b = bars[i];
      const x = xBar(i);
      const yO = yPrice(b[1]);
      const yH = yPrice(b[2]);
      const yL = yPrice(b[3]);
      const yC = yPrice(b[4]);
      const up = b[4] >= b[1];
      const color = up ? "#22c55e" : "#ef4444";

      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineWidth = 1;

      // Wick
      ctx.beginPath();
      ctx.moveTo(Math.round(x) + 0.5, yH);
      ctx.lineTo(Math.round(x) + 0.5, yL);
      ctx.stroke();

      // Body
      const top = Math.min(yO, yC);
      const bh = Math.max(1.2, Math.abs(yC - yO));
      ctx.fillRect(x - candleW / 2, top, candleW, bh);
    }

    // Helper to draw overlay curve
    function drawLine(idx, color, width, dashed) {
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      if (dashed) ctx.setLineDash([4, 3]);
      ctx.beginPath();
      let started = false;
      for (let i = 0; i < bars.length; i++) {
        const val = bars[i][idx];
        if (val === null || val === undefined || val <= 0) { started = false; continue; }
        const y = yPrice(val);
        if (y < priceTop - 30 || y > priceBottom + 30) { started = false; continue; }
        const x = xBar(i);
        if (!started) { ctx.moveTo(x, y); started = true; }
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.restore();
    }

    // Draw EMAs & AVWAPs
    if (tf === "daily") {
      if (indicators.ema150) drawLine(9, "#c084fc", 1.3, false);
      if (indicators.ema50)  drawLine(8, "#fb923c", 1.5, false);
      if (indicators.ema21)  drawLine(7, "#facc15", 1.4, false);
      if (indicators.ema9)   drawLine(6, "#38bdf8", 1.4, false);
      if (indicators.avwap) {
        drawLine(10, "#f472b6", 1.2, true);
        drawLine(11, "#2dd4bf", 1.2, true);
      }
    } else {
      if (indicators.ema21) drawLine(7, "#facc15", 1.6, false);
      if (indicators.ema9)  drawLine(6, "#38bdf8", 1.6, false);
    }

    // Latest Close horizontal dashed line + price tag
    const lastB = bars[bars.length - 1];
    const lastY = yPrice(lastB[4]);
    const isUpLast = lastB[4] >= (bars.length > 1 ? bars[bars.length - 2][4] : lastB[1]);
    ctx.save();
    ctx.setLineDash([2, 3]);
    ctx.strokeStyle = isUpLast ? "rgba(34,197,94,0.55)" : "rgba(239,68,68,0.55)";
    ctx.beginPath();
    ctx.moveTo(padLeft, lastY);
    ctx.lineTo(W - padRight, lastY);
    ctx.stroke();
    ctx.restore();

    ctx.fillStyle = isUpLast ? "#16a34a" : "#dc2626";
    ctx.fillRect(W - padRight + 1, lastY - 7, padRight - 2, 14);
    ctx.fillStyle = "#ffffff";
    ctx.font = "bold 9.5px ui-monospace, Consolas, monospace";
    const lpTxt = lastB[4] >= 1000 ? lastB[4].toFixed(0) : lastB[4] >= 100 ? lastB[4].toFixed(1) : lastB[4].toFixed(2);
    ctx.fillText(lpTxt, W - padRight + 4, lastY + 3);

    // Date labels at bottom
    ctx.fillStyle = "#64748b";
    ctx.font = "9.5px ui-monospace, Consolas, monospace";
    ctx.textAlign = "center";
    const dateTicks = [0, Math.floor(bars.length / 2), bars.length - 1];
    dateTicks.forEach((idx) => {
      const lbl = bars[idx][0].slice(5); // MM-DD
      const x = Math.max(22, Math.min(W - padRight - 18, xBar(idx)));
      ctx.fillText(lbl, x, H - 4);
    });

    // Crosshair & Readout on Hover
    if (hoverIdx !== null && hoverIdx >= 0 && hoverIdx < bars.length) {
      const hb = bars[hoverIdx];
      const hx = xBar(hoverIdx);
      const hy = yPrice(hb[4]);
      ctx.save();
      ctx.strokeStyle = "rgba(148, 163, 184, 0.5)";
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(hx, priceTop);
      ctx.lineTo(hx, volBaseY);
      ctx.moveTo(padLeft, hy);
      ctx.lineTo(W - padRight, hy);
      ctx.stroke();
      ctx.restore();

      if (readoutEl) {
        const emaInfo = tf === "daily"
          ? ` 9E:${hb[6]} 21E:${hb[7]} 50E:${hb[8]}`
          : ` W9E:${hb[6]} W21E:${hb[7]}`;
        readoutEl.textContent = `${hb[0]} O:${hb[1]} H:${hb[2]} L:${hb[3]} C:${hb[4]} V:${fmtVol(hb[5])}${emaInfo}`;
      }
    } else if (readoutEl) {
      const b = lastB;
      const emaInfo = tf === "daily"
        ? `9E:${b[6]}  21E:${b[7]}  50E:${b[8]}`
        : `W9E:${b[6]}  W21E:${b[7]}`;
      readoutEl.textContent = `${b[0]}  C:${b[4]}  ${emaInfo}`;
    }

    return { bars, padLeft, step, count: bars.length };
  }

  function attachChartInteraction(canvas, stock, tf, maxBars, indicators, readoutEl) {
    let meta = drawCandlestickChart(canvas, stock, tf, maxBars, indicators, null, readoutEl);
    const entry = {
      redraw: () => {
        meta = drawCandlestickChart(canvas, stock, tf, maxBars, indicators, null, readoutEl);
      }
    };
    renderedCharts.push(entry);

    canvas.onmousemove = (e) => {
      if (!meta) return;
      const r = canvas.getBoundingClientRect();
      const x = e.clientX - r.left;
      const idx = Math.floor((x - meta.padLeft) / meta.step);
      if (idx >= 0 && idx < meta.count) {
        drawCandlestickChart(canvas, stock, tf, maxBars, indicators, idx, readoutEl);
      }
    };
    canvas.onmouseleave = () => {
      drawCandlestickChart(canvas, stock, tf, maxBars, indicators, null, readoutEl);
    };
  }

  // Render Grid of Candlestick Cards
  function renderGrid() {
    renderedCharts.length = 0;
    const list = getFilteredStocks();
    const grid = document.getElementById("chartGrid");
    grid.className = "chart-grid cols-" + state.cols;

    document.getElementById("resultSummary").innerHTML =
      `共搵到 <strong>${list.length}</strong> 隻符合條件股票（${state.tf === "daily" ? "日線圖" : "週線圖"}）` +
      (state.focusSet.size > 0 ? ` · ⭐ Focus List 已有 <strong>${state.focusSet.size}</strong> 隻` : "");

    if (list.length === 0) {
      grid.innerHTML =
        '<div class="empty-state" style="grid-column:1/-1"><h3>目前篩選條件下未有符合嘅股票</h3><p style="margin-top:8px">可以試下放寬「成交額分組」、「最低 ADR% / RS」或者切換其他策略分頁。</p></div>';
      return;
    }

    grid.innerHTML = list
      .map((s) => {
        const gCls = s.grade === "Leading" ? "badge-leading" : s.grade === "Lagging" ? "badge-lagging" : "badge-mediocre";
        const chgCls = s.chgPct >= 0 ? "pos" : "neg";
        const starred = state.focusSet.has(s.symbol);
        const tagHtml = s.tags
          .map((t) => {
            const cls = t.includes("空") ? "badge-sig-short" : t.includes("過熱") || t.includes("跳空") ? "badge-sig-hot" : "badge-sig-long";
            return `<span class="badge ${cls}">${t}</span>`;
          })
          .join("");
        const stopOk = s.stopDistPct <= s.adrPct * 0.5 && s.stopDistPct <= 4.5;
        return `
          <article class="stock-card" data-sym="${s.symbol}">
            <div class="card-header">
              <div>
                <div class="card-title-row">
                  <button class="star-btn ${starred ? "starred" : ""}" data-star="${s.symbol}" title="加入/移除 Focus List">${starred ? "★" : "☆"}</button>
                  <span class="ticker-sym" data-open="${s.symbol}">${s.symbol}</span>
                  <span class="badge ${gCls}">${s.grade}</span>
                  ${s.pillar ? '<span class="badge badge-pillar">Pillar</span>' : ""}
                </div>
                <div class="ticker-name">${s.name} · ${s.theme}</div>
              </div>
              <div class="price-block">
                <div class="price-val">${s.price.toFixed(2)}</div>
                <div class="chg-val ${chgCls}">${s.chgPct >= 0 ? "+" : ""}${s.chgPct.toFixed(2)}%</div>
              </div>
            </div>
            <div class="card-tags">
              ${tagHtml || `<span class="badge badge-theme">${s.theme}</span>`}
            </div>
            <div class="chart-box" data-open="${s.symbol}">
              <canvas class="chart-canvas" id="cv-${s.symbol.replace(/[^a-zA-Z0-9]/g, "_")}"></canvas>
              <div class="hover-readout" id="ro-${s.symbol.replace(/[^a-zA-Z0-9]/g, "_")}"></div>
            </div>
            <div class="card-metrics">
              <div class="metric-cell"><span class="metric-lbl">ADR%</span><span class="metric-val" style="color:${s.adrPct >= 4 ? "#4ade80" : "#cbd5e1"}">${s.adrPct.toFixed(1)}%</span></div>
              <div class="metric-cell"><span class="metric-lbl">$成交額</span><span class="metric-val">${s.foreign ? "海外" : fmtDVol(s.avgDVolM)}</span></div>
              <div class="metric-cell"><span class="metric-lbl">RS</span><span class="metric-val" style="color:${s.rsRank >= 75 ? "#38bdf8" : "#cbd5e1"}">${s.rsRank}</span></div>
              <div class="metric-cell"><span class="metric-lbl">距9E</span><span class="metric-val">${fmtPct(s.distE9)}</span></div>
              <div class="metric-cell"><span class="metric-lbl">距週9E</span><span class="metric-val" style="color:${s.distWE9 >= 15 ? "#fb923c" : "#cbd5e1"}">${fmtPct(s.distWE9)}</span></div>
              <div class="metric-cell"><span class="metric-lbl">LOD止蝕</span><span class="metric-val" style="color:${stopOk ? "#4ade80" : "#94a3b8"}">${s.stopDistPct.toFixed(1)}%</span></div>
            </div>
          </article>`;
      })
      .join("");

    // Bind events & draw all canvases
    list.forEach((s) => {
      const safeId = s.symbol.replace(/[^a-zA-Z0-9]/g, "_");
      const cv = document.getElementById("cv-" + safeId);
      const ro = document.getElementById("ro-" + safeId);
      if (cv) {
        attachChartInteraction(cv, s, state.tf, state.bars, state.indicators, ro);
      }
    });

    grid.querySelectorAll("[data-star]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const sym = btn.dataset.star;
        if (state.focusSet.has(sym)) state.focusSet.delete(sym);
        else state.focusSet.add(sym);
        saveFocus();
        renderAll();
      });
    });

    grid.querySelectorAll("[data-open]").forEach((el) => {
      el.addEventListener("click", () => {
        const st = stockMap.get(el.dataset.open);
        if (st) openModal(st);
      });
    });
  }

  // =========================================================================
  // Dual-Timeframe Detail Modal + 0.3% Risk Position Calculator
  // =========================================================================
  function openModal(s) {
    state.activeModalStock = s;
    const modal = document.getElementById("detailModal");
    modal.classList.add("open");

    document.getElementById("modalTitle").textContent = `${s.symbol}  ${s.price.toFixed(2)} (${s.chgPct >= 0 ? "+" : ""}${s.chgPct.toFixed(2)}%)`;
    document.getElementById("modalSubtitle").textContent = `${s.name} · ${s.theme} · ${s.lastDate}`;

    const gCls = s.grade === "Leading" ? "badge-leading" : s.grade === "Lagging" ? "badge-lagging" : "badge-mediocre";
    document.getElementById("modalBadges").innerHTML =
      `<span class="badge ${gCls}">${s.grade}</span>` +
      s.tags.map((t) => `<span class="badge badge-sig-long">${t}</span>`).join("");

    const tvSym = s.symbol.replace(".KS", "");
    document.getElementById("modalTvLink").href = `https://www.tradingview.com/chart/?symbol=${encodeURIComponent(tvSym)}`;

    const starBtn = document.getElementById("modalStarBtn");
    const updateStarBtn = () => {
      const has = state.focusSet.has(s.symbol);
      starBtn.textContent = has ? "★ 已在 Focus List" : "☆ 加入 Focus List";
    };
    updateStarBtn();
    starBtn.onclick = () => {
      if (state.focusSet.has(s.symbol)) state.focusSet.delete(s.symbol);
      else state.focusSet.add(s.symbol);
      saveFocus();
      updateStarBtn();
      renderTabs();
      renderGrid();
    };

    // Checklist
    const stopRatio = s.adrPct > 0 ? s.stopDistPct / s.adrPct : 0;
    const checks = [
      ["分班位置 (50 / 150 EMA)", s.grade === "Leading" ? "✅ Leading 精英班 (企穩雙線)" : s.grade === "Lagging" ? "🔻 Lagging 留堂班 (跌穿雙線，只宜觀察沽空)" : "⚠️ Mediocre 普通班 (夾在 50/150 EMA 間)"],
      ["流動性分組 (20日均成交額)", s.foreign ? "🌐 海外核心龍頭" : s.avgDVolM >= 500 ? `✅ >$500M 超大型 (${fmtDVol(s.avgDVolM)})` : s.avgDVolM >= 100 ? `✅ $100M–$500M (${fmtDVol(s.avgDVolM)})` : `⚠️ 低於 $100M (${fmtDVol(s.avgDVolM)})`],
      ["波幅動力 (20日 ADR%)", s.adrPct >= 7 ? `🔥 ${s.adrPct}% (高彈性飆股)` : s.adrPct >= 4 ? `✅ ${s.adrPct}% (達 4% 標準)` : `⚠️ ${s.adrPct}% (偏慢)`],
      ["相對強度 (RS / 3M回報)", `RS ${s.rsRank} · 1M: ${fmtPct(s.ret1M)} · 3M: ${fmtPct(s.ret3M)} · 6M: ${fmtPct(s.ret6M)}`],
      ["9 / 21 / 50 EMA 距離與集結度", `9E: ${fmtPct(s.distE9)} | 21E: ${fmtPct(s.distE21)} | 50E: ${fmtPct(s.distE50)} | 集結寬度: ${s.clusterSpread}%`],
      ["週線 9 EMA 過熱度 (Martin 警戒 >15-17%)", s.distWE9 >= 15 ? `🔴 偏過熱 (${fmtPct(s.distWE9)}，相當於 ${s.we9InAdr}x ADR)` : `✅ 健康區間 (${fmtPct(s.distWE9)})`],
      ["今日低位止蝕 vs 0.5x ADR 黃金法則", stopRatio <= 0.5 && s.stopDistPct <= 4.5 ? `✅ 極窄止蝕 (${s.stopDistPct}%，為 ${stopRatio.toFixed(2)}x ADR)` : `⚠️ 止蝕距離 ${s.stopDistPct}% (${stopRatio.toFixed(2)}x ADR)，可等 15 分鐘圖搵更窄切入點`],
      ["近 3 日縮量程度 (vs 20日均量)", s.volDryRatio <= 0.8 ? `✅ 明顯縮量 (${s.volDryRatio}x 均量)` : `${s.volDryRatio}x 均量 (今日量比: ${s.relVol}x)`]
    ];

    document.getElementById("modalChecklist").innerHTML = checks
      .map(([k, v]) => `<li><span style="color:#94a3b8">${k}</span><strong style="text-align:right">${v}</strong></li>`)
      .join("");

    // Init Calculator
    const savedAcct = localStorage.getItem("ml_account_size");
    if (savedAcct) document.getElementById("calcAccount").value = savedAcct;
    document.getElementById("calcEntry").value = s.price.toFixed(2);
    document.getElementById("calcStop").value = s.dayLow.toFixed(2);
    recalcPosition();

    // Draw Daily + Weekly Dual Charts
    requestAnimationFrame(() => {
      const fullInd = { ema9: true, ema21: true, ema50: true, ema150: true, avwap: true };
      attachChartInteraction(
        document.getElementById("modalDailyCanvas"),
        s, "daily", 120, fullInd,
        document.getElementById("modalDailyReadout")
      );
      attachChartInteraction(
        document.getElementById("modalWeeklyCanvas"),
        s, "weekly", 65, fullInd,
        document.getElementById("modalWeeklyReadout")
      );
    });
  }

  function recalcPosition() {
    const s = state.activeModalStock;
    if (!s) return;
    const acct = parseFloat(document.getElementById("calcAccount").value) || 0;
    const riskPct = parseFloat(document.getElementById("calcRiskPct").value) || 0.3;
    const entry = parseFloat(document.getElementById("calcEntry").value) || 0;
    const stop = parseFloat(document.getElementById("calcStop").value) || 0;
    localStorage.setItem("ml_account_size", String(acct));

    const riskAmt = acct * (riskPct / 100);
    const diff = Math.abs(entry - stop);
    const stopPct = entry > 0 ? (diff / entry) * 100 : 0;
    const shares = diff > 0 ? Math.floor(riskAmt / diff) : 0;
    const posVal = shares * entry;
    const posPct = acct > 0 ? (posVal / acct) * 100 : 0;
    const adrRatio = s.adrPct > 0 ? stopPct / s.adrPct : 0;

    document.getElementById("resRiskAmt").textContent = "$" + riskAmt.toFixed(0);
    document.getElementById("resStopPct").textContent = stopPct.toFixed(2) + "%";
    document.getElementById("resShares").textContent = shares.toLocaleString() + " 股";
    document.getElementById("resPosVal").textContent = "$" + Math.round(posVal).toLocaleString();
    document.getElementById("resPosPct").textContent = posPct.toFixed(1) + "%";
    document.getElementById("resAdrRatio").textContent = adrRatio.toFixed(2) + "x";

    const adv = document.getElementById("calcAdvice");
    if (diff <= 0) {
      adv.className = "calc-warn macro-alert warn";
      adv.textContent = "請確保入場價同止蝕價唔同。";
    } else if (posPct > 25) {
      adv.className = "calc-warn macro-alert warn";
      adv.textContent = `⚠️ 提示：計算出倉位佔戶口 ${posPct.toFixed(1)}%，超過 Martin 正常單倉上限 (21–25%)，一般股建議封頂喺 25% 以防隔夜跳空風險！`;
    } else if (adrRatio > 0.6) {
      adv.className = "calc-warn macro-alert warn";
      adv.textContent = `⚠️ 止蝕距離為 ${adrRatio.toFixed(2)}x ADR，偏闊。可等開市後落 15 分鐘圖搵更貼近 9/21 EMA 嘅窄止蝕位。`;
    } else {
      adv.className = "calc-warn macro-alert bull";
      adv.textContent = `✅ 符合 Martin Luk 風控標準！止蝕僅 ${stopPct.toFixed(2)}% (${adrRatio.toFixed(2)}x ADR)，倉位 ${posPct.toFixed(1)}% 屬健康範圍。`;
    }
  }

  function renderAll() {
    renderTabs();
    renderGrid();
  }

  // Wire up Controls
  document.getElementById("searchInput").addEventListener("input", (e) => {
    state.search = e.target.value.trim();
    renderAll();
  });
  document.getElementById("gradeFilter").addEventListener("change", (e) => {
    state.grade = e.target.value;
    renderAll();
  });
  document.getElementById("dvolFilter").addEventListener("change", (e) => {
    state.dvol = e.target.value;
    renderAll();
  });
  document.getElementById("adrFilter").addEventListener("change", (e) => {
    state.minAdr = parseFloat(e.target.value) || 0;
    renderAll();
  });
  document.getElementById("rsFilter").addEventListener("change", (e) => {
    state.minRs = parseFloat(e.target.value) || 0;
    renderAll();
  });
  document.getElementById("sortSelect").addEventListener("change", (e) => {
    state.sort = e.target.value;
    renderGrid();
  });

  document.querySelectorAll("#tfGroup .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#tfGroup .seg-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.tf = btn.dataset.tf;
      renderGrid();
    });
  });

  document.querySelectorAll("#barsGroup .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#barsGroup .seg-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.bars = parseInt(btn.dataset.bars, 10);
      renderGrid();
    });
  });

  document.querySelectorAll("#colsGroup .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#colsGroup .seg-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.cols = parseInt(btn.dataset.cols, 10);
      renderGrid();
    });
  });

  document.querySelectorAll("#indicatorToggles .ind-toggle").forEach((el) => {
    el.addEventListener("click", () => {
      const k = el.dataset.ind;
      state.indicators[k] = !state.indicators[k];
      el.classList.toggle("active", state.indicators[k]);
      renderGrid();
    });
  });

  document.getElementById("btnCopyFocus").addEventListener("click", () => {
    const syms = getFilteredStocks().map((s) => s.symbol).join(",");
    if (!syms) return;
    navigator.clipboard.writeText(syms).then(() => {
      const btn = document.getElementById("btnCopyFocus");
      const old = btn.textContent;
      btn.textContent = "✅ 已複製 " + syms.split(",").length + " 個代碼";
      setTimeout(() => (btn.textContent = old), 1800);
    });
  });

  // Modal Close & Calculator Listeners
  document.getElementById("modalCloseBtn").addEventListener("click", () => {
    document.getElementById("detailModal").classList.remove("open");
  });
  document.getElementById("detailModal").addEventListener("click", (e) => {
    if (e.target.id === "detailModal") e.target.classList.remove("open");
  });
  ["calcAccount", "calcRiskPct", "calcEntry", "calcStop"].forEach((id) => {
    document.getElementById(id).addEventListener("input", recalcPosition);
  });

  document.getElementById("btnHelp").addEventListener("click", () => {
    document.getElementById("helpModal").classList.add("open");
  });
  document.getElementById("helpCloseBtn").addEventListener("click", () => {
    document.getElementById("helpModal").classList.remove("open");
  });
  document.getElementById("helpModal").addEventListener("click", (e) => {
    if (e.target.id === "helpModal") e.target.classList.remove("open");
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      document.getElementById("detailModal").classList.remove("open");
      document.getElementById("helpModal").classList.remove("open");
    }
  });

  let resizeTimer = null;
  window.addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      renderedCharts.forEach((c) => c.redraw());
    }, 120);
  });

  // Initial Render
  renderHeader();
  renderAll();
})();
