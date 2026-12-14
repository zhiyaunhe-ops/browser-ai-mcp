'use strict';

const { productEdition } = require('./product-edition');

const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const crypto = require('node:crypto');

const SAME_ORIGIN_PAGE_PREPARATION = 'same-origin';

function nodeFromUrl(value) {
  if (!value) return '';
  const url = new URL(value);
  for (const key of ['appcode', 'pagecode', 'nodecode']) {
    const node = url.searchParams.get(key);
    if (node) return node;
  }
  const hash = url.hash.match(/[?&#](?:appcode|pagecode|nodecode)=([^&#]+)/i);
  if (hash) return decodeURIComponent(hash[1]);
  return '';
}

class ScriptCache {
  constructor({ proceduresDir = process.env.BROWSER_AI_PROCEDURES_DIR ?? path.join(__dirname, '..', 'procedures') } = {}) {
    this.proceduresDir = proceduresDir;
  }

  stamp(file) {
    const stat = fs.statSync(file, { bigint: true, throwIfNoEntry: false });
    return stat ? [stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':') : '';
  }

  readPackage(directory) {
    const skillPath = path.join(directory, 'SKILL.md');
    if (!fs.existsSync(skillPath)) return null;
    const skill = fs.readFileSync(skillPath, 'utf8');
    const frontmatter = skill.match(/^---\r?\n(\{[\s\S]*?\})\r?\n---(?:\r?\n|$)/);
    if (!frontmatter) return null;
    const metadata = JSON.parse(frontmatter[1]);
    const entry = path.resolve(directory, metadata.entry);
    const sourcePath = fs.realpathSync(entry);
    const relative = path.relative(fs.realpathSync(directory), sourcePath);
    if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
      throw new Error('Script entry must stay within its procedure directory');
    }
    const source = fs.readFileSync(sourcePath, 'utf8');
    const memoPath = path.join(directory, 'MEMO.md');
    const memo = fs.existsSync(memoPath) ? fs.readFileSync(memoPath, 'utf8').trim() : '';
    const hash = crypto.createHash('sha256').update(skill).update('\0').update(source);
    if (memo) hash.update('\0').update(memo);
    const flow = Array.isArray(metadata.flow) ? metadata.flow.join(' → ') : metadata.flow;
    const preparation = metadata.purpose === 'observe' && metadata.pagePreparation === SAME_ORIGIN_PAGE_PREPARATION
      ? '同源执行页准备' : '';
    const summary = [metadata.description, metadata.version, metadata.productVersion, metadata.node, flow,
      ...(preparation ? [preparation] : []), metadata.entry].join(' · ');
    return { files: [skillPath, entry, memoPath], pkg: { ...metadata, digest: hash.digest('hex'), summary,
      source, skill, ...(memo ? { memo } : {}) } };
  }

  packages() {
    if (!this.proceduresDir) return [];
    const rootStamp = this.stamp(this.proceduresDir);
    if (rootStamp !== this.rootStamp) {
      const previous = this.index;
      this.index = new Map(fs.readdirSync(this.proceduresDir, { withFileTypes: true })
        .filter(entry => entry.isDirectory()).map(entry => entry.name).sort()
        .map(name => [name, previous?.get(name)]));
      this.rootStamp = rootStamp;
    }
    const result = [];
    for (const [name, cached] of this.index) {
      const directory = path.join(this.proceduresDir, name);
      const files = cached?.files || [path.join(directory, 'SKILL.md')];
      const stamp = files.map(file => this.stamp(file)).join('|');
      let item = cached;
      if (!item || item.stamp !== stamp) {
        item = this.readPackage(directory) || { files, pkg: null };
        item.stamp = item.files.map(file => this.stamp(file)).join('|');
        this.index.set(name, item);
      }
      if (item.pkg) result.push(item.pkg);
    }
    return result;
  }

  forEdition(edition) {
    return this.packages().filter(pkg => !pkg.editions || pkg.editions.some(label => productEdition(label) === productEdition(edition)));
  }

  match({ goal = '', url, node, productVersion = '', edition }) {
    const currentNode = node ?? nodeFromUrl(url);
    // Ignore explicitly excluded actions up to the next clause boundary.
    const normalizedGoal = goal.toLowerCase().replace(/(?:不查|不需要查|不用查|不要查|无需查)[^，。；,;.\n]*/gu, '');
    return this.forEdition(edition).filter(pkg => {
      const supported = pkg.nodes.some(value => value.toLowerCase() === String(currentNode).toLowerCase());
      if (currentNode && !supported && !pkg.match?.nodeIndependent) return false;
      if (pkg.match?.goalGroups?.length) {
        const context = (goal + ' ' + productVersion).toLowerCase();
        if (pkg.match.excludedContext?.some(term => context.includes(term.toLowerCase()))) return false;
        return pkg.match.goalGroups.every((terms, index) =>
          (index === 0 && supported && pkg.match.nodeSuppliesFirstGroup) ||
          terms.some(term => term.length && normalizedGoal.includes(term.toLowerCase())));
      }
      if (productVersion && pkg.productVersion && productEdition(productVersion) !== productEdition(pkg.productVersion)) return false;
      if (!Array.isArray(pkg.goalTerms) || !pkg.goalTerms.length) return false;
      return pkg.goalTerms.every(term => normalizedGoal.includes(term.toLowerCase()));
    }).map(({ source, skill, ...metadata }) => metadata);
  }

  load(id) {
    const pkg = this.packages().find(item => item.id === id);
    if (!pkg) throw Object.assign(new Error(`Unknown script package: ${id}`), { code: 'SCRIPT_NOT_FOUND' });
    return pkg;
  }

  code(id, version, digest) {
    this.load(id);
    const [directory] = [...this.index].find(([, item]) => item.pkg?.id === id);
    const pkg = this.readPackage(path.join(this.proceduresDir, directory))?.pkg;
    if (!pkg || pkg.id !== id || pkg.version !== version || digest !== undefined && pkg.digest !== digest) {
      this.index.set(directory, undefined);
      throw Object.assign(new Error('The script package changed; read its current briefing before execution'), {
        code: 'SCRIPT_VERSION_MISMATCH', executionStarted: false
      });
    }
    const source = pkg.source.replace(/^export\s+(?=async\s+function\s+probe\b)/m, '');
    // Cached probes run from a temporary module, not their package directory.
    const kit = pkg.id === 'bpr-recording' || pkg.id === 'bpr-trace-debug'
      ? ', kitUrl: ' + JSON.stringify(pathToFileURL(path.join(__dirname, '..', 'scripts', 'yonbip-ego-kit.mjs')).href)
      : '';
    return `// script-cache ${pkg.id}@${pkg.version} sha256:${pkg.digest}\n${source}\nreturn await probe({ task, page, input${kit} });\n`;
  }
}

module.exports = { ScriptCache, nodeFromUrl, SAME_ORIGIN_PAGE_PREPARATION };
