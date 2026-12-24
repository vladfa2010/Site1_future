import { useEffect, useState } from "react";
import { api, type FeedEvent, type PerformanceSignal, type TaStatus } from "./api";
import { Md } from "./Md";

const TABS = [
  { key: "feed", label: "Лента" },
  { key: "msglog", label: "Лог агентов" },
  { key: "stdout", label: "Вывод CLI" },
  { key: "history", label: "История решений" },
  { key: "performance", label: "Эффективность" },
] as const;

function feedAgent(node?: string): string {
  const n = String(node || "").split(":")[0];
  const MAP: Record<string, string> = {
    "Market Analyst": "Рыночный", "Sentiment Analyst": "Сентимент",
    "News Analyst": "Новостной", "Fundamentals Analyst": "Фундаментальный", workflow: "Система",
  };
  return MAP[n] || n || "Агент";
}

function summarize(text?: string): string {
  const t = String(text || "").replace(/\s+/g, " ").trim();
  if (!t) return "(пусто)";
  const m = t.match(/^#{1,3}\s*([^:\n]{3,80})/) || t.match(/Latest:\*\*\s*([^|\n]{3,80})/);
  if (m) return m[1].trim() + "…";
  return t.length > 200 ? t.slice(0, 200) + "…" : t;
}

/** Вкладки нижнего яруса: лента событий, лог, CLI, история памяти, эффективность. */
export function TaTabs({ status }: { status: TaStatus | null }) {
  const [tab, setTab] = useState<(typeof TABS)[number]["key"]>("feed");
  const [feed, setFeed] = useState<FeedEvent[]>([]);
  const [history, setHistory] = useState("");
  const [perf, setPerf] = useState<{ total: number; wins: number; signals: PerformanceSignal[] }>({ total: 0, wins: 0, signals: [] });

  const run = status?.run;
  useEffect(() => {
    if (tab !== "feed" || !run) return;
    let stopped = false;
    const load = () => api.events(run.ticker, run.date).then((r) => { if (!stopped) setFeed(r.events ?? []); }).catch(() => {});
    void load();
    const id = window.setInterval(load, 2500);
    return () => { stopped = true; window.clearInterval(id); };
  }, [tab, run?.ticker, run?.date]);

  useEffect(() => {
    if (tab === "history" && !history) api.history().then((r) => setHistory(r.content ?? "")).catch(() => {});
    if (tab === "performance") {
      api.performance().then((r) => {
        const signals = (r.signals ?? []).filter((x) => x.signalPct !== undefined);
        setPerf({
          total: signals.length,
          wins: signals.filter((x) => (x.signalPct ?? 0) > 0).length,
          signals: r.signals ?? [],
        });
      }).catch(() => {});
    }
  }, [tab, history]);

  return (
    <div className="rounded-2xl border border-white/10 bg-black/40 backdrop-blur-xl p-5 mb-5">
      <div className="flex gap-2 flex-wrap mb-4">
        {TABS.map((t) => (
          <button key={t.key} onClick={() => setTab(t.key)}
            className={"px-3 py-1.5 rounded-full text-xs border transition-colors " +
              (tab === t.key ? "border-[#c9ff2a] text-[#c9ff2a] bg-[#c9ff2a]/10" : "border-white/15 text-white/60 hover:border-white/40")}>
            {t.label}
          </button>
        ))}
      </div>

      {tab === "feed" && (
        feed.length === 0 ? <div className="text-white/40 text-sm">События появятся, когда агенты начнут работу…</div> : (
          <div className="space-y-2 max-h-[420px] overflow-y-auto pr-2">
            {feed.slice().reverse().map((e, i) => (
              <div key={i} className="flex gap-3 text-xs">
                <div className="shrink-0 w-24 text-white/35 pt-0.5">{e.ts}</div>
                <div className="min-w-0">
                  <span className="text-[#c9ff2a] font-medium">{feedAgent(e.node)}</span>{" "}
                  {e.kind === "tool_call" ? (
                    <span className="text-white/60">
                      запросил данные
                      {(e.tools ?? []).map((t, ti) => (
                        <div key={ti} className="text-white/40 font-mono text-[10px] mt-0.5">{t.name}({String(t.args ?? "").slice(0, 90)})</div>
                      ))}
                    </span>
                  ) : e.kind === "tool_result" ? (
                    <span className="text-white/50">получено{e.tool ? ` · ${e.tool}` : ""}: {summarize(e.text)}</span>
                  ) : (
                    <span className="text-white/50">«{String(e.text ?? "").slice(0, 320)}»</span>
                  )}
                </div>
              </div>
            ))}
          </div>
        )
      )}

      {tab === "msglog" && (
        <pre className="text-[11px] text-white/60 whitespace-pre-wrap max-h-[420px] overflow-y-auto">
          {status?.msgLog || "—"}
        </pre>
      )}

      {tab === "stdout" && (
        <pre className="text-[11px] text-white/50 whitespace-pre-wrap max-h-[420px] overflow-y-auto">
          {status?.stdout || "—"}
        </pre>
      )}

      {tab === "history" && (
        history ? <div className="max-h-[420px] overflow-y-auto pr-2"><Md text={history.slice(-20000)} /></div>
          : <div className="text-white/40 text-sm">Журнал памяти пуст или панель недоступна</div>
      )}

      {tab === "performance" && (
        <>
          <div className="flex gap-2 mb-3 text-xs">
            <span className="px-2.5 py-1 rounded-full bg-white/5 border border-white/10"><b className="text-white">{perf.total}</b> сигналов</span>
            <span className="px-2.5 py-1 rounded-full bg-white/5 border border-white/10"><b className="text-emerald-400">{perf.wins}</b> в плюс</span>
            <span className="px-2.5 py-1 rounded-full bg-white/5 border border-white/10">винрейт <b className="text-white">{perf.total ? Math.round((100 * perf.wins) / perf.total) : 0}%</b></span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead><tr className="text-white/40 text-left">
                <th className="py-1 pr-3">Дата</th><th className="py-1 pr-3">Тикер</th><th className="py-1 pr-3">Рейтинг</th><th className="py-1">Эффект сигнала</th>
              </tr></thead>
              <tbody>
                {perf.signals.slice(0, 20).map((s2, i) => (
                  <tr key={i} className="border-t border-white/5">
                    <td className="py-1.5 pr-3 text-white/60">{s2.date}</td>
                    <td className="py-1.5 pr-3 font-semibold">{s2.ticker}</td>
                    <td className="py-1.5 pr-3">{s2.rating}</td>
                    <td className={"py-1.5 " + ((s2.signalPct ?? 0) >= 0 ? "text-emerald-400" : "text-red-400")}>
                      {s2.signalPct !== undefined ? `${s2.signalPct}%` : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
