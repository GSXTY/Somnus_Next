"""Regenerate the desktop icon set from the product mark.

Reads the multi-size Windows icon as the sharpest available source, then writes every
rendition electron-builder and the settings UI reference. Run after replacing the mark.

Usage: python company/brand/generate-icons.py <source.ico> [--build build-dir]
"""
import argparse
import shutil
from pathlib import Path

from PIL import Image

# Sizes the Linux icon directory and the installer ask for.
LINUX_SIZES = (16, 22, 24, 32, 48, 64, 128, 256, 512)
# Large renditions used for windows, macOS artwork and the dock.
LARGE = 1024
# Settings UI previews.
PREVIEW = 128


def largest_frame(icon_path):
    image = Image.open(icon_path)
    sizes = sorted(image.info.get('sizes', []))
    if not sizes:
        return image.convert('RGBA')
    image.size = sizes[-1]
    return image.convert('RGBA')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('source', type=Path)
    parser.add_argument('--build', type=Path, default=Path('dsh-desktop-next/build'))
    arguments = parser.parse_args()

    master = largest_frame(arguments.source)
    build = arguments.build
    if not build.is_dir():
        raise SystemExit(f'build directory not found: {build}')

    written = []

    # Windows executable and installer icon: copy the multi-size source verbatim.
    for name in ('app-icon.ico', 'app-icon-dark.ico'):
        shutil.copyfile(arguments.source, build / name)
        written.append(name)

    # Large PNG renditions.
    for name in ('app-icon.png', 'app-icon-dark.png', 'app-icon-mac.png'):
        master.resize((LARGE, LARGE), Image.LANCZOS).save(build / name)
        written.append(name)

    # Settings previews.
    for name in ('app-icon-preview.png', 'app-icon-preview-dark.png'):
        master.resize((PREVIEW, PREVIEW), Image.LANCZOS).save(build / name)
        written.append(name)

    # Linux icon directory.
    icons = build / 'icons'
    icons.mkdir(exist_ok=True)
    for size in LINUX_SIZES:
        target = icons / f'{size}x{size}.png'
        master.resize((size, size), Image.LANCZOS).save(target)
        written.append(str(target.relative_to(build)))

    # The optional "classic" set the settings dialog offers.
    classic = build / 'classic'
    if classic.is_dir():
        for name in ('app-icon.png', 'app-icon-mac.png', 'app-icon-preview.png'):
            if (classic / name).exists():
                master.resize((LARGE if name != 'app-icon-preview.png' else PREVIEW,
                               LARGE if name != 'app-icon-preview.png' else PREVIEW), Image.LANCZOS).save(classic / name)
                written.append(str((classic / name).relative_to(build)))

    print(f'master frame: {master.size}')
    print(f'wrote {len(written)} file(s) under {build}')


if __name__ == '__main__':
    main()
