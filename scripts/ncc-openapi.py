"""NC Cloud application credentials stay in Windows Credential Manager.

Enrollment is a host operation fed by the authorized application form, not
an MCP argument. Only the query result or a bounded diagnostic goes to stdout.
"""
import base64
import hashlib
import http.client
import json
from pathlib import Path
import re
import subprocess
import sys
import time
from urllib.parse import urlencode, urlsplit


def signature(prefix, binding):
    content = prefix + binding['publicKey'] + binding['salt']
    return hashlib.sha256(content.encode('utf-8')).hexdigest()


def credential_name(origin, app):
    return f'BrowserAI/NCCloudQuery/{origin}/{app}'


def enroll(config):
    import win32cred
    import pywintypes
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import padding

    name = credential_name(config['origin'], config['app'])
    try:
        win32cred.CredRead(name, win32cred.CRED_TYPE_GENERIC, 0)
    except pywintypes.error as error:
        if error.winerror != 1168:  # ERROR_NOT_FOUND
            raise
    else:
        return {'ok': False, 'code': 'NCC_API_ALREADY_BOUND'}

    key = ''.join(config['publicKey'].split())
    public_key = serialization.load_der_public_key(base64.b64decode(key, validate=True))
    secret = config['secret']
    encrypted = public_key.encrypt(secret.encode('utf-8'), padding.OAEP(
        mgf=padding.MGF1(hashes.SHA256()), algorithm=hashes.SHA256(), label=None))
    salt = subprocess.run(
        ['java', str(Path(__file__).with_name('NccSalt.java'))], input=key.encode('ascii'),
        capture_output=True, check=True, timeout=20, creationflags=subprocess.CREATE_NO_WINDOW
    ).stdout.decode('ascii')
    binding = {field: config[field] for field in ('origin', 'app', 'dsname', 'usercode')}
    binding.update(publicKey=key, salt=salt, clientSecret=base64.b64encode(encrypted).decode('ascii'))
    binding['tokenSignature'] = signature(binding['app'] + secret, binding)
    win32cred.CredWrite({
        'Type': win32cred.CRED_TYPE_GENERIC, 'TargetName': name,
        'Persist': win32cred.CRED_PERSIST_LOCAL_MACHINE, 'UserName': config['app'],
        'CredentialBlob': json.dumps(binding, separators=(',', ':'))
    }, 0)
    return {'ok': True, 'enrolled': True}


def post(origin, path, body, headers):
    site = urlsplit(origin)
    connection = http.client.HTTPSConnection if site.scheme == 'https' else http.client.HTTPConnection
    client = connection(site.hostname, site.port, timeout=20)
    try:
        # Never follow redirects carrying application credentials.
        client.request('POST', path, body=body.encode('utf-8'), headers=headers)
        response = client.getresponse()
        if response.status != 200:
            # Classify failures locally. Never return a server page, stack
            # trace, application identity or signed headers to the caller.
            return {'success': False, 'code': 'HTTP_' + str(response.status),
                    'message': response.read(16384).decode('utf-8', 'replace')}
        # NC returns monetary amounts and some IDs as JSON numbers. Do not
        # round them on the way through the JavaScript host.
        return json.loads(response.read(), parse_float=str, parse_int=lambda n:
                          n if abs(int(n)) > 9007199254740991 else int(n))
    finally:
        client.close()


def rejection(stage, response):
    code = str(response.get('code') or '')
    message = str(response.get('message') or response.get('msg') or '')
    reasons = {
        'access': r'无权限|没有权限|未授权|禁止访问|未关联|denied|forbidden',
        'identity': r'数据源|账号|身份|usercode|dsname',
        'signature': r'签名|解密|签验|密钥|密文|signature|secret',
        'application': r'应用|app[_ ]?id|client[_ ]?id',
        'empty': r'无符合|没有符合|没有查询到|未查询到|未查到|查无|没有数据|无数据|没有查到|不存在|未找到|数据为空',
        'parameters': r'参数|格式|不能为空|不可为空|必填|至少|条件|argument|parameter|缺少',
        'unavailable': r'未部署|未注册|服务不可用|服务未启动|not found|unavailable',
        'server': r'内部错误|系统异常|服务异常|Internal Server Error|Exception',
    }
    reason = next((key for key, pattern in reasons.items()
                   if re.search(pattern, message, re.I)), None)
    if stage == 'query' and reason != 'access':
        fields = re.findall(r'\b(?:pk_org|pk_group|pk_user|node_code|isinit|cxfs|busidate|billdate|billyear|billperiod|yearmonth|date|name)\b|单据日期|核销方案|组织编码|会计期间|财务组织|处理日期|用户编码|方案名称|集团编码|查询方式|节点号|JSON(?:String)?', message, re.I)
        if fields:
            reason = (reason or 'query') + ':' + ','.join(dict.fromkeys(fields))[:100]
    return {'ok': False, 'code': 'NCC_API_REJECTED', 'stage': stage, 'reason': reason,
            'platformCode': code if re.fullmatch(r'[\w.-]{1,32}', code) else None}


def query(request):
    import win32cred
    import pywintypes

    origin, app = request['origin'], request['app']
    try:
        record = win32cred.CredRead(credential_name(origin, app), win32cred.CRED_TYPE_GENERIC, 0)
    except pywintypes.error as error:
        if error.winerror == 1168:
            return {'ok': False, 'code': 'NCC_API_UNBOUND'}
        raise
    binding = json.loads(record['CredentialBlob'].decode('utf-16-le'))
    if binding['origin'] != origin or binding['app'] != app:
        return {'ok': False, 'code': 'NCC_API_BINDING_MISMATCH'}
    if sys.argv[1:] == ['status']:
        return {'ok': True, 'bound': True}
    auth = post(origin, '/nccloud/opm/accesstoken', urlencode({
        'grant_type': 'client_credentials', 'client_id': app, 'langCode': 'zh_CN',
        'dsname': binding['dsname'], 'usercode': binding['usercode'],
        'signature': binding['tokenSignature'], 'client_secret': binding['clientSecret']
    }), {'Content-Type': 'application/x-www-form-urlencoded'})
    token = (auth.get('data') or {}).get('access_token') if auth.get('success') is not False else None
    if not token:
        return rejection('token', auth)
    body = json.dumps(request['data'], ensure_ascii=False, separators=(',', ':'))
    result = post(origin, request['uri'], body, {
        'Content-Type': 'application/json', 'access_token': token, 'appid': app,
        'signature': signature(app + body, binding), 'timestamp': str(int(time.time() * 1000))
    })
    if result.get('success') is not True or 'data' not in result:
        return rejection('query', result)
    page = result.get('pageInfo') or result.get('pageinfo') or result
    pagination = {key: int(value) for key, value in page.items()
                  if key.lower() in ('pageindex', 'pagesize', 'total', 'totalpage', 'totalpages',
                                     'totalcount', 'totalrows', 'recordcount', 'pagenum')
                  and str(value).isdigit()} if isinstance(page, dict) else {}
    return {'ok': True, 'data': result['data'], 'pagination': pagination}


def main():
    request = json.load(sys.stdin)
    if sys.argv[1:] == ['enroll']:
        return enroll(request)
    if sys.argv[1:] == ['status']:
        return query(request)
    if sys.argv[1:] != ['query'] or not re.fullmatch(r'/nccloud/api/[\w/-]+', request['uri']):
        return {'ok': False, 'code': 'NCC_API_INVALID_REQUEST'}
    return query(request)


if __name__ == '__main__':
    try:
        reply = main()
    except ImportError:
        reply = {'ok': False, 'code': 'NCC_API_DEPENDENCY_MISSING'}
    except (OSError, http.client.HTTPException):
        reply = {'ok': False, 'code': 'NCC_API_TRANSPORT_FAILED'}
    except Exception as error:
        # The text of exceptions from key providers and HTTP clients can
        # contain the credential or the original request.
        trace = error.__traceback__
        while trace.tb_next and trace.tb_next.tb_frame.f_code.co_filename == __file__:
            trace = trace.tb_next
        reply = {'ok': False, 'code': 'NCC_API_CLIENT_ERROR', 'kind': type(error).__name__, 'line': trace.tb_lineno}
    print(json.dumps(reply, ensure_ascii=False))
