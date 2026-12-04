"""Build site/index.html from src/app.html + src/engine.js."""
s = open('src/app.html').read()
e = open('src/engine.js').read().replace("if (typeof module !== 'undefined') module.exports = PE;", "")
import base64
def ff(fam, f): return '@font-face{font-family:"%s";src:url(data:font/woff2;base64,%s) format("woff2");font-weight:100 900;font-style:normal;font-display:swap}' % (fam, base64.b64encode(open('src/fonts/' + f, 'rb').read()).decode())
s = s.replace('/*FONTS*/', ff('Geist', 'Geist-Variable.woff2') + '\n' + ff('Geist Mono', 'GeistMono-Variable.woff2'))
s = s.replace('/*ENGINE*/', e).replace('<meta name="claude:viewport-fit-sides" content="cover">\n', '')
i = s.index('<style>'); j = s.index('</style>') + 8
head = ('<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">\n'
        '<meta name="description" content="Free in-browser PDF editor: retype text, move and replace images, edit shapes, reorder pages. Files never leave your device.">\n')
open('site/index.html', 'w').write(head + s[:i] + s[i:j] + '\n</head><body>' + s[j:] + '\n</body></html>\n')
