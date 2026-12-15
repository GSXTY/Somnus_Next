"""Render the tray icon set from the product mark.

The tray reads its own artwork from `assets/tray-icon*.png`, not from the `build/`
application icons. Two constraints shape this script:

- At 16 px a single-color silhouette stops reading as the mark, so the original
  two-tone artwork is kept instead of being flattened.
- The product mark shows head and body; the body turns the glyph into a block, so only
  the head is kept, inside a small margin so it does not touch the box edge.

macOS wants a template image: pure black with alpha, which the menu bar tints itself.

Usage: python company/brand/generate-tray-icons.py <master.png> [--assets assets-dir]
"""
import argparse
from pathlib import Path

from PIL import Image

# Windows/Linux colored renditions and the scale each file name implies.
COLORED = {
    'tray-icon-blue.png': 16,
    'tray-icon-blue@1.25x.png': 20,
    'tray-icon-blue@1.5x.png': 24,
    'tray-icon-blue@2x.png': 32,
}
# macOS template renditions (black + alpha).
TEMPLATE = {
    'tray-iconTemplate.png': 16,
    'tray-iconTemplate@2x.png': 32,
}


def head(source, margin=0.08):
    """Crop the mark to the head and place it on an inset transparent canvas."""
    image = source.convert('RGBA')
    box = image.getbbox()
    if box is not None:
        image = image.crop((box[0], box[1], box[2], box[1] + int(round((box[3] - box[1]) * 0.72))))
    inset = int(round(max(image.size) * margin))
    canvas = Image.new('RGBA', (image.width + inset * 2, image.height + inset * 2), (0, 0, 0, 0))
    canvas.paste(image, (inset, inset))
    return canvas


def template(mark, rgb=(0, 0, 0)):
    """Flatten to one color, keeping the alpha, for the macOS menu bar."""
    solid = Image.new('RGBA', mark.size, (*rgb, 0))
    solid.putalpha(mark.getchannel('A'))
    return solid


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('source', type=Path)
    parser.add_argument('--assets', type=Path, default=Path('dsh-desktop-next/assets'))
    arguments = parser.parse_args()

    source = Image.open(arguments.source)
    assets = arguments.assets
    if not assets.is_dir():
        raise SystemExit(f'assets directory not found: {assets}')

    mark = head(source)
    flat = template(mark)

    written = []
    for name, size in COLORED.items():
        # Keep the artwork's own colours: the face is what identifies the mark.
        mark.resize((size, size), Image.LANCZOS).save(assets / name)
        written.append(name)
    for name, size in TEMPLATE.items():
        flat.resize((size, size), Image.LANCZOS).save(assets / name)
        written.append(name)

    print(f'source: {source.size} -> {len(written)} tray renditions under {assets}')


if __name__ == '__main__':
    main()
