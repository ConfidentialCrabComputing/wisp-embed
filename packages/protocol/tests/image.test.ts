import { describe, expect, it } from "vitest";
import { entrySchema } from "../src/conversation.js";
import { capabilitiesPath, capabilitiesSchema } from "../src/capabilities.js";
import { imagePath, messageImageSchema } from "../src/image.js";
import { readImageHeader } from "../src/imageHeader.js";
import { turnRequestSchema } from "../src/turn.js";
import { imageFixtures } from "./fixtures/images.js";

const messageID = "00000000-0000-4000-8000-000000000001";

function joined(...parts: (Uint8Array | number[])[]): Uint8Array {
  return Uint8Array.from(parts.flatMap((part) => [...part]));
}

function withByte(bytes: Uint8Array, offset: number, value: number): Uint8Array {
  const copy = Uint8Array.from(bytes);
  copy[offset] = value;
  return copy;
}

describe("reading an image header", () => {
  it("reads the type and pixel size of JPEG, PNG and lossy, lossless and extended WEBP files", () => {
    const { baselineJPEG, progressiveJPEG, png, lossyWEBP, losslessWEBP, extendedWEBP } = imageFixtures;
    expect([baselineJPEG, progressiveJPEG, png, lossyWEBP, losslessWEBP, extendedWEBP].map(readImageHeader)).toEqual([
      { mediaType: "image/jpeg", width: 16, height: 12 },
      { mediaType: "image/jpeg", width: 16, height: 12 },
      { mediaType: "image/png", width: 16, height: 12 },
      { mediaType: "image/webp", width: 16, height: 12 },
      { mediaType: "image/webp", width: 16, height: 12 },
      { mediaType: "image/webp", width: 16, height: 12 },
    ]);
  });

  it("reads an extended WEBP's three-byte sizes without reading past its end, and refuses one with no image chunk", () => {
    const riff = (size: number) => [0x52, 0x49, 0x46, 0x46, size, 0, 0, 0, 0x57, 0x45, 0x42, 0x50];
    const extended = [0x56, 0x50, 0x38, 0x58, 10, 0, 0, 0, 0, 0, 0, 0, 15, 0, 0, 11, 0, 0];
    const lossless = [0x56, 0x50, 0x38, 0x4c, 5, 0, 0, 0, 0x2f, 0, 0, 0, 0, 0];
    expect(readImageHeader(joined(riff(36), extended, lossless))).toEqual({ mediaType: "image/webp", width: 16, height: 12 });
    expect(readImageHeader(joined(riff(22), extended))).toBe("malformed");
    expect(readImageHeader(joined(riff(36), extended, [0x41, 0x4c, 0x50, 0x48, 5, 0, 0, 0, 0, 0, 0, 0, 0, 0]))).toBe("malformed");
    expect(readImageHeader(joined(riff(36), extended, [0x56, 0x50, 0x38, 0x4c, 0xff, 0, 0, 0, 0x2f, 0, 0, 0, 0, 0]))).toBe("malformed");
    expect(readImageHeader(joined(riff(30), extended, [0x56, 0x50, 0x38, 0x20, 0, 0, 0, 0]))).toBe("malformed");
    const oddAlpha = (pad: number) => [0x41, 0x4c, 0x50, 0x48, 1, 0, 0, 0, 0, pad];
    expect(readImageHeader(joined(riff(46), extended, oddAlpha(0), lossless))).toEqual({ mediaType: "image/webp", width: 16, height: 12 });
    expect(readImageHeader(joined(riff(46), extended, oddAlpha(1), lossless))).toBe("malformed");
    const longExtended = [0x56, 0x50, 0x38, 0x58, 18, 0, 0, 0, 0, 0, 0, 0, 15, 0, 0, 11, 0, 0, ...lossless.slice(0, 8)];
    expect(readImageHeader(joined(riff(30), longExtended))).toBe("malformed");
  });

  it("requires the padding byte after a WEBP chunk of odd length", () => {
    const lossy = [0x56, 0x50, 0x38, 0x20, 11, 0, 0, 0, 0x50, 0x01, 0x00, 0x9d, 0x01, 0x2a, 16, 0, 12, 0, 0];
    const riff = (size: number) => [0x52, 0x49, 0x46, 0x46, size, 0, 0, 0, 0x57, 0x45, 0x42, 0x50];
    expect(readImageHeader(joined(riff(23), lossy))).toBe("malformed");
    expect(readImageHeader(joined(riff(24), lossy, [0]))).toEqual({ mediaType: "image/webp", width: 16, height: 12 });
    expect(readImageHeader(joined(riff(24), lossy, [1]))).toBe("malformed");
  });

  it("does not take a GIF or unknown bytes for an image", () => {
    expect([imageFixtures.gif, Uint8Array.from([1, 2, 3]), new Uint8Array()].map(readImageHeader)).toEqual(["notAnImage", "notAnImage", "notAnImage"]);
  });

  it("finds every file cut short truncated", () => {
    for (const bytes of Object.values(imageFixtures).filter((bytes) => bytes !== imageFixtures.gif)) {
      for (const length of [bytes.length - 1, bytes.length - 5, 40, 20]) {
        expect(readImageHeader(bytes.subarray(0, length))).toBe("truncated");
      }
    }
  });

  it("refuses a PNG that does not open on IHDR, has anything after IEND, a non-empty IEND, no image data or a zero size", () => {
    const { png } = imageFixtures;
    expect(readImageHeader(withByte(png, 12, 0x78))).toBe("malformed");
    expect(readImageHeader(joined(png, [0]))).toBe("malformed");
    expect(readImageHeader(joined(png.subarray(0, png.length - 12), [0, 0, 0, 1, 0x49, 0x45, 0x4e, 0x44, 0], [0, 0, 0, 0]))).toBe("malformed");
    expect(readImageHeader(joined(png.subarray(0, 33), png.subarray(png.length - 12)))).toBe("malformed");
    expect(readImageHeader(joined(png.subarray(0, 16), [0, 0, 0, 0], png.subarray(20)))).toBe("malformed");
  });

  it("refuses a WEBP longer than its RIFF size, with an unknown, too short or overlong first chunk, or a lossy or lossless one without its signature", () => {
    const { lossyWEBP, losslessWEBP } = imageFixtures;
    expect(readImageHeader(withByte(withByte(lossyWEBP, 16, 0), 17, 0))).toBe("malformed");
    expect(readImageHeader(withByte(lossyWEBP, 18, 0x7f))).toBe("malformed");
    expect(readImageHeader(withByte(withByte(losslessWEBP, 16, 4), 17, 0))).toBe("malformed");
    expect(readImageHeader(joined(lossyWEBP, [0, 0]))).toBe("malformed");
    expect(readImageHeader(withByte(lossyWEBP, 15, 0x41))).toBe("malformed");
    expect(readImageHeader(withByte(lossyWEBP, 23, 0))).toBe("malformed");
    expect(readImageHeader(withByte(losslessWEBP, 20, 0))).toBe("malformed");
  });

  it("refuses a JPEG with a scan or an end before its frame, no scan, a frame header of the wrong length, a marker out of place or a zero size, and keeps data a phone adds after its end", () => {
    const { baselineJPEG } = imageFixtures;
    const start = [0xff, 0xd8];
    expect(readImageHeader(joined(start, [0xff, 0xda, 0, 4, 0, 0], [0xff, 0xd9]))).toBe("malformed");
    expect(readImageHeader(joined(start, [0xff, 0xd9, 0, 0]))).toBe("malformed");
    expect(readImageHeader(joined(start, [0xff, 0xe0, 0, 1, 0, 0]))).toBe("malformed");
    expect(readImageHeader(joined(start, [0xff, 0xe0, 0, 4, 0, 0], [0x12, 0, 0, 0]))).toBe("malformed");
    expect(readImageHeader(joined(start, [0xff, 0xff, 0xd0, 0xff, 0xc0, 0, 11, 8, 0, 0, 0, 16, 1, 1, 0x11, 0], [0xff, 0xd9]))).toBe("malformed");
    const frame = [0xff, 0xc0, 0, 11, 8, 0, 12, 0, 16, 1, 1, 0x11, 0];
    const scan = [0xff, 0xda, 0, 8, 1, 1, 0, 0, 0x3f, 0, 0x12, 0x34];
    expect(readImageHeader(joined(start, frame, scan, [0xff, 0xd9]))).toEqual({ mediaType: "image/jpeg", width: 16, height: 12 });
    expect(readImageHeader(joined(start, frame, [0xff, 0xd9, 0, 0]))).toBe("malformed");
    expect(readImageHeader(joined(start, frame, scan))).toBe("truncated");
    expect(readImageHeader(joined(start, frame, [0xff, 0xda, 0xff, 0xd9]))).toBe("truncated");
    expect(readImageHeader(joined(start, frame, [0xff, 0xda, 0, 1, 0, 0], [0xff, 0xd9]))).toBe("malformed");
    expect(readImageHeader(joined(start, frame, [0xff, 0xda, 0, 2]))).toBe("malformed");
    expect(readImageHeader(joined(start, frame, [0xff, 0xda, 0, 6, 0, 0, 0, 0, 0x12], [0xff, 0xd9]))).toBe("malformed");
    expect(readImageHeader(joined(start, [0xff, 0xc0, 0, 8, 8, 0, 12, 0, 16, 0], scan, [0xff, 0xd9]))).toBe("malformed");
    expect(readImageHeader(joined(start, [0xff, 0xc0, 0, 14, 8, 0, 12, 0, 16, 1, 1, 0x11, 0, 0], scan, [0xff, 0xd9]))).toBe("malformed");
    expect(readImageHeader(joined(start, [0xff, 0xc0, 0, 11, 8]))).toBe("truncated");
    expect(readImageHeader(joined(start, [0xff, 0xc0, 0, 2, 8, 0, 12, 0, 16], [0xff, 0xd9]))).toBe("malformed");
    expect(readImageHeader(joined(start, [0xff, 0xc0, 0, 7, 8, 0, 12, 0, 16], [0xff, 0xd9]))).toBe("malformed");
    expect(readImageHeader(joined(baselineJPEG, [0x66, 0x74, 0x79, 0x70]))).toEqual({ mediaType: "image/jpeg", width: 16, height: 12 });
  });
});

describe("images in the protocol", () => {
  it("carry 1 to 20 base64 images of an allowed type beside a message's text", () => {
    const image = { mediaType: "image/png", data: "iVBORw0KGgo=" };
    expect(turnRequestSchema.safeParse({ messageID, message: { text: "This invoice", images: [image] } }).success).toBe(true);
    expect(turnRequestSchema.safeParse({ messageID, message: { text: "Twenty", images: Array.from({ length: 20 }, () => image) } }).success).toBe(true);
    for (const images of [[], Array.from({ length: 21 }, () => image), [{ ...image, mediaType: "image/gif" }], [{ ...image, data: "" }], [{ ...image, extra: 1 }]]) {
      expect(turnRequestSchema.safeParse({ messageID, message: { text: "Hi", images } }).success).toBe(false);
    }
    expect(messageImageSchema.safeParse({ mediaType: "image/webp", data: "UklGRg==" }).success).toBe(true);
  });

  it("come back in history as references, and are read on paths of their own", () => {
    const base = { sequence: 1, turnID: "t", createdAt: "2026-11-19T10:00:00.000Z", kind: "endUserMessage", text: "Hi" };
    expect(entrySchema.safeParse({ ...base, images: [{ mediaType: "image/jpeg", byteLength: 310 }] }).success).toBe(true);
    expect(entrySchema.safeParse({ ...base, images: [] }).success).toBe(false);
    expect(imagePath("a b", "c", 3, 0)).toBe("/v1/assistants/a%20b/conversations/c/images/3/0");
    expect(capabilitiesPath("a/b")).toBe("/v1/assistants/a%2Fb/capabilities");
    const capabilities = { maxMessageBytes: 16_384, images: { readable: false, mediaTypes: ["image/png"], maxImageBytes: 2_097_152, maxImagesPerMessage: 0 }, dictation: false };
    expect(capabilitiesSchema.safeParse(capabilities).success).toBe(true);
    expect(capabilitiesSchema.parse({ ...capabilities, images: { ...capabilities.images, mediaTypes: ["image/png", "image/heic"] } }).images.mediaTypes).toEqual(["image/png"]);
  });
});
