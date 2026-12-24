import { useEffect, useState } from "react";
import { Check, Split, X } from "lucide-react";
import { api, type PendingVerdict } from "./api";

const CHOICES = [
  { key: "agree", label: "Согласиться", hint: "ваш результат = результат системы", Icon: Check },
  { key: "against", label: "Пойти против", hint: "зеркальный исход", Icon: X },
  { key: "partial", label: "Частично", hint: "половинный объём = ½ эффекта", Icon: Split },
];

/** Карусель «Требует решения»: карточки прогонов без зафиксированного выбора. */
export function TaVerdictDeck({ onAsk }: { onAsk?: () => void }) {
  const [cards, setCards] = useState<PendingVerdict[]>([]);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    let stopped = false;
    const dismissed = new Set<string>(JSON.parse(localStorage.getItem("ta-vdismiss") ?? "[]") as string[]);
    const load = () => api.pendingVerdicts().then((r) => {
      if (stopped) return;
      setCards((r.pending ?? []).filter((c) => !dismissed.has(c.ticker + "|" + c.date)));
    }).catch(() => {});
    void load();
    const id = window.setInterval(load, 30000);
    return () => { stopped = true; window.clearInterval(id); };
  }, []);

  if (!cards.length) return null;

  const dismiss = (c: PendingVerdict) => {
    const key = c.ticker + "|" + c.date;
    const arr = JSON.parse(localStorage.getItem("ta-vdismiss") ?? "[]") as string[];
    localStorage.setItem("ta-vdismiss", JSON.stringify([...arr, key]));
    setCards((prev) => prev.filter((x) => !(x.ticker === c.ticker && x.date === c.date)));
  };

  const choose = async (c: PendingVerdict, choice: string) => {
    setBusy(c.ticker + c.date + choice);
    await api.submitVerdict({ ticker: c.ticker, date: c.date, choice, rating: c.rating }).catch(() => {});
    setCards((prev) => prev.filter((x) => !(x.ticker === c.ticker && x.date === c.date)));
    setBusy(null);
  };

  return (
    <div className="mb-5">
      <h2 className="text-lg font-bold mb-3">Требует решения · {cards.length}</h2>
      <div className="grid md:grid-cols-2 gap-4">
        {cards.map((c) => (
          <div key={c.ticker + c.date} className="rounded-2xl border border-white/10 bg-black/40 backdrop-blur-xl p-4">
            <div className="flex items-baseline gap-3 mb-2">
              <b className="text-white">{c.ticker}</b>
              <span className="text-white/50 text-xs">{c.date}</span>
              <span className={"px-2 py-0.5 rounded-full text-[11px] " + (c.bearish ? "bg-red-400/15 text-red-400" : /sell|underweight/i.test(c.rating) ? "bg-red-400/15 text-red-400" : "bg-emerald-400/15 text-emerald-400")}>{c.rating}</span>
            </div>
            <div className="text-[10px] tracking-wider text-white/40 mb-1">ПРЕДЛОЖЕНИЕ СИСТЕМЫ</div>
            <p className="text-xs text-white/60 leading-relaxed mb-3 line-clamp-3">«{c.proposal.slice(0, 220)}»</p>
            {c.levels.length > 0 && (
              <div className="flex flex-wrap gap-1.5 mb-3">
                {c.levels.slice(0, 5).map((l, i) => (
                  <span key={i} className="px-2 py-0.5 rounded-full bg-white/5 border border-white/10 text-[11px] text-white/70">${l}</span>
                ))}
              </div>
            )}
            <div className="flex gap-2 flex-wrap items-center">
              {onAsk && (
                <button onClick={onAsk} title="Спросить менеджера перед выбором"
                  className="px-3 py-1.5 rounded-full text-xs border border-white/15 text-white/50 hover:border-[#c9ff2a]/50">💬 Спросить</button>
              )}
              {CHOICES.map(({ key, label, hint, Icon }) => (
                <button
                  key={key}
                  disabled={busy !== null}
                  title={hint}
                  onClick={() => void choose(c, key)}
                  className={"flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs border transition-colors disabled:opacity-40 " +
                    (key === "agree" ? "border-emerald-400/50 text-emerald-400 hover:bg-emerald-400/10"
                      : key === "against" ? "border-red-400/50 text-red-400 hover:bg-red-400/10"
                      : "border-amber-400/50 text-amber-400 hover:bg-amber-400/10")}
                >
                  <Icon size={12} /> {label}
                </button>
              ))}
              <button onClick={() => dismiss(c)} title="Скрыть без выбора"
                className="ml-auto text-white/30 hover:text-white/70 text-sm">✕</button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
