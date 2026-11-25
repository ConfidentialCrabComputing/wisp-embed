const zlib = require("node:zlib");
const { Transform } = require("node:stream");

if (typeof zlib.createZstdDecompress !== "function") {
  zlib.createZstdDecompress = () =>
    new Transform({
      transform(_chunk, _encoding, callback) {
        callback(new Error("Zstandard decompression requires a newer Node.js runtime"));
      },
    });
}
