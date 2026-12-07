// 명령 해석 공급자 인터페이스. 기본은 규칙 기반(DeterministicProvider)이며 유료 API를 기본으로 두지 않는다.
// 다른 공급자(예: Workers AI)를 붙이려면 계정 플랜·공식 무료 한도를 먼저 확인하고, 결과는 반드시 ParsedCommand로만 돌려준다
// (공급자는 Skill을 실행하거나 정책을 바꿀 수 없다 — 계획은 항상 plan-builder가 등록 Skill로만 만든다).
import { parseCommand, type CatalogProject, type ParsedCommand } from './command-parser';

export interface AgentProvider {
  readonly id: string;
  parse(command: string, catalog: CatalogProject[]): Promise<ParsedCommand>;
}

export class DeterministicProvider implements AgentProvider {
  readonly id = 'deterministic';
  async parse(command: string, catalog: CatalogProject[]): Promise<ParsedCommand> {
    return parseCommand(command, catalog);
  }
}

export const defaultProvider: AgentProvider = new DeterministicProvider();
