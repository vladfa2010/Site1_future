/** Типизированный клиент к TradingAgents Panel (engine остаётся на panel server). */
export const PANEL_BASE: string =
  (import.meta.env.VITE_TA_PANEL_URL as string | undefined) ?? "http://127.0.0.1:7102";

async function j<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(PANEL_BASE + path, init);
  if (!r.ok) {
    let detail = `${r.status}`;
    try { detail = ((await r.json()) as { error?: string }).error ?? detail; } catch { /* не JSON */ }
    throw new Error(detail);
  }
  return (await r.json()) as T;
}

export interface TaStatus {
  state: "running" | "done" | "error" | "idle";
  stallSec: number | null;
  stages: {
    analysts: Record<string, "done" | "pending">;
    research: boolean;
    trader: boolean;
    risk: boolean;
    pm: boolean;
  };
  progress?: { debate_rounds?: number; risk_rounds?: number } | null;
  tokens?: { total: number; calls: number } | null;
  msgLog?: string;
  stdout?: string;
  htmlReport?: boolean;
  run?: {
    ticker: string;
    date: string;
    state?: string;
    provider?: string;
    runType?: string;
    analysts?: string[];
    startedAt?: number;
    finishedAt?: number | null;
    error?: string | null;
  } | null;
  files?: Record<string, { size: number }>;
  resumed?: boolean;
}

export interface SuggestQuote {
  symbol: string;
  name: string;
  exch: string;
}

export interface TapeItem {
  symbol: string;
  price: number;
  changePct: number;
}

export interface RunBody {
  ticker: string;
  date: string;
  analysts: string[];
  debateRounds: number;
  riskRounds: number;
  provider: string;
  apiKey?: string;
  kimiPreset?: string;
  dsKey?: string;
  dsPreset?: string;
  checkpoint?: boolean;
  portfolio?: { cash: number; positions: Array<{ ticker: string; quantity: number; average_price: number }> };
}

export interface TaSettings {
  hasKimiKey?: boolean; kimiKeyTail?: string | null;
  hasDeepseekKey?: boolean; deepseekKeyTail?: string | null;
  hasFinamToken?: boolean; finamTokenTail?: string | null;
}

export const api = {
  status: () => j<TaStatus>("/api/status"),
  settings: () => j<TaSettings>("/api/settings"),
  saveSettings: (body: Record<string, string>) =>
    j<{ ok?: boolean }>("/api/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  suggest: (q: string, dept: string) =>
    j<{ quotes?: SuggestQuote[] }>(`/api/suggest?q=${encodeURIComponent(q)}&dept=${dept}`),
  tape: () => j<{ items?: TapeItem[]; freshAt?: number | null }>("/api/tape"),
  run: (body: RunBody) =>
    j<{ ok?: boolean; error?: string }>("/api/run", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  stop: () => j<{ ok?: boolean }>("/api/stop", { method: "POST" }),
  runFiles: (ticker: string, date: string) =>
    j<{ files?: Record<string, unknown> }>(
      `/api/run-files?ticker=${encodeURIComponent(ticker)}&date=${encodeURIComponent(date)}`
    ),
  report: (file: string, ticker?: string, date?: string) => {
    const p = new URLSearchParams({ file });
    if (ticker) p.set("ticker", ticker);
    if (date) p.set("date", date);
    return j<{ content?: string; error?: string }>(`/api/report?${p.toString()}`);
  },
  verdicts: () => j<{ score?: { system: number; user: number }; verdicts?: VerdictRound[] }>("/api/verdicts"),
  pendingVerdicts: () => j<{ pending?: PendingVerdict[] }>("/api/verdict/pending"),
  submitVerdict: (body: { ticker: string; date: string; choice: string; rating: string }) =>
    j<{ ok?: boolean; error?: string }>("/api/verdict", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  chat: (body: Record<string, unknown>) =>
    j<{ reply?: string; model?: string; usage?: { total: number } | null; usedTools?: string[]; error?: string; preparing?: boolean; message?: string }>(
      "/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  chatHistory: (ticker: string, date: string, agent: string) =>
    j<{ messages?: ChatMessage[]; toolUse?: Record<string, { at: number; count: number }> }>(
      `/api/chat-history?ticker=${encodeURIComponent(ticker)}&date=${encodeURIComponent(date)}&agent=${encodeURIComponent(agent)}`),
  agentNotes: (ticker: string, date: string, agent: string) =>
    j<{ notes?: string | null; reason?: string }>(
      `/api/agent-notes?ticker=${encodeURIComponent(ticker)}&date=${encodeURIComponent(date)}&agent=${encodeURIComponent(agent)}`),
  runs: () => j<{ runs?: Array<{ ticker: string; date: string; mtime?: number; hasDecision?: boolean; hasHtml?: boolean }> }>("/api/runs"),
  events: (ticker?: string, date?: string) => {
    const p = new URLSearchParams();
    if (ticker) p.set("ticker", ticker);
    if (date) p.set("date", date);
    return j<{ events?: FeedEvent[] }>(`/api/events?${p.toString()}`);
  },
  history: () => j<{ content?: string }>("/api/history"),
  performance: () =>
    j<{ summary?: { total: number; wins: number }; signals?: PerformanceSignal[] }>("/api/performance"),
  backtest: (body: Record<string, unknown>) =>
    j<{ ok?: boolean; error?: string }>("/api/backtest", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    }),
};

export interface VerdictRound {
  ticker: string; date: string; choice: string; rating: string; price?: number; now?: number; ts?: string;
  systemPct?: number; userPct?: number;
  trade?: { effectPct: number; status: string; exitPrice?: number } | null;
}

export interface PendingVerdict {
  ticker: string; date: string; rating: string; proposal: string; levels: number[];
  bearish: boolean; existing?: unknown;
}

export interface ChatMessage { role: string; content: string; ts?: number; model?: string }

export interface FeedEvent {
  ts?: string; node?: string; kind?: string; text?: string; tool?: string;
  tools?: Array<{ name: string; args?: string }>;
}

export interface PerformanceSignal {
  date: string; ticker: string; rating: string; signalPct?: number; days?: number;
}
