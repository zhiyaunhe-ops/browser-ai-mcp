'use strict';

const { AsyncLocalStorage } = require('node:async_hooks');

// One synchronous or asynchronous tool call always sees its own launcher's
// settings, even when other clients dispatch or finish in the meantime.
const current = new AsyncLocalStorage();
const clientEnv = () => current.getStore()?.env ?? process.env;
const reviewHost = () => (current.getStore()?.yoncode ?? process.argv.includes('--yoncode')) ? 'yoncode' : 'standalone';

function withClient(context, fn) {
  return context ? current.run(context, fn) : fn();
}

module.exports = { clientEnv, reviewHost, withClient };
