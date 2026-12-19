import { useState, useRef, useEffect } from 'react';
import { Camera, FileText, Image as ImageIcon, Upload, X } from 'lucide-react';

interface ImageUploadProps {
  value?: string | File | null;
  onChange: (file: File | null) => void;
  onClear?: () => void;
  disabled?: boolean;
  className?: string;
  accept?: string;
}

const isAcceptedFile = (file: File, accept: string) => {
  const tokens = accept
    .split(',')
    .map((token) => token.trim().toLowerCase())
    .filter(Boolean);

  if (tokens.length === 0) return true;

  const fileType = file.type.toLowerCase();
  const fileName = file.name.toLowerCase();

  return tokens.some((token) => {
    if (token === '*/*') return true;
    if (token.endsWith('/*')) {
      return fileType.startsWith(token.slice(0, -1));
    }
    if (token.startsWith('.')) {
      return fileName.endsWith(token);
    }
    return fileType === token;
  });
};

export const ImageUpload = ({
  value,
  onChange,
  onClear,
  disabled = false,
  className = '',
  accept = 'image/*',
}: ImageUploadProps) => {
  const [isDragging, setIsDragging] = useState(false);
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);

  const isFileValue = value instanceof File;
  const isImageValue = isFileValue
    ? value.type.startsWith('image/')
    : typeof value === 'string'
      ? !value.toLowerCase().endsWith('.pdf')
      : false;

  useEffect(() => {
    if (value instanceof File && value.type.startsWith('image/')) {
      const url = URL.createObjectURL(value);
      setObjectUrl(url);
      return () => {
        URL.revokeObjectURL(url);
      };
    }
    setObjectUrl(null);
    return undefined;
  }, [value]);

  const handleDrag = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.type === 'dragenter' || e.type === 'dragover') {
      setIsDragging(true);
    } else if (e.type === 'dragleave') {
      setIsDragging(false);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);

    if (disabled) return;

    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      const file = e.dataTransfer.files[0];
      if (isAcceptedFile(file, accept)) {
        onChange(file);
      }
    }
  };

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files[0]) {
      onChange(e.target.files[0]);
    }
    // Permitir volver a seleccionar el mismo archivo tras eliminarlo
    e.target.value = '';
  };

  const openFilePicker = () => {
    if (!disabled) {
      fileInputRef.current?.click();
    }
  };

  const openCamera = () => {
    if (!disabled) {
      cameraInputRef.current?.click();
    }
  };

  const previewUrl = isFileValue ? objectUrl : value;
  const hasValue = Boolean(value);
  const allowsPdf = accept.toLowerCase().includes('pdf');

  return (
    <div className={`relative ${className}`}>
      {/* Selector de archivos / galería sin capture para no forzar la cámara */}
      <input
        type="file"
        accept={accept}
        className="sr-only"
        ref={fileInputRef}
        onChange={handleChange}
        disabled={disabled}
      />
      {/* Acceso directo a cámara cuando el usuario elige "Tomar foto" */}
      <input
        type="file"
        accept="image/*"
        capture="environment"
        className="sr-only"
        ref={cameraInputRef}
        onChange={handleChange}
        disabled={disabled}
      />

      {hasValue ? (
        <div className="relative group w-full h-full min-h-[160px] rounded-2xl overflow-hidden border border-gray-200/80 bg-gray-50 flex flex-col items-center justify-center">
          {isImageValue && previewUrl ? (
            <img
              src={previewUrl}
              alt="Vista previa del comprobante"
              className="w-full h-full max-h-64 object-cover"
            />
          ) : (
            <div className="flex flex-col items-center justify-center gap-2 px-4 py-8 text-center">
              <div className="w-12 h-12 rounded-full bg-white shadow-sm flex items-center justify-center">
                <FileText className="w-6 h-6 text-accent" />
              </div>
              <p className="text-[13px] font-medium text-ink break-all max-w-[260px]">
                {isFileValue ? value.name : 'Archivo adjunto'}
              </p>
              {isFileValue && (
                <p className="text-[11px] text-muted">
                  {(value.size / 1024).toFixed(0)} KB
                </p>
              )}
            </div>
          )}

          {!disabled && (
            <div className="absolute inset-x-0 bottom-0 p-2.5 bg-gradient-to-t from-black/70 via-black/40 to-transparent flex items-center justify-center gap-2 sm:inset-0 sm:bg-black/45 sm:bg-none sm:opacity-0 sm:group-hover:opacity-100 transition-opacity">
              <button
                type="button"
                onClick={openFilePicker}
                className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[40px] bg-white/90 hover:bg-white rounded-xl text-xs font-medium text-ink shadow-sm transition-colors"
                title="Cambiar archivo"
              >
                <Upload className="w-4 h-4" />
                <span>Cambiar</span>
              </button>
              <button
                type="button"
                onClick={openCamera}
                className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[40px] bg-white/90 hover:bg-white rounded-xl text-xs font-medium text-ink shadow-sm transition-colors"
                title="Tomar otra foto"
              >
                <Camera className="w-4 h-4" />
                <span>Foto</span>
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onChange(null);
                  if (onClear) onClear();
                }}
                className="inline-flex items-center justify-center p-2 min-h-[40px] min-w-[40px] bg-red-500/90 hover:bg-red-600 rounded-xl text-white shadow-sm transition-colors"
                title="Eliminar archivo"
                aria-label="Eliminar archivo"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}
        </div>
      ) : (
        <div
          className={`w-full h-full min-h-[160px] rounded-2xl border-2 border-dashed flex flex-col items-center justify-center p-4 transition-colors
            ${disabled ? 'opacity-50 cursor-not-allowed bg-gray-50 border-gray-200' : 'cursor-pointer'}
            ${isDragging ? 'border-accent bg-accent/5' : 'border-gray-300 hover:border-accent/50 hover:bg-gray-50'}
          `}
          onDragEnter={handleDrag}
          onDragLeave={handleDrag}
          onDragOver={handleDrag}
          onDrop={handleDrop}
          onClick={openFilePicker}
        >
          <div className="w-11 h-11 bg-white rounded-full shadow-sm flex items-center justify-center mb-2.5">
            <ImageIcon className="w-5 h-5 text-gray-400" />
          </div>
          <p className="text-[14px] font-medium text-ink text-center mb-1">
            {allowsPdf ? 'Sube un archivo o toma una foto' : 'Sube una imagen o toma una foto'}
          </p>
          <p className="text-[12px] text-muted text-center mb-3">
            {allowsPdf ? 'Imagen, captura o PDF' : 'Haz clic o arrastra aquí'}
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              disabled={disabled}
              onClick={(e) => {
                e.stopPropagation();
                openFilePicker();
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[44px] rounded-xl border border-gray-300 bg-white text-[13px] font-medium text-ink hover:bg-gray-50 transition-colors disabled:opacity-50"
            >
              <Upload className="w-4 h-4 text-accent" />
              <span>Seleccionar archivo</span>
            </button>
            <button
              type="button"
              disabled={disabled}
              onClick={(e) => {
                e.stopPropagation();
                openCamera();
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[44px] rounded-xl border border-gray-300 bg-white text-[13px] font-medium text-ink hover:bg-gray-50 transition-colors disabled:opacity-50"
            >
              <Camera className="w-4 h-4 text-accent" />
              <span>Tomar foto</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
