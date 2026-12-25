# Martin Luk Daily Candlestick Screener - Yahoo Finance Data Updater
# Pure Windows PowerShell 5.1 (Zero Python / Zero Node / Zero API Key required)
param(
    [int]$MaxThreads = 8,
    [int]$DisplayDailyBars = 120,
    [int]$DisplayWeeklyBars = 65
)

$ErrorActionPreference = "Stop"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$UniversePath = Join-Path $ScriptDir "universe.json"
$CustomTickersPath = Join-Path $ScriptDir "custom_tickers.txt"
$OutputJsPath = Join-Path $ScriptDir "data.js"

Write-Host "============================================================" -ForegroundColor Cyan
Write-Host "  Martin Luk Pullback & Short Screener - Daily Updater" -ForegroundColor Cyan
Write-Host "============================================================" -ForegroundColor Cyan

$universe = Get-Content -Path $UniversePath -Raw -Encoding UTF8 | ConvertFrom-Json
$tickerList = New-Object System.Collections.ArrayList
$seen = @{}

foreach ($t in $universe.tickers) {
    $sym = $t.symbol.Trim().ToUpper()
    if (-not $seen.ContainsKey($sym)) {
        $seen[$sym] = $true
        [void]$tickerList.Add([PSCustomObject]@{
            symbol  = $sym
            name    = $t.name
            theme   = $t.theme
            pillar  = [bool]$t.pillar
            foreign = if ($null -ne $t.foreign) { [bool]$t.foreign } else { $false }
        })
    }
}

# Load optional user custom_tickers.txt (one ticker per line, optional: TICKER,Name,Theme)
if (Test-Path $CustomTickersPath) {
    $customLines = Get-Content -Path $CustomTickersPath -Encoding UTF8
    foreach ($line in $customLines) {
        $trimmed = $line.Trim()
        if ($trimmed -eq "" -or $trimmed.StartsWith("#")) { continue }
        $parts = $trimmed -split ","
        $sym = $parts[0].Trim().ToUpper()
        if ($sym -ne "" -and -not $seen.ContainsKey($sym)) {
            $seen[$sym] = $true
            $cName = if ($parts.Count -ge 2 -and $parts[1].Trim() -ne "") { $parts[1].Trim() } else { $sym }
            $cTheme = if ($parts.Count -ge 3 -and $parts[2].Trim() -ne "") { $parts[2].Trim() } else { "自選股" }
            [void]$tickerList.Add([PSCustomObject]@{
                symbol  = $sym
                name    = $cName
                theme   = $cTheme
                pillar  = $false
                foreign = ($sym -match "\.")
            })
        }
    }
}

Write-Host ("Loaded {0} tickers. Fetching 2Y daily OHLCV from Yahoo Finance ({1} threads)..." -f $tickerList.Count, $MaxThreads) -ForegroundColor Yellow

# Worker scriptblock for parallel Yahoo Finance fetching & indicator computation
$workerScript = {
    param($Item, $DisplayDailyBars, $DisplayWeeklyBars)

    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

    function Calc-EMA {
        param([double[]]$Values, [int]$Period)
        $n = $Values.Length
        $ema = New-Object double[] $n
        if ($n -eq 0) { return $ema }
        $k = 2.0 / ($Period + 1.0)
        $ema[0] = $Values[0]
        for ($i = 1; $i -lt $n; $i++) {
            $ema[$i] = ($Values[$i] * $k) + ($ema[$i - 1] * (1.0 - $k))
        }
        return $ema
    }

    function Calc-AVWAP {
        param($Bars, [int]$AnchorIdx)
        $n = $Bars.Count
        $avwap = New-Object object[] $n
        if ($AnchorIdx -lt 0 -or $AnchorIdx -ge $n) { return $avwap }
        $cumPV = 0.0
        $cumV = 0.0
        for ($i = $AnchorIdx; $i -lt $n; $i++) {
            $b = $Bars[$i]
            $tp = ($b.h + $b.l + $b.c) / 3.0
            $v = [double]$b.v
            if ($v -le 0) { $v = 1.0 }
            $cumPV += ($tp * $v)
            $cumV += $v
            $avwap[$i] = [Math]::Round($cumPV / $cumV, 4)
        }
        return $avwap
    }

    $sym = $Item.symbol
    $encoded = [Uri]::EscapeDataString($sym)
    $urls = @(
        "https://query1.finance.yahoo.com/v8/finance/chart/$($encoded)?range=2y&interval=1d&includePrePost=false",
        "https://query2.finance.yahoo.com/v8/finance/chart/$($encoded)?range=2y&interval=1d&includePrePost=false"
    )

    $resp = $null
    $lastErr = ""
    foreach ($url in $urls) {
        try {
            $headers = @{
                "User-Agent" = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
                "Accept"     = "application/json"
            }
            $resp = Invoke-RestMethod -Uri $url -Headers $headers -TimeoutSec 15 -Method Get
            if ($resp -and $resp.chart -and $resp.chart.result -and $resp.chart.result.Count -gt 0) {
                break
            }
        } catch {
            $lastErr = $_.Exception.Message
            Start-Sleep -Milliseconds 250
            $resp = $null
        }
    }

    if (-not $resp -or -not $resp.chart.result -or $resp.chart.result.Count -eq 0) {
        return [PSCustomObject]@{ ok = $false; symbol = $sym; error = $lastErr }
    }

    $res = $resp.chart.result[0]
    $meta = $res.meta
    $timestamps = $res.timestamp
    $quote = $res.indicators.quote[0]

    if (-not $timestamps -or $timestamps.Count -lt 35) {
        return [PSCustomObject]@{ ok = $false; symbol = $sym; error = "Insufficient bars" }
    }

    # Clean daily bars
    $bars = New-Object System.Collections.ArrayList
    $epoch = New-Object DateTime(1970, 1, 1, 0, 0, 0, [DateTimeKind]::Utc)
    $lastDateStr = ""

    for ($i = 0; $i -lt $timestamps.Count; $i++) {
        $o = $quote.open[$i]
        $h = $quote.high[$i]
        $l = $quote.low[$i]
        $c = $quote.close[$i]
        $v = $quote.volume[$i]
        if ($null -eq $o -or $null -eq $h -or $null -eq $l -or $null -eq $c) { continue }
        if ($c -le 0 -or $l -le 0 -or $h -le 0) { continue }
        $dt = $epoch.AddSeconds([long]$timestamps[$i])
        $dateStr = $dt.ToString("yyyy-MM-dd")
        # Deduplicate same trading day if Yahoo repeats intraday/close bar
        if ($dateStr -eq $lastDateStr -and $bars.Count -gt 0) {
            $bars[$bars.Count - 1] = [PSCustomObject]@{
                t = $dateStr
                o = [Math]::Round([double]$o, 4)
                h = [Math]::Round([double]$h, 4)
                l = [Math]::Round([double]$l, 4)
                c = [Math]::Round([double]$c, 4)
                v = if ($null -ne $v) { [long]$v } else { 0L }
            }
        } else {
            $lastDateStr = $dateStr
            [void]$bars.Add([PSCustomObject]@{
                t = $dateStr
                o = [Math]::Round([double]$o, 4)
                h = [Math]::Round([double]$h, 4)
                l = [Math]::Round([double]$l, 4)
                c = [Math]::Round([double]$c, 4)
                v = if ($null -ne $v) { [long]$v } else { 0L }
            })
        }
    }

    $n = $bars.Count
    if ($n -lt 35) {
        return [PSCustomObject]@{ ok = $false; symbol = $sym; error = "Too few clean bars" }
    }

    # Build close array & Daily EMAs (9, 21, 50, 150)
    $closes = New-Object double[] $n
    for ($i = 0; $i -lt $n; $i++) { $closes[$i] = $bars[$i].c }

    $ema9   = Calc-EMA -Values $closes -Period 9
    $ema21  = Calc-EMA -Values $closes -Period 21
    $ema50  = Calc-EMA -Values $closes -Period 50
    $ema150 = Calc-EMA -Values $closes -Period 150

    # Find 60-bar Swing High & Swing Low for Anchored VWAPs
    $look60Start = [Math]::Max(0, $n - 60)
    $shIdx = $look60Start
    $slIdx = $look60Start
    for ($i = $look60Start; $i -lt $n; $i++) {
        if ($bars[$i].h -gt $bars[$shIdx].h) { $shIdx = $i }
        if ($bars[$i].l -lt $bars[$slIdx].l) { $slIdx = $i }
    }
    $avwapHigh = Calc-AVWAP -Bars $bars -AnchorIdx $shIdx
    $avwapLow  = Calc-AVWAP -Bars $bars -AnchorIdx $slIdx

    # Build Weekly bars (ISO week key) & Weekly EMAs (9, 21)
    $weeklyBars = New-Object System.Collections.ArrayList
    $cal = [System.Globalization.CultureInfo]::InvariantCulture.Calendar
    $currWeekKey = ""
    $wBar = $null
    for ($i = 0; $i -lt $n; $i++) {
        $b = $bars[$i]
        $dt = [DateTime]::ParseExact($b.t, "yyyy-MM-dd", [System.Globalization.CultureInfo]::InvariantCulture)
        # Monday-based week start date as key
        $diff = ([int]$dt.DayOfWeek + 6) % 7
        $weekStart = $dt.AddDays(-$diff).ToString("yyyy-MM-dd")
        if ($weekStart -ne $currWeekKey) {
            if ($null -ne $wBar) { [void]$weeklyBars.Add($wBar) }
            $currWeekKey = $weekStart
            $wBar = [PSCustomObject]@{
                t = $b.t
                o = $b.o
                h = $b.h
                l = $b.l
                c = $b.c
                v = $b.v
            }
        } else {
            $wBar.t = $b.t
            if ($b.h -gt $wBar.h) { $wBar.h = $b.h }
            if ($b.l -lt $wBar.l) { $wBar.l = $b.l }
            $wBar.c = $b.c
            $wBar.v += $b.v
        }
    }
    if ($null -ne $wBar) { [void]$weeklyBars.Add($wBar) }

    $wn = $weeklyBars.Count
    $wCloses = New-Object double[] $wn
    for ($i = 0; $i -lt $wn; $i++) { $wCloses[$i] = $weeklyBars[$i].c }
    $wEma9  = Calc-EMA -Values $wCloses -Period 9
    $wEma21 = Calc-EMA -Values $wCloses -Period 21

    # Current bar metrics
    $last = $bars[$n - 1]
    $prev = $bars[$n - 2]
    $price = $last.c
    $chgPct = (($last.c - $prev.c) / $prev.c) * 100.0
    $gapPct = (($last.o - $prev.c) / $prev.c) * 100.0

    # 20-day ADR% & 20-day avg volume & 20-day avg dollar volume
    $adrWin = [Math]::Min(20, $n)
    $adrSum = 0.0
    $volSum = 0.0
    $dvolSum = 0.0
    for ($i = $n - $adrWin; $i -lt $n; $i++) {
        $b = $bars[$i]
        $adrSum += (($b.h / $b.l) - 1.0) * 100.0
        $volSum += [double]$b.v
        $dvolSum += ([double]$b.c * [double]$b.v)
    }
    $adrPct = $adrSum / $adrWin
    $avgVol20 = $volSum / $adrWin
    $avgDVol20 = $dvolSum / $adrWin
    $todayDVol = [double]$last.c * [double]$last.v
    $relVol = if ($avgVol20 -gt 0) { [double]$last.v / $avgVol20 } else { 1.0 }

    # 5-day volume dry-up check (last 3 bars avg vol vs 20d avg)
    $vol3Sum = 0.0
    $v3Win = [Math]::Min(3, $n)
    for ($i = $n - $v3Win; $i -lt $n; $i++) { $vol3Sum += [double]$bars[$i].v }
    $volDryRatio = if ($avgVol20 -gt 0) { ($vol3Sum / $v3Win) / $avgVol20 } else { 1.0 }

    # Closing range position (0 = LOD, 1 = HOD)
    $dayRange = $last.h - $last.l
    $closePos = if ($dayRange -gt 0) { ($last.c - $last.l) / $dayRange } else { 0.5 }
    $stopDistPct = (($last.c - $last.l) / $last.c) * 100.0

    # Multi-period returns for RS computation
    $ret1M  = if ($n -gt 21)  { (($price / $bars[$n - 22].c) - 1.0) * 100.0 } else { 0.0 }
    $ret3M  = if ($n -gt 63)  { (($price / $bars[$n - 64].c) - 1.0) * 100.0 } else { $ret1M }
    $ret6M  = if ($n -gt 126) { (($price / $bars[$n - 127].c) - 1.0) * 100.0 } else { $ret3M }
    $ret12M = if ($n -gt 250) { (($price / $bars[$n - 251].c) - 1.0) * 100.0 } else { $ret6M }
    $rsRaw  = (0.40 * $ret3M) + (0.25 * $ret6M) + (0.20 * $ret1M) + (0.15 * $ret12M)

    # 52W High
    $h52Start = [Math]::Max(0, $n - 252)
    $high52 = 0.0
    for ($i = $h52Start; $i -lt $n; $i++) {
        if ($bars[$i].h -gt $high52) { $high52 = $bars[$i].h }
    }
    $dist52H = if ($high52 -gt 0) { (($price - $high52) / $high52) * 100.0 } else { 0.0 }

    # EMA values & distances
    $e9   = $ema9[$n - 1]
    $e21  = $ema21[$n - 1]
    $e50  = $ema50[$n - 1]
    $e150 = $ema150[$n - 1]
    $we9  = $wEma9[$wn - 1]
    $we21 = $wEma21[$wn - 1]

    $distE9   = (($price - $e9) / $e9) * 100.0
    $distE21  = (($price - $e21) / $e21) * 100.0
    $distE50  = (($price - $e50) / $e50) * 100.0
    $distWE9  = (($price - $we9) / $we9) * 100.0
    $distWE21 = (($price - $we21) / $we21) * 100.0
    $we9InAdr = if ($adrPct -gt 0.2) { $distWE9 / $adrPct } else { 0.0 }

    $avHNow = $avwapHigh[$n - 1]
    $avLNow = $avwapLow[$n - 1]
    $distAvH = if ($null -ne $avHNow -and $avHNow -gt 0) { (($price - [double]$avHNow) / [double]$avHNow) * 100.0 } else { 999.0 }
    $distAvL = if ($null -ne $avLNow -and $avLNow -gt 0) { (($price - [double]$avLNow) / [double]$avLNow) * 100.0 } else { 999.0 }

    # EMA Cluster Spread (9, 21, 50 EMA)
    $maxE = [Math]::Max($e9, [Math]::Max($e21, $e50))
    $minE = [Math]::Min($e9, [Math]::Min($e21, $e50))
    $clusterSpread = (($maxE - $minE) / $price) * 100.0

    # Slopes (5-day change of EMAs)
    $e9Slope  = if ($n -gt 6) { (($e9 - $ema9[$n - 6]) / $ema9[$n - 6]) * 100.0 } else { 0.0 }
    $e21Slope = if ($n -gt 6) { (($e21 - $ema21[$n - 6]) / $ema21[$n - 6]) * 100.0 } else { 0.0 }
    $e50Slope = if ($n -gt 10) { (($e50 - $ema50[$n - 11]) / $ema50[$n - 11]) * 100.0 } else { 0.0 }

    # Martin Luk's 3-Tier Watchlist Grade (based on 50 EMA & 150 EMA)
    $above50  = ($price -gt $e50)
    $above150 = ($price -gt $e150)
    $grade = if ($above50 -and $above150) { "Leading" }
             elseif (-not $above50 -and -not $above150) { "Lagging" }
             else { "Mediocre" }

    # Martin Luk's Dollar Volume Tier (>$500M vs $100M-$500M)
    $dvolTier = if ($Item.foreign) { "Foreign" }
                elseif ($avgDVol20 -ge 500000000) { ">500M" }
                elseif ($avgDVol20 -ge 100000000) { "100M-500M" }
                else { "<100M" }

    # --- Pattern & Setup Detection ---
    $tags = New-Object System.Collections.ArrayList

    # Undercut & Reclaim (today's low undercut EMA9, EMA21, or prior day low, and closed back above it)
    $urE9  = ($last.l -lt $e9)  -and ($last.c -ge $e9)  -and ($closePos -ge 0.5)
    $urE21 = ($last.l -lt $e21) -and ($last.c -ge $e21) -and ($closePos -ge 0.5)
    $urPDL = ($last.l -lt $prev.l) -and ($last.c -gt $prev.l) -and ($closePos -ge 0.6)
    $isUR  = $urE9 -or $urE21 -or $urPDL

    # Consecutive gap-ups (parabolic climax warning)
    $gapUpCount = 0
    for ($i = $n - 1; $i -ge [Math]::Max(1, $n - 5); $i--) {
        if ($bars[$i].o -gt ($bars[$i - 1].c * 1.005)) { $gapUpCount++ } else { break }
    }

    # Recent peak pullback days (how many bars since 15-day high)
    $hi15Idx = $n - 1
    for ($i = [Math]::Max(0, $n - 15); $i -lt $n; $i++) {
        if ($bars[$i].h -gt $bars[$hi15Idx].h) { $hi15Idx = $i }
    }
    $barsSinceHi15 = ($n - 1) - $hi15Idx
    $pullbackFromHi15 = (($price - $bars[$hi15Idx].h) / $bars[$hi15Idx].h) * 100.0

    # 1. PULLBACK LONG (Martin's 80% Core Setup)
    $nearE9  = ($distE9 -ge -2.2 -and $distE9 -le 2.5) -or (($last.l -le $e9 * 1.008) -and ($last.c -ge $e9 * 0.985))
    $nearE21 = ($distE21 -ge -2.5 -and $distE21 -le 2.5) -or (($last.l -le $e21 * 1.01) -and ($last.c -ge $e21 * 0.98))
    $trendUp = $above50 -and ($e9 -ge $e21 * 0.995) -and ($e21 -ge $e50 * 0.99)
    $isPullbackLong = ($grade -eq "Leading") -and $trendUp -and ($nearE9 -or $nearE21) -and ($barsSinceHi15 -ge 1) -and ($distWE9 -lt 22.0) -and ($adrPct -ge 2.5)

    # 2. EMA CLUSTER SWEET SPOT (9, 21, 50 EMA clustered & turning up)
    $isEmaCluster = ($grade -eq "Leading") -and ($clusterSpread -le 4.5) -and ($e9 -ge $e21 * 0.995) -and ($e21 -ge $e50 * 0.99) -and ($e9Slope -gt -0.3) -and ($price -ge $minE * 0.99) -and ($price -le $maxE * 1.05) -and ($adrPct -ge 3.0)

    # 3. DAILY POTENT SCAN (Big mover / EP / Strong leader)
    $isPotent = $above50 -and (($chgPct -ge 3.5) -or ($chgPct -ge ($adrPct * 1.1))) -and ($closePos -ge 0.55) -and ($relVol -ge 1.15 -or $chgPct -ge 4.5)

    # 4. PARABOLIC CLIMAX WATCH (Extended far above Weekly 9 EMA, e.g. Gold/Silver >17% or >=3.5x ADR)
    $isParabolic = ($distWE9 -ge 15.0) -or (($we9InAdr -ge 3.5) -and ($distWE9 -ge 9.0))

    # 5. PULLBACK SHORT / FAKEOUT RESISTANCE WATCH (Below 50 EMA or broken Mediocre bouncing into declining EMA / AVWAP)
    $trendDown = (-not $above50) -and ($e9 -le $e50 * 1.01)
    $nearShortRes = (([Math]::Abs($distE9) -le 2.2) -or ([Math]::Abs($distE21) -le 2.2) -or ([Math]::Abs($distE50) -le 2.2) -or ([Math]::Abs($distAvH) -le 2.0))
    $isShortPullback = $trendDown -and $nearShortRes -and ($adrPct -ge 3.0) -and ($e9Slope -le 0.4 -or $e21Slope -le 0.2)

    # Attach human-readable Cantonese tags
    if ($isPullbackLong -and $nearE9)  { [void]$tags.Add("9 EMA回調") }
    if ($isPullbackLong -and $nearE21) { [void]$tags.Add("21 EMA回調") }
    if ($isUR -and $above50)           { [void]$tags.Add("U&R收復") }
    if ($isEmaCluster)                 { [void]$tags.Add("EMA集結") }
    if ($volDryRatio -le 0.78 -and $isPullbackLong) { [void]$tags.Add("縮量整理") }
    if ($isPotent)                     { [void]$tags.Add("Potent異動") }
    if ($isParabolic)                  { [void]$tags.Add("拋物線過熱") }
    if ($gapUpCount -ge 2)             { [void]$tags.Add("連續跳空") }
    if ($isShortPullback)              { [void]$tags.Add("反彈遇阻(空)") }
    if ($stopDistPct -le ($adrPct * 0.5) -and $stopDistPct -le 4.0) { [void]$tags.Add("超窄止蝕") }

    # Score for default ranking
    $setupScore = 0
    if ($isPullbackLong)  { $setupScore += 40 }
    if ($isUR -and $above50) { $setupScore += 18 }
    if ($volDryRatio -le 0.78 -and $isPullbackLong) { $setupScore += 12 }
    if ($isEmaCluster)    { $setupScore += 22 }
    if ($isPotent)        { $setupScore += 20 }
    if ($isParabolic)     { $setupScore += 15 }
    if ($isShortPullback) { $setupScore += 15 }
    if ($stopDistPct -le ($adrPct * 0.5)) { $setupScore += 10 }
    if ($avgDVol20 -ge 500000000) { $setupScore += 8 }

    # Slice display bars (keep JSON compact & fast to render!)
    $dStart = [Math]::Max(0, $n - $DisplayDailyBars)
    $dailyOut = New-Object System.Collections.ArrayList
    for ($i = $dStart; $i -lt $n; $i++) {
        $b = $bars[$i]
        [void]$dailyOut.Add(@(
            $b.t,
            [Math]::Round($b.o, 2),
            [Math]::Round($b.h, 2),
            [Math]::Round($b.l, 2),
            [Math]::Round($b.c, 2),
            $b.v,
            [Math]::Round($ema9[$i], 2),
            [Math]::Round($ema21[$i], 2),
            [Math]::Round($ema50[$i], 2),
            [Math]::Round($ema150[$i], 2),
            $(if ($null -ne $avwapHigh[$i]) { [Math]::Round([double]$avwapHigh[$i], 2) } else { $null }),
            $(if ($null -ne $avwapLow[$i])  { [Math]::Round([double]$avwapLow[$i], 2) } else { $null })
        ))
    }

    $wStart = [Math]::Max(0, $wn - $DisplayWeeklyBars)
    $weeklyOut = New-Object System.Collections.ArrayList
    for ($i = $wStart; $i -lt $wn; $i++) {
        $wb = $weeklyBars[$i]
        [void]$weeklyOut.Add(@(
            $wb.t,
            [Math]::Round($wb.o, 2),
            [Math]::Round($wb.h, 2),
            [Math]::Round($wb.l, 2),
            [Math]::Round($wb.c, 2),
            $wb.v,
            [Math]::Round($wEma9[$i], 2),
            [Math]::Round($wEma21[$i], 2)
        ))
    }

    return [PSCustomObject]@{
        ok             = $true
        symbol         = $sym
        name           = $Item.name
        theme          = $Item.theme
        currency       = if ($meta.currency) { $meta.currency } else { "USD" }
        pillar         = $Item.pillar
        foreign        = $Item.foreign
        lastDate       = $last.t
        price          = [Math]::Round($price, 2)
        chgPct         = [Math]::Round($chgPct, 2)
        gapPct         = [Math]::Round($gapPct, 2)
        adrPct         = [Math]::Round($adrPct, 2)
        avgDVolM       = [Math]::Round($avgDVol20 / 1000000.0, 1)
        todayDVolM     = [Math]::Round($todayDVol / 1000000.0, 1)
        relVol         = [Math]::Round($relVol, 2)
        volDryRatio    = [Math]::Round($volDryRatio, 2)
        closePos       = [Math]::Round($closePos, 2)
        stopDistPct    = [Math]::Round($stopDistPct, 2)
        dayLow         = [Math]::Round($last.l, 2)
        dayHigh        = [Math]::Round($last.h, 2)
        ret1M          = [Math]::Round($ret1M, 1)
        ret3M          = [Math]::Round($ret3M, 1)
        ret6M          = [Math]::Round($ret6M, 1)
        dist52H        = [Math]::Round($dist52H, 1)
        rsRaw          = [Math]::Round($rsRaw, 2)
        rsRank         = 50
        distE9         = [Math]::Round($distE9, 2)
        distE21        = [Math]::Round($distE21, 2)
        distE50        = [Math]::Round($distE50, 2)
        distWE9        = [Math]::Round($distWE9, 2)
        we9InAdr       = [Math]::Round($we9InAdr, 2)
        clusterSpread  = [Math]::Round($clusterSpread, 2)
        distAvH        = if ($distAvH -lt 900) { [Math]::Round($distAvH, 2) } else { $null }
        distAvL        = if ($distAvL -lt 900) { [Math]::Round($distAvL, 2) } else { $null }
        barsSinceHi15  = $barsSinceHi15
        pullbackHi15   = [Math]::Round($pullbackFromHi15, 2)
        grade          = $grade
        dvolTier       = $dvolTier
        screens        = [PSCustomObject]@{
            pullbackLong  = $isPullbackLong
            emaCluster    = $isEmaCluster
            potent        = $isPotent
            parabolic     = $isParabolic
            shortPullback = $isShortPullback
        }
        tags           = @($tags)
        setupScore     = $setupScore
        daily          = @($dailyOut)
        weekly         = @($weeklyOut)
    }
}

# Execute in parallel using RunspacePool
$sw = [System.Diagnostics.Stopwatch]::StartNew()
$pool = [RunspaceFactory]::CreateRunspacePool(1, $MaxThreads)
$pool.Open()

$jobs = New-Object System.Collections.ArrayList
foreach ($item in $tickerList) {
    $ps = [PowerShell]::Create()
    $ps.RunspacePool = $pool
    [void]$ps.AddScript($workerScript).AddArgument($item).AddArgument($DisplayDailyBars).AddArgument($DisplayWeeklyBars)
    $handle = $ps.BeginInvoke()
    [void]$jobs.Add([PSCustomObject]@{ PS = $ps; Handle = $handle; Symbol = $item.symbol })
}

$results = New-Object System.Collections.ArrayList
$failed = New-Object System.Collections.ArrayList
$done = 0

foreach ($j in $jobs) {
    try {
        $res = $j.PS.EndInvoke($j.Handle)
        if ($res -and $res.Count -gt 0 -and $res[0].ok) {
            [void]$results.Add($res[0])
        } else {
            $errMsg = if ($res -and $res.Count -gt 0 -and $res[0].error) { $res[0].error } elseif ($j.PS.Streams.Error.Count -gt 0) { $j.PS.Streams.Error[0].ToString() } else { "Unknown error" }
            if ($failed.Count -lt 5) {
                Write-Host ("  [Warn] {0}: {1}" -f $j.Symbol, $errMsg) -ForegroundColor DarkYellow
            }
            [void]$failed.Add($j.Symbol)
        }
    } catch {
        if ($failed.Count -lt 5) {
            Write-Host ("  [Warn] {0}: {1}" -f $j.Symbol, $_.Exception.Message) -ForegroundColor DarkYellow
        }
        [void]$failed.Add($j.Symbol)
    } finally {
        $j.PS.Dispose()
    }
    $done++
    if ($done % 25 -eq 0 -or $done -eq $jobs.Count) {
        Write-Host ("  Progress: {0}/{1} ({2} ok, {3} skipped)" -f $done, $jobs.Count, $results.Count, $failed.Count) -ForegroundColor Gray
    }
}

$pool.Close()
$pool.Dispose()

if ($results.Count -eq 0) {
    Write-Host "ERROR: No ticker data fetched. Check network connection." -ForegroundColor Red
    exit 1
}

# Compute Universe Percentile RS Rank (1-99)
$sortedByRs = $results | Sort-Object -Property rsRaw
$totalCount = $sortedByRs.Count
for ($i = 0; $i -lt $totalCount; $i++) {
    $pct = [Math]::Max(1, [Math]::Min(99, [Math]::Round((($i + 1) / [double]$totalCount) * 99)))
    $sortedByRs[$i].rsRank = [int]$pct
    # Boost setupScore slightly with RS Rank for long setups
    if ($sortedByRs[$i].screens.pullbackLong -or $sortedByRs[$i].screens.emaCluster) {
        $sortedByRs[$i].setupScore = [int]($sortedByRs[$i].setupScore + [Math]::Round($pct / 5.0))
    }
}

# Market Breadth Summary (excluding leveraged/inverse ETFs and foreign for clean US breadth)
$usEquities = $results | Where-Object { (-not $_.foreign) -and ($_.theme -notmatch "ETF|商品") }
$eqCount = [Math]::Max(1, $usEquities.Count)
$leadCnt = ($usEquities | Where-Object { $_.grade -eq "Leading" }).Count
$medCnt  = ($usEquities | Where-Object { $_.grade -eq "Mediocre" }).Count
$lagCnt  = ($usEquities | Where-Object { $_.grade -eq "Lagging" }).Count

# Market Pulse Cards
$pulseOut = New-Object System.Collections.ArrayList
foreach ($psym in $universe.marketPulse) {
    $match = $results | Where-Object { $_.symbol -eq $psym } | Select-Object -First 1
    if ($match) {
        [void]$pulseOut.Add([PSCustomObject]@{
            symbol  = $match.symbol
            price   = $match.price
            chgPct  = $match.chgPct
            grade   = $match.grade
            distE9  = $match.distE9
            distE50 = $match.distE50
            distWE9 = $match.distWE9
        })
    }
}

# Check IWM vs QQQ Divergence (Martin Luk's exact macro warning!)
$qqq = $results | Where-Object { $_.symbol -eq "QQQ" } | Select-Object -First 1
$iwm = $results | Where-Object { $_.symbol -eq "IWM" } | Select-Object -First 1
$macroAlert = "大市結構中性，請配合個股 9/21 EMA 挑選強勢領頭股。"
$macroLevel = "neutral"
if ($qqq -and $iwm) {
    if ($qqq.grade -eq "Leading" -and $iwm.grade -ne "Leading") {
        $macroAlert = "背離警戒：QQQ 仍在 50 EMA 之上，但 IWM 轉弱（Martin Luk 曾以此預判大市見頂），長倉宜收緊止蝕並留意沽空機會。"
        $macroLevel = "warn"
    } elseif ($qqq.grade -eq "Lagging" -and $iwm.grade -eq "Lagging") {
        $macroAlert = "弱勢環境：QQQ 與 IWM 同處 50/150 EMA 之下，縮減長倉 Focus List 至 <=5 隻，重點留意反彈遇阻沽空機會。"
        $macroLevel = "bear"
    } elseif ($qqq.distWE9 -ge 6.0) {
        $macroAlert = "指數偏熱：QQQ 遠離週線 9 EMA (+$($qqq.distWE9)%)，處於升浪後段，宜趁強分批止盈、避免盲目追高。"
        $macroLevel = "warn"
    } elseif ($qqq.grade -eq "Leading" -and $iwm.grade -eq "Leading" -and ($leadCnt / $eqCount) -ge 0.55) {
        $macroAlert = "健康升市：QQQ 與 IWM 雙雙企穩 50/150 EMA，Leading 比例高達 $([Math]::Round(($leadCnt / $eqCount)*100,0))%，適合重點尋找 9/21 EMA 回調及 EMA 集結長倉。"
        $macroLevel = "bull"
    } elseif (($lagCnt / $eqCount) -ge 0.50) {
        $macroAlert = "寬度偏弱：超過 $([Math]::Round(($lagCnt / $eqCount)*100,0))% 追蹤股落入 Lagging (留堂班)，Martin 建議將長倉 Focus List 收窄至 <=5 隻，重點留意弱勢反彈遇阻沽空機會。"
        $macroLevel = "warn"
    }
}

# Sort final stock list by setupScore descending
$finalStocks = @($results | Sort-Object -Property @{Expression="setupScore";Descending=$true}, @{Expression="rsRank";Descending=$true})
$latestMarketDate = ($finalStocks | Where-Object { $_.symbol -eq "QQQ" } | Select-Object -First 1).lastDate
if (-not $latestMarketDate) { $latestMarketDate = $finalStocks[0].lastDate }

$payload = [PSCustomObject]@{
    updatedAt        = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss")
    latestMarketDate = $latestMarketDate
    totalTickers     = $finalStocks.Count
    failedTickers    = @($failed)
    breadth          = [PSCustomObject]@{
        total       = $eqCount
        leading     = $leadCnt
        mediocre    = $medCnt
        lagging     = $lagCnt
        leadingPct  = [Math]::Round(($leadCnt / $eqCount) * 100, 1)
        mediocrePct = [Math]::Round(($medCnt / $eqCount) * 100, 1)
        laggingPct  = [Math]::Round(($lagCnt / $eqCount) * 100, 1)
        macroAlert  = $macroAlert
        macroLevel  = $macroLevel
    }
    marketPulse      = @($pulseOut)
    stocks           = $finalStocks
}

# Serialize to compact JS file (works offline via file:/// with zero CORS issues!)
$json = $payload | ConvertTo-Json -Depth 7 -Compress
$jsContent = "window.SCREENER_DATA = " + $json + ";"
[System.IO.File]::WriteAllText($OutputJsPath, $jsContent, (New-Object System.Text.UTF8Encoding($false)))

$sw.Stop()
$sizeMB = [Math]::Round((Get-Item $OutputJsPath).Length / 1MB, 2)
Write-Host "============================================================" -ForegroundColor Green
Write-Host ("  DONE in {0:N1}s! Saved {1} stocks ({2} MB) -> data.js" -f $sw.Elapsed.TotalSeconds, $finalStocks.Count, $sizeMB) -ForegroundColor Green
Write-Host ("  Latest Market Date: {0} | Breadth Leading: {1}%" -f $latestMarketDate, $payload.breadth.leadingPct) -ForegroundColor Green
if ($failed.Count -gt 0) {
    Write-Host ("  Skipped ({0}): {1}" -f $failed.Count, ($failed -join ", ")) -ForegroundColor DarkYellow
}
Write-Host "============================================================" -ForegroundColor Green
