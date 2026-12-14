export async function probe({ task, page, input, kitUrl = '../../scripts/yonbip-ego-kit.mjs' }) {
  const { action, screen } = input || {};
  if (!['start', 'stop'].includes(action)) throw new Error('Choose action start or stop');
  if (action === 'start' && typeof screen !== 'boolean') throw new Error('Confirm screen: true or false');
  const kit = await import(kitUrl);
  const owner = 'browser-ai:bpr:' + task.spaceId;
  const state = await page.evaluate(key => ({
    workbench: Boolean(document.querySelector('[fieldid="userAvatorNew_img"]')),
    owned: sessionStorage.getItem(key) === 'started',
    report: Boolean(document.querySelector('[data-action="copy-id"]')?.offsetWidth)
  }), owner);
  if (!state.workbench || state.report) throw new Error('Open the workbench and close any previous report before recording');
  if (state.owned !== (action === 'stop')) throw new Error('Recording ownership mismatch; inspect the original tab');
  const avatar = 'loc=css:[fieldid="userAvatorNew_img"]';
  const menu = () => page.evaluate(() => {
    const n = document.querySelector('li .record-btn');
    return !!n?.offsetWidth && n.getBoundingClientRect().left < innerWidth;
  });
  async function openMenu() {
    if (!await menu()) await page.click(avatar);
    return kit.waitForCondition(page, () => {
      const b = document.querySelector('li .record-btn');
      if (!b?.offsetWidth || b.getBoundingClientRect().right > innerWidth) return null;
      const li = b.closest('li');
      return { label: li.title, screen: li.querySelector('.enable-screen input')?.checked };
    }, null, { timeout: 3500 });
  }
  const before = await openMenu();
  if (action === 'start') {
    if (!/^(Start Recording|开始录制)$/.test(before?.label)) throw new Error('Recorder busy or unavailable');
    if (before.screen !== screen) throw new Error('Screen recording setting differs from explicit request');
    await page.click('loc=css:li .record-btn');
    const started = await kit.waitForCondition(page, () =>
      [...document.querySelectorAll('li[title]')].some(li => /^(Stop Recording|停止录制|结束录制)$/.test(li.title)),
    null, { timeout: 5000 });
    if (!started) throw new Error('Start unconfirmed; check recording state before retry');
    await page.evaluate(key => sessionStorage.setItem(key, 'started'), owner);
    // The drawer masks the avatar while open. Dismiss it before the next click.
    await page.evaluate(() => document.querySelector('li .record-btn')?.closest('.settingshow')
      ?.parentElement.querySelector('[class*="maskModel"]')?.click());
    const ready = await kit.waitForCondition(page, () => {
      const b = document.querySelector('li .record-btn');
      return !b?.offsetWidth || b.getBoundingClientRect().left >= innerWidth;
    }, null, { timeout: 2500 });
    return { recording: true, screen, ready: Boolean(ready) };
  }
  if (!/^(Stop Recording|停止录制|结束录制)$/.test(before?.label)) throw new Error('No active recording visible');
  await page.click('loc=css:li .record-btn');
  const report = await kit.waitForCondition(page, () => {
    const copy = document.querySelector('[data-action="copy-id"]');
    if (!copy?.offsetWidth) return null;
    const reportId = copy.parentElement.innerText.trim().split(/\s+/).at(-1);
    if (!/^[A-Za-z0-9_-]{6,64}$/.test(reportId)) return null;
    return { reportId, bpr: Boolean(document.querySelector('[data-action="open-bpr"]')?.offsetWidth) };
  }, null, { timeout: 15000 });
  if (!report) throw new Error('Stop requested; inspect the report dialog, do not replay');
  await page.evaluate(key => sessionStorage.removeItem(key), owner);
  return { recording: false, ...report };
}
