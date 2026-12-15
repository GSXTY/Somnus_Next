"""Validate a private App source snapshot; never query or modify MySQL."""
import re

FIELDS = ('id', 'userid', 'content', 'create_time', 'update_time')
LEGACY_FIELDS = ('id', 'pid', 'userid', 'information', 'img_names', 'content',
                 'type', 'app_type', 'update_time', 'create_time')


def decimal_id(value, *, minimum=0, maximum=2147483647, nullable=True):
    if value is None and nullable:
        return None
    if type(value) is int:
        if abs(value) > 9007199254740991:
            raise ValueError('Use a decimal string for an App bigint')
        number = value
    elif isinstance(value, str) and re.fullmatch(r'-?(?:0|[1-9][0-9]{0,18})', value):
        number = int(value)
    else:
        raise ValueError('Invalid App feedback integer')
    if not minimum <= number <= maximum:
        raise ValueError('App feedback integer is out of range')
    return str(number)


def source_record(value):
    if not isinstance(value, dict) or set(value) not in (set(FIELDS), set(FIELDS)-{'userid'}, set(FIELDS)|{'img_names'}, set(LEGACY_FIELDS)):
        raise ValueError('Expected five user_feedback fields')
    result = {
        'id': decimal_id(value['id'], minimum=1, maximum=9223372036854775807, nullable=False),
        'userid': decimal_id(value.get('userid'),maximum=9223372036854775807),
    }
    for key, maximum, nullable in [('content', 262144, True)]:
        item = value[key]
        if item is None and nullable:
            result[key] = None
            continue
        if not isinstance(item, str) or len(item) > maximum:
            raise ValueError('Invalid App feedback text')
        if len(item.encode('utf-8')) > 262144 or any(ord(c) < 32 and c not in '\n\r\t' or ord(c) == 127 for c in item):
            raise ValueError('Invalid App feedback text')
        result[key] = item
    for key in ('create_time', 'update_time'):
        item = value[key]
        if item is not None:
            if not isinstance(item, str) or not re.fullmatch(r'\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?', item):
                raise ValueError('Invalid App feedback datetime')
            # SQL legacy zero/partial-zero dates are evidence, not a calendar
            # assertion. Keep them unchanged; synchronization cursors never use
            # an invalid date as a timestamp watermark.
        result[key] = item
    output = {key: result[key] for key in FIELDS}
    if 'img_names' in value and set(value)!=set(LEGACY_FIELDS):
        images=value['img_names']
        if images is not None and (not isinstance(images,str) or len(images.encode('utf-8'))>262144):raise ValueError('Invalid source screenshot names')
        output['img_names']=images
    return output
