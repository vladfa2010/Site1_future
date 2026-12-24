import { useMemo } from "react";
import Pipeline, { type PipelineIcon, type PipelineNode } from "@/components/react-bits/pipeline";

/** Реальное состояние прогона TradingAgents (маппится на Pipeline). */
export interface AgentsRunState {
  analysts: Record<"market" | "social" | "news" | "fundamentals", "done" | "pending">;
  research: boolean;
  trader: boolean;
  risk: boolean;
  pm: boolean;
  running: boolean;
  debateRounds?: number;
  riskRounds?: number;
}

const IDLE: AgentsRunState = {
  analysts: { market: "pending", social: "pending", news: "pending", fundamentals: "pending" },
  research: false,
  trader: false,
  risk: false,
  pm: false,
  running: false,
};

const ANALYST_META: Array<{ key: keyof AgentsRunState["analysts"]; title: string; icon: PipelineIcon; done: string }> = [
  { key: "market", title: "Рыночный", icon: "search", done: "✓ отчёт готов" },
  { key: "news", title: "Новостной", icon: "globe", done: "✓ отчёт готов" },
  { key: "fundamentals", title: "Фундаментальный", icon: "database", done: "✓ отчёт готов" },
  { key: "social", title: "Сентимент", icon: "chat", done: "✓ отчёт готов" },
];

/**
 * Граф этапов TradingAgents в стиле React Bits Pipeline.
 * Живые статусы через nodeStates (патч компонента): автоплей выключен,
 * состояния узлов приходят из пропсов. Акцент PULSE #c9ff2a, тёмная тема.
 */
export function TradingAgentsPipeline({ state, selected }: { state?: AgentsRunState; selected?: string[] }) {
  const s = state ?? IDLE;
  const meta = selected?.length ? ANALYST_META.filter((a) => selected.includes(a.key)) : ANALYST_META;
  const allAnalystsDone = meta.every((a) => s.analysts[a.key] === "done");

  const { nodes, nodeStates } = useMemo(() => {
    const nodeStates: Record<string, "idle" | "running" | "done"> = {};
    const analystNodes: PipelineNode[] = meta.map((a) => {
      const done = s.analysts[a.key] === "done";
      const running = !done && s.running;
      nodeStates[`analyst-${a.key}`] = done ? "done" : running ? "running" : "idle";
      return {
        id: `analyst-${a.key}`,
        title: a.title,
        icon: a.icon,
        description: "ожидание",
        runningText: "анализ…",
        status: a.done,
      };
    });

    const stageState = (done: boolean, active: boolean) =>
      done ? "done" : active ? "running" : "idle";

    nodeStates.debates = stageState(s.research, s.running && allAnalystsDone);
    nodeStates.trader = stageState(s.trader, s.running && s.research);
    nodeStates.risk = stageState(s.risk, s.running && s.trader);
    nodeStates.pm = stageState(s.pm, s.running && s.risk);

    const nodes: PipelineNode[] = [
      ...analystNodes,
      {
        id: "debates",
        title: "Дебаты исследователей",
        icon: "branch",
        description: "бычий ⚔ медвежий",
        runningText: s.debateRounds ? `раунд ${s.debateRounds}` : "спорят…",
        status: "✓ вердикт менеджера дебатов",
      },
      {
        id: "trader",
        title: "Трейдер",
        icon: "bolt",
        description: "составляет план",
        runningText: "планирует…",
        status: "✓ план готов",
      },
      {
        id: "risk",
        title: "Риск-дебаты",
        icon: "shield",
        description: "3 аналитика спорят",
        runningText: s.riskRounds ? `раунд ${s.riskRounds}` : "оценивают…",
        status: "✓ оценка готова",
      },
      {
        id: "pm",
        title: "Портф. менеджер",
        icon: "check",
        description: "вердикт",
        runningText: "решает…",
        status: "✓ решение",
      },
    ];
    return { nodes, nodeStates };
  }, [s, allAnalystsDone, meta]);

  // 4 аналитика → дебаты → трейдер → риск → менеджер; дебаты ждут всех аналитиков
  const edges: [string, string][] = [
    ...meta.map((a) => [`analyst-${a.key}`, "debates"] as [string, string]),
    ["debates", "trader"],
    ["trader", "risk"],
    ["risk", "pm"],
  ];

  return (
    <Pipeline
      nodes={nodes}
      edges={edges}
      nodeStates={nodeStates}
      theme="dark"
      accentColor="#c9ff2a"
      autoplay={false}
      loop={false}
      beam
      grid
      interactive
    />
  );
}

export default TradingAgentsPipeline;
