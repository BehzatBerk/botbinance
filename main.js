const electron = require("electron");
let { app, BrowserWindow, ipcMain } = electron;
try {
  const electronMain = require("electron/main");
  app = app || electronMain.app;
  BrowserWindow = BrowserWindow || electronMain.BrowserWindow;
  ipcMain = ipcMain || electronMain.ipcMain;
} catch (err) {
  // Ignore when electron/main is unavailable.
}
if (!app || !BrowserWindow || !ipcMain) {
  throw new Error("Electron main APIs are not available.");
}
require("dotenv").config();

const readEnv = (name) => {
  const value = process.env[name];
  if (value == null) return null;
  const trimmed = String(value).trim();
  return trimmed ? trimmed : null;
};

let win;
let assetsWin = null;
let engine = null;
let symbolCache = { spot: [], futures: [], ts: 0 };
let assetCache = { spotSymbols: [], futuresSymbols: [], spotUsdt: [], futuresUsdt: [], coins: [], ts: 0 };
const SYMBOL_CACHE_MS = 10 * 60 * 1000;

/* -------------------- Multi-AI Provider Konfigürasyonu -------------------- 
   
   YENİ PROVIDER EKLEME:
   1. AI_PROVIDERS objesine yeni entry ekle (key: "providername")
   2. format değeri: "openai", "anthropic" veya "cohere" olmalı
   3. modelDefault: sağlayıcının default model adı
   4. endpoint: API endpoint URL'si
   5. authHeader: API key'in header'ında nereye gideceği
   6. authPrefix: "Bearer" vs. (yoksa "" bırak)
   7. extraHeaders: Ek header'lar (Anthropic gibi)
   
   Örnek:
   "newave": {
     name: "New Wave AI",
     endpoint: "https://api.newwave.ai/v1/chat/completions",
     authHeader: "Authorization",
     authPrefix: "Bearer",
     modelDefault: "newave-model-1",
     format: "openai",
     contentType: "application/json"
   }
   
   Format tanımları:
   - "openai": messages array, choices[0].message.content döner
   - "anthropic": system string, content[0].text döner
   - "cohere": system_prompt, message.content[0].text döner
   
   -------------------- */
const AI_PROVIDERS = {
  "groq": {
    name: "Groq",
    endpoint: "https://api.groq.com/openai/v1/chat/completions",
    authHeader: "Authorization",
    authPrefix: "Bearer",
    modelDefault: "llama-3.3-70b-versatile",
    format: "openai",  // openai, anthropic, cohere
    contentType: "application/json"
  },
  "openai": {
    name: "OpenAI",
    endpoint: "https://api.openai.com/v1/chat/completions",
    authHeader: "Authorization",
    authPrefix: "Bearer",
    modelDefault: "gpt-4o-mini",
    format: "openai",
    contentType: "application/json"
  },
  "anthropic": {
    name: "Anthropic (Claude)",
    endpoint: "https://api.anthropic.com/v1/messages",
    authHeader: "x-api-key",
    authPrefix: "",
    modelDefault: "claude-3-5-sonnet-20241022",
    format: "anthropic",
    contentType: "application/json",
    extraHeaders: { "anthropic-version": "2023-06-01" }
  },
  "gemini": {
    name: "Google Gemini",
    endpoint: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
    authHeader: "x-goog-api-key",
    authPrefix: "",
    modelDefault: "gemini-2.0-flash",
    format: "openai",
    contentType: "application/json"
  },
  "mistral": {
    name: "Mistral AI",
    endpoint: "https://api.mistral.ai/v1/chat/completions",
    authHeader: "Authorization",
    authPrefix: "Bearer",
    modelDefault: "mistral-7b-instruct",
    format: "openai",
    contentType: "application/json"
  },
  "perplexity": {
    name: "Perplexity",
    endpoint: "https://api.perplexity.ai/chat/completions",
    authHeader: "Authorization",
    authPrefix: "Bearer",
    modelDefault: "sonar-pro",
    format: "openai",
    contentType: "application/json"
  },
  "deepseek": {
    name: "DeepSeek",
    endpoint: "https://api.deepseek.com/chat/completions",
    authHeader: "Authorization",
    authPrefix: "Bearer",
    modelDefault: "deepseek-chat",
    format: "openai",
    contentType: "application/json"
  },
  "together": {
    name: "Together AI",
    endpoint: "https://api.together.xyz/v1/chat/completions",
    authHeader: "Authorization",
    authPrefix: "Bearer",
    modelDefault: "meta-llama/Llama-3-70b-chat-hf",
    format: "openai",
    contentType: "application/json"
  },
  "cohere": {
    name: "Cohere",
    endpoint: "https://api.cohere.ai/v1/chat",
    authHeader: "Authorization",
    authPrefix: "Bearer",
    modelDefault: "command-r-plus",
    format: "cohere",
    contentType: "application/json"
  },
  "xai": {
    name: "xAI (Grok)",
    endpoint: "https://api.x.ai/v1/chat/completions",
    authHeader: "Authorization",
    authPrefix: "Bearer",
    modelDefault: "grok-2-1212",
    format: "openai",
    contentType: "application/json"
  }
};

const WEB_PROVIDERS = {
  tavily: {
    name: "Tavily",
    buildRequest: (query, apiKey, maxResults) => ({
      url: "https://api.tavily.com/search",
      options: {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          api_key: apiKey,
          query,
          search_depth: "basic",
          max_results: maxResults,
          include_answer: false,
          include_raw_content: false
        })
      }
    }),
    parse: (data) => (data?.results || []).map((r) => ({
      title: r?.title,
      url: r?.url,
      snippet: r?.content
    }))
  },
  brave: {
    name: "Brave Search",
    buildRequest: (query, apiKey, maxResults) => ({
      url: `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${maxResults}&search_lang=tr`,
      options: {
        method: "GET",
        headers: {
          "Accept": "application/json",
          "X-Subscription-Token": apiKey
        }
      }
    }),
    parse: (data) => (data?.web?.results || []).map((r) => ({
      title: r?.title,
      url: r?.url,
      snippet: r?.description
    }))
  },
  serpapi: {
    name: "SerpAPI",
    buildRequest: (query, apiKey, maxResults) => ({
      url: `https://serpapi.com/search.json?engine=google&q=${encodeURIComponent(query)}&num=${maxResults}&api_key=${encodeURIComponent(apiKey)}`,
      options: { method: "GET" }
    }),
    parse: (data) => (data?.organic_results || []).map((r) => ({
      title: r?.title,
      url: r?.link,
      snippet: r?.snippet
    }))
  },
  bing: {
    name: "Bing Web Search",
    buildRequest: (query, apiKey, maxResults) => ({
      url: `https://api.bing.microsoft.com/v7.0/search?q=${encodeURIComponent(query)}&count=${maxResults}&mkt=tr-TR`,
      options: {
        method: "GET",
        headers: { "Ocp-Apim-Subscription-Key": apiKey }
      }
    }),
    parse: (data) => (data?.webPages?.value || []).map((r) => ({
      title: r?.name,
      url: r?.url,
      snippet: r?.snippet
    }))
  },
  google_cse: {
    name: "Google CSE",
    buildRequest: (query, apiKey, maxResults, extra) => {
      const cseId = extra?.cseId;
      return {
        url: `https://www.googleapis.com/customsearch/v1?key=${encodeURIComponent(apiKey)}&cx=${encodeURIComponent(cseId || "")}&q=${encodeURIComponent(query)}&num=${maxResults}`,
        options: { method: "GET" }
      };
    },
    parse: (data) => (data?.items || []).map((r) => ({
      title: r?.title,
      url: r?.link,
      snippet: r?.snippet
    }))
  }
};

const WEB_MAX_RESULTS = 5;
const WEB_CONTEXT_MAX_CHARS = 1600;

function normalizeSpace(text) {
  return String(text || "").replace(/\s+/g, " ").trim();
}

function clipText(text, maxChars) {
  const t = String(text || "");
  if (!maxChars || t.length <= maxChars) return t;
  return t.slice(0, Math.max(0, maxChars - 3)) + "...";
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 10000) {
  if (typeof AbortController === "undefined") {
    return fetch(url, options);
  }
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), timeoutMs);
  const opts = { ...options, signal: controller.signal };
  try {
    return await fetch(url, opts);
  } finally {
    clearTimeout(id);
  }
}

async function fetchJsonFetch(url, options = {}) {
  const r = await fetchWithTimeout(url, options, 10000);
  if (!r.ok) {
    const t = await r.text().catch(() => "");
    throw new Error(`HTTP ${r.status} ${t.slice(0, 120)}`);
  }
  return r.json();
}

function isHttpUrl(value) {
  try {
    const u = new URL(String(value || ""));
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

async function fetchWebContext(providerKey, apiKey, query, extra = {}) {
  if (!apiKey || !query) return "";
  const provider = WEB_PROVIDERS[providerKey] || WEB_PROVIDERS.tavily;
  if (!provider) return "";

  const { url, options } = provider.buildRequest(query, apiKey, WEB_MAX_RESULTS, extra);
  let data;
  try {
    data = await fetchJsonFetch(url, options);
  } catch (err) {
    throw new Error(`Web ${provider.name} ${String(err?.message || err)}`);
  }
  const items = provider.parse(data) || [];
  if (!items.length) return "";

  const lines = [];
  for (const [i, item] of items.slice(0, WEB_MAX_RESULTS).entries()) {
    const title = clipText(normalizeSpace(item?.title), 120);
    const urlText = normalizeSpace(item?.url);
    const snippet = clipText(normalizeSpace(item?.snippet), 220);
    const parts = [`${i + 1})`, title || "(baslik yok)"];
    if (urlText) parts.push("-", urlText);
    if (snippet) parts.push("-", snippet);
    lines.push(parts.join(" "));
  }

  return clipText(lines.join("\n"), WEB_CONTEXT_MAX_CHARS);
}

function send(payload) {
  try {
    if (win && !win.isDestroyed() && win.webContents && !win.webContents.isDestroyed()) {
      win.webContents.send("bot:event", payload);
    }
  } catch (err) {
    // Ignore send errors when window is closed or reloading.
  }
}
const now = () => Date.now();

const log = (seviye, mesaj, ekstra = null) => {
  const payload = { ts: now(), level: seviye, msg: mesaj, extra: ekstra };
  if (engine && typeof engine.pushRecentLog === "function") engine.pushRecentLog(payload);
  if (engine && typeof engine.onLog === "function") engine.onLog(payload);
  send({ type: "LOG", data: payload });
};

/* -------------------- Yardımcılar: indikatörler -------------------- */
function ema(values, period) {
  if (!values || values.length < period) return null;
  const k = 2 / (period + 1);
  let e = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < values.length; i++) e = values[i] * k + e * (1 - k);
  return e;
}

function rsi(values, period = 14) {
  if (!values || values.length < period + 1) return null;
  let gains = 0, losses = 0;
  for (let i = 1; i <= period; i++) {
    const d = values[i] - values[i - 1];
    if (d >= 0) gains += d; else losses -= d;
  }
  gains /= period; losses /= period;
  let rs = losses === 0 ? 999999 : gains / losses;
  let r = 100 - 100 / (1 + rs);
  for (let i = period + 1; i < values.length; i++) {
    const d = values[i] - values[i - 1];
    const gain = d > 0 ? d : 0;
    const loss = d < 0 ? -d : 0;
    gains = (gains * (period - 1) + gain) / period;
    losses = (losses * (period - 1) + loss) / period;
    rs = losses === 0 ? 999999 : gains / losses;
    r = 100 - 100 / (1 + rs);
  }
  return r;
}

function clamp(n, a, b) { return Math.max(a, Math.min(b, n)); }
function fmt(n, d = 2) { return (Number(n) || 0).toFixed(d); }
const TIMEFRAME_MS = {
  "1m": 60_000,
  "5m": 300_000,
  "15m": 900_000,
  "1h": 3_600_000,
  "4h": 14_400_000,
  "1d": 86_400_000,
  "1w": 604_800_000
};
function calcClosesTtlMs(tf) {
  const ms = TIMEFRAME_MS[tf] || 60_000;
  return clamp(Math.floor(ms / 5), 10_000, 60_000);
}

function normalizeCandle(raw) {
  if (!raw) return null;
  let time, open, high, low, close, volume;
  if (Array.isArray(raw)) {
    time = raw[0];
    open = raw[1];
    high = raw[2];
    low = raw[3];
    close = raw[4];
    volume = raw[5];
  } else {
    time = raw.openTime ?? raw.time ?? raw.t ?? raw.startTime;
    open = raw.open ?? raw.o ?? raw.openPrice;
    high = raw.high ?? raw.h ?? raw.highPrice;
    low = raw.low ?? raw.l ?? raw.lowPrice;
    close = raw.close ?? raw.c ?? raw.closePrice;
    volume = raw.volume ?? raw.v ?? raw.quoteVolume;
  }
  time = Number(time);
  open = Number(open);
  high = Number(high);
  low = Number(low);
  close = Number(close);
  volume = Number(volume);
  if (!Number.isFinite(time) || !Number.isFinite(open) || !Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(close)) {
    return null;
  }
  if (!Number.isFinite(volume)) volume = 0;
  if (time < 1e12) time = time * 1000;
  return { time, open, high, low, close, volume };
}

function normalizeSensitivity(s) {
  const v = String(s || "").toLowerCase();
  if (v === "agresif" || v === "guvenli" || v === "dengeli") return v;
  return "dengeli";
}

function sensitivityFactor(s) {
  const v = normalizeSensitivity(s);
  if (v === "agresif") return 0.85;
  if (v === "guvenli") return 1.2;
  return 1;
}

function autoTrendSepPct(tf, sens = "dengeli") {
  const map = { "1m": 0.12, "5m": 0.15, "15m": 0.18, "1h": 0.22, "4h": 0.28 };
  const base = map[tf] ?? 0.15;
  return base * sensitivityFactor(sens);
}

function autoRsiGap(tf, sens = "dengeli") {
  const map = { "1m": 12, "5m": 15, "15m": 18, "1h": 20, "4h": 24 };
  const base = map[tf] ?? 15;
  return base * sensitivityFactor(sens);
}

const https = require("https");
function fetchJson(url) {
  return new Promise((resolve, reject) => {
    https.get(url, (res) => {
      let data = "";
      res.on("data", (chunk) => { data += chunk; });
      res.on("end", () => {
        try {
          resolve(JSON.parse(data));
        } catch (err) {
          reject(err);
        }
      });
    }).on("error", reject);
  });
}

function normalizeTradingSymbols(info) {
  return (info?.symbols || [])
    .filter((s) => s.status === "TRADING")
    .map((s) => s.symbol)
    .sort();
}

function collectCoins(set, info) {
  const list = info?.symbols || [];
  for (const s of list) {
    if (s?.baseAsset) set.add(s.baseAsset);
    if (s?.quoteAsset) set.add(s.quoteAsset);
  }
}

async function getAssetCatalog(force = false) {
  const nowTs = Date.now();
  if (!force && nowTs - assetCache.ts < SYMBOL_CACHE_MS &&
      assetCache.spotSymbols.length && assetCache.futuresSymbols.length && assetCache.coins.length) {
    return assetCache;
  }

  const [spotInfo, futuresInfo] = await Promise.all([
    fetchJsonFetch("https://api.binance.com/api/v3/exchangeInfo"),
    fetchJsonFetch("https://fapi.binance.com/fapi/v1/exchangeInfo")
  ]);

  const spotSymbols = normalizeTradingSymbols(spotInfo);
  const futuresSymbols = normalizeTradingSymbols(futuresInfo);
  const spotUsdt = spotSymbols.filter((s) => s.endsWith("USDT"));
  const futuresUsdt = futuresSymbols.filter((s) => s.endsWith("USDT"));

  const coinsSet = new Set();
  collectCoins(coinsSet, spotInfo);
  collectCoins(coinsSet, futuresInfo);
  const coins = Array.from(coinsSet).sort();

  assetCache = { spotSymbols, futuresSymbols, spotUsdt, futuresUsdt, coins, ts: nowTs };
  return assetCache;
}

async function getSymbolLists() {
  const data = await getAssetCatalog(false);
  symbolCache = { spot: data.spotSymbols, futures: data.futuresSymbols, ts: data.ts };
  return symbolCache;
}

async function fetchMarketCandles({ symbol, interval, limit, isFutures }) {
  const safeSymbol = String(symbol || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!safeSymbol) {
    throw new Error("Sembol bos");
  }
  const safeInterval = String(interval || "1m").trim() || "1m";
  const safeLimit = clamp(Number(limit || 200), 50, 1000);
  const base = isFutures ? "https://fapi.binance.com" : "https://api.binance.com";
  const path = isFutures ? "/fapi/v1/klines" : "/api/v3/klines";
  const url = `${base}${path}?symbol=${encodeURIComponent(safeSymbol)}&interval=${encodeURIComponent(safeInterval)}&limit=${safeLimit}`;
  const data = await fetchJsonFetch(url);
  const candles = (data || []).map(normalizeCandle).filter(Boolean);
  return { symbol: safeSymbol, interval: safeInterval, limit: safeLimit, candles };
}

async function fetchMarketStats({ symbol, isFutures }) {
  const safeSymbol = String(symbol || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!safeSymbol) {
    throw new Error("Sembol bos");
  }
  const base = isFutures ? "https://fapi.binance.com" : "https://api.binance.com";
  const path = isFutures ? "/fapi/v1/ticker/24hr" : "/api/v3/ticker/24hr";
  const url = `${base}${path}?symbol=${encodeURIComponent(safeSymbol)}`;
  const data = await fetchJsonFetch(url);
  return {
    symbol: safeSymbol,
    lastPrice: Number(data?.lastPrice),
    priceChange: Number(data?.priceChange),
    priceChangePercent: Number(data?.priceChangePercent),
    openPrice: Number(data?.openPrice),
    highPrice: Number(data?.highPrice),
    lowPrice: Number(data?.lowPrice),
    volume: Number(data?.volume),
    quoteVolume: Number(data?.quoteVolume)
  };
}

async function fetchOrderBook({ symbol, isFutures, limit = 20 }) {
  const safeSymbol = String(symbol || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!safeSymbol) {
    throw new Error("Sembol bos");
  }
  const safeLimit = clamp(Number(limit || 20), 5, 100);
  const base = isFutures ? "https://fapi.binance.com" : "https://api.binance.com";
  const path = isFutures ? "/fapi/v1/depth" : "/api/v3/depth";
  const url = `${base}${path}?symbol=${encodeURIComponent(safeSymbol)}&limit=${safeLimit}`;
  const data = await fetchJsonFetch(url);
  return {
    symbol: safeSymbol,
    bids: data?.bids || [],
    asks: data?.asks || []
  };
}

async function fetchRecentTrades({ symbol, isFutures, limit = 50 }) {
  const safeSymbol = String(symbol || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!safeSymbol) {
    throw new Error("Sembol bos");
  }
  const safeLimit = clamp(Number(limit || 50), 5, 200);
  const base = isFutures ? "https://fapi.binance.com" : "https://api.binance.com";
  const path = isFutures ? "/fapi/v1/trades" : "/api/v3/trades";
  const url = `${base}${path}?symbol=${encodeURIComponent(safeSymbol)}&limit=${safeLimit}`;
  const data = await fetchJsonFetch(url);
  return {
    symbol: safeSymbol,
    trades: Array.isArray(data) ? data : []
  };
}

async function fetchTicker24hList({ isFutures }) {
  const base = isFutures ? "https://fapi.binance.com" : "https://api.binance.com";
  const path = isFutures ? "/fapi/v1/ticker/24hr" : "/api/v3/ticker/24hr";
  const url = `${base}${path}`;
  const data = await fetchJsonFetch(url);
  const list = Array.isArray(data) ? data : [];
  const filtered = list.filter((item) => item && item.symbol);
  filtered.sort((a, b) => Number(b.quoteVolume || 0) - Number(a.quoteVolume || 0));
  return filtered.map((item) => ({
    symbol: item.symbol,
    lastPrice: item.lastPrice,
    priceChangePercent: item.priceChangePercent,
    quoteVolume: item.quoteVolume
  }));
}

/* -------------------- PAPER Hesap -------------------- */
class PaperAccount {
  constructor() {
    this.base = 0;      // örn: BTC
    this.quote = 1000;  // örn: USDT
    this.avgEntry = 0;

    this.realized = 0;
    this.unrealized = 0;
    this.equity = 1000;

    this.openOrders = []; // {id, side, price, qty, ts, status}
    this.nextId = 1;

    this.dayStartEquity = 1000;
    this.day = new Date().toDateString();
    this.dailyLoss = 0;
  }

  resetDayIfNeeded() {
    const d = new Date().toDateString();
    if (d !== this.day) {
      this.day = d;
      this.dayStartEquity = this.equity;
      this.dailyLoss = 0;
    }
  }

  updatePnL(lastPrice) {
    this.resetDayIfNeeded();
    const m2m = this.base * lastPrice;
    // Unrealized PnL'de satış fee'si çıkarılır (%0.1)
    const profitBeforeFee = (lastPrice - this.avgEntry) * this.base;
    const sellFee = m2m * 0.001;
    this.unrealized = profitBeforeFee - sellFee;
    // Equity'de de m2m'den fee çıkarılır
    this.equity = this.quote + m2m - sellFee;
    this.dailyLoss = Math.max(0, this.dayStartEquity - this.equity);
  }

  placeLimit(side, price, qty) {
    const id = `P${this.nextId++}`;
    const o = { id, side, price, qty, ts: now(), status: "AÇIK" };
    this.openOrders.push(o);
    return o;
  }

  cancelAll() {
    const canceled = [];
    for (const o of this.openOrders) {
      o.status = "İPTAL";
      canceled.push(o);
    }
    this.openOrders = [];
    return canceled;
  }

  tryFill(lastPrice, feeRate = 0.001) {
    const filled = [];
    const remaining = [];

    for (const o of this.openOrders) {
      let canFill = false;
      if (o.side === "AL" && lastPrice <= o.price) canFill = true;
      if (o.side === "SAT" && lastPrice >= o.price) canFill = true;

      if (!canFill) { remaining.push(o); continue; }

      if (o.side === "AL") {
        const cost = o.qty * o.price;
        const fee = cost * feeRate;
        if (this.quote >= cost + fee) {
          const newBase = this.base + o.qty;
          this.avgEntry = newBase > 0
            ? (this.avgEntry * this.base + o.price * o.qty) / newBase
            : 0;
          this.base = newBase;
          this.quote -= (cost + fee);
          o.status = "DOLDU";
          o.fillTs = now();
          o.fillPrice = o.price;
          filled.push(o);
        } else {
          o.status = "RED";
          o.fillTs = now();
          filled.push(o);
        }
      } else {
        if (this.base >= o.qty) {
          const proceeds = o.qty * o.price;
          const fee = proceeds * feeRate;
          const pnl = (o.price - this.avgEntry) * o.qty;
          this.realized += pnl;

          this.base -= o.qty;
          this.quote += (proceeds - fee);
          if (this.base === 0) this.avgEntry = 0;

          o.status = "DOLDU";
          o.fillTs = now();
          o.fillPrice = o.price;
          o.realized = pnl;
          filled.push(o);
        } else {
          o.status = "RED";
          o.fillTs = now();
          filled.push(o);
        }
      }
    }

    this.openOrders = remaining;
    return filled;
  }
}

/* -------------------- Futures Hesap -------------------- */
class FuturesAccount {
  constructor() {
    this.collateral = 1000;  // başlangıç teminat
    this.leverage = 1;       // 1x, 2x, 5x, 10x, 20x
    
    // Long pozisyon
    this.longQty = 0;
    this.longAvgEntry = 0;
    
    // Short pozisyon
    this.shortQty = 0;
    this.shortAvgEntry = 0;

    this.realized = 0;
    this.unrealized = 0;
    this.equity = 1000;

    this.openOrders = [];
    this.nextId = 1;

    this.dayStartEquity = 1000;
    this.day = new Date().toDateString();
    this.dailyLoss = 0;
  }

  resetDayIfNeeded() {
    const d = new Date().toDateString();
    if (d !== this.day) {
      this.day = d;
      this.dayStartEquity = this.equity;
      this.dailyLoss = 0;
    }
  }

  updatePnL(lastPrice) {
    this.resetDayIfNeeded();
    
    // Long PnL
    const longM2m = this.longQty * lastPrice;
    const longProfit = this.longQty > 0 
      ? (lastPrice - this.longAvgEntry) * this.longQty 
      : 0;
    
    // Short PnL
    const shortM2m = this.shortQty * lastPrice;
    const shortProfit = this.shortQty > 0 
      ? (this.shortAvgEntry - lastPrice) * this.shortQty 
      : 0;
    
    // Fee düşülmüş unrealized
    const totalProfit = longProfit + shortProfit;
    const feeDeduction = (longM2m + shortM2m) * 0.001;
    this.unrealized = totalProfit - feeDeduction;
    
    // Equity = collateral + unrealized profit
    this.equity = this.collateral + this.realized + this.unrealized;
    this.dailyLoss = Math.max(0, this.dayStartEquity - this.equity);
    
    // Liquidation kontrolü
    const requiredMargin = (longM2m + shortM2m) / this.leverage;
    const availableMargin = this.equity;
    if (availableMargin < requiredMargin * 0.05) {
      // Liquidation riski %95 (teminat %5'in altında)
      return { liquidated: true, msg: "LİKİDASYON RİSKİ!" };
    }
    
    return { liquidated: false };
  }

  placeLimit(side, price, qty, isLong = true) {
    const id = `F${this.nextId++}`;
    const o = { id, side, price, qty, isLong, ts: now(), status: "AÇIK" };
    this.openOrders.push(o);
    return o;
  }

  tryFill(lastPrice, feeRate = 0.001) {
    const filled = [];
    const remaining = [];

    for (const o of this.openOrders) {
      let canFill = false;
      
      // Long buy: fiyat <= limit fiyat
      if (o.side === "BUY" && o.isLong && lastPrice <= o.price) canFill = true;
      // Long sell (position kapatma): fiyat >= limit fiyat
      if (o.side === "SELL" && o.isLong && lastPrice >= o.price) canFill = true;
      // Short sell (position açma): fiyat >= limit fiyat
      if (o.side === "SELL" && !o.isLong && lastPrice >= o.price) canFill = true;
      // Short buy (position kapatma): fiyat <= limit fiyat
      if (o.side === "BUY" && !o.isLong && lastPrice <= o.price) canFill = true;

      if (!canFill) { remaining.push(o); continue; }

      const requiredMargin = (o.qty * o.price) / this.leverage;
      const fee = (o.qty * o.price) * feeRate;

      if (o.side === "BUY") {
        if (o.isLong) {
          // Long açma
          if (this.equity >= requiredMargin + fee) {
            const newQty = this.longQty + o.qty;
            this.longAvgEntry = newQty > 0
              ? (this.longAvgEntry * this.longQty + o.price * o.qty) / newQty
              : 0;
            this.longQty = newQty;
            this.collateral -= fee;
            o.status = "DOLDU";
            o.fillTs = now();
            o.fillPrice = o.price;
            filled.push(o);
          } else {
            o.status = "RED";
            o.fillTs = now();
            filled.push(o);
          }
        } else {
          // Short kapatma
          const closeQty = Math.min(o.qty, this.shortQty);
          if (closeQty > 0) {
            const pnl = (this.shortAvgEntry - o.price) * closeQty;
            this.realized += pnl;
            this.shortQty -= closeQty;
            if (this.shortQty === 0) this.shortAvgEntry = 0;
            this.collateral -= fee;
            o.status = "DOLDU";
            o.fillTs = now();
            o.fillPrice = o.price;
            o.realized = pnl;
            filled.push(o);
          } else {
            o.status = "RED";
            o.fillTs = now();
            filled.push(o);
          }
        }
      } else {
        if (o.isLong) {
          // Long kapatma
          const closeQty = Math.min(o.qty, this.longQty);
          if (closeQty > 0) {
            const pnl = (o.price - this.longAvgEntry) * closeQty;
            this.realized += pnl;
            this.longQty -= closeQty;
            if (this.longQty === 0) this.longAvgEntry = 0;
            this.collateral -= fee;
            o.status = "DOLDU";
            o.fillTs = now();
            o.fillPrice = o.price;
            o.realized = pnl;
            filled.push(o);
          } else {
            o.status = "RED";
            o.fillTs = now();
            filled.push(o);
          }
        } else {
          // Short açma
          if (this.equity >= requiredMargin + fee) {
            const newQty = this.shortQty + o.qty;
            this.shortAvgEntry = newQty > 0
              ? (this.shortAvgEntry * this.shortQty + o.price * o.qty) / newQty
              : 0;
            this.shortQty = newQty;
            this.collateral -= fee;
            o.status = "DOLDU";
            o.fillTs = now();
            o.fillPrice = o.price;
            filled.push(o);
          } else {
            o.status = "RED";
            o.fillTs = now();
            filled.push(o);
          }
        }
      }
    }

    this.openOrders = remaining;
    return filled;
  }
}

/* -------------------- Bot Motoru (AUTO + RSI/EMA + GRID + AI) -------------------- */
class BotEngine {
  constructor() {
    this.running = false;
    this.conn = "BAĞLI DEĞİL";

    this.client = null;
    this.symbol = "BTCUSDT";
    this.interval = 2000;

    this.islemModu = "PAPER";      // PAPER / PAPER_FUTURES / LIVE
    this.stratejiModu = "AUTO";    // AUTO / RSI_EMA / GRID
    this.timeframe = "1m";
    this.lookback = 200;

    // RSI/EMA
    this.emaFast = 50;
    this.emaSlow = 200;
    this.rsiPeriod = 14;
    this.rsiBuy = 30;
    this.rsiSell = 70;
    this.positionQuote = 100;
    this.cooldownSec = 20;

    // GRID
    this.gridLevels = 8;
    this.gridBandPct = 1.2;
    this.gridOrderQuote = 25;
    this.gridRefreshSec = 30;

    // Risk
    this.maxDailyLoss = 50;
    this.maxOpenOrders = 24;

    // runtime
    this.timer = null;
    this.lastLatencyMs = null;
    this.lastPrice = null;
    this.lastDecision = "—";
    this.lastWhy = "—";
    this.lastActionTs = 0;
    this.lastGridBuildTs = 0;

    this.ordersTable = [];
    this.tradesToday = 0;

    this.paper = new PaperAccount();
    this.futures = new FuturesAccount();

    this.apiKey = null;
    this.apiSecret = null;
    this.apiKey = readEnv("BINANCE_API_KEY") || readEnv("BINANCE_KEY");
    this.apiSecret = readEnv("BINANCE_API_SECRET") || readEnv("BINANCE_SECRET");

    // --- AI (Multi-Provider) ---
    this.aiProvider = "groq";  // aktif sağlayıcı
    this.aiKey = null;
    this.aiModel = null;
    this.aiEnabled = false;
    this.aiRunning = false;    // AI çalışıyor mu?
    this.aiAutoApply = false;  // sadece PAPER
    this.aiLastCallTs = 0;
    this.aiMinIntervalSec = 30;
    this.recentLogs = [];
    this.aiWebEnabled = false;
    this.aiWebProvider = "tavily";
    this.aiWebKey = null;
    this.aiWebCseId = null;
    this.aiMemoryEnabled = false;
    this.aiMemory = "";
    this.aiMemoryLastTs = 0;
    this.aiMemoryIntervalMs = 2 * 60 * 1000;
    this.aiPromptUrl = null;
    this.aiPromptRules = "";
    this.aiPromptUpdatedAt = null;
    this.startTs = 0;
    this.lastOrderTs = 0;
    this.noTradeFallbackSec = 60;
    this.dataProvider = "binance-api-node";
    this.ws = null;
    this.wsLastPrice = null;
    this.wsLastTs = 0;
    this.wsSymbol = null;
    this.ccxtClient = null;
    this.ccxtReady = false;
    this.closesCache = [];
    this.closesLastTs = 0;
    this.closesTtlMs = 15000;
    this.candlesCache = [];
    this.candlesLastTs = 0;
    this.candlesTtlMs = 15000;
    this.candlesLastSentTs = 0;
    this.candlesLastSentOpenTime = 0;
    this.trendSepPct = 0.15;
    this.rsiGap = 15;
    this.autoSignalParams = true;
    this.signalSensitivity = "dengeli";
    this.notifyConfig = {
      enabled: false,
      onOrder: true,
      onError: true,
      onWarn: false,
      telegram: { enabled: false, token: null, chatId: null },
      discord: { enabled: false, webhook: null },
      slack: { enabled: false, webhook: null },
      twilio: { enabled: false, accountSid: null, authToken: null, from: null, to: null }
    };
    this.notifyLastTs = 0;
    this.notifyMinIntervalMs = 8000;

    this.futuresLeverage = 1;
    this.lastPriceNum = null;
    this.liveFutures = {
      balance: null,
      equity: null,
      pnl: null,
      dailyLoss: null,
      positions: [],
      leverage: null
    };

    this.liveOrdersTable = [];
  }

  pushRecentLog(l) {
    this.recentLogs.push(l);
    if (this.recentLogs.length > 60) this.recentLogs.shift();
  }

  resetPaperSession() {
    const today = new Date().toDateString();
    if (this.islemModu === "PAPER") {
      const cleared = this.paper.openOrders.length;
      this.paper.openOrders = [];
      this.paper.day = today;
      this.paper.dayStartEquity = this.paper.equity;
      this.paper.dailyLoss = 0;
      if (cleared) {
        log("info", "Paper acik emirler sifirlandi", `${cleared} emir`);
      }
    } else if (this.islemModu === "PAPER_FUTURES") {
      const cleared = this.futures.openOrders.length;
      this.futures.openOrders = [];
      this.futures.day = today;
      this.futures.dayStartEquity = this.futures.equity;
      this.futures.dailyLoss = 0;
      if (cleared) {
        log("info", "Paper futures acik emirler sifirlandi", `${cleared} emir`);
      }
    }
  }

  applyDataProvider(provider) {
    const p = String(provider || "binance-api-node").toLowerCase();
    this.dataProvider = p;
    if (p === "binance-ws") {
      this.startPriceStream();
    } else {
      this.stopPriceStream();
    }
    if (p === "ccxt") {
      this.initCcxt();
    }
  }

  startPriceStream() {
    this.stopPriceStream();
    const WS = global.WebSocket || globalThis.WebSocket;
    if (!WS) {
      log("warn", "WebSocket bulunamadi", "binance-ws devre disi");
      return;
    }
    const symbolLower = this.symbol.toLowerCase();
    const wsUrl = this.isFuturesMode()
      ? `wss://fstream.binance.com/ws/${symbolLower}@trade`
      : `wss://stream.binance.com:9443/ws/${symbolLower}@trade`;

    const ws = new WS(wsUrl);
    this.ws = ws;
    this.wsSymbol = this.symbol;
    ws.onmessage = (ev) => {
      try {
        const data = JSON.parse(ev.data);
        const price = Number(data.p || data.c || data.price);
        if (Number.isFinite(price)) {
          this.wsLastPrice = price;
          this.wsLastTs = Date.now();
        }
      } catch {}
    };
    ws.onerror = () => {
      log("warn", "WS fiyat akisi hata", this.symbol);
    };
    ws.onclose = () => {
      if (this.running && this.dataProvider === "binance-ws") {
        setTimeout(() => this.startPriceStream(), 5000);
      }
    };
  }

  stopPriceStream() {
    if (this.ws) {
      try { this.ws.close(); } catch {}
    }
    this.ws = null;
  }

  getWsPrice() {
    if (!this.wsLastPrice) return null;
    if (Date.now() - this.wsLastTs > 5000) return null;
    return this.wsLastPrice;
  }

  initCcxt() {
    try {
      const ccxt = require("ccxt");
      const opts = { enableRateLimit: true };
      if (this.apiKey) opts.apiKey = this.apiKey;
      if (this.apiSecret) opts.secret = this.apiSecret;
      const ex = new ccxt.binance(opts);
      ex.options = ex.options || {};
      ex.options.defaultType = this.isFuturesMode() ? "future" : "spot";
      this.ccxtClient = ex;
      this.ccxtReady = false;
    } catch (err) {
      this.ccxtClient = null;
      this.ccxtReady = false;
      log("warn", "CCXT bulunamadi", "npm install ccxt");
    }
  }

  async fetchLastPriceRest() {
    const base = this.isFuturesMode() ? "https://fapi.binance.com" : "https://api.binance.com";
    const path = this.isFuturesMode() ? "/fapi/v1/ticker/price" : "/api/v3/ticker/price";
    const data = await fetchJsonFetch(`${base}${path}?symbol=${this.symbol}`);
    const price = Number(data?.price);
    return Number.isFinite(price) ? price : null;
  }

  async fetchClosesRest() {
    const base = this.isFuturesMode() ? "https://fapi.binance.com" : "https://api.binance.com";
    const path = this.isFuturesMode() ? "/fapi/v1/klines" : "/api/v3/klines";
    const limit = clamp(this.lookback, 50, 1000);
    const url = `${base}${path}?symbol=${this.symbol}&interval=${this.timeframe}&limit=${limit}`;
    const data = await fetchJsonFetch(url);
    return (data || []).map((c) => Number(c[4])).filter((n) => Number.isFinite(n));
  }

  async fetchLastPriceCcxt() {
    if (!this.ccxtClient) return null;
    try {
      if (!this.ccxtReady) {
        await this.ccxtClient.loadMarkets();
        this.ccxtReady = true;
      }
      const t = await this.ccxtClient.fetchTicker(this.symbol);
      const price = Number(t?.last ?? t?.close);
      return Number.isFinite(price) ? price : null;
    } catch (err) {
      log("warn", "CCXT fiyat alinamadi", String(err?.message || err));
      return null;
    }
  }

  async fetchClosesCcxt() {
    if (!this.ccxtClient) return [];
    try {
      if (!this.ccxtReady) {
        await this.ccxtClient.loadMarkets();
        this.ccxtReady = true;
      }
      const limit = clamp(this.lookback, 50, 1000);
      const candles = await this.ccxtClient.fetchOHLCV(this.symbol, this.timeframe, undefined, limit);
      return (candles || []).map((c) => Number(c[4])).filter((n) => Number.isFinite(n));
    } catch (err) {
      log("warn", "CCXT mum alinamadi", String(err?.message || err));
      return [];
    }
  }

  async fetchCandlesRest() {
    const base = this.isFuturesMode() ? "https://fapi.binance.com" : "https://api.binance.com";
    const path = this.isFuturesMode() ? "/fapi/v1/klines" : "/api/v3/klines";
    const limit = clamp(this.lookback, 50, 1000);
    const url = `${base}${path}?symbol=${this.symbol}&interval=${this.timeframe}&limit=${limit}`;
    const data = await fetchJsonFetch(url);
    return (data || []).map(normalizeCandle).filter(Boolean);
  }

  async fetchCandlesCcxt() {
    if (!this.ccxtClient) return [];
    try {
      if (!this.ccxtReady) {
        await this.ccxtClient.loadMarkets();
        this.ccxtReady = true;
      }
      const limit = clamp(this.lookback, 50, 1000);
      const candles = await this.ccxtClient.fetchOHLCV(this.symbol, this.timeframe, undefined, limit);
      return (candles || []).map(normalizeCandle).filter(Boolean);
    } catch (err) {
      log("warn", "CCXT mum alinamadi", String(err?.message || err));
      return [];
    }
  }

  maybeFallbackToGrid(last, reg) {
    if (this.islemModu !== "PAPER") return false;
    if (this.stratejiModu === "GRID") return false;
    if (!Number.isFinite(last)) return false;

    const nowTs = Date.now();
    const sinceStart = this.startTs ? nowTs - this.startTs : 0;
    const sinceOrder = this.lastOrderTs ? nowTs - this.lastOrderTs : sinceStart;

    if (sinceStart < this.noTradeFallbackSec * 1000) return false;
    if (sinceOrder < this.noTradeFallbackSec * 1000) return false;
    if (this.paper.openOrders.length > 0) return false;
    if (this.ordersTable.length > 0) return false;

    const built = this.buildGrid(last);
    this.lastWhy = `Aktivite yok: GRID baslatildi (${built.built} emir).`;
    log("info", "Aktivite fallback: GRID baslatildi", `emir=${built.built}`);
    this.inspectorPush({
      active: "GRID*",
      regime: reg?.regime,
      rsi: "--",
      sepPct: reg?.sepPct != null ? fmt(reg.sepPct, 3) : "--",
    });
    return true;
  }

  isLiveMode() {
    return this.islemModu === "LIVE_FUTURES";
  }

  isFuturesMode() {
    return this.islemModu === "PAPER_FUTURES" || this.islemModu === "LIVE_FUTURES";
  }

  getFuturesPositionState() {
    if (this.islemModu === "PAPER_FUTURES") {
      return {
        longQty: this.futures.longQty,
        shortQty: this.futures.shortQty,
        longEntry: this.futures.longAvgEntry,
        shortEntry: this.futures.shortAvgEntry
      };
    }
    const pos = this.liveFutures.positions || [];
    const longPos = pos.find(p => p.side === "LONG");
    const shortPos = pos.find(p => p.side === "SHORT");
    return {
      longQty: longPos ? Number(longPos.qty) : 0,
      shortQty: shortPos ? Number(shortPos.qty) : 0,
      longEntry: longPos ? Number(longPos.entry) : 0,
      shortEntry: shortPos ? Number(shortPos.entry) : 0
    };
  }

  setAI(cfg) {
    this.aiProvider = (cfg.aiProvider?.trim() || "groq").toLowerCase();
    this.aiKey = cfg.aiKey?.trim() || null;
    
    // Provider config'ine eriş
    const providerConfig = AI_PROVIDERS[this.aiProvider];
    if (!providerConfig) {
      throw new Error(`Bilinmeyen AI sağlayıcı: ${this.aiProvider}`);
    }
    
    // Eğer model boş ise, sağlayıcıya uygun default'u kullan
    if (cfg.aiModel?.trim()) {
      this.aiModel = cfg.aiModel.trim();
    } else {
      this.aiModel = providerConfig.modelDefault;
    }
    
    this.aiEnabled = !!cfg.aiEnabled;
    this.aiAutoApply = !!cfg.aiAutoApply;
    this.aiWebEnabled = !!cfg.aiWebEnabled;
    const webProvider = (cfg.aiWebProvider?.trim() || "tavily").toLowerCase();
    this.aiWebProvider = WEB_PROVIDERS[webProvider] ? webProvider : "tavily";
    this.aiWebKey = cfg.aiWebKey?.trim() || null;
    this.aiWebCseId = cfg.aiWebCseId?.trim() || null;
    this.aiMemoryEnabled = !!cfg.aiMemoryEnabled;
    if (!this.aiMemoryEnabled) this.aiMemory = "";
    if (typeof cfg.aiPromptUrl === "string") {
      const trimmed = cfg.aiPromptUrl.trim();
      this.aiPromptUrl = trimmed ? trimmed : null;
    }
  }

  buildLocalMemory() {
    const orders = this.ordersTable.slice(-40);
    let buy = 0;
    let sell = 0;
    let filled = 0;
    let canceled = 0;
    let rejected = 0;

    for (const o of orders) {
      const side = String(o?.side || "").toUpperCase();
      if (side.includes("AL") || side.includes("BUY")) buy++;
      if (side.includes("SAT") || side.includes("SELL")) sell++;

      const status = String(o?.status || "").toUpperCase();
      const statusNorm = status.replace(/[^A-Z0-9 ]/g, "");
      if (statusNorm.includes("DOLDU")) filled++;
      else if (statusNorm.includes("PTAL")) canceled++;
      else if (statusNorm.includes("RED")) rejected++;
    }

    const useFutures = this.isFuturesMode();
    const realized = useFutures ? this.futures.realized : this.paper.realized;
    const unrealized = useFutures ? this.futures.unrealized : this.paper.unrealized;
    const dailyLoss = useFutures ? this.futures.dailyLoss : this.paper.dailyLoss;
    const openOrders = useFutures ? this.futures.openOrders.length : this.paper.openOrders.length;

    const logSlice = this.recentLogs.slice(-6);
    const logSummary = logSlice
      .map((l) => `${l.level}:${normalizeSpace(l.msg)}`)
      .join(" | ");

    let summary = `Mod=${this.islemModu}, Strateji=${this.stratejiModu}, Emir(son ${orders.length}): ` +
      `AL ${buy}, SAT ${sell}, DOLDU ${filled}, IPTAL ${canceled}, RED ${rejected}. ` +
      `PnL realized ${fmt(realized, 2)}, unrealized ${fmt(unrealized, 2)}. ` +
      `Gunluk zarar ${fmt(dailyLoss, 2)} / limit ${fmt(this.maxDailyLoss, 2)}. ` +
      `Acik emir ${openOrders}. Son karar: ${this.lastDecision} (${normalizeSpace(this.lastWhy || "")}).`;

    if (logSummary) summary += ` Son loglar: ${logSummary}.`;
    return clipText(summary, 1200);
  }

  maybeUpdateLocalMemory(force = false) {
    if (!this.aiMemoryEnabled) return;
    const nowTs = Date.now();
    if (!force && nowTs - this.aiMemoryLastTs < this.aiMemoryIntervalMs) return;
    this.aiMemory = this.buildLocalMemory();
    this.aiMemoryLastTs = nowTs;
  }

  buildAiContext({ webContext } = {}) {
    const blocks = [];
    if (this.aiPromptRules) {
      blocks.push(`GUNCEL KURALLAR:\n${clipText(this.aiPromptRules, 2000)}`);
    }
    if (this.aiMemoryEnabled && this.aiMemory) {
      blocks.push(`YEREL OGRENME OZETI:\n${clipText(this.aiMemory, 1200)}`);
    }
    if (webContext) {
      blocks.push(`WEB KAYNAK OZETI (guvenilmez, kaynagi kontrol et):\n${webContext}`);
    }
    return blocks.join("\n\n");
  }

  async callAI(context) {
    if (!this.aiKey) return null;

    const providerConfig = AI_PROVIDERS[this.aiProvider];
    if (!providerConfig) {
      throw new Error(`Bilinmeyen AI sağlayıcı: ${this.aiProvider}`);
    }

    const systemPrompt = `Sen bir trading bot'un zekî yöneticisisin. EMIR GÖNDEREBİLİRSİN!
DİREKT AL/SAT kararları alacaksın. ÇIKTIYI SADECE JSON ver.

Şema:
{
 "orders": [
   {
     "action": "BUY|SELL|HOLD|CANCEL",
     "type": "MARKET|LIMIT",
     "quantity": 0.5,
     "price": 42500,
     "stopLoss": 41500,
     "takeProfit": 43500,
     "reason": "kısa gerekçe"
   }
 ],
 "suggest": { "rsiBuy": number?, "rsiSell": number?, "emaFast": number?, "emaSlow": number? },
 "confidence": 0.85,
 "why": "genel strateji açıklaması"
}

Emir Kuralları:
- SADECE PAPER modda gerçek emirler gönder, LIVE'da simulasyon yap
- BUY: Sadece pozisyon yoksa veya güçlendirmek istiyorsan
- SELL: Sadece pozisyon varsa ve kâr almak istiyorsan
- HOLD: Mevcut pozisyonu tut
- CANCEL: Açık emirleri iptal et
- Quantity: Toplam bakiyenin max %50'si
- stopLoss < price < takeProfit olmalı
- Günde max 5 emir, cooldown 30-60 saniye
- Risk: maxDailyLoss'u YÜKSELTME
- Confidence: 0.0-1.0 arasında (ne kadar emin olduğun)

Piyasa analiz et, fiyat akışını oku, risk yönet. Sen kontrol siyorsun!`;

    try {
      const headers = {
        "Content-Type": providerConfig.contentType
      };

      // Authorization header'ını ekle
      if (providerConfig.authPrefix) {
        headers[providerConfig.authHeader] = `${providerConfig.authPrefix} ${this.aiKey}`;
      } else {
        headers[providerConfig.authHeader] = this.aiKey;
      }

      // Ekstra header'ları ekle (Anthropic gibi)
      if (providerConfig.extraHeaders) {
        Object.assign(headers, providerConfig.extraHeaders);
      }

      this.maybeUpdateLocalMemory();
      const extraContext = this.buildAiContext();
      const systemPromptFinal = extraContext ? `${systemPrompt}\n\n${extraContext}` : systemPrompt;

      let body;

      // Provider format'ına göre request body'sini oluştur
      if (providerConfig.format === "openai") {
        body = JSON.stringify({
          model: this.aiModel,
          messages: [
            { role: "system", content: systemPromptFinal },
            { role: "user", content: JSON.stringify(context) }
          ],
          temperature: 0.7
        });
      } else if (providerConfig.format === "anthropic") {
        body = JSON.stringify({
          model: this.aiModel,
          max_tokens: 1024,
          system: systemPromptFinal,
          messages: [
            { role: "user", content: JSON.stringify(context) }
          ]
        });
      } else if (providerConfig.format === "cohere") {
        body = JSON.stringify({
          model: this.aiModel,
          system_prompt: systemPromptFinal,
          messages: [
            { role: "user", content: JSON.stringify(context) }
          ],
          temperature: 0.7
        });
      } else {
        throw new Error(`Desteklenmeyen format: ${providerConfig.format}`);
      }

      const r = await fetchWithTimeout(providerConfig.endpoint, {
        method: "POST",
        headers,
        body
      }, 20000);

      if (!r.ok) {
        const t = await r.text().catch(() => "{}");
        let errorMsg = "";

        if (r.status === 429) {
          errorMsg = `${providerConfig.name} QUOTA TÜKENMİŞ: Rate limitini aştınız.`;
        } else if (r.status === 401) {
          errorMsg = `${providerConfig.name} API Key YANLIŞ veya EXPİRED.`;
        } else if (r.status === 500 || r.status === 503) {
          errorMsg = `${providerConfig.name} sunucu hatası (${r.status}). Biraz sonra tekrar dene.`;
        } else {
          try {
            const err = JSON.parse(t);
            const msg = err.error?.message || err.message || t.slice(0, 100);
            errorMsg = `${providerConfig.name} hata (${r.status}): ${msg}`;
          } catch {
            errorMsg = `${providerConfig.name} hata (${r.status}): ${t.slice(0, 100)}`;
          }
        }
        
        throw new Error(errorMsg);
      }

      const data = await r.json();
      
      // Provider format'ına göre response'ı parse et
      let content = "";
      if (providerConfig.format === "anthropic") {
        content = data.content?.[0]?.text || "";
      } else if (providerConfig.format === "cohere") {
        content = data.message?.content?.[0]?.text || data.text || "";
      } else {
        // OpenAI format (Groq, Mistral, DeepSeek, vb.)
        content = data.choices?.[0]?.message?.content || "";
      }
      
      return content;
    } catch (e) {
      if (e.message?.includes("fetch")) {
        throw new Error(`${providerConfig.name} ağ bağlantısı hatası: ` + String(e.message || e));
      }
      throw e;
    }
  }

  async maybeAI(closes, last) {
    if (!this.aiEnabled) return;
    const providerConfig = AI_PROVIDERS[this.aiProvider];
    if (!this.aiKey) { log("warn", `AI aktif ama ${providerConfig?.name || this.aiProvider} API Key boş`); return; }

    const since = (Date.now() - this.aiLastCallTs) / 1000;
    if (since < this.aiMinIntervalSec) return;

    const context = {
      sembol: this.symbol,
      islemModu: this.islemModu,
      stratejiModu: this.stratejiModu,
      sonFiyat: last,
      kpi: {
        usdt: this.paper.quote,
        coin: this.paper.base,
        ortGiris: this.paper.avgEntry,
        equity: this.paper.equity,
        karzarar: (this.paper.realized + this.paper.unrealized),
        gunlukZarar: this.paper.dailyLoss,
        acikEmir: this.paper.openOrders.length
      },
      parametreler: {
        emaFast: this.emaFast, emaSlow: this.emaSlow,
        rsiBuy: this.rsiBuy, rsiSell: this.rsiSell,
        gridBandPct: this.gridBandPct, gridLevels: this.gridLevels,
        cooldownSec: this.cooldownSec, maxDailyLoss: this.maxDailyLoss
      },
      sonKarar: this.lastDecision,
      neden: this.lastWhy,
      loglar: this.recentLogs.slice(-30),
      kapanislar: closes.slice(-60)
    };

    this.aiLastCallTs = Date.now();

    let raw;
    try {
      raw = await this.callAI(context);
    } catch (e) {
      log("error", "AI çağrısı başarısız", String(e.message || e));
      return;
    }

    // JSON'ı response'ın içinden çıkar (Markdown block veya plain JSON)
    let jsonStr = (raw || "").trim();
    
    // Markdown code block içinde ise (```json ... ```)
    const jsonMatch = jsonStr.match(/```(?:json)?\s*([\s\S]*?)```/);
    if (jsonMatch) {
      jsonStr = jsonMatch[1].trim();
    }
    
    // { ile başlayan kısmı bul ve } ile bitir
    const braceIndex = jsonStr.indexOf('{');
    if (braceIndex !== -1) {
      jsonStr = jsonStr.substring(braceIndex);
      const lastBrace = jsonStr.lastIndexOf('}');
      if (lastBrace !== -1) {
        jsonStr = jsonStr.substring(0, lastBrace + 1);
      }
    }

    let j;
    try { j = JSON.parse(jsonStr); }
    catch {
      log("warn", "AI JSON parse edilemedi", raw.slice(0, 160));
      return;
    }

    const sug = j?.suggest || {};
    const orders = (j?.orders || []).filter(o => o && o.action);
    const why = j?.why || "AI önerisi";
    const conf = Number(j?.confidence || 0);

    this.lastWhy = `AI: ${why} (güven=${fmt(conf, 2)})`;
    this.inspectorPush({ active: "AI", regime: "—", rsi: "—", sepPct: "—" });

    if (this.islemModu !== "PAPER") {
      log("info", "AI önerisi (LIVE: uygulanmadı)", `Emirler: ${orders.length}`);
      return;
    }
    if (!this.aiAutoApply) {
      log("info", "AI önerisi (uygulama kapalı)", `Emirler: ${orders.length}`);
      return;
    }

    // === AI EMİRLERİNİ EXECUTE ET ===
    if (orders.length > 0) {
      const lastPrice = this.lastPrice ? parseFloat(this.lastPrice.split(' ')[1]) : null;
      
      for (const order of orders) {
        const result = await this.executeOrder(order, lastPrice);
        log("info", `AI Emir: ${order.action}`, `${result.msg} | Güven: ${fmt(conf, 2)}`);
      }
    }

    // === PARAMETRELERI OPTİMİZE ET ===
    const applyNum = (key, min, max) => {
      if (sug[key] == null) return;
      const v = clamp(Number(sug[key]), min, max);
      this[key] = v;
    };

    applyNum("rsiBuy", 10, 45);
    applyNum("rsiSell", 55, 90);
    applyNum("emaFast", 5, 120);
    applyNum("emaSlow", 20, 400);
    applyNum("gridBandPct", 0.3, 3.0);
    applyNum("gridLevels", 3, 20);
    applyNum("cooldownSec", 5, 180);

    // Risk artırma yok: maxDailyLoss sadece düşebilir
    if (sug.maxDailyLoss != null) {
      const v = clamp(Number(sug.maxDailyLoss), 5, this.maxDailyLoss);
      this.maxDailyLoss = v;
    }

    // Mantık kontrolleri
    if (this.emaSlow <= this.emaFast) this.emaSlow = this.emaFast + 10;
    if (this.rsiBuy >= this.rsiSell) this.rsiSell = this.rsiBuy + 20;

    if (Object.keys(sug).length > 0) {
      log("info", "AI parametreleri uygulandı", JSON.stringify({
        saglay: AI_PROVIDERS[this.aiProvider]?.name || this.aiProvider,
        emirler: orders.length,
        uygulanan: {
          rsiBuy: this.rsiBuy, rsiSell: this.rsiSell,
          emaFast: this.emaFast, emaSlow: this.emaSlow,
          gridBandPct: this.gridBandPct, gridLevels: this.gridLevels,
          cooldownSec: this.cooldownSec, maxDailyLoss: this.maxDailyLoss
        },
        guven: conf
      }));
    }
  }

  setConfig(cfg) {
    const fixes = [];
    this.symbol = (cfg.symbol || "BTCUSDT").toUpperCase();
    this.interval = clamp(Number(cfg.interval || 2000), 1000, 60000);

    const tradeMode = cfg.tradeMode || "PAPER";
    this.islemModu = tradeMode;
    const isLive = tradeMode === "LIVE_FUTURES";

    let strategyMode = cfg.strategyMode || "AUTO";
    if (strategyMode === "MANUAL" && !isLive) {
      strategyMode = "AUTO";
      fixes.push("Strateji: MANUAL -> AUTO (PAPER)");
    }
    this.stratejiModu = strategyMode;

    const providerRaw = String(cfg.dataProvider || "binance-api-node").toLowerCase();
    const provider = ["binance-api-node", "binance-rest", "binance-ws", "ccxt"].includes(providerRaw)
      ? providerRaw
      : "binance-api-node";
    if (providerRaw !== provider) {
      fixes.push("Veri saglayici duzeltildi");
    }
    this.applyDataProvider(provider);

    this.futuresLeverage = clamp(Number(cfg.futuresLeverage || 1), 1, 50);

    // Futures leverage
    if (this.isFuturesMode()) {
      this.futures.leverage = this.futuresLeverage;
    }

    this.timeframe = cfg.timeframe || "1m";
    this.autoSignalParams = cfg.autoSignalParams !== false;
    this.signalSensitivity = normalizeSensitivity(cfg.signalSensitivity);

    const trendRaw = Number(cfg.trendSepPct);
    const gapRaw = Number(cfg.rsiGap);
    const trendAuto = autoTrendSepPct(this.timeframe, this.signalSensitivity);
    const gapAuto = autoRsiGap(this.timeframe, this.signalSensitivity);

    if (this.autoSignalParams) {
      this.trendSepPct = clamp(trendAuto, 0.05, 2);
      this.rsiGap = clamp(gapAuto, 5, 40);
      fixes.push(`Trend/RSI otomatik: sep=${this.trendSepPct.toFixed(2)} gap=${Math.round(this.rsiGap)}`);
    } else {
      const useTrend = Number.isFinite(trendRaw) ? trendRaw : trendAuto;
      const useGap = Number.isFinite(gapRaw) ? gapRaw : gapAuto;
      this.trendSepPct = clamp(useTrend, 0.05, 2);
      this.rsiGap = clamp(useGap, 5, 40);
      if (!Number.isFinite(trendRaw) || !Number.isFinite(gapRaw)) {
        fixes.push(`Trend/RSI otomatik: sep=${this.trendSepPct.toFixed(2)} gap=${Math.round(this.rsiGap)}`);
      }
    }

    let emaFast = Number(cfg.emaFast || 50);
    let emaSlow = Number(cfg.emaSlow || 200);
    if (!Number.isFinite(emaFast)) emaFast = 50;
    if (!Number.isFinite(emaSlow)) emaSlow = 200;
    if (emaFast >= emaSlow) {
      const fast = Math.min(emaFast, emaSlow);
      const slow = Math.max(emaFast, emaSlow);
      emaFast = Math.max(5, fast);
      emaSlow = Math.max(emaFast + 5, slow);
      fixes.push("EMA oranlari duzeltildi");
    }
    this.emaFast = emaFast;
    this.emaSlow = emaSlow;

    this.rsiPeriod = clamp(Number(cfg.rsiPeriod || 14), 5, 50);
    let rsiBuy = Number(cfg.rsiBuy || 30);
    let rsiSell = Number(cfg.rsiSell || 70);
    rsiBuy = clamp(rsiBuy, 5, 50);
    rsiSell = clamp(rsiSell, 50, 95);
    if (rsiSell - rsiBuy < this.rsiGap) {
      rsiSell = clamp(rsiBuy + this.rsiGap, 50, 95);
      if (rsiSell <= rsiBuy) {
        rsiBuy = 30;
        rsiSell = 70;
      }
      fixes.push("RSI esikleri duzeltildi");
    }
    this.rsiBuy = rsiBuy;
    this.rsiSell = rsiSell;

    const minLookback = Math.max(50, this.emaSlow + 5, this.rsiPeriod + 5);
    this.lookback = clamp(Number(cfg.lookback || 200), minLookback, 1000);
    if (Number(cfg.lookback || 0) < minLookback) {
      fixes.push(`Lookback arttirildi (${minLookback})`);
    }

    this.positionQuote = Math.max(5, Number(cfg.positionQuote || 100));
    this.cooldownSec = clamp(Number(cfg.cooldownSec || 20), 3, 300);

    this.gridLevels = clamp(Number(cfg.gridLevels || 8), 2, 50);
    this.gridBandPct = clamp(Number(cfg.gridBandPct || 1.2), 0.5, 10);
    this.gridOrderQuote = Math.max(5, Number(cfg.gridOrderQuote || 25));
    this.gridRefreshSec = clamp(Number(cfg.gridRefreshSec || 30), 5, 600);

    this.maxDailyLoss = Math.max(5, Number(cfg.maxDailyLoss || 50));
    this.maxOpenOrders = clamp(Number(cfg.maxOpenOrders || 24), 2, 200);

    this.closesTtlMs = calcClosesTtlMs(this.timeframe);
    this.closesCache = [];
    this.closesLastTs = 0;
    this.candlesTtlMs = this.closesTtlMs;
    this.candlesCache = [];
    this.candlesLastTs = 0;
    this.candlesLastSentTs = 0;
    this.candlesLastSentOpenTime = 0;

    if (fixes.length) {
      log("info", "Ayarlar otomatik duzeltildi", fixes.join(" | "));
    }
  }

  setKeys(keys) {
    const nextKey = keys?.apiKey?.trim() || "";
    const nextSecret = keys?.apiSecret?.trim() || "";
    if (nextKey || nextSecret) {
      if (nextKey) this.apiKey = nextKey;
      if (nextSecret) this.apiSecret = nextSecret;
    }
    if (this.dataProvider === "ccxt") {
      this.initCcxt();
    }
  }

  setIntegrations(cfg) {
    const enabled = !!cfg.notifyEnabled;
    this.notifyConfig.enabled = enabled;
    this.notifyConfig.onOrder = cfg.notifyOnOrder !== false;
    this.notifyConfig.onError = cfg.notifyOnError !== false;
    this.notifyConfig.onWarn = cfg.notifyOnWarn === true;
    this.notifyConfig.telegram = {
      enabled: !!cfg.tgToken && !!cfg.tgChatId,
      token: cfg.tgToken?.trim() || null,
      chatId: cfg.tgChatId?.trim() || null
    };
    this.notifyConfig.discord = {
      enabled: !!cfg.discordWebhook,
      webhook: cfg.discordWebhook?.trim() || null
    };
    this.notifyConfig.slack = {
      enabled: !!cfg.slackWebhook,
      webhook: cfg.slackWebhook?.trim() || null
    };
    this.notifyConfig.twilio = {
      enabled: !!cfg.twilioSid && !!cfg.twilioToken && !!cfg.twilioFrom && !!cfg.twilioTo,
      accountSid: cfg.twilioSid?.trim() || null,
      authToken: cfg.twilioToken?.trim() || null,
      from: cfg.twilioFrom?.trim() || null,
      to: cfg.twilioTo?.trim() || null
    };
  }

  onLog(payload) {
    if (!this.notifyConfig.enabled) return;
    if (payload.level === "error" && this.notifyConfig.onError) {
      this.notify("HATA", `${payload.msg}${payload.extra ? " - " + payload.extra : ""}`);
    } else if (payload.level === "warn" && this.notifyConfig.onWarn) {
      this.notify("UYARI", `${payload.msg}${payload.extra ? " - " + payload.extra : ""}`);
    }
  }

  async notify(title, message) {
    if (!this.notifyConfig.enabled) return;
    const nowTs = Date.now();
    if (nowTs - this.notifyLastTs < this.notifyMinIntervalMs) return;
    this.notifyLastTs = nowTs;

    const text = clipText(`[${title}] ${message}`, 900);
    const tasks = [];

    const tg = this.notifyConfig.telegram;
    if (tg.enabled && tg.token && tg.chatId) {
      const url = `https://api.telegram.org/bot${tg.token}/sendMessage`;
      const body = JSON.stringify({ chat_id: tg.chatId, text });
      tasks.push(fetchWithTimeout(url, { method: "POST", headers: { "Content-Type": "application/json" }, body }, 8000));
    }

    const discord = this.notifyConfig.discord;
    if (discord.enabled && discord.webhook) {
      const body = JSON.stringify({ content: text });
      tasks.push(fetchWithTimeout(discord.webhook, { method: "POST", headers: { "Content-Type": "application/json" }, body }, 8000));
    }

    const slack = this.notifyConfig.slack;
    if (slack.enabled && slack.webhook) {
      const body = JSON.stringify({ text });
      tasks.push(fetchWithTimeout(slack.webhook, { method: "POST", headers: { "Content-Type": "application/json" }, body }, 8000));
    }

    const twilio = this.notifyConfig.twilio;
    if (twilio.enabled && twilio.accountSid && twilio.authToken) {
      const url = `https://api.twilio.com/2010-04-01/Accounts/${twilio.accountSid}/Messages.json`;
      const auth = Buffer.from(`${twilio.accountSid}:${twilio.authToken}`).toString("base64");
      const params = new URLSearchParams({
        From: twilio.from,
        To: twilio.to,
        Body: text
      });
      tasks.push(fetchWithTimeout(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "Authorization": `Basic ${auth}`
        },
        body: params.toString()
      }, 8000));
    }

    if (tasks.length) {
      Promise.allSettled(tasks).catch(() => {});
    }
  }

  statePush() {
    send({
      type: "STATE",
      data: {
        running: this.running ? "ÇALIŞIYOR" : "DURDU",
        conn: this.conn,
        symbol: this.symbol,
        tradeMode: this.islemModu,
        strategyMode: this.stratejiModu,
        aiRunning: this.aiRunning,
        aiEnabled: this.aiEnabled,
      },
    });
  }

  kpiPush() {
    let bakiye, pozisyon, karzarar, toplam, gunlukZarar;
    let positionsData = [];
    const last = Number.isFinite(this.lastPriceNum) ? this.lastPriceNum : Number(this.lastPrice);

    if (this.islemModu === "LIVE_FUTURES") {
      bakiye = `${fmt(this.liveFutures.balance, 2)} USDT (${this.liveFutures.leverage || this.futuresLeverage}x)`;
      const longPos = this.liveFutures.positions.find(p => p.side === "LONG");
      const shortPos = this.liveFutures.positions.find(p => p.side === "SHORT");
      const longText = longPos ? `Long ${fmt(longPos.qty, 6)} @ ${fmt(longPos.entry, 2)}` : "--";
      const shortText = shortPos ? `Short ${fmt(shortPos.qty, 6)} @ ${fmt(shortPos.entry, 2)}` : "--";
      pozisyon = `${longText} | ${shortText}`;
      karzarar = `${fmt(this.liveFutures.pnl, 2)} USDT`;
      toplam = `${fmt(this.liveFutures.equity, 2)} USDT`;
      gunlukZarar = "--";

      for (const p of this.liveFutures.positions) {
        const pnlPct = p.entry ? (p.pnl / (p.entry * p.qty)) * 100 : 0;
        positionsData.push({
          symbol: this.symbol,
          type: `${p.side} ${p.leverage || this.futuresLeverage}x`,
          qty: fmt(p.qty, 6),
          entry: fmt(p.entry, 2),
          current: Number.isFinite(last) ? fmt(last, 2) : "--",
          pnl: fmt(p.pnl, 2),
          pnlPct: fmt(pnlPct, 2),
          pnlColor: p.pnl >= 0 ? "text-emerald-400" : "text-red-400"
        });
      }
    } else if (this.islemModu === "PAPER_FUTURES") {
      // Futures hesap
      bakiye = `${fmt(this.futures.collateral, 2)} USDT (${this.futures.leverage}x)`;
      const longPos = this.futures.longQty > 0 
        ? `Long ${fmt(this.futures.longQty, 6)} @ ${fmt(this.futures.longAvgEntry, 2)}`
        : "—";
      const shortPos = this.futures.shortQty > 0 
        ? `Short ${fmt(this.futures.shortQty, 6)} @ ${fmt(this.futures.shortAvgEntry, 2)}`
        : "—";
      pozisyon = `${longPos} | ${shortPos}`;
      karzarar = `${fmt(this.futures.realized + this.futures.unrealized, 2)} USDT`;
      toplam = `${fmt(this.futures.equity, 2)} USDT`;
      gunlukZarar = `${fmt(this.futures.dailyLoss, 2)} USDT`;

      // Aktif Futures pozisyonlar
      if (this.futures.longQty > 0) {
        const longPnl = (last - this.futures.longAvgEntry) * this.futures.longQty;
        const longPnlPct = (last - this.futures.longAvgEntry) / this.futures.longAvgEntry * 100;
        positionsData.push({
          symbol: this.symbol,
          type: `LONG ${this.futures.leverage}x`,
          qty: fmt(this.futures.longQty, 6),
          entry: fmt(this.futures.longAvgEntry, 2),
          current: Number.isFinite(last) ? fmt(last, 2) : "--",
          pnl: fmt(longPnl, 2),
          pnlPct: fmt(longPnlPct, 2),
          pnlColor: longPnl >= 0 ? "text-emerald-400" : "text-red-400"
        });
      }

      if (this.futures.shortQty > 0) {
        const shortPnl = (this.futures.shortAvgEntry - last) * this.futures.shortQty;
        const shortPnlPct = (this.futures.shortAvgEntry - last) / this.futures.shortAvgEntry * 100;
        positionsData.push({
          symbol: this.symbol,
          type: `SHORT ${this.futures.leverage}x`,
          qty: fmt(this.futures.shortQty, 6),
          entry: fmt(this.futures.shortAvgEntry, 2),
          current: Number.isFinite(last) ? fmt(last, 2) : "--",
          pnl: fmt(shortPnl, 2),
          pnlPct: fmt(shortPnlPct, 2),
          pnlColor: shortPnl >= 0 ? "text-emerald-400" : "text-red-400"
        });
      }
    } else {
      // Spot hesap
      bakiye = `${fmt(this.paper.quote, 2)} USDT`;
      pozisyon = `${fmt(this.paper.base, 6)} (ort ${fmt(this.paper.avgEntry, 2)})`;
      karzarar = `${fmt(this.paper.realized + this.paper.unrealized, 2)} USDT`;
      toplam = `${fmt(this.paper.equity, 2)} USDT`;
      gunlukZarar = `${fmt(this.paper.dailyLoss, 2)} USDT`;

      // Aktif Spot pozisyon
      if (this.paper.base > 0) {
        const spotPnl = (last - this.paper.avgEntry) * this.paper.base;
        const spotPnlPct = (last - this.paper.avgEntry) / this.paper.avgEntry * 100;
        positionsData.push({
          symbol: this.symbol,
          type: "SPOT",
          qty: fmt(this.paper.base, 6),
          entry: fmt(this.paper.avgEntry, 2),
          current: Number.isFinite(last) ? fmt(last, 2) : "--",
          pnl: fmt(spotPnl, 2),
          pnlPct: fmt(spotPnlPct, 2),
          pnlColor: spotPnl >= 0 ? "text-emerald-400" : "text-red-400"
        });
      }
    }

    send({
      type: "KPI",
      data: {
        balance: bakiye,
        equity: toplam,
        pnl: karzarar,
        position: pozisyon,
        dailyLoss: gunlukZarar,
        trades: this.tradesToday,
        latency: this.lastLatencyMs != null ? `${this.lastLatencyMs}ms` : "—",
        price: this.lastPrice != null ? this.lastPrice : "—",
        positions: positionsData,
      },
    });
  }

  async maybeSendCandles() {
    const nowTs = Date.now();
    const minGap = Math.max(3000, Math.min(this.candlesTtlMs, 20000));
    if (nowTs - this.candlesLastSentTs < minGap) return;
    try {
      const candles = await this.getCandlesCached();
      if (!candles || !candles.length) return;
      const lastTime = candles[candles.length - 1]?.time || 0;
      if (lastTime === this.candlesLastSentOpenTime && (nowTs - this.candlesLastSentTs) < this.candlesTtlMs) {
        return;
      }
      this.candlesLastSentOpenTime = lastTime;
      this.candlesLastSentTs = nowTs;
      send({
        type: "CANDLES",
        data: {
          symbol: this.symbol,
          timeframe: this.timeframe,
          candles
        }
      });
    } catch (err) {
      log("warn", "Mum verisi alinamadi", String(err?.message || err));
    }
  }

  inspectorPush(extra = {}) {
    send({
      type: "INSPECTOR",
      data: {
        active: extra.active ?? "—",
        regime: extra.regime ?? "—",
        rsi: extra.rsi ?? "—",
        sepPct: extra.sepPct ?? "—",
        why: this.lastWhy ?? "—",
      },
    });
  }

  ordersPush() {
    send({ type: "ORDERS", data: this.ordersTable.slice(-300) });
  }

  addOrderRow(row) {
    this.lastOrderTs = Date.now();
    this.ordersTable.push(row);
    this.ordersPush();
    const status = String(row?.status || "").toUpperCase();
    if (this.notifyConfig.enabled && this.notifyConfig.onOrder &&
        (status.includes("DOLDU") || status.includes("CANLI"))) {
      const msg = `${row.side || ""} ${row.symbol || ""} ${row.qty || ""} @ ${row.price || ""} (${row.status || ""})`;
      this.notify("EMIR", msg);
    }
  }

  riskBlocked() {
    if (this.paper.dailyLoss >= this.maxDailyLoss) {
      return { blocked: true, reason: `Risk: Günlük zarar ${fmt(this.paper.dailyLoss)} >= limit ${fmt(this.maxDailyLoss)}` };
    }
    if (this.paper.openOrders.length > this.maxOpenOrders) {
      return { blocked: true, reason: `Risk: Açık emir ${this.paper.openOrders.length} > max ${this.maxOpenOrders}` };
    }
    return { blocked: false, reason: "" };
  }

  cooldownOk() {
    return (Date.now() - this.lastActionTs) / 1000 >= this.cooldownSec;
  }

  async connectBinance() {
    const Binance = require("binance-api-node").default;
    this.client = Binance({
      apiKey: this.apiKey || undefined,
      apiSecret: this.apiSecret || undefined,
    });

    if (this.isFuturesMode() && this.apiKey && this.apiSecret) {
      try {
        await this.client.futuresLeverage({
          symbol: this.symbol,
          leverage: this.futuresLeverage
        });
      } catch (err) {
        log("warn", "Futures kaldirac ayarlanamadi", String(err?.message || err));
      }
    }
  }

  async fetchLastPrice() {
    if (this.dataProvider === "binance-ws") {
      const wsPrice = this.getWsPrice();
      if (Number.isFinite(wsPrice)) return wsPrice;
      try {
        const p = await this.fetchLastPriceRest();
        if (Number.isFinite(p)) return p;
      } catch (err) {
        log("warn", "REST fiyat alinamadi", String(err?.message || err));
      }
    } else if (this.dataProvider === "binance-rest") {
      try {
        const p = await this.fetchLastPriceRest();
        if (Number.isFinite(p)) return p;
      } catch (err) {
        log("warn", "REST fiyat alinamadi", String(err?.message || err));
      }
    } else if (this.dataProvider === "ccxt") {
      const p = await this.fetchLastPriceCcxt();
      if (Number.isFinite(p)) return p;
    }

    if (this.isFuturesMode()) {
      const prices = await this.client.futuresPrices({ symbol: this.symbol });
      const p = prices[this.symbol];
      return p ? Number(p) : null;
    }
    const prices = await this.client.prices({ symbol: this.symbol });
    const p = prices[this.symbol];
    return p ? Number(p) : null;
  }

  async fetchCloses() {
    if (this.dataProvider === "binance-ws" || this.dataProvider === "binance-rest") {
      try {
        const closes = await this.fetchClosesRest();
        if (closes.length) return closes;
      } catch (err) {
        log("warn", "REST mum alinamadi", String(err?.message || err));
      }
    } else if (this.dataProvider === "ccxt") {
      const closes = await this.fetchClosesCcxt();
      if (closes.length) return closes;
    }

    const candles = this.isFuturesMode()
      ? await this.client.futuresCandles({
          symbol: this.symbol,
          interval: this.timeframe,
          limit: clamp(this.lookback, 50, 1000),
        })
      : await this.client.candles({
          symbol: this.symbol,
          interval: this.timeframe,
          limit: clamp(this.lookback, 50, 1000),
        });
    return candles.map(c => Number(c.close)).filter(n => Number.isFinite(n));
  }

  async fetchCandles() {
    if (this.dataProvider === "binance-ws" || this.dataProvider === "binance-rest") {
      try {
        const candles = await this.fetchCandlesRest();
        if (candles.length) return candles;
      } catch (err) {
        log("warn", "REST mum alinamadi", String(err?.message || err));
      }
    } else if (this.dataProvider === "ccxt") {
      const candles = await this.fetchCandlesCcxt();
      if (candles.length) return candles;
    }

    const candles = this.isFuturesMode()
      ? await this.client.futuresCandles({
          symbol: this.symbol,
          interval: this.timeframe,
          limit: clamp(this.lookback, 50, 1000),
        })
      : await this.client.candles({
          symbol: this.symbol,
          interval: this.timeframe,
          limit: clamp(this.lookback, 50, 1000),
        });
    return (candles || []).map(normalizeCandle).filter(Boolean);
  }

  async getClosesCached() {
    const nowTs = Date.now();
    if (this.closesCache.length && (nowTs - this.closesLastTs) < this.closesTtlMs) {
      return this.closesCache;
    }
    const closes = await this.fetchCloses();
    if (closes && closes.length) {
      this.closesCache = closes;
      this.closesLastTs = nowTs;
      return closes;
    }
    return this.closesCache;
  }

  async getCandlesCached() {
    const nowTs = Date.now();
    if (this.candlesCache.length && (nowTs - this.candlesLastTs) < this.candlesTtlMs) {
      return this.candlesCache;
    }
    const candles = await this.fetchCandles();
    if (candles && candles.length) {
      this.candlesCache = candles;
      this.candlesLastTs = nowTs;
      return candles;
    }
    return this.candlesCache;
  }

  async updateLiveFuturesState(last) {
    if (!this.isLiveMode()) return;

    const [balances, positions] = await Promise.all([
      this.client.futuresAccountBalance(),
      this.client.futuresPositionRisk({ symbol: this.symbol })
    ]);

    const usdt = (balances || []).find(b => b.asset === "USDT");
    const walletBalance = usdt ? Number(usdt.balance) : 0;
    const availableBalance = usdt ? Number(usdt.availableBalance) : 0;

    const posList = Array.isArray(positions) ? positions : [positions];
    const symbolPos = posList.filter(p => p && p.symbol === this.symbol);

    let unrealized = 0;
    const formatted = [];
    for (const p of symbolPos) {
      const amt = Number(p.positionAmt || 0);
      const entry = Number(p.entryPrice || 0);
      const u = Number(p.unRealizedProfit || 0);
      unrealized += u;
      if (!amt) continue;
      formatted.push({
        side: amt > 0 ? "LONG" : "SHORT",
        qty: Math.abs(amt),
        entry,
        pnl: u,
        leverage: Number(p.leverage || this.futuresLeverage)
      });
    }

    this.liveFutures = {
      balance: walletBalance,
      equity: walletBalance + unrealized,
      pnl: unrealized,
      dailyLoss: null,
      positions: formatted,
      leverage: formatted[0]?.leverage || this.futuresLeverage,
      available: availableBalance
    };
  }

  async updateLiveFuturesOrders() {
    if (!this.isLiveMode()) return;

    const [openOrders, trades] = await Promise.all([
      this.client.futuresOpenOrders({ symbol: this.symbol }),
      this.client.futuresUserTrades({ symbol: this.symbol, limit: 50 })
    ]);

    const rows = [];
    for (const o of openOrders || []) {
      rows.push({
        ts: o.updateTime || o.time || now(),
        symbol: o.symbol,
        side: o.side === "BUY" ? "AL" : "SAT",
        qty: fmt(o.origQty, 6),
        price: fmt(o.price || 0, 2),
        status: "ACIK",
        id: `LIVE-OPEN-${o.orderId}`
      });
    }

    const dayAgo = Date.now() - 24 * 60 * 60 * 1000;
    let tradeCount = 0;
    for (const t of trades || []) {
      if (t.time >= dayAgo) tradeCount++;
      rows.push({
        ts: t.time || now(),
        symbol: t.symbol,
        side: t.side === "BUY" ? "AL" : "SAT",
        qty: fmt(t.qty, 6),
        price: fmt(t.price, 2),
        status: "DOLDU",
        id: `LIVE-TRADE-${t.id}`
      });
    }

    rows.sort((a, b) => a.ts - b.ts);
    this.liveOrdersTable = rows;
    this.ordersTable = rows;
    this.tradesToday = tradeCount;
    this.ordersPush();
  }

  detectRegime(closes) {
    const eFast = ema(closes, this.emaFast);
    const eSlow = ema(closes, this.emaSlow);
    if (eFast == null || eSlow == null) return { regime: "BİLİNMİYOR", eFast, eSlow, sepPct: null };
    const sepPct = Math.abs((eFast - eSlow) / eSlow) * 100;
    const regime = sepPct >= this.trendSepPct ? "TREND" : "YATAY";
    return { regime, eFast, eSlow, sepPct };
  }

  decideAuto(closes) {
    const reg = this.detectRegime(closes);
    if (reg.regime === "TREND") return { active: "RSI_EMA", reg };
    if (reg.regime === "YATAY") return { active: "GRID", reg };
    return { active: "HOLD", reg };
  }

  strategyRsiEma(closes) {
    const eFast = ema(closes, this.emaFast);
    const eSlow = ema(closes, this.emaSlow);
    const r = rsi(closes, this.rsiPeriod);

    if (eFast == null || eSlow == null || r == null) {
      return { action: "BEKLE", why: "İndikatör ısınma (yeterli mum yok)", meta: { eFast, eSlow, rsi: r } };
    }

    const trendUp = eFast > eSlow;

    if (this.paper.base > 0) {
      if (r >= this.rsiSell) {
        return { action: "SAT", why: `Çıkış: RSI ${fmt(r,1)} >= ${this.rsiSell}`, meta: { eFast, eSlow, rsi: r } };
      }
      if (!trendUp) {
        return { action: "SAT", why: `Çıkış: EMA trend bozuldu (EMA${this.emaFast} <= EMA${this.emaSlow})`, meta: { eFast, eSlow, rsi: r } };
      }
      return { action: "BEKLE", why: `Tut: Trend yukarı, RSI ${fmt(r,1)} sat eşiğinin altında`, meta: { eFast, eSlow, rsi: r } };
    }

    if (trendUp && r <= this.rsiBuy) {
      return { action: "AL", why: `Giriş: Trend yukarı & RSI ${fmt(r,1)} <= ${this.rsiBuy}`, meta: { eFast, eSlow, rsi: r } };
    }

    if (!trendUp) return { action: "BEKLE", why: "Giriş yok: Trend aşağı/flat", meta: { eFast, eSlow, rsi: r } };
    return { action: "BEKLE", why: `Giriş yok: RSI ${fmt(r,1)} > ${this.rsiBuy}`, meta: { eFast, eSlow, rsi: r } };
  }

  strategyRsiEmaFutures(closes) {
    const eFast = ema(closes, this.emaFast);
    const eSlow = ema(closes, this.emaSlow);
    const r = rsi(closes, this.rsiPeriod);

    if (eFast == null || eSlow == null || r == null) {
      return { action: "BEKLE", why: "Indikator isinma (yeterli mum yok)", meta: { eFast, eSlow, rsi: r } };
    }

    const trendUp = eFast > eSlow;
    const pos = this.getFuturesPositionState();

    if (pos.longQty > 0) {
      if (r >= this.rsiSell || !trendUp) {
        return { action: "SAT", why: `LONG kapat: RSI ${fmt(r,1)} / trend degisti`, meta: { eFast, eSlow, rsi: r } };
      }
      return { action: "BEKLE", why: `LONG tut: Trend yukari, RSI ${fmt(r,1)}`, meta: { eFast, eSlow, rsi: r } };
    }

    if (pos.shortQty > 0) {
      if (r <= this.rsiBuy || trendUp) {
        return { action: "AL", why: `SHORT kapat: RSI ${fmt(r,1)} / trend degisti`, meta: { eFast, eSlow, rsi: r } };
      }
      return { action: "BEKLE", why: `SHORT tut: Trend asagi, RSI ${fmt(r,1)}`, meta: { eFast, eSlow, rsi: r } };
    }

    if (trendUp && r <= this.rsiBuy) {
      return { action: "AL", why: `LONG ac: RSI ${fmt(r,1)} <= ${this.rsiBuy}`, meta: { eFast, eSlow, rsi: r } };
    }
    if (!trendUp && r >= this.rsiSell) {
      return { action: "SAT", why: `SHORT ac: RSI ${fmt(r,1)} >= ${this.rsiSell}`, meta: { eFast, eSlow, rsi: r } };
    }
    return { action: "BEKLE", why: `Bekle: RSI ${fmt(r,1)} / Trend neutral`, meta: { eFast, eSlow, rsi: r } };
  }

  buildGrid(last) {
    const band = (this.gridBandPct / 100) * last;
    const low = last - band;
    const high = last + band;

    const levels = clamp(this.gridLevels, 2, 50);
    const step = (high - low) / (levels - 1);

    const canceled = this.paper.cancelAll();
    for (const c of canceled) {
      this.addOrderRow({
        ts: c.ts, symbol: this.symbol, side: c.side, qty: fmt(c.qty, 6),
        price: fmt(c.price, 2), status: c.status, id: c.id
      });
    }

    const orderQuote = Math.max(5, this.gridOrderQuote);
    let count = 0;

    for (let i = 0; i < levels; i++) {
      const price = low + step * i;
      const near = Math.abs(price - last) / last * 100 < 0.05;
      if (near) continue;

      if (price < last) {
        const qty = orderQuote / price;
        const o = this.paper.placeLimit("AL", price, qty);
        this.addOrderRow({ ts: o.ts, symbol: this.symbol, side: o.side, qty: fmt(o.qty, 6), price: fmt(o.price, 2), status: o.status, id: o.id });
        count++;
      } else if (price > last) {
        const baseAvail = this.paper.base;
        if (baseAvail > 0) {
          const per = baseAvail / Math.max(1, Math.floor(levels / 2));
          const qty = Math.max(0, per);
          if (qty > 0) {
            const o = this.paper.placeLimit("SAT", price, qty);
            this.addOrderRow({ ts: o.ts, symbol: this.symbol, side: o.side, qty: fmt(o.qty, 6), price: fmt(o.price, 2), status: o.status, id: o.id });
            count++;
          }
        }
      }

      if (count >= this.maxOpenOrders) break;
    }

    this.lastGridBuildTs = Date.now();
    return { low, high, built: count };
  }

  async executeOrder(order, last) {
    if (!order || !order.action) return { status: "HATA", msg: "Geçersiz emir" };

    const { blocked, reason } = this.riskBlocked();
    if (blocked) return { status: "ENGELLENDI", msg: reason };

    if (order.action === "HOLD") {
      return { status: "BEKLE", msg: "Pozisyon tutuluyor" };
    }

    if (order.action === "CANCEL") {
      const canceled = this.paper.cancelAll();
      log("info", "AI: Açık emirler iptal edildi", `${canceled.length} emir`);
      for (const c of canceled) {
        this.addOrderRow({
          ts: c.ts, symbol: this.symbol, side: c.side, qty: fmt(c.qty, 6),
          price: fmt(c.price, 2), status: "İPTAL", id: c.id
        });
      }
      return { status: "OK", msg: `${canceled.length} emir iptal` };
    }

    if (order.action === "BUY") {
      if (this.paper.base > 0 && !order.reason?.includes("güçlend")) {
        return { status: "HATA", msg: "Pozisyon varken yeni AL yapılamaz" };
      }
      
      const qty = order.quantity || (this.paper.quote / last) * 0.3;
      const buyPrice = order.type === "MARKET" ? last : (order.price || last);
      const cost = qty * buyPrice;
      
      if (this.paper.quote < cost * 1.001) {
        return { status: "HATA", msg: "Yetersiz USDT bakiye" };
      }

      const feeRate = 0.001;
      const fee = cost * feeRate;
      const newBase = this.paper.base + qty;
      this.paper.avgEntry = (this.paper.avgEntry * this.paper.base + buyPrice * qty) / newBase;
      this.paper.base = newBase;
      this.paper.quote -= (cost + fee);

      this.lastActionTs = Date.now();
      this.tradesToday++;

      this.addOrderRow({
        ts: now(), symbol: this.symbol, side: "AL", qty: fmt(qty, 6),
        price: fmt(buyPrice, 2), status: "DOLDU (AI)", id: `AI-BUY-${now()}`
      });

      log("fill", "AI AL EMİRİ", `${fmt(qty, 6)} @ ${fmt(buyPrice, 2)} (SL: ${fmt(order.stopLoss, 2)}, TP: ${fmt(order.takeProfit, 2)})`);
      return { status: "OK", msg: `${fmt(qty, 6)} AL yapıldı` };
    }

    if (order.action === "SELL") {
      if (this.paper.base <= 0) {
        return { status: "HATA", msg: "Pozisyon yokken SAT yapılamaz" };
      }

      const qty = Math.min(order.quantity || this.paper.base, this.paper.base);
      const sellPrice = order.type === "MARKET" ? last : (order.price || last);
      const proceeds = qty * sellPrice;
      const feeRate = 0.001;
      const fee = proceeds * feeRate;

      const pnl = (sellPrice - this.paper.avgEntry) * qty;
      this.paper.realized += pnl;

      this.paper.base -= qty;
      this.paper.quote += (proceeds - fee);
      if (this.paper.base === 0) this.paper.avgEntry = 0;

      this.lastActionTs = Date.now();
      this.tradesToday++;

      this.addOrderRow({
        ts: now(), symbol: this.symbol, side: "SAT", qty: fmt(qty, 6),
        price: fmt(sellPrice, 2), status: "DOLDU (AI)", id: `AI-SELL-${now()}`, pnl: pnl
      });

      log("fill", "AI SAT EMİRİ", `${fmt(qty, 6)} @ ${fmt(sellPrice, 2)} (K/Z: ${fmt(pnl, 2)} USDT)`);
      return { status: "OK", msg: `${fmt(qty, 6)} SAT yapıldı, K/Z: ${fmt(pnl, 2)}` };
    }

    return { status: "BILINMIYOR", msg: `Action tanınmadı: ${order.action}` };
  }

  async actPaperRsiEma(decision, last, reg) {
    const { blocked, reason } = this.riskBlocked();
    if (blocked) {
      this.lastWhy = reason;
      log("warn", "Risk nedeniyle işlem engellendi", reason);
      this.inspectorPush({ active: "RSI/EMA", regime: reg?.regime, rsi: "—", sepPct: reg?.sepPct != null ? fmt(reg.sepPct, 3) : "—" });
      return;
    }
    if (!this.cooldownOk()) {
      this.lastWhy = `Bekleme: Cooldown ${this.cooldownSec}s`;
      this.inspectorPush({ active: "RSI/EMA", regime: reg?.regime, rsi: "—", sepPct: reg?.sepPct != null ? fmt(reg.sepPct, 3) : "—" });
      return;
    }

    if (decision.action === "AL") {
      const quoteToSpend = Math.min(this.paper.quote, this.positionQuote);
      if (quoteToSpend < 5) {
        this.lastWhy = "AL yok: Yetersiz USDT bakiye";
        return;
      }
      const feeRate = 0.001;
      const fee = quoteToSpend * feeRate;
      const qty = (quoteToSpend - fee) / last;

      const newBase = this.paper.base + qty;
      this.paper.avgEntry = (this.paper.avgEntry * this.paper.base + last * qty) / newBase;
      this.paper.base = newBase;
      this.paper.quote -= quoteToSpend;

      this.lastActionTs = Date.now();
      this.tradesToday++;

      this.addOrderRow({ ts: now(), symbol: this.symbol, side: "AL", qty: fmt(qty, 6), price: fmt(last, 2), status: "DOLDU", id: `PMKT-${now()}` });
      log("fill", "PAPER AL gerçekleşti", `${fmt(qty, 6)} @ ${fmt(last, 2)}`);
      return;
    }

    if (decision.action === "SAT") {
      const qty = this.paper.base;
      if (qty <= 0) {
        this.lastWhy = "SAT yok: Pozisyon yok";
        return;
      }
      const feeRate = 0.001;
      const proceeds = qty * last;
      const fee = proceeds * feeRate;

      const pnl = (last - this.paper.avgEntry) * qty;
      this.paper.realized += pnl;

      this.paper.base = 0;
      this.paper.avgEntry = 0;
      this.paper.quote += (proceeds - fee);

      this.lastActionTs = Date.now();
      this.tradesToday++;

      this.addOrderRow({
        ts: now(),
        symbol: this.symbol,
        side: "SAT",
        qty: fmt(qty, 6),
        price: fmt(last, 2),
        status: "DOLDU",
        id: `PMKT-${now()}`,
        pnl: pnl
      });
      log("fill", "PAPER SAT gerçekleşti", `${fmt(qty, 6)} @ ${fmt(last, 2)} (K/Z ${fmt(pnl, 2)})`);
      return;
    }
  }

  async actPaperFuturesRsiEma(decision, last, reg) {
    if (!this.cooldownOk()) {
      this.lastWhy = `Bekleme: Cooldown ${this.cooldownSec}s`;
      return;
    }

    const pos = this.getFuturesPositionState();
    const quoteToUse = Math.max(5, this.positionQuote);
    const baseQty = quoteToUse / last;

    let order = null;
    if (decision.action === "AL") {
      if (pos.shortQty > 0) {
        const qty = Math.min(pos.shortQty, baseQty);
        order = this.futures.placeLimit("BUY", last, qty, false);
      } else {
        order = this.futures.placeLimit("BUY", last, baseQty, true);
      }
    } else if (decision.action === "SAT") {
      if (pos.longQty > 0) {
        const qty = Math.min(pos.longQty, baseQty);
        order = this.futures.placeLimit("SELL", last, qty, true);
      } else {
        order = this.futures.placeLimit("SELL", last, baseQty, false);
      }
    } else {
      return;
    }

    const filled = this.futures.tryFill(last, 0.0004);
    for (const f of filled) {
      this.tradesToday++;
      this.addOrderRow({
        ts: f.fillTs || now(),
        symbol: this.symbol,
        side: f.side === "BUY" ? "AL" : "SAT",
        qty: fmt(f.qty, 6),
        price: fmt(f.fillPrice ?? f.price, 2),
        status: f.status,
        id: f.id,
        pnl: f.realized
      });
    }

    this.lastActionTs = Date.now();
  }

  async actLiveFuturesRsiEma(decision, last, reg) {
    if (!this.cooldownOk()) {
      this.lastWhy = `Bekleme: Cooldown ${this.cooldownSec}s`;
      return;
    }

    const pos = this.getFuturesPositionState();
    const quoteToUse = Math.max(5, this.positionQuote);
    let qty = quoteToUse / last;
    let reduceOnly = false;
    let side = null;

    if (decision.action === "AL") {
      side = "BUY";
      if (pos.shortQty > 0) {
        qty = Math.min(pos.shortQty, qty);
        reduceOnly = true;
      }
    } else if (decision.action === "SAT") {
      side = "SELL";
      if (pos.longQty > 0) {
        qty = Math.min(pos.longQty, qty);
        reduceOnly = true;
      }
    } else {
      return;
    }

    if (!Number.isFinite(qty) || qty <= 0) {
      this.lastWhy = "Gecersiz emir miktari";
      return;
    }

    try {
      await this.client.futuresOrder({
        symbol: this.symbol,
        side,
        type: "MARKET",
        quantity: qty,
        reduceOnly
      });
    } catch (err) {
      log("error", "CANLI futures emir hatasi", String(err?.message || err));
      this.lastWhy = "CANLI futures emir hatasi";
      return;
    }

    this.lastActionTs = Date.now();
    this.tradesToday++;
    this.addOrderRow({
      ts: now(),
      symbol: this.symbol,
      side: side === "BUY" ? "AL" : "SAT",
      qty: fmt(qty, 6),
      price: fmt(last, 2),
      status: "CANLI",
      id: `LIVE-FUT-${now()}`
    });
  }

  async actPaperGrid(last, reg) {
    const { blocked, reason } = this.riskBlocked();
    if (blocked) {
      this.lastWhy = reason;
      log("warn", "Risk nedeniyle GRID engellendi", reason);
      return;
    }

    const filled = this.paper.tryFill(last, 0.001);
    for (const f of filled) {
      this.tradesToday++;
      this.addOrderRow({
        ts: f.fillTs || now(),
        symbol: this.symbol,
        side: f.side,
        qty: fmt(f.qty, 6),
        price: fmt(f.fillPrice ?? f.price, 2),
        status: f.status,
        id: f.id,
        pnl: f.realized
      });
      if (f.status === "DOLDU") log("fill", `GRID ${f.side} doldu`, `${fmt(f.qty, 6)} @ ${fmt(f.fillPrice ?? f.price, 2)}`);
      else log("warn", `GRID emir ${f.status}`, `${f.side} ${fmt(f.qty, 6)} @ ${fmt(f.price, 2)}`);
    }

    const due = (Date.now() - this.lastGridBuildTs) / 1000 >= this.gridRefreshSec;
    if (due || this.paper.openOrders.length === 0) {
      const built = this.buildGrid(last);
      this.lastWhy = `Yatay piyasa: GRID yenilendi (±${this.gridBandPct}%, seviye=${this.gridLevels}). Emir: ${built.built}`;
      log("info", "GRID yenilendi", `açıkEmir=${this.paper.openOrders.length}`);
      return;
    }

    this.lastWhy = `GRID çalışıyor: açıkEmir=${this.paper.openOrders.length}`;
  }

  async tick() {
    const start = Date.now();
    try {
      const last = await this.fetchLastPrice();
      if (!Number.isFinite(last)) throw new Error("Fiyat alınamadı");

      this.lastPriceNum = last;
      this.lastPrice = `${this.symbol} ${fmt(last, 2)}`;
      if (this.islemModu === "PAPER_FUTURES") {
        this.futures.updatePnL(last);
      } else if (this.islemModu === "PAPER") {
        this.paper.updatePnL(last);
      }

      const closes = await this.getClosesCached();

      // AI önerisi (30 sn’de bir)
      await this.maybeAI(closes, last);

      // AUTO rejim
      let active = this.stratejiModu;
      let reg = this.detectRegime(closes);
      if (this.stratejiModu === "AUTO") {
        const auto = this.decideAuto(closes);
        active = auto.active;
        reg = auto.reg;
      }

      if (this.isFuturesMode() && active === "GRID") {
        active = "RSI_EMA";
      }

      if (this.islemModu === "LIVE_FUTURES") {
        if (active === "GRID") {
          this.lastWhy = "CANLI Futures + GRID kapali (guvenlik).";
        } else if (active === "RSI_EMA") {
          const d = this.strategyRsiEmaFutures(closes);
          this.lastDecision = d.action;
          this.lastWhy = d.why;
          await this.actLiveFuturesRsiEma(d, last, reg);
        } else {
          this.lastDecision = "BEKLE";
          this.lastWhy = "AUTO: Rejim belirsiz -> islem yok";
        }

        await this.updateLiveFuturesState(last);
        await this.updateLiveFuturesOrders();
        this.inspectorPush({
          active: active === "RSI_EMA" ? "RSI/EMA" : active === "GRID" ? "GRID" : "BEKLE",
          regime: reg?.regime,
          rsi: "—",
          sepPct: reg?.sepPct != null ? fmt(reg.sepPct, 3) : "—",
        });
      } else {
        if (active === "RSI_EMA") {
          const d = this.isFuturesMode()
            ? this.strategyRsiEmaFutures(closes)
            : this.strategyRsiEma(closes);
          this.lastDecision = d.action;
          this.lastWhy = d.why;
          if (this.islemModu === "PAPER_FUTURES") {
            await this.actPaperFuturesRsiEma(d, last, reg);
          } else {
            await this.actPaperRsiEma(d, last, reg);
          }

          const rVal = d.meta?.rsi != null ? fmt(d.meta.rsi, 1) : "—";
          this.inspectorPush({
            active: "RSI/EMA",
            regime: reg?.regime,
            rsi: rVal,
            sepPct: reg?.sepPct != null ? fmt(reg.sepPct, 3) : "—",
          });
        } else if (active === "GRID") {
          if (this.islemModu === "PAPER") {
            await this.actPaperGrid(last, reg);
          } else {
            this.lastWhy = "GRID sadece PAPER Spot icin aktif.";
          }
          this.inspectorPush({
            active: "GRID",
            regime: reg?.regime,
            rsi: "—",
            sepPct: reg?.sepPct != null ? fmt(reg.sepPct, 3) : "—",
          });
        } else {
          this.lastDecision = "BEKLE";
          this.lastWhy = "AUTO: Rejim belirsiz → işlem yok";
          this.inspectorPush({ active: "BEKLE", regime: reg?.regime || "BİLİNMİYOR", rsi: "—", sepPct: "—" });
        }
      }

      this.maybeFallbackToGrid(last, reg);

      this.conn = "BINANCE OK";
      this.lastLatencyMs = Date.now() - start;
      this.statePush();
      this.kpiPush();
      await this.maybeSendCandles();
      this.maybeUpdateLocalMemory();
    } catch (err) {
      this.conn = "HATA";
      this.statePush();
      log("error", "Tick başarısız", String(err?.message || err));
    }
  }

  async start(cfg) {
    if (this.running) return;
    this.setConfig(cfg);

    if (this.isLiveMode()) {
      if (!cfg.liveConfirm) {
        throw new Error("Canli emir icin onay gerekli");
      }
      if (!this.apiKey || !this.apiSecret) {
        throw new Error("Canli emir icin API anahtarlari gerekli");
      }
    }

    this.ordersTable = [];
    this.liveOrdersTable = [];
    this.ordersPush();
    this.lastActionTs = 0;
    this.startTs = Date.now();
    this.lastOrderTs = 0;
    this.closesCache = [];
    this.closesLastTs = 0;
    this.candlesCache = [];
    this.candlesLastTs = 0;
    this.candlesLastSentTs = 0;
    this.candlesLastSentOpenTime = 0;
    if (!this.isLiveMode()) {
      this.resetPaperSession();
    }

    this.running = true;
    this.conn = "BAĞLANIYOR";
    this.stopPriceStream();
    this.statePush();

    log("info", "Motor başlatılıyor", `${this.symbol} • ${this.interval}ms • Strateji=${this.stratejiModu} • İşlem=${this.islemModu}`);

    await this.connectBinance();
    await this.tick();
    this.timer = setInterval(() => this.tick(), this.interval);

    log("info", "Motor çalışıyor");
  }

  stop() {
    if (!this.running) return;
    clearInterval(this.timer);
    this.timer = null;
    this.running = false;
    this.conn = "BAĞLI DEĞİL";
    this.statePush();
    log("warn", "Motor durduruldu");
  }
}

/* -------------------- Electron Penceresi (index.html UI) -------------------- */
function createWindow() {
  win = new BrowserWindow({
    width: 1580,
    height: 940,
    backgroundColor: "#0a0a0a",
    icon: require('path').join(__dirname, 'icon.png'),  // Binance logo
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
    },
  });

  const html = `<!doctype html>
<html>
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy"
    content="default-src 'self' 'unsafe-inline' 'unsafe-eval' https: data:; img-src 'self' data: https:; connect-src https: wss:;">
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Binance Bot Panel</title>
  <script src="https://cdn.tailwindcss.com"></script>
</head>

<body class="bg-slate-950 text-slate-100 overflow-hidden">
  <div class="h-screen grid grid-cols-[300px_1fr] grid-rows-[72px_1fr]" id="appGrid">

    <!-- Üst Bar -->
    <header class="col-span-2 border-b border-cyan-700 flex items-center justify-between px-6">
      <div class="flex items-center gap-3">
        <div class="w-2.5 h-2.5 rounded-full bg-cyan-500" id="dotStatus"></div>
        <div class="text-lg font-semibold">Binance Bot</div>
        <div class="text-xs px-2 py-1 rounded bg-slate-900 border border-cyan-700" id="botState">DURDU</div>
        <div class="text-xs px-2 py-1 rounded bg-slate-900 border border-cyan-700" id="connState">BAĞLI DEĞİL</div>
        <div class="text-xs px-2 py-1 rounded bg-slate-900 border border-cyan-700" id="badgeStrategy">AUTO</div>
        <div class="text-xs px-2 py-1 rounded bg-slate-900 border border-cyan-700" id="badgeTrade">PAPER</div>
        
        <!-- AI Status Badge -->
        <div class="flex items-center gap-1 text-xs px-2 py-1 rounded bg-slate-900 border border-purple-700">
          <div class="w-2 h-2 rounded-full bg-purple-400" id="aiDot"></div>
          <span>AI: <span id="aiStatusText">KAPAL</span></span>
        </div>
      </div>

      <div class="flex items-center gap-2">
        <button id="btnToggleInspector" class="px-3 py-2 rounded-xl bg-slate-800 border border-cyan-600 hover:bg-slate-700">Denetçi</button>
        <button id="btnToggleAI" class="px-3 py-2 rounded-xl bg-purple-600 text-white font-semibold hover:bg-purple-700">AI Aç</button>
        <button id="btnStart" class="px-3 py-2 rounded-xl bg-emerald-500 text-white font-semibold hover:bg-emerald-600">Başlat</button>
        <button id="btnStop" class="px-3 py-2 rounded-xl bg-red-600 text-white font-semibold hover:bg-red-700">Durdur</button>
      </div>
    </header>

    <!-- Sol Panel -->
    <aside class="border-r border-cyan-700 p-4 overflow-auto space-y-4">
      <div class="p-3 rounded-2xl bg-slate-900 border border-cyan-700">
        <div class="text-sm font-semibold mb-2">Temel Ayarlar</div>

        <label class="text-xs text-cyan-400">Kripto Para (Sembol)</label>
        <div class="flex gap-2 mb-3">
          <select id="cryptoSelect" class="flex-1 px-3 py-2 rounded-xl bg-slate-950 border border-cyan-700 text-sm">
            <option value="">🔍 Seç veya Manuel Gir...</option>
          </select>
          <button id="btnAddCrypto" class="px-3 py-2 rounded-xl bg-slate-800 border border-cyan-600 hover:bg-slate-700 text-xs">Ekle</button>
        </div>
        <input id="symbol" class="w-full mt-1 mb-3 px-3 py-2 rounded-xl bg-slate-950 border border-cyan-700" placeholder="BTCUSDT, ETHUSDT, vb." value="BTCUSDT" />
        <div class="text-[11px] text-slate-500">USDT, USDC, BUSD gibi çifti seçebilirsin. Örn: ETHUSDT, SOLBUSD</div>

        <label class="text-xs text-cyan-400 mt-3 block">Aralık (ms)</label>
        <input id="interval" type="number" class="w-full mt-1 mb-3 px-3 py-2 rounded-xl bg-slate-950 border border-cyan-700" value="2000" />

        <div class="grid grid-cols-2 gap-3">
          <div>
            <label class="text-xs text-cyan-400">Strateji</label>
            <select id="strategyMode" class="w-full mt-1 px-3 py-2 rounded-xl bg-slate-950 border border-cyan-700">
              <option value="AUTO" selected>AUTO</option>
              <option value="RSI_EMA">RSI/EMA</option>
              <option value="GRID">GRID</option>
            </select>
          </div>
          <div>
            <label class="text-xs text-cyan-400">İşlem</label>
            <select id="tradeMode" class="w-full mt-1 px-3 py-2 rounded-xl bg-slate-950 border border-cyan-700">
              <option value="PAPER" selected>PAPER (Spot)</option>
              <option value="PAPER_FUTURES">PAPER (Futures)</option>
              <option value="LIVE">CANLI (sadece okuma)</option>
            </select>
          </div>
        </div>

        <div class="mt-3 grid grid-cols-2 gap-3">
          <div>
            <label class="text-xs text-cyan-400">Zaman Dilimi</label>
            <select id="timeframe" class="w-full mt-1 px-3 py-2 rounded-xl bg-slate-950 border border-cyan-700">
              <option value="1m" selected>1 dk</option>
              <option value="5m">5 dk</option>
              <option value="15m">15 dk</option>
            </select>
          </div>
          <div>
            <label class="text-xs text-cyan-400">Futures Leverage</label>
            <select id="futuresLeverage" class="w-full mt-1 px-3 py-2 rounded-xl bg-slate-950 border border-cyan-700">
              <option value="1" selected>1x</option>
              <option value="2">2x</option>
              <option value="5">5x</option>
              <option value="10">10x</option>
              <option value="20">20x</option>
            </select>
          </div>
        </div>

        <div class="mt-3 grid grid-cols-2 gap-3">
          <div>
            <label class="text-xs text-cyan-400"></label>
          </div>
          <div>
            <label class="text-xs text-cyan-400">Lookback</label>
            <input id="lookback" type="number" class="w-full mt-1 px-3 py-2 rounded-xl bg-slate-950 border border-cyan-700" value="200" />
          </div>
        </div>
      </div>

      <div class="p-3 rounded-2xl bg-slate-900 border border-cyan-700">
        <div class="text-sm font-semibold mb-2">RSI/EMA Ayarları</div>
        <div class="grid grid-cols-2 gap-3">
          <div>
            <label class="text-xs text-cyan-400">EMA Hızlı</label>
            <input id="emaFast" type="number" class="w-full mt-1 px-3 py-2 rounded-xl bg-slate-950 border border-cyan-700" value="50" />
          </div>
          <div>
            <label class="text-xs text-cyan-400">EMA Yavaş</label>
            <input id="emaSlow" type="number" class="w-full mt-1 px-3 py-2 rounded-xl bg-slate-950 border border-cyan-700" value="200" />
          </div>
          <div>
            <label class="text-xs text-cyan-400">RSI Periyot</label>
            <input id="rsiPeriod" type="number" class="w-full mt-1 px-3 py-2 rounded-xl bg-slate-950 border border-cyan-700" value="14" />
          </div>
          <div>
            <label class="text-xs text-cyan-400">Bekleme (sn)</label>
            <input id="cooldownSec" type="number" class="w-full mt-1 px-3 py-2 rounded-xl bg-slate-950 border border-cyan-700" value="20" />
          </div>
          <div>
            <label class="text-xs text-cyan-400">RSI Al</label>
            <input id="rsiBuy" type="number" class="w-full mt-1 px-3 py-2 rounded-xl bg-slate-950 border border-cyan-700" value="30" />
          </div>
          <div>
            <label class="text-xs text-cyan-400">RSI Sat</label>
            <input id="rsiSell" type="number" class="w-full mt-1 px-3 py-2 rounded-xl bg-slate-950 border border-cyan-700" value="70" />
          </div>
          <div class="col-span-2">
            <label class="text-xs text-cyan-400">İşlem Tutarı (USDT)</label>
            <input id="positionQuote" type="number" class="w-full mt-1 px-3 py-2 rounded-xl bg-slate-950 border border-cyan-700" value="100" />
          </div>
        </div>
      </div>

      <div class="p-3 rounded-2xl bg-slate-900 border border-cyan-700">
        <div class="text-sm font-semibold mb-2">GRID Ayarları</div>
        <div class="grid grid-cols-2 gap-3">
          <div>
            <label class="text-xs text-cyan-400">Seviye</label>
            <input id="gridLevels" type="number" class="w-full mt-1 px-3 py-2 rounded-xl bg-slate-950 border border-cyan-700" value="8" />
          </div>
          <div>
            <label class="text-xs text-cyan-400">Bant ±%</label>
            <input id="gridBandPct" type="number" class="w-full mt-1 px-3 py-2 rounded-xl bg-slate-950 border border-cyan-700" value="1.2" />
          </div>
          <div>
            <label class="text-xs text-cyan-400">Emir Tutarı</label>
            <input id="gridOrderQuote" type="number" class="w-full mt-1 px-3 py-2 rounded-xl bg-slate-950 border border-cyan-700" value="25" />
          </div>
          <div>
            <label class="text-xs text-cyan-400">Yenile (sn)</label>
            <input id="gridRefreshSec" type="number" class="w-full mt-1 px-3 py-2 rounded-xl bg-slate-950 border border-cyan-700" value="30" />
          </div>
        </div>
      </div>

      <div class="p-3 rounded-2xl bg-slate-900 border border-cyan-700">
        <div class="text-sm font-semibold mb-2">Risk</div>
        <div class="grid grid-cols-2 gap-3">
          <div>
            <label class="text-xs text-cyan-400">Günlük Max Zarar</label>
            <input id="maxDailyLoss" type="number" class="w-full mt-1 px-3 py-2 rounded-xl bg-slate-950 border border-cyan-700" value="50" />
          </div>
          <div>
            <label class="text-xs text-cyan-400">Max Açık Emir</label>
            <input id="maxOpenOrders" type="number" class="w-full mt-1 px-3 py-2 rounded-xl bg-slate-950 border border-cyan-700" value="24" />
          </div>
        </div>
      </div>

      <div class="p-3 rounded-2xl bg-slate-900 border border-cyan-700">
        <div class="text-sm font-semibold mb-2">Binance API (RAM)</div>
        <label class="text-xs text-cyan-400">API Key</label>
        <input id="apiKey" class="w-full mt-1 mb-3 px-3 py-2 rounded-xl bg-slate-950 border border-cyan-700" placeholder="buraya yapıştır" />
        <label class="text-xs text-cyan-400">API Secret</label>
        <input id="apiSecret" class="w-full mt-1 mb-3 px-3 py-2 rounded-xl bg-slate-950 border border-cyan-700" placeholder="buraya yapıştır" />
        <button id="btnSaveKeys" class="w-full px-3 py-2 rounded-xl bg-slate-800 border border-cyan-600 hover:bg-slate-700 text-sm">Anahtarları Kaydet</button>
        <div class="text-[11px] text-slate-500 mt-2">CANLI mod şu an sadece okuma (emir göndermez).</div>
      </div>

      <div class="p-3 rounded-2xl bg-slate-900 border border-cyan-700">
        <div class="text-sm font-semibold mb-2">Yapay Zekâ (10+ Sağlayıcı)</div>

        <label class="text-xs text-cyan-400">Sağlayıcı</label>
        <select id="aiProvider" class="w-full mt-1 mb-3 px-3 py-2 rounded-xl bg-slate-950 border border-cyan-700"></select>

        <label class="text-xs text-cyan-400">API Key (RAM)</label>
        <input id="aiKey" class="w-full mt-1 mb-3 px-3 py-2 rounded-xl bg-slate-950 border border-cyan-700" placeholder="Sağlayıcınızın API Key'i" />

        <label class="text-xs text-cyan-400">Model Adı</label>
        <input id="aiModel" class="w-full mt-1 mb-3 px-3 py-2 rounded-xl bg-slate-950 border border-cyan-700" placeholder="Otomatik: varsayılan model kullanılır" />

        <div class="flex items-center gap-2">
          <input id="aiEnabled" type="checkbox" class="accent-cyan-400" />
          <label class="text-xs text-cyan-300">AI önerileri aktif</label>
        </div>

        <div class="flex items-center gap-2 mt-2">
          <input id="aiAutoApply" type="checkbox" class="accent-cyan-400" />
          <label class="text-xs text-cyan-300">Sadece PAPER modda otomatik uygula</label>
        </div>

        <button id="btnSaveAI" class="w-full mt-3 px-3 py-2 rounded-xl bg-slate-800 border border-cyan-600 hover:bg-slate-700 text-sm">
          AI Ayarlarını Kaydet
        </button>

        <div class="text-[11px] text-slate-500 mt-2">
          <strong>Desteklenen sağlayıcılar:</strong> Groq (ücretsiz), OpenAI, Anthropic, Google Gemini, Mistral, Perplexity, DeepSeek, Together AI, Cohere, xAI
        </div>
      </div>
    </aside>

    <!-- Orta Alan -->
    <main class="p-6 overflow-auto">
      <div class="grid grid-cols-6 gap-4">
        <div class="p-4 rounded-2xl bg-slate-900 border border-cyan-700">
          <div class="text-xs text-cyan-400">Bakiye (USDT)</div>
          <div class="text-2xl font-semibold mt-1" id="kpiBalance">—</div>
        </div>
        <div class="p-4 rounded-2xl bg-slate-900 border border-cyan-700">
          <div class="text-xs text-cyan-400">Pozisyon</div>
          <div class="text-sm font-semibold mt-2" id="kpiPosition">—</div>
        </div>
        <div class="p-4 rounded-2xl bg-slate-900 border border-cyan-700">
          <div class="text-xs text-cyan-400">Toplam (Equity)</div>
          <div class="text-2xl font-semibold mt-1" id="kpiEquity">—</div>
        </div>
        <div class="p-4 rounded-2xl bg-slate-900 border border-cyan-700">
          <div class="text-xs text-cyan-400">Kâr/Zarar</div>
          <div class="text-2xl font-semibold mt-1" id="kpiPnl">—</div>
        </div>
        <div class="p-4 rounded-2xl bg-slate-900 border border-cyan-700">
          <div class="text-xs text-cyan-400">Günlük Zarar</div>
          <div class="text-2xl font-semibold mt-1" id="kpiDailyLoss">—</div>
        </div>
        <div class="p-4 rounded-2xl bg-slate-900 border border-cyan-700">
          <div class="text-xs text-cyan-400">Fiyat / Gecikme</div>
          <div class="text-sm font-semibold mt-2" id="kpiPrice">—</div>
          <div class="text-xs text-cyan-400 mt-1" id="kpiLatency">—</div>
        </div>
      </div>

      <div class="mt-6 p-4 rounded-2xl bg-slate-900 border border-cyan-700">
        <div class="flex items-center justify-between mb-3">
          <div class="font-semibold">Aktif Pozisyonlar</div>
          <div class="text-xs text-cyan-400" id="positionsMeta">son güncelleme: —</div>
        </div>
        <div class="overflow-auto">
          <table class="w-full text-sm">
            <thead class="text-cyan-400">
              <tr class="border-b border-cyan-700">
                <th class="text-left py-2">Sembol</th>
                <th class="text-left py-2">Tür</th>
                <th class="text-left py-2">Miktar</th>
                <th class="text-left py-2">Giriş</th>
                <th class="text-left py-2">Cari</th>
                <th class="text-left py-2">K/Z</th>
                <th class="text-left py-2">%</th>
              </tr>
            </thead>
            <tbody id="positionsTbody"></tbody>
          </table>
        </div>
      </div>

      <div class="mt-6 p-4 rounded-2xl bg-slate-900 border border-cyan-700">
        <div class="flex items-center justify-between mb-3">
          <div class="font-semibold">Emirler / Olaylar</div>
          <div class="text-xs text-cyan-400" id="ordersMeta">son güncelleme: —</div>
        </div>
        <div class="overflow-auto">
          <table class="w-full text-sm">
            <thead class="text-cyan-400">
              <tr class="border-b border-cyan-700">
                <th class="text-left py-2">Saat</th>
                <th class="text-left py-2">Sembol</th>
                <th class="text-left py-2 text-emerald-400">🟢 AL</th>
                <th class="text-left py-2 text-red-400">🔴 SAT</th>
                <th class="text-left py-2">Fiyat</th>
                <th class="text-left py-2">Durum</th>
                <th class="text-left py-2">ID</th>
              </tr>
            </thead>
            <tbody id="ordersTbody"></tbody>
          </table>
        </div>
      </div>

      <div class="mt-6 p-4 rounded-2xl bg-slate-900 border border-cyan-700">
        <div class="font-semibold mb-3">🤖 AI Sohbet</div>
        <div id="chatBox" class="h-[300px] overflow-auto mb-3 p-3 bg-slate-950 rounded-xl border border-cyan-700 text-sm space-y-2"></div>
        <div class="flex gap-2">
          <input id="chatInput" class="flex-1 px-3 py-2 rounded-xl bg-slate-950 border border-cyan-700 text-sm" placeholder="AI'ya bir şey sor..." />
          <button id="btnSendChat" class="px-4 py-2 rounded-xl bg-emerald-500 text-white hover:bg-emerald-600 text-sm font-semibold">Gönder</button>
        </div>
      </div>
    </main>
  </div>

  <!-- Overlay -->
  <div id="insOverlay" class="fixed inset-0 bg-black/60 hidden z-40"></div>

  <!-- Denetçi (Drawer) -->
  <aside id="inspectorDrawer"
    class="fixed top-0 right-0 h-screen w-[450px] bg-slate-950 border-l border-cyan-700
           translate-x-full transition-transform duration-200 ease-out z-50 flex flex-col">

    <div class="h-[72px] px-4 border-b border-cyan-700 flex items-center justify-between">
      <div class="font-semibold">Denetçi</div>
      <button id="btnCloseInspector" class="px-3 py-2 rounded-xl bg-slate-800 border border-cyan-600 hover:bg-slate-700">Kapat</button>
    </div>

    <div class="p-4 flex flex-col gap-4 overflow-auto">
      <div class="grid grid-cols-2 gap-3">
        <div class="p-3 rounded-2xl bg-slate-900 border border-cyan-700">
          <div class="text-[11px] text-cyan-400">Aktif Strateji</div>
          <div class="text-sm font-semibold mt-1" id="insActive">—</div>
        </div>
        <div class="p-3 rounded-2xl bg-slate-900 border border-cyan-700">
          <div class="text-[11px] text-cyan-400">Piyasa Rejimi</div>
          <div class="text-sm font-semibold mt-1" id="insRegime">—</div>
        </div>
        <div class="p-3 rounded-2xl bg-slate-900 border border-cyan-700">
          <div class="text-[11px] text-cyan-400">RSI</div>
          <div class="text-sm font-semibold mt-1" id="insRsi">—</div>
        </div>
        <div class="p-3 rounded-2xl bg-slate-900 border border-cyan-700">
          <div class="text-[11px] text-cyan-400">EMA Ayrım %</div>
          <div class="text-sm font-semibold mt-1" id="insSep">—</div>
        </div>
      </div>

      <div class="p-3 rounded-2xl bg-slate-900 border border-cyan-700">
        <div class="text-sm font-semibold mb-2">Son Karar</div>
        <div class="text-xs text-cyan-400">NEDEN (WHY)</div>
        <div class="mt-2 text-sm" id="insWhy">—</div>
      </div>

      <div class="flex items-center justify-between">
        <div class="font-semibold">Canlı Log</div>
        <div class="flex gap-2">
          <button id="btnErrorsOnly" class="text-xs px-2 py-1 rounded bg-slate-900 border border-cyan-700 hover:bg-slate-800">Sadece Hata</button>
          <button id="btnAllLogs" class="text-xs px-2 py-1 rounded bg-slate-900 border border-cyan-700 hover:bg-slate-800">Hepsi</button>
          <button id="btnClearLog" class="text-xs px-2 py-1 rounded bg-slate-900 border border-cyan-700 hover:bg-slate-800">Temizle</button>
        </div>
      </div>

      <div id="logBox" class="h-[430px] overflow-auto p-3 rounded-2xl bg-slate-900 border border-cyan-700 text-xs leading-5"></div>
    </div>
  </aside>

  <script>
    const { ipcRenderer } = require("electron");
    const $ = (id) => document.getElementById(id);

    const logBox = $("logBox");
    const ordersTbody = $("ordersTbody");
    let sadeceHata = false;

    function noktaDurum(calisiyor) {
      $("dotStatus").className =
        "w-2.5 h-2.5 rounded-full " + (calisiyor ? "bg-cyan-400" : "bg-zinc-500");
    }

    function logEkle({ level, msg, ts, extra }) {
      if (sadeceHata && level !== "error") return;

      const renk =
        level === "error" ? "text-red-400" :
        level === "warn"  ? "text-yellow-300" :
        level === "fill"  ? "text-cyan-300" :
        "text-slate-200";

      const satir = document.createElement("div");
      satir.className = renk;

      const saat = new Date(ts).toLocaleTimeString();
      const ek = extra ? " • " + extra : "";
      satir.textContent = "[" + saat + "] " + (String(level).toUpperCase()) + " • " + msg + ek;

      logBox.appendChild(satir);
      logBox.scrollTop = logBox.scrollHeight;
    }

    function tabloYaz(rows) {
      ordersTbody.innerHTML = "";
      const list = (rows || []).slice(-100).reverse();
      for (const o of list) {
        const tr = document.createElement("tr");
        tr.className = "border-b border-cyan-700";
        
        // AL ve SAT için ayrı sütunlar
        let alHtml = "—";
        let satHtml = "—";
        
        if (o.side === "AL") {
          alHtml = '<span class="text-cyan-400 font-semibold">' + (o.qty ?? "—") + '</span>';
        } else if (o.side === "SAT") {
          satHtml = '<span class="text-red-400 font-semibold">' + (o.qty ?? "—") + '</span>';
        }
        
        tr.innerHTML = \`
          <td class="py-2">\${new Date(o.ts).toLocaleTimeString()}</td>
          <td class="py-2">\${o.symbol ?? "—"}</td>
          <td class="py-2">\${alHtml}</td>
          <td class="py-2">\${satHtml}</td>
          <td class="py-2">\${o.price ?? "—"}</td>
          <td class="py-2">\${o.status ?? "—"}</td>
          <td class="py-2 text-cyan-400">\${o.id ?? "—"}</td>
        \`;
        ordersTbody.appendChild(tr);
      }
      $("ordersMeta").textContent = "son güncelleme: " + new Date().toLocaleTimeString();
    }

    // Drawer
    const drawer = $("inspectorDrawer");
    const overlay = $("insOverlay");
    function acDenetci() { drawer.classList.remove("translate-x-full"); overlay.classList.remove("hidden"); }
    function kapatDenetci() { drawer.classList.add("translate-x-full"); overlay.classList.add("hidden"); }
    $("btnToggleInspector").onclick = acDenetci;
    $("btnCloseInspector").onclick = kapatDenetci;
    overlay.onclick = kapatDenetci;

    function cfgTopla() {
      return {
        symbol: $("symbol").value.trim(),
        interval: Number($("interval").value) || 2000,
        strategyMode: $("strategyMode").value,
        tradeMode: $("tradeMode").value,
        futuresLeverage: Number($("futuresLeverage").value) || 1,
        timeframe: $("timeframe").value,
        lookback: Number($("lookback").value) || 200,

        emaFast: Number($("emaFast").value) || 50,
        emaSlow: Number($("emaSlow").value) || 200,
        rsiPeriod: Number($("rsiPeriod").value) || 14,
        rsiBuy: Number($("rsiBuy").value) || 30,
        rsiSell: Number($("rsiSell").value) || 70,
        positionQuote: Number($("positionQuote").value) || 100,
        cooldownSec: Number($("cooldownSec").value) || 20,

        gridLevels: Number($("gridLevels").value) || 8,
        gridBandPct: Number($("gridBandPct").value) || 1.2,
        gridOrderQuote: Number($("gridOrderQuote").value) || 25,
        gridRefreshSec: Number($("gridRefreshSec").value) || 30,

        maxDailyLoss: Number($("maxDailyLoss").value) || 50,
        maxOpenOrders: Number($("maxOpenOrders").value) || 24,
      };
    }

    $("btnStart").onclick = async () => { await ipcRenderer.invoke("bot:start", cfgTopla()); acDenetci(); };
    $("btnStop").onclick = async () => { await ipcRenderer.invoke("bot:stop"); };

    // Kripto Para Dropdown'unu Doldur
    function dolduCryptoDropdown() {
      const cryptos = {
        "BTCUSDT": "🔵 Bitcoin (BTC/USDT)",
        "ETHUSDT": "🟦 Ethereum (ETH/USDT)",
        "BNBUSDT": "🟨 Binance Coin (BNB/USDT)",
        "SOLSUSDT": "⚪ Solana (SOL/USDT)",
        "XRPUSDT": "🔴 Ripple (XRP/USDT)",
        "ADAUSDT": "⚪ Cardano (ADA/USDT)",
        "DOGEUSDT": "🟡 Dogecoin (DOGE/USDT)",
        "LTCUSDT": "⚪ Litecoin (LTC/USDT)",
        "AVAXUSDT": "🔴 Avalanche (AVAX/USDT)",
        "LINKUSDT": "🔵 Chainlink (LINK/USDT)",
        "MATICUSDT": "🟣 Polygon (MATIC/USDT)",
        "DOTUSDT": "⚪ Polkadot (DOT/USDT)",
        "ATOMUSDT": "⚫ Cosmos (ATOM/USDT)",
        "SHIBUUSDT": "🔴 Shiba Inu (SHIB/USDT)",
        "UNIUSDT": "🔴 Uniswap (UNI/USDT)",
        "NEARUSDT": "⚪ Near (NEAR/USDT)",
        "FTMUSDT": "🔵 Fantom (FTM/USDT)",
        "PEPEUSDT": "🐸 Pepe (PEPE/USDT)",
        "APLUSDT": "🔴 Aptos (APT/USDT)",
        "ARBITUSDT": "🔵 Arbitrum (ARB/USDT)"
      };

      const select = $("cryptoSelect");
      select.innerHTML = '<option value="">🔍 Seç veya Manuel Gir...</option>';
      
      for (const [key, label] of Object.entries(cryptos)) {
        const opt = document.createElement("option");
        opt.value = key;
        opt.textContent = label;
        select.appendChild(opt);
      }
    }
    dolduCryptoDropdown();

    // Crypto Seç / Ekle Button
    $("btnAddCrypto").onclick = () => {
      const selected = $("cryptoSelect").value;
      if (selected) {
        $("symbol").value = selected;
        $("cryptoSelect").value = "";
      }
    };

    // Dropdown'dan seçimde direkt uygula
    $("cryptoSelect").onchange = () => {
      const selected = $("cryptoSelect").value;
      if (selected) {
        $("symbol").value = selected;
      }
    };

    // AI Provider dropdown'unu dinamik olarak doldur
    function dolduAIProviderDropdown() {
      const aiProviders = {
        "groq": "Groq (Ücretsiz, Hızlı)",
        "openai": "OpenAI (GPT-4o-mini)",
        "anthropic": "Anthropic (Claude 3.5)",
        "gemini": "Google Gemini (2.0 Flash)",
        "mistral": "Mistral AI (7B Instruct)",
        "perplexity": "Perplexity (Sonar Pro)",
        "deepseek": "DeepSeek (Chat)",
        "together": "Together AI (Llama 3 70B)",
        "cohere": "Cohere (Command R+)",
        "xai": "xAI / Grok (2-1212)"
      };

      const select = $("aiProvider");
      select.innerHTML = "";
      
      for (const [key, label] of Object.entries(aiProviders)) {
        const opt = document.createElement("option");
        opt.value = key;
        opt.textContent = label;
        select.appendChild(opt);
      }
      
      select.value = "groq";
    }
    dolduAIProviderDropdown();

    $("btnSaveKeys").onclick = async () => {
      const apiKey = $("apiKey").value;
      const apiSecret = $("apiSecret").value;
      
      // localStorage'a kaydet
      localStorage.setItem("apiKey", apiKey);
      localStorage.setItem("apiSecret", apiSecret);
      
      // Bot engine'e gönder
      await ipcRenderer.invoke("bot:setKeys", { apiKey, apiSecret });
      
      log("info", "API Anahtarları kaydedildi", "Hafızaya kaydedildi");
    };

    $("btnSaveAI").onclick = async () => {
      const aiConfig = {
        aiProvider: $("aiProvider").value,
        aiKey: $("aiKey").value,
        aiModel: $("aiModel").value,
        aiEnabled: $("aiEnabled").checked,
        aiAutoApply: $("aiAutoApply").checked,
      };
      
      // localStorage'a kaydet
      localStorage.setItem("aiConfig", JSON.stringify(aiConfig));
      
      // Bot engine'e gönder
      await ipcRenderer.invoke("bot:setAI", aiConfig);
      
      log("info", "AI Ayarları kaydedildi", "Hafızaya kaydedildi");
    };

    $("btnClearLog").onclick = () => { logBox.innerHTML = ""; };
    $("btnErrorsOnly").onclick = () => { sadeceHata = true; logEkle({ level: "info", msg: "Log filtresi: sadece hata", ts: Date.now() }); };
    $("btnAllLogs").onclick = () => { sadeceHata = false; logEkle({ level: "info", msg: "Log filtresi: hepsi", ts: Date.now() }); };

    // Events
    ipcRenderer.on("bot:event", (_, e) => {
      if (!e) return;

      if (e.type === "STATE") {
        $("botState").textContent = e.data.running;
        $("connState").textContent = e.data.conn;
        $("badgeStrategy").textContent = e.data.strategyMode || "AUTO";
        $("badgeTrade").textContent = e.data.tradeMode || "PAPER";
        noktaDurum(e.data.running === "ÇALIŞIYOR");
      }

      if (e.type === "KPI") {
        $("kpiBalance").textContent = e.data.balance ?? "—";
        $("kpiEquity").textContent = e.data.equity ?? "—";
        $("kpiPnl").textContent = e.data.pnl ?? "—";
        $("kpiDailyLoss").textContent = e.data.dailyLoss ?? "—";
        $("kpiPosition").textContent = e.data.position ?? "—";
        $("kpiPrice").textContent = e.data.price ?? "—";
        $("kpiLatency").textContent = e.data.latency ?? "—";
      }

      if (e.type === "INSPECTOR") {
        $("insActive").textContent = e.data.active ?? "—";
        $("insRegime").textContent = e.data.regime ?? "—";
        $("insRsi").textContent = e.data.rsi ?? "—";
        $("insSep").textContent = e.data.sepPct ?? "—";
        $("insWhy").textContent = e.data.why ?? "—";
      }

      if (e.type === "LOG") logEkle(e.data);
      if (e.type === "ORDERS") tabloYaz(e.data);
    });
  </script>
</body>
</html>`;

  win.loadFile("index.html");
}

function createAssetsWindow() {
  if (assetsWin && !assetsWin.isDestroyed()) {
    assetsWin.focus();
    return assetsWin;
  }

  assetsWin = new BrowserWindow({
    width: 1280,
    height: 860,
    backgroundColor: "#0a0a0a",
    icon: require('path').join(__dirname, 'icon.png'),
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
    },
  });

  assetsWin.on("closed", () => {
    assetsWin = null;
  });

  assetsWin.loadFile("assets.html");
  return assetsWin;
}

/* -------------------- IPC -------------------- */
ipcMain.handle("bot:start", async (_, cfg) => {
  if (!engine) engine = new BotEngine();
  await engine.start(cfg);
  return { ok: true };
});

ipcMain.handle("bot:stop", async () => {
  if (engine) engine.stop();
  return { ok: true };
});

ipcMain.handle("bot:setKeys", async (_, keys) => {
  if (!engine) engine = new BotEngine();
  engine.setKeys(keys);
  log("info", "Binance API anahtarları güncellendi (RAM)");
  return { ok: true };
});

ipcMain.handle("bot:setAI", async (_, cfg) => {
  if (!engine) engine = new BotEngine();
  engine.setAI(cfg);
  log("info", "AI ayarları güncellendi (RAM)");
  return { ok: true };
});

ipcMain.handle("ai:updatePrompt", async (_, { url }) => {
  if (!engine) engine = new BotEngine();
  const raw = String(url || "").trim();
  if (!raw) {
    return { ok: false, error: "URL bos" };
  }
  if (!isHttpUrl(raw)) {
    return { ok: false, error: "URL gecersiz (http/https)" };
  }

  try {
    const safeUrl = new URL(raw).toString();
    const r = await fetch(safeUrl, { method: "GET" });
    if (!r.ok) {
      return { ok: false, error: `HTTP ${r.status}` };
    }
    let text = await r.text();
    text = String(text || "").replace(/\r\n/g, "\n").trim();
    if (!text) {
      return { ok: false, error: "Bos icerik" };
    }

    const clipped = clipText(text, 4000);
    engine.aiPromptRules = clipped;
    engine.aiPromptUrl = safeUrl;
    engine.aiPromptUpdatedAt = Date.now();
    log("info", "AI prompt kurallari guncellendi", `len=${clipped.length}`);
    return { ok: true, bytes: clipped.length };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
});

ipcMain.handle("bot:setIntegrations", async (_, cfg) => {
  if (!engine) engine = new BotEngine();
  engine.setIntegrations(cfg || {});
  log("info", "Entegrasyon ayarlari guncellendi", "RAM");
  return { ok: true };
});

ipcMain.handle("bot:testNotify", async () => {
  if (!engine) engine = new BotEngine();
  if (!engine.notifyConfig?.enabled) {
    return { ok: false, error: "Bildirimler kapali" };
  }
  engine.notify("TEST", "Bildirim testi basarili.");
  return { ok: true };
});

ipcMain.handle("market:candles", async (_, cfg = {}) => {
  try {
    const tradeMode = cfg.tradeMode || "PAPER";
    const isFutures = cfg.isFutures === true || tradeMode === "PAPER_FUTURES" || tradeMode === "LIVE_FUTURES";
    const symbol = cfg.symbol || "BTCUSDT";
    const interval = cfg.interval || cfg.timeframe || "1m";
    const limit = cfg.limit || cfg.lookback || 200;
    const result = await fetchMarketCandles({ symbol, interval, limit, isFutures });
    return { ok: true, ...result, isFutures };
  } catch (err) {
    log("warn", "Market mum alinmadi", String(err?.message || err));
    return { ok: false, error: String(err?.message || err) };
  }
});

ipcMain.handle("market:stats", async (_, cfg = {}) => {
  try {
    const tradeMode = cfg.tradeMode || "PAPER";
    const isFutures = cfg.isFutures === true || tradeMode === "PAPER_FUTURES" || tradeMode === "LIVE_FUTURES";
    const symbol = cfg.symbol || "BTCUSDT";
    const stats = await fetchMarketStats({ symbol, isFutures });
    return { ok: true, ...stats, isFutures };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
});

ipcMain.handle("market:orderbook", async (_, cfg = {}) => {
  try {
    const tradeMode = cfg.tradeMode || "PAPER";
    const isFutures = cfg.isFutures === true || tradeMode === "PAPER_FUTURES" || tradeMode === "LIVE_FUTURES";
    const symbol = cfg.symbol || "BTCUSDT";
    const limit = cfg.limit || 20;
    const book = await fetchOrderBook({ symbol, isFutures, limit });
    return { ok: true, ...book, isFutures };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
});

ipcMain.handle("market:trades", async (_, cfg = {}) => {
  try {
    const tradeMode = cfg.tradeMode || "PAPER";
    const isFutures = cfg.isFutures === true || tradeMode === "PAPER_FUTURES" || tradeMode === "LIVE_FUTURES";
    const symbol = cfg.symbol || "BTCUSDT";
    const limit = cfg.limit || 50;
    const trades = await fetchRecentTrades({ symbol, isFutures, limit });
    return { ok: true, ...trades, isFutures };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
});

ipcMain.handle("market:ticker24h", async (_, cfg = {}) => {
  try {
    const tradeMode = cfg.tradeMode || "PAPER";
    const isFutures = cfg.isFutures === true || tradeMode === "PAPER_FUTURES" || tradeMode === "LIVE_FUTURES";
    const items = await fetchTicker24hList({ isFutures });
    return { ok: true, items, isFutures };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
});

ipcMain.handle("market:assets", async (_, { force } = {}) => {
  try {
    const data = await getAssetCatalog(!!force);
    return { ok: true, ...data, updatedAt: data.ts };
  } catch (err) {
    log("warn", "Varlik listesi alinmadi", String(err?.message || err));
    return { ok: false, error: String(err?.message || err) };
  }
});

ipcMain.handle("market:symbols", async () => {
  try {
    return await getSymbolLists();
  } catch (err) {
    log("warn", "Sembol listesi alinmadi", String(err?.message || err));
    return symbolCache;
  }
});

ipcMain.handle("ui:openAssets", async () => {
  try {
    createAssetsWindow();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
});

ipcMain.handle("account:balances", async () => {
  try {
    if (!engine) engine = new BotEngine();
    if (!engine.apiKey || !engine.apiSecret) {
      return { ok: false, error: "API anahtarlari gerekli" };
    }

    const Binance = require("binance-api-node").default;
    const client = Binance({
      apiKey: engine.apiKey || undefined,
      apiSecret: engine.apiSecret || undefined,
    });

    const toNum = (value) => {
      const n = Number(value);
      return Number.isFinite(n) ? n : 0;
    };

    const errors = {};
    let spot = [];
    let futures = [];

    try {
      const spotInfo = await client.accountInfo();
      spot = (spotInfo?.balances || []).map((b) => {
        const free = toNum(b.free);
        const locked = toNum(b.locked);
        return {
          asset: b.asset,
          free,
          locked,
          total: free + locked
        };
      });
    } catch (err) {
      errors.spot = String(err?.message || err);
    }

    try {
      const futuresInfo = await client.futuresAccountBalance();
      futures = (futuresInfo || []).map((b) => ({
        asset: b.asset,
        balance: toNum(b.balance),
        available: toNum(b.availableBalance)
      }));
    } catch (err) {
      errors.futures = String(err?.message || err);
    }

    if (errors.spot && errors.futures) {
      return { ok: false, error: "Bakiye alinmadi", errors };
    }

    return { ok: true, spot, futures, errors, updatedAt: Date.now() };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
});

ipcMain.handle("bot:toggleAI", async () => {
  if (!engine) engine = new BotEngine();
  
  if (!engine.aiKey || !engine.aiEnabled) {
    return { ok: false, error: "AI API Key ayarlanmamış. Önce ayarları konfigüre et." };
  }

  engine.aiRunning = !engine.aiRunning;
  engine.statePush();
  
  if (engine.aiRunning) {
    log("info", "🤖 AI Etkinleştirildi", `Sağlayıcı: ${engine.aiProvider}`);
  } else {
    log("warn", "🤖 AI Devre Dışı", "AI hat dinlemesi durduruldu");
  }

  return { ok: true, aiRunning: engine.aiRunning };
});

ipcMain.handle("chat:ask", async (_, { message }) => {
  try {
    if (!engine) engine = new BotEngine();
    if (!engine.aiKey) {
      return { success: false, error: "AI API Key ayarlanmamış. Ayarlar bölümünde configure et." };
    }

    const providerConfig = AI_PROVIDERS[engine.aiProvider];
    if (!providerConfig) {
      return { success: false, error: `Bilinmeyen AI sağlayıcı: ${engine.aiProvider}` };
    }

    const systemPrompt = `Sen bir Binance trading bot asistanısın. 
Kullanıcının sorularına kısa, yardımcı cevaplar ver.
Trading stratejileri, bot ayarları, risk yönetimi hakkında konuş.
Türkçe cevap ver.`;

    engine.maybeUpdateLocalMemory(true);
    let webContext = "";
    const msgText = String(message || "").trim();
    if (engine.aiWebEnabled && engine.aiWebKey && msgText.length >= 6) {
      try {
        if (engine.aiWebProvider === "google_cse" && !engine.aiWebCseId) {
          throw new Error("Google CSE ID eksik");
        }
        const query = clipText(msgText, 180);
        webContext = await fetchWebContext(engine.aiWebProvider, engine.aiWebKey, query, {
          cseId: engine.aiWebCseId
        });
      } catch (err) {
        log("warn", "Web kaynak alinamadi", String(err?.message || err));
        webContext = "";
      }
    }
    const extraContext = engine.buildAiContext({ webContext });
    const systemPromptFinal = extraContext ? `${systemPrompt}\n\n${extraContext}` : systemPrompt;

    const headers = {
      "Content-Type": providerConfig.contentType
    };

    // Authorization header'ını ekle
    if (providerConfig.authPrefix) {
      headers[providerConfig.authHeader] = `${providerConfig.authPrefix} ${engine.aiKey}`;
    } else {
      headers[providerConfig.authHeader] = engine.aiKey;
    }

    // Ekstra header'ları ekle
    if (providerConfig.extraHeaders) {
      Object.assign(headers, providerConfig.extraHeaders);
    }

    let body;

    // Provider format'ına göre request body'sini oluştur
    if (providerConfig.format === "openai") {
      body = JSON.stringify({
        model: engine.aiModel,
        messages: [
          { role: "system", content: systemPromptFinal },
          { role: "user", content: message }
        ],
        temperature: 0.7,
        max_tokens: 500
      });
    } else if (providerConfig.format === "anthropic") {
      body = JSON.stringify({
        model: engine.aiModel,
        max_tokens: 500,
        system: systemPromptFinal,
        messages: [
          { role: "user", content: message }
        ]
      });
    } else if (providerConfig.format === "cohere") {
      body = JSON.stringify({
        model: engine.aiModel,
        system_prompt: systemPromptFinal,
        messages: [
          { role: "user", content: message }
        ],
        temperature: 0.7,
        max_tokens: 500
      });
    }

    const r = await fetchWithTimeout(providerConfig.endpoint, {
      method: "POST",
      headers,
      body
    }, 20000);

    if (!r.ok) {
      const t = await r.text().catch(() => "{}");
      let errorMsg = "";

      if (r.status === 429) {
        errorMsg = `${providerConfig.name} QUOTA TÜKENMİŞ`;
      } else if (r.status === 401) {
        errorMsg = `${providerConfig.name} API Key YANLIŞ`;
      } else if (r.status === 500 || r.status === 503) {
        errorMsg = `${providerConfig.name} sunucu hatası`;
      } else {
        try {
          const err = JSON.parse(t);
          const msg = err.error?.message || err.message || t.slice(0, 100);
          errorMsg = `${providerConfig.name} (${r.status}): ${msg}`;
        } catch {
          errorMsg = `${providerConfig.name} (${r.status})`;
        }
      }
      
      return { success: false, error: errorMsg };
    }

    const data = await r.json();
    
    // Provider format'ına göre response'ı parse et
    let content = "";
    if (providerConfig.format === "anthropic") {
      content = data.content?.[0]?.text || "";
    } else if (providerConfig.format === "cohere") {
      content = data.message?.content?.[0]?.text || data.text || "";
    } else {
      // OpenAI format
      content = data.choices?.[0]?.message?.content || "";
    }

    if (!content) {
      return { success: false, error: "AI boş yanıt döndü" };
    }

    return { success: true, reply: content };
  } catch (err) {
    return { success: false, error: `Bağlantı hatası: ${String(err.message || err)}` };
  }
});

/* -------------------- App -------------------- */
app.whenReady().then(createWindow);
app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

