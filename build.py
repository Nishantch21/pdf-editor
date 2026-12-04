"""Build site/index.html from src/app.html + src/engine.js."""
s = open('src/app.html').read()
e = open('src/engine.js').read().replace("if (typeof module !== 'undefined') module.exports = PE;", "")
s = s.replace('/*ENGINE*/', e).replace('<meta name="claude:viewport-fit-sides" content="cover">\n', '')
i = s.index('<style>'); j = s.index('</style>') + 8
head = ('<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">\n'
        '<meta name="description" content="Free in-browser PDF editor: retype text, move and replace images, edit shapes, reorder pages. Files never leave your device.">\n')
open('site/index.html', 'w').write(head + s[:i] + s[i:j] + '\n</head><body>' + s[j:] + '\n</body></html>\n')
