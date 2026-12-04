/**
 * Client-side image attachment helper for Workbench & Dynamic Island:
 * - Reads File / Blob from file input, Ctrl+V paste, or drag-and-drop.
 * - Downscales oversized screenshots to maxEdge=1600px JPEG (or keeps small PNGs)
 *   so Base64 payloads stay crisp, fast, and safely within multimodal API limits.
 */

export interface AttachedImage {
  id: string;
  name: string;
  dataUrl: string;
  width: number;
  height: number;
  sizeKb: number;
}

export async function fileToAttachedImage(file: File | Blob, fallbackName = '剪贴板截图.png'): Promise<AttachedImage> {
  const rawName = file instanceof File && file.name ? file.name : fallbackName;
  const rawDataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.readAsDataURL(file);
  });

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('无效的图片格式'));
    el.src = rawDataUrl;
  });

  const maxEdge = 1600;
  let w = img.naturalWidth || img.width;
  let h = img.naturalHeight || img.height;
  let finalDataUrl = rawDataUrl;

  if (w > maxEdge || h > maxEdge || rawDataUrl.length > 900_000) {
    const scale = Math.min(1, maxEdge / Math.max(w, h));
    const tw = Math.max(1, Math.round(w * scale));
    const th = Math.max(1, Math.round(h * scale));
    const canvas = document.createElement('canvas');
    canvas.width = tw;
    canvas.height = th;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, tw, th);
      ctx.drawImage(img, 0, 0, tw, th);
      finalDataUrl = canvas.toDataURL('image/jpeg', 0.86);
      w = tw;
      h = th;
    }
  }

  return {
    id: `img_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
    name: rawName,
    dataUrl: finalDataUrl,
    width: w,
    height: h,
    sizeKb: Math.max(1, Math.round((finalDataUrl.length * 3) / 4 / 1024)),
  };
}

export async function extractImagesFromClipboard(clipboardData: DataTransfer | null): Promise<AttachedImage[]> {
  if (!clipboardData) return [];
  const results: AttachedImage[] = [];
  const items = Array.from(clipboardData.items ?? []);
  for (const it of items) {
    if (it.kind === 'file' && it.type.startsWith('image/')) {
      const file = it.getAsFile();
      if (file) {
        try {
          const ext = it.type.split('/')[1]?.replace(/[^a-z0-9]/gi, '') || 'png';
          results.push(await fileToAttachedImage(file, `剪贴板截图.${ext}`));
        } catch {
          /* skip unreadable item */
        }
      }
    }
  }
  return results;
}
