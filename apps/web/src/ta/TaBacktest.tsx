import { useState } from "react";
import { FlaskConical } from "lucide-react";
import { api } from "./api";
import type { TaStatus } from "./api";

/** Бэктест по сетке дат: форма + прогресс ячеек из статуса. */
export function TaBacktest({ status, analysts, provider, apiKey, kimiPreset, dsKey, dsPreset }: {
  status: TaStatus | null;
  analysts: string[]; provider: string; apiKey?: string; kimiPreset?: string; dsKey?: string; dsPreset?: string;
}) {
  const [tickers, setTickers] = useState("NVDA");
  const [start, setStart] = useState(() => new Date(Date.now() - 30 * 864e5).toLocaleDateString("sv-SE"));
  const [end, setEnd] = useState(() => new Date().toLocaleDateString("sv-SE"));
  const [every, setEvery] = useState(7);
  const [msg, setMsg] = useState("");

  const isBt = status?.run?.runType === "backtest";
  const cells = isBt ? (status.run as { cells?: { done: number; total: number } }).cells : null;

  const submit = async () => {
    setMsg("");
    try {
      const r = await api.backtest({
        tickers, start, end, every,
        analysts, provider, apiKey, kimiPreset, dsKey, dsPreset,
      });
      if (r.error) setMsg(r.error);
    } catch (e) {
      setMsg("Панель недоступна: " + (e as Error).message);
    }
  };

  return (
    <div className="rounded-2xl border border-white/10 bg-black/40 backdrop-blur-xl p-5">
      <h2 className="text-lg font-bold mb-3 flex items-center gap-2"><FlaskConical size={18} className="text-[#c9ff2a]" /> Бэктест по сетке дат</h2>
      <div className="flex flex-wrap gap-3 items-end">
        <div>
          <label className="block text-xs text-white/45 mb-1">Тикеры (до 5)</label>
          <input value={tickers} onChange={(e) => setTickers(e.target.value)}
            className="w-44 bg-black/40 border border-white/10 rounded-xl px-3 py-2 text-sm outline-none focus:border-[#c9ff2a]/60" />
        </div>
        <div>
          <label className="block text-xs text-white/45 mb-1">Старт</label>
          <input type="date" value={start} onChange={(e) => setStart(e.target.value)}
            className="bg-black/40 border border-white/10 rounded-xl px-3 py-2 text-sm outline-none focus:border-[#c9ff2a]/60" />
        </div>
        <div>
          <label className="block text-xs text-white/45 mb-1">Конец</label>
          <input type="date" value={end} onChange={(e) => setEnd(e.target.value)}
            className="bg-black/40 border border-white/10 rounded-xl px-3 py-2 text-sm outline-none focus:border-[#c9ff2a]/60" />
        </div>
        <div>
          <label className="block text-xs text-white/45 mb-1">Шаг, дней</label>
          <select value={every} onChange={(e) => setEvery(+e.target.value)}
            className="bg-black/40 border border-white/10 rounded-xl px-2 py-2 text-sm">
            <option value={3}>3</option><option value={7}>7</option><option value={14}>14</option>
          </select>
        </div>
        <button onClick={() => void submit()}
          className="px-5 py-2.5 rounded-full bg-[#c9ff2a] text-black text-sm font-semibold hover:brightness-110">
          Запустить бэктест
        </button>
        {msg && <span className="text-red-400 text-xs">{msg}</span>}
      </div>
      {cells && (
        <div className="mt-3 text-sm text-white/70">
          Прогресс: <b className="text-white">{cells.done}</b> из <b className="text-white">{cells.total}</b> ячеек
          ({cells.total ? Math.round((100 * cells.done) / cells.total) : 0}%)
          <div className="h-1.5 rounded-full bg-white/10 mt-2 overflow-hidden">
            <div className="h-full bg-[#c9ff2a] transition-all" style={{ width: `${cells.total ? (100 * cells.done) / cells.total : 0}%` }} />
          </div>
        </div>
      )}
      <p className="text-white/35 text-[11px] mt-3">
        Каждая ячейка — полный 5-этапный прогон с point-in-time данными · общий слот с анализом · прерванную сетку CLI продолжает --run-id
      </p>
    </div>
  );
}
