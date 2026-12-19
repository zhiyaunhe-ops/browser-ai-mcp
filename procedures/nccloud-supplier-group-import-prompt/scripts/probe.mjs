export async function probe({ page }) {
  const actions = [];
  let reads = 0;
  const inspect = async operation => {
    if (operation === 'read') reads += 1;
    return page.evaluate(async ({ operation }) => {
      if (operation === 'read') await new Promise(resolve => setTimeout(resolve, 150));
      const normalize = value => String(value || '').replace(/\s+/g, '').trim();
      const visible = element => {
        if (!element || element.closest('[aria-hidden="true"], [hidden]')) return false;
        const style = element.ownerDocument.defaultView.getComputedStyle(element);
        return style.display !== 'none' && style.visibility !== 'hidden' && element.getClientRects().length > 0;
      };
      const documents = [];
      let unreadFrames = 0;
      const visit = doc => {
        documents.push(doc);
        for (const frame of doc.querySelectorAll('iframe, frame')) {
          if (!visible(frame)) continue;
          try {
            const child = frame.contentDocument;
            if (child?.body) visit(child);
            else unreadFrames += 1;
          } catch {
            unreadFrames += 1;
          }
        }
      };
      visit(document);
      const codeFrom = value => {
        const query = String(value).match(/[?&#](?:appcode|pagecode|nodecode)=([^&#]+)/i);
        if (query) return decodeURIComponent(query[1]);
        return String(value).match(/\b10140SUG_list\b/i)?.[0] || String(value).match(/\b10140SUG\b/i)?.[0] || '';
      };
      const nodeDocs = documents.map(doc => {
        let node = codeFrom(doc.URL);
        if (!node) {
          const roots = [doc.body, ...doc.querySelectorAll('[role="main"][data-appcode], [data-page-code], [data-node-code]')];
          for (const root of roots) {
            if (!visible(root)) continue;
            const value = root.getAttribute('data-appcode') || root.getAttribute('data-page-code') || root.getAttribute('data-node-code');
            if (value) { node = value; break; }
          }
        }
        return { doc, node };
      });
      const supported = node => /^10140SUG(?:_list)?$/i.test(node);
      const known = nodeDocs.filter(item => supported(item.node));
      const other = nodeDocs.filter(item => item.node && !supported(item.node));
      // The portal, workbench and active application can all advertise the
      // same hash. Only the supplier application owns the import toolbar.
      const selected = known.find(item => item.doc.location?.pathname.includes('/supplier/supplier_grp/')) ||
        known.find(item => /_list$/i.test(item.node)) || known[0];
      const node = selected ? (/_list$/i.test(selected.node) ? '10140SUG_list' : '10140SUG') : other[0]?.node || null;
      const url = selected?.doc.URL || document.URL;
      const texts = documents.map(doc => doc.body?.innerText || '');
      const base = { url, node, unreadFrames, coverage: 'visible same-origin DOM' };
      const unknown = reason => ({ ...base, state: 'unknown', ready: false, text: '', reason });
      if (texts.some(text => /旗舰版|flagship/i.test(text))) return unknown('product_not_supported');
      if (other.length) return unknown('node_not_supported_or_ambiguous');
      if (unreadFrames) return unknown('visible_frames_unreadable');
      const elements = (docs, selector) => docs.flatMap(doc => [...doc.querySelectorAll(selector)].filter(visible));
      const targets = (docs, pattern) => {
        const found = elements(docs, 'button, a, [role="button"], [role="menuitem"], [title], [data-tooltip], li, span').filter(element => {
          const label = normalize(element.innerText || element.getAttribute('title') || element.getAttribute('data-tooltip'));
          return pattern.test(label);
        }).map(element => element.closest('button, a, [role="button"], [role="menuitem"], [class*="menu-item"], [class*="btn"], [class*="button"]') || element);
        return [...new Set(found)].filter(element => visible(element) && !element.disabled && element.getAttribute('aria-disabled') !== 'true');
      };
      if (!selected) {
        const entrances = targets(documents, /^(?:供应商[-－—]集团|供应商[（(]集团[）)])$/);
        const workbench = texts.some(text => /工作台|workbench/i.test(text));
        if (!workbench || entrances.length !== 1) return unknown('supplier_node_not_identified');
        const state = { ...base, state: 'workbench', ready: false, text: '供应商-集团' };
        if (operation === 'open-node') {
          entrances[0].click();
          return { ...state, clicked: true };
        }
        return state;
      }
      const activeDocs = [...new Set([document, ...known.map(item => item.doc)])];
      const dialogs = elements(activeDocs, '[role="dialog"], [role="alertdialog"], [role="alert"], .u-modal-content, .ant-modal-content, .u-message, .ant-message-notice, .u-notification');
      const dialog = dialogs.find(element => (element.innerText || '').trim());
      if (dialog) {
        const text = dialog.innerText.trim();
        return { ...base, state: 'prompt', ready: true, text,
          stage: /新增导入|覆盖导入/.test(text) ? 'after-file-selection' : 'entry',
          reason: 'current_visible_dialog_or_notice', clicked: false };
      }
      const menus = elements(activeDocs, '[role="menu"], .u-dropdown-menu, .ant-dropdown-menu, [class*="dropdown-menu"]');
      const menu = menus.find(element => /导入|页签信息|基本信息/.test(element.innerText || ''));
      if (menu) return { ...base, state: 'menu', ready: true, text: menu.innerText.trim(),
        stage: /新增导入|覆盖导入/.test(menu.innerText) ? 'after-file-selection' : 'import-menu', clicked: false };
      if (menus.length) return unknown('another_menu_is_open');
      const busy = documents.some(doc => doc.readyState !== 'complete') || elements(activeDocs,
        '[aria-busy="true"], .u-loading, .ant-spin-spinning, .nc-loading, [class*="loading-mask"]').length > 0;
      const group = elements([selected.doc], 'button[btn-code=importgroup]');
      const imports = group.length ? group.filter(button => !button.disabled && button.getAttribute('aria-disabled') !== 'true' &&
        normalize(button.innerText) === '导入') : targets([selected.doc], /^导入[▼▾⌄∨]?$/);
      if (busy) return unknown('page_loading');
      if (imports.length !== 1) return unknown('import_entry_missing_or_ambiguous');
      const fingerprintText = activeDocs.map(doc => doc.body?.innerText || '').join('\n');
      let hash = 0;
      for (let index = 0; index < fingerprintText.length; index += 1) hash = (Math.imul(hash, 31) + fingerprintText.charCodeAt(index)) | 0;
      const state = { ...base, state: 'ready', ready: true, text: '供应商-集团导入入口可见',
        fingerprint: `${url}:${node}:${hash}:${fingerprintText.length}` };
      if (operation === 'open-import') {
        imports[0].click();
        return { ...state, clicked: true };
      }
      return state;
    }, { operation });
  };
  const finish = (state, snapshot, reason = snapshot.reason || null) => ({
    ...snapshot, state, reason, actions, reads, observedAt: new Date().toISOString()
  });
  const isResult = snapshot => ['menu', 'prompt'].includes(snapshot.state);
  let current = await inspect('read');
  if (isResult(current)) return finish(current.state, current);
  if (current.state === 'workbench') {
    const opened = await inspect('open-node');
    if (!opened.clicked) return finish('unknown', opened, opened.reason || 'node_entry_not_opened');
    actions.push({ type: 'open-node', url: opened.url, node: opened.node });
    for (let attempt = 0; attempt < 4; attempt += 1) {
      current = await inspect('read');
      if (isResult(current) || current.state === 'ready') break;
    }
    if (isResult(current)) return finish(current.state, current);
  }
  if (current.state !== 'ready') return finish('unknown', current, current.reason || 'page_not_identified');
  const opened = await inspect('open-import');
  if (isResult(opened)) return finish(opened.state, opened);
  if (!opened.clicked) return finish('unknown', opened, opened.reason || 'import_entry_not_opened');
  actions.push({ type: 'open-import', url: opened.url, node: opened.node });
  let previous = null;
  let stable = 0;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    current = await inspect('read');
    if (isResult(current)) return finish(current.state, current);
    if (current.state === 'ready' && current.ready && current.fingerprint && current.node === opened.node) {
      stable = previous === current.fingerprint ? stable + 1 : 1;
      previous = current.fingerprint;
      if (stable >= 2) return finish('no_prompt', current, 'stable_in_current_observation_window');
    } else {
      previous = null;
      stable = 0;
    }
  }
  return finish('unknown', current, current.reason || 'page_not_stable_in_observation_window');
}
