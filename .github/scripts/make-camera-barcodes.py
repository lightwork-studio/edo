"""Generate a synthetic EAN-13 PNG for the Android emulator's rear camera."""

from pathlib import Path
from struct import pack
import sys
from zlib import compress, crc32

LEFT = (
    "0001101", "0011001", "0010011", "0111101", "0100011",
    "0110001", "0101111", "0111011", "0110111", "0001011",
)
PARITY = (
    "LLLLLL", "LLGLGG", "LLGGLG", "LLGGGL", "LGLLGG",
    "LGGLLG", "LGGGLL", "LGLGLG", "LGLGGL", "LGGLGL",
)


def invert(bits):
    return "".join("1" if bit == "0" else "0" for bit in bits)


def ean13(code):
    digits = tuple(map(int, code))
    assert len(digits) == 13
    assert sum(digit * (1 if index % 2 == 0 else 3) for index, digit in enumerate(digits)) % 10 == 0
    left = "".join(
        LEFT[digit] if encoding == "L" else invert(LEFT[digit])[::-1]
        for digit, encoding in zip(digits[1:7], PARITY[digits[0]], strict=True)
    )
    right = "".join(invert(LEFT[digit]) for digit in digits[7:])
    return "101" + left + "01010" + right + "101"


def png_chunk(tag, data):
    payload = tag + data
    return pack(">I", len(data)) + payload + pack(">I", crc32(payload))


width, height = 1280, 960
modules = ean13("2000000000008")
assert len(modules) == 95
pixels_per_module = 4
bars = b"".join(bytes([0 if bit == "1" else 255]) * (3 * pixels_per_module) for bit in modules)
# The emulator's portrait preview crops the right side of this sensor image.
left = 210 * 3
white = bytes([255]) * (3 * width)
stripe = white[:left] + bars + white[left + len(bars):]
raw = b"".join(b"\0" + (stripe if 360 <= y < 600 else white) for y in range(height))
Path(sys.argv[1]).write_bytes(
    b"\x89PNG\r\n\x1a\n"
    + png_chunk(b"IHDR", pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
    + png_chunk(b"IDAT", compress(raw, 9))
    + png_chunk(b"IEND", b"")
)
