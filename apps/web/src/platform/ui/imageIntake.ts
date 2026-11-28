/**
 * Shared browser image intake utilities for WeChat/QQ/Desktop drag-and-drop,
 * recursive folder drop, and Ctrl+V / Clipboard API pasting.
 */

export const IMAGE_FILE_EXT_RE = /\.(jpe?g|png|webp|bmp|gif|heic)$/i;

export function isImageFile(file: File): boolean {
  if (file.type && file.type.startsWith('image/')) return true;
  return IMAGE_FILE_EXT_RE.test(file.name || '');
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function makePasteStamp(): string {
  const d = new Date();
  return `${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
}

function extFromMime(mime: string): string {
  const lower = mime.toLowerCase();
  if (lower.includes('jpeg') || lower.includes('jpg')) return 'jpg';
  if (lower.includes('webp')) return 'webp';
  if (lower.includes('gif')) return 'gif';
  if (lower.includes('bmp')) return 'bmp';
  return 'png';
}

/**
 * Give generic clipboard screenshots (e.g. "image.png" or unnamed blobs from WeChat/QQ)
 * unique readable filenames so batch rows never show ten identical "image.png" labels.
 */
export function normalizePastedImageFile(file: File, index: number, stamp = makePasteStamp()): File {
  const rawName = (file.name || '').trim();
  const isGeneric =
    !rawName ||
    /^image\.(png|jpe?g|webp|bmp|gif)$/i.test(rawName) ||
    /^blob$/i.test(rawName) ||
    /^pasted/i.test(rawName);

  if (!isGeneric) return file;

  const ext = extFromMime(file.type || 'image/png');
  const seq = pad2(index + 1);
  const niceName = `剪贴板图片_${stamp}_${seq}.${ext}`;
  return new File([file], niceName, {
    type: file.type || 'image/png',
    lastModified: file.lastModified || Date.now(),
  });
}

/**
 * Decode embedded `data:image/...;base64,...` strings found in rich HTML clipboard payloads
 * (used by some chat clients when copying mixed content).
 */
export function extractDataUrlImagesFromHtml(html: string, stamp = makePasteStamp()): File[] {
  if (!html || !html.includes('data:image/')) return [];
  const files: File[] = [];
  const re = /data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)/g;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = re.exec(html)) !== null && idx < 50) {
    try {
      const mime = match[1];
      const b64 = match[2].replace(/\s+/g, '');
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) {
        bytes[i] = bin.charCodeAt(i);
      }
      const ext = extFromMime(mime);
      files.push(
        new File([bytes], `剪贴板图片_${stamp}_${pad2(idx + 1)}.${ext}`, {
          type: mime,
          lastModified: Date.now(),
        }),
      );
      idx++;
    } catch {
      // Skip malformed data URL
    }
  }
  return files;
}

/**
 * Extract deduplicated image Files from a DOM ClipboardEvent (`paste`).
 * Returns empty array when clipboard only holds plain text so normal text inputs keep working.
 */
export function extractImagesFromClipboardData(data: DataTransfer | null): File[] {
  if (!data) return [];
  const stamp = makePasteStamp();
  const collected: File[] = [];
  const seenKeys = new Set<string>();

  const pushUnique = (raw: File) => {
    if (!isImageFile(raw)) return;
    const key = `${raw.name}|${raw.size}|${raw.type}|${raw.lastModified}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    collected.push(normalizePastedImageFile(raw, collected.length, stamp));
  };

  if (data.files && data.files.length > 0) {
    for (let i = 0; i < data.files.length; i++) {
      pushUnique(data.files[i]);
    }
  }

  if (data.items && data.items.length > 0) {
    for (let i = 0; i < data.items.length; i++) {
      const item = data.items[i];
      if (item.kind === 'file') {
        const f = item.getAsFile();
        if (f) pushUnique(f);
      }
    }
  }

  // Fallback for rich-HTML clipboard payloads containing embedded base64 images
  if (collected.length === 0 && typeof data.getData === 'function') {
    const html = data.getData('text/html');
    if (html) {
      for (const f of extractDataUrlImagesFromHtml(html, stamp)) {
        collected.push(f);
      }
    }
  }

  return collected;
}

interface WebkitFileSystemEntryLike {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  file?: (success: (file: File) => void, error?: (err: unknown) => void) => void;
  createReader?: () => {
    readEntries: (
      success: (entries: WebkitFileSystemEntryLike[]) => void,
      error?: (err: unknown) => void,
    ) => void;
  };
}

async function readEntryRecursively(
  entry: WebkitFileSystemEntryLike,
  depth = 0,
): Promise<File[]> {
  if (depth > 5) return [];
  if (entry.isFile && entry.file) {
    return new Promise<File[]>((resolve) => {
      entry.file!(
        (file) => resolve(isImageFile(file) ? [file] : []),
        () => resolve([]),
      );
    });
  }
  if (entry.isDirectory && entry.createReader) {
    const reader = entry.createReader();
    const allEntries: WebkitFileSystemEntryLike[] = [];
    // readEntries may return batches of <=100 entries until an empty array is returned
    while (true) {
      const batch = await new Promise<WebkitFileSystemEntryLike[]>((resolve) => {
        reader.readEntries(
          (entries) => resolve(entries || []),
          () => resolve([]),
        );
      });
      if (batch.length === 0) break;
      allEntries.push(...batch);
      if (allEntries.length > 1000) break;
    }
    const out: File[] = [];
    for (const child of allEntries) {
      const nested = await readEntryRecursively(child, depth + 1);
      out.push(...nested);
    }
    return out;
  }
  return [];
}

/**
 * Extract image Files from a DragEvent DataTransfer, supporting:
 * - Multi-file drag from WeChat / QQ / Windows Explorer / Finder
 * - Recursive folder drag via webkitGetAsEntry()
 * - Embedded data:image HTML drags
 */
export async function extractImagesFromDropData(data: DataTransfer | null): Promise<File[]> {
  if (!data) return [];

  const items = data.items ? Array.from(data.items) : [];
  const entries: WebkitFileSystemEntryLike[] = [];
  for (const item of items) {
    const getter = (item as DataTransferItem & { webkitGetAsEntry?: () => unknown })
      .webkitGetAsEntry;
    if (typeof getter === 'function') {
      const entry = getter.call(item) as WebkitFileSystemEntryLike | null;
      if (entry) entries.push(entry);
    }
  }

  if (entries.length > 0) {
    const collected: File[] = [];
    for (const entry of entries) {
      const files = await readEntryRecursively(entry);
      collected.push(...files);
    }
    if (collected.length > 0) return collected;
  }

  const directFiles = data.files ? Array.from(data.files).filter(isImageFile) : [];
  if (directFiles.length > 0) return directFiles;

  if (typeof data.getData === 'function') {
    const html = data.getData('text/html');
    if (html) {
      return extractDataUrlImagesFromHtml(html);
    }
  }

  return [];
}

/**
 * Read images directly from system clipboard via Async Clipboard API (for mouse/mobile button click).
 */
export async function readImagesFromSystemClipboard(): Promise<File[]> {
  if (typeof navigator === 'undefined' || !navigator.clipboard?.read) {
    throw new Error('当前浏览器不支持按钮读取剪贴板，请直接按键盘 Ctrl+V 粘贴图片');
  }
  const clipItems = await navigator.clipboard.read();
  const stamp = makePasteStamp();
  const files: File[] = [];

  for (const clipItem of clipItems) {
    const imgType = clipItem.types.find((t) => t.startsWith('image/'));
    if (!imgType) continue;
    const blob = await clipItem.getType(imgType);
    const ext = extFromMime(imgType);
    files.push(
      new File([blob], `剪贴板图片_${stamp}_${pad2(files.length + 1)}.${ext}`, {
        type: imgType,
        lastModified: Date.now(),
      }),
    );
  }
  return files;
}

/**
 * Deduplicate incoming File objects against already-loaded files by name + size + lastModified.
 * Never skips freshly pasted screenshots (distinct timestamps/names).
 */
export function filterDuplicateExactFiles(
  incoming: File[],
  existingFiles: File[],
): { fresh: File[]; skippedCount: number } {
  const existingKeys = new Set(
    existingFiles.map((f) => `${f.name}|${f.size}|${f.lastModified}`),
  );
  const fresh: File[] = [];
  let skippedCount = 0;

  for (const file of incoming) {
    const key = `${file.name}|${file.size}|${file.lastModified}`;
    if (existingKeys.has(key)) {
      skippedCount++;
      continue;
    }
    existingKeys.add(key);
    fresh.push(file);
  }
  return { fresh, skippedCount };
}
