// Import from a dedicated browser-ai browser_run. No HTTP endpoint is supplied
// by the caller. All configuration changes go through the bound workbench.
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { openNode } from './ncc-core.mjs';
import { apps, authorize, definitions, until } from './flagship-api.mjs';

function confirmation(t, path) {
  const scope = [t.origin, t.application, t.apiId, path];
  if (t.mode?.endsWith('publish')) scope.push('publish', t.publisherPath);
  return scope.join('|');
}

export function target(input) {
  const { edition, application, apiId, origin, mode = 'plan', expectedPath, tenantId, userId } = input;
  if (!['advanced', 'flagship'].includes(edition) || !['plan', 'apply', 'verify', 'plan-publish', 'publish'].includes(mode) ||
      !/^[\w-]+$/.test(apiId) || typeof apiId !== 'string' || typeof application !== 'string' || application.includes('|') ||
      !application.trim() || application !== application.trim() || new URL(origin).origin !== origin)
    throw Error('Specify one edition, UAT origin, application and registration ID');
  if (edition === 'flagship' && (origin !== 'https://global.yonyoucloud.com' || !tenantId || !userId))
    throw Error('Expected the original verified UAT tenant and user');
  if (['apply', 'publish'].includes(mode) && (typeof expectedPath !== 'string' || !expectedPath.startsWith('/') ||
      input.confirm !== confirmation(input, expectedPath)))
    throw Error('Review the plan and confirm its exact site, application, ID and path');
  if (mode.endsWith('publish') && (!expectedPath || !input.publisherPath?.startsWith('/')))
    throw Error('Specify the reviewed API path and publisher page path');
  return { edition, application, apiId, origin, mode, expectedPath, tenantId, userId,
    publisherPath: input.publisherPath };
}

export function plan(t, state) {
  if (!state.path?.startsWith('/') || (t.expectedPath && t.expectedPath !== state.path))
    throw Error('Registration path changed or unknown');
  const action = state.published === false ? 'publisher_required' :
    state.granted === true ? 'already_granted' : state.granted === false ? 'grant' : 'unknown';
  return { edition: t.edition, application: t.application, apiId: t.apiId, ...state, action,
    confirm: confirmation(t, state.path) };
}

async function flagship(page, t) {
  const names = await apps(page, t);
  if (names.filter(n => n === t.application).length !== 1) throw Error('Expected one enabled application');
  const [def] = await definitions(page, [t.apiId]);
  if (typeof def.published !== 'boolean') throw Error('No publication state');
  if (!def.published) return plan(t, { path: def.path, name: def.name, published: false });
  await authorize(page, t.application, true);
  const granted = await until(page, id => {
    const list = window.__grantPage;
    if (!list) return false;
    if (list.total !== list.rows.length || new Set(list.rows.map(r => r.apiId)).size !== list.total)
      throw Error('Incomplete grant readback');
    return { row: list.rows.find(r => r.apiId === id) || null };
  }, 'API Authorization', t.apiId, 70000);
  if (granted.row && (granted.row.path !== def.path || !granted.row.published || granted.row.discarded))
    throw Error('Definition conflicts with grant');
  const result = plan(t, { path: def.path, name: def.name, published: true, granted: !!granted.row });
  if (result.action !== 'grant' || t.mode === 'verify') return result;
  await page.evaluate(() => {
    const add = [...document.querySelectorAll('button')].filter(e => e.offsetWidth && /^(Add|新增|添加)$/.test(e.innerText));
    if (add.length !== 1) throw Error('No unique Add control');
    add[0].click();
  });
  await until(page, name => {
    const input = document.querySelector('.api-auth-mine-wrap .ucg-ma-header-search input');
    if (!input?.offsetWidth) return false;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, name);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.parentElement.querySelector('i').click();
    return true;
  }, 'authorization search', def.name);
  const entry = await until(page, async ({ apiId, path, apply }) => {
    function record(n) {
      const key = Object.keys(n).find(k => /^__react(InternalInstance|Fiber)/.test(k));
      for (let f = n[key]; f; f = f.return) if (f.memoizedProps?.record) return f.memoizedProps.record;
    }
    const panel = document.querySelector('.api-auth-mine-wrap');
    const rows = [...panel.querySelectorAll('button')].filter(n => n.offsetWidth && record(n)?.id === apiId);
    if (!rows.length) return false;
    if (rows.length !== 1 || record(rows[0]).url?.split('?')[0] !== path) throw Error('Ambiguous target');
    const checkbox = rows[0].closest('.fixedDataTableRowLayout_body').querySelector('input[type=checkbox]');
    if (!checkbox || checkbox.disabled || checkbox.checked || record(rows[0]).authed === 1) throw Error('Target not selectable');
    const button = text => {
      const found = [...panel.closest('.layout-container').querySelectorAll('button')]
        .filter(b => b.offsetWidth && text.test(b.innerText));
      if (found.length !== 1 || found[0].disabled) throw Error('No unique dialog action');
      return found[0];
    };
    if (!apply) { button(/^(Cancel|取消)$/).click(); return 'grant'; }
    const checked = () => [...panel.querySelectorAll('input[type=checkbox]:checked:not(:disabled)')];
    if (checked().length) throw Error('Unexpected pending selection');
    checkbox.click();
    await new Promise(r => requestAnimationFrame(r));
    if (checked().length !== 1 || checked()[0] !== checkbox) throw Error('Selection mismatch; do not save');
    button(/^(OK|确定)$/).click();
    return 'verify_required';
  }, 'selectable registration', { apiId: t.apiId, path: def.path, apply: t.mode === 'apply' });
  return { ...result, action: entry };
}

async function advanced(page, t) {
  const open = async appcode => {
    const node = await openNode(page, { runUrl: t.origin + '/', appcode });
    if (!node.ok || node.appcode !== appcode) throw Error('Cannot open ' + appcode);
  };
  await open('12601010');
  const name = await until(page, async id => {
    const root = document.querySelector('#forwardFrame')?.contentDocument || document;
    const d = [...root.querySelectorAll('#mainiframe')].find(f => f.offsetWidth && f.src.includes('/opm/apimanager/'))?.contentDocument;
    if (!d?.querySelector('.wui-tree-node-content-wrapper')) return false;
    const keyOf = n => {
      const key = Object.keys(n).find(k => /^__react(InternalInstance|Fiber)/.test(k));
      for (let f = n[key]; f; f = f.return) if (f.memoizedProps?.eventKey) return f.memoizedProps;
    };
    const matches = [];
    function visit(children, path) {
      for (const item of children || []) {
        const keys = [...path, item.key];
        if (item.props.isLeaf && item.key === id) matches.push(keys);
        else visit(item.props.children, keys);
      }
    }
    visit(keyOf(d.querySelector('.wui-tree-node-content-wrapper')).children, []);
    if (!matches.length) return false;
    if (matches.length !== 1) throw Error('Duplicate registration');
    for (const key of matches[0]) {
      const node = [...d.querySelectorAll('.wui-tree-node-content-wrapper')].find(n => keyOf(n)?.eventKey === key);
      if (!node) return false;
      if (key === id) { node.click(); return node.innerText.trim(); }
      const toggle = node.closest('li').querySelector('.wui-tree-switcher');
      if (!toggle.className.includes('_open')) { toggle.click(); return false; }
    }
  }, 'registered API leaf', t.apiId);
  const path = await until(page, name => {
    const root = document.querySelector('#forwardFrame')?.contentDocument || document;
    const d = [...root.querySelectorAll('#mainiframe')].find(f => f.offsetWidth)?.contentDocument;
    const text = d.body.innerText;
    const match = text.match(/请求地址[：:]\s*(\/nccloud\/api\/[^\s]+)/);
    if (!match || d.querySelector('.wui-tree-node-selected')?.innerText.trim() !== name ||
        !text.slice(0, match.index).split('\n').some(line => line.trim() === name.replace(/^\S+\s+/, ''))) return false;
    return match[1];
  }, 'API card', name);
  if (t.expectedPath && path !== t.expectedPath) throw Error('Registration changed');
  const key = encodeURIComponent(t.origin);
  const dir = join(homedir(), '.browser-ai', 'ncc-openapi');
  const load = async file => JSON.parse(await readFile(file, 'utf8'));
  const registry = await load(join(dir, 'catalog', key, 'index.json'));
  const reader = await load(join(dir, key + '.json'));
  const matches = registry.apis.filter(x => x.id === t.apiId && x.uri === path);
  if (matches.length !== 1 || registry.origin !== t.origin || reader.origin !== t.origin ||
      !registry.active || !reader.active) throw Error('Refresh the UAT registration catalog first');
  if (t.application === reader.application && matches[0].kind !== 'query')
    throw Error('A write cannot be added to the read-only application');
  if (![reader.application, registry.application].includes(t.application))
    throw Error('Select the bound query or business application');
  await open('12601020');
  await until(page, app => {
    const root = document.querySelector('#forwardFrame')?.contentDocument || document;
    const d = [...root.querySelectorAll('#mainiframe')].find(f => f.offsetWidth && f.src.includes('/opm/thirdapp/'))?.contentDocument;
    if (!d) return false;
    if (d.querySelector('.wui-modal')) throw Error('Close the existing application dialog first');
    const rows = [...d.querySelectorAll('tr')].filter(n => n.querySelector('td:nth-child(3)')?.innerText.trim() === app);
    if (!rows.length) return false;
    if (rows.length !== 1 || !rows[0].innerText.includes('已启用')) throw Error('Expected one enabled application');
    const link = [...rows[0].querySelectorAll('button,a')].find(n => n.innerText === '关联API');
    if (!link) throw Error('API association unavailable');
    link.click();
    return true;
  }, 'application code', t.application);
  const action = await until(page, async ({ id, apply }) => {
    const root = document.querySelector('#forwardFrame')?.contentDocument || document;
    const d = [...root.querySelectorAll('#mainiframe')].find(f => f.offsetWidth)?.contentDocument;
    const modal = d.querySelector('.wui-modal');
    if (!modal?.innerText.includes('未关联API') || !modal.innerText.includes('已关联API')) return false;
    function props(n) {
      for (let f = n[Object.keys(n).find(k => /^__react(InternalInstance|Fiber)/.test(k))]; f; f = f.return)
        if (f.memoizedProps?.eventKey) return f.memoizedProps;
    }
    function scan(side) {
      const tree = modal.querySelector('.' + side + '-area .wui-tree');
      const node = tree?.querySelector('.wui-tree-node-content-wrapper');
      if (!node) return null;
      const leaves = new Map();
      function visit(items, path) {
        for (const item of items || []) {
          const keys = [...path, item.key];
          if (!item.props.isLeaf) visit(item.props.children, keys);
          else {
            if (leaves.has(item.key)) throw Error('Duplicate association');
            leaves.set(item.key, keys);
          }
        }
      }
      visit(props(node).children, []);
      return { tree, leaves };
    }
    function button(pattern) {
      const buttons = [...modal.querySelectorAll('button')].filter(n => n.offsetWidth && pattern.test(n.innerText.trim()));
      if (buttons.length !== 1 || buttons[0].disabled) throw Error('Missing unique dialog action');
      buttons[0].click();
    }
    const left = scan('left'), right = scan('right');
    if (!left || !right || !left.leaves.size && !right.leaves.size) return false;
    if (left.leaves.has(id) === right.leaves.has(id)) throw Error('ID missing or ambiguous');
    if (!apply || right.leaves.has(id)) {
      button(/^取消/);
      return right.leaves.has(id) ? 'already_granted' : 'grant';
    }
    for (const key of left.leaves.get(id)) {
      const node = [...left.tree.querySelectorAll('.wui-tree-node-content-wrapper')].find(n => props(n)?.eventKey === key);
      if (!node) return false;
      const li = node.closest('li');
      if (key === id) {
        if (modal.querySelector('.wui-tree-checkbox-checked')) throw Error('Pending changes');
        li.querySelector('.wui-tree-checkbox').click();
      } else {
        const toggle = li.querySelector('.wui-tree-switcher');
        if (!toggle.className.includes('_open')) { toggle.click(); return false; }
      }
    }
    const tick = () => new Promise(resolve => requestAnimationFrame(resolve));
    await tick();
    button(/^>$/);
    await tick();
    const after = scan('right').leaves;
    if (!after.has(id) || after.size !== right.leaves.size + 1 ||
        [...right.leaves.keys()].some(key => !after.has(key))) throw Error('Unexpected grant delta; not saved');
    button(/^确定/);
    return 'verify_required';
  }, 'association trees', { id: t.apiId, apply: t.mode === 'apply' });
  const result = plan(t, { path, name, kind: matches[0].kind, granted: action === 'already_granted', published: null });
  return { ...result, action };
}

// Publisher consoles differ by installation. Only operate on an already open,
// single matching registration; never publish a group or enable an application.
async function publish(page, t) {
  const result = await page.evaluate(({ apiId, expectedPath, edition, mode, publisherPath }) => {
    const docs = [document];
    for (const doc of docs) for (const frame of doc.querySelectorAll('iframe')) {
      if (frame.offsetWidth && frame.contentDocument) docs.push(frame.contentDocument);
    }
    const rows = docs.filter(doc => doc.location.pathname === publisherPath).flatMap(doc => [...doc.querySelectorAll('tr,[role=row],.fixedDataTableRowLayout_body')])
      .filter(row => row.offsetWidth && row.innerText.split(/\s+/).includes(expectedPath)).filter(row => {
        if (row.getAttribute('data-row-key') === apiId ||
            row.innerText.split(/\s+/).includes(apiId)) return true;
        return [...row.querySelectorAll('button,a')].some(n => {
          for (let f = n[Object.keys(n).find(k => /^__react(InternalInstance|Fiber)/.test(k))]; f; f = f.return) {
            const r = f.memoizedProps?.record;
            if (r) return (r.apiId ?? r.id) === apiId && (r.completeProxyUrl ?? r.url) === expectedPath;
          }
          return false;
        });
      });
    if (rows.length !== 1) throw Error('Open the authorized publisher list showing this registration ID and path');
    const row = rows[0];
    if (/(^|\s)(已发布|Published)(\s|$)/i.test(row.innerText)) return { action: 'already_published', apiId };
    const buttons = [...row.querySelectorAll('button,a')].filter(b => b.offsetWidth && !b.disabled &&
      b.getAttribute('aria-disabled') !== 'true' && /^(发布|Publish)$/i.test(b.innerText.trim()));
    if (buttons.length !== 1 || !/(^|\s)(未发布|Unpublished)(\s|$)/i.test(row.innerText))
      throw Error('No unique unpublished registration with a publish action');
    if (mode === 'plan-publish') return { action: 'publish', apiId, edition };
    buttons[0].click();
    return { action: 'verify_required', apiId, edition };
  }, t);
  return { ...result, confirm: confirmation(t, t.expectedPath) };
}

export async function release(page, input) {
  const t = target(input);
  if (new URL(await page.url()).origin !== t.origin) throw Error('Open the verified UAT workbench first');
  if (t.edition === 'flagship') {
    const same = await page.evaluate(async ({ tenantId, userId }) => {
      const ctx = await window.diworkContext();
      return ctx.tenantid === tenantId && ctx.userid === userId;
    }, t);
    if (!same) throw Error('Workbench identity changed');
  }
  if (t.mode.endsWith('publish')) return publish(page, t);
  return t.edition === 'advanced' ? advanced(page, t) : flagship(page, t);
}

// The MCP supplies the run's verified binding. Never accept a site or login
// from product_tools arguments.
export async function runBound(page, input) {
  if (input.edition === 'advanced') {
    const { checkUat } = await import('./ncc-session.mjs');
    const status = await checkUat(page, { runUrl: input.origin, file: input.file });
    if (!status.ok) throw Error('Advanced workbench not verified: ' + status.state + '. Use ncc_session.');
  } else {
    if (new URL(await page.url()).origin === 'null') await page.goto(input.origin + '/');
    await until(page, () => typeof window.diworkContext === 'function', 'flagship workbench');
  }
  const result = await release(page, input);
  if (result.action === 'verify_required') {
    result.next = input.mode === 'publish'
      ? 'Reopen the publisher list, confirm the result and plan the application grant.'
      : 'Check the save result, then use mode:verify in a fresh workbench. Refresh the application catalog after confirmation.';
  }
  return result;
}
