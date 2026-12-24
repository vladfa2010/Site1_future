import { useEffect, useRef, useState } from "react";
import { MessageCircle, Play, Send, Square } from "lucide-react";
import { api } from "@/ta/api";
import { useTaStatus } from "@/ta/useTaStatus";
import { TaSearch } from "@/ta/TaSearch";
import { TaProgress } from "@/ta/TaProgress";
import { TaReport } from "@/ta/TaReport";
import { TaDuel } from "@/ta/TaDuel";
import { TaVerdictDeck } from "@/ta/TaVerdictDeck";
import { TaTabs } from "@/ta/TaTabs";
import { TaArchive } from "@/ta/TaArchive";
import { TaBacktest } from "@/ta/TaBacktest";
import { TaChatDrawer } from "@/ta/TaChatDrawer";

const ANALYSTS = [
  { key: "market", label: "Рыночный" },
  { key: "news", label: "Новостной" },
  { key: "fundamentals", label: "Фундаментальный" },
  { key: "social", label: "Сентимент" },
];

const PROVIDERS = [
  { key: "local", label: "Локально · LM Studio" },
  { key: "kimi", label: "Kimi API" },
  { key: "deepseek", label: "DeepSeek API" },
];

const KIMI_PRESETS = [
  { key: "k3_k26", label: "kimi-k3 (deep) + kimi-k2.6 (quick) — рекомендуется" },
  { key: "k31pro", label: "kimi-k3.1-pro — оба яруса (1M контекст)" },
  { key: "k31hs", label: "kimi-k3.1-pro-highspeed — быстрее в 2–3×" },
  { key: "k3", label: "kimi-k3 — оба яруса" },
  { key: "k26", label: "kimi-k2.6 — оба яруса (дешевле)" },
];
const DS_PRESETS = [
  { key: "pro_flash", label: "deepseek-v4-pro (deep) + deepseek-flash (quick) — рекомендуется" },
  { key: "flash", label: "deepseek-flash — оба яруса (быстро)" },
  { key: "pro", label: "deepseek-v4-pro — оба яруса (максимум)" },
];

/** Страница ИИ-фонда: нативный порт TradingAgents Panel (вертикальный срез №1:
 *  поиск, новый анализ, прогресс с графом, отчёт). Дуэль, чат, архив, бэктест —
 *  следующие срезы. */
export default function AiFund() {
  const { status, offline } = useTaStatus();
  const [ticker, setTicker] = useState("NVDA");
  const [date, setDate] = useState(() => new Date().toLocaleDateString("sv-SE"));
  const [analysts, setAnalysts] = useState<string[]>(["market", "news", "fundamentals", "social"]);
  const [provider, setProvider] = useState("local");
  const [debate, setDebate] = useState(1);
  const [risk, setRisk] = useState(1);
  const [checkpoint, setCheckpoint] = useState(true);
  const [kimiKey, setKimiKey] = useState("");
  const [dsKey, setDsKey] = useState("");
  const [kimiPreset, setKimiPreset] = useState("k3_k26");
  const [dsPreset, setDsPreset] = useState("pro_flash");
  const [keyState, setKeyState] = useState("");
  const [newRun, setNewRun] = useState<string | null>(null);
  const [msg, setMsg] = useState("");
  const [chatOpen, setChatOpen] = useState(false);
  const [pfCash, setPfCash] = useState("");
  const [pfPositions, setPfPositions] = useState("");
  const formRef = useRef<HTMLDivElement>(null);

  const running = status?.state === "running";

  const applySymbol = (symbol: string) => {
    const t = symbol.toUpperCase();
    setTicker(t);
    setDate(new Date().toLocaleDateString("sv-SE"));
    setNewRun(t);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  useEffect(() => {
    api.settings().then((s2) => {
      const parts: string[] = [];
      if (s2.hasKimiKey) parts.push("Kimi " + (s2.kimiKeyTail ?? ""));
      if (s2.hasDeepseekKey) parts.push("DeepSeek " + (s2.deepseekKeyTail ?? ""));
      setKeyState(parts.length ? "ключи на сервере: " + parts.join(", ") : "ключи не заданы");
    }).catch(() => setKeyState(""));
  }, []);

  const saveKey = async (kind: "kimiApiKey" | "deepseekApiKey", value: string) => {
    await api.saveSettings({ [kind]: value });
    setKeyState("ключ сохранён на сервере");
  };

  const startRun = async () => {
    setMsg("");
    try {
      const positions = pfPositions.split("\n").map((l) => l.trim()).filter(Boolean).map((l) => {
        const [t, q, p] = l.split(":").map((x) => x.trim());
        return { ticker: String(t || "").toUpperCase(), quantity: Number(q) || 0, average_price: Number(p) || 0 };
      }).filter((p) => p.ticker && p.quantity > 0);
      const r = await api.run({
        ticker, date, analysts,
        debateRounds: debate, riskRounds: risk, provider,
        apiKey: kimiKey, kimiPreset, dsKey, dsPreset, checkpoint,
        portfolio: positions.length ? { cash: Number(pfCash) || 0, positions } : undefined,
      });
      if (r.error) setMsg(r.error);
      else setNewRun(null);
    } catch (e) {
      setMsg(e instanceof TypeError ? "Панель недоступна: " + (e as Error).message : (e as Error).message);
    }
  };

  const anLabel = (k: string) => ANALYSTS.find((a) => a.key === k)?.label ?? k;

  return (
    <div className="min-h-screen bg-[#101014] text-white pt-6 pb-12 px-4 md:px-8">
      <div className="max-w-[1100px] mx-auto">
        <h1 className="text-2xl font-bold mb-1">ИИ-фонд</h1>
        <p className="text-white/50 text-sm mb-6">
          Мультиагентный анализ рынка · 5 этапов · живой движок TradingAgents Panel
        </p>

        {offline && (
          <div className="rounded-2xl border border-amber-400/40 bg-amber-400/10 p-4 mb-5 text-sm text-amber-300">
            Панель недоступна (http://127.0.0.1:7102) — подними её: node server.js --port 7102
          </div>
        )}

        <TaSearch onApply={applySymbol} />

        {newRun && (
          <div className="rounded-2xl border border-[#c9ff2a]/40 bg-[#c9ff2a]/5 p-5 mb-5">
            <div className="flex flex-wrap items-center gap-4">
              <div>
                <div className="text-[10px] text-white/40 tracking-wider">НОВЫЙ АНАЛИЗ</div>
                <div className="text-2xl font-extrabold text-[#c9ff2a]">{newRun}</div>
              </div>
              <div className="text-white/50 text-xs flex-1 min-w-[220px]">
                аналитики: {analysts.map(anLabel).join(", ")} · дебаты ×{debate} · риск ×{risk} ·{" "}
                {PROVIDERS.find((p) => p.key === provider)?.label} {checkpoint ? "· чекпоинты" : ""} · дата {date}
              </div>
              <div className="flex gap-2 items-center">
                {running
                  ? <span className="text-white/50 text-xs">занято — анализ в работе</span>
                  : (
                    <button onClick={startRun} disabled={!analysts.length}
                      className="flex items-center gap-2 px-5 py-2.5 rounded-full bg-[#c9ff2a] text-black text-sm font-semibold disabled:opacity-40 hover:brightness-110">
                      <Play size={15} /> Запустить анализ
                    </button>
                  )}
                {!running && !analysts.length && (
                  <span className="text-red-400 text-xs">выберите хотя бы одного аналитика в форме</span>
                )}
                <button onClick={() => formRef.current?.scrollIntoView({ behavior: "smooth", block: "center" })}
                  className="px-4 py-2 rounded-full border border-white/20 text-white/70 text-xs hover:border-[#c9ff2a]/60">
                  изменить в форме ↓
                </button>
                <button onClick={() => setNewRun(null)} className="text-white/40 hover:text-white text-lg">✕</button>
              </div>
            </div>
          </div>
        )}

        {status?.run && <TaProgress status={status} onOpenChat={() => setChatOpen(true)} />}
        <TaVerdictDeck onAsk={() => setChatOpen(true)} />
        <TaDuel />
        {status?.run && <TaReport ticker={status.run.ticker} date={status.run.date} />}
        <TaTabs status={status} />
        <TaArchive />
        <TaBacktest status={status} analysts={analysts} provider={provider}
          apiKey={kimiKey} kimiPreset={kimiPreset} dsKey={dsKey} dsPreset={dsPreset} />

        <div ref={formRef} className="rounded-2xl border border-white/10 bg-black/40 backdrop-blur-xl p-5 mt-5">
          <h2 className="text-lg font-bold mb-4">Новый анализ</h2>
          <div className="flex flex-wrap gap-4 items-end">
            <div>
              <label className="block text-xs text-white/45 mb-1">Тикер</label>
              <input value={ticker} onChange={(e) => setTicker(e.target.value.toUpperCase())}
                className="w-32 bg-black/40 border border-white/10 rounded-xl px-3 py-2 text-sm outline-none focus:border-[#c9ff2a]/60" />
            </div>
            <div>
              <label className="block text-xs text-white/45 mb-1">Дата анализа</label>
              <input type="date" value={date} onChange={(e) => setDate(e.target.value)}
                className="bg-black/40 border border-white/10 rounded-xl px-3 py-2 text-sm outline-none focus:border-[#c9ff2a]/60" />
            </div>
            <div>
              <label className="block text-xs text-white/45 mb-1">Аналитики</label>
              <div className="flex gap-3 flex-wrap">
                {ANALYSTS.map((a) => (
                  <label key={a.key} className="flex items-center gap-1.5 text-xs cursor-pointer">
                    <input type="checkbox" checked={analysts.includes(a.key)}
                      onChange={(e) => setAnalysts((prev) => e.target.checked ? [...prev, a.key] : prev.filter((x) => x !== a.key))}
                      className="accent-[#c9ff2a]" />
                    {a.label}
                  </label>
                ))}
              </div>
            </div>
            <div>
              <label className="block text-xs text-white/45 mb-1">Дебаты ×</label>
              <select value={debate} onChange={(e) => setDebate(+e.target.value)}
                className="bg-black/40 border border-white/10 rounded-xl px-2 py-2 text-sm">
                <option value={1}>1</option><option value={2}>2</option><option value={3}>3</option>
              </select>
            </div>
            <div>
              <label className="block text-xs text-white/45 mb-1">Риск ×</label>
              <select value={risk} onChange={(e) => setRisk(+e.target.value)}
                className="bg-black/40 border border-white/10 rounded-xl px-2 py-2 text-sm">
                <option value={1}>1</option><option value={2}>2</option>
              </select>
            </div>
            <div>
              <label className="block text-xs text-white/45 mb-1">Модель</label>
              <select value={provider} onChange={(e) => setProvider(e.target.value)}
                className="bg-black/40 border border-white/10 rounded-xl px-2 py-2 text-sm">
                {PROVIDERS.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
              </select>
            </div>
            {provider === "kimi" && (
              <div>
                <label className="block text-xs text-white/45 mb-1">Пресет Kimi</label>
                <select value={kimiPreset} onChange={(e) => setKimiPreset(e.target.value)}
                  className="bg-black/40 border border-white/10 rounded-xl px-2 py-2 text-sm max-w-[280px]">
                  {KIMI_PRESETS.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
                </select>
              </div>
            )}
            {provider === "deepseek" && (
              <div>
                <label className="block text-xs text-white/45 mb-1">Пресет DeepSeek</label>
                <select value={dsPreset} onChange={(e) => setDsPreset(e.target.value)}
                  className="bg-black/40 border border-white/10 rounded-xl px-2 py-2 text-sm max-w-[280px]">
                  {DS_PRESETS.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
                </select>
              </div>
            )}
            <label className="flex items-center gap-1.5 text-xs cursor-pointer">
              <input type="checkbox" checked={checkpoint} onChange={(e) => setCheckpoint(e.target.checked)} className="accent-[#c9ff2a]" />
              чекпоинты
            </label>
            <div>
              <label className="block text-xs text-white/45 mb-1">Портфель · наличные, $</label>
              <input value={pfCash} onChange={(e) => setPfCash(e.target.value)} placeholder="25000"
                className="w-28 bg-black/40 border border-white/10 rounded-xl px-3 py-2 text-sm outline-none focus:border-[#c9ff2a]/60" />
            </div>
            <div className="flex-1 min-w-[260px]">
              <label className="block text-xs text-white/45 mb-1">Позиции (тикер:количество:средняя, по строкам)</label>
              <textarea value={pfPositions} onChange={(e) => setPfPositions(e.target.value)} rows={2}
                placeholder={"NVDA:120:150.0\nAAPL:50:190.25"}
                className="w-full bg-black/40 border border-white/10 rounded-xl px-3 py-2 text-xs font-mono outline-none focus:border-[#c9ff2a]/60 resize-y" />
            </div>
          </div>
          {(provider === "kimi" || provider === "deepseek") && (
            <div className="flex gap-2 items-center mt-3">
              <input
                type="password"
                value={provider === "kimi" ? kimiKey : dsKey}
                onChange={(e) => (provider === "kimi" ? setKimiKey : setDsKey)(e.target.value)}
                placeholder={provider === "kimi" ? "sk-… Moonshot ключ (пусто — серверный)" : "sk-… DeepSeek ключ (пусто — серверный)"}
                className="w-[300px] bg-black/40 border border-white/10 rounded-xl px-3 py-2 text-sm outline-none focus:border-[#c9ff2a]/60"
              />
              <button onClick={() => void saveKey(provider === "kimi" ? "kimiApiKey" : "deepseekApiKey", provider === "kimi" ? kimiKey : dsKey)}
                className="px-3 py-2 rounded-full border border-white/20 text-white/70 text-xs hover:border-[#c9ff2a]/60">
                сохранить на сервере
              </button>
              {keyState && <span className="text-white/40 text-xs">{keyState}</span>}
            </div>
          )}
          <div className="flex gap-3 mt-4 items-center">
            {running ? (
              <button onClick={() => void api.stop()}
                className="flex items-center gap-2 px-5 py-2.5 rounded-full border border-red-400/50 text-red-400 text-sm hover:bg-red-400/10">
                <Square size={14} /> Остановить
              </button>
            ) : (
              <button onClick={startRun}
                className="flex items-center gap-2 px-5 py-2.5 rounded-full bg-[#c9ff2a] text-black text-sm font-semibold hover:brightness-110">
                <Send size={14} /> Запросить анализ
              </button>
            )}
            {msg && <span className="text-red-400 text-xs">{msg}</span>}
            {status?.resumed && <span className="text-[#c9ff2a] text-xs">возобновлено с чекпоинта</span>}
          </div>
        </div>
        {status?.run && (
          <button onClick={() => setChatOpen(true)}
            className="fixed bottom-6 right-6 z-40 flex items-center gap-2 px-4 py-3 rounded-full bg-[#c9ff2a] text-black text-sm font-semibold shadow-lg hover:brightness-110">
            <MessageCircle size={16} /> Допрос
          </button>
        )}
        <TaChatDrawer status={status} open={chatOpen} onClose={() => setChatOpen(false)} />
      </div>
    </div>
  );
}
