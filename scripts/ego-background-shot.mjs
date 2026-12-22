import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const pending = new WeakMap();

// Ego's Page.cdp and Page.screenshot both activate the tab. Resolve the page
// through its owning TaskSpace, then route only this capture to its own session.
export async function withPageSession(task, page, run) {
  const previous = pending.get(page);
  let release;
  const current = new Promise(resolve => { release = resolve; });
  pending.set(page, current);
  try {
    await previous;
    const info = await page.info();
    if (!page.targetId || info.dialog) throw new Error('Capture needs a resolved tab without a modal dialog');
    const { sessionId } = await task.cdp('Target.attachToTarget', { targetId: page.targetId, flatten: true });
    if (!sessionId) throw new Error('No capture session for this tab');
    try {
      return await run((method, params) => globalThis.cdp(method, params, sessionId), info);
    } finally {
      await task.cdp('Target.detachFromTarget', { sessionId });
    }
  } finally {
    release();
    if (pending.get(page) === current) pending.delete(page);
  }
}

// Do not pass a scaled clip to Chromium. Downsample only the returned PNG.
export async function cssPng(bytes, width, height, crop) {
  const { PNG } = require('pngjs');
  const image = PNG.sync.read(bytes);
  let src = image.data;
  if (crop) {
    const { x, y, w, h } = crop;
    const ratioX = image.width / w, ratioY = image.height / h;
    const left = Math.round(x * ratioX), top = Math.round(y * ratioY);
    const cw = Math.round((x + crop.width) * ratioX) - left;
    const ch = Math.round((y + crop.height) * ratioY) - top;
    if (left < 0 || top < 0 || cw < 1 || ch < 1 || left + cw > image.width || top + ch > image.height) {
      throw new RangeError('Screenshot clip is outside the captured document');
    }
    const region = new PNG({ width: cw, height: ch });
    PNG.bitblt(image, region, left, top, cw, ch, 0, 0);
    src = region.data;
    width = crop.scale === undefined ? Math.round(crop.width) : Math.max(1, Math.round(cw * crop.scale));
    height = crop.scale === undefined ? Math.round(crop.height) : Math.max(1, Math.round(ch * crop.scale));
    image.width = cw;
    image.height = ch;
  }
  if (width === image.width && height === image.height && !crop) return bytes;
  const resize = require('pica')({ features: ['js'] });
  const data = await resize.resizeBuffer({ src, width: image.width, height: image.height,
    toWidth: width, toHeight: height, alpha: true });
  return PNG.sync.write({ width, height, data: Buffer.from(data) });
}

export async function backgroundShot(task, page, options = {}) {
  const { path, fullPage, clip, scale, raw, ...extra } = options;
  if (Object.keys(extra).length || (scale !== undefined && scale !== 'css')) {
    throw new TypeError('Expected page.screenshot({path?, fullPage?, clip?, scale?: "css", raw?})');
  }
  const output = path ?? join(globalThis.EGO_BROWSER_OUTPUT_DIR ?? tmpdir(), 'ego-browser-shot-' + randomUUID() + '.png');
  if (!isAbsolute(output)) throw new TypeError('Screenshot path must be absolute');
  if (clip?.scale !== undefined && (!Number.isFinite(clip.scale) || clip.scale <= 0)) {
    throw new TypeError('Expected a positive clip scale');
  }
  if (clip && (![clip.x, clip.y, clip.width, clip.height].every(Number.isFinite) || clip.width < 1 || clip.height < 1)) {
    throw new TypeError('Expected a screenshot clip with x, y, width and height');
  }
  const { data, width, height, crop } = await withPageSession(task, page, async (send, info) => {
    const full = !!fullPage || (clip && (clip.x < info.sx || clip.y < info.sy ||
      clip.x + clip.width > info.sx + info.w || clip.y + clip.height > info.sy + info.h));
    const width = full ? info.pw : info.w;
    const height = full ? info.ph : info.h;
    const crop = clip && { x: clip.x - (full ? 0 : info.sx), y: clip.y - (full ? 0 : info.sy),
      w: width, h: height, width: clip.width, height: clip.height, scale: clip.scale };
    const frame = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: !!full });
    return { data: frame.data, width, height, crop };
  });
  const png = await cssPng(Buffer.from(data, 'base64'), width, height, crop);
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, png);
  return output;
}
