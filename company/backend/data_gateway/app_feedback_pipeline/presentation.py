"""Read-only display hints. Never change source, classification or handling state."""
from collections import Counter
import hashlib
import json


def text_language(text):
    """Conservative script label, not account language or simplified/traditional."""
    scripts = set()
    for char in text or '':
        if not char.isalpha():
            continue
        point = ord(char)
        if (0x3400 <= point <= 0x4DBF or 0x4E00 <= point <= 0x9FFF
                or 0x20000 <= point <= 0x323AF or 0xF900 <= point <= 0xFAFF):
            scripts.add('zh')
        elif 'A' <= char <= 'Z' or 'a' <= char <= 'z':
            scripts.add('en')
        else:
            scripts.add('other')
    return next(iter(scripts)) if len(scripts) == 1 else 'other' if scripts else 'unknown'


def duplicate_key(raw):
    uid = raw.get('userid')
    text = ' '.join((raw.get('content') or '').split())
    if not uid or not text:
        return None
    # Full original text, case and punctuation preserved. No semantic guessing.
    return hashlib.sha256(json.dumps([uid, text], ensure_ascii=False).encode()).hexdigest()


def item_presentation(raw):
    return dict(version=1, language=text_language(raw.get('content')), duplicate=None)


def mark_page_duplicates(items, rows):
    keys = [duplicate_key(json.loads(row['raw_json'])) for row in rows]
    counts = Counter(key for key in keys if key)
    for item, key in zip(items, keys):
        if key and counts[key] > 1:
            item['presentation']['duplicate'] = dict(key=key, count=counts[key])
