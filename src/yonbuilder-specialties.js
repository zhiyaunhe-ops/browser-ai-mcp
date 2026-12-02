'use strict';

const { readFile } = require('node:fs/promises');
const { homedir } = require('node:os');
const path = require('node:path');
const { productEdition } = require('./product-edition');

const supportsYonbuilder = edition => ['YonBuilder', '超级版和旗舰版'].includes(productEdition(edition));
async function pluginRoot() {
  const store = path.join(homedir(), '.yoncode', 'plugins', '.store', 'yonbip-yonbuilder');
  const version = (await readFile(path.join(store, 'current'), 'utf8')).trim();
  if (!/^[\w.-]+$/.test(version) || version === '.' || version === '..') throw new Error('Invalid YonCode plugin version.');
  return path.join(store, version);
}

module.exports = { supportsYonbuilder, pluginRoot };
