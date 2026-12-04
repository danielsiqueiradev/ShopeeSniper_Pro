const SEARCH_ITEMS_ROUTE = '/api/v4/search/search_items';
const SEARCH_SALE_BLOCKS = ['item_card_displayed_asset.sold_count', 'item_card_display_sold_count'];
const SEARCH_SALE_KEYS = ['historical_sold_count', 'historical_sold_count_text',
  'display_sold_count', 'display_sold_count_text', 'count', 'value', 'text', 'label'];
const SEARCH_SALE_MONTH = /(?:^|[\s/])mês$/iu;
const SEARCH_SALE_TEXT = /^(?:(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d+))?\s*(mil|k)?\s*(\+)?\s*)?(?:vendid[oa]s?(?:(?:\s*\/\s*|\s+(?:no|por)\s+)mês)?|\/?mês)?$/iu;

function searchSaleValue(value) {
  if (Number.isSafeInteger(value) && value >= 0) return value;
  if (typeof value !== 'string' || value.length > 64) return null;
  const text = value.trim();
  return text && SEARCH_SALE_TEXT.test(text) ? text : null;
}

function searchSaleCount(value) {
  if (Number.isSafeInteger(value)) return value;
  const [, integer, fraction = '', unit, plus] = value.match(SEARCH_SALE_TEXT);
  if (!integer || plus || (fraction && (!unit || fraction.length > 3))) return null;
  const count = Number(integer.replace(/\./g, '')) * (unit ? 1000 : 1) +
    (fraction ? Number(fraction.padEnd(3, '0')) : 0);
  return Number.isSafeInteger(count) ? count : null;
}

function cleanSearchSaleFields(fields) {
  const clean = {};
  for (const block of SEARCH_SALE_BLOCKS) {
    for (const field of [block, ...SEARCH_SALE_KEYS.map((key) => block + '.' + key)]) {
      if (!Object.hasOwn(fields || {}, field)) continue;
      clean[field] = searchSaleValue(fields[field]);
    }
  }
  return clean;
}

function searchCardItem(entry, isPdpShape, diagnostics = false) {
  const hasId = (item) => item?.itemid || item?.item_id;
  const item = [entry?.item_basic, entry?.item_data, entry].find(hasId);
  if (!item) return null;
  const fields = {};
  let monthly = null, historical = null;
  function read(path, block) {
    if (block === undefined) return;
    const values = block && typeof block === 'object'
      ? SEARCH_SALE_KEYS.filter((key) => Object.hasOwn(block, key)).map((key) => [key, block[key]])
      : [['', block]];
    if (!values.length) fields[path] ??= null;
    const safe = values.map(([key, raw]) => {
      const value = searchSaleValue(raw);
      const field = key ? path + '.' + key : path;
      if (value !== null || !Object.hasOwn(fields, field)) fields[field] = value;
      return [key, value];
    }).filter(([, value]) => value !== null);
    const labeled = safe.filter(([, value]) => typeof value === 'string' && SEARCH_SALE_MONTH.test(value));
    if (labeled.length) {
      const exact = labeled.map(([, value]) => searchSaleCount(value)).find((count) => count !== null);
      if (exact !== undefined) monthly ??= exact;
      else if (labeled.every(([, value]) => !/\d/.test(value))) {
        const paired = safe.find(([key, value]) =>
          ['display_sold_count', 'display_sold_count_text', 'count', 'value', 'text'].includes(key) &&
          searchSaleCount(value) !== null);
        if (paired) monthly ??= searchSaleCount(paired[1]);
      }
    }
    for (const [key, value] of safe) {
      if (typeof value === 'string' && SEARCH_SALE_MONTH.test(value)) continue;
      if (labeled.length && ['', 'display_sold_count', 'display_sold_count_text', 'count', 'value', 'text'].includes(key)) continue;
      historical ??= searchSaleCount(value);
    }
  }
  for (const owner of new Set([item, entry])) {
    read(SEARCH_SALE_BLOCKS[0], owner.item_card_displayed_asset?.sold_count);
    read(SEARCH_SALE_BLOCKS[1], owner.item_card_display_sold_count);
  }
  const result = { ...item };
  if (result.sold_30_days == null && result.sold == null && monthly !== null) result.sold_30_days = monthly;
  if (result.historical_sold == null && historical !== null) {
    if (result.sold != null && isPdpShape(result)) result.historical_sold = result.sold;
    else {
      if (result.sold_30_days == null && result.sold != null) result.sold_30_days = result.sold;
      result.historical_sold = historical;
    }
  }
  if (diagnostics) result.searchSalesFields = fields;
  return result;
}
