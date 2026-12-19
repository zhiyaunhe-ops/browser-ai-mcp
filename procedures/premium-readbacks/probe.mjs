const workbenchPath = '/nccloud/resources/workbench/public/common/main/index.html';
const portalPath = workbenchPath.replace('/nccloud/', '/yonbip/');
const openingNode = '20020401-20020401PAGE';

function requiredText(value, name) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${name} is required`);
  return value.trim();
}

function count(value, name) {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`Invalid ${name}`);
  return value;
}

function expectedValues(values, name) {
  if (!Array.isArray(values) || !values.length) throw new Error(`${name} must not be empty`);
  const keys = values.map(value => requiredText(value, name));
  if (new Set(keys).size !== keys.length) throw new Error(`${name} contains duplicates`);
  return keys;
}

function validateChecks(checks, name) {
  if (!Array.isArray(checks) || !checks.length) throw new Error(`${name} must not be empty`);
  return checks.map(({ selector, equals, editable }) => {
    if (typeof equals !== 'string') throw new Error(`${name} needs exact expected text`);
    if (editable !== undefined && typeof editable !== 'boolean') throw new Error(`Invalid ${name} editable flag`);
    return { selector: requiredText(selector, name), equals, ...(editable === undefined ? {} : { editable }) };
  });
}

async function premiumUrl(page) {
  const url = new URL(await page.url());
  if (url.pathname === portalPath) {
    const href = await page.evaluate(() => document.querySelector('iframe#forwardFrame')?.contentDocument?.location.href);
    const inner = href && new URL(href);
    if (inner?.origin !== url.origin || inner.pathname !== workbenchPath) throw new Error('高级版工作台尚未就绪');
    return inner;
  }
  if (!/^https?:$/.test(url.protocol) || !/^\/nccloud(?:\/|$)/.test(url.pathname)) {
    throw new Error('Open the YonBIP 高级版 NC Cloud page first');
  }
  return url;
}

async function waitForEvidence(read, timeoutMs, error) {
  const until = Date.now() + timeoutMs;
  do {
    const value = await read();
    if (value) return value;
    const remaining = until - Date.now();
    if (remaining <= 0) break;
    await new Promise(resolve => setTimeout(resolve, Math.min(200, remaining)));
  } while (Date.now() < until);
  throw new Error(error);
}

async function registerNode(page, target, nodeKey, title, timeoutMs, forwarded) {
  const home = new URL(target);
  home.hash = '/';
  if (!forwarded) await page.goto(home.href, { waitUntil: 'commit', timeout: timeoutMs });
  const selector = '.global-search-wrapper input.search-input, input.ant-select-search__field';
  await waitForEvidence(() => page.evaluate(selector => {
    const root = document.querySelector('iframe#forwardFrame')?.contentDocument || document;
    const inputs = [...root.querySelectorAll(selector)].filter(input => input.getClientRects().length);
    return inputs.length === 1;
  }, selector), timeoutMs, '高级版工作台搜索框未就绪');
  await page.click(selector);
  await page.fill(selector, title);
  await waitForEvidence(() => page.evaluate(title => {
    const root = document.querySelector('iframe#forwardFrame')?.contentDocument || document;
    const matches = [...root.querySelectorAll('.global-search-wrapper .search-result .menu-item a.item-text, .ant-select-dropdown-menu-item')]
      .filter(item => item.getClientRects().length && item.innerText.trim() === title);
    if (matches.length > 1) throw new Error('高级版工作台存在同名节点');
    if (!matches.length) return false;
    matches[0].click();
    return true;
  }, title), timeoutMs, '高级版工作台找不到指定节点');
  if (!forwarded) await waitForEvidence(() => page.evaluate(nodeKey => {
    const registry = sessionStorage.getItem('NCCAPPURL');
    return !!registry && Object.hasOwn(JSON.parse(registry), nodeKey);
  }, nodeKey), timeoutMs, '打开的高级版节点与节点编码不符');
}

async function openNode(page, { nodeKey, marker, menuTitle, timeoutMs = 15000, ajax = false, framePath }) {
  if (!/^[\w-]+$/.test(requiredText(nodeKey, 'nodeKey'))) throw new Error('Invalid nodeKey');
  requiredText(marker, 'marker');
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) throw new Error('Invalid timeoutMs');
  const current = await premiumUrl(page);
  const target = new URL(workbenchPath, current.origin);
  target.hash = `/ifr?page=${nodeKey}`;
  const forwarded = new URL(await page.url()).pathname === portalPath;
  const currentNode = new URLSearchParams(current.hash.split('?')[1]).get('page');
  if (current.pathname !== workbenchPath || currentNode !== nodeKey) {
    if (menuTitle !== undefined) {
      await registerNode(page, target, nodeKey, requiredText(menuTitle, 'menuTitle'), timeoutMs, forwarded);
    } else if (forwarded && !(ajax && currentNode?.startsWith(nodeKey + '-'))) {
      throw new Error('请先在工作台打开目标菜单并使用实际 nodeKey');
    }
    if (!forwarded && await page.url() !== target.href) await page.goto(target.href, { waitUntil: 'commit', timeout: timeoutMs });
  }
  await waitForEvidence(() => page.evaluate(({ nodeKey, marker, ajax, framePath }) => {
    const root = document.querySelector('iframe#forwardFrame')?.contentDocument || document;
    const active = new URLSearchParams(root.location.hash.split('?')[1]).get('page');
    if (active !== nodeKey && !(ajax && active?.startsWith(nodeKey + '-'))) return false;
    const [frame, other] = [...root.querySelectorAll('#mainiframe')].filter(f => f.getClientRects().length);
    if (other) return false;
    const doc = frame?.contentDocument;
    return !!doc?.querySelector(marker) && doc.readyState !== 'loading' &&
      (!framePath || frame.contentWindow.location.pathname === framePath) &&
      (!ajax || typeof frame.contentWindow['nc-lightapp-front']?.ajax === 'function');
  }, { nodeKey, marker, ajax, framePath }), timeoutMs, `NC Cloud node did not become ready: ${nodeKey}`);
  return { ok: true, nodeKey };
}

function amountInCents(value, name) {
  const raw = value?.value ?? value?.display;
  if (typeof raw !== 'number' && typeof raw !== 'string') throw new Error(`Missing ${name}`);
  const text = String(raw).trim();
  if (!/^-?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2}0*)?$/.test(text)) throw new Error(`Invalid ${name}`);
  const [whole, fraction = ''] = text.replace(/,/g, '').replace(/^-/, '').split('.');
  const cents = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0').slice(0, 2));
  return text.startsWith('-') ? -cents : cents;
}

function amountFromCents(value) {
  const cents = Number(value);
  if (!Number.isSafeInteger(cents)) throw new Error('Opening total exceeds exact cent precision');
  return cents / 100;
}

async function openingTotals(page, input) {
  const year = String(input.year);
  const period = String(input.period);
  if (!/^\d{4}$/.test(year) || !/^(?:0?[1-9]|1[0-2])$/.test(period)) throw new Error('Invalid year or period');
  const query = {
    pk_accountingbook: requiredText(input.bookId, 'bookId'),
    year,
    period: String(Number(period)).padStart(2, '0'),
    pk_currtype: requiredText(input.currencyId, 'currencyId'),
    isIncludeStop: false
  };
  const expected = amountInCents({ value: input.expectedDifference ?? 0 }, 'expected difference');
  await openNode(page, { nodeKey: openingNode, marker: 'body', ajax: true,
    framePath: '/nccloud/resources/gl/openBalance/pages/main/index.html',
    menuTitle: input.menuTitle, timeoutMs: input.timeoutMs });
  const totals = await page.evaluate(({ query, timeoutMs, openingNode }) => {
    const root = document.querySelector('iframe#forwardFrame')?.contentDocument || document;
    const active = new URLSearchParams(root.location.hash.split('?')[1]).get('page');
    const frames = [...root.querySelectorAll('#mainiframe')].filter(f => f.getClientRects().length);
    if (frames.length !== 1 || (active !== openingNode && !active?.startsWith(openingNode + '-'))) throw new Error('总账期初余额节点已切换');
    const frame = frames[0].contentWindow;
    const api = frame?.['nc-lightapp-front'];
    if (typeof api?.ajax !== 'function') throw new Error('高级版总账查询组件未就绪');
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('总账期初查询超时')), timeoutMs);
      api.ajax({
        url: '/nccloud/gl/voucher/getInit.do',
        type: 'POST',
        data: query,
        success: result => {
          clearTimeout(timer);
          resolve(result);
        },
        error: () => {
          clearTimeout(timer);
          reject(new Error('总账期初查询失败'));
        }
      });
    });
  }, { query, timeoutMs: input.timeoutMs ?? 15000, openingNode });
  if (totals?.success === false) throw new Error('总账期初查询失败');
  const rows = totals?.data?.initvos;
  if (!Array.isArray(rows) || rows.some(row => !['Y', 'N'].includes(row?.endflag?.value))) {
    throw new Error('缺少可识别的总账期初科目行');
  }
  const leaves = rows.filter(row => row.endflag.value === 'Y');
  if (!leaves.length) throw new Error('查询没有返回末级科目');
  let debit = 0n;
  let credit = 0n;
  for (const row of leaves) {
    debit += amountInCents(row.localdebitamount, '账簿本币借方累计');
    credit += amountInCents(row.localcreditamount, '账簿本币贷方累计');
  }
  return { ok: debit - credit === expected, leaves: leaves.length, debit: amountFromCents(debit),
    credit: amountFromCents(credit), amountDiff: amountFromCents(debit - credit) };
}

async function readTable(page, table, requiredColumns, modulePath) {
  await premiumUrl(page);
  const checks = validateChecks(table?.checks, 'table.checks');
  const rowSelector = requiredText(table.rowSelector, 'rowSelector');
  const totalSelector = requiredText(table.totalSelector, 'totalSelector');
  const columns = Object.fromEntries(requiredColumns.map(key => [key, requiredText(table.columns?.[key], key)]));
  const result = await readEvidence(page, { checks, rowSelector, totalSelector, columns, frameSelector: table.frameSelector, modulePath });
  if (result.wrongModule) return { ok: false, reason: 'wrong_module' };
  if (result.context.some(check => !matched(check))) {
    return { ok: false, reason: 'context_mismatch', context: result.context };
  }
  const total = count(result.total, 'result total');
  if (!Array.isArray(result.rows) || result.rows.length > total) throw new Error('列表行与查询总数不一致');
  return { ok: true, total, rows: result.rows, complete: result.rows.length === total };
}

function matched(check) {
  return check.actual === check.expected && (check.expectedEditable === undefined ||
    check.actualEditable === check.expectedEditable);
}

function readEvidence(page, options) {
  return page.evaluate(({ checks, rowSelector, totalSelector, columns, hash, frameSelector, modulePath }) => {
    const root = document.querySelector('iframe#forwardFrame')?.contentDocument || document;
    if (hash && root.location.hash !== hash) throw new Error('高级版节点已切换');
    const frames = [...root.querySelectorAll(frameSelector ?? '#mainiframe')].filter(f => f.getClientRects().length);
    const doc = frames.length === 1 ? frames[0].contentDocument : frames.length || hash || frameSelector ? null : root;
    if (!doc?.body || doc.readyState === 'loading') throw new Error('高级版业务页尚未就绪');
    if (modulePath && !doc.location.pathname.startsWith(modulePath)) return { wrongModule: true };
    const find = (root, selector) => {
      const nodes = Array.from(root.querySelectorAll(selector)).filter(node => node.getClientRects().length);
      return nodes.length === 1 ? nodes[0] : null;
    };
    const read = node => {
      if (!node) return null;
      if (node.matches('input[type="checkbox"], input[type="radio"]')) return String(node.checked);
      return (typeof node.value === 'string' ? node.value : node.innerText ?? node.textContent).trim();
    };
    const context = checks.map(({ selector, equals, editable }) => {
      const node = find(doc, selector);
      const answer = { selector, expected: equals, actual: read(node) };
      if (editable !== undefined) {
        answer.expectedEditable = editable;
        answer.actualEditable = node ? !node.matches(':disabled, [aria-disabled="true"], [aria-readonly="true"]') &&
          !node.readOnly && (node.matches('input, textarea, select') || node.isContentEditable) : null;
      }
      return answer;
    });
    if (!rowSelector) return context;
    if (context.some(check => check.actual !== check.expected ||
      (check.expectedEditable !== undefined && check.actualEditable !== check.expectedEditable))) return { context };
    const totalText = read(find(doc, totalSelector));
    const match = totalText?.match(/^(?:查询成功[，,]\s*)?共\s*(.+?)\s*条[。.]?$/);
    const numberText = match?.[1] ?? totalText;
    const total = /^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(numberText) ? Number(numberText.replace(/,/g, '')) : null;
    const rows = Array.from(doc.querySelectorAll(rowSelector))
      .filter(node => node.getClientRects().length && !node.matches('.empty-table, .u-table-placeholder'))
      .map(row => Object.fromEntries(Object.entries(columns).map(([key, selector]) => [key, read(find(row, selector))])));
    return { context, total, rows };
  }, options);
}

function checkRows(list, keys, identify, requiredColumns) {
  if (!list.ok) return list;
  if (!list.complete) return { ok: false, reason: 'incomplete_rows', total: list.total, rowCount: list.rows.length };
  for (const row of list.rows) {
    for (const key of requiredColumns) requiredText(row[key], `列表行 ${key}`);
  }
  const index = new Map();
  for (const row of list.rows) {
    const key = identify(row);
    const matches = index.get(key) ?? [];
    matches.push(row);
    index.set(key, matches);
  }
  const items = keys.map(key => ({ key, matches: index.get(key) ?? [] }));
  return { ok: items.every(item => item.matches.length === 1), total: list.total, items };
}

async function bankAccounts(page, input) {
  if (input.subaccounts !== undefined) {
    const key = ({ accountCode, currency }) =>
      JSON.stringify([requiredText(accountCode, 'accountCode'), requiredText(currency, 'currency')]);
    if (!Array.isArray(input.subaccounts)) throw new Error('subaccounts must be an array');
    const expected = expectedValues(input.subaccounts.map(key), 'subaccounts');
    const columns = ['accountCode', 'currency', 'subaccountCode'];
    const matches = checkRows(await readTable(page, input.table, columns), expected, key, columns);
    if (!matches.items) return matches;
    return { ...matches, items: matches.items.map(({ key, matches }) => {
      const [accountCode, currency] = JSON.parse(key);
      return { accountCode, currency, matches };
    }) };
  }
  const expected = count(input.expectedCount, 'expectedCount');
  const list = await readTable(page, input.table, []);
  if (!list.ok) return list;
  return { ok: list.total === expected, enabledCount: list.total, visibleRows: list.rows.length };
}

async function masterRecords(page, input) {
  const names = expectedValues(input.expectedNames, 'expectedNames');
  const columns = ['code', 'name'];
  return checkRows(await readTable(page, input.table, columns), names, row => row.name, columns);
}

async function arapOpening(page, input) {
  const { side } = input;
  if (side !== 'ar' && side !== 'ap') throw new Error('side must be ar or ap');
  const module = side === 'ar' ? 'receivablebill' : 'payablebill';
  const list = await readTable(page, input.table, ['code', 'currency', 'localAmount'],
    `/nccloud/resources/arap/${module}/`);
  if (!list.ok) return { ...list, side };
  if (!list.complete) return { ok: false, side, reason: 'incomplete_rows', total: list.total, rowCount: list.rows.length };
  const codes = new Set();
  const currencies = new Set();
  let localAmount = 0n;
  for (const row of list.rows) {
    const code = requiredText(row.code, '单据号');
    if (codes.has(code)) return { ok: false, side, reason: 'duplicate_code', code };
    codes.add(code);
    currencies.add(requiredText(row.currency, '原币币种'));
    localAmount += amountInCents({ value: row.localAmount }, '组织本币金额');
  }
  return { ok: true, side, count: list.total, localAmount: amountFromCents(localAmount), currencies: [...currencies].sort() };
}

async function runtimeFields(page, input) {
  const current = await premiumUrl(page);
  const nodeKey = requiredText(input.nodeKey, 'nodeKey');
  if (current.pathname !== workbenchPath || new URLSearchParams(current.hash.split('?')[1]).get('page') !== nodeKey) {
    return { ok: false, reason: 'wrong_node' };
  }
  const context = validateChecks(input.checks, 'checks');
  const fields = validateChecks(input.fields, 'fields');
  const results = await readEvidence(page, { checks: [...context, ...fields], hash: current.hash });
  const checks = results.slice(0, context.length);
  const observed = results.slice(context.length);
  if (checks.some(check => !matched(check))) return { ok: false, reason: 'context_mismatch', checks };
  return { ok: observed.every(matched), fields: observed };
}

async function importReadback(page, input) {
  const codes = expectedValues(input.expectedCodes, 'expectedCodes');
  const expectedJobId = requiredText(input.expectedJobId, 'expectedJobId');
  const job = input.job;
  if (!job || job.id !== expectedJobId) return { ok: false, reason: 'wrong_job' };
  if (job.status !== 'completed') return { ok: false, reason: 'job_not_completed', jobId: job.id };
  const succeeded = count(job.succeeded, 'job.succeeded');
  const failed = count(job.failed, 'job.failed');
  if (failed || succeeded !== codes.length) {
    return { ok: false, reason: 'job_count_mismatch', jobId: job.id, succeeded, failed };
  }
  const expectedRows = input.expectedRows ?? {};
  const expectedFields = new Set();
  for (const [code, fields] of Object.entries(expectedRows)) {
    if (!codes.includes(code) || !fields || typeof fields !== 'object' || Array.isArray(fields)) {
      throw new Error('expectedRows must map expected codes to column values');
    }
    for (const [field, value] of Object.entries(fields)) {
      if (field === 'code' || typeof value !== 'string') throw new Error('expectedRows needs exact text for non-code columns');
      expectedFields.add(field);
    }
  }
  const columns = ['code', ...expectedFields];
  const result = checkRows(await readTable(page, input.table, columns), codes, row => row.code, ['code']);
  const discrepancies = result.items?.flatMap(({ key, matches }) => {
    if (matches.length !== 1 || !Object.hasOwn(expectedRows, key)) return [];
    return Object.entries(expectedRows[key]).filter(([field, expected]) => matches[0][field] !== expected)
      .map(([field, expected]) => ({ code: key, field, expected, actual: matches[0][field] }));
  }) ?? [];
  return { ...result, ok: result.ok && !discrepancies.length,
    ...(discrepancies.length ? { discrepancies } : {}), jobId: job.id, jobSource: 'supplied_receipt' };
}

export async function probe({ page, input } = {}) {
  switch (input?.action) {
    case 'workbench': return openNode(page, input);
    case 'openingTotals': return openingTotals(page, input);
    case 'bankAccounts': return bankAccounts(page, input);
    case 'masterRecords': return masterRecords(page, input);
    case 'arapOpening': return arapOpening(page, input);
    case 'runtimeFields': return runtimeFields(page, input);
    case 'importReadback': return importReadback(page, input);
    default: throw new Error('Choose workbench, openingTotals, arapOpening, bankAccounts, masterRecords, runtimeFields or importReadback');
  }
}
