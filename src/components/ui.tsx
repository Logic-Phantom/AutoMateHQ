import { useEffect, useId, useRef, useState, useSyncExternalStore, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Link, useInRouterContext, useLocation } from 'react-router';
import { AlertTriangle, CheckCircle2, CircleHelp, Info, Loader2, X, XCircle } from 'lucide-react';
import { itemOf, sectionOf } from '@/lib/nav';
import { useCountUp } from '@/lib/hooks';

export function cx(...v: (string | false | null | undefined)[]) {
  return v.filter(Boolean).join(' ');
}

// ---------------- Button ----------------
type Variant = 'primary' | 'secondary' | 'danger' | 'ghost' | 'brand';
export function Button({
  variant = 'secondary',
  loading,
  className,
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; loading?: boolean }) {
  const styles: Record<Variant, string> = {
    primary: 'bg-ink text-canvas border-transparent hover:bg-ink/85',
    brand: 'bg-brand text-white border-transparent shadow-[0_6px_16px_-6px_var(--color-brand)] hover:bg-brand/90',
    secondary: 'bg-surface text-ink border-line/80 shadow-card hover:border-line-strong',
    danger: 'bg-surface text-fail-ink border-fail/35 hover:bg-fail-soft',
    ghost: 'bg-transparent text-ink-soft border-transparent hover:bg-sunken hover:text-ink',
  };
  return (
    <button
      type="button"
      {...rest}
      disabled={rest.disabled || loading}
      aria-busy={loading || undefined}
      className={cx(
        'inline-flex h-9 items-center justify-center gap-1.5 rounded-full border px-4 text-label font-medium whitespace-nowrap transition-[background-color,border-color,color,transform] duration-150 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-45 disabled:active:scale-100',
        styles[variant],
        className,
      )}
    >
      {loading && <Loader2 className="size-3.5 animate-spin" aria-hidden />}
      {children}
    </button>
  );
}

// ---------------- Status ----------------
export type Status = 'NORMAL' | 'FAILED' | 'ATTENTION' | 'UNKNOWN';
export const STATUS_META: Record<Status, { label: string; cls: string; Icon: typeof CheckCircle2; dot: string }> = {
  NORMAL: { label: '정상', cls: 'text-ok-ink', Icon: CheckCircle2, dot: 'bg-ok' },
  FAILED: { label: '실패', cls: 'text-fail-ink', Icon: XCircle, dot: 'bg-fail' },
  ATTENTION: { label: '확인 필요', cls: 'text-warn-ink', Icon: AlertTriangle, dot: 'bg-warn' },
  UNKNOWN: { label: '확인 불가', cls: 'text-neutral-ink', Icon: CircleHelp, dot: 'bg-neutral' },
};
export function StatusBadge({ status }: { status: string }) {
  const meta = STATUS_META[(status as Status) in STATUS_META ? (status as Status) : 'UNKNOWN'];
  return (
    <span className={cx('inline-flex items-center gap-1.5 text-label font-medium whitespace-nowrap', meta.cls)}>
      <span aria-hidden className={cx('size-1.5 rounded-full', meta.dot, status === 'FAILED' && 'live-dot')} />
      {meta.label}
    </span>
  );
}

const DOTS = { ok: 'bg-ok', fail: 'bg-fail', warn: 'bg-warn', neutral: 'bg-neutral', brand: 'bg-brand' } as const;
export type Tone = keyof typeof DOTS;
/** 상태 칩: 옅은 바탕 + 상태 점. 색만으로 구분하지 않도록 항상 글자와 함께 쓴다 */
export function Badge({ tone = 'neutral', children, title }: { tone?: Tone; children: ReactNode; title?: string }) {
  const tones: Record<Tone, string> = {
    ok: 'bg-ok-soft text-ok-ink',
    fail: 'bg-fail-soft text-fail-ink',
    warn: 'bg-warn-soft text-warn-ink',
    brand: 'bg-brand-soft text-brand-ink',
    neutral: 'bg-sunken text-ink-soft',
  };
  return (
    <span title={title} className={cx('inline-flex h-6 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium whitespace-nowrap', tones[tone])}>
      <span aria-hidden className={cx('size-1.5 shrink-0 rounded-full', DOTS[tone])} />
      {children}
    </span>
  );
}

export function StatusDot({ tone, pulse, className }: { tone: Tone; pulse?: boolean; className?: string }) {
  return <span aria-hidden className={cx('inline-block size-2 shrink-0 rounded-full', DOTS[tone], pulse && 'live-dot', className)} />;
}

export function runTone(status: string | null | undefined): Tone {
  switch (status) {
    case 'success':
      return 'ok';
    case 'failure':
      return 'fail';
    case 'running':
    case 'queued':
      return 'brand';
    default:
      return 'neutral';
  }
}

export function integrationTone(status: string | undefined): Tone {
  return status === 'connected' ? 'ok' : status === 'error' || status === 'reauth_required' ? 'fail' : 'neutral';
}

// ---------------- Layout pieces ----------------
function Crumb() {
  const { pathname } = useLocation();
  const section = sectionOf(pathname);
  const item = itemOf(pathname);
  if (!section) return null;
  return (
    <p className="eyebrow mb-3 flex items-center gap-1.5">
      <span>{section.label}</span>
      {item && item.label !== section.label && (
        <>
          <span aria-hidden className="text-ink-faint">/</span>
          <span>{item.label}</span>
        </>
      )}
    </p>
  );
}

/** 페이지 머리: 큰 제목(에디토리얼) + 설명 + 오른쪽 동작 */
export function PageHeader({ title, description, actions, sub }: { title: string; description?: ReactNode; actions?: ReactNode; sub?: string }) {
  const inRouter = useInRouterContext();
  return (
    <div className="mb-8 flex flex-wrap items-end justify-between gap-x-6 gap-y-4 pt-2">
      <div className="min-w-0 max-w-3xl">
        {inRouter && <Crumb />}
        <h1 className="text-title font-bold text-ink md:text-[44px] md:leading-[1.08]">
          {title}
          {sub && <span className="text-headline"> {sub}</span>}
        </h1>
        {description && <p className="mt-3 text-base leading-relaxed text-ink-soft">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Panel({
  title,
  actions,
  children,
  className,
  bodyClassName,
  id,
  description,
  icon,
}: {
  icon?: ReactNode;
  title?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
  id?: string;
  description?: ReactNode;
}) {
  return (
    <section id={id} className={cx('card spotlight min-w-0', className)}>
      {(title || actions) && (
        <header className="flex min-h-14 flex-wrap items-center justify-between gap-x-3 gap-y-1.5 px-6 pt-5">
          <div className="flex min-w-0 items-start gap-3">
            {icon && <span className="mt-0.5 shrink-0 text-ink [&>svg]:size-5">{icon}</span>}
            <div className="min-w-0">
              <h2 className="text-[17px] font-semibold tracking-tight whitespace-nowrap text-ink">{title}</h2>
              {description && <p className="mt-0.5 text-xs text-ink-mute">{description}</p>}
            </div>
          </div>
          {actions}
        </header>
      )}
      <div className={cx('px-6 pb-6', title || actions ? 'pt-4' : 'pt-6', bodyClassName)}>{children}</div>
    </section>
  );
}

export function EmptyState({ title, children, icon }: { title: string; children?: ReactNode; icon?: ReactNode }) {
  return (
    <div className="rounded-2xl bg-sunken/60 px-4 py-10 text-center">
      {icon && <div className="mb-2 flex justify-center text-ink-faint">{icon}</div>}
      <p className="text-sm font-medium text-ink-soft">{title}</p>
      {children && <div className="mx-auto mt-1.5 max-w-md text-sm text-ink-mute">{children}</div>}
    </div>
  );
}

/** 내용 자리에 스피너 대신 회색 줄(skeleton)을 둔다. */
export function Loading({ label = '불러오는 중…', rows = 3 }: { label?: string; rows?: number }) {
  return (
    <div role="status" aria-live="polite" className="space-y-2.5 py-3">
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} aria-hidden className="h-3.5 animate-pulse rounded-sm bg-sunken" style={{ width: `${[92, 76, 84, 64][i % 4]}%` }} />
      ))}
    </div>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden className={cx('animate-pulse rounded-md bg-sunken', className)} />;
}

export function ErrorBox({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="flex items-center justify-between gap-3 rounded-md border border-fail/30 bg-fail-soft px-4 py-3 text-sm text-fail-ink">
      <span className="flex items-center gap-2">
        <XCircle className="size-4 shrink-0" aria-hidden />
        {message}
      </span>
      {onRetry && (
        <Button variant="secondary" onClick={onRetry}>
          다시 시도
        </Button>
      )}
    </div>
  );
}

export function Notice({ tone = 'neutral', children }: { tone?: Tone; children: ReactNode }) {
  const bar = { ok: 'border-ok', fail: 'border-fail', warn: 'border-warn', neutral: 'border-line-strong', brand: 'border-brand' }[tone];
  return <div className={cx('rounded-xl border-l-[3px] bg-sunken/80 px-4 py-2.5 text-sm leading-relaxed text-ink-soft', bar)}>{children}</div>;
}

// ---------------- Table ----------------
export function Table({ head, children, empty, minWidth = 640 }: { head: ReactNode[]; children: ReactNode; empty?: ReactNode; minWidth?: number }) {
  return (
    <div className="thin-scroll overflow-x-auto">
      <table className="w-full text-left text-sm" style={{ minWidth }}>
        <thead>
          <tr className="border-b border-line text-xs text-ink-mute">
            {head.map((h, i) => (
              <th key={i} scope="col" className="px-3 pt-1 pb-2.5 font-medium whitespace-nowrap first:pl-0">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-line">{children}</tbody>
      </table>
      {empty}
    </div>
  );
}
export const Td = ({ children, className }: { children?: ReactNode; className?: string }) => (
  <td className={cx('px-3 py-3 align-top first:pl-0', className)}>{children}</td>
);

// ---------------- Modal (native dialog: 포커스 트랩·Esc 지원) ----------------
export function Modal({
  open,
  title,
  onClose,
  children,
  footer,
  tone,
  eyebrow,
  wide,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  /** 승인처럼 위험을 동반하는 대화상자는 위쪽 띠 색으로 구분한다 */
  tone?: Tone;
  eyebrow?: ReactNode;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal?.();
    if (!open && d.open) d.close?.();
  }, [open]);
  if (!open) return null;
  const band = tone ? { ok: 'bg-ok', fail: 'bg-fail', warn: 'bg-warn', neutral: 'bg-line-strong', brand: 'bg-brand' }[tone] : null;
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onClose={onClose}
      onCancel={onClose}
      className={cx(
        'animate-pop m-auto overflow-hidden rounded-[22px] border border-line/60 bg-surface p-0 text-ink shadow-overlay backdrop:bg-scrim backdrop:backdrop-blur-sm',
        wide ? 'w-[min(94vw,720px)]' : 'w-[min(92vw,560px)]',
      )}
    >
      {band && <div aria-hidden className={cx('h-1', band)} />}
      <div className="flex items-start justify-between gap-3 px-6 pt-5 pb-1">
        <div>
          {eyebrow && <p className="eyebrow mb-1">{eyebrow}</p>}
          <h2 id={titleId} className="text-lg font-semibold tracking-tight">
            {title}
          </h2>
        </div>
        <button type="button" onClick={onClose} aria-label="나가기" className="-mr-1 rounded-md p-1 text-ink-mute hover:bg-sunken hover:text-ink">
          <X className="size-4" aria-hidden />
        </button>
      </div>
      <div className="max-h-[70vh] overflow-y-auto px-6 py-4 text-sm">{children}</div>
      {footer && <div className="flex flex-wrap justify-end gap-2 border-t border-line/70 bg-raised px-6 py-3.5">{footer}</div>}
    </dialog>
  );
}

// ---------------- Drawer (Contextual Inspector) ----------------
/** 현재 화면을 떠나지 않고 상세를 보는 오른쪽 패널. Esc·바깥 클릭으로 닫고, 열릴 때 포커스를 패널로 옮긴다. */
export function Drawer({
  open,
  title,
  eyebrow,
  onClose,
  children,
  footer,
  width = 480,
}: {
  open: boolean;
  title: ReactNode;
  eyebrow?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  width?: number;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal?.();
    if (!open && d.open) d.close?.();
  }, [open]);
  if (!open) return null;
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onClose={onClose}
      onCancel={onClose}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
      className="animate-slide-in m-0 ml-auto h-dvh max-h-dvh border-l border-line/60 bg-surface p-0 text-ink shadow-overlay backdrop:bg-scrim backdrop:backdrop-blur-sm"
      style={{ width: `min(100vw, ${width}px)` }}
    >
      <div className="flex h-full flex-col">
        <div className="flex items-start justify-between gap-3 border-b border-line/70 px-6 py-5">
          <div className="min-w-0">
            {eyebrow && <p className="eyebrow mb-1">{eyebrow}</p>}
            <h2 id={titleId} className="truncate text-xl font-semibold tracking-tight">
              {title}
            </h2>
          </div>
          <button type="button" onClick={onClose} aria-label="패널 닫기" className="rounded-md p-1.5 text-ink-mute hover:bg-sunken hover:text-ink">
            <X className="size-4" aria-hidden />
          </button>
        </div>
        <div className="thin-scroll min-h-0 flex-1 overflow-y-auto px-6 py-5 text-sm">{children}</div>
        {footer && <div className="flex flex-wrap justify-end gap-2 border-t border-line/70 px-6 py-3.5">{footer}</div>}
      </div>
    </dialog>
  );
}

/** 정의 목록(라벨: 값) */
export function KeyValues({ items, className }: { items: { k: string; v: ReactNode }[]; className?: string }) {
  return (
    <dl className={cx('grid grid-cols-[minmax(6.5rem,auto)_1fr] gap-x-4 gap-y-2 text-sm', className)}>
      {items.map((i) => (
        <div key={i.k} className="contents">
          <dt className="text-ink-mute">{i.k}</dt>
          <dd className="min-w-0 break-words text-ink">{i.v}</dd>
        </div>
      ))}
    </dl>
  );
}

// ---------------- Segmented control ----------------
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
  size = 'md',
}: {
  value: T;
  options: { value: T; label: ReactNode; disabled?: boolean; title?: string }[];
  onChange: (v: T) => void;
  label: string;
  size?: 'sm' | 'md';
}) {
  return (
    <div role="tablist" aria-label={label} className="inline-flex max-w-full flex-wrap gap-0.5 rounded-full bg-sunken/80 p-1">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="tab"
          title={o.title}
          disabled={o.disabled}
          aria-selected={value === o.value}
          onClick={() => onChange(o.value)}
          className={cx(
            'rounded-full font-medium transition-[background-color,color,box-shadow] duration-150 disabled:cursor-not-allowed disabled:opacity-40',
            size === 'sm' ? 'px-2.5 py-1 text-xs' : 'px-3.5 py-1.5 text-label',
            value === o.value ? 'bg-ink text-canvas' : 'text-ink-mute hover:text-ink',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Kbd({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <kbd className={cx('inline-flex h-5 min-w-5 items-center justify-center rounded-md border border-line bg-surface px-1 text-[10.5px] leading-none text-ink-mute', className)}>
      {children}
    </kbd>
  );
}

/** 숫자가 바뀔 때 짧게 굴러가는 숫자 */
export function Ticker({ value, decimals = 0, suffix }: { value: number; decimals?: number; suffix?: ReactNode }) {
  const v = useCountUp(value);
  return (
    <span className="tabular">
      {v.toLocaleString('ko-KR', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}
      {suffix}
    </span>
  );
}

// ---------------- Toast ----------------
interface ToastItem {
  id: number;
  tone: Tone;
  message: string;
}
let toasts: ToastItem[] = [];
let toastSeq = 0;
const toastListeners = new Set<() => void>();
const emitToasts = () => toastListeners.forEach((l) => l());
export function toast(message: string, tone: Tone = 'neutral') {
  const id = ++toastSeq;
  toasts = [...toasts, { id, tone, message }].slice(-4);
  emitToasts();
  window.setTimeout(() => {
    toasts = toasts.filter((t) => t.id !== id);
    emitToasts();
  }, 4200);
}
export function Toaster() {
  const items = useSyncExternalStore(
    (cb) => {
      toastListeners.add(cb);
      return () => toastListeners.delete(cb);
    },
    () => toasts,
  );
  return (
    <div aria-live="polite" role="status" className="pointer-events-none fixed right-4 bottom-4 z-[60] flex w-[min(92vw,360px)] flex-col gap-2">
      {items.map((t) => {
        const Icon = t.tone === 'ok' ? CheckCircle2 : t.tone === 'fail' ? XCircle : t.tone === 'warn' ? AlertTriangle : Info;
        return (
          <div key={t.id} className="animate-pop pointer-events-auto flex items-start gap-2.5 rounded-2xl border border-line/70 bg-surface px-4 py-3 text-sm shadow-pop">
            <Icon className={cx('mt-0.5 size-4 shrink-0', t.tone === 'ok' ? 'text-ok' : t.tone === 'fail' ? 'text-fail' : t.tone === 'warn' ? 'text-warn' : 'text-brand')} aria-hidden />
            <span className="text-ink">{t.message}</span>
          </div>
        );
      })}
    </div>
  );
}

// ---------------- Form fields ----------------
export function Field({ label, hint, error, children }: { label: string; hint?: ReactNode; error?: string; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-xs font-medium text-ink-soft">
        {label}
      </label>
      {children(id)}
      {hint && !error && <p className="text-xs text-ink-mute">{hint}</p>}
      {error && <p className="text-xs text-fail-ink">{error}</p>}
    </div>
  );
}

export const inputCls =
  'w-full rounded-xl border border-line bg-surface px-3.5 py-2 text-sm placeholder:text-ink-mute transition-[border-color,box-shadow] duration-150 focus:border-brand focus:ring-3 focus:ring-brand/15 focus:outline-none disabled:cursor-not-allowed disabled:bg-sunken disabled:text-ink-mute aria-[invalid=true]:border-fail';

export function SampleBanner() {
  return (
    <div className="bg-warn-soft/80 px-4 py-1.5 text-center text-xs font-medium text-warn-ink" role="note">
      샘플 데이터 — 데모 모드입니다. 실제 계정·운영 데이터가 아니며 외부 API를 호출하지 않습니다.
    </div>
  );
}

export function ExternalLink({ href, children }: { href: string | null | undefined; children: ReactNode }) {
  if (!href) return <span className="text-ink-mute">-</span>;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="text-brand-ink underline-offset-2 hover:underline">
      {children}
    </a>
  );
}

/** 필터 영역: 검색 + 선택들 + 초기화 */
export function FilterBar({ children, onReset, active }: { children: ReactNode; onReset?: () => void; active?: boolean }) {
  return (
    <div className="mb-4 flex flex-wrap items-center gap-2">
      {children}
      {onReset && active && (
        <button type="button" onClick={onReset} className="inline-flex h-9 items-center gap-1 rounded-full px-3 text-xs text-ink-mute hover:bg-sunken hover:text-ink">
          <X className="size-3.5" aria-hidden /> 필터 초기화
        </button>
      )}
    </div>
  );
}

/** 접었다 펼 수 있는 영역(설명 많은 화면을 짧게) */
export function useDisclosure(initial = false) {
  const [open, setOpen] = useState(initial);
  return { open, toggle: () => setOpen((v) => !v), setOpen };
}

// ---------------- Metric strip ----------------
/**
 * 지표 띠: 같은 크기 카드를 늘어놓는 대신 한 컨테이너를 헤어라인으로 나눈다.
 * 첫 칸(primary)을 넓게 두어 중요도를 드러낸다.
 */
export interface Metric {
  label: string;
  value: ReactNode;
  sub?: ReactNode;
  chart?: ReactNode;
  tone?: 'fail' | 'warn';
  href?: string;
}
export function MetricStrip({ items, className, cols = 4 }: { items: Metric[]; className?: string; cols?: 2 | 3 | 4 | 5 }) {
  const grid = { 2: 'sm:grid-cols-2', 3: 'sm:grid-cols-3', 4: 'sm:grid-cols-2 lg:grid-cols-[1.4fr_1fr_1fr_1fr]', 5: 'sm:grid-cols-3 lg:grid-cols-[1.4fr_1fr_1fr_1fr_1fr]' }[cols];
  return (
    <section className={cx('grid grid-cols-2 gap-3 [&>*:last-child:nth-child(odd)]:col-span-2 sm:[&>*:last-child:nth-child(odd)]:col-span-1', grid, className)}>
      {items.map((m, idx) => {
        const body = (
          <>
            <p className="text-xs font-medium whitespace-nowrap text-ink-mute">{m.label}</p>
            <div className="mt-2.5 flex items-end justify-between gap-3">
              <p
                className={cx(
                  'metric',
                  idx === 0 ? 'text-[34px] leading-none' : 'text-[26px] leading-none',
                  m.tone === 'fail' ? 'text-fail-ink' : m.tone === 'warn' ? 'text-warn-ink' : 'text-ink',
                )}
              >
                {m.value}
              </p>
              {m.chart}
            </div>
            {m.sub && <p className="mt-2 truncate text-xs text-ink-mute">{m.sub}</p>}
          </>
        );
        return m.href ? (
          <Link key={m.label} to={m.href} className="card card-hover spotlight min-w-0 px-5 py-4">
            {body}
          </Link>
        ) : (
          <div key={m.label} className="card min-w-0 px-5 py-4">
            {body}
          </div>
        );
      })}
    </section>
  );
}
