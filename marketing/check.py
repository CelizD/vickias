"""Validate static landing structure and links (Python standard library)."""
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urlsplit
import json
root = Path(__file__).resolve().parent
class Page(HTMLParser):
    def __init__(self):
        super().__init__()
        self.ids = set()
        self.h1 = 0
        self.urls = []
        self.tabs = []
    def handle_starttag(self, tag, attrs):
        d = dict(attrs)
        if tag == 'h1': self.h1 += 1
        if 'id' in d:
            assert d['id'] not in self.ids, f'Duplicate id: {d["id"]}'
            self.ids.add(d['id'])
        for attr in ('href', 'src'):
            if attr in d: self.urls.append(d[attr])
        if d.get('role') == 'tab':
            self.tabs.append(d)
p = Page()
p.feed((root/'index.html').read_text())
assert p.h1 == 1
for url in p.urls:
    u = urlsplit(url)
    if u.scheme or u.netloc: continue
    if u.fragment: assert u.fragment in p.ids, f'Missing fragment {url}'
    if u.path:
        target = root/u.path.lstrip('/')
        assert target.exists(), f'Missing asset {url}'
assert len(p.tabs) == 3
assert sum(t.get('aria-selected') == 'true' for t in p.tabs) == 1
assert all(t.get('aria-controls') in p.ids for t in p.tabs)
assert 'https://qssc.vorantheus.com/' in p.urls
assert 'https://qssp.vorantheus.com/' in p.urls
assert 'https://vorantheus.com/?producto=qss-communication#cotizar' in p.urls
headers = json.loads((root/'vercel.json').read_text())['headers'][0]['headers']
assert any(h['key']=='Content-Security-Policy' and "script-src 'self'" in h['value'] for h in headers)
print('PASS: HTML, anchor links, static assets, app/commercial destinations, tabs and security configuration')
