const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { Script, runInNewContext } = require('node:vm');

const html = readFileSync(join(__dirname, 'index.html'), 'utf8');
const script = html.split('<script>')[1].split('</script>')[0];

function dashboard(fetch) {
  const nodes = new Map();
  const tabs = ['tracked', 'opps', 'pipe'].map((t) => ({
    dataset: { t }, classList: { add() {}, remove() {} }
  }));
  const quoteForms = [];
  function node(selector) {
    if (!nodes.has(selector)) nodes.set(selector, { value: '' });
    return nodes.get(selector);
  }
  const app = runInNewContext(
    script.slice(0, script.lastIndexOf('  load().catch(')) +
      'return { state, load, renderOpps, renderTracked, openFicha, saveCost, csvCell }; })();',
    {
      fetch, setInterval() {}, setTimeout() {}, localStorage: { setItem() {} },
      document: {
        querySelector: node,
        querySelectorAll: (selector) => selector === '.tab[data-t]' ? tabs :
          selector === '.pquote-actions' ? quoteForms : [],
        getElementById: (id) => node('#' + id)
      }
    }
  );
  app.state.shops = {};
  app.state.skuCounts = {};
  node('#f-group').value = node('#o-group').value = 'none';
  return { ...app, node, tabs, quoteForms };
}

function editQuote(form, name, value) {
  if (form.elements) form.elements[name].value = value;
  form.oninput({ target: { name, value } });
}

test('the full dashboard script parses', () => {
  assert.doesNotThrow(() => new Script(script));
});

test('Atualizar refetches Opportunities instead of reusing the cached list', async () => {
  let oppsReads = 0;
  const app = dashboard(async (url) => {
    if (!url.includes('/vw_breach_opportunities?')) return Response.json([]);
    oppsReads++;
    return Response.json([{ item_id: 1, name: oppsReads === 1 ? 'Antes' : 'Depois' }]);
  });
  app.state.view = 'opps';
  await app.renderOpps();
  await app.renderOpps();
  assert.equal(oppsReads, 1);
  assert.match(app.node('#tbl-opps tbody').innerHTML, /Antes/);
  await app.node('#btn-refresh').onclick();
  assert.equal(oppsReads, 2);
  assert.match(app.node('#tbl-opps tbody').innerHTML, /Depois/);
});

test('Opportunities mentions the migration only when PostgREST reports a missing relation', async () => {
  const responses = [
    Response.json([]),
    new Response('', { status: 404 }),
    Response.json({ code: 'PGRST205' }, { status: 404 })
  ];
  const app = dashboard(async () => responses.shift());
  await app.renderOpps();
  assert.match(app.node('#tbl-opps tbody').innerHTML, /Nenhuma oportunidade encontrada/);
  assert.doesNotMatch(app.node('#tbl-opps tbody').innerHTML, /migration/);
  app.state.oppsRequest = null;
  await app.renderOpps();
  assert.match(app.node('#opps-err').textContent, /HTTP 404/);
  assert.doesNotMatch(app.node('#opps-err').textContent, /migration/);
  await app.renderOpps();
  assert.match(app.node('#opps-err').textContent, /006_recalibrate_signals\.sql/);
});

test('a delayed Opportunities error stays in its tab when navigating to Trackados', async () => {
  let finish;
  const app = dashboard(() => new Promise((resolve) => { finish = resolve; }));
  const [tracked, opportunities] = app.tabs;
  assert.match(html, /<section id="sec-opps" hidden>\s*<div id="opps-err"/);
  opportunities.onclick();
  const pending = app.renderOpps();
  assert.equal(app.node('#sec-opps').hidden, false);
  tracked.onclick();
  finish(Response.json({ code: '42P01' }, { status: 404 }));
  await pending;
  assert.equal(app.node('#sec-opps').hidden, true);
  assert.equal(app.node('#sec-tracked').hidden, false);
  assert.match(app.node('#opps-err').textContent, /006_recalibrate_signals\.sql/);
  assert.equal(app.node('#err').innerHTML, undefined);
});

test('tracked rating sorts upward, with unrated rows last, with or without grouping', () => {
  const app = dashboard();
  app.state.trk = [1, 2, 3].map((item_id) => ({ item_id, name: 'Tapete azul' }));
  app.state.snaps[2] = [{ rating_star: 4.9 }];
  app.state.snaps[3] = [{ rating_star: 3.9 }];
  app.node('#f-sort').value = 'rating';
  for (const group of ['none', 'familia', 'produto']) {
    app.node('#f-group').value = group;
    app.renderTracked();
    const order = Array.from(
      app.node('#tbl-tracked tbody').innerHTML.matchAll(/data-ficha="(\d+)"/g),
      (match) => match[1]
    );
    assert.deepEqual(order, ['3', '2', '1']);
  }
});

test('a pending cost save updates the submitted item even when another drawer opens', async () => {
  let finish, submitted;
  const app = dashboard((_url, opts) => {
    submitted = JSON.parse(opts.body);
    return new Promise((resolve) => { finish = resolve; });
  });
  app.state.trk = [{ item_id: 1, name: 'Um' }, { item_id: 2, name: 'Dois' }];
  app.state.costs[2] = { unit_cost: 12, status: 'observando' };
  app.openFicha('1');
  app.node('#f-cost').value = '25';
  app.node('#f-notes').value = 'Primeiro item';
  const pending = app.saveCost();

  app.openFicha('2');
  finish(new Response(null, { status: 204 }));
  await pending;
  assert.equal(submitted.item_id, 1);
  assert.equal(app.state.costs[1].unit_cost, 25);
  assert.equal(app.state.costs[1].notes, 'Primeiro item');
  assert.equal(app.state.costs[2].unit_cost, 12);
  assert.equal(app.node('#f-title').textContent, 'Dois');
  assert.equal(app.node('#f-save').textContent, '💾 Salvar');
});

test('snapshot pagination continues when the server returns fewer rows than requested', async () => {
  const snapshots = ['2026-01-03', '2026-01-02', '2026-01-01'].map((snapshot_date) => ({
    item_id: 1, snapshot_date
  }));
  const offsets = [];
  const app = dashboard(async (url) => {
    if (url.includes('/tracked_items?')) return Response.json([{ item_id: 1 }]);
    if (!url.includes('/product_daily_snapshots?') || url.includes('snapshot_date=eq.today'))
      return Response.json([]);
    const params = new URL(url).searchParams;
    assert.equal(params.get('order'), 'item_id,snapshot_date.desc');
    assert.equal(params.get('limit'), '1000');
    const offset = Number(params.get('offset'));
    offsets.push(offset);
    return Response.json(snapshots.slice(offset, offset + 2));
  });
  await app.load();
  assert.deepEqual(offsets, [0, 2, 3]);
  assert.deepEqual(Array.from(app.state.snaps[1], (row) => row.snapshot_date),
    snapshots.map((row) => row.snapshot_date));
});

test('the Pipeline loads and refreshes open quotes without any tracked item', async () => {
  let reads = 0;
  const app = dashboard(async (url) => {
    if (!url.includes('/supplier_quotes?')) return Response.json([]);
    reads++;
    return Response.json([
      { product_name: 'Squishy <glitter>', supplier_name: 'Mega & Toys',
        channel: 'E-mail', notes: 'Frete para <2> kits' },
      { product_name: 'Squishy <glitter>', supplier_name: reads === 1 ? 'Innovo' : 'Utimix',
        channel: 'WhatsApp' },
      { product_name: 'Helicóptero KK-1267', supplier_name: 'Innovo', channel: null },
      { product_name: null, supplier_name: 'DM Toys', channel: 'E-mail' }
    ]);
  });
  app.tabs[2].onclick();
  await app.load();
  const pipe = app.node('#pipe');
  const cotando = pipe.innerHTML.split('Cotando</h4>')[1].split('Teste</h4>')[0];
  assert.equal((cotando.match(/class="pquote"/g) || []).length, 3);
  assert.match(cotando, /Squishy &lt;glitter&gt;.*Mega &amp; Toys.*E-mail.*Sem preço recebido.*Frete para &lt;2&gt; kits.*Innovo.*WhatsApp/);
  assert.match(cotando, /Helicóptero KK-1267.*Canal não informado/);
  assert.match(cotando, /Catálogo \(sem produto definido\).*DM Toys/);
  assert.doesNotMatch(pipe.innerHTML, /data-ficha=/);
  await app.node('#btn-refresh').onclick();
  assert.equal(reads, 2);
  assert.match(pipe.innerHTML, /Utimix/);
});

test('the Pipeline keeps tracked cards when the supplier quote migration is missing', async () => {
  const app = dashboard(async (url) => {
    if (url.includes('/supplier_quotes?')) return Response.json({ code: 'PGRST205' }, { status: 404 });
    if (url.includes('/tracked_items?')) return Response.json([{ item_id: 1, name: 'Item trackado' }]);
    if (url.includes('/item_costs?')) return Response.json([{ item_id: 1, status: 'cotando' }]);
    return Response.json([]);
  });
  await app.load();
  app.tabs[2].onclick();
  assert.match(app.node('#pipe').innerHTML, /Cotando<\/h4>.*data-ficha="1".*Item trackado.*ainda não configuradas/);
  assert.equal(app.node('#err').innerHTML, '');
});

test('saving a supplier quote moves only that supplier and persists on refresh', async () => {
  const rows = [
    { id: 1, product_name: 'Squishy', supplier_name: 'Mega Toys', status: 'cotando' },
    { id: 2, product_name: 'Squishy', supplier_name: 'Innovo', status: 'cotando' }
  ];
  let writes = 0;
  const app = dashboard(async (url, opts) => {
    if (!url.includes('/supplier_quotes?')) return Response.json([]);
    if (opts.method !== 'PATCH') return Response.json(rows);
    writes++;
    assert.equal(new URL(url).searchParams.get('id'), 'eq.1');
    assert.equal(opts.headers.Prefer, 'return=representation');
    assert.deepEqual(JSON.parse(opts.body), { status: 'teste' });
    rows[0].status = 'teste';
    return Response.json([{ id: 1, status: 'teste' }]);
  });
  const form = { dataset: { quoteId: '1' }, elements: { status: { value: 'teste' }, unit_price: { value: '' } } };
  app.quoteForms.push(form);
  await app.load();
  app.tabs[2].onclick();
  assert.match(app.node('#pipe').innerHTML, /data-quote-id="1".*value="cotando" selected/);
  editQuote(form, 'status', 'teste');
  await form.onsubmit({ preventDefault() {} });
  const pipe = app.node('#pipe');
  const moved = /Cotando<\/h4>[^]*Innovo[^]*Teste<\/h4>[^]*Mega Toys[^]*value="teste" selected/;
  assert.match(pipe.innerHTML, moved);
  await app.node('#btn-refresh').onclick();
  assert.match(pipe.innerHTML, moved);
  assert.equal(writes, 1);
});

test('a refresh started before a successful quote save cannot restore the old quote', async () => {
  const quote = { id: 1, supplier_name: 'Mega Toys', status: 'cotando', unit_price: null };
  let finishRead;
  let reads = 0;
  const app = dashboard(async (url, opts) => {
    if (!url.includes('/supplier_quotes?')) return Response.json([]);
    if (opts.method === 'PATCH') {
      Object.assign(quote, JSON.parse(opts.body));
      return Response.json([quote]);
    }
    const response = Response.json([quote]);
    if (++reads === 2) return new Promise((resolve) => { finishRead = () => resolve(response); });
    return response;
  });
  const form = { dataset: { quoteId: '1' }, elements: { status: { value: 'cotando' }, unit_price: { value: '' } } };
  app.quoteForms.push(form);
  await app.load();
  app.tabs[2].onclick();
  const refresh = app.node('#btn-refresh').onclick();
  editQuote(form, 'status', 'teste');
  editQuote(form, 'unit_price', '12,35');
  await form.onsubmit({ preventDefault() {} });
  const pipe = app.node('#pipe');
  const saved = /Teste<\/h4>[^]*Mega Toys[^]*value="12,35"[^]*value="teste" selected/;
  assert.match(pipe.innerHTML, saved);
  finishRead();
  await refresh;
  assert.match(pipe.innerHTML, saved);
});

test('denied and empty quote updates leave the supplier in its original stage', async () => {
  const responses = [Response.json({ code: '42501' }, { status: 403 }), Response.json([])];
  const app = dashboard(async (url, opts) => {
    if (!url.includes('/supplier_quotes?')) return Response.json([]);
    if (opts.method === 'PATCH') return responses.shift();
    return Response.json([{ id: 1, supplier_name: 'DM Toys', status: 'cotando' }]);
  });
  const form = { dataset: { quoteId: '1' }, elements: { status: { value: 'escalando' }, unit_price: { value: '' } } };
  app.quoteForms.push(form);
  await app.load();
  app.tabs[2].onclick();
  editQuote(form, 'status', 'escalando');
  await form.onsubmit({ preventDefault() {} });
  assert.match(app.node('#pipe-err').textContent, /020_supplier_quote_status\.sql/);
  assert.equal(app.node('#pipe-err').hidden, false);
  await form.onsubmit({ preventDefault() {} });
  assert.match(app.node('#pipe-err').textContent, /A cotação não foi salva/);
  assert.match(app.node('#pipe').innerHTML, /Cotando<\/h4>[^]*DM Toys[^]*value="escalando" selected[^]*Teste<\/h4>/);
  assert.equal(app.state.supplierQuotes[0].status, 'cotando');
});

test('before the status migration, quotes stay visible in Cotando with instructions', async () => {
  const app = dashboard(async (url) => {
    if (!url.includes('/supplier_quotes?')) return Response.json([]);
    return new URL(url).searchParams.get('select').endsWith(',status,unit_price')
      ? Response.json({ code: '42703' }, { status: 400 })
      : Response.json([{ id: 1, supplier_name: 'DM Toys' }]);
  });
  await app.load();
  app.tabs[2].onclick();
  assert.match(app.node('#pipe').innerHTML, /Cotando<\/h4>[^]*DM Toys[^]*020_supplier_quote_status\.sql/);
  assert.doesNotMatch(app.node('#pipe').innerHTML, /pquote-actions/);
});

test('supplier quotes save, reload and clear a unit price without changing stage', async () => {
  const quote = { id: 1, product_name: 'Squishy', supplier_name: 'Mega Toys', status: 'cotando', unit_price: null };
  const writes = [];
  const app = dashboard(async (url, opts) => {
    if (!url.includes('/supplier_quotes?')) return Response.json([]);
    if (opts.method === 'PATCH') {
      assert.equal(new URL(url).searchParams.get('id'), 'eq.1');
      const change = JSON.parse(opts.body);
      writes.push(change);
      Object.assign(quote, change);
    }
    return Response.json([quote]);
  });
  const unitPrice = { value: '' };
  const form = { dataset: { quoteId: '1' }, elements: { status: { value: 'cotando' }, unit_price: unitPrice } };
  const submit = () => form.onsubmit({ preventDefault() {} });
  app.quoteForms.push(form);
  await app.load();
  app.tabs[2].onclick();
  const pipe = app.node('#pipe');
  assert.match(pipe.innerHTML, /Mega Toys.*Sem preço recebido/);
  for (const invalid of ['-1', 'NaN', '2,123', '10000000000']) {
    editQuote(form, 'unit_price', invalid);
    await submit();
    assert.match(app.node('#pipe-err').textContent, /preço unitário/);
  }
  assert.deepEqual(writes, []);
  editQuote(form, 'unit_price', '12,35');
  await submit();
  assert.match(pipe.innerHTML, /Mega Toys.*Preço unit\.: R\$ 12,35/);
  await app.node('#btn-refresh').onclick();
  assert.match(pipe.innerHTML, /Mega Toys.*Preço unit\.: R\$ 12,35/);
  assert.match(pipe.innerHTML, /name="unit_price"[^>]*value="12,35"/);
  editQuote(form, 'unit_price', '0');
  await submit();
  assert.match(pipe.innerHTML, /Mega Toys.*Preço unit\.: R\$ 0,00/);
  editQuote(form, 'unit_price', '');
  await submit();
  assert.match(pipe.innerHTML, /Mega Toys.*Sem preço recebido/);
  assert.deepEqual(writes, [{ unit_price: 12.35 }, { unit_price: 0 }, { unit_price: null }]);
});

test('switching connections discards old supplier forms and late quote reads', async () => {
  let oldReads = 0, finishOld, finishNew;
  const writes = [];
  const app = dashboard(async (url, opts) => {
    if (!url.includes('/supplier_quotes?')) return Response.json([]);
    const isNew = new URL(url).hostname === 'new.example';
    if (opts.method === 'PATCH') {
      writes.push({ isNew, key: opts.headers.apikey });
      return Response.json([{ id: 1, status: 'teste', unit_price: null }]);
    }
    if (isNew) return new Promise((resolve) => { finishNew = resolve; });
    if (++oldReads === 2) return new Promise((resolve) => { finishOld = resolve; });
    return Response.json([{ id: 1, supplier_name: 'Fornecedor antigo', status: 'cotando' }]);
  });
  const form = { dataset: { quoteId: '1' }, elements: { status: { value: 'teste' }, unit_price: { value: '' } } };
  const event = { preventDefault() {} };
  app.quoteForms.push(form);
  await app.load();
  app.tabs[2].onclick();
  editQuote(form, 'status', 'teste');
  const staleSubmit = form.onsubmit;
  const oldLoad = app.load();
  app.node('#cfg-url').value = 'https://new.example';
  app.node('#cfg-key').value = 'mock-new-key';
  const newLoad = app.node('#cfg-save').onclick();
  await staleSubmit(event);
  finishNew(Response.json([{ id: 1, supplier_name: 'Fornecedor novo', status: 'cotando' }]));
  await newLoad;
  finishOld(Response.json([{ id: 1, supplier_name: 'Resposta antiga', status: 'cotando' }]));
  await oldLoad;
  await staleSubmit(event);
  assert.deepEqual(writes, []);
  assert.match(app.node('#pipe').innerHTML, /Fornecedor novo/);
  assert.doesNotMatch(app.node('#pipe').innerHTML, /Resposta antiga/);
  editQuote(form, 'status', 'teste');
  await form.onsubmit(event);
  assert.deepEqual(writes, [{ isNew: true, key: 'mock-new-key' }]);
});

test('saving one quote preserves unsaved fields in other supplier forms', async () => {
  const rows = [
    { id: 1, supplier_name: 'Mega Toys', status: 'cotando', unit_price: null },
    { id: 2, supplier_name: 'Innovo', status: 'cotando', unit_price: null }
  ];
  const app = dashboard(async (url, opts) => {
    if (!url.includes('/supplier_quotes?')) return Response.json([]);
    if (opts.method !== 'PATCH') return Response.json(rows);
    assert.equal(new URL(url).searchParams.get('id'), 'eq.1');
    Object.assign(rows[0], JSON.parse(opts.body));
    return Response.json([rows[0]]);
  });
  const first = { dataset: { quoteId: '1' }, elements: { status: { value: 'cotando' }, unit_price: { value: '12,35' } } };
  const second = { dataset: { quoteId: '2' } };
  app.quoteForms.push(first, second);
  await app.load();
  app.tabs[2].onclick();
  editQuote(first, 'unit_price', '12,35');
  editQuote(second, 'unit_price', '39,90');
  editQuote(second, 'status', 'teste');
  await first.onsubmit({ preventDefault() {} });
  const pipe = app.node('#pipe').innerHTML;
  assert.match(pipe, /Mega Toys.*Preço unit\.: R\$ 12,35/);
  assert.match(pipe, /Innovo.*Sem preço recebido.*data-quote-id="2".*value="39,90".*value="teste" selected/);
  assert.equal(rows[1].unit_price, null);
  assert.equal(rows[1].status, 'cotando');
});

test('supplier quote prices accept Brazilian currency and grouping as well as decimal dots', async () => {
  const quote = { id: 1, supplier_name: 'Mega Toys', status: 'cotando', unit_price: null };
  const writes = [];
  const app = dashboard(async (url, opts) => {
    if (!url.includes('/supplier_quotes?')) return Response.json([]);
    if (opts.method === 'PATCH') {
      const { unit_price } = JSON.parse(opts.body);
      writes.push(unit_price);
      quote.unit_price = unit_price;
    }
    return Response.json([quote]);
  });
  const price = { value: '' };
  const form = { dataset: { quoteId: '1' }, elements: { status: { value: 'cotando' }, unit_price: price } };
  app.quoteForms.push(form);
  await app.load();
  app.tabs[2].onclick();
  for (const text of ['1.234,56', '1234,57', '1234.58', 'R$ 12,50', 'R$\u00a01.234,59', '1.234']) {
    editQuote(form, 'unit_price', text);
    await form.onsubmit({ preventDefault() {} });
    assert.equal(app.node('#pipe-err').hidden, true);
  }
  for (const text of ['1.23,45', 'R$', '1.234.567.890.123,00']) {
    editQuote(form, 'unit_price', text);
    await form.onsubmit({ preventDefault() {} });
    assert.match(app.node('#pipe-err').textContent, /preço unitário/);
  }
  assert.deepEqual(writes, [1234.56, 1234.57, 1234.58, 12.5, 1234.59, 1234]);
});

test('reverting a quote draft lets refresh show the server price and a stage save leaves it alone', async () => {
  const quote = { id: 1, supplier_name: 'Mega Toys', status: 'cotando', unit_price: 12.5 };
  const writes = [];
  const app = dashboard(async (url, opts) => {
    if (!url.includes('/supplier_quotes?')) return Response.json([]);
    if (opts.method === 'PATCH') {
      const change = JSON.parse(opts.body);
      writes.push(change);
      Object.assign(quote, change);
    }
    return Response.json([quote]);
  });
  const form = {
    dataset: { quoteId: '1' },
    elements: { status: { value: 'cotando' }, unit_price: { value: '12,5' } }
  };
  app.quoteForms.push(form);
  await app.load();
  app.tabs[2].onclick();
  editQuote(form, 'unit_price', '20,00');
  editQuote(form, 'unit_price', 'R$ 12,50');
  quote.unit_price = 42.35;
  await app.node('#btn-refresh').onclick();
  assert.match(app.node('#pipe').innerHTML, /name="unit_price"[^>]*value="42,35"/);
  editQuote(form, 'status', 'teste');
  await form.onsubmit({ preventDefault() {} });
  assert.deepEqual(writes, [{ status: 'teste' }]);
  assert.equal(quote.unit_price, 42.35);
  assert.match(app.node('#pipe').innerHTML, /Teste<\/h4>[^]*R\$ 42,35/);
});

test('CSV export escapes formula prefixes, separators and line breaks without changing numbers', () => {
  const { csvCell } = dashboard();
  for (const prefix of ['=', '+', '-', '@', '\t', ' =']) {
    assert.equal(csvCell(prefix + 'text'), "'" + prefix + 'text');
  }
  assert.equal(csvCell('\rtext'), '"\'\rtext"');
  assert.equal(csvCell('Nome; "Extra"'), '"Nome; ""Extra"""');
  assert.equal(csvCell(-10), '-10');
});
