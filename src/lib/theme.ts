import { useCallback, useSyncExternalStore } from 'react';

/** 테마 선택: 시스템(OS 설정)·라이트·다크. CSP(script-src 'self') 때문에 인라인 스크립트 대신 main.tsx에서 첫 렌더 전에 적용한다. */
export type ThemePref = 'system' | 'light' | 'dark';
const KEY = 'hq-theme';
const listeners = new Set<() => void>();

export function readTheme(): ThemePref {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'light' || v === 'dark' ? v : 'system';
  } catch {
    return 'system';
  }
}

export function applyTheme(pref: ThemePref = readTheme()) {
  const root = document.documentElement;
  if (pref === 'system') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', pref);
}

export function setTheme(pref: ThemePref) {
  try {
    if (pref === 'system') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, pref);
  } catch {
    /* 저장할 수 없으면 이번 화면에만 적용 */
  }
  const run = () => applyTheme(pref);
  // 지원 브라우저에서는 테마 전환을 부드럽게(View Transitions), 아니면 즉시
  const doc = document as Document & { startViewTransition?: (cb: () => void) => unknown };
  if (doc.startViewTransition && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) doc.startViewTransition(run);
  else run();
  listeners.forEach((l) => l());
}

export function useTheme() {
  const pref = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    readTheme,
    () => 'system' as ThemePref,
  );
  const set = useCallback((p: ThemePref) => setTheme(p), []);
  return [pref, set] as const;
}
