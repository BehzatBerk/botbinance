const { ipcRenderer } = require("electron");

const $ = (id) => document.getElementById(id);

// Deferred DOM elements
let logBox = null;
let ordersTbody = null;
let drawer = null;
let overlay = null;
let candleCanvas = null;
let candleMeta = null;
let candleEmpty = null;
let candleSymbol = null;
let candleTimeframe = null;
let candleData = [];
let candleResizeObserver = null;
let candleFetchTimer = null;
let candleLastRequestTs = 0;
let crosshairEnabled = false;
let crosshairPos = null;
let marketStats = null;
let marketStatsTs = 0;
const MARKET_STATS_TTL_MS = 8000;
let orderBookTs = 0;
let tradesTs = 0;
let marketListTs = 0;
let marketListCache = [];
let orderBookTimer = null;
let tradesTimer = null;
let marketListTimer = null;
let marketQuoteFilter = "USDT";
const ORDERBOOK_TTL_MS = 1500;
const TRADES_TTL_MS = 2000;
const MARKET_LIST_TTL_MS = 15000;
const QUOTE_ASSETS = ["USDT", "USDC", "FDUSD", "TUSD", "BUSD", "BTC", "ETH", "TRY"];

let showErrorsOnly = false;

// Store orders and logs for periodic refresh
let cachedOrders = [];
let cachedLogs = [];
let cachedPositions = [];
let cachedSymbols = { spot: [], futures: [] };
let historyFilter = "filled";
let historySearch = "";
let historySideFilter = "all";
let historyProfitOnly = false;
const AUTO_TREND = { "1m": 0.12, "5m": 0.15, "15m": 0.18, "1h": 0.22, "4h": 0.28 };
const AUTO_GAP = { "1m": 12, "5m": 15, "15m": 18, "1h": 20, "4h": 24 };
const SENS_FACTOR = { agresif: 0.85, dengeli: 1, guvenli: 1.2 };

function clamp(n, a, b) { return Math.max(a, Math.min(b, n)); }

function calcAutoSignal(tf, sens) {
  const baseTrend = AUTO_TREND[tf] ?? 0.15;
  const baseGap = AUTO_GAP[tf] ?? 15;
  const mult = SENS_FACTOR[sens] ?? 1;
  return {
    trend: clamp(baseTrend * mult, 0.05, 2),
    gap: Math.round(clamp(baseGap * mult, 5, 40))
  };
}

// Initialize DOM after page load
function initDOM() {
  logBox = $("logBox");
  ordersTbody = $("ordersTbody");
  drawer = $("inspectorPanel");
  overlay = $("appGrid");
  candleCanvas = $("candleChart");
  candleMeta = $("candleMeta");
  candleEmpty = $("candleEmpty");
  candleSymbol = $("candleSymbol");
  candleTimeframe = $("candleTimeframe");
  if (candleCanvas) setupCandleChart();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initDOM);
} else {
  initDOM();
}

function setDot(running) {
  const dot = $("dotStatus");
  if (!dot) return;
  dot.className = running ? "status-dot status-dot-on" : "status-dot";
}

function setChipVariant(el, variant) {
  if (!el) return;
  el.classList.remove("chip-ok", "chip-warn", "chip-bad");
  if (variant) el.classList.add(variant);
}

const MAX_LOG_LINES = 400;

function addLog({ level, msg, ts, extra }) {
  if (!logBox) return;
  if (showErrorsOnly && level !== "error") return;

  const color =
    level === "error" ? "text-red-400" :
    level === "warn"  ? "text-yellow-300" :
    level === "fill"  ? "text-emerald-300" :
    "text-zinc-200";

  const line = document.createElement("div");
  line.className = color;

  const time = new Date(ts).toLocaleTimeString();
  const extraText = extra ? ` - ${extra}` : "";
  line.textContent = `[${time}] ${String(level).toUpperCase()} - ${msg}${extraText}`;

  logBox.appendChild(line);
  while (logBox.childNodes.length > MAX_LOG_LINES) {
    logBox.removeChild(logBox.firstChild);
  }
  logBox.scrollTop = logBox.scrollHeight;
}

function addChatMessage(sender, text) {
  const chatBox = $("chatBox");
  if (!chatBox) return;

  const msg = document.createElement("div");
  msg.className = sender === "sen"
    ? "text-emerald-300 text-right text-sm bg-slate-800/50 p-2 rounded"
    : "text-cyan-300 text-left text-sm bg-slate-800 p-2 rounded";

  msg.textContent = (sender === "sen" ? "SEN: " : "AI: ") + text;
  
  chatBox.appendChild(msg);
  chatBox.scrollTop = chatBox.scrollHeight;
}

function updateAIStatus(aiRunning) {
  const aiDot = $("aiDot");
  const aiStatusText = $("aiStatusText");
  const btnToggleAI = $("btnToggleAI");

  if (aiRunning) {
    if (aiDot) {
      aiDot.className = "chip-dot chip-dot-on";
    }
    if (aiStatusText) aiStatusText.textContent = "AÇIK";
    if (btnToggleAI) {
      btnToggleAI.textContent = "AI Kapat";
      btnToggleAI.className = "btn btn-accent";
    }
  } else {
    if (aiDot) {
      aiDot.className = "chip-dot";
    }
    if (aiStatusText) aiStatusText.textContent = "KAPALI";
    if (btnToggleAI) {
      btnToggleAI.textContent = "AI Aç";
      btnToggleAI.className = "btn btn-accent";
    }
  }
}

function renderOrders(rows) {
  if (!ordersTbody) return;
  
  ordersTbody.innerHTML = "";

  const list = (rows || []).slice(-80).reverse();
  if (list.length === 0) {
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td class="py-3 text-center text-xs text-zinc-400" colspan="7">
        Henüz emir yok. Botu başlatıp bir strateji seç.
      </td>
    `;
    ordersTbody.appendChild(tr);
    return;
  }

  const frag = document.createDocumentFragment();
  for (const o of list) {
    const tr = document.createElement("tr");

    let sideClass = "";
    if (o.side === "AL" || o.side === "BUY") {
      sideClass = "text-emerald-400 font-semibold";
    } else if (o.side === "SAT" || o.side === "SELL") {
      sideClass = "text-red-400 font-semibold";
    }

    tr.className = "border-b border-zinc-800 hover:bg-zinc-800/50 " + sideClass;

    tr.innerHTML = `
      <td class="py-2">${new Date(o.ts).toLocaleTimeString()}</td>
      <td class="py-2">${o.symbol ?? "--"}</td>
      <td class="py-2 font-semibold">${o.side ?? "--"}</td>
      <td class="py-2">${o.qty ?? "--"}</td>
      <td class="py-2 ${sideClass}">${o.price ?? "--"}</td>
      <td class="py-2">${o.status ?? "--"}</td>
      <td class="py-2 text-xs text-zinc-400">${o.id ?? "--"}</td>
    `;

    frag.appendChild(tr);
  }
  ordersTbody.appendChild(frag);

  const meta = $("ordersMeta");
  if (meta) meta.textContent = `son güncelleme: ${new Date().toLocaleTimeString()}`;
}

function renderHistory(rows) {
  const grid = $("historyGrid");
  if (!grid) return;

  const list = (rows || []).slice().reverse();
  const filtered = [];
  for (const o of list) {
    const side = String(o?.side || "").toUpperCase();
    const isBuy = side.includes("AL") || side.includes("BUY");
    const isSell = side.includes("SAT") || side.includes("SELL");
    if (!(isBuy || isSell)) continue;

    const status = String(o?.status || "").toUpperCase();
    const isFilled = status.includes("DOLDU") || status.includes("CANLI") || status.includes("LIVE");
    if (historyFilter === "filled" && !isFilled) continue;

    if (historySideFilter === "buy" && !isBuy) continue;
    if (historySideFilter === "sell" && !isSell) continue;

    const pnlVal = Number(o.pnl ?? o.realized);
    if (historyProfitOnly && !(Number.isFinite(pnlVal) && pnlVal > 0)) continue;

    if (historySearch) {
      const hay = `${o?.symbol || ""} ${o?.id || ""} ${o?.status || ""}`.toLowerCase();
      if (!hay.includes(historySearch)) continue;
    }

    filtered.push(o);
    if (filtered.length >= 600) break;
  }

  grid.innerHTML = "";
  if (filtered.length === 0) {
    const empty = document.createElement("div");
    empty.className = "history-card";
    empty.innerHTML = `
      <div class="history-symbol">Eşleşen işlem yok</div>
      <div class="history-muted">Filtreyi değiştir veya aramayı temizle.</div>
    `;
    grid.appendChild(empty);
    return;
  }

  const frag = document.createDocumentFragment();
  for (const o of filtered) {
    const sideText = String(o.side || "--");
    const sideUpper = sideText.toUpperCase();
    const isBuy = sideUpper.includes("AL") || sideUpper.includes("BUY");
    const isSell = sideUpper.includes("SAT") || sideUpper.includes("SELL");
    const sideClass = isBuy ? "buy" : isSell ? "sell" : "";

    const pnlVal = Number(o.pnl ?? o.realized);
    const pnlText = Number.isFinite(pnlVal) ? `${pnlVal >= 0 ? "+" : ""}${pnlVal.toFixed(2)}` : "--";
    const pnlClass = Number.isFinite(pnlVal) ? (pnlVal >= 0 ? "positive" : "negative") : "";
    const statusText = String(o.status || "--");
    const statusUpper = statusText.toUpperCase();
    let statusClass = "history-status";
    if (statusUpper.includes("DOLDU") || statusUpper.includes("CANLI") || statusUpper.includes("LIVE")) {
      statusClass += " ok";
    } else if (statusUpper.includes("IPTAL") || statusUpper.includes("RED") || statusUpper.includes("HATA")) {
      statusClass += " bad";
    } else {
      statusClass += " warn";
    }

    const card = document.createElement("div");
    card.className = `history-card ${sideClass}`;
    card.innerHTML = `
      <div class="history-top">
        <div class="history-symbol">${o.symbol ?? "--"}</div>
        <div class="history-side ${sideClass}">${sideText}</div>
      </div>
      <div class="history-muted">${new Date(o.ts).toLocaleTimeString()}</div>
      <div class="history-muted">Miktar: ${o.qty ?? "--"}</div>
      <div class="history-muted">Fiyat: ${o.price ?? "--"}</div>
      <div class="${statusClass}">Durum: ${statusText}</div>
      <div class="history-pnl ${pnlClass}">K/Z: ${pnlText}</div>
      <div class="history-muted">ID: ${o.id ?? "--"}</div>
    `;
    frag.appendChild(card);
  }
  grid.appendChild(frag);
}

function renderPositions(positions) {
  const positionsTbody = $("positionsTbody");
  if (!positionsTbody) return;
  
  positionsTbody.innerHTML = "";

  const list = (positions || []);
  if (list.length === 0) {
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td class="py-3 text-center text-xs text-zinc-400" colspan="7">
        Aktif pozisyon yok.
      </td>
    `;
    positionsTbody.appendChild(tr);
    return;
  }

  const frag = document.createDocumentFragment();
  for (const p of list) {
    const tr = document.createElement("tr");
    tr.className = "border-b border-zinc-800 hover:bg-zinc-800/50";

    tr.innerHTML = `
      <td class="py-2">${p.symbol ?? "--"}</td>
      <td class="py-2 text-blue-400 font-semibold">${p.type ?? "--"}</td>
      <td class="py-2">${p.qty ?? "--"}</td>
      <td class="py-2">${p.entry ?? "--"}</td>
      <td class="py-2">${p.current ?? "--"}</td>
      <td class="py-2 ${p.pnlColor ?? "text-zinc-300"} font-semibold">${p.pnl ?? "--"}</td>
      <td class="py-2 ${p.pnlColor ?? "text-zinc-300"} font-semibold">${p.pnlPct ?? "--"}%</td>
    `;

    frag.appendChild(tr);
  }
  positionsTbody.appendChild(frag);

  const meta = $("positionsMeta");
  if (meta) meta.textContent = `son güncelleme: ${new Date().toLocaleTimeString()}`;
}

function updateAutoSignalUI() {
  const tf = $("timeframe")?.value ?? "1m";
  const sensSelect = $("signalSensitivity");
  const sens = sensSelect?.value ?? "agresif";
  const auto = $("autoSignalParams")?.checked ?? true;
  const trendInput = $("trendSepPct");
  const gapInput = $("rsiGap");
  const hint = $("autoSignalHint");

  const autoVals = calcAutoSignal(tf, sens);
  if (hint) {
    if (auto) {
      hint.textContent = `OTOMATİK: SEP=${autoVals.trend.toFixed(2)} | GAP=${autoVals.gap}`;
      hint.classList.remove("off");
    } else {
      hint.textContent = `OTOMATİK KAPALI | SEP=${autoVals.trend.toFixed(2)} GAP=${autoVals.gap}`;
      hint.classList.add("off");
    }
  }

  if (trendInput) trendInput.disabled = auto;
  if (gapInput) gapInput.disabled = auto;
  if (sensSelect) sensSelect.disabled = !auto;

  if (auto) {
    if (trendInput) trendInput.value = autoVals.trend.toFixed(2);
    if (gapInput) gapInput.value = String(autoVals.gap);
  }
}

function populateAIProviders() {
  const select = $("aiProvider");
  if (!select) return;

  const providers = {
    "groq": "Groq (Ücretsiz, Hızlı) - llama-3.3",
    "openai": "OpenAI (GPT-4o Mini)",
    "anthropic": "Anthropic (Claude 3.5)",
    "gemini": "Google Gemini 2.0",
    "mistral": "Mistral (7B)",
    "perplexity": "Perplexity (Sonar)",
    "deepseek": "DeepSeek Chat",
    "together": "Together (Llama 3.1)",
    "cohere": "Cohere (Command R+)",
    "xai": "xAI Grok 2"
  };

  select.innerHTML = "";
  for (const [key, label] of Object.entries(providers)) {
    const opt = document.createElement("option");
    opt.value = key;
    opt.textContent = label;
    select.appendChild(opt);
  }
  select.value = "groq";
}

async function populateSymbols() {
  const list = $("symbolList");
  if (!list) return;

  try {
    let useFallback = true;
    try {
      const assets = await ipcRenderer.invoke("market:assets");
      if (assets?.ok) {
        cachedSymbols = {
          spot: assets?.spotSymbols || [],
          futures: assets?.futuresSymbols || []
        };
        useFallback = false;
      }
    } catch {}

    if (useFallback) {
      const result = await ipcRenderer.invoke("market:symbols");
      cachedSymbols = {
        spot: result?.spot || [],
        futures: result?.futures || []
      };
    }
  } catch (err) {
    cachedSymbols = { spot: [], futures: [] };
    addLog({ level: "warn", msg: "Sembol listesi alınamadı", ts: Date.now(), extra: String(err?.message || err) });
  }

  updateSymbolList();
}

function normalizeSymbolQuery(value) {
  return String(value || "").trim().toUpperCase();
}

function updateSymbolList() {
  const list = $("symbolList");
  if (!list) return;

  const tradeMode = $("tradeMode")?.value || "PAPER";
  const useFutures = tradeMode === "PAPER_FUTURES" || tradeMode === "LIVE_FUTURES";
  const symbols = useFutures ? cachedSymbols.futures : cachedSymbols.spot;
  const query = normalizeSymbolQuery($("symbolSearch")?.value);
  const filtered = query ? symbols.filter((s) => String(s).toUpperCase().includes(query)) : symbols;

  list.innerHTML = "";
  for (const s of filtered) {
    const opt = document.createElement("option");
    opt.value = s;
    list.appendChild(opt);
  }
}
function getChartColors() {
  const styles = getComputedStyle(document.documentElement);
  return {
    up: styles.getPropertyValue("--success").trim() || "#0ecb81",
    down: styles.getPropertyValue("--danger").trim() || "#f6465d",
    accent: styles.getPropertyValue("--accent").trim() || "#f0b90b",
    text: styles.getPropertyValue("--text").trim() || "#eaecef",
    textDim: styles.getPropertyValue("--text-dim").trim() || "#848e9c",
    grid: "rgba(255, 255, 255, 0.06)"
  };
}

function formatPrice(value, range) {
  if (!Number.isFinite(value)) return "--";
  const absRange = Math.abs(range || 0);
  if (value >= 1000 || absRange >= 1000) return value.toFixed(2);
  if (value >= 100 || absRange >= 100) return value.toFixed(3);
  if (value >= 1 || absRange >= 1) return value.toFixed(4);
  return value.toFixed(6);
}

function formatAmount(value) {
  if (!Number.isFinite(value)) return "--";
  const abs = Math.abs(value);
  if (abs >= 1000) return value.toFixed(2);
  if (abs >= 100) return value.toFixed(4);
  if (abs >= 1) return value.toFixed(6);
  return value.toFixed(8);
}

function getActiveSymbol() {
  return String($("symbol")?.value || "BTCUSDT").trim().toUpperCase();
}

function getTradeMode() {
  return $("tradeMode")?.value || "PAPER";
}

function splitSymbol(symbol) {
  const s = String(symbol || "").toUpperCase();
  for (const quote of QUOTE_ASSETS) {
    if (s.endsWith(quote)) {
      return { base: s.slice(0, -quote.length), quote };
    }
  }
  if (s.length <= 3) return { base: s, quote: "" };
  return { base: s.slice(0, -3), quote: s.slice(-3) };
}

function formatPair(symbol) {
  const parts = splitSymbol(symbol);
  if (!parts.quote) return String(symbol || "");
  return `${parts.base}/${parts.quote}`;
}

function setChangeBadge(el, value) {
  if (!el) return;
  el.classList.remove("pos", "neg");
  if (value > 0) el.classList.add("pos");
  else if (value < 0) el.classList.add("neg");
}

function formatTradeModeLabel(mode) {
  const m = String(mode || "").toUpperCase();
  if (m === "PAPER") return "DEMO";
  if (m === "PAPER_FUTURES") return "DEMO (Vadeli)";
  if (m === "LIVE_FUTURES") return "CANLI (Vadeli)";
  return mode || "--";
}

function formatBotStateLabel(state) {
  const s = String(state || "").toUpperCase();
  if (s.includes("RUNNING")) return "ÇALIŞIYOR";
  if (s.includes("STOPPED")) return "DURDU";
  return state || "--";
}

function formatConnStateLabel(conn) {
  const c = String(conn || "").toUpperCase();
  if (c.includes("CONNECTING")) return "BAĞLANIYOR";
  if (c.includes("DISCONNECTED")) return "BAĞLI DEĞİL";
  if (c.includes("CONNECTED")) return "BAĞLI";
  return conn || "--";
}

function updateVolumeLabels(symbol) {
  const parts = splitSymbol(symbol);
  const baseLabel = $("chartVolBaseLabel");
  if (baseLabel) baseLabel.textContent = `24s Hacim (${parts.base || "Baz"})`;
  const quoteLabel = $("chartVolQuoteLabel");
  if (quoteLabel) quoteLabel.textContent = `24s Hacim (${parts.quote || "Kotasyon"})`;
}

function applyMarketStats(stats) {
  if (!stats) return;
  const last = Number(stats.lastPrice);
  const open = Number(stats.openPrice);
  const high = Number(stats.highPrice);
  const low = Number(stats.lowPrice);
  const changeAbs = Number(stats.priceChange);
  const changePct = Number(stats.priceChangePercent);
  const range = Number.isFinite(high) && Number.isFinite(low) ? (high - low) : 0;
  const rangePct = open ? (range / open) * 100 : 0;

  const lastPriceEl = $("chartLastPrice");
  if (lastPriceEl) lastPriceEl.textContent = formatPrice(last, range);

  const changeEl = $("chartChange");
  if (changeEl) {
    const changeText = `${changeAbs >= 0 ? "+" : ""}${formatPrice(changeAbs, range)} (${Number.isFinite(changePct) ? changePct.toFixed(2) : "--"}%)`;
    changeEl.textContent = changeText;
    setChangeBadge(changeEl, changeAbs);
  }

  const change24El = $("chartChange24");
  if (change24El) {
    const text = Number.isFinite(changePct) ? `${changePct >= 0 ? "+" : ""}${changePct.toFixed(2)}%` : "--";
    change24El.textContent = text;
    setChangeBadge(change24El, changePct);
  }

  const highEl = $("chartHigh");
  if (highEl) highEl.textContent = formatPrice(high, range);
  const lowEl = $("chartLow");
  if (lowEl) lowEl.textContent = formatPrice(low, range);
  const rangeEl = $("chartRange");
  if (rangeEl) rangeEl.textContent = Number.isFinite(rangePct) ? `${rangePct.toFixed(2)}%` : "--";
  const closeEl = $("chartClose");
  if (closeEl) closeEl.textContent = formatPrice(last, range);

  const openInline = $("chartOpen");
  if (openInline) openInline.textContent = formatPrice(open, range);
  const highInline = $("chartHighInline");
  if (highInline) highInline.textContent = formatPrice(high, range);
  const lowInline = $("chartLowInline");
  if (lowInline) lowInline.textContent = formatPrice(low, range);
  const closeInline = $("chartCloseInline");
  if (closeInline) closeInline.textContent = formatPrice(last, range);
  const changeInline = $("chartChangeInline");
  if (changeInline) {
    const text = Number.isFinite(changePct) ? `${changePct >= 0 ? "+" : ""}${changePct.toFixed(2)}%` : "--";
    changeInline.textContent = text;
  }

  const volBaseEl = $("chartVolBase");
  if (volBaseEl) volBaseEl.textContent = Number.isFinite(stats.volume) ? formatAmount(stats.volume) : "--";
  const volQuoteEl = $("chartVolQuote");
  if (volQuoteEl) volQuoteEl.textContent = Number.isFinite(stats.quoteVolume) ? formatAmount(stats.quoteVolume) : "--";
  updateVolumeLabels(stats.symbol || getActiveSymbol());

  const fiatEl = $("chartFiat");
  if (fiatEl) {
    fiatEl.textContent = "--";
  }
}

function updateChartStats() {
  if (!candleData.length) return;
  const currentSymbol = getActiveSymbol();
  if (marketStats && marketStats.symbol && marketStats.symbol === currentSymbol &&
      marketStatsTs && (Date.now() - marketStatsTs < MARKET_STATS_TTL_MS)) {
    applyMarketStats(marketStats);
    return;
  }
  const first = candleData[0];
  const last = candleData[candleData.length - 1];
  const open = Number(first.open);
  const close = Number(last.close);
  const high = Math.max(...candleData.map((c) => c.high));
  const low = Math.min(...candleData.map((c) => c.low));

  const range = high - low;
  const changeAbs = close - open;
  const changePct = open ? (changeAbs / open) * 100 : 0;
  const rangePct = open ? (range / open) * 100 : 0;

  const lastPriceEl = $("chartLastPrice");
  if (lastPriceEl) lastPriceEl.textContent = formatPrice(close, range);

  const changeEl = $("chartChange");
  if (changeEl) {
    const changeText = `${changeAbs >= 0 ? "+" : ""}${formatPrice(changeAbs, range)} (${changePct.toFixed(2)}%)`;
    changeEl.textContent = changeText;
    setChangeBadge(changeEl, changeAbs);
  }

  const change24El = $("chartChange24");
  if (change24El) {
    const text = `${changePct >= 0 ? "+" : ""}${changePct.toFixed(2)}%`;
    change24El.textContent = text;
    setChangeBadge(change24El, changePct);
  }

  const highEl = $("chartHigh");
  if (highEl) highEl.textContent = formatPrice(high, range);
  const lowEl = $("chartLow");
  if (lowEl) lowEl.textContent = formatPrice(low, range);
  const rangeEl = $("chartRange");
  if (rangeEl) rangeEl.textContent = `${rangePct.toFixed(2)}%`;
  const closeEl = $("chartClose");
  if (closeEl) closeEl.textContent = formatPrice(close, range);

  const openInline = $("chartOpen");
  if (openInline) openInline.textContent = formatPrice(open, range);
  const highInline = $("chartHighInline");
  if (highInline) highInline.textContent = formatPrice(high, range);
  const lowInline = $("chartLowInline");
  if (lowInline) lowInline.textContent = formatPrice(low, range);
  const closeInline = $("chartCloseInline");
  if (closeInline) closeInline.textContent = formatPrice(close, range);
  const changeInline = $("chartChangeInline");
  if (changeInline) {
    const text = `${changeAbs >= 0 ? "+" : ""}${changePct.toFixed(2)}%`;
    changeInline.textContent = text;
  }

  const volBaseEl = $("chartVolBase");
  if (volBaseEl) volBaseEl.textContent = "--";
  const volQuoteEl = $("chartVolQuote");
  if (volQuoteEl) volQuoteEl.textContent = "--";
  updateVolumeLabels(currentSymbol);

  const fiatEl = $("chartFiat");
  if (fiatEl) {
    fiatEl.textContent = "--";
  }
}

function updateTimeframeButtons() {
  const current = ($("timeframe")?.value || $("candleTimeframe")?.textContent || "").trim();
  document.querySelectorAll(".tf-btn").forEach((btn) => {
    const tf = btn.getAttribute("data-tf");
    if (!tf) return;
    btn.classList.toggle("active", tf === current);
  });
}

function setActiveGroup(buttons, active) {
  buttons.forEach((btn) => btn.classList.toggle("active", btn === active));
}

function setupChartControls() {
  const tabs = Array.from(document.querySelectorAll(".chart-tab"));
  if (tabs.length) {
    tabs.forEach((btn) => {
      btn.addEventListener("click", () => {
        setActiveGroup(tabs, btn);
      });
    });
  }

  const views = Array.from(document.querySelectorAll(".view-btn"));
  if (views.length) {
    views.forEach((btn) => {
      btn.addEventListener("click", () => {
        setActiveGroup(views, btn);
      });
    });
  }

  const tools = Array.from(document.querySelectorAll(".tool-btn"));
  if (tools.length) {
    tools.forEach((btn) => {
      btn.addEventListener("click", () => {
        const tool = btn.getAttribute("data-tool");
        if (tool === "cross") {
          const isActive = !btn.classList.contains("active");
          btn.classList.toggle("active", isActive);
          crosshairEnabled = isActive;
          if (!crosshairEnabled) crosshairPos = null;
          drawCandles();
          return;
        }
        btn.classList.toggle("active");
      });
    });
  }
}

function renderOrderBook(book) {
  const asksEl = $("orderbookAsks");
  const bidsEl = $("orderbookBids");
  const spreadEl = $("orderbookSpread");
  if (!asksEl || !bidsEl || !spreadEl) return;

  const asksRaw = Array.isArray(book?.asks) ? book.asks : [];
  const bidsRaw = Array.isArray(book?.bids) ? book.bids : [];

  const asks = asksRaw.map((a) => ({
    price: Number(a[0]),
    qty: Number(a[1])
  })).filter((a) => Number.isFinite(a.price) && Number.isFinite(a.qty));
  const bids = bidsRaw.map((b) => ({
    price: Number(b[0]),
    qty: Number(b[1])
  })).filter((b) => Number.isFinite(b.price) && Number.isFinite(b.qty));

  asks.sort((a, b) => a.price - b.price);
  bids.sort((a, b) => b.price - a.price);

  let askTotal = 0;
  const asksWithTotal = asks.map((a) => {
    askTotal += a.price * a.qty;
    return { ...a, total: askTotal };
  });
  let bidTotal = 0;
  const bidsWithTotal = bids.map((b) => {
    bidTotal += b.price * b.qty;
    return { ...b, total: bidTotal };
  });

  const maxAskTotal = asksWithTotal.length ? Math.max(...asksWithTotal.map((a) => a.total)) : 0;
  const maxBidTotal = bidsWithTotal.length ? Math.max(...bidsWithTotal.map((b) => b.total)) : 0;

  asksEl.innerHTML = "";
  const asksFrag = document.createDocumentFragment();
  for (const a of asksWithTotal.slice(-15).reverse()) {
    const row = document.createElement("div");
    row.className = "ob-row ask";
    const width = maxAskTotal ? Math.min(100, (a.total / maxAskTotal) * 100) : 0;
    row.innerHTML = `
      <span class="ob-price">${formatPrice(a.price, a.price)}</span>
      <span>${formatAmount(a.qty)}</span>
      <span>${formatAmount(a.total)}</span>
      <span class="ob-bar" style="width:${width}%;"></span>
    `;
    asksFrag.appendChild(row);
  }
  asksEl.appendChild(asksFrag);

  bidsEl.innerHTML = "";
  const bidsFrag = document.createDocumentFragment();
  for (const b of bidsWithTotal.slice(0, 15)) {
    const row = document.createElement("div");
    row.className = "ob-row bid";
    const width = maxBidTotal ? Math.min(100, (b.total / maxBidTotal) * 100) : 0;
    row.innerHTML = `
      <span class="ob-price">${formatPrice(b.price, b.price)}</span>
      <span>${formatAmount(b.qty)}</span>
      <span>${formatAmount(b.total)}</span>
      <span class="ob-bar" style="width:${width}%;"></span>
    `;
    bidsFrag.appendChild(row);
  }
  bidsEl.appendChild(bidsFrag);

  const bestAsk = asksWithTotal.length ? asksWithTotal[0].price : null;
  const bestBid = bidsWithTotal.length ? bidsWithTotal[0].price : null;
  if (Number.isFinite(bestAsk) && Number.isFinite(bestBid)) {
    const spread = bestAsk - bestBid;
    const spreadPct = bestBid ? (spread / bestBid) * 100 : 0;
    spreadEl.textContent = `Fark ${formatPrice(spread, bestBid)} (${spreadPct.toFixed(2)}%)`;
  } else {
    spreadEl.textContent = "--";
  }
}

function renderTrades(trades) {
  const listEl = $("tradesList");
  if (!listEl) return;
  listEl.innerHTML = "";
  const frag = document.createDocumentFragment();
  for (const t of trades.slice(0, 30)) {
    const price = Number(t.price ?? t.p);
    const qty = Number(t.qty ?? t.q);
    const ts = Number(t.time ?? t.T ?? t.timestamp);
    const isMaker = t.isBuyerMaker === true || t.m === true;
    const row = document.createElement("div");
    row.className = `trade-row ${isMaker ? "sell" : "buy"}`;
    row.innerHTML = `
      <span>${formatPrice(price, price)}</span>
      <span>${formatAmount(qty)}</span>
      <span>${Number.isFinite(ts) ? new Date(ts).toLocaleTimeString() : "--"}</span>
    `;
    frag.appendChild(row);
  }
  listEl.appendChild(frag);
}

function renderMarketList(list, query) {
  const listEl = $("marketList");
  if (!listEl) return;
  listEl.innerHTML = "";
  const q = String(query || "").trim().toUpperCase();
  const quoteFilter = String(marketQuoteFilter || "ALL").toUpperCase();
  const byQuote = quoteFilter && quoteFilter !== "ALL"
    ? list.filter((item) => String(item.symbol || "").toUpperCase().endsWith(quoteFilter))
    : list;
  const filtered = q
    ? byQuote.filter((item) => String(item.symbol || "").toUpperCase().includes(q))
    : byQuote;
  const view = filtered.slice(0, 120);
  const frag = document.createDocumentFragment();
  for (const item of view) {
    const row = document.createElement("div");
    row.className = "market-row";
    row.dataset.symbol = item.symbol;
    const change = Number(item.priceChangePercent);
    const changeClass = Number.isFinite(change) && change < 0 ? "neg" : "pos";
    row.innerHTML = `
      <span>${formatPair(item.symbol)}</span>
      <span>${formatPrice(Number(item.lastPrice), Number(item.lastPrice))}</span>
      <span class="market-change ${changeClass}">${Number.isFinite(change) ? change.toFixed(2) + "%" : "--"}</span>
    `;
    row.addEventListener("click", () => {
      const input = $("symbol");
      if (input) {
        input.value = item.symbol;
        input.dispatchEvent(new Event("change"));
      }
    });
    frag.appendChild(row);
  }
  if (!view.length) {
    const empty = document.createElement("div");
    empty.className = "asset-empty";
    empty.textContent = "Piyasa yok";
    listEl.appendChild(empty);
  } else {
    listEl.appendChild(frag);
  }
}

function updateMarketTabs() {
  document.querySelectorAll(".market-tab").forEach((btn) => {
    const quote = String(btn.getAttribute("data-quote") || "ALL").toUpperCase();
    btn.classList.toggle("active", quote === String(marketQuoteFilter || "ALL").toUpperCase());
  });
}

function formatQuoteLabel(value) {
  return value && String(value).toUpperCase() !== "ALL" ? String(value) : "TÜM";
}

function setMarketQuoteFilter(next) {
  marketQuoteFilter = String(next || "ALL").toUpperCase();
  updateMarketTabs();
  renderMarketList(marketListCache, $("marketSearch")?.value);
  const meta = $("marketMeta");
  if (meta) {
    const label = formatQuoteLabel(marketQuoteFilter);
    meta.textContent = `son güncelleme: ${new Date().toLocaleTimeString()} | ${label}`;
  }
}

async function refreshOrderBook(force = false) {
  const now = Date.now();
  if (!force && now - orderBookTs < ORDERBOOK_TTL_MS) return;
  orderBookTs = now;
  const symbol = getActiveSymbol();
  const tradeMode = getTradeMode();
  try {
    const result = await ipcRenderer.invoke("market:orderbook", { symbol, tradeMode, limit: 20 });
    if (!result?.ok) return;
    renderOrderBook(result);
    const meta = $("orderbookMeta");
    if (meta) meta.textContent = `son güncelleme: ${new Date().toLocaleTimeString()}`;
  } catch {}
}

async function refreshTrades(force = false) {
  const now = Date.now();
  if (!force && now - tradesTs < TRADES_TTL_MS) return;
  tradesTs = now;
  const symbol = getActiveSymbol();
  const tradeMode = getTradeMode();
  try {
    const result = await ipcRenderer.invoke("market:trades", { symbol, tradeMode, limit: 40 });
    if (!result?.ok) return;
    renderTrades(result.trades || []);
    const meta = $("tradesMeta");
    if (meta) meta.textContent = `son güncelleme: ${new Date().toLocaleTimeString()}`;
  } catch {}
}

async function refreshMarketList(force = false) {
  const now = Date.now();
  if (!force && now - marketListTs < MARKET_LIST_TTL_MS && marketListCache.length) {
    renderMarketList(marketListCache, $("marketSearch")?.value);
    const meta = $("marketMeta");
    if (meta) {
      const label = formatQuoteLabel(marketQuoteFilter);
      meta.textContent = `son güncelleme: ${new Date(marketListTs).toLocaleTimeString()} | ${label}`;
    }
    return;
  }
  marketListTs = now;
  const tradeMode = getTradeMode();
  try {
    const result = await ipcRenderer.invoke("market:ticker24h", { tradeMode });
    if (!result?.ok) return;
    marketListCache = Array.isArray(result.items) ? result.items : [];
    const meta = $("marketMeta");
    if (meta) {
      const label = formatQuoteLabel(marketQuoteFilter);
      meta.textContent = `son güncelleme: ${new Date().toLocaleTimeString()} | ${label}`;
    }
    renderMarketList(marketListCache, $("marketSearch")?.value);
  } catch {}
}

function startMarketTimers() {
  if (!orderBookTimer) {
    orderBookTimer = setInterval(() => refreshOrderBook(), 2000);
  }
  if (!tradesTimer) {
    tradesTimer = setInterval(() => refreshTrades(), 2500);
  }
  if (!marketListTimer) {
    marketListTimer = setInterval(() => refreshMarketList(), 15000);
  }
  refreshOrderBook(true);
  refreshTrades(true);
  refreshMarketList(true);
}

async function refreshMarketStats(symbol, tradeMode) {
  const now = Date.now();
  if (!symbol) return;
  if (marketStats?.symbol === symbol && (now - marketStatsTs) < MARKET_STATS_TTL_MS) return;
  marketStatsTs = now;
  try {
    const result = await ipcRenderer.invoke("market:stats", { symbol, tradeMode });
    if (!result?.ok) return;
    marketStats = {
      symbol: result.symbol,
      lastPrice: result.lastPrice,
      priceChange: result.priceChange,
      priceChangePercent: result.priceChangePercent,
      openPrice: result.openPrice,
      highPrice: result.highPrice,
      lowPrice: result.lowPrice,
      volume: result.volume,
      quoteVolume: result.quoteVolume
    };
    applyMarketStats(marketStats);
  } catch {}
}

function setCandleData(payload) {
  const list = Array.isArray(payload?.candles) ? payload.candles : [];
  candleData = list
    .map((c) => ({
      time: Number(c.time),
      open: Number(c.open),
      high: Number(c.high),
      low: Number(c.low),
      close: Number(c.close),
      volume: Number(c.volume ?? c.v ?? c.vol) || 0
    }))
    .filter((c) =>
      Number.isFinite(c.time) &&
      Number.isFinite(c.open) &&
      Number.isFinite(c.high) &&
      Number.isFinite(c.low) &&
      Number.isFinite(c.close)
    );

  const rawSymbol = payload?.symbol ?? getActiveSymbol();
  if (candleSymbol) candleSymbol.textContent = payload?.symbol ? formatPair(payload.symbol) : "--";
  if (candleTimeframe) candleTimeframe.textContent = String(payload?.timeframe ?? "--").toUpperCase();
  if (candleMeta) candleMeta.textContent = `son güncelleme: ${new Date().toLocaleTimeString()}`;
  if (candleEmpty) candleEmpty.classList.toggle("hidden", candleData.length > 0);
  updateVolumeLabels(rawSymbol);
  updateChartStats();
  updateTimeframeButtons();
  drawCandles();
}

function setupCandleChart() {
  if (!candleCanvas || candleResizeObserver) return;
  const wrap = candleCanvas.parentElement;
  if (!wrap) return;
  if ("ResizeObserver" in window) {
    candleResizeObserver = new ResizeObserver(() => {
      window.requestAnimationFrame(drawCandles);
    });
    candleResizeObserver.observe(wrap);
  } else {
    window.addEventListener("resize", drawCandles);
  }
  candleCanvas.addEventListener("mousemove", (e) => {
    if (!crosshairEnabled) return;
    const rect = candleCanvas.getBoundingClientRect();
    crosshairPos = {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top
    };
    drawCandles();
  });
  candleCanvas.addEventListener("mouseleave", () => {
    if (!crosshairEnabled) return;
    crosshairPos = null;
    drawCandles();
  });
  drawCandles();
}

function drawCandles() {
  if (!candleCanvas) return;
  const wrap = candleCanvas.parentElement;
  if (!wrap) return;
  const width = wrap.clientWidth;
  const height = wrap.clientHeight;
  if (!width || !height) return;

  const dpr = window.devicePixelRatio || 1;
  candleCanvas.width = Math.floor(width * dpr);
  candleCanvas.height = Math.floor(height * dpr);
  candleCanvas.style.width = `${width}px`;
  candleCanvas.style.height = `${height}px`;

  const ctx = candleCanvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);

  if (!candleData.length) {
    if (candleEmpty) candleEmpty.classList.remove("hidden");
    return;
  }

  const colors = getChartColors();
  const padding = { top: 12, right: 58, bottom: 18, left: 10 };
  const chartWidth = Math.max(10, width - padding.left - padding.right);
  const chartHeight = Math.max(10, height - padding.top - padding.bottom);
  const volumeGap = 12;
  const volumeHeight = Math.max(32, Math.round(chartHeight * 0.22));
  const priceHeight = Math.max(10, chartHeight - volumeHeight - volumeGap);
  const priceTop = padding.top;
  const volumeTop = priceTop + priceHeight + volumeGap;

  let minLow = Infinity;
  let maxHigh = -Infinity;
  for (const c of candleData) {
    if (c.low < minLow) minLow = c.low;
    if (c.high > maxHigh) maxHigh = c.high;
  }
  if (!Number.isFinite(minLow) || !Number.isFinite(maxHigh)) return;
  if (maxHigh <= minLow) maxHigh = minLow + 1;

  ctx.strokeStyle = colors.grid;
  ctx.lineWidth = 1;
  const gridLines = 4;
  for (let i = 0; i <= gridLines; i++) {
    const y = priceTop + (priceHeight / gridLines) * i;
    ctx.beginPath();
    ctx.moveTo(padding.left, y);
    ctx.lineTo(padding.left + chartWidth, y);
    ctx.stroke();
  }

  const range = maxHigh - minLow;
  const slot = chartWidth / candleData.length;
  const bodyWidth = Math.max(2, Math.min(12, slot * 0.7));
  const yFor = (price) => priceTop + (maxHigh - price) / range * priceHeight;

  for (let i = 0; i < candleData.length; i++) {
    const c = candleData[i];
    const x = padding.left + i * slot + slot / 2;
    const up = c.close >= c.open;
    const color = up ? colors.up : colors.down;

    ctx.strokeStyle = color;
    ctx.beginPath();
    ctx.moveTo(x, yFor(c.high));
    ctx.lineTo(x, yFor(c.low));
    ctx.stroke();

    const top = yFor(Math.max(c.open, c.close));
    const bottom = yFor(Math.min(c.open, c.close));
    const bodyHeight = Math.max(1, bottom - top);
    ctx.fillStyle = color;
    ctx.fillRect(x - bodyWidth / 2, top, bodyWidth, bodyHeight);
  }

  const maxVol = Math.max(...candleData.map((c) => Number(c.volume) || 0), 0);
  if (maxVol > 0) {
    ctx.globalAlpha = 0.7;
    for (let i = 0; i < candleData.length; i++) {
      const c = candleData[i];
      const x = padding.left + i * slot + slot / 2;
      const up = c.close >= c.open;
      const color = up ? colors.up : colors.down;
      const vol = Number(c.volume) || 0;
      const barHeight = Math.max(1, (vol / maxVol) * volumeHeight);
      const y = volumeTop + (volumeHeight - barHeight);
      ctx.fillStyle = color;
      ctx.fillRect(x - bodyWidth / 2, y, bodyWidth, barHeight);
    }
    ctx.globalAlpha = 1;
  }

  const last = candleData[candleData.length - 1];
  if (last && Number.isFinite(last.close)) {
    const y = yFor(last.close);
    ctx.strokeStyle = colors.accent;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(padding.left, y);
    ctx.lineTo(padding.left + chartWidth, y);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = colors.accent;
    ctx.font = "11px Bahnschrift, \"Trebuchet MS\", \"Segoe UI\", sans-serif";
    ctx.fillText(formatPrice(last.close, range), padding.left + chartWidth + 6, y + 4);
  }

  ctx.fillStyle = colors.textDim;
  ctx.font = "11px Bahnschrift, \"Trebuchet MS\", \"Segoe UI\", sans-serif";
  ctx.fillText(formatPrice(maxHigh, range), padding.left + chartWidth + 6, priceTop + 2);
  ctx.fillText(formatPrice(minLow, range), padding.left + chartWidth + 6, priceTop + priceHeight);

  if (crosshairEnabled && crosshairPos) {
    ctx.strokeStyle = "rgba(148, 163, 184, 0.35)";
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(padding.left, crosshairPos.y);
    ctx.lineTo(padding.left + chartWidth, crosshairPos.y);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(crosshairPos.x, padding.top);
    ctx.lineTo(crosshairPos.x, padding.top + chartHeight);
    ctx.stroke();
    ctx.setLineDash([]);
  }
}

function scheduleCandleFetch(delayMs = 400) {
  if (candleFetchTimer) clearTimeout(candleFetchTimer);
  candleFetchTimer = setTimeout(requestCandles, delayMs);
}

async function requestCandles() {
  const now = Date.now();
  if (now - candleLastRequestTs < 1000) return;
  candleLastRequestTs = now;

  const symbolRaw = ($("symbol")?.value ?? "BTCUSDT").trim();
  const symbol = symbolRaw ? symbolRaw.toUpperCase() : "BTCUSDT";
  const interval = $("timeframe")?.value ?? "1m";
  const limit = Number($("lookback")?.value ?? 200) || 200;
  const tradeMode = $("tradeMode")?.value ?? "PAPER";

  if (!symbol) return;
  try {
    const result = await ipcRenderer.invoke("market:candles", {
      symbol,
      interval,
      limit,
      tradeMode
    });
    if (result?.ok) {
      setCandleData({
        symbol: result.symbol ?? symbol,
        timeframe: result.interval ?? interval,
        candles: result.candles ?? []
      });
      refreshMarketStats(symbol, tradeMode);
    } else if (candleEmpty) {
      candleEmpty.classList.remove("hidden");
    }
  } catch (err) {
    if (candleEmpty) candleEmpty.classList.remove("hidden");
    addLog({ level: "warn", msg: "Mum verisi alinamadi", ts: Date.now(), extra: String(err?.message || err) });
  }
}
// UI event handlers
function setupEventHandlers() {
  const btnStart = $("btnStart");
  const btnStop = $("btnStop");
  const btnSaveKeys = $("btnSaveKeys");
  const btnOpenAssets = $("btnOpenAssets");
  const btnSaveAI = $("btnSaveAI");
  const btnUpdatePrompt = $("btnUpdatePrompt");
  const btnSaveIntegrations = $("btnSaveIntegrations");
  const btnTestNotify = $("btnTestNotify");
  const btnClearLog = $("btnClearLog");
  const btnErrorsOnly = $("btnErrorsOnly");
  const btnAllLogs = $("btnAllLogs");
  const btnToggleInspector = $("btnToggleInspector");
  const btnCloseInspector = $("btnCloseInspector");
  const btnToggleChat = $("btnToggleChat");
  const btnCloseChat = $("btnCloseChat");
  const btnMinimizeChat = $("btnMinimizeChat");
  const btnToggleHistory = $("btnToggleHistory");
  const btnCloseHistory = $("btnCloseHistory");
  const historyFilterSelect = $("historyFilter");
  const historySideSelect = $("historySide");
  const historyProfitOnlyCheck = $("historyProfitOnly");
  const historySearchInput = $("historySearch");
  const autoSignalCheck = $("autoSignalParams");
  const signalSensitivity = $("signalSensitivity");
  const timeframeSelect = $("timeframe");
  const symbolInput = $("symbol");
  const symbolSearchInput = $("symbolSearch");
  const lookbackInput = $("lookback");
  const tradeModeSelect = $("tradeMode");
  const marketSearchInput = $("marketSearch");

  const collectConfig = () => {
    const leverageRaw = $("futuresLeverage")?.value ?? "1x";
    const leverageNum = Number(String(leverageRaw).replace(/[^\d.]/g, "")) || 1;
    return {
      symbol: ($("symbol")?.value ?? "BTCUSDT").trim(),
      interval: Number($("interval")?.value ?? 2000) || 2000,
      strategyMode: $("strategyMode")?.value ?? "MANUAL",
      tradeMode: $("tradeMode")?.value ?? "PAPER",
      liveConfirm: $("liveConfirm")?.checked ?? false,
      dataProvider: $("dataProvider")?.value ?? "binance-api-node",
      futuresLeverage: leverageNum,
      timeframe: $("timeframe")?.value ?? "1m",
      trendSepPct: Number($("trendSepPct")?.value ?? 0.15) || 0.15,
      rsiGap: Number($("rsiGap")?.value ?? 15) || 15,
      autoSignalParams: $("autoSignalParams")?.checked ?? true,
      signalSensitivity: $("signalSensitivity")?.value ?? "agresif",
      lookback: Number($("lookback")?.value ?? 200) || 200,
      emaFast: Number($("emaFast")?.value ?? 50) || 50,
      emaSlow: Number($("emaSlow")?.value ?? 200) || 200,
      rsiPeriod: Number($("rsiPeriod")?.value ?? 14) || 14,
      rsiBuy: Number($("rsiBuy")?.value ?? 30) || 30,
      rsiSell: Number($("rsiSell")?.value ?? 70) || 70,
      positionQuote: Number($("positionQuote")?.value ?? 100) || 100,
      cooldownSec: Number($("cooldownSec")?.value ?? 20) || 20,
      gridLevels: Number($("gridLevels")?.value ?? 8) || 8,
      gridBandPct: Number($("gridBandPct")?.value ?? 1.2) || 1.2,
      gridOrderQuote: Number($("gridOrderQuote")?.value ?? 25) || 25,
      gridRefreshSec: Number($("gridRefreshSec")?.value ?? 30) || 30,
      maxDailyLoss: Number($("maxDailyLoss")?.value ?? 50) || 50,
      maxOpenOrders: Number($("maxOpenOrders")?.value ?? 24) || 24
    };
  };

  if (btnStart) {
    btnStart.onclick = async () => {
      const config = collectConfig();
      try {
        await ipcRenderer.invoke("bot:start", config);
      } catch (err) {
        alert(`Hata: ${err?.message || err}`);
      }
    };
  }

  if (btnStop) {
    btnStop.onclick = async () => {
      await ipcRenderer.invoke("bot:stop");
    };
  }

  if (btnSaveKeys) {
    btnSaveKeys.onclick = async () => {
      await ipcRenderer.invoke("bot:setKeys", {
        apiKey: $("apiKey")?.value ?? "",
        apiSecret: $("apiSecret")?.value ?? ""
      });
    };
  }

  if (btnSaveAI) {
    btnSaveAI.onclick = async () => {
      const aiConfig = {
        aiProvider: $("aiProvider")?.value ?? "groq",
        aiKey: $("aiKey")?.value ?? "",
        aiModel: $("aiModel")?.value ?? "",
        aiEnabled: $("aiEnabled")?.checked ?? false,
        aiAutoApply: $("aiAutoApply")?.checked ?? false,
        aiWebEnabled: $("aiWebEnabled")?.checked ?? false,
        aiWebProvider: $("aiWebProvider")?.value ?? "tavily",
        aiWebKey: $("aiWebKey")?.value ?? "",
        aiWebCseId: $("aiWebCseId")?.value ?? "",
        aiMemoryEnabled: $("aiMemoryEnabled")?.checked ?? false,
        aiPromptUrl: $("aiPromptUrl")?.value ?? ""
      };
      localStorage.setItem("aiConfig", JSON.stringify(aiConfig));
      await ipcRenderer.invoke("bot:setAI", aiConfig);
    };
  }

  if (btnUpdatePrompt) {
    btnUpdatePrompt.onclick = async () => {
      const url = $("aiPromptUrl")?.value?.trim() || "";
      const status = $("aiPromptStatus");
      if (!url) {
      if (status) status.textContent = "URL boş";
        return;
      }
      if (status) status.textContent = "Güncelleniyor...";
      const result = await ipcRenderer.invoke("ai:updatePrompt", { url });
      if (result?.ok) {
        if (status) status.textContent = `Güncellendi (len=${result.bytes})`;
      } else {
        if (status) status.textContent = `Hata: ${result?.error || "bilinmeyen"}`;
      }
    };
  }

  if (btnSaveIntegrations) {
    btnSaveIntegrations.onclick = async () => {
      const cfg = {
        notifyEnabled: $("notifyEnabled")?.checked ?? false,
        notifyOnOrder: $("notifyOnOrder")?.checked ?? true,
        notifyOnError: $("notifyOnError")?.checked ?? true,
        notifyOnWarn: $("notifyOnWarn")?.checked ?? false,
        tgToken: $("tgToken")?.value ?? "",
        tgChatId: $("tgChatId")?.value ?? "",
        discordWebhook: $("discordWebhook")?.value ?? "",
        slackWebhook: $("slackWebhook")?.value ?? "",
        twilioSid: $("twilioSid")?.value ?? "",
        twilioToken: $("twilioToken")?.value ?? "",
        twilioFrom: $("twilioFrom")?.value ?? "",
        twilioTo: $("twilioTo")?.value ?? ""
      };
      localStorage.setItem("integrationsConfig", JSON.stringify(cfg));
      await ipcRenderer.invoke("bot:setIntegrations", cfg);
    };
  }

  if (btnTestNotify) {
    btnTestNotify.onclick = async () => {
      const result = await ipcRenderer.invoke("bot:testNotify");
      if (!result?.ok) {
        alert(`Bildirim testi başarısız: ${result?.error || "bilinmeyen"}`);
      } else {
        alert("Bildirim testi gönderildi.");
      }
    };
  }

  if (btnClearLog) {
    btnClearLog.onclick = () => {
      if (logBox) logBox.innerHTML = "";
    };
  }

  if (btnErrorsOnly) {
    btnErrorsOnly.onclick = () => {
      showErrorsOnly = true;
      addLog({ level: "info", msg: "Log filtresi: sadece hata", ts: Date.now() });
    };
  }

  if (btnAllLogs) {
    btnAllLogs.onclick = () => {
      showErrorsOnly = false;
      addLog({ level: "info", msg: "Log filtresi: hepsi", ts: Date.now() });
    };
  }

  if (btnToggleInspector) {
    btnToggleInspector.onclick = () => {
      const panel = $("inspectorPanel");
      if (panel) {
        const isHidden = panel.classList.contains("hidden");
        if (isHidden) {
          panel.classList.remove("hidden");
        } else {
          panel.classList.add("hidden");
        }
      }
    };
  }

  if (btnCloseInspector) {
    btnCloseInspector.onclick = () => {
      const panel = $("inspectorPanel");
      if (panel) panel.classList.add("hidden");
    };
  }

  if (btnToggleChat) {
    btnToggleChat.onclick = () => {
      const panel = $("chatFloat");
      if (panel) {
        panel.classList.toggle("hidden");
        if (!panel.classList.contains("hidden")) {
          if (panel.classList.contains("chat-float-collapsed")) {
            panel.classList.remove("chat-float-collapsed");
            const btnMin = $("btnMinimizeChat");
            if (btnMin) btnMin.textContent = "Küçült";
          }
          const input = $("chatInput");
          if (input) setTimeout(() => input.focus(), 0);
        }
      }
    };
  }

  if (btnCloseChat) {
    btnCloseChat.onclick = () => {
      const panel = $("chatFloat");
      if (panel) panel.classList.add("hidden");
    };
  }

  if (btnMinimizeChat) {
    btnMinimizeChat.onclick = () => {
      const panel = $("chatFloat");
      if (!panel) return;
      panel.classList.toggle("chat-float-collapsed");
      btnMinimizeChat.textContent = panel.classList.contains("chat-float-collapsed")
        ? "Büyüt"
        : "Küçült";
    };
  }

  if (btnToggleHistory) {
    btnToggleHistory.onclick = () => {
      const panel = $("historyFloat");
      if (panel) panel.classList.toggle("hidden");
      if (panel && !panel.classList.contains("hidden")) {
        renderHistory(cachedOrders);
      }
    };
  }

  if (btnCloseHistory) {
    btnCloseHistory.onclick = () => {
      const panel = $("historyFloat");
      if (panel) panel.classList.add("hidden");
    };
  }

  if (historyFilterSelect) {
    historyFilterSelect.onchange = () => {
      historyFilter = historyFilterSelect.value || "filled";
      renderHistory(cachedOrders);
    };
  }

  if (historySideSelect) {
    historySideSelect.onchange = () => {
      historySideFilter = historySideSelect.value || "all";
      renderHistory(cachedOrders);
    };
  }

  if (historyProfitOnlyCheck) {
    historyProfitOnlyCheck.onchange = () => {
      historyProfitOnly = historyProfitOnlyCheck.checked === true;
      renderHistory(cachedOrders);
    };
  }

  if (historySearchInput) {
    historySearchInput.oninput = () => {
      historySearch = String(historySearchInput.value || "").toLowerCase().trim();
      renderHistory(cachedOrders);
    };
  }

  if (autoSignalCheck) {
    autoSignalCheck.onchange = () => {
      updateAutoSignalUI();
      saveToStorage();
    };
  }

  if (signalSensitivity) {
    signalSensitivity.onchange = () => {
      updateAutoSignalUI();
      saveToStorage();
    };
  }

  if (timeframeSelect) {
    timeframeSelect.onchange = () => {
      updateAutoSignalUI();
      saveToStorage();
      scheduleCandleFetch();
      updateTimeframeButtons();
    };
  }

  document.querySelectorAll(".tf-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const tf = btn.getAttribute("data-tf");
      if (!tf) return;
      if (timeframeSelect) {
        const hasOption = Array.from(timeframeSelect.options).some((opt) => opt.value === tf);
        if (hasOption) {
          timeframeSelect.value = tf;
          timeframeSelect.dispatchEvent(new Event("change"));
        }
      }
      updateTimeframeButtons();
    });
  });

  if (symbolInput) {
    symbolInput.addEventListener("input", () => scheduleCandleFetch(700));
    symbolInput.addEventListener("change", () => {
      scheduleCandleFetch(200);
      refreshOrderBook(true);
      refreshTrades(true);
      refreshMarketList(true);
    });
  }

  if (symbolSearchInput) {
    symbolSearchInput.addEventListener("input", () => updateSymbolList());
  }

  if (marketSearchInput) {
    marketSearchInput.addEventListener("input", () =>
      renderMarketList(marketListCache, marketSearchInput.value)
    );
  }

  document.querySelectorAll(".market-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      setMarketQuoteFilter(btn.getAttribute("data-quote"));
    });
  });
  updateMarketTabs();

  if (lookbackInput) {
    lookbackInput.addEventListener("change", () => scheduleCandleFetch());
  }

  if (tradeModeSelect) {
    tradeModeSelect.addEventListener("change", () => {
      scheduleCandleFetch();
      refreshOrderBook(true);
      refreshTrades(true);
      refreshMarketList(true);
    });
  }

  if (btnOpenAssets) {
    btnOpenAssets.onclick = async () => {
      try {
        await ipcRenderer.invoke("ui:openAssets");
      } catch (err) {
        alert(`Hata: ${err?.message || err}`);
      }
    };
  }

  // AI Toggle button
  const btnToggleAI = $("btnToggleAI");
  if (btnToggleAI) {
    btnToggleAI.onclick = async () => {
      const result = await ipcRenderer.invoke("bot:toggleAI");
      if (result.ok) {
        updateAIStatus(result.aiRunning);
      } else {
        alert(`Hata: ${result.error}`);
      }
    };
  }

  // Chat handlers
  const btnSendChat = $("btnSendChat");
  const chatInput = $("chatInput");

  if (btnSendChat && chatInput) {
    const sendChat = async () => {
      const message = chatInput.value.trim();
      if (!message) return;

      // Add user message to chat
      addChatMessage("sen", message);
      chatInput.value = "";

      // Send to main process
      const response = await ipcRenderer.invoke("chat:ask", { message });
      
      // Add AI response
      if (response.success) {
        addChatMessage("ai", response.reply);
      } else {
        addChatMessage("ai", `Hata: ${response.error}`);
      }
    };

    btnSendChat.onclick = sendChat;
    chatInput.onkeydown = (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        sendChat();
      }
    };
  }
}

// API Key ve Settings'i localStorage'a kaydet
function saveToStorage() {
  const storage = {
    symbol: $("symbol")?.value,
    interval: $("interval")?.value,
    strategyMode: $("strategyMode")?.value,
    tradeMode: $("tradeMode")?.value,
    dataProvider: $("dataProvider")?.value,
    liveConfirm: $("liveConfirm")?.checked,
    futuresLeverage: $("futuresLeverage")?.value,
    timeframe: $("timeframe")?.value,
    autoSignalParams: $("autoSignalParams")?.checked,
    signalSensitivity: $("signalSensitivity")?.value,
    trendSepPct: $("trendSepPct")?.value,
    rsiGap: $("rsiGap")?.value,
    lookback: $("lookback")?.value,
    
    // RSI/EMA
    emaFast: $("emaFast")?.value,
    emaSlow: $("emaSlow")?.value,
    rsiPeriod: $("rsiPeriod")?.value,
    rsiBuy: $("rsiBuy")?.value,
    rsiSell: $("rsiSell")?.value,
    positionQuote: $("positionQuote")?.value,
    cooldownSec: $("cooldownSec")?.value,
    
    // GRID
    gridLevels: $("gridLevels")?.value,
    gridBandPct: $("gridBandPct")?.value,
    gridOrderQuote: $("gridOrderQuote")?.value,
    gridRefreshSec: $("gridRefreshSec")?.value,

    // Risk
    maxDailyLoss: $("maxDailyLoss")?.value,
    maxOpenOrders: $("maxOpenOrders")?.value,
  };
  
  localStorage.setItem("botSettings", JSON.stringify(storage));
  
  // API Key'leri ayrı ayrı kaydet (daha güvenli)
  const apiKey = $("apiKey")?.value;
  const apiSecret = $("apiSecret")?.value;
  if (apiKey) localStorage.setItem("apiKey", apiKey);
  if (apiSecret) localStorage.setItem("apiSecret", apiSecret);
}

// localStorage'dan restore et
function loadFromStorage() {
  try {
    const saved = localStorage.getItem("botSettings");
    if (saved) {
      const storage = JSON.parse(saved);
      
      if ($("symbol") && storage.symbol) $("symbol").value = storage.symbol;
      if ($("interval") && storage.interval) $("interval").value = storage.interval;
      if ($("strategyMode") && storage.strategyMode) $("strategyMode").value = storage.strategyMode;
      if ($("tradeMode") && storage.tradeMode) $("tradeMode").value = storage.tradeMode;
      if ($("dataProvider") && storage.dataProvider) $("dataProvider").value = storage.dataProvider;
      if ($("liveConfirm")) $("liveConfirm").checked = storage.liveConfirm === true;
      if ($("futuresLeverage") && storage.futuresLeverage) $("futuresLeverage").value = storage.futuresLeverage;
      if ($("timeframe") && storage.timeframe) $("timeframe").value = storage.timeframe;
      if ($("autoSignalParams")) $("autoSignalParams").checked = storage.autoSignalParams !== false;
      if ($("signalSensitivity") && storage.signalSensitivity) $("signalSensitivity").value = storage.signalSensitivity;
      if ($("trendSepPct") && storage.trendSepPct) $("trendSepPct").value = storage.trendSepPct;
      if ($("rsiGap") && storage.rsiGap) $("rsiGap").value = storage.rsiGap;
      if ($("lookback") && storage.lookback) $("lookback").value = storage.lookback;
      
      // RSI/EMA
      if ($("emaFast") && storage.emaFast) $("emaFast").value = storage.emaFast;
      if ($("emaSlow") && storage.emaSlow) $("emaSlow").value = storage.emaSlow;
      if ($("rsiPeriod") && storage.rsiPeriod) $("rsiPeriod").value = storage.rsiPeriod;
      if ($("rsiBuy") && storage.rsiBuy) $("rsiBuy").value = storage.rsiBuy;
      if ($("rsiSell") && storage.rsiSell) $("rsiSell").value = storage.rsiSell;
      if ($("positionQuote") && storage.positionQuote) $("positionQuote").value = storage.positionQuote;
      if ($("cooldownSec") && storage.cooldownSec) $("cooldownSec").value = storage.cooldownSec;
      
      // GRID
      if ($("gridLevels") && storage.gridLevels) $("gridLevels").value = storage.gridLevels;
      if ($("gridBandPct") && storage.gridBandPct) $("gridBandPct").value = storage.gridBandPct;
      if ($("gridOrderQuote") && storage.gridOrderQuote) $("gridOrderQuote").value = storage.gridOrderQuote;
      if ($("gridRefreshSec") && storage.gridRefreshSec) $("gridRefreshSec").value = storage.gridRefreshSec;
      
      // Risk
      if ($("maxDailyLoss") && storage.maxDailyLoss) $("maxDailyLoss").value = storage.maxDailyLoss;
      if ($("maxOpenOrders") && storage.maxOpenOrders) $("maxOpenOrders").value = storage.maxOpenOrders;
    }
    
    // API Keys - ayrı ayrı tutuluyor
    const apiKey = localStorage.getItem("apiKey");
    const apiSecret = localStorage.getItem("apiSecret");
    if ($("apiKey") && apiKey) $("apiKey").value = apiKey;
    if ($("apiSecret") && apiSecret) $("apiSecret").value = apiSecret;
    
    // AI Config
    const aiConfigStr = localStorage.getItem("aiConfig");
    if (aiConfigStr) {
      const aiConfig = JSON.parse(aiConfigStr);
      if ($("aiProvider") && aiConfig.aiProvider) $("aiProvider").value = aiConfig.aiProvider;
      if ($("aiKey") && aiConfig.aiKey) $("aiKey").value = aiConfig.aiKey;
      if ($("aiModel") && aiConfig.aiModel) $("aiModel").value = aiConfig.aiModel;
      if ($("aiEnabled")) $("aiEnabled").checked = aiConfig.aiEnabled === true;
      if ($("aiAutoApply")) $("aiAutoApply").checked = aiConfig.aiAutoApply === true;
      if ($("aiWebEnabled")) $("aiWebEnabled").checked = aiConfig.aiWebEnabled === true;
      if ($("aiWebProvider") && aiConfig.aiWebProvider) $("aiWebProvider").value = aiConfig.aiWebProvider;
      if ($("aiWebKey") && aiConfig.aiWebKey) $("aiWebKey").value = aiConfig.aiWebKey;
      if ($("aiWebCseId") && aiConfig.aiWebCseId) $("aiWebCseId").value = aiConfig.aiWebCseId;
      if ($("aiMemoryEnabled")) $("aiMemoryEnabled").checked = aiConfig.aiMemoryEnabled === true;
      if ($("aiPromptUrl") && aiConfig.aiPromptUrl) $("aiPromptUrl").value = aiConfig.aiPromptUrl;
      const status = $("aiPromptStatus");
      if (status && aiConfig.aiPromptUrl) {
        status.textContent = "URL hazır - Güncelle'ye basın";
      }
    }

    const integrationsStr = localStorage.getItem("integrationsConfig");
    if (integrationsStr) {
      const cfg = JSON.parse(integrationsStr);
      if ($("notifyEnabled")) $("notifyEnabled").checked = cfg.notifyEnabled === true;
      if ($("notifyOnOrder")) $("notifyOnOrder").checked = cfg.notifyOnOrder !== false;
      if ($("notifyOnError")) $("notifyOnError").checked = cfg.notifyOnError !== false;
      if ($("notifyOnWarn")) $("notifyOnWarn").checked = cfg.notifyOnWarn === true;
      if ($("tgToken") && cfg.tgToken) $("tgToken").value = cfg.tgToken;
      if ($("tgChatId") && cfg.tgChatId) $("tgChatId").value = cfg.tgChatId;
      if ($("discordWebhook") && cfg.discordWebhook) $("discordWebhook").value = cfg.discordWebhook;
      if ($("slackWebhook") && cfg.slackWebhook) $("slackWebhook").value = cfg.slackWebhook;
      if ($("twilioSid") && cfg.twilioSid) $("twilioSid").value = cfg.twilioSid;
      if ($("twilioToken") && cfg.twilioToken) $("twilioToken").value = cfg.twilioToken;
      if ($("twilioFrom") && cfg.twilioFrom) $("twilioFrom").value = cfg.twilioFrom;
      if ($("twilioTo") && cfg.twilioTo) $("twilioTo").value = cfg.twilioTo;
      ipcRenderer.invoke("bot:setIntegrations", cfg).catch((err) => {
        console.warn("Integrations apply failed:", err);
      });
    }
  } catch (err) {
    console.warn("Storage load failed:", err);
  }
}

  // Initialize handlers after DOM is ready
  window.addEventListener("load", () => {
  // Ayarları yükle
  loadFromStorage();
  
    setupEventHandlers();
    setupChartControls();
    populateAIProviders();
    populateSymbols();
    updateAutoSignalUI();
    scheduleCandleFetch();
    startMarketTimers();
  
  // Otomatik kaydet: Input değiştiğinde
  document.querySelectorAll("input, select").forEach(el => {
    el.addEventListener("change", saveToStorage);
    el.addEventListener("input", saveToStorage);
  });

  const tradeMode = $("tradeMode");
  if (tradeMode) {
    tradeMode.addEventListener("change", updateSymbolList);
  }
  
  // 3 saniyede bir emirler ve olayları güncelle
  setInterval(() => {
    if (cachedOrders.length > 0) {
      renderOrders(cachedOrders);
    }
    if (cachedPositions.length > 0) {
      renderPositions(cachedPositions);
    }
  }, 3000);
});

// IPC event listener
ipcRenderer.on("bot:event", (_, e) => {
  if (!e) return;

  if (e.type === "STATE") {
    const botState = $("botState");
    const connState = $("connState");
    const modeState = $("modeState");

    if (botState) botState.textContent = formatBotStateLabel(e.data.running ?? "STOPPED");
    if (connState) connState.textContent = formatConnStateLabel(e.data.conn ?? "DISCONNECTED");
    if (modeState) modeState.textContent = formatTradeModeLabel(e.data.tradeMode ?? "PAPER");

    const runningText = String(e.data.running ?? "");
    const runningUpper = runningText.toUpperCase();
    const isRunning = runningUpper.includes("ÇALIŞIYOR") || runningUpper.includes("RUNNING");
    setChipVariant(botState, isRunning ? "chip-ok" : "chip-bad");
    setDot(isRunning);

    const connText = String(e.data.conn ?? "");
    const connUpper = connText.toUpperCase();
    let connVariant = "chip-bad";
    if (connUpper.includes("BAĞLANIYOR") || connUpper.includes("CONNECTING")) {
      connVariant = "chip-warn";
    } else if (
      connUpper.includes("BINANCE OK") ||
      connUpper.includes("CONNECTED") ||
      (connUpper.includes("BAĞLI") && !connUpper.includes("DEĞİL"))
    ) {
      connVariant = "chip-ok";
    }
    setChipVariant(connState, connVariant);

    // Update AI status
    updateAIStatus(e.data.aiRunning);

    const insConn = $("insConn");
    const insState = $("insState");
    if (insConn) insConn.textContent = formatConnStateLabel(e.data.conn ?? "--");
    if (insState) insState.textContent = formatBotStateLabel(e.data.running ?? "--");
  }

  if (e.type === "LOG") addLog(e.data);

  if (e.type === "ORDERS") {
    cachedOrders = e.data || [];
    renderOrders(cachedOrders);
    const historyPanel = $("historyFloat");
    if (historyPanel && !historyPanel.classList.contains("hidden")) {
      renderHistory(cachedOrders);
    }
  }

  if (e.type === "KPI") {
    const kpiBalance = $("kpiBalance");
    const kpiPnl = $("kpiPnl");
    const kpiTrades = $("kpiTrades");
    const kpiLatency = $("kpiLatency");
    const kpiPrice = $("kpiPrice");

    if (kpiBalance) kpiBalance.textContent = e.data.balance ?? "--";
    if (kpiPnl) kpiPnl.textContent = e.data.pnl ?? "--";
    if (kpiTrades) kpiTrades.textContent = String(e.data.trades ?? "0");
    if (kpiLatency) kpiLatency.textContent = e.data.latency ?? "--";
    if (kpiPrice) kpiPrice.textContent = e.data.price ?? "--";

    // Aktif pozisyonları güncelle
    if (e.data.positions && Array.isArray(e.data.positions)) {
      cachedPositions = e.data.positions;
      renderPositions(cachedPositions);
    }

    const insLastPrice = $("insLastPrice");
    const insLatency = $("insLatency");
    if (insLastPrice) insLastPrice.textContent = e.data.price ?? "--";
    if (insLatency) insLatency.textContent = e.data.latency ?? "--";

    const insWhy = $("insWhy");
    if (insWhy && (!insWhy.textContent || insWhy.textContent === "--")) {
      insWhy.textContent = "Motor çalışıyor. Strateji kararları burada görünür.";
    }
  }

  if (e.type === "CANDLES") {
    setCandleData(e.data);
  }

  if (e.type === "INSPECTOR") {
    const insWhy = $("insWhy");
    if (insWhy && e.data.why) {
      insWhy.textContent = e.data.why;
    }
  }
});








