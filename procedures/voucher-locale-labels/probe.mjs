function normalized(s) { return String(s ?? '').trim().replace(/\s+/g, ' '); }

function observeLabels(keys) {
  const url = new URL(location.href);
  const locale = url.searchParams.get('locale');
  url.searchParams.delete('locale'); url.searchParams.sort();
  const labels = [...document.querySelectorAll('label[langid]')].filter(el =>
    el.getClientRects().length && getComputedStyle(el).visibility === 'visible');
  const values = Object.fromEntries(keys.map(key => [key,labels.filter(el =>
    el.getAttribute('langid') === key).map(el => el.innerText.trim())]));
  return { document: url.href, path:url.pathname, locale, values };
}

function compareLabels(en,zh,input) {
  if (en.locale !== 'en_US' || zh.locale !== 'zh_CN' || en.document !== zh.document ||
      !en.path.endsWith('/'+input.billnum+'/'+input.id) || !en.path.includes('/meta/voucher/')) {
    throw new Error('Need two views of the same voucher and route with en_US and zh_CN respectively');
  }
  const fields = Object.fromEntries(Object.entries(input.expected).map(([key,want])=>{
    const a=en.values[key], b=zh.values[key];
    if (a?.length !== 1 || b?.length !== 1 || !normalized(a[0]) || !normalized(b[0])) {
      return [key,{observed:false,matches:false}];
    }
    return [key,{observed:true,en_US:a[0],zh_CN:b[0],
      matches:normalized(a[0])===normalized(want.en_US) && normalized(b[0])===normalized(want.zh_CN)}];
  }));
  return {id:input.id,billnum:input.billnum,fields,matches:Object.values(fields).every(f=>f.matches)};
}

function readView(page, keys) { return page.evaluate(observeLabels, keys); }

export async function probe({task,input}) {
  if (!input || !['enPage','zhPage','billnum','id'].every(k=>typeof input[k]==='string' && input[k].trim()) ||
      input.enPage===input.zhPage || !input.expected || typeof input.expected!=='object' || Array.isArray(input.expected) ||
      !Object.keys(input.expected).length || Object.entries(input.expected).some(([key,v]) =>
        !key || !v || !['en_US','zh_CN'].every(loc=>typeof v[loc]==='string' && normalized(v[loc])))) {
    throw new Error('Supply distinct open page labels, voucher identity, and expected labels keyed by langid');
  }
  const keys=Object.keys(input.expected);
  const en=await readView(task.page(input.enPage),keys);
  const zh=await readView(task.page(input.zhPage),keys);
  return compareLabels(en,zh,input);
}
