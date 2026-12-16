'use strict';

// Runs in Ego. Never borrow an existing task space or log in during discovery.
async function discoverProfiles({ tenantId, accounts, requestId, includeStatus = false }) {
  const known = await globalThis.profiles();
  const assignments = [];
  const signedOut = [];
  for (const { id } of known.filter(p => accounts.some(a => a.id === p.id))) {
    const space = await globalThis.taskSpace(requestId + ':' + id, { profileId: id });
    try {
      const owner = (await globalThis.listTaskSpaces()).find(s => s.id === space.spaceId);
      if (owner?.ownership !== 'agent' || owner.profileId !== id) throw new Error('Unexpected probe space');
      const page = space.page('p1');
      await page.goto('https://global.yonyoucloud.com/', { waitUntil: 'domcontentloaded', timeout: 15000 });
      const deadline = Date.now() + 8000;
      do {
        const account = await page.evaluate(async ({ tenantId, accounts }) => {
          if (location.origin !== 'https://global.yonyoucloud.com') return false;
          if (document.querySelector('iframe#yonbip_login_id')?.getClientRects().length) return 'signedOut';
          if (typeof window.diworkContext !== 'function') return null;
          const ctx = await window.diworkContext();
          if (!ctx?.tenantid || !ctx.userid) return null;
          return ctx.tenantid === tenantId && (accounts.find(a => a.userId === ctx.userid)?.id || false);
        }, { tenantId, accounts });
        if (account === 'signedOut') signedOut.push(id);
        else if (account) assignments.push({ profileId: id, accountProfileId: account });
        if (account !== null) break;
        await new Promise(resolve => setTimeout(resolve, 250));
      } while (Date.now() < deadline);
    } finally {
      await space.finish({ keep: [] });
    }
  }
  return includeStatus ? { assignments, signedOut } : assignments;
}

module.exports = { discoverProfiles };
