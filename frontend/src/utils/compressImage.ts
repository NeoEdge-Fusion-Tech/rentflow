const MAX_DIMENSION = 1600;
const QUALITY = 0.72;
// Already-small images aren't worth re-encoding.
const SKIP_BELOW_BYTES = 300 * 1024;

const loadImage = (file: File) =>
  new Promise<HTMLImageElement>((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Could not read image"));
    };
    img.src = url;
  });

const toBlob = (canvas: HTMLCanvasElement, type: string) =>
  new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, QUALITY));

/**
 * Shrinks a photo/scan before upload: longest side capped at 1600px and
 * re-encoded as WebP (JPEG where WebP encoding isn't supported). PDFs,
 * small images and formats the browser can't decode (e.g. HEIC on most
 * browsers) are returned unchanged.
 */
/**
 * Like compressImage, but keeps shrinking (smaller, then lower quality)
 * until the photo fits under maxBytes. Returns the smallest it got; the
 * caller checks the size (PDFs and unreadable formats come back as they are).
 */
export async function shrinkToFit(file: File, maxBytes: number): Promise<File> {
  let out = await compressImage(file);
  if (out.size <= maxBytes || !file.type.startsWith("image/")) return out;
  let img: HTMLImageElement;
  try {
    img = await loadImage(file);
  } catch {
    return out;
  }
  const base = file.name.replace(/\.[^.]+$/, "") || "image";
  for (const [side, quality] of [
    [1400, 0.7],
    [1200, 0.62],
    [1000, 0.55],
    [800, 0.5],
    [640, 0.45],
  ] as const) {
    const scale = Math.min(1, side / Math.max(img.width, img.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(img.width * scale);
    canvas.height = Math.round(img.height * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) return out;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", quality),
    );
    if (blob && blob.size < out.size) {
      out = new File([blob], `${base}.jpg`, {
        type: "image/jpeg",
        lastModified: Date.now(),
      });
    }
    if (out.size <= maxBytes) break;
  }
  return out;
}

export async function compressImage(file: File): Promise<File> {
  if (!file.type.startsWith("image/") || file.size <= SKIP_BELOW_BYTES) {
    return file;
  }
  let img: HTMLImageElement;
  try {
    img = await loadImage(file);
  } catch {
    return file;
  }

  const scale = Math.min(1, MAX_DIMENSION / Math.max(img.width, img.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(img.width * scale);
  canvas.height = Math.round(img.height * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) return file;
  // White background so transparent PNGs don't turn black as JPEG.
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

  let blob = await toBlob(canvas, "image/webp");
  let ext = "webp";
  if (!blob || blob.type !== "image/webp") {
    blob = await toBlob(canvas, "image/jpeg");
    ext = "jpg";
  }
  if (!blob || blob.size >= file.size) return file;

  const base = file.name.replace(/\.[^.]+$/, "") || "image";
  return new File([blob], `${base}.${ext}`, {
    type: blob.type,
    lastModified: Date.now(),
  });
}
