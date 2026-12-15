"""Bounded authorized read adapter; explicitly authorized internal contact fields are never persisted.

Field names were supplied by the user. ID matches are candidate associations,
not foreign-key proof, active binding, or the device at feedback time.
"""
import re
import time

MAX_UIDS = 25
MAX_ROWS = 200
MAX_PRODUCTS = 200
IDENT = re.compile(r'(?:0|[1-9][0-9]{0,19})\Z')


class ContextError(ValueError):
    def __init__(self, code, status=400):
        self.code, self.status = code, status
        super().__init__(code)


def identifiers(values, maximum):
    if (not isinstance(values, list) or not 1 <= len(values) <= maximum
            or any(not isinstance(v, str) or not IDENT.fullmatch(v) for v in values)
            or len(set(values)) != len(values)):
        raise ContextError('invalid_user_context_request')
    return values


def literals(values):
    # Existing server query protocol has no parameter array. Only canonical
    # decimal strings enter this fixed literal list; no caller SQL is accepted.
    identifiers(values, MAX_PRODUCTS)
    return ','.join("'" + v + "'" for v in values)


def packet_rows(packet, columns):
    if (not isinstance(packet, dict) or packet.get('columns') != columns
            or not isinstance(packet.get('rows'), list) or len(packet['rows']) > MAX_ROWS
            or type(packet.get('truncated')) is not bool):
        raise ContextError('invalid_user_context_response', 502)
    rows = packet['rows']
    if any(not isinstance(row, list) or len(row) != len(columns) for row in rows):
        raise ContextError('invalid_user_context_response', 502)
    # The gateway may clamp our LIMIT to a lower account/server row budget.
    # Its explicit-LIMIT execution can still report truncated=False at the cap.
    statement = packet.get('sql')
    matched = re.search(r'\bLIMIT\s+([0-9]{1,9})\s*;?\s*\Z', statement, re.I) if isinstance(statement, str) else None
    cap = min(MAX_ROWS, int(matched[1])) if matched and int(matched[1]) > 0 else None
    return [dict(zip(columns, row)) for row in rows], packet['truncated'] or cap is None or len(rows) >= cap


def text(value, limit=200):
    if value is None:
        return None
    if not isinstance(value, str) or len(value) > limit or any(ord(c) < 32 for c in value):
        raise ContextError('invalid_user_context_response', 502)
    return value


def key(value):
    if not isinstance(value, str) or not IDENT.fullmatch(value):
        raise ContextError('invalid_user_context_response', 502)
    return value


def firmware(value):
    if value in (None, ''):
        return None, 'empty'
    if not isinstance(value, str) or len(value) > 100 or not re.fullmatch(r'(?:[A-Fa-f0-9]{2})*', value):
        return None, 'decode_error'
    try:
        decoded = bytes.fromhex(value).decode('utf-8', errors='strict')
        if any(ord(c) < 32 or ord(c) == 127 for c in decoded):
            raise ValueError()
        return decoded, 'decoded'
    except (UnicodeError, ValueError):
        return None, 'decode_error'


def read_context(sql_remote, body, viewer_scope, *, clock=time.time):
    if not isinstance(body, dict) or set(body) != {'uids'}:
        raise ContextError('invalid_user_context_request')
    uids = identifiers(body['uids'], MAX_UIDS)
    snapshot = sql_remote._snapshot()
    issues, diagnostics = {}, {}

    def flag(uid, section, reason):
        issues.setdefault(uid, {}).setdefault(section, set()).add(reason)
        diagnostics[(section, reason)] = diagnostics.get((section, reason), 0) + 1

    def display(value, limit, owners, section):
        try:
            return text(value, limit)
        except ContextError:
            for uid in owners:
                flag(uid, section, 'invalid_display_field')
            return None

    def query(statement, columns):
        # Every request retains one authenticated SQL snapshot. The existing
        # adapter verifies session/routing/gate generations before and after IO.
        result = sql_remote._request('/api/sql/query', 'POST', fields={'sql': statement}, snapshot=snapshot)
        return packet_rows(result, columns)

    users, users_cut = query(
        "SELECT CAST(ID AS CHAR) AS uid, email, phone, "
        "CAST(language AS CHAR) AS account_language FROM app_user WHERE ID IN (" + literals(uids) + ") LIMIT 200",
        ['uid', 'email', 'phone', 'account_language'])
    by_user = {}
    for user in users:
        uid = key(user['uid'])
        if uid not in uids:
            raise ContextError('invalid_user_context_response', 502)
        for name in ('email', 'phone', 'account_language'):
            user[name] = display(user[name], 200, [uid], 'account' if name == 'account_language' else 'contacts')
        by_user.setdefault(uid, []).append(user)
    if users_cut:
        for uid in uids:
            for section in ('account', 'contacts', 'devices'):
                flag(uid, section, 'upstream_limit')
    valid = [] if users_cut else [uid for uid in uids if len(by_user.get(uid, [])) == 1]
    bindings, bindings_cut = [], False
    if valid:
        bindings, bindings_cut = query(
            "SELECT CAST(ID AS CHAR) AS binding_id, CAST(userid AS CHAR) AS uid, CAST(proid AS CHAR) AS product_id, "
            "binding_date, CAST(pro_type AS CHAR) AS product_type FROM device_binding WHERE userid IN (" + literals(valid) + ") LIMIT 200",
            ['binding_id', 'uid', 'product_id', 'binding_date', 'product_type'])
    seen_bindings, duplicate_bindings, proids, usable_bindings = set(), set(), [], []
    for binding in bindings:
        uid = key(binding['uid'])
        if uid not in valid:
            raise ContextError('invalid_user_context_response', 502)
        if binding['binding_id'] is None or binding['product_id'] is None:
            flag(uid, 'devices', 'missing_binding_id' if binding['binding_id'] is None else 'missing_product_id')
            continue
        ident, proid = key(binding['binding_id']), key(binding['product_id'])
        if ident in seen_bindings:
            duplicate_bindings.add(ident)
        seen_bindings.add(ident)
        binding['binding_date'] = display(binding['binding_date'], 50, [uid], 'devices')
        binding['product_type'] = display(binding['product_type'], 30, [uid], 'devices')
        usable_bindings.append(binding)
        if proid not in proids:
            proids.append(proid)
    bindings = usable_bindings
    owners = {}
    for binding in bindings:
        owners.setdefault(binding['product_id'], set()).add(binding['uid'])
    products, products_cut = [], False
    if proids:
        products, products_cut = query(
            "SELECT CAST(id AS CHAR) AS product_id, pi_code AS product_code, device_type, model_code, device_serial, sn, "
            "HEX(fw_version) AS firmware_hex FROM product_info WHERE id IN (" + literals(proids) + ") LIMIT 200",
            ['product_id', 'product_code', 'device_type', 'model_code', 'device_serial', 'sn', 'firmware_hex'])
    by_product = {}
    for product in products:
        proid = key(product['product_id'])
        if proid not in proids:
            raise ContextError('invalid_user_context_response', 502)
        for field, limit in (('product_code', 100), ('device_type', 20), ('model_code', 50), ('device_serial', 50), ('sn', 50)):
            product[field] = display(product[field], limit, owners[proid], 'devices')
        by_product.setdefault(proid, []).append(product)
    truncated = users_cut or bindings_cut or products_cut
    now, items = int(clock()), []
    for uid in uids:
        found = by_user.get(uid, [])
        unique = len(found) == 1 and not users_cut
        state = 'ready' if unique and not users_cut else 'partial' if found else 'unavailable'
        result = dict(schema_version=1, uid=uid, source_kind='business_server_readonly', as_of=now,
                      state=state, reason='binding_semantics_unverified' if unique else 'source_unavailable' if found or users_cut else 'not_found',
                      account=dict(state=state, account_language=found[0]['account_language'] if unique else None),
                      contacts=dict(version=2, state=state, can_view=unique, can_view_full=unique,
                                    email=found[0]['email'] if unique else None, phone=found[0]['phone'] if unique else None,
                                    email_masked=None, phone_masked=None),
                      devices=dict(state='partial' if unique else 'unavailable', complete=not truncated and unique,
                                   relation='unverified_binding' if unique else None, items=[]))
        for binding in bindings:
            if binding['uid'] != uid:
                continue
            product = by_product.get(binding['product_id'], [])
            if len(product) != 1 or binding['binding_id'] in duplicate_bindings or len(owners[binding['product_id']]) != 1:
                result['devices']['complete'] = False
                continue
            value, fw_state = firmware(product[0]['firmware_hex'])
            result['devices']['items'].append(dict(binding_id=binding['binding_id'], product_id=binding['product_id'],
                product_code=product[0]['product_code'], product_type=binding['product_type'], model=None,
                device_type=product[0]['device_type'], model_code=product[0]['model_code'],
                device_serial=product[0]['device_serial'], sn=product[0]['sn'],
                display_model=product[0]['device_serial'].strip() if product[0]['device_serial'] and product[0]['device_serial'].strip() else None,
                display_model_source='product_info.device_serial' if product[0]['device_serial'] and product[0]['device_serial'].strip() else None,
                firmware=value, firmware_state=fw_state, bound_at=binding['binding_date']))
            if fw_state == 'decode_error':
                result['devices']['complete'] = False
        if unique:
            # Ready means a bounded lookup completed, never proof of a current
            # binding: the source relation may retain historical rebindings.
            result['devices']['state'] = 'ready' if result['devices']['complete'] else 'partial'
            result['state'] = 'ready' if state == 'ready' and result['devices']['complete'] else 'partial'
        for section, reasons in issues.get(uid, {}).items():
            result[section]['state'] = 'partial'
            result[section]['diagnostic_reasons'] = sorted(reasons)
            if section == 'devices':
                result[section]['complete'] = False
            result['state'] = 'partial'
        items.append(result)
    sql_remote._check(snapshot)
    return dict(schema_version=1, viewer_scope=viewer_scope, as_of=now, items=items,
                complete=not truncated, truncated=truncated,
                diagnostics=[dict(stage=stage, reason=reason, count=count)
                             for (stage, reason), count in sorted(diagnostics.items())])
