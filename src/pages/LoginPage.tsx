import { useState, type FormEvent } from 'react';
import { useSession } from '@/app/session';
import { errorMessage } from '@/lib/api';
import { Button, ErrorBox, Field, inputCls, Notice, SampleBanner } from '@/components/ui';

export function LoginPage() {
  const { session, login } = useSession();
  const [password, setPassword] = useState('');
  // 기본으로 켜 둔다: 개인용 관제 화면이라 매번 비밀번호를 치지 않게(공용 PC에서는 끄고 로그인)
  const [remember, setRemember] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await login(password, remember);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen">
      {session?.mode === 'demo' && <SampleBanner />}
      <div className="mx-auto grid min-h-[86vh] max-w-6xl items-center gap-12 px-5 py-12 lg:grid-cols-[1.2fr_1fr] lg:px-10">
        <section className="hidden lg:block" aria-label="소개">
          <p className="eyebrow">~/login</p>
          <h1 className="mt-5 text-[44px] leading-[1.1] font-semibold tracking-[-0.045em]">
            흩어진 자동화를
            <br />
            <span className="mark-ok">한 화면</span>에서 지켜봅니다.
          </h1>
          <pre className="mt-10 max-w-lg overflow-hidden rounded-lg bg-ink p-5 font-mono text-[12px] leading-6 text-surface/80">
            <span className="text-surface">$ hq status --all</span>
            {`
  projects   GitHub Actions · Heartbeat 감시
  ops        이상 징후 → 장애 → Runbook 복구
  agent      계획 → 승인 → 실행 → 검증
  report     매일 08:00 카카오톡
  cost       $0 · Cloudflare 무료 플랜`}
            <span className="mt-1 block text-ok">✓ ready</span>
          </pre>
        </section>
        <form onSubmit={submit} className="mx-auto w-full max-w-sm space-y-4 rounded-lg border border-line bg-surface p-7 shadow-overlay">
          <div className="flex items-center gap-3">
            <img src="/icon.webp" alt="" className="size-10 rounded-lg" />
            <div>
              <h2 className="text-lg font-semibold tracking-tight">AI Automation HQ</h2>
              <p className="eyebrow">admin · sign in</p>
            </div>
          </div>
          {session && !session.passwordConfigured && (
            <Notice tone="warn">
              관리자 비밀번호가 아직 설정되지 않았습니다. <code>npm run secret:password</code> 로 해시를 만든 뒤 <code>ADMIN_PASSWORD_HASH</code> secret에 등록하세요.
            </Notice>
          )}
          {session?.mode === 'demo' && <Notice tone="brand">로컬 데모 모드 비밀번호: demo</Notice>}
          <Field label="비밀번호">
            {(id) => (
              <input id={id} type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} className={inputCls} />
            )}
          </Field>
          <div>
            <label className="flex items-center gap-2 text-sm text-ink-soft">
              <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} aria-describedby="remember-hint" />
              이 기기에서 로그인 유지(90일, 사용할 때마다 연장)
            </label>
            <p id="remember-hint" className="mt-0.5 pl-6 text-xs text-ink-mute">입력값은 저장하지 않고 HttpOnly 세션 쿠키만 남깁니다. 공용 PC에서는 끄세요.</p>
          </div>
          {error && <ErrorBox message={error} />}
          <Button type="submit" variant="primary" loading={busy} className="w-full">
            로그인
          </Button>
        </form>
      </div>
    </div>
  );
}
