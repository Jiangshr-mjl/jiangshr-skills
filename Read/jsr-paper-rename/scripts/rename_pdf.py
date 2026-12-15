import argparse
import hashlib
import json
import re
import unicodedata
from pathlib import Path


def clean(value):
    value = unicodedata.normalize('NFC', value)
    value = value.translate(str.maketrans(dict(zip('<>:"/\\|?*', '＜＞：＂／＼｜？＊'))))
    return re.sub(r'\s+', ' ', re.sub(r'[\x00-\x1f]', ' ', value)).strip(' .')


def rename(pdf, journal, year, author, title, kind=None, label=None):
    source = Path(pdf).resolve()
    with source.open('rb') as f:
        if f.read(5) != b'%PDF-':
            raise ValueError('Not a PDF; refusing to rename')
    if not re.fullmatch(r'\d{4}', str(year)):
        raise ValueError('Year must have four digits')
    fields = [clean(str(v)) for v in (journal, year, author, title)]
    if not all(fields):
        raise ValueError('All four metadata fields are required')
    prefix = ' - '.join(fields[:3]) + ' - '
    suffix = (' - ' + kind + (' - ' + clean(label) if label else '')) if kind else ''
    budget = min(220, 240 - len(str(source.parent)) - 1) - len(prefix) - len(suffix) - 4 - 5
    if budget < 24:
        raise ValueError('Output path too long; use a shorter directory')
    short_title = fields[3]
    if len(short_title) > budget:
        short_title = short_title[:budget - 11].rstrip() + '~' + hashlib.sha256(title.encode()).hexdigest()[:10]
    base = prefix + short_title + suffix
    digest = hashlib.sha256(source.read_bytes()).hexdigest()
    target = source.with_name(base + '.pdf')
    n = 2
    while target.exists() and target != source:
        if hashlib.sha256(target.read_bytes()).hexdigest() == digest:
            return {'path': str(target), 'status': 'identical_exists', 'original_preserved': str(source)}
        target = source.with_name(f'{base} ({n}).pdf')
        n += 1
    if target != source:
        source.rename(target)
    return {'path': str(target), 'status': 'renamed' if target != source else 'already_named'}


if __name__ == '__main__':
    p = argparse.ArgumentParser()
    for field in ('pdf', 'journal', 'year', 'author', 'title'):
        p.add_argument('--' + field, required=True)
    p.add_argument('--kind', choices=['SI', 'PeerReview'])
    p.add_argument('--label')
    args = p.parse_args()
    print(json.dumps(rename(**vars(args)), ensure_ascii=False))
