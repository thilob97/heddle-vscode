// Formen der CLI-Ausgaben (`--json`). Alle Zeitangaben sind Millisekunden.

export interface Stall {
  rule: string | null;
  since: number | null;
  attempts: number | null;
  attention: boolean;
  reason: string;
}

export interface CheckState {
  state: string;
  head?: string | null;
  at?: number | null;
  tail?: string | null;
  run_id?: string | null;
}

export interface Verdict {
  state: string;
  by: string | null;
  head: string | null;
  at: number | null;
  summary: string | null;
}

export interface Comment {
  n: number;
  at: number | null;
  author: string | null;
  text: string | null;
  mentions: string[];
}

export interface Attachment {
  name: string;
  position: number;
  path: string;
  cache_path: string | null;
  at: number | null;
  mime: string | null;
}

export interface DecisionProposal {
  id: string;
  at: number | null;
  by: string | null;
  text: string;
  reason: string | null;
}

export interface Session {
  agent?: string | null;
  name?: string | null;
  terminal?: string | null;
  [key: string]: unknown;
}

export interface Cost {
  total: number;
  today: number;
  currency: string;
  agents?: Record<string, number>;
}

export interface WaitStage {
  key: string;
  label: string;
  ms: number;
  open: boolean;
}

export interface Waits {
  total_ms: number;
  stages: WaitStage[];
}

export interface LastComment {
  author: string | null;
  at: number | null;
  text: string | null;
  mentions: string[];
}

export interface EntrySession {
  agent: string | null;
  name: string | null;
  terminal: string | null;
}

export interface Issue {
  number: number;
  title: string;
  url: string;
}

/** Zeile aus `heddle list --json`. */
export interface TicketEntry {
  id: string;
  title: string;
  status: string;
  parent: string | null;
  assignee: string | null;
  repo: string | null;
  branch: string | null;
  updated_at: number | null;
  comment_count: number;
  waiting: string[];
  blocked_by: string[];
  checks: string | null;
  verdict: string | null;
  stall: Stall | null;
  last_comment: LastComment | null;
  sessions: EntrySession[];
  team: string;
  fabric: string;
  max_cost: number | null;
  cost: Cost | null;
  waits: Waits | null;
}

/** Ticket aus `heddle show ID --json`. */
export interface Ticket {
  id: string;
  title: string;
  status: string;
  parent: string | null;
  body: string;
  repo: string | null;
  base: string | null;
  branch: string | null;
  worktree: string | null;
  assignee: string | null;
  blocked_by: string[];
  waiting: string[];
  created_at: number | null;
  updated_at: number | null;
  created_by: string | null;
  issue: Issue | null;
  max_cost: number | null;
  merge: Record<string, unknown> | null;
  sessions: Session[];
  attachments: Attachment[];
  cost: Cost | null;
  waits: Waits | null;
  checks: CheckState | null;
  verdict: Verdict | null;
  comments: Comment[];
  /** Festgelegte Abnahmekriterien (heddle criterion); fehlt bei älterem heddle. */
  criteria?: unknown[];
  /** Ausgewertete Karte aus `show --json` (heddle.evidence/1). */
  evidence?: Evidence | null;
  decision_proposals?: DecisionProposal[];
  lesson_proposals?: DecisionProposal[];
}

/** Eintrag aus `heddle inbox --json`. */
export interface InboxEntry {
  id: string;
  kind: string;
  ticket: string;
  at: number | null;
  from: string;
  text: string;
  agent?: string | null;
  reason?: string | null;
  since?: number | null;
  proposal?: string | null;
  repo?: string | null;
  run?: string | null;
  alarm?: string | null;
}

/** Zeile aus `heddle events --json`; nur `at` ist immer gesetzt. */
export interface EventRow {
  at: number | null;
  kind: string | null;
  ticket: string | null;
  actor: string | null;
  target: string | null;
  text: string | null;
  reason: string | null;
}

export interface RosterAgent {
  name: string;
  role: string;
  color: string;
  teams: string[];
  argv: string[];
  prompt: string;
  program: string;
  model: string;
  flags: string[];
  open_tickets: number;
  sessions: unknown[];
}

export interface RosterBlueprint {
  name: string;
  role?: string;
  color?: string | null;
  argv?: string[];
  prompt?: string;
  [key: string]: unknown;
}

export interface RosterTeamMember {
  blueprint: string;
}

export interface RosterTeam {
  name: string;
  fabric: string;
  repos: string[];
  members: RosterTeamMember[];
  reviewer: string;
  agents: unknown[];
  max_sessions?: number;
  brief?: string;
}

export interface RosterFabric {
  name: string;
  note?: string;
}

/** Ausgabe von `heddle roster --json`. */
export interface Roster {
  team: string;
  agents: RosterAgent[];
  blueprints: RosterBlueprint[];
  teams: RosterTeam[];
  fabrics: RosterFabric[];
}

/** Ausgabe von `heddle diff ID --json`. */
export interface Diff {
  id: string;
  base: string;
  branch: string;
  head: string;
  merge_base: string;
  files: DiffFile[];
  commits: DiffCommit[];
  proofs: DiffProof[];
}

export interface DiffFile {
  path: string;
  added: number;
  deleted: number;
  binary: boolean;
}

export interface DiffCommit {
  hash: string;
  short: string;
  subject: string;
  author: string;
  at: number | null;
}

export interface DiffProof {
  name: string;
  path: string;
  kind: string;
  image: boolean;
  exists: boolean;
}

export interface Template {
  name: string;
  path: string;
  bytes: number;
}

export interface ConfigValue {
  key: string;
  value: string;
  source: string;
}

/** Beleg eines Kriteriums in `heddle.evidence/1`. */
export interface EvidenceProof {
  run?: number;
  head?: string;
  step_state?: string | null;
  exit?: number | null;
  duration_ms?: number | null;
  confirmed_by?: string;
  at?: number;
  note?: string;
}

export interface EvidenceCriterion {
  id: string;
  text: string;
  kind: "step" | "manual";
  step: string | null;
  command: string | null;
  rev: number;
  state: "open" | "met" | "missed" | "stale" | string;
  reason: string;
  evidence: EvidenceProof | null;
}

export interface EvidenceBlock {
  reason: string;
  criterion?: string;
  state?: string;
  text: string;
}

/** Karte aus `heddle show --json` (Feld `evidence`) bzw. `heddle criterion list --json`. */
export interface Evidence {
  schema: string;
  ticket: string;
  status: string;
  head: string | null;
  tree_dirty: boolean;
  closed?: boolean;
  acceptable: boolean;
  blocked_by: EvidenceBlock[];
  criteria: EvidenceCriterion[];
}
