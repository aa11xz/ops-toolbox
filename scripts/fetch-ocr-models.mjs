import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WEB_DIR = path.join(ROOT, 'apps', 'web');
const MODELS_DIR = path.join(WEB_DIR, 'public', 'models');
const WASM_DIR = path.join(WEB_DIR, 'public', 'wasm');

const MODEL_SPECS = [
  {
    name: 'det.onnx',
    description: 'PP-OCRv4 Mobile Text Detector (~4.7 MB, Apache-2.0)',
    minBytes: 4_000_000,
    urls: [
      'https://huggingface.co/SWHL/RapidOCR/resolve/main/PP-OCRv4/ch_PP-OCRv4_det_infer.onnx',
      'https://hf-mirror.com/SWHL/RapidOCR/resolve/main/PP-OCRv4/ch_PP-OCRv4_det_infer.onnx',
    ],
  },
  {
    name: 'rec.onnx',
    description: 'PP-OCRv5 Mobile English/Numeric Recognizer (~7.8 MB, Apache-2.0)',
    minBytes: 7_000_000,
    urls: [
      'https://huggingface.co/monkt/paddleocr-onnx/resolve/main/languages/english/rec.onnx',
      'https://hf-mirror.com/monkt/paddleocr-onnx/resolve/main/languages/english/rec.onnx',
    ],
  },
  {
    name: 'en_dict.txt',
    description: 'PP-OCRv5 English/Numeric Character Dictionary',
    minBytes: 500,
    urls: [
      'https://huggingface.co/monkt/paddleocr-onnx/raw/main/languages/english/dict.txt',
      'https://hf-mirror.com/monkt/paddleocr-onnx/raw/main/languages/english/dict.txt',
    ],
  },
  {
    name: 'ch_rec.onnx',
    description: 'PP-OCRv4 Mobile Chinese/English Recognizer (~10.4 MB, Apache-2.0)',
    minBytes: 9_500_000,
    urls: [
      'https://huggingface.co/SWHL/RapidOCR/resolve/main/PP-OCRv4/ch_PP-OCRv4_rec_infer.onnx',
      'https://hf-mirror.com/SWHL/RapidOCR/resolve/main/PP-OCRv4/ch_PP-OCRv4_rec_infer.onnx',
    ],
  },
  {
    name: 'ch_dict.txt',
    description: 'PP-OCRv4 Chinese/English Character Dictionary (6623 chars)',
    minBytes: 20_000,
    urls: [
      'https://raw.githubusercontent.com/PaddlePaddle/PaddleOCR/main/ppocr/utils/ppocr_keys_v1.txt',
      'https://cdn.jsdelivr.net/gh/PaddlePaddle/PaddleOCR@main/ppocr/utils/ppocr_keys_v1.txt',
    ],
  },
];

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

async function downloadWithFallback(spec) {
  const dest = path.join(MODELS_DIR, spec.name);
  if (fs.existsSync(dest)) {
    const stat = fs.statSync(dest);
    if (stat.size >= spec.minBytes) {
      console.log(`[fetch-models] Cached: ${spec.name} (${(stat.size / 1024 / 1024).toFixed(2)} MB)`);
      return;
    }
  }

  let lastErr = null;
  for (const url of spec.urls) {
    try {
      console.log(`[fetch-models] Downloading ${spec.name} from ${url} ...`);
      const res = await fetch(url, { redirect: 'follow' });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} ${res.statusText}`);
      }
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < spec.minBytes) {
        throw new Error(`Downloaded size ${buf.length} < expected min ${spec.minBytes}`);
      }
      const tmp = `${dest}.tmp`;
      fs.writeFileSync(tmp, buf);
      fs.renameSync(tmp, dest);
      console.log(
        `[fetch-models] Saved ${spec.name} (${(buf.length / 1024 / 1024).toFixed(2)} MB, sha256=${sha256File(dest).slice(0, 12)}...)`,
      );
      return;
    } catch (err) {
      lastErr = err;
      console.warn(`[fetch-models] Mirror failed (${url}): ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  throw new Error(
    `[fetch-models] Failed to download ${spec.name}: ${lastErr instanceof Error ? lastErr.message : String(lastErr)}`,
  );
}

function copyWasmAssets() {
  ensureDir(WASM_DIR);
  const copies = [
    {
      src: path.join(WEB_DIR, 'node_modules', 'zxing-wasm', 'dist', 'reader', 'zxing_reader.wasm'),
      dst: path.join(WASM_DIR, 'zxing_reader.wasm'),
    },
    {
      src: path.join(WEB_DIR, 'node_modules', 'onnxruntime-web', 'dist', 'ort-wasm-simd-threaded.wasm'),
      dst: path.join(WASM_DIR, 'ort-wasm-simd-threaded.wasm'),
    },
    {
      src: path.join(WEB_DIR, 'node_modules', 'onnxruntime-web', 'dist', 'ort-wasm-simd-threaded.mjs'),
      dst: path.join(WASM_DIR, 'ort-wasm-simd-threaded.mjs'),
    },
  ];

  for (const item of copies) {
    if (!fs.existsSync(item.src)) {
      throw new Error(`[fetch-models] Missing WASM dependency file: ${item.src}. Run pnpm install first.`);
    }
    fs.copyFileSync(item.src, item.dst);
    const stat = fs.statSync(item.dst);
    console.log(`[fetch-models] Copied WASM: ${path.basename(item.dst)} (${(stat.size / 1024 / 1024).toFixed(2)} MB)`);
  }
}

async function main() {
  ensureDir(MODELS_DIR);
  copyWasmAssets();

  const skipDownload = process.env.SKIP_OCR_MODEL_DOWNLOAD === '1';
  if (skipDownload) {
    console.log('[fetch-models] SKIP_OCR_MODEL_DOWNLOAD=1 set; skipping ONNX downloads.');
    return;
  }

  for (const spec of MODEL_SPECS) {
    await downloadWithFallback(spec);
  }
  console.log('[fetch-models] All OCR models and WASM assets are ready (same-origin static staging).');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
