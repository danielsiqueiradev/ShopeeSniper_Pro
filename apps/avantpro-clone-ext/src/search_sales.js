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

function searchSaleCount(value, floor = false) {
  if (Number.isSafeInteger(value)) return floor ? null : value;
  const [, integer, fraction = '', unit, plus] = value.match(SEARCH_SALE_TEXT);
  if (!integer || Boolean(plus) !== floor || (fraction && (!unit || fraction.length > 3))) return null;
  const count = Number(integer.replace(/\./g, '')) * (unit ? 1000 : 1) +
    (fraction ? Number(fraction.padEnd(3, '0')) : 0);
  return Number.isSafeInteger(count) && (!floor || count <= 2147483647) ? count : null;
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
  let monthly = null, floor = null, historical = null, explicitHistorical = null;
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
    const isMonthly = (value) => typeof value === 'string' && SEARCH_SALE_MONTH.test(value);
    const readCounter = (counter) => {
      const text = counter.filter((value) => typeof value === 'string');
      const labeled = text.filter(isMonthly);
      const hasStandaloneLabel = labeled.some((value) => !/\d/.test(value));
      if (text.some((value) => value.includes('+'))) {
        for (const value of text) {
          if (hasStandaloneLabel || isMonthly(value)) floor ??= searchSaleCount(value, true);
        }
        return;
      }
      if (labeled.length) {
        for (const value of labeled) monthly ??= searchSaleCount(value);
        if (hasStandaloneLabel) {
          for (const value of counter) monthly ??= searchSaleCount(value);
        }
      } else {
        for (const value of counter) historical ??= searchSaleCount(value);
      }
    };
    readCounter(safe.filter(([key]) => !key.startsWith('historical_')).map(([, value]) => value));

    const historyText = safe.find(([key]) => key === 'historical_sold_count_text')?.[1];
    const historyCount = safe.find(([key]) => key === 'historical_sold_count')?.[1];
    if (historyCount !== undefined && !isMonthly(historyCount)) {
      explicitHistorical ??= searchSaleCount(historyCount);
    }
    readCounter([historyText, isMonthly(historyCount) ? historyCount : undefined]
      .filter((value) => value !== undefined));
  }
  for (const owner of new Set([item, entry])) {
    read(SEARCH_SALE_BLOCKS[0], owner.item_card_displayed_asset?.sold_count);
    read(SEARCH_SALE_BLOCKS[1], owner.item_card_display_sold_count);
  }
  const result = { ...item };
  let sold = result.sold;
  if (sold != null && result.historical_sold > 0 && sold >= result.historical_sold * 0.9) {
    sold = null;
  } else if (sold != null && result.historical_sold == null && isPdpShape(result)) {
    result.historical_sold = sold;
    sold = null;
  }
  if (result.sold != null && sold === null) result.sold = null;
  if (result.sold_30_days == null && (sold != null || monthly != null)) result.sold_30_days = sold ?? monthly;
  const lifetime = explicitHistorical ?? historical;
  if (result.historical_sold == null && lifetime != null) result.historical_sold = lifetime;
  if (result.sold_30_days == null && floor !== null) result.sold_30_days_floor = floor;
  else if (result.sold_30_days != null) delete result.sold_30_days_floor;
  if (diagnostics) result.searchSalesFields = fields;
  return result;
}
