'use strict';

const DEFAULT_EDITION = '超级版和旗舰版';

// Compare edition labels without changing the original tag kept in run evidence.
function productEdition(label) {
  if (typeof label !== 'string') return label;
  const name = label.trim();
  if (/^yonbip-premium(?:-[a-z0-9]+)*$/i.test(name)) return '高级版';
  const match = name.match(/^(?:NC\s*Cloud|YonBIP)\s*(高级版|标准版|旗舰版|超级版|超级版和旗舰版|超级版\/旗舰版|旗舰版\/超级版)$/i);
  const edition = match ? match[1] : name;
  if (['超级版', '旗舰版', '超级版/旗舰版', '旗舰版/超级版'].includes(edition)) return DEFAULT_EDITION;
  return edition;
}

const isAdvancedEdition = label => productEdition(label) === '高级版';

module.exports = { DEFAULT_EDITION, productEdition, isAdvancedEdition };
