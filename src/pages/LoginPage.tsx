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
          <p className="eyebrow">AI Automation HQ · 운영 콘솔</p>
          <h1 className="mt-5 text-[56px] leading-[1.04] font-semibold tracking-[-0.05em]">
            <span className="animate-rise block">흩어진 자동화를</span>
            <span className="animate-rise block text-headline" style={{ animationDelay: '80ms' }}>한 화면에서 지켜봅니다.</span>
          </h1>
          <pre className="mt-10 max-w-lg overflow-hidden rounded-[20px] bg-inverse shadow-card p-5 font-mono text-[12px] leading-6 text-inverse-mute">
            <span className="text-inverse-ink">$ hq 상태 --전체</span>
            {`
  프로젝트   GitHub Actions · Heartbeat 감시
  운영       이상 징후 → 장애 → 복구 Runbook
  에이전트   계획 → 승인 → 실행 → 검증
  보고서     매일 정기 카카오톡 보고
  비용       0원 · Cloudflare 무료 플랜`}
            <span className="caret mt-1 block text-ok">준비 완료</span>
          </pre>
        </section>
        <form onSubmit={submit} className="animate-enter mx-auto w-full max-w-sm space-y-4 card p-8">
          <div className="flex items-center gap-3">
            <svg aria-hidden viewBox="0 0 34 22" className="h-[22px] w-[34px] shrink-0 text-ink">
              <path d="M9 0h8L8 22H0z" fill="currentColor" />
              <path d="M25 0h9l-9 22h-8z" fill="currentColor" opacity=".9" />
            </svg>
            <div>
              <h2 className="text-lg font-semibold tracking-tight">AI Automation HQ</h2>
              <p className="eyebrow">관리자 로그인</p>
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
