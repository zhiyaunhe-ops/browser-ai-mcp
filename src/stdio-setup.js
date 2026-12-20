'use strict';

const { residentRoles, setup } = require('./yoncode-resident');
setup(residentRoles.get(process.argv.slice(2).join(' '))).catch(error => {
  console.error('Browser AI native setup failed:', error.message);
  process.exitCode = 1;
});
