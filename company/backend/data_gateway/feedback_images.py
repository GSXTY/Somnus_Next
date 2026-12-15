"""Bounded private screenshot validation. No paths, SVG, animation or browser MIME guessing."""
from io import BytesIO
import threading
import warnings

from data_gateway.accounts import AccountError

IMAGE_LIMIT = 5 * 1024 * 1024
PIXEL_LIMIT = 12_000_000
EDGE_LIMIT = 8192
DECODE_GATE = threading.BoundedSemaphore(2)
FORMATS = {'PNG': 'image/png', 'JPEG': 'image/jpeg', 'WEBP': 'image/webp'}


def validate_image(data, declared):
    if not isinstance(data, bytes) or not data or len(data) > IMAGE_LIMIT:
        raise AccountError('image_too_large', '截图大小须为 1 字节至 5MiB', 413)
    if declared not in FORMATS.values():
        raise AccountError('invalid_attachment', '仅支持 PNG/JPEG/WebP 静态图片', 415)
    signature = ('image/png' if data.startswith(b'\x89PNG\r\n\x1a\n') else
                 'image/jpeg' if data.startswith(b'\xff\xd8\xff') else
                 'image/webp' if data.startswith(b'RIFF') and data[8:12] == b'WEBP' else None)
    if signature != declared:
        raise AccountError('invalid_attachment', '图片内容与声明类型不匹配', 415)
    from PIL import Image
    try:
        with DECODE_GATE, warnings.catch_warnings():
            warnings.simplefilter('error', Image.DecompressionBombWarning)
            with Image.open(BytesIO(data), formats=('PNG', 'JPEG', 'WEBP')) as image:
                width, height = image.size
                if (FORMATS.get(image.format) != declared or getattr(image, 'n_frames', 1) != 1
                        or not 1 <= width <= EDGE_LIMIT or not 1 <= height <= EDGE_LIMIT
                        or width * height > PIXEL_LIMIT):
                    raise ValueError
                image.verify()
            # verify checks structure; a second open/load checks the bounded pixel payload.
            with Image.open(BytesIO(data), formats=('PNG', 'JPEG', 'WEBP')) as image:
                image.load()
        return dict(mime=declared, width=width, height=height)
    except Exception:
        raise AccountError('invalid_attachment', '图片损坏、超出像素限制或不支持动画', 415) from None
