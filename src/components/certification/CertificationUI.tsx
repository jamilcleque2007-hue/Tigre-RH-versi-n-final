import { useEffect, useId, useRef } from 'react';
import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { X } from 'lucide-react';
import type { PersonOption } from './certificationApi';

export const input = 'w-full min-w-0 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800 focus:border-violet-500 focus:outline-none focus:ring-2 focus:ring-violet-100';
export const card = 'glass-card rounded-2xl border border-slate-200 bg-white p-4 sm:p-5';
const button = 'inline-flex min-h-9 items-center justify-center gap-2 rounded-xl border px-3 py-2 text-xs font-semibold leading-snug transition disabled:cursor-not-allowed disabled:opacity-45';
const primaryButton = 'border-transparent bg-gradient-to-r from-violet-700 to-indigo-600 text-white hover:from-violet-800 hover:to-indigo-700';
const secondaryButton = 'border-slate-200 bg-white text-slate-700 enabled:hover:border-violet-400 enabled:hover:text-violet-700';

export function Action({ primary = false, className = '', type = 'button', ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { primary?: boolean }) {
  return <button type={type} className={`${button} ${primary ? primaryButton : secondaryButton} ${className}`} {...props} />;
}
export function Field({ label, children, className = '' }: { label: string; children: ReactNode; className?: string }) {
  return <label className={`block min-w-0 space-y-1 ${className}`}>
    <span className="block text-xs font-medium text-slate-600">{label}</span>
    {children}
  </label>;
}
export function Badge({ children, color = 'slate' }: { children: ReactNode; color?: 'slate' | 'violet' | 'emerald' | 'amber' | 'rose' }) {
  const colors = { slate: 'bg-slate-100 text-slate-700', violet: 'bg-violet-100 text-violet-800', emerald: 'bg-emerald-50 text-emerald-800', amber: 'bg-amber-50 text-amber-900', rose: 'bg-rose-50 text-rose-800' };
  return <span className={`inline-block rounded-full px-2.5 py-1 text-xs font-semibold leading-snug ${colors[color]}`}>{children}</span>;
}
export function Empty({ children = 'No hay registros con los filtros seleccionados.' }: { children?: ReactNode }) {
  return <p className="rounded-xl bg-slate-50 p-5 text-center text-sm text-slate-600">{children}</p>;
}
export function Notice({ message, error = false }: { message: string; error?: boolean }) {
  if (!message) return null;
  return <p role={error ? 'alert' : 'status'} className={`rounded-xl border p-3 text-sm ${error ? 'border-rose-200 bg-rose-50 text-rose-900' : 'border-violet-100 bg-violet-50 text-violet-900'}`}>{message}</p>;
}
export function Multiselect({ label, options, values, onChange, group }: { group?: string; label: string; options: PersonOption[]; values: string[]; onChange: (values: string[]) => void }) {
  return <div className="min-w-0 space-y-1">
    <p className="text-xs font-medium text-slate-600">{label}</p>
    <details className="relative" name={group}
      onKeyDown={group ? event => {
        if (event.key === 'Escape') {
          event.currentTarget.open = false;
          event.currentTarget.querySelector('summary')?.focus();
        }
      } : undefined}>
      <summary aria-label={group ? label : undefined} className={`${input} cursor-pointer font-medium`}>{values.length === 0 ? 'Todos' : values.length === 1 ? options.find((x) => x.id === values[0])?.name ?? '1 seleccionado' : `${values.length} seleccionados`}</summary>
      <div className="absolute z-20 mt-1 max-h-64 min-w-full max-w-[min(92vw,26rem)] overflow-auto rounded-xl border border-slate-200 bg-white p-2 shadow-lg">
        <label className="flex items-center gap-2 rounded-md p-2 text-sm hover:bg-slate-50">
          <input type="checkbox" checked={values.length === 0} onChange={() => onChange([])} className="accent-violet-700" /> Todos
        </label>
        {options.map((option) => <label key={option.id} className="flex items-center gap-2 rounded-md p-2 text-sm hover:bg-slate-50">
          <input type="checkbox" checked={values.includes(option.id)} onChange={() => onChange(values.includes(option.id) ? values.filter((v) => v !== option.id) : [...values, option.id])} className="accent-violet-700" />
          {option.name}
        </label>)}
      </div>
    </details>
  </div>;
}
export function Modal({ title, children, onClose, wide = false, error = '' }: { title: string; children: ReactNode; onClose: () => void; wide?: boolean; error?: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const label = useId();
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} aria-labelledby={label} onClose={onClose}
    className={`m-auto max-h-[92dvh] w-[min(94vw,48rem)] overflow-auto rounded-2xl bg-white p-0 text-slate-800 shadow-2xl backdrop:bg-slate-950/55 ${wide ? 'sm:w-[min(94vw,66rem)]' : ''}`}>
    <header className="sticky top-0 z-10 flex items-start justify-between gap-3 border-b border-slate-100 bg-white px-4 py-3 sm:px-5">
      <h2 id={label} className="text-lg font-bold text-slate-900">{title}</h2>
      <button type="button" onClick={onClose} aria-label="Cerrar" className="rounded-lg p-1 hover:bg-slate-100"><X className="h-5 w-5" /></button>
    </header>
    <div className="space-y-4 p-4 sm:p-5">{children}<Notice message={error} error /></div>
  </dialog>;
}
export const formatDay = (date?: string | null) => date?.slice(0, 10).split('-').reverse().join('/') || '—';
export const formatTime = (date?: string | null) => date && Number.isFinite(Date.parse(date))
  ? new Intl.DateTimeFormat('es-PE', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Lima' }).format(new Date(date))
  : '—';
export const localDate = (date?: string) => date && Number.isFinite(Date.parse(date))
  ? new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Lima' }).format(new Date(date))
  : '';
