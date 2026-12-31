// A JPEG for tests (a screenshot's format): the picture png() draws, encoded by photon — the library
// pi transcodes with, so what a test makes is what the product reads.

import photon from "@silvia-odwyer/photon-node";
import { png } from "./png.ts";

/** A JPEG of `width`×`height`, the picture of png() with the same arguments. */
export function jpeg(width: number, height: number, gray = 0x40, noise?: { seed: number }, quality = 85): Buffer {
  const image = photon.PhotonImage.new_from_byteslice(new Uint8Array(png(width, height, gray, noise)));
  try {
    return Buffer.from(image.get_bytes_jpeg(quality));
  } finally {
    image.free();
  }
}
