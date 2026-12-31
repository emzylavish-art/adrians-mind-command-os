import { imagePreparationProfile, type ImagePreparationQuality, type ImagePreparationReceipt } from "@/lib/mind/media/image-metadata";
import { dimensionsLookLikeBomb, fitWithinBox, guessMimeFromName, MAX_DATA_URL_CHARS, MAX_IMAGE_EDGE, sanitizeMediaLabel } from "@/lib/mind/media";

export type DownscaleResult = {
  dataUrl: string;
  name: string;
  mime: string;
  width: number;
  height: number;
  scaled: boolean;
  originalWidth: number;
  originalHeight: number;
  preparation: ImagePreparationReceipt;
};

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not read that image file."));
    reader.onload = () => {
      if (typeof reader.result === "string") resolve(reader.result);
      else reject(new Error("Could not read that image file."));
    };
    reader.readAsDataURL(file);
  });
}

async function loadImageBitmap(dataUrl: string): Promise<ImageBitmap | HTMLImageElement> {
  // Prefer createImageBitmap so EXIF orientation is applied before we strip metadata via canvas.
  try {
    const res = await fetch(dataUrl);
    const blob = await res.blob();
    if (typeof createImageBitmap === "function") {
      return await createImageBitmap(blob, { imageOrientation: "from-image" } as ImageBitmapOptions);
    }
  } catch {
    /* fall through */
  }
  return await new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("That image could not be decoded."));
    image.src = dataUrl;
  });
}

function bitmapSize(image: ImageBitmap | HTMLImageElement): { width: number; height: number } {
  if ("naturalWidth" in image) {
    return { width: image.naturalWidth || image.width, height: image.naturalHeight || image.height };
  }
  return { width: image.width, height: image.height };
}

/** Downscale a File or data-URL to max edge (default 2048) as JPEG/PNG data-URL. */
export async function fileToDownscaledDataUrl(
  file: File,
  maxEdgeOrQuality: number | ImagePreparationQuality = MAX_IMAGE_EDGE,
): Promise<DownscaleResult> {
  if (!file || file.size === 0) {
    throw new Error("That file is empty.");
  }
  // HEIC/AVIF and other unsupported types fail honestly before canvas work.
  const type = (file.type || "").toLowerCase();
  if (type && !type.startsWith("image/")) {
    throw new Error("That file is not an image.");
  }
  if (type.includes("heic") || type.includes("heif") || type.includes("avif") || /\.heic$|\.heif$|\.avif$/i.test(file.name)) {
    throw new Error("HEIC/AVIF is not supported here. Convert to JPEG or PNG first.");
  }
  const source = await readFileAsDataUrl(file);
  return dataUrlToDownscaled(source, sanitizeMediaLabel(file.name) || "image.jpg", maxEdgeOrQuality);
}

export async function dataUrlToDownscaled(
  dataUrl: string,
  name = "image.jpg",
  maxEdgeOrQuality: number | ImagePreparationQuality = MAX_IMAGE_EDGE,
): Promise<DownscaleResult> {
  const profile = imagePreparationProfile(typeof maxEdgeOrQuality === "string" ? maxEdgeOrQuality : "balanced", typeof maxEdgeOrQuality === "number" ? maxEdgeOrQuality : MAX_IMAGE_EDGE);
  const maxEdge = profile.maxEdge;
  const image = await loadImageBitmap(dataUrl);
  const { width: naturalW, height: naturalH } = bitmapSize(image);
  let fitted = fitWithinBox(naturalW, naturalH, maxEdge);
  let mime = "image/jpeg";
  let out = "";
  let scaled = fitted.scaled;
  try {
    if (dimensionsLookLikeBomb(naturalW, naturalH)) {
      throw new Error("That image is too large to decode safely (possible decompression bomb).");
    }
    // Canvas redraw strips EXIF GPS/metadata after orientation was applied via createImageBitmap.
    // Animated GIF/APNG: drawImage paints the first frame only (intentional).
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas is not available in this browser.");

    const preferPng = /\.png$/i.test(name) || dataUrl.startsWith("data:image/png");
    mime = preferPng ? "image/png" : guessMimeFromName(name).includes("png") ? "image/png" : "image/jpeg";
    const qualities = profile.jpegQualities;

    const paint = (width: number, height: number) => {
      canvas.width = width;
      canvas.height = height;
      ctx.clearRect(0, 0, width, height);
      ctx.drawImage(image, 0, 0, width, height);
    };

    paint(fitted.width, fitted.height);

    if (mime === "image/png") {
      out = canvas.toDataURL("image/png");
      if (out.length > MAX_DATA_URL_CHARS) {
        // Fall back to JPEG for oversized PNGs.
        mime = "image/jpeg";
        name = name.replace(/\.png$/i, ".jpg");
      }
    }

    if (mime !== "image/png") {
      for (const quality of qualities) {
        out = canvas.toDataURL("image/jpeg", quality);
        if (out.length <= MAX_DATA_URL_CHARS) break;
      }
    }

    // Still too big — shrink the edge further.
    let edge = Math.min(fitted.width, fitted.height, maxEdge);
    while (out.length > MAX_DATA_URL_CHARS && edge > 256) {
      edge = Math.floor(edge * 0.75);
      fitted = fitWithinBox(naturalW, naturalH, edge);
      paint(fitted.width, fitted.height);
      scaled = true;
      out = canvas.toDataURL("image/jpeg", 0.7);
      mime = "image/jpeg";
    }

    if (!out || out.length > MAX_DATA_URL_CHARS) {
      throw new Error("That image is still too large after compression. Try a smaller photo.");
    }
  } finally {
    if ("close" in image && typeof image.close === "function") {
      try {
        image.close();
      } catch {
        /* ignore */
      }
    }
  }

  return {
    dataUrl: out,
    name: sanitizeMediaLabel(name) || name,
    mime,
    width: fitted.width,
    height: fitted.height,
    originalWidth: naturalW,
    originalHeight: naturalH,
    preparation: { quality: profile.quality, originalWidth: naturalW, originalHeight: naturalH, width: fitted.width, height: fitted.height, compressed: mime === "image/jpeg" || scaled || fitted.scaled },
    scaled: scaled || fitted.scaled,
  };
}
