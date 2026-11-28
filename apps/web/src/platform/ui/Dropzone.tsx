import { useRef, useState } from 'react';
import { UploadCloud } from 'lucide-react';

interface DropzoneProps {
  accept: string;
  multiple?: boolean;
  title: string;
  subtitle?: string;
  /** When true, page-level GlobalImageDropPaste handles drag-and-drop so drops never fire twice. */
  delegateDropToWindow?: boolean;
  onFiles: (files: File[]) => void;
}

export function Dropzone({
  accept,
  multiple = true,
  title,
  subtitle,
  delegateDropToWindow = false,
  onFiles,
}: DropzoneProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  const handleFiles = (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    onFiles(Array.from(fileList));
    if (inputRef.current) {
      inputRef.current.value = '';
    }
  };

  return (
    <div
      className={`dropzone${dragging ? ' dragging' : ''}`}
      role="button"
      tabIndex={0}
      onClick={() => inputRef.current?.click()}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          inputRef.current?.click();
        }
      }}
      onDragOver={(e) => {
        if (delegateDropToWindow) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => {
        if (delegateDropToWindow) return;
        setDragging(false);
      }}
      onDrop={(e) => {
        if (delegateDropToWindow) return;
        e.preventDefault();
        setDragging(false);
        handleFiles(e.dataTransfer.files);
      }}
    >
      <input
        ref={inputRef}
        type="file"
        accept={accept}
        multiple={multiple}
        style={{ display: 'none' }}
        onChange={(e) => handleFiles(e.target.files)}
      />
      <UploadCloud size={26} color="#1D4ED8" />
      <strong>{title}</strong>
      {subtitle && <div className="card-sub">{subtitle}</div>}
    </div>
  );
}
