function channel(value: number): number {
  const share = value / 255;
  if (share <= 0.03928) {
    return share / 12.92;
  }
  return ((share + 0.055) / 1.055) ** 2.4;
}

function luminance(color: string): number {
  const [red = 0, green = 0, blue = 0] = [1, 3, 5].map((start) => channel(Number.parseInt(color.slice(start, start + 2), 16)));
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

const equalContrastLuminance = 0.179;

export function isColor(value: string): boolean {
  return /^#[0-9a-f]{6}$/i.test(value);
}

export function textColorOn(color: string): "#ffffff" | "#141210" {
  if (luminance(color) > equalContrastLuminance) {
    return "#141210";
  }
  return "#ffffff";
}
