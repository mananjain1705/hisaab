"""Stamp a new build version so phones/browsers load the latest files.

Run before every commit that changes the website:  python tools/bump_version.py
It updates: version.json, BUILD in app.js, and the ?v= tags in index.html.
"""
import datetime, json, pathlib, re

root = pathlib.Path(__file__).resolve().parent.parent
build = datetime.datetime.now().strftime('%Y%m%d%H%M%S')

(root / 'version.json').write_text(json.dumps({'build': build}) + '\n', encoding='utf-8')

app = root / 'app.js'
app.write_text(re.sub(r"const BUILD = '[^']*';", f"const BUILD = '{build}';", app.read_text(encoding='utf-8'), count=1), encoding='utf-8')

idx = root / 'index.html'
html = idx.read_text(encoding='utf-8')
html = re.sub(r'(href="styles\.css|src="app\.js|src="config\.js)(\?v=[^"]*)?"', lambda m: f'{m.group(1)}?v={build}"', html)
idx.write_text(html, encoding='utf-8')
print('build', build)
