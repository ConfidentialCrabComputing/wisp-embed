const side = 144;
const quality = 0.8;
const waitMs = 4000;

async function thumbnailOf(address: string): Promise<string | undefined> {
  try {
    const answer = await fetch(address, { signal: AbortSignal.timeout(waitMs) });
    const image = await createImageBitmap(await answer.blob());
    const canvas = document.createElement("canvas");
    canvas.width = side;
    canvas.height = side;
    const scale = Math.max(side / image.width, side / image.height);
    const [width, height] = [image.width * scale, image.height * scale];
    canvas.getContext("2d")?.drawImage(image, (side - width) / 2, (side - height) / 2, width, height);
    return canvas.toDataURL("image/jpeg", quality);
  } catch {
    return undefined;
  }
}

/** Turns the addresses of the pictures into small pictures, since the panel loads nothing from the site by itself. */
export async function withThumbnails(view: unknown): Promise<unknown> {
  const { items } = (view ?? {}) as { items?: { image?: string }[] };
  if (!Array.isArray(items)) {
    return view;
  }
  const drawn = items.map(async (item) => {
    if (!item.image) {
      return item;
    }
    return { ...item, image: await thumbnailOf(item.image) };
  });
  return { ...(view as object), items: await Promise.all(drawn) };
}
