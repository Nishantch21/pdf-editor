"""Build site/app/index.html (editor) and site/index.html (landing) from src/."""
s = open('src/app.html').read()
e = open('src/engine.js').read().replace("if (typeof module !== 'undefined') module.exports = PE;", "")
import base64
def ff(fam, f): return '@font-face{font-family:"%s";src:url(data:font/woff2;base64,%s) format("woff2");font-weight:100 900;font-style:normal;font-display:swap}' % (fam, base64.b64encode(open('src/fonts/' + f, 'rb').read()).decode())
s = s.replace('/*FONTS*/', ff('Geist', 'Geist-Variable.woff2') + '\n' + ff('Geist Mono', 'GeistMono-Variable.woff2'))
s = s.replace('/*ENGINE*/', e).replace('/*ACCOUNT*/', open('src/account.js').read()).replace('<meta name="claude:viewport-fit-sides" content="cover">\n', '')
i = s.index('<style>'); j = s.index('</style>') + 8
head = ('<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">\n'
        '<meta name="description" content="Free in-browser PDF editor: retype text, move and replace images, edit shapes, reorder pages. Files never leave your device.">\n')
import os; os.makedirs('site/app', exist_ok=True)
open('site/app/index.html', 'w').write(head + s[:i] + s[i:j] + '\n</head><body>' + s[j:] + '\n</body></html>\n')

# landing page (one screen, scrolls sideways) + fonts as files for it
import shutil
os.makedirs('site/fonts', exist_ok=True)
for fn in ('Geist-Variable.woff2', 'GeistMono-Variable.woff2', 'LICENSE.txt'): shutil.copy('src/fonts/' + fn, 'site/fonts/' + fn)
L = open('src/landing.html').read()
open('site/index.html', 'w').write('<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">\n'
    + L.replace('</style>', '</style>\n</head><body>', 1) + '\n</body></html>\n')
