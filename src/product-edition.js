'use strict';

const DEFAULT_EDITION = '超级版和旗舰版';

// Compare edition labels without changing the original tag kept in run evidence.
function productEdition(label) {
  if (typeof label !== 'string') return label;
  const name = label.trim();
  if (/^(?:NC\s*Cloud|yonbip-premium(?:-[a-z0-9]+)*)$/i.test(name)) return '高级版';
  const match = name.match(/^(?:NC\s*Cloud|YonBIP)\s*(高级版|标准版|旗舰版|超级版|超级版和旗舰版|超级版\/旗舰版|旗舰版\/超级版)$/i);
  const edition = match ? match[1] : name;
  if (['超级版', '旗舰版', '超级版/旗舰版', '旗舰版/超级版'].includes(edition)) return DEFAULT_EDITION;
  return edition;
}

const isAdvancedEdition = label => productEdition(label) === '高级版';

// A short prompt may name the product instead of sending a separate tag.
// Only accept a leading target, not an incidental comparison or a negation.
function requestedEdition(goal) {
  if (/旗舰版|超级版/.test(goal)) return;
  if (/^\s*(?:请\s*)?(?:在|去|进入|使用|打开|查询?)?\s*(?:用友|YonBIP)?\s*(?:高级版|NC\s*Cloud\b)/i.test(goal)) return '高级版';
}

module.exports = { DEFAULT_EDITION, productEdition, isAdvancedEdition, requestedEdition };
