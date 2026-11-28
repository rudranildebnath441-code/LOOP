import React, { useEffect } from 'react';
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import { AlertCircle, CheckCircle2, Clock, Loader2, RefreshCw, X } from 'lucide-react';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function LoopWordmark({ onClick }: { onClick?: () => void }) {
  const inner = (
    <span className="inline-flex items-center gap-2.5 whitespace-nowrap shrink-0">
      <svg
        width="24"
        height="24"
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
        className="shrink-0"
      >
        <defs>
          <linearGradient id="loopMarkGrad" x1="2" y1="4" x2="22" y2="20" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#399FE2" />
            <stop offset="100%" stopColor="#70BDF0" />
          </linearGradient>
        </defs>
        <path
          d="M7.5 16.5C5.01472 16.5 3 14.4853 3 12C3 9.51472 5.01472 7.5 7.5 7.5C10.5 7.5 13.5 16.5 16.5 16.5C18.9853 16.5 21 14.4853 21 12C21 9.51472 18.9853 7.5 16.5 7.5C13.5 7.5 10.5 16.5 7.5 16.5Z"
          stroke="url(#loopMarkGrad)"
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      <span className="font-display text-lg font-bold tracking-tight text-[#173C58]">
        LOOP
      </span>
    </span>
  );

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        className="inline-flex items-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#399FE2] rounded-lg"
      >
        {inner}
      </button>
    );
  }
  return inner;
}

export function GlassSurface({
  children,
  className,
  variant = 'default',
}: {
  children: React.ReactNode;
  className?: string;
  variant?: 'default' | 'elevated' | 'icy';
}) {
  const variantClass =
    variant === 'elevated'
      ? 'glass-surface-elevated'
      : variant === 'icy'
        ? 'glass-icy'
        : 'glass-surface';

  return (
    <div className={cn('rounded-2xl', variantClass, className)}>
      {children}
    </div>
  );
}

interface GlassButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  size?: 'sm' | 'md' | 'lg';
  loading?: boolean;
}

export function GlassButton({
  children,
  className,
  variant = 'primary',
  size = 'md',
  loading = false,
  disabled,
  type = 'button',
  ...rest
}: GlassButtonProps) {
  const sizeClass =
    size === 'sm'
      ? 'px-3.5 py-2 text-xs min-h-[36px]'
      : size === 'lg'
        ? 'px-6 py-3 text-sm min-h-[44px]'
        : 'px-4.5 py-2.5 text-sm min-h-[40px]';

  const variantClass =
    variant === 'primary'
      ? 'bg-gradient-to-b from-[#49ACEB] to-[#399FE2] text-white border border-[#399FE2]/60 shadow-[0_10px_24px_-10px_rgba(57,159,226,0.65),inset_0_1px_0_rgba(255,255,255,0.45)] hover:from-[#56B4EE] hover:to-[#2D93D8] active:translate-y-[0.5px]'
      : variant === 'secondary'
        ? 'bg-white/80 text-[#173C58] border border-[#399FE2]/20 shadow-[0_8px_20px_-14px_rgba(23,60,88,0.22),inset_0_1px_0_rgba(255,255,255,0.95)] hover:bg-[#EDF8FF]/85 hover:border-[#399FE2]/35'
        : variant === 'danger'
          ? 'bg-red-50/90 text-red-700 border border-red-200 hover:bg-red-100/80'
          : 'bg-transparent text-[#173C58] border border-transparent hover:bg-[#EDF8FF]/70';

  return (
    <button
      type={type}
      disabled={disabled || loading}
      className={cn(
        'inline-flex items-center justify-center gap-2 rounded-xl font-medium whitespace-nowrap shrink-0 loop-transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#399FE2] focus-visible:ring-offset-2 disabled:opacity-55 disabled:cursor-not-allowed',
        sizeClass,
        variantClass,
        className
      )}
      {...rest}
    >
      {loading && <Loader2 className="h-4 w-4 animate-spin shrink-0" />}
      {children}
    </button>
  );
}

export function GlassInput({
  label,
  hint,
  error,
  className,
  ...props
}: React.InputHTMLAttributes<HTMLInputElement> & {
  label?: string;
  hint?: string;
  error?: string;
}) {
  return (
    <label className="block space-y-1.5">
      {label && <span className="block text-sm font-medium text-[#173C58]">{label}</span>}
      <input
        className={cn(
          'w-full rounded-xl bg-white/85 px-3.5 py-2.5 text-sm text-[#173C58] placeholder:text-[#6F899D]/75 border border-[#399FE2]/20 shadow-[inset_0_1px_2px_rgba(23,60,88,0.04)] loop-transition focus:outline-none focus:border-[#399FE2] focus:ring-3 focus:ring-[#70BDF0]/25',
          error && 'border-red-400 focus:border-red-500 focus:ring-red-200',
          className
        )}
        {...props}
      />
      {hint && !error && <span className="block text-xs text-[#6F899D]">{hint}</span>}
      {error && <span className="block text-xs text-red-600">{error}</span>}
    </label>
  );
}

export function GlassTextarea({
  label,
  hint,
  className,
  ...props
}: React.TextareaHTMLAttributes<HTMLTextAreaElement> & {
  label?: string;
  hint?: string;
}) {
  return (
    <label className="block space-y-1.5">
      {label && <span className="block text-sm font-medium text-[#173C58]">{label}</span>}
      <textarea
        className={cn(
          'w-full rounded-xl bg-white/85 px-3.5 py-2.5 text-sm text-[#173C58] placeholder:text-[#6F899D]/75 border border-[#399FE2]/20 shadow-[inset_0_1px_2px_rgba(23,60,88,0.04)] loop-transition focus:outline-none focus:border-[#399FE2] focus:ring-3 focus:ring-[#70BDF0]/25',
          className
        )}
        {...props}
      />
      {hint && <span className="block text-xs text-[#6F899D]">{hint}</span>}
    </label>
  );
}

export function GlassModal({
  open,
  onClose,
  title,
  description,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children: React.ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#173C58]/20 backdrop-blur-md"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <div
        className="w-full max-w-lg rounded-2xl glass-surface-elevated p-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4 pb-4 border-b border-[#399FE2]/12">
          <div>
            <h3 className="font-display text-lg font-semibold text-[#173C58]">{title}</h3>
            {description && <p className="mt-1 text-sm text-[#6F899D]">{description}</p>}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="p-1.5 rounded-lg text-[#6F899D] hover:text-[#173C58] hover:bg-[#EDF8FF] loop-transition"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="pt-4">{children}</div>
      </div>
    </div>
  );
}

export function StatusLabel({
  status,
  label,
}: {
  status: string;
  label?: string;
}) {
  const normalized = status.toLowerCase();
  const display = label || status.replace(/_/g, ' ');

  if (normalized === 'completed' || normalized === 'ready' || normalized === 'rendered' || normalized === 'active' || normalized === 'connected') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 capitalize whitespace-nowrap">
        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
        <span>{display}</span>
      </span>
    );
  }

  if (normalized === 'processing' || normalized === 'analyzing' || normalized === 'rendering' || normalized === 'ingesting') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#399FE2] capitalize whitespace-nowrap">
        <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
        <span>{display}</span>
      </span>
    );
  }

  if (normalized === 'retrying') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700 capitalize whitespace-nowrap">
        <RefreshCw className="h-3.5 w-3.5 shrink-0" />
        <span>{display}</span>
      </span>
    );
  }

  if (normalized === 'failed' || normalized === 'error') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-red-700 capitalize whitespace-nowrap">
        <AlertCircle className="h-3.5 w-3.5 shrink-0" />
        <span>{display}</span>
      </span>
    );
  }

  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#6F899D] capitalize whitespace-nowrap">
      <Clock className="h-3.5 w-3.5 shrink-0" />
      <span>{display}</span>
    </span>
  );
}
