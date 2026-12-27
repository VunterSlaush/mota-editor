/** A message carries 16 MB, and base64 makes a file a third larger. */
export const LARGEST_FILE = 10 * 1024 * 1024;

/** About what models look at; more is only a longer wait on a slow link. */
const LONGEST_SIDE = 2_500;
const SMALL_PICTURE = 1024 * 1024;
const PREVIEW_SIDE = 112;
const READ_BY_AGENTS = ["image/png", "image/jpeg", "image/gif", "image/webp"];

export interface FileToSend {
  readonly name: string;
  /** In base64. */
  readonly data: string;
  /** A small picture of it, as something an `img` can show. */
  readonly preview?: string;
}

interface Size {
  readonly width: number;
  readonly height: number;
}

/** Rejects with a sentence for the user. */
export async function fileToSend(file: File): Promise<FileToSend> {
  // Null too for a picture this phone cannot read: the agent might.
  const picture = file.type.startsWith("image/")
    ? await createImageBitmap(file).catch(() => null)
    : null;
  if (!picture) return { name: file.name, data: await contentsOf(file, file.name) };
  try {
    const { width, height } = picture;
    const asItIs = goesAsItIs({ type: file.type, size: file.size, width, height });
    const smaller = () => draw(picture, fitWithin(LONGEST_SIDE, picture));
    const name = asItIs ? file.name : asJpeg(file.name);
    return {
      name,
      data: await contentsOf(asItIs ? file : await jpegOf(smaller()), name),
      preview: draw(picture, fitWithin(PREVIEW_SIDE, picture)).toDataURL("image/jpeg"),
    };
  } finally {
    picture.close();
  }
}

export function goesAsItIs(
  picture: Size & { readonly type: string; readonly size: number },
): boolean {
  return (
    READ_BY_AGENTS.includes(picture.type) &&
    picture.size <= SMALL_PICTURE &&
    Math.max(picture.width, picture.height) <= LONGEST_SIDE
  );
}

export function fitWithin(longest: number, { width, height }: Size): Size {
  const scale = Math.min(1, longest / Math.max(width, height));
  return { width: Math.round(width * scale), height: Math.round(height * scale) };
}

export function asJpeg(name: string): string {
  return `${name.replace(/\.[^.]*$/, "")}.jpg`;
}

function draw(picture: ImageBitmap, { width, height }: Size): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const pen = canvas.getContext("2d");
  if (!pen) throw new Error("This phone could not read the picture.");
  // A see-through picture would turn black as a JPEG.
  pen.fillStyle = "#fff";
  pen.fillRect(0, 0, width, height);
  pen.drawImage(picture, 0, 0, width, height);
  return canvas;
}

function jpegOf(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const take = (blob: Blob | null) =>
      blob ? resolve(blob) : reject(new Error("This phone could not read the picture."));
    canvas.toBlob(take, "image/jpeg", 0.85);
  });
}

async function contentsOf(file: Blob, name: string): Promise<string> {
  if (file.size === 0) throw new Error(`${name} is empty.`);
  if (file.size > LARGEST_FILE) throw new Error(`${name} is larger than 10 MB.`);
  const bytes = new Uint8Array(await file.arrayBuffer());
  let text = "";
  // In pieces: a call takes only so many arguments.
  for (let i = 0; i < bytes.length; i += 0x8000) {
    text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(text);
}
