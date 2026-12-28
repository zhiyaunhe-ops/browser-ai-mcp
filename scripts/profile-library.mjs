import { portalState } from './ncc-session.mjs';
import editions from '../src/product-edition.js';

async function flagshipIdentity(origin) {
  if (location.origin !== origin || location.pathname.startsWith('/cas/') ||
      document.querySelector('iframe#yonbip_login_id')?.getClientRects().length ||
      typeof window.diworkContext !== 'function') return;
  const ctx = await Promise.race([window.diworkContext(), new Promise(resolve => setTimeout(resolve, 500))]);
  if (!ctx?.userid || !ctx.tenantid) return;
  return { user: String(ctx.usercode || ctx.userCode || ctx.userid), userId: String(ctx.userid),
    tenant: String(ctx.tenantid), tenantName: String(ctx.tenantname || ctx.tenantName || '') };
}

export async function identify(page, { url, flagship, profileId }) {
  const { origin, protocol } = new URL(url);
  if (!profileId || !['https:', 'http:'].includes(protocol)) return;
  const identity = flagship ? await page.evaluate(flagshipIdentity, origin)
    : await page.evaluate(portalState, { origin, discover: true });
  if (!identity?.userId || !identity.tenant) return;
  return { ...identity, url: origin + '/', profileId, flagship, observedAt: Date.now() };
}

export async function observeProfile(task, config, { url, edition }) {
  const label = editions.productEdition(edition);
  const flagship = label === editions.DEFAULT_EDITION;
  if (!flagship && !editions.isAdvancedEdition(label)) return;
  const owner = (await globalThis.listTaskSpaces()).find(s => s.id === task.spaceId);
  if (owner?.ownership !== 'agent' || owner.pinned || !owner.profileId ||
      (config.profileId && owner.profileId !== config.profileId)) return;
  return identify(task.page(config.pageLabel), { url, flagship, profileId: owner.profileId });
}
