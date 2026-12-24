export interface ImageTarget {
  width: number;
  height: number;
  maxCharacters: number;
}

const qualities = [0.86, 0.72, 0.58, 0.42];

/*
 * Turns a chosen file into an image small enough to store with the look: it
 * is cropped to the shape of its place, scaled down, and encoded again, which
 * also drops the file's metadata. WebP keeps transparency; a browser that
 * cannot write it gives a PNG.
 */
export async function imageFrom(file: File, target: ImageTarget): Promise<string> {
  const picture = await createImageBitmap(file);
  const scale = Math.max(target.width / picture.width, target.height / picture.height);
  const canvas = document.createElement("canvas");
  canvas.width = target.width;
  canvas.height = target.height;
  const width = picture.width * scale;
  const height = picture.height * scale;
  canvas.getContext("2d")?.drawImage(picture, (target.width - width) / 2, (target.height - height) / 2, width, height);
  picture.close();
  for (const quality of qualities) {
    const image = canvas.toDataURL("image/webp", quality);
    if (image.length <= target.maxCharacters) {
      return image;
    }
  }
  throw new Error("The image stays too large");
}
