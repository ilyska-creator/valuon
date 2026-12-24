"""Run with fonttools[woff] and a path to @fortawesome/fontawesome-free@6.4.0."""
from pathlib import Path
import re
import sys
from fontTools import subset
from fontTools.ttLib import TTFont

root = Path(__file__).resolve().parents[1]
src = Path(sys.argv[1])
dest = root / 'assets' / 'icons' / 'font'
css = (src / 'css/all.min.css').read_text()
assert 'Font Awesome Free 6.4.0' in css
dest.mkdir(parents=True, exist_ok=True)
(dest / 'LICENSE.txt').write_text((src / 'LICENSE.txt').read_text())
used = set()
for pattern in ('*.html', 'js/*.js', 'i18n/*/*.json', 'css/*.css'):
    for path in root.glob(pattern):
        if path.name != 'icons-subset.css':
            used.update(re.findall(r'\bfa-[\w-]+', path.read_text()))

codes = set()


def keep(match):
    if used.intersection(re.findall(r'fa-[\w-]+', match[1])):
        codes.add(int(match[2], 16))
        return match[0]
    return ''


css = css.split('@font-face{font-family:"Font Awesome 5 Brands"')[0]
css = re.sub(r'((?:\.fa-[\w-]+:before,?)+)\{content:"\\([0-9a-f]+)"\}', keep, css)
css = css.replace('Font Awesome 6 Free', 'Valuon Icons').replace('Font Awesome 6 Brands', 'Valuon Brands')
css = re.sub(r'@font-face\{[^}]*\}', '', css)
for name, weight in [('solid', 900), ('regular', 400), ('brands', 400)]:
    font = TTFont(src / f'webfonts/fa-{name}-{weight}.ttf', recalcTimestamp=False)
    family = 'Valuon Brands' if name == 'brands' else 'Valuon Icons'
    style = 'Bold' if weight == 900 else 'Regular'
    points = codes.intersection(font.getBestCmap())
    options = subset.Options()
    options.name_IDs += [13, 14]
    builder = subset.Subsetter(options)
    builder.populate(unicodes=points)
    builder.subset(font)
    for record in font['name'].names:
        value = {1: family, 2: style, 3: family + ' ' + style, 4: family + ' ' + style,
                 6: family.replace(' ', '') + '-' + style, 16: family, 17: style}.get(record.nameID)
        if value:
            record.string = value.encode(record.getEncoding())
    font.flavor = 'woff2'
    font.save(dest / f'{name}.woff2')
    assert points <= TTFont(dest / f'{name}.woff2').getBestCmap().keys()
    print(name, len(points))
    css += (f'\n@font-face{{font-family:"{family}";font-weight:{weight};font-style:normal;'
            f'font-display:block;src:url(../assets/icons/font/{name}.woff2) format("woff2")}}')
(root / 'css/icons-subset.css').write_text(css + '\n')
