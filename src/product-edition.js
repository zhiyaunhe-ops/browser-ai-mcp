'use strict';

// Compare edition labels without changing the original tag kept in run evidence.
function productEdition(label) {
  if (typeof label !== 'string') return label;
  const name = label.trim();
  const match = name.match(/^(?:NC\s*Cloud|YonBIP)\s*(高级版|标准版|旗舰版|超级版|超级版和旗舰版)$/i);
  return match ? match[1] : name;
}

module.exports = { productEdition };
