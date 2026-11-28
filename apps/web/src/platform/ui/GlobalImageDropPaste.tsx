import { useEffect, useRef, useState } from 'react';
import { UploadCloud } from 'lucide-react';
import {
  extractImagesFromClipboardData,
  extractImagesFromDropData,
} from './imageIntake';

interface GlobalImageDropPasteProps {
  disabled?: boolean;
  title?: string;
  subtitle?: string;
  onImages: (files: File[], source: 'paste' | 'drop') => void;
  onEmptyDrop?: () => void;
}

/**
 * Enables whole-page drag-and-drop (files & folders from WeChat/QQ/Explorer)
 * and global Ctrl+V clipboard image pasting without interfering with text inputs.
 */
export function GlobalImageDropPaste({
  disabled = false,
  title = '松开鼠标，批量导入图片',
  subtitle = '支持从微信、QQ、桌面多选拖入图片，或直接拖入整个文件夹',
  onImages,
  onEmptyDrop,
}: GlobalImageDropPasteProps) {
  const [dragging, setDragging] = useState(false);
  const dragDepthRef = useRef(0);
  const onImagesRef = useRef(onImages);
  const onEmptyDropRef = useRef(onEmptyDrop);
  onImagesRef.current = onImages;
  onEmptyDropRef.current = onEmptyDrop;

  useEffect(() => {
    if (disabled) {
      setDragging(false);
      dragDepthRef.current = 0;
      return;
    }

    const hasFileDrag = (e: DragEvent) => {
      const types = e.dataTransfer?.types;
      if (!types) return false;
      return (
        types.includes('Files') ||
        types.includes('text/html') ||
        types.includes('text/uri-list')
      );
    };

    const handleDragEnter = (e: DragEvent) => {
      if (!hasFileDrag(e)) return;
      e.preventDefault();
      dragDepthRef.current += 1;
      setDragging(true);
    };

    const handleDragOver = (e: DragEvent) => {
      if (!hasFileDrag(e)) return;
      e.preventDefault();
      if (e.dataTransfer) {
        e.dataTransfer.dropEffect = 'copy';
      }
    };

    const handleDragLeave = (e: DragEvent) => {
      if (!hasFileDrag(e)) return;
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) {
        setDragging(false);
      }
    };

    const handleDrop = async (e: DragEvent) => {
      if (!hasFileDrag(e)) return;
      e.preventDefault();
      dragDepthRef.current = 0;
      setDragging(false);

      const files = await extractImagesFromDropData(e.dataTransfer);
      if (files.length > 0) {
        onImagesRef.current(files, 'drop');
      } else {
        onEmptyDropRef.current?.();
      }
    };

    const handlePaste = (e: ClipboardEvent) => {
      const files = extractImagesFromClipboardData(e.clipboardData);
      if (files.length === 0) return;
      // Only intercept paste when clipboard actually contains image data; text paste in inputs stays untouched
      e.preventDefault();
      onImagesRef.current(files, 'paste');
    };

    window.addEventListener('dragenter', handleDragEnter);
    window.addEventListener('dragover', handleDragOver);
    window.addEventListener('dragleave', handleDragLeave);
    window.addEventListener('drop', handleDrop);
    window.addEventListener('paste', handlePaste);

    return () => {
      window.removeEventListener('dragenter', handleDragEnter);
      window.removeEventListener('dragover', handleDragOver);
      window.removeEventListener('dragleave', handleDragLeave);
      window.removeEventListener('drop', handleDrop);
      window.removeEventListener('paste', handlePaste);
    };
  }, [disabled]);

  if (!dragging) return null;

  return (
    <div className="global-drop-overlay" aria-live="polite">
      <div className="global-drop-card">
        <UploadCloud size={44} color="#1D4ED8" />
        <div className="global-drop-title">{title}</div>
        <div className="global-drop-sub">{subtitle}</div>
      </div>
    </div>
  );
}
