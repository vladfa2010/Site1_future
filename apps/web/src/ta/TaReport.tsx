import { useEffect, useState } from "react";
import { FileText } from "lucide-react";
import { api } from "@/ta/api";
import { Md } from "./Md";

const ORDER = [
  "market_report.md", "sentiment_report.md", "news_report.md", "fundamentals_report.md",
  "investment_plan.md", "trader_investment_plan.md", "final_trade_decision.md",
];

/** Отчёт прогона: чипы секций + markdown. */
export function TaReport({ ticker, date }: { ticker: string; date: string }) {
  const [files, setFiles] = useState<string[]>([]);
  const [current, setCurrent] = useState<string | null>(null);
  const [body, setBody] = useState<string>("");

  useEffect(() => {
    let stopped = false;
    const load = async () => {
      try {
        const r = await api.runFiles(ticker, date);
        if (stopped) return;
        const names = Object.keys(r.files || {}).filter((f) => f.endsWith(".md"));
        setFiles(names);
        const sorted = [...names].sort((a, b) => (ORDER.indexOf(a) + 99) - (ORDER.indexOf(b) + 99));
        setCurrent((c) => (c && names.includes(c) ? c : sorted[sorted.length - 1] ?? null));
      } catch { /* прогон ещё не пишет файлы */ }
    };
    void load();
    const id = window.setInterval(load, 5000);
    return () => { stopped = true; window.clearInterval(id); };
  }, [ticker, date]);

  useEffect(() => {
    if (!current) { setBody(""); return; }
    let stopped = false;
    api.report(current, ticker, date).then((r) => {
      if (!stopped) setBody(r.content || "Секция ещё не готова");
    }).catch(() => { if (!stopped) setBody("—"); });
    return () => { stopped = true; };
  }, [current, ticker, date]);

  const pretty = (f: string) => f.replace(/_report\.md$/, "").replace(/_/g, " ").replace(".md", "");

  return (
    <div className="rounded-2xl border border-white/10 bg-black/40 backdrop-blur-xl p-5">
      <h2 className="text-lg font-bold text-white mb-3 flex items-center gap-2">
        <FileText size={18} className="text-[#c9ff2a]" /> Отчёт · {ticker}
      </h2>
      {files.length === 0 ? (
        <div className="text-white/40 text-sm">Секции появятся по мере готовности агентов…</div>
      ) : (
        <>
          <div className="flex flex-wrap gap-2 mb-4">
            {[...files].sort((a, b) => (ORDER.indexOf(a) + 99) - (ORDER.indexOf(b) + 99)).map((f) => (
              <button key={f} onClick={() => setCurrent(f)}
                className={"px-3 py-1.5 rounded-full text-xs border transition-colors " +
                  (current === f ? "border-[#c9ff2a] text-[#c9ff2a] bg-[#c9ff2a]/10" : "border-white/15 text-white/60 hover:border-white/40")}>
                {pretty(f)}
              </button>
            ))}
          </div>
          <div className="max-h-[520px] overflow-y-auto pr-2"><Md text={body} /></div>
        </>
      )}
    </div>
  );
}
