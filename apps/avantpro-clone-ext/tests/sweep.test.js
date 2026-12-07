const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');

const background = 'const importScripts = () => {};\n' +
  readFileSync(path.join(__dirname, '../src/search_sales.js'), 'utf8') + '\n' +
  readFileSync(path.join(__dirname, '../src/background.js'), 'utf8');
const dashboard = readFileSync(path.join(__dirname, '../../dashboard/index.html'), 'utf8');
const dashboardSweep = dashboard.split('// ---------- varredura: ritual diário direto do site ----------')[1]
  .split('// ---------- UI ----------')[0];
const first = 'https://shopee.com.br/product/1/10';
const second = 'https://shopee.com.br/product/1/20';
const shopListing = (shopId) => 'https://shopee.com.br/shop/' + shopId + '/search?sortBy=sales';
const dashboardUrl = 'https://danielsiqueiradev.github.io/ShopeeSniper_Pro/apps/dashboard/index.html';

function storage() {
  const data = {};
  return {
    get: async (key) => ({ [key]: structuredClone(data[key]) }),
    set: async (values) => Object.assign(data, structuredClone(values)),
    remove: async (key) => { delete data[key]; }
  };
}

function fakeBrowser() {
  const local = storage();
  let session = storage(), alarm, onAlarm, onMessage, onInternal, onInstalled;
  let now = 0, nextTabId = 1;
  const tabs = new Map(), visits = [], reloads = [], requests = [];
  const listen = (capture = () => {}) => ({ addListener: capture });
  function worker(browserRestart = false, restoreTabs = false) {
    if (browserRestart) {
      session = storage();
      alarm = undefined;
      const restored = restoreTabs ? [...tabs.values()] : [];
      tabs.clear();
      restored.forEach((tab) => {
        const id = nextTabId++;
        tabs.set(id, { ...tab, id });
      });
    }
    runInNewContext(background, {
      URL, Date: class extends Date { static now() { return now; } }, console,
      fetch: async (url, init) => {
        requests.push({ url, init });
        return { ok: true, json: async () => ({}) };
      },
      chrome: {
        storage: { local, session },
        runtime: {
          onMessage: listen((fn) => { onInternal = fn; }), onStartup: listen(),
          onInstalled: listen((fn) => { onInstalled = fn; }),
          onMessageExternal: listen((fn) => { onMessage = fn; })
        },
        alarms: {
          onAlarm: listen((fn) => { onAlarm = fn; }),
          get: async () => alarm,
          create: async (name) => { alarm = { name }; },
          clear: async () => { alarm = undefined; }
        },
        tabs: {
          get: async (id) => { if (!tabs.has(id)) throw Error(); return tabs.get(id); },
          query: async () => [...tabs.values()],
          create: async ({ url }) => {
            visits.push(url.split('#')[0]);
            const tab = { id: nextTabId++, status: 'complete', url };
            tabs.set(tab.id, tab);
            return tab;
          },
          update: async (id, { url }) => {
            const tab = tabs.get(id);
            if (tab.url !== url) visits.push(url.split('#')[0]);
            return Object.assign(tab, { url });
          },
          reload: async (id) => {
            reloads.push(id);
            visits.push(tabs.get(id).url.split('#')[0]);
          },
          remove: async (id) => { tabs.delete(id); }
        }
      }
    });
  }
  const message = (data, url = dashboardUrl) => new Promise((resolve) => onMessage(data, { url }, resolve));
  const status = () => message({ type: 'SSP_SWEEP_STATUS' });
  const internal = (data, sender) => {
    const tab = [...tabs.values()].find((t) => t.url.endsWith('#ssp-sweep'));
    return new Promise((resolve) => onInternal(data,
      { tab, frameId: 0, url: tab?.url, ...sender }, resolve));
  };
  const observe = (data, sender) => internal({ type: 'SSP_SWEEP_OBSERVED', ...data }, sender);
  async function tick() {
    now += 30_000;
    if (alarm) onAlarm(alarm);
    return status();
  }
  return { worker, message, status, tick, observe, internal, visits, reloads, tabs, requests,
    installed: (reason) => onInstalled({ reason }), hasAlarm: () => Boolean(alarm) };
}

test('an accepted queue survives worker and browser restarts without skipping the interrupted PDP', async () => {
  const browser = fakeBrowser();
  browser.worker();
  await browser.status();
  assert.equal(browser.hasAlarm(), false);
  assert.deepEqual(browser.visits, []);
  const res = await browser.message({ type: 'SSP_SWEEP', urls: [first, second] });
  assert.equal(res.queued, 2);
  assert.deepEqual(browser.visits, [first]);
  browser.worker();
  assert.equal((await browser.tick()).queued, 1);
  assert.deepEqual(browser.visits, [first, second]);
  browser.worker(true);
  assert.equal((await browser.status()).queued, 1);
  assert.equal(browser.hasAlarm(), true);
  assert.equal((await browser.tick()).queued, 1);
  assert.deepEqual(browser.visits, [first, second, second]);
  assert.equal((await browser.tick()).queued, 0);
  assert.equal(browser.hasAlarm(), false);
  assert.equal(browser.tabs.size, 0);
});

test('a PDP sweep queues and visits all 133 requested product pages', async () => {
  const browser = fakeBrowser();
  browser.worker();
  const urls = Array.from({ length: 133 }, (_, i) => 'https://shopee.com.br/product/1/' + (i + 1));
  const started = await browser.message({ type: 'SSP_SWEEP', urls });
  assert.equal(started.queued, urls.length);
  assert.deepEqual(Array.from(started.urls), urls);
  assert.deepEqual(browser.visits, urls.slice(0, 1));
  for (const _url of urls) await browser.tick();
  assert.equal((await browser.status()).queued, 0);
  assert.deepEqual(browser.visits, urls);
});

test('a restored sweep tab reloads the interrupted PDP and closes without touching an unmarked tab', async () => {
  const browser = fakeBrowser();
  browser.worker();
  await browser.message({ type: 'SSP_SWEEP', urls: [first, second] });
  browser.tabs.set(100, { id: 100, status: 'complete', url: first });
  browser.worker(true, true);
  assert.equal((await browser.status()).queued, 2);
  assert.equal(browser.hasAlarm(), true);
  const restoredIds = [...browser.tabs.keys()];
  assert.equal((await browser.tick()).queued, 2);
  assert.deepEqual([...browser.tabs.keys()], restoredIds);
  assert.deepEqual(browser.reloads, [restoredIds[0]]);
  assert.equal((await browser.tick()).queued, 1);
  assert.equal((await browser.tick()).queued, 0);
  assert.deepEqual(browser.visits, [first, first, second]);
  assert.deepEqual([...browser.tabs.values()].map((tab) => tab.url), [first]);
});

test('dashboard queue status cannot mark items as saved; only the database date-filtered read can', async () => {
  const state = { trk: [{ item_id: 10 }, { item_id: 20 }] };
  const progress = {};
  let rows = [], queue = { urls: [first, second] };
  const ctx = {
    state, setInterval: () => {},
    $: () => progress, renderTracked: () => {},
    chrome: { runtime: { sendMessage: (_id, _msg, cb) => cb(queue) } },
    sbIn: async (query, ids) => {
      assert.match(query, /snapshot_date=eq\.today/);
      assert.deepEqual(ids, [10, 20]);
      return rows;
    }
  };
  runInNewContext(dashboardSweep, ctx);
  await ctx.refreshSweepStatus();
  assert.equal(ctx.sweepQueued.size, 2);
  assert.equal(ctx.sweepSaved.size, 0);
  assert.match(progress.textContent, /2 PDPs na fila/);
  queue = { urls: [] };
  rows = [{ item_id: 10 }];
  await ctx.refreshSweepStatus();
  assert.equal(ctx.sweepQueued.size, 0);
  assert.equal(ctx.sweepSaved.has('10'), true);
  assert.equal(ctx.sweepSaved.has('20'), false);
  rows = [];
  await ctx.refreshSweepStatus();
  assert.equal(ctx.sweepSaved.size, 0);
});

test('monthly sweep visits only sales-sorted shop listings, one per alarm, with a limit of 20', async () => {
  const browser = fakeBrowser();
  browser.worker();
  const searches = Array.from({ length: 21 }, (_, i) => shopListing(i + 1));
  const result = await browser.message({
    type: 'SSP_SWEEP_SEARCH',
    urls: [first, 'https://shopee.com.br/search?keyword=x', 'https://shopee.com.br/shop/1/search?keyword=x',
      shopListing('wrong'), 'https://example.com/shop/1/search?sortBy=sales',
      searches[0] + '&keyword=x',
      searches[0], ...searches]
  });
  assert.deepEqual(Array.from(result.urls), searches.slice(0, 20));
  assert.deepEqual(browser.visits, searches.slice(0, 1));
  assert.equal((await browser.tick()).queued, 19);
  assert.deepEqual(browser.visits, searches.slice(0, 2));
  assert.equal(browser.tabs.size, 1);
});

test('monthly diagnostics isolate each tab visit and do not change sweep timing', async () => {
  const browser = fakeBrowser();
  browser.worker();
  const one = shopListing(1), two = shopListing(2);
  await browser.message({
    type: 'SSP_SWEEP_SEARCH', urls: [one, two], targets: { [one]: ['10', '20', '30', '40'], [two]: ['10'] }
  });
  const originalUrl = [...browser.tabs.values()][0].url;
  await browser.observe({
    route: '/api/v4/shop/search_items', error: 90309999, httpError: 403,
    items: [{ id: '10', sold_30_days: 0 }, { id: '20', sold: 17, historical_sold: 17 }, { id: '30' }]
  });
  assert.deepEqual(browser.visits, [one]);
  const next = await browser.tick();
  assert.equal(next.queued, 1);
  assert.deepEqual(next.report.results[one], {
    seen: { 10: 3, 20: 2, 30: 1, 40: 0 }, routes: ['/api/v4/shop/search_items'],
    errors: [90309999], httpErrors: [403], listening: true
  });
  await browser.observe({ items: [{ id: '10', sold: 90 }] }, { url: originalUrl });
  const finished = await browser.tick();
  assert.equal(finished.queued, 0);
  assert.deepEqual(finished.report.results[two], {
    seen: { 10: 0 }, routes: [], errors: [], httpErrors: [], listening: false
  });
});

test('monthly diagnostics count a floor and are not replaced by a PDP sweep', async () => {
  const browser = fakeBrowser();
  browser.worker();
  const one = shopListing(1);
  await browser.message({ type: 'SSP_SWEEP_SEARCH', urls: [one], targets: { [one]: ['10'] } });
  await browser.observe({ items: [{ id: '10', historical_sold: 7655, sold_30_days_floor: 1000 }] });
  const monthly = await browser.tick();
  assert.equal(monthly.report.results[one].seen[10], 3);

  await browser.message({ type: 'SSP_SWEEP', urls: [first, second] });
  await browser.tick();
  const pdp = await browser.tick();
  assert.deepEqual(browser.visits, [one, first, second]);
  assert.deepEqual(pdp.report, monthly.report);
});

test('the worker saves an empty listing and does not let an empty reply override results', async () => {
  const browser = fakeBrowser();
  browser.worker();
  const firstShop = shopListing(1), secondShop = shopListing(2);
  const targets = { [firstShop]: ['10'], [secondShop]: ['20'] };
  await browser.message({ type: 'SSP_SWEEP_SEARCH', urls: [firstShop, secondShop], targets });
  const route = '/api/v4/shop/search_items';
  await browser.observe({ route, listingResult: 'empty' });
  let status = await browser.tick();
  assert.equal(status.report.results[firstShop].listingResult, 'empty');
  assert.deepEqual(status.report.results[firstShop].routes, [route]);
  await browser.observe({ route, listingResult: 'items' });
  await browser.observe({ route, listingResult: 'empty' });
  status = await browser.tick();
  assert.equal(status.report.results[secondShop].listingResult, 'items');
});

test('only the active tab can report from an exact same-shop storefront redirect', async () => {
  const browser = fakeBrowser();
  browser.worker();
  const search = shopListing(7);
  const origin = 'https://shopee.com.br';
  await browser.message({ type: 'SSP_SWEEP_SEARCH', urls: [search], targets: { [search]: ['10'] } });
  for (const sender of [
    { url: origin + '/search?shop=8&sortBy=sales' },
    { url: origin + '/search?shop=7&sortBy=sales&extra=1' },
    { url: origin + '/search?shop=7&sortBy=sales&shop=7' },
    { url: origin + '/buyer/login?next=/search?shop=7&sortBy=sales' },
    { url: origin + '/verify/traffic#ssp-sweep' },
    { url: origin + '/search?shop=7&sortBy=sales', tab: { id: 999 } }
  ]) {
    const context = await browser.internal({ type: 'SSP_SWEEP_CONTEXT' }, sender);
    assert.equal(context.shopId, null);
    await browser.observe({ route: '/api/rejected' }, sender);
  }
  for (const url of [
    origin + '/search?shop=7&sortBy=sales',
    origin + '/search?sortBy=sales&shop=7#ssp-sweep'
  ]) {
    const context = await browser.internal({ type: 'SSP_SWEEP_CONTEXT' }, { url });
    assert.equal(context.shopId, '7');
    await browser.observe({ route: '/api/accepted', items: [{ id: '10', sold_30_days: 0 }] }, { url });
  }
  const { report } = await browser.tick();
  assert.deepEqual(report.results[search].routes, ['/api/accepted']);
  assert.equal(report.results[search].seen[10], 3);
});

test('only the current queued PDP in the sweep tab can request scrolling', async () => {
  const browser = fakeBrowser();
  browser.worker();
  const context = (sender) => browser.internal({ type: 'SSP_SWEEP_PDP_CONTEXT' }, sender);
  await browser.message({ type: 'SSP_SWEEP', urls: [first, second] });
  assert.equal((await context()).allowed, true);
  const redirected = 'https://shopee.com.br/Produto-i.1.10';
  assert.equal((await context({ url: redirected })).allowed, true);
  for (const sender of [
    { tab: { id: 999 }, url: redirected },
    { frameId: 1, url: redirected },
    { url: redirected.replace('.1.10', '.2.10') },
    { url: second },
    { url: shopListing(1) },
    { url: 'https://shopee.com.br/verify/traffic?next=/product/1/10#ssp-sweep' }
  ]) {
    assert.equal((await context(sender)).allowed, false);
  }
  await browser.tick();
  assert.equal((await context()).allowed, true);
  assert.equal((await context({ url: redirected })).allowed, false);
  await browser.tick();
  assert.equal((await context({ url: second })).allowed, false);
});

test('a PDP sweep only ingests the target product and skips lazy recommendations', async () => {
  const browser = fakeBrowser();
  browser.worker();
  await browser.message({ type: 'SSP_SWEEP', urls: [first] });
  const [tab] = [...browser.tabs.values()];
  const sweepSender = { tab, frameId: 0, url: 'https://shopee.com.br/Produto-i.1.10' };
  const manualSender = { tab: { id: 999 }, frameId: 0, url: 'https://shopee.com.br/Produto-i.1.10' };
  const flush = () => new Promise((resolve) => setTimeout(resolve, 10));

  browser.internal({
    type: 'SSP_INGEST',
    route: '/api/v4/recommend/recommend',
    payload: { data: { items: [{ itemid: 99, shopid: 2, price: 30 }, { itemid: 100, shopid: 3, price: 40 }] } }
  }, sweepSender);
  browser.internal({
    type: 'SSP_INGEST',
    route: '/api/v4/pdp/get_pc',
    payload: { data: { items: [{ itemid: 10, shopid: 1, price: 50 }, { itemid: 99, shopid: 2, price: 30 }] } }
  }, sweepSender);
  browser.internal({
    type: 'SSP_INGEST_ITEMS',
    items: [{ itemid: 99, shopid: 2, price: 30 }, { itemid: 10, shopid: 1, price: 50, normal_stock: 7 }]
  }, sweepSender);
  browser.internal({
    type: 'SSP_INGEST_ITEMS',
    items: [{ itemid: 99, shopid: 2, price: 30 }]
  }, manualSender);
  await flush();

  const rpc = browser.requests.filter(({ url }) => url.endsWith('/ingest_shopee_batch'));
  assert.equal(rpc.length, 3);
  assert.deepEqual(JSON.parse(rpc[0].init.body).payload.items.map((i) => i.itemid), [10]);
  assert.deepEqual(JSON.parse(rpc[1].init.body).payload.items.map((i) => [i.itemid, i.stock]), [[10, 7]]);
  assert.deepEqual(JSON.parse(rpc[2].init.body).payload.items.map((i) => i.itemid), [99]);

  const backend = browser.requests.filter(({ url }) => url.endsWith('/ingest/payload'));
  assert.equal(backend.length, 3);
  const pdpBackendBody = JSON.parse(backend[0].init.body);
  assert.equal(pdpBackendBody.route, '/api/v4/pdp/get_pc');
  assert.deepEqual(pdpBackendBody.payload.items.map((i) => i.itemid), [10]);

  browser.requests.length = 0;
  browser.worker(true, true);
  const [restored] = [...browser.tabs.values()];
  const restoredSender = { tab: restored, frameId: 0, url: restored.url };
  browser.internal({
    type: 'SSP_INGEST',
    route: '/api/v4/recommend/recommend',
    payload: { data: { items: [{ itemid: 99, shopid: 2, price: 30 }] } }
  }, restoredSender);
  browser.internal({
    type: 'SSP_INGEST_ITEMS',
    items: [{ itemid: 99, shopid: 2, price: 30 }, { itemid: 10, shopid: 1, price: 50 }]
  }, restoredSender);
  await flush();

  const restoredRpc = browser.requests.filter(({ url }) => url.endsWith('/ingest_shopee_batch'));
  assert.equal(restoredRpc.length, 1);
  assert.deepEqual(JSON.parse(restoredRpc[0].init.body).payload.items.map((i) => i.itemid), [10]);
});

test('only the deployed dashboard can read saved monthly diagnostics', async () => {
  const browser = fakeBrowser();
  browser.worker();
  const search = shopListing(1);
  await browser.message({ type: 'SSP_SWEEP_SEARCH', urls: [search], targets: { [search]: ['10'] } });
  await browser.observe({ items: [{ id: '10', sold: 7 }] });
  const report = (await browser.tick()).report;
  assert.equal(report.results[search].seen[10], 3);
  for (const url of ['http://localhost:8080/other.html',
    'https://danielsiqueiradev.github.io/ShopeeSniper_Pro/other.html']) {
    assert.equal((await browser.message({ type: 'SSP_SWEEP_STATUS' }, url)).report, undefined);
  }
  assert.deepEqual((await browser.message({ type: 'SSP_SWEEP_STATUS' },
    dashboardUrl.replace(/index\.html$/, '') + '?tab=tracked')).report, report);
});

test('the dashboard distinguishes an unreadable API response from no captured response', async () => {
  const browser = fakeBrowser();
  browser.worker();
  const one = shopListing(1), two = shopListing(2);
  await browser.message({ type: 'SSP_SWEEP_SEARCH', urls: [one, two] });
  const route = '/api/v4/shop/search_items';
  await browser.observe({ route, unreadable: true });
  await browser.observe({ route, unreadable: true });
  await browser.tick();
  await browser.observe({ items: [] });
  const { report } = await browser.tick();
  assert.deepEqual(report.results[one].unreadableRoutes, [route]);
  const ctx = { state: { trk: [] }, setInterval: () => {} };
  runInNewContext(dashboardSweep, ctx);
  const lines = ctx.sweepReportText(report).split('\n');
  assert.deepEqual(lines.filter((line) => line.startsWith('APIs:')), [
    'APIs: ' + route + ' (resposta ilegível)',
    'APIs: nenhuma resposta capturada'
  ]);
});

test('the report only shows allowlisted card sales fields for a tracked search target', async () => {
  const browser = fakeBrowser();
  browser.worker();
  const search = shopListing(7);
  await browser.message({ type: 'SSP_SWEEP_SEARCH', urls: [search], targets: { [search]: ['10', '20'] } });
  await browser.observe({ route: '/api/v4/search/search_items', items: [
    { id: '10', sold_30_days: 948, searchSalesFields: {
      'item_card_displayed_asset.sold_count.text': '948 Vendido/Mês',
      'item_card_displayed_asset.sold_count.label': 'Bearer fixture-sensitive',
      'item_card_display_sold_count': 0,
      'Authorization': 'fixture-sensitive'
    } },
    { id: '20', searchSalesFields: {} },
    { id: '30', searchSalesFields: { 'item_card_display_sold_count': '777 vendidos' } }
  ] });
  const { report } = await browser.tick();
  assert.deepEqual(Object.keys(report.results[search].searchSalesFields).sort(), ['10', '20']);
  const ctx = { state: { trk: [] }, setInterval: () => {} };
  runInNewContext(dashboardSweep, ctx);
  const text = ctx.sweepReportText(report);
  assert.match(text, /10: apareceu com vendas 30d/);
  assert.match(text, /item_card_displayed_asset\.sold_count\.text=948 Vendido\/Mês/);
  assert.match(text, /item_card_display_sold_count=0/);
  assert.match(text, /nenhum campo do card na resposta/);
  assert.doesNotMatch(text + JSON.stringify(report), /fixture-sensitive|Authorization|777/);
});

test('a start request cannot report another active sweep as success', async () => {
  const browser = fakeBrowser();
  browser.worker();
  const search = shopListing(1);
  await browser.message({ type: 'SSP_SWEEP', urls: [first] });
  const blockedSearch = await browser.message({ type: 'SSP_SWEEP_SEARCH', urls: [search] });
  assert.equal(blockedSearch.ok, false);
  assert.equal(blockedSearch.busy, true);
  assert.deepEqual(browser.visits, [first]);
  assert.deepEqual(Array.from((await browser.status()).urls), [first]);

  await browser.tick();
  const started = await browser.message({ type: 'SSP_SWEEP_SEARCH', urls: [search] });
  assert.equal(started.ok, true);
  assert.deepEqual(browser.visits, [first, search]);
  const blockedPdp = await browser.message({ type: 'SSP_SWEEP', urls: [second] });
  assert.equal(blockedPdp.busy, true);
  assert.deepEqual(Array.from((await browser.status()).urls), [search]);
});

test('monthly sweep rotates past the cap without requiring any sales to be saved', async () => {
  const browser = fakeBrowser();
  browser.worker();
  const urls = Array.from({ length: 21 }, (_, i) => shopListing(i + 1));
  const firstRun = await browser.message({ type: 'SSP_SWEEP_SEARCH', urls });
  assert.deepEqual(Array.from(firstRun.urls), urls.slice(0, 20));
  for (let i = 0; i < 20; i++) await browser.tick();
  browser.worker(true);
  const secondRun = await browser.message({ type: 'SSP_SWEEP_SEARCH', urls });
  assert.deepEqual(Array.from(secondRun.urls), urls.slice(20));
  assert.deepEqual(browser.visits, urls);
  await browser.tick();
  const thirdRun = await browser.message({ type: 'SSP_SWEEP_SEARCH', urls });
  assert.deepEqual(Array.from(thirdRun.urls), urls.slice(0, 20));
});

test('extension install and update reset monthly rotation without clearing the active queue', async () => {
  for (const reason of ['install', 'update']) {
    const browser = fakeBrowser();
    browser.worker();
    const urls = [shopListing(1), shopListing(2)];
    await browser.message({ type: 'SSP_SWEEP_SEARCH', urls: urls.slice(0, 1) });
    browser.installed(reason);
    assert.equal((await browser.status()).queued, 1);
    await browser.tick();
    const result = await browser.message({ type: 'SSP_SWEEP_SEARCH', urls });
    assert.deepEqual(Array.from(result.urls), urls);
  }
});

test('explicit selection includes a previously tried shop without raising the 20-shop cap', async () => {
  const browser = fakeBrowser();
  browser.worker();
  const urls = [shopListing(400311012), ...Array.from({ length: 21 }, (_, i) => shopListing(i + 1))];
  await browser.message({ type: 'SSP_SWEEP_SEARCH', urls: urls.slice(0, 3) });
  for (let i = 0; i < 3; i++) await browser.tick();
  const result = await browser.message({ type: 'SSP_SWEEP_SEARCH', urls, prioritizeSelection: true });
  assert.deepEqual(Array.from(result.urls), [...urls.slice(3), urls[0]]);
  assert.deepEqual(browser.visits, urls.slice(0, 4));
});

test('a repeated explicit selection rotates all 25 previously tried shops', async () => {
  const browser = fakeBrowser();
  browser.worker();
  const urls = Array.from({ length: 25 }, (_, i) => shopListing(i + 1));
  async function run(prioritizeSelection) {
    const result = await browser.message({ type: 'SSP_SWEEP_SEARCH', urls, prioritizeSelection });
    for (let i = 0; i < result.queued; i++) await browser.tick();
    return Array.from(result.urls);
  }

  assert.deepEqual(await run(false), urls.slice(0, 20));
  assert.deepEqual(await run(false), urls.slice(20));
  assert.deepEqual(await run(true), urls.slice(0, 20));
  assert.deepEqual(await run(true), [...urls.slice(20), ...urls.slice(0, 15)]);
});

test('retrying more than 20 searches preserves history for the searches left out of the batch', async () => {
  const browser = fakeBrowser();
  browser.worker();
  const urls = Array.from({ length: 41 }, (_, i) => shopListing(i + 1));
  const selection = urls.slice(0, 40);
  async function run(searches) {
    const result = await browser.message({ type: 'SSP_SWEEP_SEARCH', urls: searches });
    for (let i = 0; i < result.queued; i++) await browser.tick();
    return Array.from(result.urls);
  }

  assert.deepEqual(await run(selection), urls.slice(0, 20));
  assert.deepEqual(await run(selection), urls.slice(20, 40));
  assert.deepEqual(await run(selection), urls.slice(0, 20));
  assert.deepEqual(await run(urls), urls.slice(40));
  assert.deepEqual(await run(selection), urls.slice(20, 40));
});

test('dashboard groups tracked items per shop and reports measured monthly coverage from snapshots', async () => {
  const state = {
    trk: [
      { item_id: 10, shop_id: 1, name: '  Squishy Taba  ' }, { item_id: 20, shop_id: '1', name: 'SQUISHY TABA' },
      { item_id: 30 }, { item_id: 40, shop_id: 1, name: 'Já medido' }, { item_id: 50, shop_id: 1 },
      { item_id: 60, shop_id: 2, name: 'Squishy Taba' }, { item_id: 70, name: 'Sem loja' }
    ],
    prods: { 30: { shop_id: 1, name: 'Açúcar & Mel Orgânico 500g' } }, sel: {}
  };
  const progress = {};
  const reportField = {};
  const sent = [];
  let busy = false;
  const search = shopListing(1);
  const ctx = {
    state, setInterval: () => {},
    $: (selector) => selector === '#sweep-report-text' ? reportField : progress, renderTracked: () => {},
    chrome: { runtime: { sendMessage: (_id, msg, cb) => {
      sent.push(msg);
      cb(busy ? { ok: false, busy: true, queued: 1, urls: [first] }
        : { ok: true, queued: 1, urls: [search], report: {
          targets: { [search]: ['10', '20', '30', '50'] },
          results: { [search]: { listening: true, seen: { 10: 3, 20: 2, 30: 1, 50: 0 },
            routes: ['/api/v4/shop/search_items'], errors: [] } }
        } });
    } } },
    sbIn: async (query) => {
      assert.match(query, /select=item_id,sold_30_days/);
      return [{ item_id: 10, sold_30_days: null }, { item_id: 40, sold_30_days: 0 }];
    }
  };
  runInNewContext(dashboardSweep, ctx);
  await ctx.refreshSweepStatus();
  assert.match(progress.textContent, /1 loja na fila/);
  assert.match(progress.textContent, /1\/7 com vendas 30d hoje/);
  assert.match(reportField.value, /10 .*apareceu com vendas 30d/);
  assert.match(reportField.value, /20 .*apareceu sem vendas 30d \(só acumulado\)/);
  assert.match(reportField.value, /30: apareceu sem vendas 30d/);
  assert.match(reportField.value, /50: não apareceu/);
  assert.match(reportField.value, /APIs: \/api\/v4\/shop\/search_items/);
  assert.match(ctx.sweepReportText({
    targets: { [search]: ['50'] },
    results: { [search]: { listening: true, seen: {}, errors: [], httpErrors: [403], routes: [] } }
  }), /50: não confirmado · erro HTTP 403/);
  assert.match(ctx.sweepReportText({
    targets: { [search]: ['50'] },
    results: { [search]: { listening: true, seen: {}, errors: [], listingResult: 'empty',
      routes: ['/api/v4/shop/search_items'] } }
  }), /50: busca vazia\nAPIs: \/api\/v4\/shop\/search_items/);
  const allTargets = {};
  assert.deepEqual(Array.from(ctx.sweepSearchUrls(allTargets)), [search, shopListing(2)]);
  assert.deepEqual(Array.from(allTargets[search]), ['10', '20', '30', '50']);
  state.sel = { 20: true };
  await ctx.sweepSearchStart(true);
  const start = sent.find((msg) => msg.type === 'SSP_SWEEP_SEARCH');
  assert.deepEqual(Array.from(start.urls), [search]);
  assert.deepEqual(Array.from(start.targets[search]), ['20']);
  assert.equal(start.prioritizeSelection, true);
  busy = true;
  await ctx.sweepSearchStart(false);
  assert.match(progress.textContent, /já há uma varredura em andamento/);
  const pending = sent.filter((msg) => msg.type === 'SSP_SWEEP_SEARCH').at(-1);
  assert.deepEqual(Array.from(pending.urls), [search, shopListing(2)]);
  assert.deepEqual(Array.from(pending.targets[search]), ['10', '20', '30', '50']);
  assert.equal(pending.prioritizeSelection, false);
  busy = false;
  await ctx.sweepSearchStart(false);
  await ctx.refreshSweepStatus();
  assert.match(progress.textContent, /1 de 2 lojas elegíveis nesta rodada/);
});

test('dashboard skips stored monthly floors and retries the old select only for a missing column', async () => {
  const state = {
    trk: [{ item_id: 1, shop_id: 1 }, { item_id: 2, shop_id: 2 }],
    prods: {}, sel: {}
  };
  const progress = {};
  const queries = [];
  let errorCode;
  const ctx = {
    state, setInterval: () => {}, $: () => progress, renderTracked: () => {},
    sbIn: async (query) => {
      queries.push(query);
      if (query.endsWith(',sold_30_days_floor')) {
        if (errorCode) throw Object.assign(new Error('fixture'), { code: errorCode });
        return [{ item_id: 1, sold_30_days: null, sold_30_days_floor: 1000 }];
      }
      return [{ item_id: 2, sold_30_days: 0 }];
    }
  };
  runInNewContext(dashboardSweep, ctx);
  await ctx.refreshSweepStatus();
  assert.deepEqual(Array.from(ctx.sweepSearchUrls()), [shopListing(2)]);
  assert.match(progress.textContent, /1\/2 com vendas 30d hoje \(exatas ou piso\)/);
  assert.equal(queries.length, 1);
  state.sel = { 1: true };
  assert.deepEqual(Array.from(ctx.sweepSearchUrls(undefined, true)), [shopListing(1)]);
  assert.deepEqual(Array.from(ctx.sweepSearchUrls()), [shopListing(2)]);
  state.sel = {};

  errorCode = '42703';
  await ctx.refreshSweepStatus();
  assert.equal(queries.length, 3);
  assert.match(queries[2], /select=item_id,sold_30_days$/);
  assert.deepEqual(Array.from(ctx.sweepSearchUrls()), [shopListing(1)]);

  errorCode = '42501';
  await ctx.refreshSweepStatus();
  assert.equal(queries.length, 4);
  assert.match(progress.textContent, /não foi possível verificar os snapshots/);
});
