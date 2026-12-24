import { useEffect, useState } from "react";
import { api, type VerdictRound } from "./api";

/** Статичный SVG-график кривой дуэли (без зависимостей: zoom/скролл/перекрестье отключены by design). */
function DuelCurve({ data }: { data: Array<{ n: number; sys: number; usr: number }> }) {
  if (data.length < 2) return null;
  const W = 720, H = 220, L = 46, Rr = 12, T = 8, B = 22;
  const vals = data.flatMap((d) => [d.sys, d.usr]);
  const min = Math.min(0, ...vals), max = Math.max(0, ...vals);
  const span = max - min || 1;
  const x = (i: number) => L + (i / Math.max(1, data.length - 1)) * (W - L - Rr);
  const y = (v: number) => T + (1 - (v - min) / span) * (H - T - B);
  const step = (key: "sys" | "usr") =>
    data.map((d, i) => `${i === 0 ? "M" : "L"} ${x(i).toFixed(1)} ${y(d[key]).toFixed(1)}`).join(" ");
  const ticks = [min, (min + max) / 2, max].map((v) => +v.toFixed(1));
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-[220px]" role="img" aria-label="Кривая накопленного эффекта">
      {[0.25, 0.5, 0.75].map((f) => (
        <line key={f} x1={L} x2={W - Rr} y1={T + f * (H - T - B)} y2={T + f * (H - T - B)} stroke="#1F2937" strokeWidth="1" />
      ))}
      {y(0) > T && y(0) < H - B && <line x1={L} x2={W - Rr} y1={y(0)} y2={y(0)} stroke="#374151" strokeWidth="1" />}
      {ticks.map((t) => (
        <text key={t} x={L - 6} y={y(t) + 3} textAnchor="end" fontSize="10" fill="#6B7280">{t}</text>
      ))}
      {data.map((d, i) => (i % Math.ceil(data.length / 8) === 0 ? (
        <text key={i} x={x(i)} y={H - 6} textAnchor="middle" fontSize="10" fill="#6B7280">{d.n}</text>
      ) : null))}
      <path d={step("usr")} fill="none" stroke="#A78BFA" strokeWidth="2" strokeLinejoin="round" />
      <path d={step("sys")} fill="none" stroke="#c9ff2a" strokeWidth="2" strokeLinejoin="round" />
    </svg>
  );
}

/** Дуэль «ИИ vs Клиент»: счёт, кривая накопленного эффекта, таблица раундов. */
export function TaDuel() {
  const [data, setData] = useState<{ score?: { system: number; user: number }; verdicts: VerdictRound[] }>({ verdicts: [] });

  useEffect(() => {
    let stopped = false;
    const load = () => api.verdicts().then((r) => { if (!stopped) setData({ score: r.score, verdicts: (r.verdicts ?? []).filter((v) => v.systemPct !== undefined) }); }).catch(() => {});
    void load();
    const id = window.setInterval(load, 30000);
    return () => { stopped = true; window.clearInterval(id); };
  }, []);

  const rounds = [...data.verdicts].sort((a, b) => new Date(a.ts ?? 0).getTime() - new Date(b.ts ?? 0).getTime());
  if (!rounds.length && !data.score) return null;

  const sys = rounds.map((r) => r.systemPct ?? 0);
  const usr = rounds.map((r) => r.userPct ?? 0);
  const cum = (arr: number[]) => arr.reduce<number[]>((acc, v, i) => [...acc, (acc[i - 1] ?? 0) + v], []);
  const curve = cum(sys).map((v, i) => ({ n: i + 1, sys: +v.toFixed(2), usr: +((cum(usr)[i] ?? 0)).toFixed(2) }));
  const sum = (arr: number[]) => +arr.reduce((a, b) => a + b, 0).toFixed(2);
  const last = <T,>(arr: T[]) => arr[arr.length - 1];

  return (
    <div className="rounded-2xl border border-white/10 bg-black/40 backdrop-blur-xl p-5 mb-5">
      <h2 className="text-lg font-bold mb-4">Дуэль · ИИ vs Клиент — {data.score?.system ?? 0} : {data.score?.user ?? 0}</h2>
      <div className="grid md:grid-cols-2 gap-4 mb-4">
        <div className="rounded-2xl border border-[#c9ff2a]/40 bg-[#c9ff2a]/5 p-4">
          <div className="text-[10px] tracking-wider text-white/40">ИИ (СИСТЕМА)</div>
          <div className="text-3xl font-extrabold text-[#c9ff2a]">{sum(sys)}%</div>
          <div className="text-xs text-white/50 mt-1">очков: {sys.length} · побед: {data.score?.system ?? 0}/{rounds.length} · среднее: {(sys.reduce((a, b) => a + b, 0) / (sys.length || 1)).toFixed(2)}%</div>
        </div>
        <div className="rounded-2xl border border-purple-400/40 bg-purple-400/5 p-4">
          <div className="text-[10px] tracking-wider text-white/40">КЛИЕНТ (ВЫ)</div>
          <div className="text-3xl font-extrabold text-purple-400">{sum(usr)}%</div>
          <div className="text-xs text-white/50 mt-1">очков: {usr.length} · побед: {data.score?.user ?? 0}/{rounds.length} · среднее: {(usr.reduce((a, b) => a + b, 0) / (usr.length || 1)).toFixed(2)}%</div>
        </div>
      </div>
      {curve.length > 1 && (
        <div className="mb-4"><DuelCurve data={curve} /></div>
      )}
      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead>
            <tr className="text-white/40 text-left">
              <th className="py-1 pr-3">Тикер</th><th className="py-1 pr-3">Дата</th><th className="py-1 pr-3">Рейтинг</th>
              <th className="py-1 pr-3">Выбор</th><th className="py-1 pr-3">ИИ</th><th className="py-1 pr-3">Вы</th><th className="py-1">Статус</th>
            </tr>
          </thead>
          <tbody>
            {rounds.slice().reverse().map((r, i) => (
              <tr key={i} className="border-t border-white/5">
                <td className="py-1.5 pr-3 font-semibold">{r.ticker}</td>
                <td className="py-1.5 pr-3 text-white/60">{r.date}</td>
                <td className="py-1.5 pr-3">{r.rating}</td>
                <td className="py-1.5 pr-3">{{ agree: "согласен", against: "против", partial: "частично" }[r.choice] ?? r.choice}</td>
                <td className={"py-1.5 pr-3 " + ((r.systemPct ?? 0) >= 0 ? "text-emerald-400" : "text-red-400")}>{r.systemPct}%</td>
                <td className={"py-1.5 pr-3 " + ((r.userPct ?? 0) >= 0 ? "text-emerald-400" : "text-red-400")}>{r.userPct}%</td>
                <td className="py-1.5 text-white/50">{r.trade?.status === "open" ? "открыта" : r.trade?.status ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="text-white/35 text-[11px] mt-2">кривая накопленного эффекта по раундам · «частично» = ½ объёма · последний раунд: {last(rounds)?.ticker ?? "—"}</div>
    </div>
  );
}
