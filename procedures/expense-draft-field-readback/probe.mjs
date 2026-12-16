export async function probe({ page, input }) {
  if (!input || !['draftList', 'billDetail'].includes(input.source)) throw new Error('Choose draftList or billDetail');
  const required = ['billnum', 'serviceCode', 'id', 'code', 'templateId'];
  if (input.source === 'draftList') required.push('orgId','stranstype','sbillno');
  if (required.some(k => typeof input[k] !== 'string' || !input[k].trim())) throw new Error('Missing document identity or routing arguments');
  if (!input.expected || typeof input.expected !== 'object' || Array.isArray(input.expected) ||
      !Object.keys(input.expected).length || Object.entries(input.expected).some(([k,v]) => !k || (v !== null && !['number','string','boolean'].includes(typeof v)))) {
    throw new Error('Supply named scalar expectations');
  }
  const pageIndex = input.pageIndex ?? 1;
  if (!Number.isSafeInteger(pageIndex) || pageIndex < 1) throw new Error('Invalid list page');
  const { source, billnum, serviceCode, id, orgId, stranstype, sbillno } = input;
  return page.evaluate(async (args) => {
    const { source,billnum,serviceCode,id,orgId,stranstype,sbillno,pageIndex } = args;
    function selectDraft(body, args) {
      if (String(body?.code) !== '200' || !body.data) throw new Error('Draft readback rejected by service');
      let record, values, template;
      if (args.source === 'draftList') {
        if (!Array.isArray(body.data.recordList)) throw new Error('Draft list was not returned');
        const matches = body.data.recordList.filter(row => String(row.id) === args.id);
        if (matches.length !== 1) throw new Error('Target draft not uniquely found on this list page');
        record = matches[0];
        values = JSON.parse(record.headcontext);
        template = values.tplidForDraft;
      } else {
        record = values = body.data;
        if (String(values.id) !== args.id || ![0, '0'].includes(values.verifystate)) {
          throw new Error('Not the requested unsubmitted bill');
        }
        template = values.itplid;
      }
      if (values.code == null || template == null || String(values.code) !== args.code || String(template) !== args.templateId) {
        throw new Error('Document code or template mismatch');
      }
      const fields = Object.fromEntries(Object.keys(args.expected).map(name => {
        if (!Object.hasOwn(values, name)) return [name, { observed: false, matches: false }];
        const value = values[name];
        if (value !== null && !['boolean','number','string'].includes(typeof value)) {
          throw new Error('Only scalar header fields are supported');
        }
        return [name, { observed: true, value, matches: value === args.expected[name] }];
      }));
      return { source: args.source, id: String(record.id), code: values.code, templateId: String(template),
        fields, matches: Object.values(fields).every(f => f.matches) };
    }

    const params = new URLSearchParams({ billnum, serviceCode, terminalType:'1', locale:'en_US' });
    const opts = { credentials:'same-origin', redirect:'error' };
    let path;
    if (source === 'draftList') {
      path = '/yonbip-fi-expsrbsm/billtempdata/list';
      for (const [k,v] of Object.entries({ action:'templist', orgId, stranstype, sbillno })) params.set(k,v);
      opts.method = 'POST'; opts.headers = {'Content-Type':'application/json','X-Requested-With':'XMLHttpRequest'};
      opts.body = JSON.stringify({billno:billnum,type:0,dataType:1,serviceCode,page:{pageSize:50,pageIndex}});
    } else {
      path = '/yonbip-fi-expsrbsm/bill/detail'; params.set('id',id);
    }
    const response = await fetch(path+'?'+params,opts);
    if (!response.ok) throw new Error('Readback HTTP '+response.status);
    const reply = await response.json();
    return selectDraft(reply, args);
  }, { source,billnum,serviceCode,id,orgId,stranstype,sbillno,pageIndex,
    code:input.code,templateId:input.templateId,expected:input.expected });
}
