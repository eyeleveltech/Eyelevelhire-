// The small component vocabulary every screen uses, so the same thing always looks and behaves the same.
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';
import { AlertCircle, AlertTriangle, Check, CheckCircle2, Copy, Info, Loader2, X } from 'lucide-react';
import { ApiError, errorMessage } from '../api/client.ts';
import type { Recommendation, Stage } from '../api/types.ts';
import { REC_LABEL, STAGE_HINT, STAGE_LABEL, STAGE_TONE } from '../lib/labels.ts';

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');
export { cx };

// ---------------------------------------------------------------- buttons
type BtnVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'danger-solid' | 'lime';
export function Button({
  variant = 'secondary',
  size,
  loading,
  icon,
  className,
  children,
  disabled,
  type = 'button',
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: BtnVariant; size?: 'sm' | 'lg'; loading?: boolean; icon?: ReactNode }) {
  return (
    <button
      type={type}
      className={cx('btn', `btn-${variant}`, size && `btn-${size}`, className)}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...rest}
    >
      {loading ? <Loader2 className="spin" aria-hidden /> : icon}
      {children}
    </button>
  );
}

export function IconButton({ label, children, className, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button type="button" className={cx('icon-btn', className)} aria-label={label} title={label} {...rest}>
      {children}
    </button>
  );
}

// ---------------------------------------------------------------- form fields
export function Field({
  label,
  hint,
  error,
  optional,
  children,
  className,
  htmlFor,
}: {
  label: ReactNode;
  hint?: ReactNode;
  error?: string;
  optional?: boolean;
  children: ReactNode;
  className?: string;
  htmlFor?: string;
}) {
  return (
    <div className={cx('field', className)}>
      <label className="label" htmlFor={htmlFor}>
        {label}
        {optional && <span className="opt"> (optional)</span>}
      </label>
      {children}
      {error ? (
        <span className="err-text" role="alert">
          <AlertCircle size={14} aria-hidden style={{ marginTop: 2, flex: 'none' }} />
          {error}
        </span>
      ) : hint ? (
        <span className="hint">{hint}</span>
      ) : null}
    </div>
  );
}

/** A labelled input wired up with a generated id. */
export function TextField({
  label,
  hint,
  error,
  optional,
  className,
  affix,
  prefix,
  ...input
}: InputHTMLAttributes<HTMLInputElement> & { label: ReactNode; hint?: ReactNode; error?: string; optional?: boolean; affix?: ReactNode; prefix?: ReactNode }) {
  const id = useId();
  const el = <input id={id} className="input" aria-invalid={error ? true : undefined} {...input} />;
  return (
    <Field label={label} hint={hint} error={error} optional={optional} className={className} htmlFor={id}>
      {affix || prefix ? (
        <div className={cx('input-affix', prefix && 'pre')}>
          {prefix && <span className="affix">{prefix}</span>}
          {el}
          {affix && <span className="affix">{affix}</span>}
        </div>
      ) : (
        el
      )}
    </Field>
  );
}

export function TextArea({
  label,
  hint,
  error,
  optional,
  className,
  mono,
  ...ta
}: TextareaHTMLAttributes<HTMLTextAreaElement> & { label: ReactNode; hint?: ReactNode; error?: string; optional?: boolean; mono?: boolean }) {
  const id = useId();
  return (
    <Field label={label} hint={hint} error={error} optional={optional} className={className} htmlFor={id}>
      <textarea id={id} className={cx('textarea', mono && 'mono')} aria-invalid={error ? true : undefined} {...ta} />
    </Field>
  );
}

export function SelectField({
  label,
  hint,
  error,
  optional,
  className,
  children,
  ...sel
}: SelectHTMLAttributes<HTMLSelectElement> & { label: ReactNode; hint?: ReactNode; error?: string; optional?: boolean }) {
  const id = useId();
  return (
    <Field label={label} hint={hint} error={error} optional={optional} className={className} htmlFor={id}>
      <select id={id} className="select" aria-invalid={error ? true : undefined} {...sel}>
        {children}
      </select>
    </Field>
  );
}

export function Switch({
  checked,
  onChange,
  label,
  disabled,
  large,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  disabled?: boolean;
  large?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className={cx('switch', large && 'lg')}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    />
  );
}

/** A setting with a title, an explanation and an on/off switch on the right. */
export function SwitchRow({
  title,
  hint,
  checked,
  onChange,
  disabled,
}: {
  title: string;
  hint?: ReactNode;
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <div className="switch-row">
      <div className="txt">
        <b>{title}</b>
        {hint && <span className="hint">{hint}</span>}
      </div>
      <Switch checked={checked} onChange={onChange} label={title} disabled={disabled} />
    </div>
  );
}

// ---------------------------------------------------------------- badges
export function StageBadge({ stage }: { stage: Stage }) {
  return (
    <span className={cx('badge', `tone-${STAGE_TONE[stage]}`)} title={STAGE_HINT[stage]}>
      {STAGE_LABEL[stage] ?? stage}
    </span>
  );
}

export function Badge({ tone = 'neutral', children, title }: { tone?: string; children: ReactNode; title?: string }) {
  return (
    <span className={cx('badge', `tone-${tone}`)} title={title}>
      {children}
    </span>
  );
}

export function Score({ score, recommendation, compact }: { score: number | null | undefined; recommendation: Recommendation | null | undefined; compact?: boolean }) {
  const rec = recommendation ?? null;
  if (score == null && !rec) return <span className="muted small">Not scored</span>;
  return (
    <span className={cx('score', rec ?? 'none')} title={rec ? `AI says: ${REC_LABEL[rec]}` : undefined}>
      <span className="n">{score ?? '–'}</span>
      {!compact && rec && <span className="r">{REC_LABEL[rec]}</span>}
    </span>
  );
}

// ---------------------------------------------------------------- surfaces
export function Panel({
  title,
  desc,
  actions,
  children,
  flush,
  className,
  id,
}: {
  title?: ReactNode;
  desc?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  flush?: boolean;
  className?: string;
  id?: string;
}) {
  return (
    <section className={cx('panel', className)} id={id} aria-label={typeof title === 'string' ? title : undefined}>
      {(title || actions) && (
        <div className="panel-head">
          <div>
            {title && <h2>{title}</h2>}
            {desc && <div className="desc">{desc}</div>}
          </div>
          {actions && <div className="btn-group">{actions}</div>}
        </div>
      )}
      <div className={cx('panel-body', flush && 'flush')}>{children}</div>
    </section>
  );
}

/** What the top bar shows: the page's name, and a short line beside it. */
export type PageTitle = { title: string; sub?: ReactNode };
export const PageTitleContext = createContext<(h: PageTitle | null) => void>(() => {});

/** Name the current screen in the top bar (and the browser tab) for as long as it is shown. */
export function usePageTitle(title: string, sub?: ReactNode, tab?: string) {
  const set = useContext(PageTitleContext);
  useEffect(() => {
    set({ title, sub });
    return () => set(null);
  }, [set, title, sub]);
  useEffect(() => {
    document.title = `${tab ?? title} · EyeLevel Hire`;
  }, [title, tab]);
}

/** A page's header. As in Flowzen, the title and subtitle sit in the top bar; the page keeps only its actions. */
export function PageHead({ title, sub, actions }: { title: string; sub?: string; actions?: ReactNode }) {
  usePageTitle(title, sub);
  if (!actions) return null;
  return (
    <div className="page-head actions-only">
      <div className="actions">{actions}</div>
    </div>
  );
}

export function Empty({ icon, title, children, action }: { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      {icon && <div className="icon">{icon}</div>}
      <h3>{title}</h3>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}

export function Alert({ tone = 'info', title, children }: { tone?: 'info' | 'warn' | 'error' | 'ok'; title?: ReactNode; children?: ReactNode }) {
  const Icon = tone === 'error' ? AlertCircle : tone === 'warn' ? AlertTriangle : tone === 'ok' ? CheckCircle2 : Info;
  return (
    <div className={`alert alert-${tone}`} role={tone === 'error' ? 'alert' : 'status'}>
      <Icon aria-hidden />
      <div className="grow">
        {title && <b>{title}</b>}
        {children && <div>{children}</div>}
      </div>
    </div>
  );
}

/** An API error, with the per-field issues listed when there are any. */
export function ErrorNote({ error, title }: { error: unknown; title?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  // a long form (often in a scrolled dialog) must not fail silently: bring the message into view
  useEffect(() => {
    if (error) ref.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [error]);
  if (!error) return null;
  const issues = error instanceof ApiError ? error.issues : [];
  return (
    <div ref={ref} style={{ scrollMarginTop: 12 }}>
    <Alert tone="error" title={title}>
      {errorMessage(error)}
      {issues.length > 0 && (
        <ul>
          {issues.map((i) => (
            <li key={i.path + i.message}>
              {i.path ? <code>{i.path}</code> : null} {i.message}
            </li>
          ))}
        </ul>
      )}
    </Alert>
    </div>
  );
}

export function Skeleton({ w = '100%', h = 14, style }: { w?: number | string; h?: number; style?: CSSProperties }) {
  return <span className="skel" style={{ width: w, height: h, ...style }} aria-hidden />;
}

export function SkeletonRows({ rows = 6, cols = 5 }: { rows?: number; cols?: number }) {
  return (
    <div aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }, (_, r) => (
        <div key={r} style={{ display: 'grid', gridTemplateColumns: `2fr repeat(${cols - 1}, 1fr)`, gap: 16, padding: '14px 16px', borderTop: r ? '1px solid var(--line)' : 0 }}>
          {Array.from({ length: cols }, (_, c) => (
            <Skeleton key={c} w={c === 0 ? '70%' : '55%'} />
          ))}
        </div>
      ))}
    </div>
  );
}

export function SkeletonBlock({ lines = 4 }: { lines?: number }) {
  return (
    <div className="stack sm" aria-busy="true" aria-label="Loading">
      {Array.from({ length: lines }, (_, i) => (
        <Skeleton key={i} w={`${90 - ((i * 17) % 40)}%`} />
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- dialog
export function Modal({
  open,
  onClose,
  title,
  children,
  footer,
  wide,
  xl,
  flush,
  headActions,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
  /** Nearly the whole screen: for previewing a document. */
  xl?: boolean;
  /** No padding around the body, for a frame that fills it. */
  flush?: boolean;
  /** Buttons beside the close button. */
  headActions?: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      className={cx('modal', wide && 'wide', xl && 'xl')}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === ref.current) onClose(); // click on the backdrop
      }}
    >
      {open && (
        <>
          <div className="modal-head">
            <h2 id={titleId}>{title}</h2>
            <div className="btn-group">
              {headActions}
              <IconButton label="Close" onClick={onClose}>
                <X />
              </IconButton>
            </div>
          </div>
          <div className={cx('modal-body', flush && 'flush')}>{children}</div>
          {footer && <div className="modal-foot">{footer}</div>}
        </>
      )}
    </dialog>
  );
}

export function Confirm({
  open,
  title,
  children,
  confirmLabel,
  danger,
  busy,
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  children: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant={danger ? 'danger-solid' : 'primary'} loading={busy} onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      {children}
    </Modal>
  );
}

// ---------------------------------------------------------------- toasts
type Toast = { id: number; text: string; tone: 'ok' | 'error' };
const ToastCtx = createContext<(text: string, tone?: 'ok' | 'error') => void>(() => {});
export const useToast = () => useContext(ToastCtx);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const seq = useRef(0);
  const dismiss = useCallback((id: number) => setToasts((t) => t.filter((x) => x.id !== id)), []);
  const push = useCallback(
    (text: string, tone: 'ok' | 'error' = 'ok') => {
      const id = ++seq.current;
      setToasts((t) => [...t.slice(-3), { id, text, tone }]);
      window.setTimeout(() => dismiss(id), tone === 'error' ? 8000 : 4500);
    },
    [dismiss],
  );
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={cx('toast', t.tone === 'error' && 'error')}>
            {t.tone === 'error' ? <AlertCircle aria-hidden /> : <CheckCircle2 aria-hidden />}
            <span>{t.text}</span>
            <button className="x" aria-label="Dismiss" onClick={() => dismiss(t.id)}>
              <X size={16} />
            </button>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

// ---------------------------------------------------------------- copy
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // older browsers or an insecure origin: fall back to a hidden textarea
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }
}

export function CopyButton({ text, label = 'Copy', size = 'sm' }: { text: string; label?: string; size?: 'sm' | 'lg' }) {
  const [done, setDone] = useState(false);
  return (
    <Button
      size={size === 'sm' ? 'sm' : undefined}
      icon={done ? <Check /> : <Copy />}
      onClick={async () => {
        if (await copyText(text)) {
          setDone(true);
          window.setTimeout(() => setDone(false), 1800);
        }
      }}
    >
      {done ? 'Copied' : label}
    </Button>
  );
}

export function CopyField({ value, label }: { value: string; label: string }) {
  const id = useId();
  return (
    <div className="field">
      <label className="label" htmlFor={id}>
        {label}
      </label>
      <div className="copy-field">
        <input id={id} className="input" readOnly value={value} onFocus={(e) => e.currentTarget.select()} />
        <CopyButton text={value} />
      </div>
    </div>
  );
}

/** "Saved" tick that appears after a save and fades. */
export function SavedNote({ at }: { at: number | null }) {
  const [show, setShow] = useState(false);
  useEffect(() => {
    if (!at) return;
    setShow(true);
    const t = window.setTimeout(() => setShow(false), 3000);
    return () => window.clearTimeout(t);
  }, [at]);
  return show ? (
    <span className="saved" role="status">
      <Check size={15} aria-hidden /> Saved
    </span>
  ) : null;
}

export function Stars({ value }: { value: number | null }) {
  if (!value) return null;
  return (
    <span className="stars read" aria-label={`${value} out of 5`}>
      {[1, 2, 3, 4, 5].map((n) => (
        <span key={n} className={n <= value ? 'on' : ''}>
          <StarIcon />
        </span>
      ))}
    </span>
  );
}

export function StarIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden width="20" height="20">
      <path d="M12 2.8l2.84 5.75 6.35.93-4.6 4.48 1.09 6.32L12 17.3l-5.68 2.98 1.09-6.32-4.6-4.48 6.35-.93z" />
    </svg>
  );
}

export function Pager({ offset, limit, count, nextOffset, onChange }: { offset: number; limit: number; count: number; nextOffset: number | null; onChange: (o: number) => void }) {
  if (offset === 0 && nextOffset === null) return null;
  return (
    <div className="pager">
      <span>
        Showing {count ? offset + 1 : 0}–{offset + count}
      </span>
      <div className="btn-group">
        <Button size="sm" disabled={offset === 0} onClick={() => onChange(Math.max(0, offset - limit))}>
          Previous
        </Button>
        <Button size="sm" disabled={nextOffset === null} onClick={() => nextOffset !== null && onChange(nextOffset)}>
          Next
        </Button>
      </div>
    </div>
  );
}
