# Makes server/logo.js, the logo thermal printers print on bills.
# Needs Pillow (pip install pillow). Run from the repository folder:
#   python tools/print-logo.py app/assets/saba-logo.png server/logo.js logo-preview.png
import base64, sys
from PIL import Image
src, out_js, preview = sys.argv[1:4]
size = 256
img = Image.open(src).convert('RGBA').resize((size, size), Image.LANCZOS)
white = Image.new('RGBA', img.size, (255, 255, 255, 255))
white.alpha_composite(img)
gray = white.convert('L')
# Gold is light; darken mid-tones a little so it survives on thermal paper.
gray = gray.point(lambda v: 255 if v > 245 else int(v * 0.85))
bw = gray.convert('1')  # Floyd-Steinberg dithering
bw.save(preview)
w, h = bw.size
px = bw.load()
data = bytearray()
for y in range(h):
    for xb in range(w // 8):
        byte = 0
        for bit in range(8):
            if px[xb * 8 + bit, y] == 0:  # black dot
                byte |= 0x80 >> bit
        data.append(byte)
b64 = base64.b64encode(bytes(data)).decode()
lines = [b64[i:i + 100] for i in range(0, len(b64), 100)]
with open(out_js, 'w') as f:
    f.write("/**\n * The Saba Fine Dine logo for thermal printers: 256 x 256 dots, one bit a dot,\n"
            " * black first, a row at a time. Made from app/assets/saba-logo.png by\n"
            " * tools/print-logo.py. Run that again if the logo changes.\n */\n")
    f.write(f"export const LOGO = {{\n  width: {w},\n  height: {h},\n  bits: Buffer.from([\n")
    f.write(',\n'.join(f"    '{l}'" for l in lines))
    f.write("\n  ].join(''), 'base64'),\n};\n")
print(w, h, len(data))
