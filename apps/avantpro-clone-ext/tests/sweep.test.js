const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');

const background = readFileSync(path.join(__dirname, '../src/background.js'), 'utf8');
const dashboard = readFileSync(path.join(__dirname, '../../dashboard/index.html'), 'utf8');
const dashboardSweep = dashboard.split('// ---------- varredura: ritual diário direto do site ----------')[1]
  .split('// ---------- UI ----------')[0];
const first = 'https://shopee.com.br/product/1/10';
const second = 'https://shopee.com.br/product/1/20';
const shopSearch = (keyword) => 'https://shopee.com.br/shop/1/search?keyword=' + keyword;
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
  let session = storage(), alarm, onAlarm, onMessage, onInternal;
  let now = 0, nextTabId = 1;
  const tabs = new Map(), visits = [], reloads = [];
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
      chrome: {
        storage: { local, session },
        runtime: {
          onMessage: listen((fn) => { onInternal = fn; }), onStartup: listen(),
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
  const observe = (data, sender) => {
    const tab = [...tabs.values()].find((t) => t.url.endsWith('#ssp-sweep'));
    return new Promise((resolve) => onInternal({ type: 'SSP_SWEEP_OBSERVED', ...data },
      { tab, frameId: 0, url: tab?.url, ...sender }, resolve));
  };
  async function tick() {
    now += 30_000;
    if (alarm) onAlarm(alarm);
    return status();
  }
  return { worker, message, status, tick, observe, visits, reloads, tabs, hasAlarm: () => Boolean(alarm) };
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

test('monthly sweep visits only shop keyword search pages, one per alarm, with a limit of 20', async () => {
  const browser = fakeBrowser();
  browser.worker();
  const searches = Array.from({ length: 21 }, (_, i) => shopSearch('item' + i));
  const result = await browser.message({
    type: 'SSP_SWEEP_SEARCH',
    urls: [first, 'https://shopee.com.br/search?keyword=x', shopSearch(''),
      'https://shopee.com.br/shop/wrong/search?keyword=x', 'https://example.com/shop/1/search?keyword=x',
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
  const one = shopSearch('taba'), two = shopSearch('donut');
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

test('only the deployed dashboard can read saved monthly diagnostics', async () => {
  const browser = fakeBrowser();
  browser.worker();
  const search = shopSearch('taba');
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

test('a start request cannot report another active sweep as success', async () => {
  const browser = fakeBrowser();
  browser.worker();
  const search = shopSearch('taba');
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
  const urls = Array.from({ length: 21 }, (_, i) => shopSearch('item' + i));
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

test('retrying more than 20 searches preserves history for the searches left out of the batch', async () => {
  const browser = fakeBrowser();
  browser.worker();
  const urls = Array.from({ length: 41 }, (_, i) => shopSearch('item' + (i + 1)));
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

test('dashboard groups tracked keywords per shop and reports measured monthly coverage from snapshots', async () => {
  const state = {
    trk: [
      { item_id: 10, shop_id: 1, name: '  Squishy Taba  ' }, { item_id: 20, shop_id: '1', name: 'SQUISHY TABA' },
      { item_id: 30 }, { item_id: 40, shop_id: 1, name: 'Já medido' }, { item_id: 50 },
      { item_id: 60, shop_id: 2, name: 'Squishy Taba' }, { item_id: 70, name: 'Sem loja' }
    ],
    prods: { 30: { shop_id: 1, name: 'Açúcar & Mel Orgânico 500g' } }, sel: {}
  };
  const progress = {};
  const reportField = {};
  const sent = [];
  let busy = false;
  const search = shopSearch('squishy%20taba');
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
  assert.match(progress.textContent, /1 buscas na fila/);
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
  assert.deepEqual(Array.from(ctx.sweepSearchUrls()), [
    search, shopSearch('a%C3%A7%C3%BAcar%20%26%20mel%20org%C3%A2nico'),
    'https://shopee.com.br/shop/2/search?keyword=squishy%20taba'
  ]);
  state.sel = { 20: true };
  const targets = {};
  await ctx.sweepStart(ctx.sweepSearchUrls(targets), true, targets);
  const start = sent.find((msg) => msg.type === 'SSP_SWEEP_SEARCH');
  assert.deepEqual(Array.from(start.urls), [search]);
  assert.deepEqual(Array.from(start.targets[search]), ['20']);
  busy = true;
  await ctx.sweepStart(ctx.sweepSearchUrls(), true);
  assert.match(progress.textContent, /já há uma varredura em andamento/);
});
