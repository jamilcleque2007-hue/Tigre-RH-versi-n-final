import { useState } from 'react';
import { ExternalLink, ImagePlus, X } from 'lucide-react';

async function resizeImage(file: File) {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 10 * 1024 * 1024) {
    throw new Error('Usa un archivo JPG, PNG o WebP de hasta 10 MB.');
  }
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const context = canvas.getContext('2d')!;
  context.fillStyle = 'white';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const image = canvas.toDataURL('image/jpeg', 0.85);
  if (image.length > 1400000) throw new Error('La imagen es demasiado grande. Reduce su resolución.');
  return image;
}

export function QuestionMaterial({ image, link }: { image?: string; link?: string }) {
  if (!image && !link) return null;
  return <div className="my-3 space-y-2">
    {image && <img src={image} alt="Imagen del caso" className="max-h-[32rem] max-w-full rounded-lg border border-slate-200 object-contain" />}
    {link && /^https?:\/\//i.test(link) && <a href={link} target="_blank" rel="noopener noreferrer"
      className="inline-flex items-center gap-1.5 text-sm font-semibold text-indigo-700 underline underline-offset-2">
      <ExternalLink size={15} />Abrir enlace del caso
    </a>}
  </div>;
}

export function ImageField({ value, label, onChange, onBusy }: {
  value?: string; label: string; onChange: (image: string) => void;
  onBusy: (busy: boolean) => void;
}) {
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const load = async (field: HTMLInputElement) => {
    const file = field.files?.[0];
    if (!file) return;
    field.value = '';
    field.setCustomValidity('Espera mientras se prepara la imagen.');
    setLoading(true);
    onBusy(true);
    setError('');
    try {
      onChange(await resizeImage(file));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'No se pudo leer la imagen.');
    } finally {
      field.setCustomValidity('');
      onBusy(false);
      setLoading(false);
    }
  };
  return <div className="space-y-2">
    <div className="flex flex-wrap items-center gap-2">
      <label className="relative inline-flex cursor-pointer items-center gap-2 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs font-semibold text-indigo-800 focus-within:ring-2 focus-within:ring-indigo-400">
        <ImagePlus size={15} />{loading ? 'Preparando imagen…' : value ? 'Cambiar imagen' : label}
        <input type="file" className="absolute inset-0 w-full cursor-pointer opacity-0" aria-label={label}
          accept="image/jpeg,image/png,image/webp"
          onChange={event => { if (!loading) void load(event.currentTarget); }} />
      </label>
      {value && <button type="button" disabled={loading} className="inline-flex items-center gap-1 text-xs font-medium text-rose-700"
        onClick={() => { setError(''); onChange(''); }}><X size={14} />Quitar imagen</button>}
      <span className="text-xs text-slate-500">JPG, PNG o WebP · hasta 10 MB</span>
    </div>
    {value && <img src={value} alt={label} className="max-h-64 max-w-full rounded-lg border border-slate-200 object-contain" />}
    {error && <p role="alert" className="text-xs text-rose-700">{error}</p>}
  </div>;
}
