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
  let session = storage(), alarm, onAlarm, onMessage;
  let now = 0, nextTabId = 1;
  const tabs = new Map(), visits = [];
  const listen = (capture = () => {}) => ({ addListener: capture });
  function worker(browserRestart = false) {
    if (browserRestart) { session = storage(); alarm = undefined; tabs.clear(); }
    runInNewContext(background, {
      URL, Date: { now: () => now }, console,
      chrome: {
        storage: { local, session },
        runtime: {
          onMessage: listen(), onStartup: listen(),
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
          create: async ({ url }) => {
            visits.push(url);
            const tab = { id: nextTabId++, status: 'complete' };
            tabs.set(tab.id, tab);
            return tab;
          },
          update: async (id, { url }) => { visits.push(url); return tabs.get(id); },
          remove: async (id) => { tabs.delete(id); }
        }
      }
    });
  }
  const message = (data) => new Promise((resolve) => onMessage(data, {}, resolve));
  const status = () => message({ type: 'SSP_SWEEP_STATUS' });
  async function tick() {
    now += 30_000;
    if (alarm) onAlarm(alarm);
    return status();
  }
  return { worker, message, status, tick, visits, tabs, hasAlarm: () => Boolean(alarm) };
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
