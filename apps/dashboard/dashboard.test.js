const { strict: assert } = require('node:assert');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { Script, runInNewContext } = require('node:vm');

const script = readFileSync(join(__dirname, 'index.html'), 'utf8')
  .split('<script>')[1].split('</script>')[0];

function dashboard(fetch) {
  const nodes = new Map();
  function node(selector) {
    if (!nodes.has(selector)) nodes.set(selector, { value: '' });
    return nodes.get(selector);
  }
  class TestDate extends Date {
    static now() { return Date.parse('2026-01-15T12:00:00Z'); }
  }
  const app = runInNewContext(
    script.split('// ---------- UI ----------')[0] +
      'return { sb, state, itemInfo, renderTracked, renderPipeline, renderKpis, refreshLastCollection }; })();',
    {
      Date: TestDate, fetch, setInterval() {},
      document: { querySelector: node, querySelectorAll: () => [] }
    }
  );
  return { ...app, node };
}

test('the full inline script parses', () => {
  assert.doesNotThrow(() => new Script(script));
});

test('empty PostgREST success is not a JSON error; JSON reads still work', async () => {
  const requests = [];
  const app = dashboard(async (_url, opts) => {
    requests.push(opts);
    return opts.method === 'POST'
      ? new Response(null, { status: 201 })
      : new Response('[{"item_id":1}]');
  });
  assert.equal(await app.sb('/tracked_items', { method: 'POST', body: '{}' }), null);
  assert.equal(requests[0].headers['Content-Type'], 'application/json');
  assert.equal((await app.sb('/tracked_items'))[0].item_id, 1);
});

test('empty successful PostgREST list reads return empty arrays', async () => {
  const app = dashboard(async () =>
    new Response(null, { status: 200, headers: { 'Content-Length': '0' } }));
  const tracked = await app.sb('/tracked_items');
  const opportunities = await app.sb('/vw_breach_opportunities', { method: 'GET' });
  for (const rows of [tracked, opportunities]) {
    assert.ok(Array.isArray(rows));
    assert.equal(rows.length, 0);
  }
});

test('last collection uses the newest global update even without tracked items', async () => {
  const requests = [];
  let updatedAt = '2026-01-14T01:45:00Z';
  const app = dashboard(async (url, opts) => {
    requests.push([new URL(url).pathname + new URL(url).search, opts.method || 'GET']);
    return new Response(JSON.stringify([{ updated_at: updatedAt }]));
  });
  assert.equal(app.state.trk.length, 0);
  await app.refreshLastCollection();
  assert.deepEqual(requests, [
    ['/rest/v1/monitored_products?select=updated_at&order=updated_at.desc&limit=1', 'GET']
  ]);
  assert.equal(app.node('#k-coleta').textContent, 'última coleta há 34 h');
  updatedAt = '2026-01-15T11:59:00Z';
  await app.refreshLastCollection();
  assert.equal(app.node('#k-coleta').textContent, 'última coleta há menos de 1 h');
});

test('last collection is unavailable on empty, invalid or failed reads', async () => {
  for (const response of [
    new Response('[]'),
    new Response('[{"updated_at":null}]'),
    new Response(null, { status: 503 })
  ]) {
    const app = dashboard(async () => response);
    await app.refreshLastCollection();
    assert.equal(app.node('#k-coleta').textContent, 'última coleta indisponível');
  }
});

test('weekly sales use lifetime deltas, but 30-day sales never use the lifetime total', () => {
  const { state, itemInfo } = dashboard();
  state.snaps[1] = [
    { snapshot_date: '2026-01-15', historical_sold: 1050, sold_30_days: null, price: 50 },
    { snapshot_date: '2026-01-08', historical_sold: 1020, sold_30_days: 85 },
    { snapshot_date: '2026-01-01', historical_sold: 1000, sold_30_days: 100 }
  ];
  const track = { item_id: 1 };
  const info = itemInfo(track);
  assert.equal(info.vendidos, null);
  assert.equal(info.receita, null);
  assert.equal(info.delta7, 30);
  assert.equal(info.wow, 50);
  state.snaps[1][0].sold_30_days = 0;
  assert.equal(itemInfo(track).receita, 0);
  state.snaps[1][0].historical_sold = 7;
  assert.equal(itemInfo(track).delta7, null);
  assert.equal(itemInfo(track).wow, null);
});

test('tracked items with a zero cost still render profit and show names as text', () => {
  const app = dashboard();
  app.node('#f-group').value = 'none';
  app.state.trk = [{ item_id: 1, shop_id: 2, name: 'Jogo <b> & "kit"' }];
  app.state.snaps[1] = [{ price: 50 }];
  app.state.costs[1] = { unit_cost: 0 };
  app.renderTracked();
  const markup = app.node('#tbl-tracked tbody').innerHTML;
  assert.match(markup, /Jogo &lt;b&gt; &amp; &quot;kit&quot;/);
  assert.match(markup, /R\$ 36,00/);
  assert.doesNotMatch(markup, /ROI|sem custo/);
});

test('WoW compares sales rates over the actual spans between available counters', () => {
  const { state, itemInfo } = dashboard();
  state.snaps[1] = [
    { snapshot_date: '2026-01-15', historical_sold: 1140 },
    { snapshot_date: '2026-01-08', historical_sold: 1070 },
    { snapshot_date: '2026-01-01', historical_sold: null },
    { snapshot_date: '2025-12-25', historical_sold: 930 }
  ];
  assert.equal(itemInfo({ item_id: 1 }).wow, 0);
  state.snaps[1].shift();
  assert.equal(itemInfo({ item_id: 1 }).wow, null);
});

test('the pipeline renders saved statuses and escapes product names', () => {
  const app = dashboard();
  app.state.trk = [{ item_id: 1, name: 'Jogo <kit>' }];
  app.state.costs[1] = { status: 'cotando' };
  app.renderPipeline();
  assert.match(app.node('#pipe').innerHTML, /Cotando<\/h4><div class="pcard"[^>]*><b>Jogo &lt;kit&gt;<\/b>/);
});

test('30-day KPIs distinguish known zero, unknown, and partial coverage', () => {
  const app = dashboard();
  app.state.trk = [{ item_id: 1 }, { item_id: 2 }, { item_id: 3 }];
  app.state.snaps[1] = [{ sold_30_days: 10, price: 20 }];
  app.state.snaps[2] = [{ sold_30_days: 0 }];
  app.state.snaps[3] = [{ historical_sold: 500, price: 20 }];
  app.renderKpis();
  assert.equal(app.node('#k-vol').textContent, '10');
  assert.equal(app.node('#k-vol-label').textContent, 'vendas 30d (2/3 produtos)');
  assert.equal(app.node('#k-rev').textContent, 'R$ 200,00');
  assert.equal(app.node('#k-rev-label').textContent, 'receita 30d (1/3 produtos)');

  delete app.state.snaps[1];
  app.renderKpis();
  assert.equal(app.node('#k-vol').textContent, '0');
  assert.equal(app.node('#k-rev').textContent, '—');
  assert.equal(app.node('#k-rev-label').textContent, 'receita 30d (0/3 produtos)');
});
