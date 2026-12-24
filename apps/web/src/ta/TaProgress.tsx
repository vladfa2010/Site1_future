import { CircleCheck, CircleDot, Loader2 } from "lucide-react";
import TradingAgentsPipeline from "@/components/TradingAgentsPipeline";
import type { TaStatus } from "@/ta/api";
import { mapStatus } from "@/ta/mapStatus";

const STAGES = [
  { key: "analysts", num: "I", name: "Команда аналитиков" },
  { key: "research", num: "II", name: "Исследователи" },
  { key: "trader", num: "III", name: "Трейдер" },
  { key: "risk", num: "IV", name: "Риск-менеджмент" },
  { key: "pm", num: "V", name: "Портфельный менеджер" },
] as const;

function stageState(s: TaStatus, idx: number, firstOpenIdx: number): "done" | "active" | "idle" {
  if (s.state !== "running") {
    const v = (s.stages as Record<string, unknown>)[["analysts", "research", "trader", "risk", "pm"][idx]];
    const analystsDone = Object.keys(s.stages.analysts || {}).length > 0 &&
      Object.values(s.stages.analysts || {}).every((x) => x === "done");
    const done = v === true || (idx === 0 && analystsDone);
    return done ? "done" : "idle";
  }
  return idx === firstOpenIdx ? "active" : idx < firstOpenIdx ? "done" : "idle";
}

function stageDone(s: TaStatus, idx: number): boolean {
  const v = (s.stages as Record<string, unknown>)[["analysts", "research", "trader", "risk", "pm"][idx]];
  const analystsDone = Object.keys(s.stages.analysts || {}).length > 0 &&
    Object.values(s.stages.analysts || {}).every((x) => x === "done");
  return v === true || (idx === 0 && analystsDone);
}

/** Прогресс прогона: строка статуса, плитки этапов, граф Pipeline. */
export function TaProgress({ status, onOpenChat }: { status: TaStatus; onOpenChat?: () => void }) {
  const run = status.run;
  const mins = run?.startedAt
    ? (((run.finishedAt ?? Date.now()) - run.startedAt) / 60000).toFixed(1)
    : null;
  const stateTxt =
    status.state === "running" ? "выполняется…" :
    status.state === "done" ? "завершён" :
    status.state === "error" ? "ошибка" : "ожидание";
  const provTxt = run?.provider === "kimi" ? "Kimi API" : run?.provider === "deepseek" ? "DeepSeek API" : "локально";
  const provCls = run?.provider === "deepseek" ? "text-orange-400" : "text-[#c9ff2a]";

  return (
    <div className="rounded-2xl border border-white/10 bg-black/40 backdrop-blur-xl p-5 mb-5">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm mb-4">
        <b className="text-white">{run?.ticker}</b>
        <span className="text-white/40">·</span>
        <span className="text-white/60">{run?.date}</span>
        <span className="text-white/40">·</span>
        <span className={provCls}>{provTxt}</span>
        <span className="text-white/40">·</span>
        <span className={status.state === "running" ? "text-amber-400" : status.state === "done" ? "text-emerald-400" : "text-white/60"}>
          {stateTxt}
        </span>
        {mins && <><span className="text-white/40">·</span><span className="text-white/60">{mins} мин</span></>}
        {status.tokens && (
          <><span className="text-white/40">·</span>
          <span className="text-white/60" title={`${status.tokens.calls} вызовов`}>
            токенов: <b className="text-white">{status.tokens.total.toLocaleString("ru-RU")}</b>
          </span></>
        )}
        {run?.error && <span className="text-red-400 text-xs">· {run.error}</span>}
        {status.htmlReport && (
          <><span className="text-white/40">·</span>
          <a className="text-[#c9ff2a] underline" href="http://127.0.0.1:7102/api/full-report" target="_blank" rel="noreferrer">открыть полный HTML-отчёт ↗</a></>
        )}
        {status.state === "running" && status.stallSec && status.stallSec > 600 && (
          <span className="text-amber-400 text-xs">⚠ нет событий {Math.round(status.stallSec / 60)} мин — похоже на зависание</span>
        )}
      </div>

      <div className="grid grid-cols-2 md:grid-cols-5 gap-3 mb-5">
        {(() => {
          const firstOpen = STAGES.findIndex((_, i) => !stageDone(status, i));
          return STAGES.map((st, i) => {
          const stt = stageState(status, i, firstOpen === -1 ? STAGES.length : firstOpen);
          return (
            <div key={st.key}
              className={"rounded-2xl border p-3 transition-colors " +
                (stt === "done" ? "border-emerald-400/40 bg-emerald-400/5"
                  : stt === "active" ? "border-amber-400/50 bg-amber-400/5"
                  : "border-white/10 bg-black/30")}>
              <div className="text-[10px] text-white/40 tracking-wider">ЭТАП {st.num}</div>
              <div className={"text-[13px] font-semibold mt-0.5 " + (stt === "done" ? "text-emerald-400" : "text-white")}>
                {st.name}
              </div>
              <div className="mt-2 flex items-center gap-1.5 text-[11px]">
                {stt === "done" && <><CircleCheck size={13} className="text-emerald-400" /><span className="text-emerald-400">готово</span></>}
                {stt === "active" && <><Loader2 size={13} className="text-amber-400 animate-spin" /><span className="text-amber-400">работает</span></>}
                {stt === "idle" && <><CircleDot size={13} className="text-white/30" /><span className="text-white/30">ожидание</span></>}
              </div>
            </div>
          );
          });
        })()}
      </div>

      <TradingAgentsPipeline state={mapStatus(status)} selected={status.run?.analysts} />
      {onOpenChat && (
        <button onClick={onOpenChat}
          className="mt-4 px-4 py-2 rounded-full border border-[#c9ff2a]/40 text-[#c9ff2a] text-xs hover:bg-[#c9ff2a]/10">
          💬 Допросить агентов
        </button>
      )}
    </div>
  );
}
