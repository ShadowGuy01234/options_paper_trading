import type { ReactNode } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { clsx } from 'clsx';
import { X } from 'lucide-react';

interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'ghost' | 'bull' | 'bear';
  size?: 'sm' | 'md';
}

export function Button({
  variant = 'secondary',
  size = 'md',
  className,
  children,
  ...rest
}: ButtonProps) {
  const styles = {
    primary: 'bg-cobalt text-white hover:bg-cobalt/90 border border-cobalt',
    secondary: 'bg-elevated text-ink-primary hover:bg-[#222833] border border-hairline',
    ghost: 'bg-transparent text-ink-secondary hover:text-ink-primary hover:bg-elevated border border-transparent',
    bull: 'bg-bull text-white hover:bg-bull/90 border border-bull',
    bear: 'bg-bear text-white hover:bg-bear/90 border border-bear'
  }[variant];

  const sz = size === 'sm' ? 'h-8 px-2.5 text-xs' : 'min-h-[40px] px-3.5 text-sm';

  return (
    <button
      className={clsx(
        'inline-flex items-center justify-center gap-1.5 rounded-md font-medium transition-colors duration-150 disabled:opacity-45 disabled:cursor-not-allowed',
        styles,
        sz,
        className
      )}
      {...rest}
    >
      {children}
    </button>
  );
}

export function Badge({
  tone = 'neutral',
  children,
  className
}: {
  tone?: 'neutral' | 'bull' | 'bear' | 'amber' | 'cobalt';
  children: ReactNode;
  className?: string;
}) {
  const cls = {
    neutral: 'bg-elevated text-ink-secondary border-hairline',
    bull: 'bg-bull/15 text-bull-text border-bull/30',
    bear: 'bg-bear/15 text-bear-text border-bear/30',
    amber: 'bg-amber/15 text-amber-text border-amber/30',
    cobalt: 'bg-cobalt/15 text-cobalt border-cobalt/30'
  }[tone];

  return (
    <span
      className={clsx(
        'inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium border tabular-nums',
        cls,
        className
      )}
    >
      {children}
    </span>
  );
}

export function Drawer({
  open,
  onClose,
  title,
  widthClass = 'w-[400px]',
  children
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  widthClass?: string;
  children: ReactNode;
}) {
  return (
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-50 flex justify-end">
          <motion.div
            className="fixed inset-0 bg-black/55"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15 }}
            onClick={onClose}
          />
          <motion.aside
            className={clsx(
              'relative z-10 h-full max-w-full bg-surface border-l border-hairline flex flex-col',
              widthClass
            )}
            initial={{ x: '100%' }}
            animate={{ x: 0 }}
            exit={{ x: '100%' }}
            transition={{ duration: 0.15, ease: 'easeOut' }}
          >
            <header className="h-12 px-4 flex items-center justify-between border-b border-hairline shrink-0">
              <h2 className="text-sm font-semibold text-ink-primary">{title}</h2>
              <button
                onClick={onClose}
                className="p-1.5 rounded text-ink-secondary hover:text-ink-primary hover:bg-elevated"
                aria-label="Close panel"
              >
                <X className="w-4 h-4" />
              </button>
            </header>
            <div className="flex-1 overflow-y-auto p-4">{children}</div>
          </motion.aside>
        </div>
      )}
    </AnimatePresence>
  );
}

export function Modal({
  open,
  onClose,
  title,
  maxWidth = 'max-w-xl',
  children
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  maxWidth?: string;
  children: ReactNode;
}) {
  return (
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <motion.div
            className="fixed inset-0 bg-black/65"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15 }}
            onClick={onClose}
          />
          <motion.div
            className={clsx(
              'relative z-10 w-full bg-surface border border-hairline rounded-lg overflow-hidden',
              maxWidth
            )}
            initial={{ opacity: 0, scale: 0.98 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.98 }}
            transition={{ duration: 0.15 }}
          >
            <header className="h-12 px-5 flex items-center justify-between border-b border-hairline">
              <h2 className="text-sm font-semibold text-ink-primary">{title}</h2>
              <button
                onClick={onClose}
                className="p-1.5 rounded text-ink-secondary hover:text-ink-primary hover:bg-elevated"
                aria-label="Close modal"
              >
                <X className="w-4 h-4" />
              </button>
            </header>
            <div className="p-5 max-h-[80vh] overflow-y-auto">{children}</div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}

export function formatInr(value: number): string {
  const sign = value < 0 ? '-' : '';
  const abs = Math.abs(value);
  return `${sign}₹${abs.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })}`;
}
