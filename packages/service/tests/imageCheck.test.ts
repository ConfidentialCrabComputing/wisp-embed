import type { MessageImage } from "@usewisp/embed-protocol/image";
import { describe, expect, it } from "vitest";
import { imageFixtures } from "../../protocol/tests/fixtures/images.js";
import { checkedImages } from "../src/imageCheck.js";
import { invoicePNG, messageImage } from "./helpers/images.js";

const limits = { tokensPerEndUserPerDay: 1_000, concurrentTurnsPerEndUser: 1, imageBytes: 2 * 1024 * 1024, imagesPerMessage: 5, documentBytes: 10 * 1024 * 1024, documentsPerMessage: 5 };

function check(images: { mediaType: string; data: string }[], readable = true, overrides: Partial<typeof limits> = {}) {
  return checkedImages(images as MessageImage[], { ...limits, ...overrides }, readable);
}

describe("checking a message's images", () => {
  it("decodes the eval invoice and JPEG, PNG and lossy, lossless and extended WEBP files to their bytes and pixel size", () => {
    const { baselineJPEG, progressiveJPEG, lossyWEBP, losslessWEBP, extendedWEBP } = imageFixtures;
    const checked = check([
      messageImage(invoicePNG, "image/png"),
      messageImage(baselineJPEG, "image/jpeg"),
      messageImage(progressiveJPEG, "image/jpeg"),
      messageImage(lossyWEBP, "image/webp"),
      messageImage(losslessWEBP, "image/webp"),
    ]);
    expect(checked).toMatchObject({ images: [{ mediaType: "image/png", width: 900, height: 1100, bytes: invoicePNG }, { width: 16 }, { width: 16 }, { mediaType: "image/webp" }, { height: 12 }] });
    expect(check([messageImage(extendedWEBP, "image/webp")])).toMatchObject({ images: [{ mediaType: "image/webp", width: 16, height: 12 }] });
    expect(check([])).toEqual({ images: [] });
  });

  it("accepts only canonical base64", () => {
    const issue = { issues: [{ path: "message.images.0", message: "The image is not canonical base64" }] };
    for (const data of ["iVBORw0KGgo", "iVBORw0KGgo=\n", "iVBO Rw0KGgo", "iVBORw0KGgp=", "iVBORw0KGgo==", "iVBORw0K-_o="]) {
      expect(check([{ mediaType: "image/png", data }])).toEqual(issue);
    }
  });

  it("refuses images beyond the Assistant's count or size, and any image when the model does not read them", () => {
    const png = messageImage(imageFixtures.png, "image/png");
    expect(check([png, png, png], true, { imagesPerMessage: 2 })).toEqual({ issues: [{ path: "message.images", message: "A message carries at most 2 images" }] });
    expect(check([png], true, { imagesPerMessage: 0 })).toEqual({ issues: [{ path: "message.images", message: "A message carries at most 0 images" }] });
    expect(check([png, messageImage(invoicePNG, "image/png")], true, { imageBytes: 1_000 })).toEqual({ issues: [{ path: "message.images.1", message: "The image is larger than 1000 bytes" }] });
    expect(check([png], false)).toEqual({ issues: [{ path: "message.images", message: "The Assistant's model does not read images" }] });
    expect(check([], false)).toEqual({ images: [] });
  });

  it("refuses a message whose images add up to more than 16 MB once encoded", () => {
    const { png } = imageFixtures;
    const chunk = new Uint8Array(12 + 9_000_000);
    new DataView(chunk.buffer).setUint32(0, 9_000_000);
    chunk.set([0x74, 0x45, 0x58, 0x74], 4);
    const large = messageImage(Uint8Array.from([...png.subarray(0, png.length - 12), ...chunk, ...png.subarray(png.length - 12)]), "image/png");
    const overrides = { imageBytes: 10_485_760, imagesPerMessage: 20 };
    expect(check([large], true, overrides)).toMatchObject({ images: [{ mediaType: "image/png" }] });
    expect(check([large, large], true, overrides)).toEqual({ issues: [{ path: "message.images", message: "The images of a message add up to more than 16 MB once encoded" }] });
  });

  it("refuses a file that is not a complete image of its declared type", () => {
    const { png, gif, lossyWEBP } = imageFixtures;
    expect(check([messageImage(png, "image/png"), messageImage(png, "image/jpeg")])).toEqual({ issues: [{ path: "message.images.1", message: "The image is not of its declared type" }] });
    expect(check([messageImage(gif, "image/png")])).toEqual({ issues: [{ path: "message.images.0", message: "The image is not of its declared type" }] });
    expect(check([messageImage(png.subarray(0, png.length - 4), "image/png")])).toEqual({ issues: [{ path: "message.images.0", message: "The image is truncated" }] });
    expect(check([messageImage(Uint8Array.from([...lossyWEBP, 0, 0]), "image/webp")])).toEqual({ issues: [{ path: "message.images.0", message: "The image is malformed" }] });
  });
});
