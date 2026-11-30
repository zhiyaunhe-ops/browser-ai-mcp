const REQUIRED_FIELDS = ['detailPath', 'billnum', 'serviceCode', 'id', 'expectedCode'];

function requireNonEmptyString(value, name) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new TypeError(`${name} must be a non-empty string`);
  }
  return value;
}

function validateDetailPath(value) {
  requireNonEmptyString(value, 'input.detailPath');
  if (!value.startsWith('/')) {
    throw new Error('input.detailPath must be an absolute path');
  }
  if (!value.endsWith('/bill/detail')) {
    throw new Error('input.detailPath must end with /bill/detail');
  }
  const segments = value.slice(1).split('/');
  for (const segment of segments) {
    if (!/^[A-Za-z0-9_-]+$/.test(segment)) {
      throw new Error('input.detailPath contains an invalid segment');
    }
  }
  return value;
}

async function fetchDetailInPage({ detailPath, params }) {
  let response;
  try {
    response = await fetch(`${detailPath}?${new URLSearchParams(params).toString()}`, {
      method: 'GET',
      credentials: 'same-origin',
      redirect: 'manual',
    });
  } catch {
    return { ok: false, reason: 'network_error' };
  }
  if (!response || response.status === 0 || response.type === 'opaqueredirect' || response.redirected || !response.ok) {
    return { ok: false, reason: 'http_failure' };
  }
  let payload;
  try {
    payload = JSON.parse(await response.text());
  } catch {
    return { ok: false, reason: 'invalid_json' };
  }
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, reason: 'invalid_payload' };
  }
  if (Object.prototype.hasOwnProperty.call(payload, 'code') && payload.code !== 200 && payload.code !== '200') {
    return { ok: false, reason: 'business_error' };
  }
  if (Object.prototype.hasOwnProperty.call(payload, 'errcode') && payload.errcode !== 0 && payload.errcode !== '0') {
    return { ok: false, reason: 'business_error' };
  }
  const data = payload.data;
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    return { ok: false, reason: 'data_missing' };
  }
  const bill = data.bill;
  const body = bill !== null && typeof bill === 'object' && !Array.isArray(bill) ? bill : data;
  const rawCode = body.billcode !== undefined && body.billcode !== null ? body.billcode : body.code;
  if (typeof rawCode !== 'string' && typeof rawCode !== 'number') {
    return { ok: false, reason: 'bill_code_missing' };
  }
  const billCode = String(rawCode).trim();
  if (billCode === '') {
    return { ok: false, reason: 'bill_code_missing' };
  }
  const rawAmount = body.nsummny;
  let amount;
  if (typeof rawAmount === 'number') {
    if (!Number.isFinite(rawAmount)) {
      return { ok: false, reason: 'amount_invalid' };
    }
    amount = rawAmount;
  } else if (typeof rawAmount === 'string') {
    const text = rawAmount.trim();
    const parsed = text === '' ? Number.NaN : Number(text);
    if (!Number.isFinite(parsed)) {
      return { ok: false, reason: 'amount_invalid' };
    }
    amount = parsed;
  } else {
    return { ok: false, reason: 'amount_invalid' };
  }
  return { ok: true, billCode, amount };
}

export async function probe({ page, input } = {}) {
  if (!page || typeof page.evaluate !== 'function') {
    throw new TypeError('page.evaluate is required');
  }
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError('input must be an object');
  }
  for (const field of REQUIRED_FIELDS) {
    requireNonEmptyString(input[field], `input.${field}`);
  }
  const detailPath = validateDetailPath(input.detailPath);
  const params = {
    billnum: input.billnum,
    serviceCode: input.serviceCode,
    id: input.id,
    terminalType: '1',
    locale: 'zh_CN',
  };
  const outcome = await page.evaluate(fetchDetailInPage, { detailPath, params });
  if (!outcome || outcome.ok !== true) {
    const reason = outcome && typeof outcome.reason === 'string' ? outcome.reason : 'unknown_error';
    throw new Error(`detail query rejected: ${reason}`);
  }
  if (outcome.billCode !== input.expectedCode.trim()) {
    throw new Error('detail query rejected: bill_code_mismatch');
  }
  const amount = outcome.amount;
  if (typeof amount !== 'number' || !Number.isFinite(amount)) {
    throw new Error('detail query rejected: amount_invalid');
  }
  return { billCode: outcome.billCode, amount };
}
