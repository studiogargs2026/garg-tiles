"""Cut Jaquar product pictures out of the CG VOL 22 picture book (Kirti's Drive, "CG VOL. 22_2026-27_web.pdf").

Usage: python3 tools/jaquar_cg_pictures.py BOOK.pdf OUT_DIR
Each product code printed in the book (e.g. "HSH-1737", or "ARS-WHT-39801") gets the picture placed just
above it. Pictures are saved as OUT_DIR/<code without finish>.jpg (white background, square, up to 500 px),
ready for pics/jaquar/cg/ in the app. Prints the codes as a Postgres array for jaquar_cg_pictures.sql.
Needs: pip install pymupdf pillow
"""
import io
import os
import re
import sys

import pymupdf as fitz
from PIL import Image

CODE = re.compile(r'^[A-Z]{3}-[A-Z0-9]{3,}[A-Z0-9-]*$')
FINISH = re.compile(r'^([A-Z]{3})-([A-Z]{3})-(.+)$')


def picture(doc, xref):
    pix = fitz.Pixmap(doc, xref)
    if pix.n - pix.alpha >= 4:
        pix = fitz.Pixmap(fitz.csRGB, pix)
    im = Image.open(io.BytesIO(pix.tobytes('png')))
    kind, val = doc.xref_get_key(xref, 'SMask')
    if kind == 'xref':                       # cut-out product on its transparent mask -> white
        sm = fitz.Pixmap(doc, int(val.split()[0]))
        mask = Image.frombytes('L', (sm.width, sm.height), sm.samples)
        if mask.size == im.size:
            bg = Image.new('RGB', im.size, 'white')
            bg.paste(im.convert('RGB'), mask=mask)
            im = bg
    im = im.convert('RGB')
    side = max(im.size)
    sq = Image.new('RGB', (side, side), 'white')
    sq.paste(im, ((side - im.width) // 2, (side - im.height) // 2))
    sq.thumbnail((500, 500))
    return sq


def main(book, out):
    os.makedirs(out, exist_ok=True)
    doc = fitz.open(book)
    done = set()
    for page in doc:
        imgs = [i for i in page.get_image_info(xrefs=True) if i['xref'] and i['bbox'][2] - i['bbox'][0] > 30]
        for w in page.get_text('words'):
            code = w[4].rstrip(',.;:')
            if not CODE.match(code):
                continue
            x0, y0 = w[0], w[1]
            best = None
            for i in imgs:          # the picture sitting just above the code, in the same column
                b = i['bbox']
                if b[3] <= y0 + 2 and y0 - b[3] < 60 and b[2] > x0 - 5 and b[0] < x0 + 170:
                    score = (y0 - b[3]) + abs(b[0] - x0) * 0.2
                    if best is None or score < best[0]:
                        best = (score, i)
            if not best:
                continue
            m = FINISH.match(code)
            key = f'{m[1]}-{m[3]}' if m else code
            if key in done:
                continue
            done.add(key)
            picture(doc, best[1]['xref']).save(os.path.join(out, key + '.jpg'), quality=82, optimize=True)
    print('{' + ','.join(sorted(done)) + '}')


if __name__ == '__main__':
    main(*sys.argv[1:3])
