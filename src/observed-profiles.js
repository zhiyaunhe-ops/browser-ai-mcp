'use strict';

// Observations are not login bindings. Only a deliberate connection may change a default.
function saveProfile(store, item) {
  const { url, flagship, profileId, userId, tenant, user, tenantName, observedAt } = item;
  const project = process.cwd();
  const key = JSON.stringify([project, flagship, url, profileId, tenant, userId]);
  if (key.length > 2000 || !profileId || !tenant || !userId || !user) return;
  if (store.get('observedProfile', key)?.observedAt >= observedAt) return;
  store.put('observedProfile', key, { project, url, flagship, profileId, userId, tenant, user, tenantName, observedAt });
}

function profilesFor(store, origin, flagship) {
  return store.list('observedProfile')
    .filter(p => p.project === process.cwd() && (!origin || p.url === origin + '/') &&
      (flagship === undefined || p.flagship === flagship))
    .map(({ project, ...item }) => item);
}

module.exports = { saveProfile, profilesFor };
