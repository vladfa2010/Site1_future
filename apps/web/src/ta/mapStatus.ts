import type { AgentsRunState } from "@/components/TradingAgentsPipeline";
import type { TaStatus } from "./api";

/** /api/status панели → состояние для графа этапов. */
export function mapStatus(s: TaStatus | null): AgentsRunState {
  const a = s?.stages?.analysts ?? {};
  const bool = (v?: boolean) => !!v;
  return {
    analysts: {
      market: a.market === "done" ? "done" : "pending",
      social: a.social === "done" ? "done" : "pending",
      news: a.news === "done" ? "done" : "pending",
      fundamentals: a.fundamentals === "done" ? "done" : "pending",
    },
    research: bool(s?.stages?.research),
    trader: bool(s?.stages?.trader),
    risk: bool(s?.stages?.risk),
    pm: bool(s?.stages?.pm),
    running: s?.state === "running",
    debateRounds: s?.progress?.debate_rounds || undefined,
    riskRounds: s?.progress?.risk_rounds || undefined,
  };
}
