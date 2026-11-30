const HTTP_PROTOCOLS = new Set(['http:', 'https:']);

function parseLocation(value) {
  if (typeof value !== 'string') return null;
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

function httpOrigin(location) {
  return location && HTTP_PROTOCOLS.has(location.protocol) ? location.origin : null;
}

function failureCode(error, fallback) {
  const code = error?.code || (error?.name && error.name !== 'Error' ? error.name : '');
  return String(code || fallback).slice(0, 100);
}

function preparationFailure(reason, detail = {}) {
  const error = new Error(`page preparation failed: ${reason}`);
  error.code = 'EGO_PAGE_PREPARATION_FAILED';
  error.pagePreparation = { state: 'failed', reason, ...detail };
  return error;
}

async function verifyNavigation(page, origin, detail) {
  let current;
  try {
    current = await page.url();
  } catch (error) {
    throw preparationFailure('url_unavailable', { ...detail, origin, errorCode: failureCode(error, 'URL_UNAVAILABLE') });
  }
  const location = parseLocation(current);
  if (!location) {
    throw preparationFailure('url_invalid', { ...detail, origin, valueType: typeof current });
  }
  const actualOrigin = httpOrigin(location);
  if (actualOrigin !== origin) {
    throw preparationFailure('origin_mismatch', { ...detail, origin, actualOrigin });
  }
  return { state: 'ready', ...detail, origin };
}

export async function preparePage(page, target) {
  if (!page || typeof page.url !== 'function' || typeof page.goto !== 'function') {
    throw preparationFailure('page_unavailable');
  }
  const origin = httpOrigin(parseLocation(target));
  if (!origin) throw preparationFailure('invalid_target');
  let current;
  try {
    current = await page.url();
  } catch (error) {
    throw preparationFailure('url_unavailable', { origin, errorCode: failureCode(error, 'URL_UNAVAILABLE') });
  }
  const currentLocation = parseLocation(current);
  if (!currentLocation) {
    throw preparationFailure('url_invalid', { origin, valueType: typeof current });
  }
  const previousOrigin = httpOrigin(currentLocation);
  if (previousOrigin === origin) {
    return { state: 'ready', action: 'kept', origin, previousOrigin };
  }
  try {
    await page.goto(target);
  } catch (error) {
    throw preparationFailure('navigation_failed', {
      action: 'navigated', origin, previousOrigin, errorCode: failureCode(error, 'NAVIGATION_FAILED'),
    });
  }
  return verifyNavigation(page, origin, { action: 'navigated', previousOrigin });
}
