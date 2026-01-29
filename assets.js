const { ipcRenderer } = require("electron");

const $ = (id) => document.getElementById(id);

let assetCatalog = { spotSymbols: [], futuresSymbols: [], coins: [], ts: 0 };
let balanceCache = { spot: [], futures: [], ts: 0, errors: {} };

const MAX_ASSET_ITEMS = 3000;

function formatQty(value) {
  if (!Number.isFinite(value)) return "--";
  const abs = Math.abs(value);
  if (abs >= 1000) return value.toFixed(2);
  if (abs >= 100) return value.toFixed(4);
  if (abs >= 1) return value.toFixed(6);
  return value.toFixed(8);
}

function normalizeQuery(value) {
  return String(value || "").trim().toUpperCase();
}

function filterByQuery(list, query) {
  if (!query) return list || [];
  return (list || []).filter((item) => String(item || "").toUpperCase().includes(query));
}

function renderPillList(target, list, emptyText) {
  if (!target) return;
  target.innerHTML = "";
  if (!list.length) {
    const empty = document.createElement("div");
    empty.className = "asset-empty";
    empty.textContent = emptyText || "Liste boş";
    target.appendChild(empty);
    return;
  }
  const frag = document.createDocumentFragment();
  for (const item of list) {
    const pill = document.createElement("div");
    pill.className = "asset-pill";
    pill.textContent = item;
    frag.appendChild(pill);
  }
  target.appendChild(frag);
}

function renderSymbolPanel() {
  const listBox = $("symbolListBox");
  if (!listBox) return;
  const mode = $("symbolType")?.value || "spot";
  const query = normalizeQuery($("symbolSearch")?.value);
  const baseList = mode === "futures" ? assetCatalog.futuresSymbols : assetCatalog.spotSymbols;
  const filtered = filterByQuery(baseList, query);
  const view = filtered.slice(0, MAX_ASSET_ITEMS);
  renderPillList(listBox, view, "Sembol yok");

  const counts = $("symbolCounts");
  if (counts) {
    const shown = view.length;
    const total = filtered.length;
    const clip = total > shown ? ` | Gösterilen: ${shown}/${total}` : ` | Gösterilen: ${shown}`;
    counts.textContent = `Spot: ${assetCatalog.spotSymbols.length} | Vadeli: ${assetCatalog.futuresSymbols.length}${clip}`;
  }
}

function renderCoinPanel() {
  const listBox = $("coinListBox");
  if (!listBox) return;
  const query = normalizeQuery($("coinSearch")?.value);
  const filtered = filterByQuery(assetCatalog.coins, query);
  const view = filtered.slice(0, MAX_ASSET_ITEMS);
  renderPillList(listBox, view, "Coin yok");

  const count = $("coinCount");
  if (count) {
    const shown = view.length;
    const total = filtered.length;
    const clip = total > shown ? ` | Gösterilen: ${shown}/${total}` : ` | Gösterilen: ${shown}`;
    count.textContent = `Toplam: ${assetCatalog.coins.length}${clip}`;
  }
}

function buildBalanceRows(type) {
  const rows = [];
  const useSpot = type === "spot" || type === "all";
  const useFutures = type === "futures" || type === "all";

  if (useSpot) {
    for (const b of balanceCache.spot || []) {
      const asset = String(b?.asset || "").toUpperCase();
      if (!asset) continue;
      const free = Number(b?.free ?? 0);
      const locked = Number(b?.locked ?? 0);
      const total = Number(b?.total ?? (free + locked));
      rows.push({ asset, total, available: free, locked, type: "SPOT" });
    }
  }

  if (useFutures) {
    for (const b of balanceCache.futures || []) {
      const asset = String(b?.asset || "").toUpperCase();
      if (!asset) continue;
      const total = Number(b?.balance ?? 0);
      const available = Number(b?.available ?? 0);
      rows.push({ asset, total, available, locked: null, type: "VADELİ" });
    }
  }

  return rows;
}

function renderBalancePanel() {
  const listBox = $("balanceListBox");
  if (!listBox) return;
  const header = $("balanceHeader");
  if (header) {
    header.innerHTML = `
      <div>Varlık</div>
      <div>Toplam</div>
      <div>Kullanılabilir</div>
      <div>Tür</div>
    `;
  }

  const type = $("balanceType")?.value || "all";
  const showZero = $("balanceShowZero")?.checked === true;
  const query = normalizeQuery($("balanceSearch")?.value);

  let rows = buildBalanceRows(type);
  const totalRows = rows.length;
  if (!showZero) {
    rows = rows.filter((r) => Math.abs(Number(r.total || 0)) > 0);
  }
  if (query) {
    rows = rows.filter((r) => r.asset.includes(query));
  }
  rows.sort((a, b) => Number(b.total || 0) - Number(a.total || 0));

  const view = rows.slice(0, MAX_ASSET_ITEMS);
  listBox.innerHTML = "";
  if (!view.length) {
    const empty = document.createElement("div");
    empty.className = "asset-empty";
    empty.textContent = "Bakiye bulunamadı";
    listBox.appendChild(empty);
  } else {
    const frag = document.createDocumentFragment();
    for (const row of view) {
      const lockedText = Number.isFinite(row.locked) && row.locked > 0
        ? `<div class="balance-sub">Kilitli: ${formatQty(row.locked)}</div>`
        : "";
      const el = document.createElement("div");
      el.className = "balance-row";
      el.innerHTML = `
        <div>${row.asset}</div>
        <div>${formatQty(row.total)}${lockedText}</div>
        <div>${formatQty(row.available)}</div>
        <div class="balance-type">${row.type}</div>
      `;
      frag.appendChild(el);
    }
    listBox.appendChild(frag);
  }

  const count = $("balanceCount");
  if (count) {
    const shown = view.length;
    const filteredTotal = rows.length;
    const clip = filteredTotal > shown ? ` | Gösterilen: ${shown}/${filteredTotal}` : ` | Gösterilen: ${shown}`;
    count.textContent = `Toplam: ${totalRows}${clip}`;
  }
}

async function refreshAssetCatalog(force = false) {
  const meta = $("assetsMeta");
  if (meta) meta.textContent = force ? "Güncelleniyor..." : "Yükleniyor...";
  try {
    const result = await ipcRenderer.invoke("market:assets", { force });
    if (!result?.ok) {
      throw new Error(result?.error || "Bilinmeyen hata");
    }

    assetCatalog = {
      spotSymbols: result?.spotSymbols || [],
      futuresSymbols: result?.futuresSymbols || [],
      coins: result?.coins || [],
      ts: result?.updatedAt || Date.now()
    };

    if (meta) meta.textContent = `son güncelleme: ${new Date(assetCatalog.ts).toLocaleTimeString()}`;
    renderSymbolPanel();
    renderCoinPanel();
  } catch (err) {
    if (meta) meta.textContent = "güncelleme hatası";
    const listBox = $("symbolListBox");
    if (listBox) {
      listBox.innerHTML = "";
      const empty = document.createElement("div");
      empty.className = "asset-empty";
      empty.textContent = "Varlık listesi alınamadı";
      listBox.appendChild(empty);
    }
  }
}

async function refreshBalances() {
  const hint = $("balanceHint");
  if (hint) hint.textContent = "Bakiye yükleniyor...";
  try {
    const result = await ipcRenderer.invoke("account:balances");
    if (!result?.ok) {
      balanceCache = { spot: [], futures: [], ts: 0, errors: result?.errors || {} };
      if (hint) hint.textContent = result?.error || "Bakiye alınamadı";
      renderBalancePanel();
      return;
    }

    balanceCache = {
      spot: result?.spot || [],
      futures: result?.futures || [],
      ts: result?.updatedAt || Date.now(),
      errors: result?.errors || {}
    };

    renderBalancePanel();

    const errors = [];
    if (balanceCache.errors?.spot) errors.push(`Spot hata: ${balanceCache.errors.spot}`);
    if (balanceCache.errors?.futures) errors.push(`Vadeli hata: ${balanceCache.errors.futures}`);
    if (hint) {
      hint.textContent = errors.length
        ? errors.join(" | ")
        : `son güncelleme: ${new Date(balanceCache.ts).toLocaleTimeString()}`;
    }
  } catch (err) {
    if (hint) hint.textContent = "Bakiye alınamadı";
  }
}

function setupAssetHandlers() {
  const btnRefreshAssets = $("btnRefreshAssets");
  const btnCloseAssets = $("btnCloseAssets");
  const symbolTypeSelect = $("symbolType");
  const symbolSearchInput = $("symbolSearch");
  const coinSearchInput = $("coinSearch");
  const balanceTypeSelect = $("balanceType");
  const balanceSearchInput = $("balanceSearch");
  const balanceShowZeroCheck = $("balanceShowZero");

  if (btnRefreshAssets) {
    btnRefreshAssets.onclick = () => {
      refreshAssetCatalog(true);
      refreshBalances();
    };
  }

  if (btnCloseAssets) {
    btnCloseAssets.onclick = () => window.close();
  }

  if (symbolTypeSelect) {
    symbolTypeSelect.onchange = () => renderSymbolPanel();
  }

  if (symbolSearchInput) {
    symbolSearchInput.oninput = () => renderSymbolPanel();
  }

  if (coinSearchInput) {
    coinSearchInput.oninput = () => renderCoinPanel();
  }

  if (balanceTypeSelect) {
    balanceTypeSelect.onchange = () => renderBalancePanel();
  }

  if (balanceSearchInput) {
    balanceSearchInput.oninput = () => renderBalancePanel();
  }

  if (balanceShowZeroCheck) {
    balanceShowZeroCheck.onchange = () => renderBalancePanel();
  }
}

window.addEventListener("DOMContentLoaded", () => {
  setupAssetHandlers();
  refreshAssetCatalog();
  refreshBalances();
});
