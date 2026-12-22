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

// A minimized Windows host can expose its icon-sized layout to a desktop tab.
// Use the restored bounds for this target only, never restore the OS window.
export async function withDesktopViewport(page, run, reportCleanup, task) {
  if (process.platform !== 'win32' || !page.targetId || !page.cdp) return run();
  const { bounds } = await (task ?? page).cdp('Browser.getWindowForTarget', { targetId: page.targetId });
  if (bounds.windowState !== 'minimized') return run();
  if (task) {
    const info = await page.info();
    if (info.dialog || info.w > 360 || info.h > 200) return run();
  }
  const layout = async () => (await page.cdp('Page.getLayoutMetrics')).cssLayoutViewport;
  const { clientWidth, clientHeight } = await layout();
  if (clientWidth > 360 || clientHeight > 200) return run();
  const { width, height } = bounds;
  if (width < 800 || height < 600) throw preparationFailure('no_desktop_bounds');
  await page.cdp('Emulation.setDeviceMetricsOverride', { width, height, mobile: false, deviceScaleFactor: 0 });
  try {
    const restored = await layout();
    if (restored.clientWidth < 800 || restored.clientHeight < 600) {
      throw preparationFailure('viewport_not_restored');
    }
    return await run();
  } finally {
    // A completed business action must not be replayed if its tab closed.
    try {
      await page.cdp('Emulation.clearDeviceMetricsOverride');
    } catch (error) {
      reportCleanup({ state: 'failed', reason: 'viewport_cleanup', errorCode: failureCode(error, 'CDP_ERROR') });
    }
  }
}
