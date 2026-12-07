import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useIsFetching, useQueryClient } from '@tanstack/react-query';

/** 입력 중(텍스트 필드·편집 영역)에는 전역 단축키를 무시한다 */
export function isTypingTarget(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false;
  const tag = t.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || t.isContentEditable;
}

/** 1초마다 갱신되는 현재 시각(헤더 시계·카운트다운). 화면에 보일 때만 의미가 있으므로 네트워크 호출은 없다. */
export function useNow(intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(t);
  }, [intervalMs]);
  return now;
}

/**
 * TanStack Query 캐시에서 가장 최근에 데이터를 받은 시각과 진행 중 요청 수.
 * 헤더의 '실시간 동기화 상태'·'마지막 업데이트'를 추가 API 호출 없이 보여 준다.
 */
export function useSyncState() {
  const qc = useQueryClient();
  const fetching = useIsFetching();
  const snapshot = useSyncExternalStore(
    (cb) => qc.getQueryCache().subscribe(cb),
    () => {
      let last = 0;
      let errors = 0;
      for (const q of qc.getQueryCache().getAll()) {
        if (q.state.dataUpdatedAt > last) last = q.state.dataUpdatedAt;
        if (q.state.status === 'error' && q.state.fetchStatus === 'idle') errors++;
      }
      return `${last}:${errors}`;
    },
  );
  const [last, errors] = snapshot.split(':').map(Number) as [number, number];
  return { lastUpdatedAt: last || null, fetching: fetching > 0, errors };
}

/** 값이 바뀔 때 짧게 숫자를 굴려 보여 준다(모션 감소 설정이면 바로 표시) */
export function useCountUp(target: number, duration = 520): number {
  const [value, setValue] = useState(target);
  const from = useRef(target);
  useEffect(() => {
    const start = from.current;
    if (start === target || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      from.current = target;
      setValue(target);
      return;
    }
    let raf = 0;
    const t0 = performance.now();
    const tick = (t: number) => {
      const p = Math.min(1, (t - t0) / duration);
      const eased = 1 - Math.pow(1 - p, 4);
      setValue(start + (target - start) * eased);
      if (p < 1) raf = requestAnimationFrame(tick);
      else from.current = target;
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, duration]);
  return value;
}

/** 포인터 위치를 .spotlight 요소의 --mx/--my로 넘긴다(한 곳에서 위임 처리) */
export function useSpotlight() {
  useEffect(() => {
    if (window.matchMedia('(pointer: coarse)').matches) return;
    let raf = 0;
    const onMove = (e: PointerEvent) => {
      const el = (e.target as HTMLElement | null)?.closest?.('.spotlight') as HTMLElement | null;
      if (!el) return;
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const r = el.getBoundingClientRect();
        el.style.setProperty('--mx', `${e.clientX - r.left}px`);
        el.style.setProperty('--my', `${e.clientY - r.top}px`);
      });
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    return () => {
      window.removeEventListener('pointermove', onMove);
      cancelAnimationFrame(raf);
    };
  }, []);
}

/** localStorage에 남기는 최근 Agent 명령(서버 호출 없음, 최대 8개) */
const RECENT_KEY = 'hq-agent-recent';
export function readRecentCommands(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 8) : [];
  } catch {
    return [];
  }
}
export function pushRecentCommand(cmd: string) {
  const c = cmd.trim();
  if (!c) return;
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify([c, ...readRecentCommands().filter((x) => x !== c)].slice(0, 8)));
  } catch {
    /* 무시 */
  }
}

/** 간단한 퍼지 매칭 점수(연속·단어 시작 가산). 일치하지 않으면 -1 */
export function fuzzyScore(query: string, text: string): number {
  const q = query.trim().toLowerCase().replace(/\s+/g, '');
  if (!q) return 0;
  const t = text.toLowerCase();
  const direct = t.indexOf(q);
  if (direct >= 0) return 100 - direct;
  let score = 0;
  let ti = 0;
  let streak = 0;
  for (const ch of q) {
    const found = t.indexOf(ch, ti);
    if (found < 0) return -1;
    streak = found === ti ? streak + 1 : 0;
    score += 1 + streak * 2 + (found === 0 || t[found - 1] === ' ' ? 3 : 0);
    ti = found + 1;
  }
  return score;
}
