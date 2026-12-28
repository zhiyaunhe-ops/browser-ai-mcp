// Best-effort maintenance at the end of a settled read, never an independent
// browser actor. Labels are scoped to the current run. No URLs or CDP target
// IDs are retained, and a resumed run starts with a fresh inactivity window.
const IDLE_MS = 30_000;
const COOLDOWN_MS = 120_000;
const MIB = 1024 * 1024;

async function heap(page) {
  const { usedSize } = await page.cdp('Runtime.getHeapUsage');
  if (!Number.isSafeInteger(usedSize) || usedSize < 0) throw Error('Heap measurement unavailable');
  return usedSize;
}

export async function managePages(task, tabs, context, idlePage, now = Date.now()) {
  const { prior, pressure, canCollect, deadline } = context.resources;
  const managed = tabs.filter(t => t.openedBy === 'agent' && /^p\d+$/.test(t.label));
  // No partial ownership or unbounded maintenance on a popup storm.
  if (!managed.length || managed.length !== tabs.length || managed.length > 2) return [];
  // Even a diagnostic CDP call can activate a background tab in Ego.
  // Only inspect the selected, already active page after its own read.
  const pages = managed.map(({label, active}) => {
    const old = prior?.find(p => p.label === label);
    const touched = context.touched.has(label);
    return { label, active: active === true, touched,
      lastUsedAt: touched || !canCollect ? now : old?.lastUsedAt ?? now,
      ...(old?.checkedAt ? { checkedAt: old.checkedAt } : {}) };
  });
  if (!canCollect || context.memo === false || !context.canRotate || !context.network ||
      context.counts.semantic || context.counts.action || context.counts.visual) return pages;
  const candidate = pages.find(p => p.active && p.touched && p.label === context.selected);
  if (!candidate || deadline - Date.now() < 5000) return pages;
  const { label } = candidate;
  const old = prior?.find(p => p.label === label);
  if (!old || now - old.lastUsedAt < IDLE_MS ||
      (old.checkedAt && now - old.checkedAt < COOLDOWN_MS)) return pages;
  async function eligible() {
    if (!await context.canRotate() || !await context.network.quiet(label)) return false;
    const current = await task.tabs();
    return current.length === tabs.length && current.every(t => t.openedBy === 'agent') &&
      current.some(t => t.label === label && t.active === true);
  }
  candidate.checkedAt = now;
  try {
    if (!await eligible()) return pages;
    const page = task.page(label);
    if (!await idlePage(page) || !await eligible()) return pages;
    const used = await heap(page);
    candidate.heapBytes = used;
    if (used < (pressure ? 64 : 128) * MIB) return pages;
    if (!await eligible() || !await idlePage(page) || !await eligible() ||
        deadline - Date.now() < 4000) return pages;
    await page.cdp('HeapProfiler.collectGarbage');
    candidate.collected = true;
    if (await eligible()) candidate.afterBytes = await heap(page);
  } catch {
    // Unsupported diagnostics must not fail or retry a completed read.
    candidate.unavailable = true;
  }
  return pages;
}
