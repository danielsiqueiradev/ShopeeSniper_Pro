/**
 * ShopeeSniper Pro — background service worker (MV3)
 *
 * - SSP_INGEST: manda payload pro FastAPI (/ingest/payload) e/ou direto
 *   pro Supabase RPC ingest_shopee_batch.
 * - SSP_DELTA: busca delta de vendas 24h na view vw_sales_by_date_velocity.
 * - SSP_DOWNLOAD: baixa mídia do produto sem marca d'água.
 *
 * Configurar em chrome.storage.local (DevTools > Application ou options page):
 *   backendUrl   (default http://localhost:8000)
 *   backendApiKey  (opcional — X-API-Key do FastAPI)
 *   supabaseUrl, supabaseKey  (opcional — push direto pro RPC)
 */

// supabaseUrl/supabaseKey = projeto + anon key (pública por design; a
// proteção real é o RLS + RPC SECURITY DEFINER). Sobrescrevíveis via
// chrome.storage.local se precisar apontar pra outro projeto.
importScripts('search_sales.js');

const DEFAULTS = {
  backendUrl: 'http://localhost:8000',
  supabaseUrl: 'https://uiaryvsqcaevatfkxuop.supabase.co',
  supabaseKey: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InVpYXJ5dnNxY2FldmF0Zmt4dW9wIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTE5MzAwMDMsImV4cCI6MjEwNzUwNjAwM30.FmfaMw2e0UgViAhzIPapCxlnNDizq_ajx6tdXjccElY'
};

async function cfg() {
  const c = await chrome.storage.local.get(['backendUrl', 'backendApiKey', 'supabaseUrl', 'supabaseKey']);
  return Object.assign({}, DEFAULTS, c);
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return;

  if (msg.type === 'SSP_SWEEP_CONTEXT') {
    withSweep(async () => {
      const active = (await chrome.storage.session.get(SWEEP_KEY))[SWEEP_KEY];
      sendResponse({ shopId: sweepSenderShop(active, sender) });
    }).catch((e) => { logSweepError(e); sendResponse({ shopId: null }); });
    return true;
  }

  if (msg.type === 'SSP_SWEEP_PDP_CONTEXT') {
    withSweep(async () => {
      const active = (await chrome.storage.session.get(SWEEP_KEY))[SWEEP_KEY];
      sendResponse({ allowed: isSweepPdpSender(active, sender) });
    }).catch((e) => { logSweepError(e); sendResponse({ allowed: false }); });
    return true;
  }

  if (msg.type === 'SSP_SWEEP_OBSERVED') {
    withSweep(() => recordSweepObservation(msg, sender))
      .then(() => sendResponse({ ok: true }))
      .catch((e) => { logSweepError(e); sendResponse({ ok: false }); });
    return true;
  }

  if (msg.type === 'SSP_INGEST') {
    ingest(msg.route, msg.payload, sender).catch(() => {});
    return; // fire & forget
  }

  if (msg.type === 'SSP_INGEST_ITEMS') {
    // itens já normalizados pelo overlay (API + SSR + DOM)
    ingestItems(msg.items || [], sender).catch(() => {});
    return;
  }

  if (msg.type === 'SSP_DELTA') {
    fetchDelta(msg.itemid)
      .then((sales) => sendToTab(sender.tab && sender.tab.id, {
        type: 'SSP_DELTA_RESULT', itemid: msg.itemid, sales
      }))
      .catch(() => sendToTab(sender.tab && sender.tab.id, {
        type: 'SSP_DELTA_RESULT', itemid: msg.itemid, sales: null
      }));
    return;
  }

  if (msg.type === 'SSP_DOWNLOAD') {
    chrome.downloads.download({ url: msg.url, filename: msg.filename })
      .catch(() => {});
    return;
  }

  if (msg.type === 'SSP_TRACK') {
    // upsert/delete de item trackado no Supabase (sync entre PCs)
    syncTrack(msg.item).catch(() => {});
    return;
  }

  if (msg.type === 'SSP_TRACK_LIST') {
    fetchTracked()
      .then((list) => sendToTab(sender.tab && sender.tab.id, {
        type: 'SSP_TRACK_RESULT', items: list
      }))
      .catch(() => sendToTab(sender.tab && sender.tab.id, {
        type: 'SSP_TRACK_RESULT', items: null
      }));
    return;
  }

  if (msg.type === 'SSP_TRACK_STATS') {
    fetchTrackedStats(msg.itemids || [])
      .then((stats) => sendToTab(sender.tab && sender.tab.id, {
        type: 'SSP_TRACK_STATS_RESULT', stats
      }))
      .catch(() => sendToTab(sender.tab && sender.tab.id, {
        type: 'SSP_TRACK_STATS_RESULT', stats: {}
      }));
    return;
  }

  if (msg.type === 'SSP_TRACK_SCORES') {
    // scores de oportunidade dos trackados — alimenta o "🧹 Limpar fracos"
    const itemids = msg.itemids || [];
    fetchBreachScores(itemids)
      .then((scores) => sendToTab(sender.tab && sender.tab.id, {
        type: 'SSP_TRACK_SCORES_RESULT', scores, itemids
      }))
      .catch(() => sendToTab(sender.tab && sender.tab.id, {
        type: 'SSP_TRACK_SCORES_RESULT', scores: null
      }));
    return;
  }

  if (msg.type === 'SSP_ITEM_STATS') {
    // último snapshot do item — completa o ⚔️ Plano da PDP com os
    // campos que o pdp/get_pc não traz (sold_30d, stock, rating)
    fetchLatestSnapshot(msg.itemid)
      .then((stats) => sendToTab(sender.tab && sender.tab.id, {
        type: 'SSP_ITEM_STATS_RESULT', itemid: msg.itemid, stats
      }))
      .catch(() => sendToTab(sender.tab && sender.tab.id, {
        type: 'SSP_ITEM_STATS_RESULT', itemid: msg.itemid, stats: null
      }));
    return;
  }

  if (msg.type === 'SSP_OPEN_TABS') {
    // ritual diário do 📌: abre cada PDP em aba de fundo com delay —
    // chrome.tabs.create ignora popup blocker, e o espaçamento deixa a
    // página carregar get_pc antes da próxima abrir (gentil c/ anti-bot)
    (msg.urls || []).slice(0, 20).forEach((u, i) => {
      setTimeout(() => {
        chrome.tabs.create({ url: u, active: false }).catch(() => {});
      }, i * 1200);
    });
    return;
  }
});

function sendToTab(tabId, message) {
  if (tabId) chrome.tabs.sendMessage(tabId, message).catch(() => {});
}

// ---- varredura em background: o dashboard manda a fila de páginas e o
// SW dirige UMA aba inativa pelas URLs — roda com o navegador todo em
// segundo plano, sem depender de página visível aberta
const SWEEP_KEY = 'ssp_sweep';
const SWEEP_SEARCH_HISTORY_KEY = 'ssp_sweep_search_history';
const SWEEP_REPORT_KEY = 'ssp_sweep_report';
const SWEEP_TAB_HASH = '#ssp-sweep';
let sweepWork = Promise.resolve();

function withSweep(work) {
  const next = sweepWork.then(work);
  sweepWork = next.catch(() => {});
  return next;
}

async function sweepUrls() {
  const data = await chrome.storage.local.get(SWEEP_KEY);
  return data[SWEEP_KEY] || [];
}

async function ensureSweepAlarm() {
  if (!(await chrome.alarms.get(SWEEP_KEY))) {
    await chrome.alarms.create(SWEEP_KEY, { periodInMinutes: 0.5 });
  }
}

async function sweepStep() {
  const urls = await sweepUrls();
  // IDs de abas valem só na sessão atual do Chrome.
  const data = await chrome.storage.session.get(SWEEP_KEY);
  const active = data[SWEEP_KEY];
  let tab = active && await chrome.tabs.get(active.tabId).catch(() => null);
  if (!tab && urls.length) {
    const restored = await chrome.tabs.query({});
    tab = restored.find((t) => [t.url, t.pendingUrl]
      .some((url) => isSweepUrl(url) && url.endsWith(SWEEP_TAB_HASH)));
  }
  if (urls.length && tab && !tab.discarded && active?.tabId === tab.id && active.url === urls[0]) {
    const elapsed = Date.now() - active.openedAt;
    if (elapsed < 8000 || (tab.status === 'loading' && elapsed < 90000)) return;
    if (active.observations) await finishSweepSearch(active);
    urls.shift();
    if (urls.length) await chrome.storage.local.set({ [SWEEP_KEY]: urls });
  }
  if (!urls.length) {
    if (tab) await chrome.tabs.remove(tab.id).catch(() => {});
    await chrome.storage.session.remove(SWEEP_KEY);
    await chrome.storage.local.remove(SWEEP_KEY);
    await chrome.alarms.clear(SWEEP_KEY);
    return;
  }
  const url = new URL(urls[0]);
  url.hash = SWEEP_TAB_HASH;
  let tabId;
  if (!tab) {
    tabId = (await chrome.tabs.create({ url: url.href, active: false })).id;
  } else {
    tabId = tab.id;
    if (tab.url === url.href) await chrome.tabs.reload(tabId);
    else await chrome.tabs.update(tabId, { url: url.href });
  }
  const activePage = { url: urls[0], tabId, openedAt: Date.now() };
  if (isSweepSearchUrl(activePage.url)) {
    const report = (await chrome.storage.local.get(SWEEP_REPORT_KEY))[SWEEP_REPORT_KEY];
    const ids = report?.targets[activePage.url];
    if (ids) activePage.observations = {
      seen: Object.fromEntries(ids.map((id) => [id, 0])), routes: [], errors: [], httpErrors: [], listening: false
    };
  }
  await chrome.storage.session.set({ [SWEEP_KEY]: activePage });
}

function sweepSenderShop(active, sender) {
  if (!active?.observations || sender.tab?.id !== active.tabId || sender.frameId !== 0 ||
      (active.documentId && sender.documentId !== active.documentId)) return null;
  const expected = new URL(active.url);
  expected.hash = SWEEP_TAB_HASH;
  const shopId = expected.pathname.split('/')[2];
  if (sender.url === expected.href) return shopId;
  if (!isSweepUrl(sender.url)) return null;
  const landed = new URL(sender.url);
  if (landed.origin === expected.origin && landed.pathname === '/search' &&
      (!landed.hash || landed.hash === SWEEP_TAB_HASH) &&
      (landed.search === '?shop=' + shopId + '&sortBy=sales' ||
       landed.search === '?sortBy=sales&shop=' + shopId)) return shopId;
  return null;
}

function isSweepPdpSender(active, sender) {
  if (!active || sender.tab?.id !== active.tabId || sender.frameId !== 0) return false;
  const expected = sweepPdpKey(active.url);
  return Boolean(expected && expected === sweepPdpKey(sender.url));
}

function sweepPdpKey(value) {
  if (!isSweepUrl(value)) return null;
  const url = new URL(value);
  const ids = url.pathname.match(/^\/product\/(\d+)\/(\d+)\/?$/) ||
    url.pathname.match(/^\/[^/]+-i\.(\d+)\.(\d+)\/?$/);
  return ids ? url.origin + '/' + ids[1] + '/' + ids[2] : null;
}

async function sweepPdpTargetItemId(sender) {
  if (!sender?.tab?.id || sender.frameId !== 0) return null;
  const active = (await chrome.storage.session?.get?.(SWEEP_KEY))?.[SWEEP_KEY];
  if (isSweepPdpSender(active, sender)) {
    const key = sweepPdpKey(active.url);
    return key ? key.split('/').pop() : null;
  }
  if (!active && typeof sender.url === 'string' && sender.url.endsWith(SWEEP_TAB_HASH)) {
    const senderKey = sweepPdpKey(sender.url);
    if (!senderKey) return null;
    const urls = await sweepUrls();
    if (urls.length && sweepPdpKey(urls[0]) === senderKey) {
      return senderKey.split('/').pop();
    }
  }
  return null;
}

async function recordSweepObservation(msg, sender) {
  const active = (await chrome.storage.session.get(SWEEP_KEY))[SWEEP_KEY];
  if (!sweepSenderShop(active, sender)) return;
  active.documentId = sender.documentId;

  const { seen, routes, errors } = active.observations;
  for (const item of Array.isArray(msg.items) ? msg.items : []) {
    const id = String(item?.id);
    if (!Object.hasOwn(seen, id)) continue;
    const sales = soldFields(item);
    const hasMonthly = sales.sold_30_days != null || sales.sold_30_days_floor != null;
    const level = hasMonthly ? 3 : sales.historical_sold != null ? 2 : 1;
    seen[id] = Math.max(seen[id], level);
    if (msg.route === SEARCH_ITEMS_ROUTE && item.searchSalesFields && typeof item.searchSalesFields === 'object') {
      const fields = active.observations.searchSalesFields ||= {};
      Object.assign(fields[id] ||= {}, cleanSearchSaleFields(item.searchSalesFields));
    }
  }
  if (typeof msg.route === 'string' && /^\/api\/[\w/.-]{1,150}$/.test(msg.route)) {
    if (!routes.includes(msg.route)) routes.push(msg.route);
    if (msg.unreadable === true) {
      const unreadableRoutes = active.observations.unreadableRoutes ||= [];
      if (!unreadableRoutes.includes(msg.route)) unreadableRoutes.push(msg.route);
    }
  }
  if (Number.isSafeInteger(msg.error) && msg.error > 0 && !errors.includes(msg.error)) errors.push(msg.error);
  if (Number.isSafeInteger(msg.httpError) && msg.httpError >= 400 && msg.httpError <= 599) {
    const httpErrors = active.observations.httpErrors ||= [];
    if (!httpErrors.includes(msg.httpError)) httpErrors.push(msg.httpError);
  }
  if (msg.listingResult === 'items' || (msg.listingResult === 'empty' && !active.observations.listingResult)) {
    active.observations.listingResult = msg.listingResult;
  }
  active.observations.listening = true;
  await chrome.storage.session.set({ [SWEEP_KEY]: active });
}

async function finishSweepSearch(active) {
  const report = (await chrome.storage.local.get(SWEEP_REPORT_KEY))[SWEEP_REPORT_KEY];
  if (!report || !Object.hasOwn(report.targets, active.url)) return;
  report.results[active.url] = active.observations;
  await chrome.storage.local.set({ [SWEEP_REPORT_KEY]: report });
}

function isSweepUrl(value) {
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname === 'shopee.com.br';
  } catch (e) { return false; }
}

function isSweepSearchUrl(value) {
  if (!isSweepUrl(value)) return false;
  const url = new URL(value);
  return /^\/shop\/[1-9]\d*\/search$/.test(url.pathname) &&
    value === 'https://shopee.com.br' + url.pathname + '?sortBy=sales';
}

async function nextSweepSearchBatch(urls, prioritizeSelection) {
  const day = new Date(Date.now()).toISOString().slice(0, 10);
  const data = await chrome.storage.local.get(SWEEP_SEARCH_HISTORY_KEY);
  const history = data[SWEEP_SEARCH_HISTORY_KEY];
  const attempted = new Set(history?.day === day ? history.urls : []);
  const pending = urls.filter((url) => !attempted.has(url));
  const eligible = new Set(urls);
  const tried = [...attempted].filter((url) => eligible.has(url));
  const ordered = prioritizeSelection ? pending.concat(tried) : pending.length ? pending : tried;
  const batch = ordered.slice(0, 20);
  batch.forEach((url) => {
    attempted.delete(url);
    attempted.add(url);
  });
  return { batch, history: { day, urls: [...attempted] } };
}

async function sweepStart(requested, search = false, targets, prioritizeSelection = false) {
  const current = await sweepUrls();
  if (current.length) {
    await ensureSweepAlarm();
    return { urls: current, busy: true };
  }
  const urls = [...new Set(requested.filter(search ? isSweepSearchUrl : isSweepUrl))];
  if (!urls.length) return { urls };
  const { batch, history } = search ? await nextSweepSearchBatch(urls, prioritizeSelection) : { batch: urls };
  await ensureSweepAlarm();
  const values = { [SWEEP_KEY]: batch };
  if (history) {
    values[SWEEP_SEARCH_HISTORY_KEY] = history;
    values[SWEEP_REPORT_KEY] = {
      targets: Object.fromEntries(batch.map((url) => {
        const ids = targets?.[url];
        return [url, Array.isArray(ids) ? [...new Set(ids.filter((id) =>
          typeof id === 'string' && /^\d{1,19}$/.test(id)))] : []];
      })),
      results: {}
    };
  }
  await chrome.storage.local.set(values);
  await sweepStep().catch(logSweepError);
  return { urls: batch };
}

function logSweepError(e) {
  console.warn('[ShopeeSniper BG] varredura:', e);
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === SWEEP_KEY) withSweep(sweepStep).catch(logSweepError);
});

function isDiagnosticDashboard(value) {
  try {
    const url = new URL(value);
    return url.origin === 'https://danielsiqueiradev.github.io' &&
      /^\/ShopeeSniper_Pro\/apps\/dashboard\/(?:index\.html)?$/.test(url.pathname);
  } catch (e) { return false; }
}

// mensagem externa: só o dashboard (GitHub Pages / localhost) chama
chrome.runtime.onMessageExternal.addListener((msg, sender, sendResponse) => {
  if (!msg) return;
  let work;
  if (msg.type === 'SSP_SWEEP' && Array.isArray(msg.urls)) {
    work = () => sweepStart(msg.urls);
  } else if (msg.type === 'SSP_SWEEP_SEARCH' && Array.isArray(msg.urls)) {
    work = () => sweepStart(msg.urls, true, msg.targets, msg.prioritizeSelection === true);
  } else if (msg.type === 'SSP_SWEEP_STATUS') {
    work = async () => ({
      urls: await sweepUrls(),
      report: isDiagnosticDashboard(sender.url)
        ? (await chrome.storage.local.get(SWEEP_REPORT_KEY))[SWEEP_REPORT_KEY] : undefined
    });
  } else {
    return;
  }
  withSweep(work)
    .then(({ urls, busy, report }) => sendResponse({ ok: !busy, busy: Boolean(busy), queued: urls.length, urls, report }))
    .catch((e) => { logSweepError(e); sendResponse({ ok: false }); });
  return true;
});

// Alarmes podem não sobreviver ao reinício do Chrome.
function restoreSweepAlarm() {
  withSweep(async () => {
    if ((await sweepUrls()).length) await ensureSweepAlarm();
  }).catch(logSweepError);
}

chrome.runtime.onStartup.addListener(restoreSweepAlarm);
chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === 'install' || reason === 'update') {
    withSweep(() => chrome.storage.local.remove(SWEEP_SEARCH_HISTORY_KEY)).catch(logSweepError);
  }
});
restoreSweepAlarm();

// backend FastAPI é opcional (Supabase direto basta). Quando offline,
// pausa 60s entre sondas — evita spam de "Failed to fetch" na Network
let backendDownUntil = 0;
async function postBackend(body, config) {
  if (Date.now() < backendDownUntil) return;
  const c = config || await cfg();
  const headers = { 'Content-Type': 'application/json' };
  if (c.backendApiKey) headers['X-API-Key'] = c.backendApiKey;
  try {
    await fetch(`${c.backendUrl}/ingest/payload`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ ...body, price_unit: 'brl' })
    });
  } catch (e) {
    backendDownUntil = Date.now() + 60000;
  }
}

async function ingest(route, payload, sender) {
  const c = await cfg();
  const pdpTargetId = await sweepPdpTargetItemId(sender);
  let items = extractForRpc(payload, route);
  let backendRoute = route;
  let backendPayload = payload;
  if (pdpTargetId) {
    items = items.filter((i) => String(i.itemid) === pdpTargetId);
    if (!items.length) return;
    backendRoute = 'overlay/normalized-items';
    backendPayload = { items };
  } else if (route === SEARCH_ITEMS_ROUTE) {
    const data = payload?.data || payload;
    if (Array.isArray(data?.items)) {
      const normalized = { ...data, items: data.items.map((i) => searchCardItem(i, isPdpShape)).filter(Boolean) };
      backendPayload = payload.data ? { ...payload, data: normalized } : normalized;
    }
  }
  const backend = postBackend({
    route: backendRoute, payload: backendPayload,
    captured_at: Date.now() / 1000
  }, c);
  const snapshots = c.supabaseUrl && c.supabaseKey ? writeSnapshots(c, items) : Promise.resolve();
  await Promise.all([backend, snapshots]);
}

function stockFromInfo(si) {
  if (!si || typeof si !== 'object') return null;
  for (const k of ['total', 'total_stock', 'available_stock', 'stock']) {
    const v = scalar(si[k], 0);
    if (v != null && v >= 0) return v;
  }
  for (const list of [si.seller_stock, si.shopee_stock, si.stock_list]) {
    if (!Array.isArray(list) || !list.length) continue;
    let sum = 0, found = false;
    for (const entry of list) {
      const v = scalar(entry?.stock, 0);
      if (v != null && v >= 0) { sum += v; found = true; }
    }
    if (found) return sum;
  }
  return null;
}

function modelStock(m) {
  if (!m || typeof m !== 'object') return null;
  for (const k of ['stock', 'normal_stock', 'available_stock', 'total_stock']) {
    const v = scalar(m[k], 0);
    if (v != null && v >= 0) return v;
  }
  return stockFromInfo(m.stock_info);
}

function normalizeModels(models) {
  if (!Array.isArray(models)) return models;
  return models.map((m) => {
    if (!m || typeof m !== 'object') return m;
    const s = modelStock(m);
    return s != null && m.stock == null ? { ...m, stock: s } : m;
  });
}

function itemStock(i) {
  const direct = modelStock(i);
  if (direct != null) return direct;
  if (!Array.isArray(i.models) || !i.models.length) return null;
  let sum = 0, found = false;
  for (const m of i.models) {
    const v = modelStock(m);
    if (v != null) { sum += v; found = true; }
  }
  return found ? sum : null;
}

// PDP (item/get, pdp/get_pc) traz `sold` = acumulado total; listagens
// trazem `sold` = mês. Realoca antes de gravar: acumulado vai pra
// historical_sold, nunca pra sold_30_days.
function isPdpShape(i) {
  return !!(i.models || i.description || i.attributes || i.item_status);
}
function soldFields(i) {
  var sold = scalar(i.sold, 0), s30 = scalar(i.sold_30_days, 0),
      hist = scalar(i.historical_sold, 0);
  if (sold != null && hist > 0 && sold >= hist * 0.9) {
    sold = null;                    // sold era o acumulado duplicado
  } else if (sold != null && hist == null && isPdpShape(i)) {
    hist = sold; sold = null;       // PDP sem campo explícito
  }
  // `sold` aqui já é garantidamente mensal — pode fundir com s30
  const exact = s30 != null ? s30 : sold;
  const floor = i.sold_30_days_floor;
  return {
    sold_30_days: exact,
    sold_30_days_floor: exact == null && Number.isInteger(floor) && floor >= 0 && floor <= 2147483647
      ? floor : null,
    historical_sold: hist
  };
}

function extractForRpc(p, route) {
  const data = (p && p.data) || p || {};
  let list = [];
  if (Array.isArray(data.items)) {
    list = route === SEARCH_ITEMS_ROUTE
      ? data.items.map((i) => searchCardItem(i, isPdpShape))
      : data.items.map((i) => i.item_basic || i);
  } else if (data.item) {
    const review = data.product_review && typeof data.product_review === 'object' ? data.product_review : null;
    const item = { ...data.item };
    if (item.historical_sold == null && review?.historical_sold != null) {
      item.historical_sold = review.historical_sold;
    }
    if (review && (item.item_rating?.rating_star == null || item.item_rating?.rating_count == null)) {
      item.item_rating = {
        ...item.item_rating,
        rating_star: item.item_rating?.rating_star ?? review.rating_star,
        rating_count: item.item_rating?.rating_count ?? review.total_rating_count
      };
    }
    list = [item];
  } else if (data.itemid || data.item_id) {
    list = [data];
  }

  return list.filter((i) => i && (i.itemid || i.item_id)).map((i) => ({
    itemid: i.itemid || i.item_id,
    shopid: i.shopid || i.shop_id,
    name: i.name,
    ctime: i.ctime,
    catid: i.catid,
    image: i.image,
    price: i.price,
    stock: itemStock(i),
    ...soldFields(i),
    rating_star: (i.item_rating || {}).rating_star,
    rating_count: (i.item_rating || {}).rating_count,
    models: normalizeModels(i.models)
  }));
}

// Shopee manda alguns campos numéricos como array — o RPC faz cast
// pra INTEGER/BIGINT e explode. Normaliza aqui antes de enviar.
function scalar(v, idx) {
  if (Array.isArray(v)) v = v[idx];
  if (v === undefined || v === null || v === '') return null;
  var n = Number(v);
  return isNaN(n) ? null : n;
}

function mapForRpc(i) {
  return {
    itemid: i.itemid || i.item_id,
    shopid: scalar(i.shopid || i.shop_id, 0),
    name: i.name,
    ctime: scalar(i.ctime, 0),
    catid: scalar(i.catid, i.catid && i.catid.length - 1), // path → folha
    image: i.image,
    price: scalar(i.price || i.price_min, 0),
    stock: itemStock(i),
    ...soldFields(i),
    rating_star: scalar((i.item_rating || {}).rating_star || i.rating_star, 0),
    rating_count: scalar((i.item_rating || {}).rating_count || i.rating_count, 0),
    models: normalizeModels(i.models)
  };
}

async function ingestItems(items, sender) {
  const pdpTargetId = await sweepPdpTargetItemId(sender);
  let mapped = items.map(mapForRpc).filter((i) => i.itemid);
  if (pdpTargetId) mapped = mapped.filter((i) => String(i.itemid) === pdpTargetId);
  if (!mapped.length) return;
  const c = await cfg();

  console.log(`[ShopeeSniper BG] ingest de ${mapped.length} itens`);

  const backend = postBackend({
    route: 'overlay/normalized-items',
    payload: { items: mapped },
    captured_at: Date.now() / 1000
  }, c);
  await Promise.all([backend, writeSnapshots(c, mapped)]);
}

async function writeSnapshots(c, items) {
  if (!c.supabaseUrl || !c.supabaseKey || !items.length) return;
  try {
    const r = await fetch(`${c.supabaseUrl}/rest/v1/rpc/ingest_shopee_batch`, {
      method: 'POST',
      headers: {
        'apikey': c.supabaseKey,
        'Authorization': `Bearer ${c.supabaseKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ payload: { items } })
    });
    if (!r.ok) console.warn(`[ShopeeSniper BG] supabase RPC → ${r.status}`);
  } catch (e) {
    console.warn('[ShopeeSniper BG] supabase RPC falhou');
  }
}

// 📌 tracking: upsert/delete na tabela tracked_items (sync entre PCs)
async function syncTrack(item) {
  const c = await cfg();
  if (!c.supabaseUrl || !c.supabaseKey || !item || !item.itemid) return;
  const headers = {
    'apikey': c.supabaseKey,
    'Authorization': `Bearer ${c.supabaseKey}`,
    'Content-Type': 'application/json'
  };
  if (item.tracked) {
    await fetch(`${c.supabaseUrl}/rest/v1/tracked_items`, {
      method: 'POST',
      headers: { ...headers, 'Prefer': 'resolution=merge-duplicates' },
      body: JSON.stringify({
        item_id: Number(item.itemid),
        shop_id: item.shopid ? Number(item.shopid) : null,
        name: item.name || null,
        ...(item.ean ? { ean: item.ean } : {}),
        updated_at: new Date().toISOString()
      })
    }).then((r) => {
      if (!r.ok) console.log('[ShopeeSniper BG] track upsert → ' + r.status);
    }).catch(() => {});
  } else {
    await fetch(`${c.supabaseUrl}/rest/v1/tracked_items?item_id=eq.${item.itemid}`, {
      method: 'DELETE',
      headers
    }).catch(() => {});
  }
}

async function fetchTracked() {
  const c = await cfg();
  if (!c.supabaseUrl || !c.supabaseKey) return null;
  const r = await fetch(
    `${c.supabaseUrl}/rest/v1/tracked_items?select=item_id,shop_id,name,ean,created_at&order=created_at.desc`,
    { headers: { 'apikey': c.supabaseKey, 'Authorization': `Bearer ${c.supabaseKey}` } }
  );
  if (!r.ok) return null;
  return r.json();
}

// GET com in.(...) estoura o limite de URL do PostgREST com ~300 ids —
// divide em lotes de 100 e junta os resultados
async function fetchInBatches(table, tail, ids, mapRow, requireComplete = false) {
  const c = await cfg();
  if (!ids.length) return {};
  if (!c.supabaseUrl || !c.supabaseKey) return requireComplete ? null : {};
  const out = {};
  for (let i = 0; i < ids.length; i += 100) {
    const inList = ids.slice(i, i + 100).map(encodeURIComponent).join(',');
    const url = `${c.supabaseUrl}/rest/v1/${table}` +
                `?item_id=in.(${inList})&${tail}`;
    try {
      const r = await fetch(url, {
        headers: { 'apikey': c.supabaseKey,
                   'Authorization': `Bearer ${c.supabaseKey}` }
      });
      if (!r.ok) {
        console.log(`[ShopeeSniper BG] ${table} → ${r.status}`);
        if (requireComplete) return null;
        continue;
      }
      (await r.json()).forEach((row) => mapRow(row, out));
    } catch (e) {
      if (requireComplete) return null;
    }
  }
  return out;
}

// stats do último snapshot de cada item trackado — alimenta o
// ranking do painel 📌 (ordena por sold_30_days)
async function fetchTrackedStats(ids) {
  return fetchInBatches(
    'product_daily_snapshots',
    'select=item_id,price,sold_30_days,historical_sold,rating_star,stock,snapshot_date' +
      '&order=item_id,snapshot_date.desc&limit=2000',
    ids,
    (row, out) => { if (!out[row.item_id]) out[row.item_id] = row; }
  );
}

// último snapshot de um item — usado pelo drawer da PDP pra mostrar
// sold_30d/stock quando o payload da página não traz
async function fetchLatestSnapshot(itemid) {
  const c = await cfg();
  if (!c.supabaseUrl || !c.supabaseKey || !itemid) return null;
  const url = `${c.supabaseUrl}/rest/v1/product_daily_snapshots?item_id=eq.${encodeURIComponent(itemid)}`;
  const latest = '&order=snapshot_date.desc&limit=1';
  const headers = { 'apikey': c.supabaseKey, 'Authorization': `Bearer ${c.supabaseKey}` };
  const r = await fetch(
    url + '&select=price,sold_30_days,stock,rating_star,historical_sold,snapshot_date' + latest,
    { headers }
  );
  if (!r.ok) return null;
  const [snapshot] = await r.json();
  if (!snapshot || snapshot.historical_sold != null) return snapshot || null;
  try {
    const history = await fetch(url + '&select=historical_sold&historical_sold=not.is.null' + latest, { headers });
    if (history.ok) {
      const [found] = await history.json();
      if (found) return { ...snapshot, historical_sold: found.historical_sold };
    }
  } catch {
    return snapshot;
  }
  return snapshot;
}

// opportunity_score + sinal de cada item trackado (vw_breach_opportunities)
async function fetchBreachScores(ids) {
  return fetchInBatches(
    'vw_breach_opportunities',
    'select=item_id,opportunity_score,sinal',
    ids,
    (row, out) => { out[row.item_id] = row; },
    true
  );
}

async function fetchDelta(itemid) {
  const c = await cfg();
  if (!c.supabaseUrl || !c.supabaseKey) return null;
  const url = `${c.supabaseUrl}/rest/v1/vw_sales_by_date_velocity` +
    `?item_id=eq.${itemid}&order=snapshot_date.desc&limit=1`;
  const resp = await fetch(url, {
    headers: { 'apikey': c.supabaseKey, 'Authorization': `Bearer ${c.supabaseKey}` }
  });
  if (!resp.ok) return null;
  const rows = await resp.json();
  if (!rows.length || rows[0].sales_on_date == null) return null;
  // normaliza por dias decorridos — coleta irregular não pode inflar o 24h
  const days = rows[0].days_since_prev || 1;
  return Math.round(rows[0].sales_on_date / days);
}
