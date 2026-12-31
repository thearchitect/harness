// An image's size in pixels from its header alone, read where it lies: the main thread of the window
// knows a transcript image's place from the first frame without decoding its data (images.ts). The
// reader gives a few bytes at an offset (base64Reader decodes only those of a base64 string), so
// the cost is that of the header — PNG's IHDR, GIF's screen, WebP's first chunk, JPEG's segment
// heads up to its frame — whatever the image's size.

/** Pixels. */
export type ImageSize = { width: number; height: number };

/** `length` bytes at `offset`; undefined past the end. */
export type ByteReader = (offset: number, length: number) => Uint8Array | undefined;

const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const VALUES = new Map([...BASE64].map((char, index) => [char, index]));

/** The bytes of a base64 string, decoded only where they are asked for. */
export function base64Reader(base64: string): ByteReader {
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  const total = (base64.length / 4) * 3 - padding;
  return (offset, length) => {
    if (offset < 0 || length < 0 || offset + length > total) {
      return undefined;
    } else {
      // the groups of four characters that hold these bytes
      const first = Math.floor(offset / 3);
      const last = Math.ceil((offset + length) / 3);
      const bytes = new Uint8Array((last - first) * 3);
      for (let group = first; group < last; group += 1) {
        let bits = 0;
        for (let at = 0; at < 4; at += 1) {
          bits = (bits << 6) | (VALUES.get(base64[group * 4 + at] ?? "=") ?? 0);
        }
        const out = (group - first) * 3;
        bytes[out] = (bits >> 16) & 0xff;
        bytes[out + 1] = (bits >> 8) & 0xff;
        bytes[out + 2] = bits & 0xff;
      }
      const start = offset - first * 3;
      return bytes.subarray(start, start + length);
    }
  };
}

/** The bytes of a buffer. */
export function bufferReader(bytes: Uint8Array): ByteReader {
  return (offset, length) => (offset < 0 || length < 0 || offset + length > bytes.length ? undefined : bytes.subarray(offset, offset + length));
}

function ascii(bytes: Uint8Array | undefined): string {
  return bytes === undefined ? "" : String.fromCharCode(...bytes);
}

function pngSize(read: ByteReader): ImageSize | undefined {
  const head = read(0, 24);
  if (head === undefined || head[0] !== 0x89 || ascii(head.subarray(1, 4)) !== "PNG" || ascii(head.subarray(12, 16)) !== "IHDR") {
    return undefined;
  } else {
    const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
    return { width: view.getUint32(16), height: view.getUint32(20) };
  }
}

function gifSize(read: ByteReader): ImageSize | undefined {
  const head = read(0, 10);
  const signature = ascii(head?.subarray(0, 6));
  if (head === undefined || (signature !== "GIF87a" && signature !== "GIF89a")) {
    return undefined;
  } else {
    return { width: (head[6] ?? 0) | ((head[7] ?? 0) << 8), height: (head[8] ?? 0) | ((head[9] ?? 0) << 8) };
  }
}

function webpSize(read: ByteReader): ImageSize | undefined {
  const head = read(0, 30);
  if (head === undefined || ascii(head.subarray(0, 4)) !== "RIFF" || ascii(head.subarray(8, 12)) !== "WEBP") {
    return undefined;
  } else {
    const byte = (at: number): number => head[at] ?? 0;
    const chunk = ascii(head.subarray(12, 16));
    switch (chunk) {
      case "VP8 ":
        return { width: (byte(26) | (byte(27) << 8)) & 0x3fff, height: (byte(28) | (byte(29) << 8)) & 0x3fff };
      case "VP8L": {
        const bits = (byte(21) | (byte(22) << 8) | (byte(23) << 16) | (byte(24) << 24)) >>> 0;
        return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
      }
      case "VP8X":
        return { width: (byte(24) | (byte(25) << 8) | (byte(26) << 16)) + 1, height: (byte(27) | (byte(28) << 8) | (byte(29) << 16)) + 1 };
      default:
        return undefined; // a chunk of another kind first
    }
  }
}

/** The frame markers that carry the size: SOF0–SOF15 but DHT (C4), JPG (C8) and DAC (CC). */
function isFrame(marker: number): boolean {
  return marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
}

function jpegSize(read: ByteReader): ImageSize | undefined {
  const start = read(0, 2);
  if (start === undefined || start[0] !== 0xff || start[1] !== 0xd8) {
    return undefined;
  } else {
    // segment by segment: each head is FF, its marker, and (but for the standalone ones) its length
    let at = 2;
    for (;;) {
      const head = read(at, 2);
      if (head === undefined) {
        return undefined; // the end before a frame
      } else if (head[0] !== 0xff) {
        return undefined; // not a segment: broken
      } else {
        const marker = head[1] ?? 0;
        if (marker === 0xff) {
          at += 1; // a fill byte
        } else if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
          at += 2; // standalone: no length
        } else if (isFrame(marker)) {
          const frame = read(at + 5, 4);
          return frame === undefined ? undefined : { width: ((frame[2] ?? 0) << 8) | (frame[3] ?? 0), height: ((frame[0] ?? 0) << 8) | (frame[1] ?? 0) };
        } else {
          const length = read(at + 2, 2);
          const size = length === undefined ? 0 : ((length[0] ?? 0) << 8) | (length[1] ?? 0);
          if (size < 2) {
            return undefined; // broken
          } else {
            at += 2 + size;
          }
        }
      }
    }
  }
}

/** An image's size from its header, by its type; undefined for another type or a header that does not read. */
export function imageSize(read: ByteReader, mimeType: string): ImageSize | undefined {
  switch (mimeType) {
    case "image/png":
      return pngSize(read);
    case "image/jpeg":
    case "image/jpg":
      return jpegSize(read);
    case "image/gif":
      return gifSize(read);
    case "image/webp":
      return webpSize(read);
    default:
      return undefined; // a type whose header is not read here: its size comes with its PNG
  }
}
