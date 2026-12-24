import { useEffect, useState } from "react";
import { Archive } from "lucide-react";
import { api } from "./api";
import { Md } from "./Md";

interface RunRow { ticker: string; date: string; mtime?: number; hasDecision?: boolean; hasHtml?: boolean }

/** Архив прогонов: таблица + встроенный просмотрщик отчёта. */
export function TaArchive() {
  const [runs, setRuns] = useState<RunRow[]>([]);
  const [view, setView] = useState<RunRow | null>(null);
  const [files, setFiles] = useState<string[]>([]);
  const [current, setCurrent] = useState<string | null>(null);
  const [body, setBody] = useState("");

  useEffect(() => {
    let stopped = false;
    const load = () => api.runs().then((r) => { if (!stopped) setRuns(r.runs ?? []); }).catch(() => {});
    void load();
    const id = window.setInterval(load, 30000);
    return () => { stopped = true; window.clearInterval(id); };
  }, []);

  useEffect(() => {
    if (!view) return;
    api.runFiles(view.ticker, view.date).then((r) => {
      const names = Object.keys(r.files || {}).filter((f) => f.endsWith(".md"));
      setFiles(names);
      setCurrent((c) => (c && names.includes(c) ? c : names[names.length - 1] ?? null));
    }).catch(() => { setFiles([]); });
  }, [view]);

  useEffect(() => {
    if (!view || !current) { setBody(""); return; }
    api.report(current, view.ticker, view.date).then((r) => setBody(r.content ?? "—")).catch(() => setBody("—"));
  }, [view, current]);

  const pretty = (f: string) => f.replace(/_report\.md$/, "").replace(/_/g, " ").replace(".md", "");

  return (
    <div className="rounded-2xl border border-white/10 bg-black/40 backdrop-blur-xl p-5 mb-5">
      <h2 className="text-lg font-bold mb-3 flex items-center gap-2"><Archive size={18} className="text-[#c9ff2a]" /> Архив</h2>
      {runs.length === 0 ? <div className="text-white/40 text-sm">Архив пуст</div> : (
        <div className="overflow-x-auto mb-3">
          <table className="w-full text-xs">
            <thead><tr className="text-white/40 text-left">
              <th className="py-1 pr-3">Тикер</th><th className="py-1 pr-3">Дата</th><th className="py-1 pr-3">Статус</th><th className="py-1"></th>
            </tr></thead>
            <tbody>
              {runs.slice(0, 15).map((r, i) => (
                <tr key={i} className="border-t border-white/5">
                  <td className="py-2 pr-3 font-semibold">{r.ticker}</td>
                  <td className="py-2 pr-3 text-white/60">{r.date}</td>
                  <td className={"py-2 pr-3 " + (r.hasDecision ? "text-emerald-400" : "text-amber-400")}>
                    {r.hasDecision ? "решение готово" : "без решения"}
                  </td>
                  <td className="py-2">
                    <button onClick={() => setView(view?.ticker === r.ticker && view?.date === r.date ? null : r)}
                      className="px-3 py-1 rounded-full border border-white/15 text-white/60 hover:border-[#c9ff2a]/60">
                      {view?.ticker === r.ticker && view?.date === r.date ? "скрыть" : "открыть"}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {view && (
        <div className="border-t border-white/10 pt-3">
          <div className="text-xs text-white/50 mb-2">Просмотр архива: <b className="text-white">{view.ticker}</b> · {view.date}</div>
          {files.length === 0 ? <div className="text-white/40 text-xs">Секций нет — прогон не дошёл до отчётов</div> : (
            <>
              <div className="flex flex-wrap gap-1.5 mb-2">
                {files.map((f) => (
                  <button key={f} onClick={() => setCurrent(f)}
                    className={"px-2.5 py-1 rounded-full text-[11px] border " +
                      (current === f ? "border-[#c9ff2a] text-[#c9ff2a]" : "border-white/15 text-white/60")}>
                    {pretty(f)}
                  </button>
                ))}
              </div>
              <div className="max-h-[380px] overflow-y-auto pr-2"><Md text={body} /></div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
