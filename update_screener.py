#!/usr/bin/env python3
"""
Martin Luk Pullback & Short Screener - Cloud Daily Updater (Zero External Dependencies)
Designed to run automatically on GitHub Actions every trading day after US market close.
"""
import concurrent.futures
import datetime
import json
import math
import os
import sys
import time
import urllib.parse
import urllib.request

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
UNIVERSE_PATH = os.path.join(SCRIPT_DIR, "universe.json")
CUSTOM_PATH = os.path.join(SCRIPT_DIR, "custom_tickers.txt")
OUTPUT_JS_PATH = os.path.join(SCRIPT_DIR, "data.js")

DISPLAY_DAILY_BARS = 120
DISPLAY_WEEKLY_BARS = 65
MAX_WORKERS = 8


def calc_ema(values, period):
    n = len(values)
    if n == 0:
        return []
    k = 2.0 / (period + 1.0)
    ema = [0.0] * n
    ema[0] = values[0]
    for i in range(1, n):
        ema[i] = values[i] * k + ema[i - 1] * (1.0 - k)
    return ema


def calc_avwap(bars, anchor_idx):
    n = len(bars)
    avwap = [None] * n
    if anchor_idx < 0 or anchor_idx >= n:
        return avwap
    cum_pv = 0.0
    cum_v = 0.0
    for i in range(anchor_idx, n):
        b = bars[i]
        tp = (b["h"] + b["l"] + b["c"]) / 3.0
        v = float(b["v"]) if b["v"] > 0 else 1.0
        cum_pv += tp * v
        cum_v += v
        avwap[i] = round(cum_pv / cum_v, 4)
    return avwap


def fetch_ticker(item):
    sym = item["symbol"]
    encoded = urllib.parse.quote(sym, safe="")
    urls = [
        f"https://query1.finance.yahoo.com/v8/finance/chart/{encoded}?range=2y&interval=1d&includePrePost=false",
        f"https://query2.finance.yahoo.com/v8/finance/chart/{encoded}?range=2y&interval=1d&includePrePost=false",
    ]
    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        "Accept": "application/json",
    }

    resp_json = None
    last_err = ""
    for url in urls:
        try:
            req = urllib.request.Request(url, headers=headers)
            with urllib.request.urlopen(req, timeout=15) as r:
                resp_json = json.loads(r.read().decode("utf-8"))
            if resp_json and resp_json.get("chart", {}).get("result"):
                break
        except Exception as exc:
            last_err = str(exc)
            time.sleep(0.25)
            resp_json = None

    if not resp_json or not resp_json.get("chart", {}).get("result"):
        return {"ok": False, "symbol": sym, "error": last_err or "Fetch failed"}

    res = resp_json["chart"]["result"][0]
    meta = res.get("meta", {})
    timestamps = res.get("timestamp") or []
    quotes = (res.get("indicators", {}).get("quote") or [{}])[0]
    opens = quotes.get("open") or []
    highs = quotes.get("high") or []
    lows = quotes.get("low") or []
    closes_raw = quotes.get("close") or []
    vols = quotes.get("volume") or []

    if len(timestamps) < 35:
        return {"ok": False, "symbol": sym, "error": "Insufficient bars"}

    bars = []
    last_date_str = ""
    for i, ts in enumerate(timestamps):
        if i >= len(opens) or i >= len(highs) or i >= len(lows) or i >= len(closes_raw):
            continue
        o, h, l, c = opens[i], highs[i], lows[i], closes_raw[i]
        v = vols[i] if i < len(vols) and vols[i] is not None else 0
        if o is None or h is None or l is None or c is None:
            continue
        if c <= 0 or l <= 0 or h <= 0:
            continue
        dt = datetime.datetime.fromtimestamp(ts, tz=datetime.timezone.utc)
        date_str = dt.strftime("%Y-%m-%d")
        bar = {
            "t": date_str,
            "o": round(float(o), 4),
            "h": round(float(h), 4),
            "l": round(float(l), 4),
            "c": round(float(c), 4),
            "v": int(v),
        }
        if date_str == last_date_str and bars:
            bars[-1] = bar
        else:
            last_date_str = date_str
            bars.append(bar)

    n = len(bars)
    if n < 35:
        return {"ok": False, "symbol": sym, "error": "Too few clean bars"}

    closes = [b["c"] for b in bars]
    ema9 = calc_ema(closes, 9)
    ema21 = calc_ema(closes, 21)
    ema50 = calc_ema(closes, 50)
    ema150 = calc_ema(closes, 150)

    look60 = max(0, n - 60)
    sh_idx = max(range(look60, n), key=lambda idx: bars[idx]["h"])
    sl_idx = min(range(look60, n), key=lambda idx: bars[idx]["l"])
    avwap_high = calc_avwap(bars, sh_idx)
    avwap_low = calc_avwap(bars, sl_idx)

    # Weekly bars (Monday-based week)
    weekly_bars = []
    curr_wk = ""
    for b in bars:
        dt = datetime.date.fromisoformat(b["t"])
        wk_start = (dt - datetime.timedelta(days=dt.weekday())).isoformat()
        if wk_start != curr_wk:
            curr_wk = wk_start
            weekly_bars.append(dict(b))
        else:
            wb = weekly_bars[-1]
            wb["t"] = b["t"]
            wb["h"] = max(wb["h"], b["h"])
            wb["l"] = min(wb["l"], b["l"])
            wb["c"] = b["c"]
            wb["v"] += b["v"]

    wn = len(weekly_bars)
    w_closes = [wb["c"] for wb in weekly_bars]
    w_ema9 = calc_ema(w_closes, 9)
    w_ema21 = calc_ema(w_closes, 21)

    last = bars[-1]
    prev = bars[-2]
    price = last["c"]
    chg_pct = ((last["c"] - prev["c"]) / prev["c"]) * 100.0
    gap_pct = ((last["o"] - prev["c"]) / prev["c"]) * 100.0

    adr_win = min(20, n)
    recent20 = bars[-adr_win:]
    adr_pct = sum(((b["h"] / b["l"]) - 1.0) * 100.0 for b in recent20) / adr_win
    avg_vol20 = sum(float(b["v"]) for b in recent20) / adr_win
    avg_dvol20 = sum(float(b["c"]) * float(b["v"]) for b in recent20) / adr_win
    today_dvol = float(last["c"]) * float(last["v"])
    rel_vol = (float(last["v"]) / avg_vol20) if avg_vol20 > 0 else 1.0

    v3_win = min(3, n)
    avg_vol3 = sum(float(b["v"]) for b in bars[-v3_win:]) / v3_win
    vol_dry_ratio = (avg_vol3 / avg_vol20) if avg_vol20 > 0 else 1.0

    day_range = last["h"] - last["l"]
    close_pos = ((last["c"] - last["l"]) / day_range) if day_range > 0 else 0.5
    stop_dist_pct = ((last["c"] - last["l"]) / last["c"]) * 100.0

    ret1m = ((price / bars[-22]["c"]) - 1.0) * 100.0 if n > 21 else 0.0
    ret3m = ((price / bars[-64]["c"]) - 1.0) * 100.0 if n > 63 else ret1m
    ret6m = ((price / bars[-127]["c"]) - 1.0) * 100.0 if n > 126 else ret3m
    ret12m = ((price / bars[-251]["c"]) - 1.0) * 100.0 if n > 250 else ret6m
    rs_raw = 0.40 * ret3m + 0.25 * ret6m + 0.20 * ret1m + 0.15 * ret12m

    high52 = max(b["h"] for b in bars[max(0, n - 252):])
    dist52h = ((price - high52) / high52) * 100.0 if high52 > 0 else 0.0

    e9, e21, e50, e150 = ema9[-1], ema21[-1], ema50[-1], ema150[-1]
    we9, we21 = w_ema9[-1], w_ema21[-1]

    dist_e9 = ((price - e9) / e9) * 100.0
    dist_e21 = ((price - e21) / e21) * 100.0
    dist_e50 = ((price - e50) / e50) * 100.0
    dist_we9 = ((price - we9) / we9) * 100.0
    we9_in_adr = (dist_we9 / adr_pct) if adr_pct > 0.2 else 0.0

    av_h_now = avwap_high[-1]
    av_l_now = avwap_low[-1]
    dist_av_h = ((price - av_h_now) / av_h_now) * 100.0 if av_h_now and av_h_now > 0 else 999.0
    dist_av_l = ((price - av_l_now) / av_l_now) * 100.0 if av_l_now and av_l_now > 0 else 999.0

    max_e = max(e9, e21, e50)
    min_e = min(e9, e21, e50)
    cluster_spread = ((max_e - min_e) / price) * 100.0

    e9_slope = ((e9 - ema9[-6]) / ema9[-6]) * 100.0 if n > 6 else 0.0
    e21_slope = ((e21 - ema21[-6]) / ema21[-6]) * 100.0 if n > 6 else 0.0

    above50 = price > e50
    above150 = price > e150
    if above50 and above150:
        grade = "Leading"
    elif (not above50) and (not above150):
        grade = "Lagging"
    else:
        grade = "Mediocre"

    if item["foreign"]:
        dvol_tier = "Foreign"
    elif avg_dvol20 >= 500_000_000:
        dvol_tier = ">500M"
    elif avg_dvol20 >= 100_000_000:
        dvol_tier = "100M-500M"
    else:
        dvol_tier = "<100M"

    ur_e9 = (last["l"] < e9) and (last["c"] >= e9) and (close_pos >= 0.5)
    ur_e21 = (last["l"] < e21) and (last["c"] >= e21) and (close_pos >= 0.5)
    ur_pdl = (last["l"] < prev["l"]) and (last["c"] > prev["l"]) and (close_pos >= 0.6)
    is_ur = ur_e9 or ur_e21 or ur_pdl

    gap_up_count = 0
    for i in range(n - 1, max(0, n - 6), -1):
        if bars[i]["o"] > bars[i - 1]["c"] * 1.005:
            gap_up_count += 1
        else:
            break

    hi15_start = max(0, n - 15)
    hi15_idx = max(range(hi15_start, n), key=lambda idx: bars[idx]["h"])
    bars_since_hi15 = (n - 1) - hi15_idx
    pullback_hi15 = ((price - bars[hi15_idx]["h"]) / bars[hi15_idx]["h"]) * 100.0

    # 1. Pullback Long (Martin 80% Core)
    near_e9 = (-2.2 <= dist_e9 <= 2.5) or ((last["l"] <= e9 * 1.008) and (last["c"] >= e9 * 0.985))
    near_e21 = (-2.5 <= dist_e21 <= 2.5) or ((last["l"] <= e21 * 1.01) and (last["c"] >= e21 * 0.98))
    trend_up = above50 and (e9 >= e21 * 0.995) and (e21 >= e50 * 0.99)
    is_pullback_long = (
        (grade == "Leading")
        and trend_up
        and (near_e9 or near_e21)
        and (bars_since_hi15 >= 1)
        and (dist_we9 < 22.0)
        and (adr_pct >= 2.5)
    )

    # 2. EMA Cluster Sweet Spot
    is_ema_cluster = (
        (grade == "Leading")
        and (cluster_spread <= 4.5)
        and (e9 >= e21 * 0.995)
        and (e21 >= e50 * 0.99)
        and (e9_slope > -0.3)
        and (price >= min_e * 0.99)
        and (price <= max_e * 1.05)
        and (adr_pct >= 3.0)
    )

    # 3. Daily Potent Scan
    is_potent = (
        above50
        and ((chg_pct >= 3.5) or (chg_pct >= adr_pct * 1.1))
        and (close_pos >= 0.55)
        and (rel_vol >= 1.15 or chg_pct >= 4.5)
    )

    # 4. Parabolic Climax Short Watch
    is_parabolic = (dist_we9 >= 15.0) or (we9_in_adr >= 3.5 and dist_we9 >= 9.0)

    # 5. Pullback Short / Resistance Bounce
    trend_down = (not above50) and (e9 <= e50 * 1.01)
    near_short_res = (
        abs(dist_e9) <= 2.2
        or abs(dist_e21) <= 2.2
        or abs(dist_e50) <= 2.2
        or abs(dist_av_h) <= 2.0
    )
    is_short_pullback = (
        trend_down
        and near_short_res
        and (adr_pct >= 3.0)
        and (e9_slope <= 0.4 or e21_slope <= 0.2)
    )

    tags = []
    if is_pullback_long and near_e9:
        tags.append("9 EMA回調")
    if is_pullback_long and near_e21:
        tags.append("21 EMA回調")
    if is_ur and above50:
        tags.append("U&R收復")
    if is_ema_cluster:
        tags.append("EMA集結")
    if vol_dry_ratio <= 0.78 and is_pullback_long:
        tags.append("縮量整理")
    if is_potent:
        tags.append("Potent異動")
    if is_parabolic:
        tags.append("拋物線過熱")
    if gap_up_count >= 2:
        tags.append("連續跳空")
    if is_short_pullback:
        tags.append("反彈遇阻(空)")
    if stop_dist_pct <= adr_pct * 0.5 and stop_dist_pct <= 4.0:
        tags.append("超窄止蝕")

    setup_score = 0
    if is_pullback_long:
        setup_score += 40
    if is_ur and above50:
        setup_score += 18
    if vol_dry_ratio <= 0.78 and is_pullback_long:
        setup_score += 12
    if is_ema_cluster:
        setup_score += 22
    if is_potent:
        setup_score += 20
    if is_parabolic:
        setup_score += 15
    if is_short_pullback:
        setup_score += 15
    if stop_dist_pct <= adr_pct * 0.5:
        setup_score += 10
    if avg_dvol20 >= 500_000_000:
        setup_score += 8

    d_start = max(0, n - DISPLAY_DAILY_BARS)
    daily_out = []
    for i in range(d_start, n):
        b = bars[i]
        daily_out.append([
            b["t"],
            round(b["o"], 2),
            round(b["h"], 2),
            round(b["l"], 2),
            round(b["c"], 2),
            b["v"],
            round(ema9[i], 2),
            round(ema21[i], 2),
            round(ema50[i], 2),
            round(ema150[i], 2),
            round(avwap_high[i], 2) if avwap_high[i] is not None else None,
            round(avwap_low[i], 2) if avwap_low[i] is not None else None,
        ])

    w_start = max(0, wn - DISPLAY_WEEKLY_BARS)
    weekly_out = []
    for i in range(w_start, wn):
        wb = weekly_bars[i]
        weekly_out.append([
            wb["t"],
            round(wb["o"], 2),
            round(wb["h"], 2),
            round(wb["l"], 2),
            round(wb["c"], 2),
            wb["v"],
            round(w_ema9[i], 2),
            round(w_ema21[i], 2),
        ])

    return {
        "ok": True,
        "symbol": sym,
        "name": item["name"],
        "theme": item["theme"],
        "currency": meta.get("currency", "USD"),
        "pillar": item["pillar"],
        "foreign": item["foreign"],
        "lastDate": last["t"],
        "price": round(price, 2),
        "chgPct": round(chg_pct, 2),
        "gapPct": round(gap_pct, 2),
        "adrPct": round(adr_pct, 2),
        "avgDVolM": round(avg_dvol20 / 1_000_000.0, 1),
        "todayDVolM": round(today_dvol / 1_000_000.0, 1),
        "relVol": round(rel_vol, 2),
        "volDryRatio": round(vol_dry_ratio, 2),
        "closePos": round(close_pos, 2),
        "stopDistPct": round(stop_dist_pct, 2),
        "dayLow": round(last["l"], 2),
        "dayHigh": round(last["h"], 2),
        "ret1M": round(ret1m, 1),
        "ret3M": round(ret3m, 1),
        "ret6M": round(ret6m, 1),
        "dist52H": round(dist52h, 1),
        "rsRaw": round(rs_raw, 2),
        "rsRank": 50,
        "distE9": round(dist_e9, 2),
        "distE21": round(dist_e21, 2),
        "distE50": round(dist_e50, 2),
        "distWE9": round(dist_we9, 2),
        "we9InAdr": round(we9_in_adr, 2),
        "clusterSpread": round(cluster_spread, 2),
        "distAvH": round(dist_av_h, 2) if dist_av_h < 900 else None,
        "distAvL": round(dist_av_l, 2) if dist_av_l < 900 else None,
        "barsSinceHi15": bars_since_hi15,
        "pullbackHi15": round(pullback_hi15, 2),
        "grade": grade,
        "dvolTier": dvol_tier,
        "screens": {
            "pullbackLong": is_pullback_long,
            "emaCluster": is_ema_cluster,
            "potent": is_potent,
            "parabolic": is_parabolic,
            "shortPullback": is_short_pullback,
        },
        "tags": tags,
        "setupScore": setup_score,
        "daily": daily_out,
        "weekly": weekly_out,
    }


def main():
    t0 = time.time()
    with open(UNIVERSE_PATH, "r", encoding="utf-8") as f:
        universe = json.load(f)

    tickers = []
    seen = set()
    for t in universe.get("tickers", []):
        sym = t["symbol"].strip().upper()
        if sym and sym not in seen:
            seen.add(sym)
            tickers.append({
                "symbol": sym,
                "name": t.get("name", sym),
                "theme": t.get("theme", ""),
                "pillar": bool(t.get("pillar", False)),
                "foreign": bool(t.get("foreign", False)),
            })

    if os.path.exists(CUSTOM_PATH):
        with open(CUSTOM_PATH, "r", encoding="utf-8") as f:
            for line in f:
                s = line.strip()
                if not s or s.startswith("#"):
                    continue
                parts = [p.strip() for p in s.split(",")]
                sym = parts[0].upper()
                if sym and sym not in seen:
                    seen.add(sym)
                    tickers.append({
                        "symbol": sym,
                        "name": parts[1] if len(parts) > 1 and parts[1] else sym,
                        "theme": parts[2] if len(parts) > 2 and parts[2] else "自選股",
                        "pillar": False,
                        "foreign": "." in sym,
                    })

    print(f"Fetching {len(tickers)} tickers from Yahoo Finance...")
    results = []
    failed = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=MAX_WORKERS) as ex:
        for res in ex.map(fetch_ticker, tickers):
            if res.get("ok"):
                results.append(res)
            else:
                failed.append(res.get("symbol", "?"))
                if len(failed) <= 5:
                    print(f"  [Warn] {res.get('symbol')}: {res.get('error')}")

    if not results:
        print("ERROR: No tickers fetched.")
        sys.exit(1)

    # RS Rank 1-99
    results.sort(key=lambda x: x["rsRaw"])
    total = len(results)
    for i, r in enumerate(results):
        pct = max(1, min(99, round(((i + 1) / total) * 99)))
        r["rsRank"] = int(pct)
        if r["screens"]["pullbackLong"] or r["screens"]["emaCluster"]:
            r["setupScore"] = int(r["setupScore"] + round(pct / 5.0))

    # Breadth
    us_eq = [r for r in results if (not r["foreign"]) and ("ETF" not in r["theme"]) and ("商品" not in r["theme"])]
    eq_cnt = max(1, len(us_eq))
    lead_cnt = sum(1 for r in us_eq if r["grade"] == "Leading")
    med_cnt = sum(1 for r in us_eq if r["grade"] == "Mediocre")
    lag_cnt = sum(1 for r in us_eq if r["grade"] == "Lagging")

    by_sym = {r["symbol"]: r for r in results}
    pulse_out = []
    for psym in universe.get("marketPulse", []):
        m = by_sym.get(psym)
        if m:
            pulse_out.append({
                "symbol": m["symbol"],
                "price": m["price"],
                "chgPct": m["chgPct"],
                "grade": m["grade"],
                "distE9": m["distE9"],
                "distE50": m["distE50"],
                "distWE9": m["distWE9"],
            })

    qqq = by_sym.get("QQQ")
    iwm = by_sym.get("IWM")
    macro_alert = "大市結構中性，請配合個股 9/21 EMA 挑選強勢領頭股。"
    macro_level = "neutral"
    if qqq and iwm:
        if qqq["grade"] == "Leading" and iwm["grade"] != "Leading":
            macro_alert = "背離警戒：QQQ 仍在 50 EMA 之上，但 IWM 轉弱（Martin Luk 曾以此預判大市見頂），長倉宜收緊止蝕並留意沽空機會。"
            macro_level = "warn"
        elif qqq["grade"] == "Lagging" and iwm["grade"] == "Lagging":
            macro_alert = "弱勢環境：QQQ 與 IWM 同處 50/150 EMA 之下，縮減長倉 Focus List 至 <=5 隻，重點留意反彈遇阻沽空機會。"
            macro_level = "bear"
        elif qqq["distWE9"] >= 6.0:
            macro_alert = f"指數偏熱：QQQ 遠離週線 9 EMA (+{qqq['distWE9']}%)，處於升浪後段，宜趁強分批止盈、避免盲目追高。"
            macro_level = "warn"
        elif qqq["grade"] == "Leading" and iwm["grade"] == "Leading" and (lead_cnt / eq_cnt) >= 0.55:
            macro_alert = f"健康升市：QQQ 與 IWM 雙雙企穩 50/150 EMA，Leading 比例高達 {round(lead_cnt / eq_cnt * 100)}%，適合重點尋找 9/21 EMA 回調及 EMA 集結長倉。"
            macro_level = "bull"
        elif (lag_cnt / eq_cnt) >= 0.50:
            macro_alert = f"寬度偏弱：超過 {round(lag_cnt / eq_cnt * 100)}% 追蹤股落入 Lagging (留堂班)，Martin 建議將長倉 Focus List 收窄至 <=5 隻，重點留意弱勢反彈遇阻沽空機會。"
            macro_level = "warn"

    results.sort(key=lambda x: (x["setupScore"], x["rsRank"]), reverse=True)
    latest_date = by_sym["QQQ"]["lastDate"] if "QQQ" in by_sym else results[0]["lastDate"]

    hkt = datetime.timezone(datetime.timedelta(hours=8))
    updated_at = datetime.datetime.now(hkt).strftime("%Y-%m-%d %H:%M:%S HKT")

    payload = {
        "updatedAt": updated_at,
        "latestMarketDate": latest_date,
        "totalTickers": len(results),
        "failedTickers": failed,
        "breadth": {
            "total": eq_cnt,
            "leading": lead_cnt,
            "mediocre": med_cnt,
            "lagging": lag_cnt,
            "leadingPct": round((lead_cnt / eq_cnt) * 100, 1),
            "mediocrePct": round((med_cnt / eq_cnt) * 100, 1),
            "laggingPct": round((lag_cnt / eq_cnt) * 100, 1),
            "macroAlert": macro_alert,
            "macroLevel": macro_level,
        },
        "marketPulse": pulse_out,
        "stocks": results,
    }

    js_str = "window.SCREENER_DATA = " + json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + ";"
    with open(OUTPUT_JS_PATH, "w", encoding="utf-8") as f:
        f.write(js_str)

    elapsed = time.time() - t0
    print(f"DONE in {elapsed:.1f}s! {len(results)}/{len(tickers)} stocks saved -> data.js (Latest: {latest_date})")


if __name__ == "__main__":
    main()
