const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');

const overlay = readFileSync(path.join(__dirname, '../src/content_overlay.js'), 'utf8');
const background = readFileSync(path.join(__dirname, '../src/background.js'), 'utf8');

test('the HTML harvest converts both item and model prices before queuing', () => {
  const item = {
    itemid: 123,
    name: 'Fixture product with model prices in Shopee units',
    price: 4_990_000,
    models: [{ modelid: 1, price: 100_000 }, { modelid: 2, price: 49_000 }]
  };
  let queued;
  const ctx = {
    isCurrentShopSweep: () => false,
    document: { querySelectorAll: () => [{ textContent: JSON.stringify({ item }) }] },
    extractItems: (data) => [data.item],
    items: new Map(),
    queueItem: (it) => { queued = it; },
    console: { log: () => {} }
  };
  const priceHelpers = overlay.slice(overlay.indexOf('  var SSP_PRICE_KEYS'),
    overlay.indexOf('  function brl('));
  const harvest = overlay.slice(overlay.indexOf('  function harvestEmbeddedData'),
    overlay.indexOf('  // B) Badge por card de produto'));
  runInNewContext(priceHelpers + '\n' + harvest + '\nharvestEmbeddedData();', ctx);
  assert.equal(queued.price, 49.90);
  assert.equal(queued.models[0].price, 1);
  assert.equal(queued.models[1].price, 0.49);
});

test('backend posts explicitly declare item and model prices in reais', async () => {
  const bodies = [];
  const ctx = {
    cfg: async () => ({ backendUrl: 'http://localhost:8000' }),
    fetch: async (_url, options) => { bodies.push(JSON.parse(options.body)); }
  };
  const postBackend = background.slice(background.indexOf('let backendDownUntil'),
    background.indexOf('async function ingest(route'));
  await runInNewContext(postBackend + `
    (async () => {
      await postBackend({ route: '/api/v4/item/get' });
      await postBackend({ route: 'overlay/normalized-items' });
    })();
  `, ctx);
  assert.deepEqual(bodies, [
    { route: '/api/v4/item/get', price_unit: 'brl' },
    { route: 'overlay/normalized-items', price_unit: 'brl' }
  ]);
});
