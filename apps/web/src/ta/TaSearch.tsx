import { useEffect, useRef, useState } from "react";
import { Globe, Landmark, Search, TrendingDown, TrendingUp } from "lucide-react";
import { api, type SuggestQuote, type TapeItem } from "@/ta/api";

/** Поисковая строка ИИ-фонда: департамент (мир/Россия), подсказки, лента котировок. */
export function TaSearch({ onApply }: { onApply: (symbol: string) => void }) {
  const [dept, setDept] = useState<"world" | "ru">(() =>
    (localStorage.getItem("ta-dept") as "world" | "ru") || "world"
  );
  const [q, setQ] = useState("");
  const [sugg, setSugg] = useState<SuggestQuote[]>([]);
  const [tape, setTape] = useState<TapeItem[]>([]);
  const [freshAt, setFreshAt] = useState<number | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const tRef = useRef<number | null>(null);

  useEffect(() => {
    localStorage.setItem("ta-dept", dept);
  }, [dept]);

  useEffect(() => {
    let stopped = false;
    const load = async () => {
      try {
        const t = await api.tape();
        if (!stopped) {
          setTape(t.items ?? []);
          setFreshAt(t.freshAt ?? null);
        }
      } catch { /* панель недоступна — лента молчит */ }
    };
    void load();
    const id = window.setInterval(load, 60000);
    return () => { stopped = true; window.clearInterval(id); };
  }, [dept]);

  useEffect(() => {
    if (tRef.current) window.clearTimeout(tRef.current);
    const query = q.trim();
    if (query.length < 1) { setSugg([]); return; }
    let stale = false;
    tRef.current = window.setTimeout(async () => {
      try {
        const r = await api.suggest(query, dept);
        if (!stale) setSugg(r.quotes ?? []);
      } catch { if (!stale) setSugg([]); }
    }, 250);
    return () => { stale = true; if (tRef.current) window.clearTimeout(tRef.current); };
  }, [q, dept]);

  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (!boxRef.current?.contains(e.target as Node)) setSugg([]);
    };
    document.addEventListener("click", close);
    return () => document.removeEventListener("click", close);
  }, []);

  const [finamToken, setFinamToken] = useState("");
  const [finamState, setFinamState] = useState("");
  useEffect(() => {
    if (dept !== "ru") return;
    api.settings().then((s2) => { if (s2.hasFinamToken) setFinamState("токен сохранён (…" + (s2.finamTokenTail ?? "") + ")"); }).catch(() => {});
  }, [dept]);

  const age = (ts: number) => {
    const h = Math.floor((Date.now() - ts) / 3600000);
    if (h < 1) return "сейчас";
    if (h < 24) return `${h} ч`;
    return new Date(ts).toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit" });
  };

  return (
    <div className="rounded-2xl border border-white/10 bg-black/40 backdrop-blur-xl p-5 mb-5">
      <div className="flex gap-2 items-center mb-4 flex-wrap">
        <button
          onClick={() => setDept("world")}
          className={"px-3 py-1.5 rounded-full text-xs border transition-colors flex items-center gap-1.5 " +
            (dept === "world" ? "border-[#c9ff2a] text-[#c9ff2a] bg-[#c9ff2a]/10" : "border-white/15 text-white/50 hover:border-white/40")}
        >
          <Globe size={13} /> Мировой департамент
        </button>
        <button
          onClick={() => setDept("ru")}
          className={"px-3 py-1.5 rounded-full text-xs border transition-colors flex items-center gap-1.5 " +
            (dept === "ru" ? "border-[#c9ff2a] text-[#c9ff2a] bg-[#c9ff2a]/10" : "border-white/15 text-white/50 hover:border-white/40")}
        >
          <Landmark size={13} /> Российский департамент
        </button>
        <span className="text-white/35 text-[11px] ml-auto">
          {dept === "ru" ? "данные Finam · MOEX" : "данные Yahoo Finance"}
        </span>
      </div>

      {dept === "ru" && (
        <div className="flex gap-2 items-center mb-3 flex-wrap">
          <input type="password" value={finamToken} onChange={(e) => setFinamToken(e.target.value)}
            placeholder="Токен Finam Trade API (api.finam.ru → личный кабинет)"
            className="w-[340px] bg-black/40 border border-white/10 rounded-xl px-3 py-2 text-xs outline-none focus:border-[#c9ff2a]/60" />
          <button onClick={() => void api.saveSettings({ finamToken }).then(() => setFinamState(finamToken ? "токен сохранён" : "токен удалён"))}
            className="px-3 py-2 rounded-full border border-white/20 text-white/70 text-xs hover:border-[#c9ff2a]/60">сохранить</button>
          {finamState && <span className="text-white/40 text-xs">{finamState}</span>}
        </div>
      )}
      <div className="relative" ref={boxRef}>
        <div className="relative">
          <Search size={16} className="absolute left-4 top-1/2 -translate-y-1/2 text-white/40" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && q.trim()) { onApply(q.trim().split(/[\s,]+/)[0]); setSugg([]); setQ(""); }
              if (e.key === "Escape") setSugg([]);
            }}
            placeholder="Тикер или компания — NVDA, 0700.HK, BTC-USD, Сбербанк…"
            className="w-full bg-black/40 border border-white/10 rounded-full pl-11 pr-4 py-3 text-sm outline-none focus:border-[#c9ff2a]/60"
          />
        </div>
        {sugg.length > 0 && (
          <div className="absolute z-50 left-0 right-0 top-full mt-2 rounded-2xl border border-white/10 bg-[#0e121c]/95 backdrop-blur-xl overflow-hidden shadow-2xl">
            {sugg.map((x) => (
              <div
                key={x.symbol}
                onClick={() => { onApply(x.symbol); setSugg([]); setQ(""); }}
                className="px-4 py-2.5 flex items-baseline gap-3 cursor-pointer hover:bg-white/5"
              >
                <b className="text-[#c9ff2a] text-sm">{x.symbol}</b>
                <span className="text-sm text-white/80 truncate">{x.name}</span>
                <span className="text-[11px] text-white/35 ml-auto">{x.exch}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      {tape.length > 0 && (
        <div className="mt-3 pt-3 border-t border-white/10 overflow-hidden">
          <div className="flex gap-6 whitespace-nowrap overflow-x-auto text-sm [scrollbar-width:none]">
            {tape.map((x) => {
              const up = x.changePct >= 0;
              const label: Record<string, string> = { "^GSPC": "S&P 500", "^IXIC": "NASDAQ", "^DJI": "DJI" };
              return (
                <button key={x.symbol} onClick={() => onApply(x.symbol)} className="flex items-center gap-2 shrink-0 hover:opacity-80">
                  <span className="text-white/60">{label[x.symbol] || x.symbol}</span>
                  <span className="text-white">{x.price}</span>
                  <span className={up ? "text-emerald-400" : "text-red-400"}>
                    {up ? <TrendingUp size={12} className="inline" /> : <TrendingDown size={12} className="inline" />} {up ? "+" : ""}{x.changePct}%
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
      <div className="text-white/35 text-[11px] mt-2">
        {freshAt ? `цены обновлены · ${age(freshAt)} · ` : ""}Enter — подготовить новый анализ по настройкам формы ниже
      </div>
    </div>
  );
}
