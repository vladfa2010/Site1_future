import { useEffect, useRef, useState } from "react";
import { Globe, NotebookText, Send, X } from "lucide-react";
import { api, type ChatMessage, type TaStatus } from "./api";
import { Md } from "./Md";

const AGENTS: Array<[string, string]> = [
  ["pm", "Портфельный менеджер"], ["manager", "Руководитель дебатов"],
  ["bull", "Бычий исследователь"], ["bear", "Медвежий исследователь"],
  ["trader", "Трейдер"],
  ["risk_aggressive", "Риск · агрессивный"], ["risk_neutral", "Риск · нейтральный"],
  ["risk_conservative", "Риск · консервативный"],
  ["market", "Рыночный аналитик"], ["news", "Новостной аналитик"],
  ["fundamentals", "Фундаментальный аналитик"], ["social", "Сентимент-аналитик"],
];
const ANALYST_KEYS = ["market", "news", "fundamentals", "social"];
const REPORT_FILE: Record<string, string> = {
  market: "market_report.md", social: "sentiment_report.md", news: "news_report.md",
  fundamentals: "fundamentals_report.md", bull: "investment_plan.md", bear: "investment_plan.md",
  manager: "investment_plan.md", trader: "trader_investment_plan.md",
  risk_aggressive: "final_trade_decision.md", risk_neutral: "final_trade_decision.md",
  risk_conservative: "final_trade_decision.md", pm: "final_trade_decision.md",
};
const CHIPS: Array<[string, string]> = [
  ["Цена", "Какая сейчас цена {T} и динамика за неделю? Проверь get_quote."],
  ["Новости", "Что нового по {T} за последние дни? Возьми заголовки через get_news."],
  ["Инсайдеры", "Проверь свежие сделки инсайдеров по {T} — get_insider_transactions."],
  ["Макро", "Какая макрофон сейчас? Возьми vix и yield_curve через get_macro_indicators."],
  ["Снимок", "Дай проверенный снимок рынка {T}: последнее закрытие и ключевые индикаторы — get_verified_market_snapshot."],
  ["Индикаторы", "Посчитай для {T} rsi и macd через get_indicators."],
  ["Фундаментал", "Обнови фундаментальную картину по {T} через get_fundamentals."],
  ["P&L", "Сверь последний квартальный отчёт P&L {T} — get_income_statement."],
  ["Баланс", "Как выглядит баланс {T} сейчас? get_balance_sheet."],
  ["Кэшфлоу", "Проверь денежный поток {T} — get_cashflow."],
  ["Polymarket", "Что рынки событий говорят про крипторегулирование? get_prediction_markets."],
  ["Мир", "Что в глобальных новостях за 3 дня? get_global_news."],
  ["Свечи", "Покажи свежие свечи {T} за последний месяц — get_stock_data."],
];

type ChatItem =
  | { kind: "sys"; text: string }
  | { kind: "user" | "agent"; text: string }
  | { kind: "report"; head: string; text: string }
  | { kind: "notes"; head: string; text: string };

/** Drawer допроса агента: персона, история с сервера, инструменты, заметки. */
export function TaChatDrawer({
  status, open, onClose,
}: { status: TaStatus | null; open: boolean; onClose: () => void }) {
  const run = status?.run;
  const [agent, setAgent] = useState("pm");
  const [provider, setProvider] = useState<"local" | "kimi" | "deepseek">("kimi");
  const [items, setItems] = useState<ChatItem[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [meta, setMeta] = useState("");
  const tokensRef = useRef(0);
  const bodyRef = useRef<HTMLDivElement>(null);
  const messagesRef = useRef<ChatMessage[]>([]);

  const presence = (): { label: string; cls: string } => {
    if (!run) return { label: "○ нет прогона", cls: "text-white/40" };
    const done =
      agent === "pm" ? !!status?.stages.pm :
      agent === "trader" ? !!status?.stages.trader :
      agent.startsWith("risk_") ? !!status?.stages.risk :
      ["bull", "bear", "manager"].includes(agent) ? !!status?.stages.research :
      status?.stages.analysts?.[agent] === "done";
    if (done) return { label: "● в сети · отчёт готов", cls: "text-emerald-400" };
    if (status?.state === "running") return { label: "⏳ на совещании…", cls: "text-amber-400" };
    return { label: "○ отчёта нет", cls: "text-white/40" };
  };

  // открытие: персональный отчёт + серверная история
  useEffect(() => {
    if (!open || !run) return;
    const ticker = run.ticker, date = run.date;
    setItems([{ kind: "sys", text: `Допрос агента · ${ticker} · ${date}` }]);
    messagesRef.current = [];
    const file = REPORT_FILE[agent];
    if (file) {
      api.report(file, ticker, date).then((r) => {
        const content = r.content;
        if (content && !r.error) setItems((prev) => [...prev, { kind: "report", head: `📄 Мой отчёт · ${file.replace(/_report\.md$/, "").replace(/_/g, " ")}`, text: content.slice(0, 4500) }]);
      }).catch(() => {});
      void 0;
    }
    api.chatHistory(ticker, date, agent).then((r) => {
      const msgs = (r.messages ?? []).filter((m) => m.role === "user" || m.role === "assistant");
      messagesRef.current = msgs.map((m) => ({ role: m.role, content: m.content }));
      setItems((prev) => [...prev, ...msgs.map((m) => ({ kind: m.role === "user" ? "user" : "agent", text: m.content }) as ChatItem)]);
    }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, agent, run?.ticker, run?.date]);

  useEffect(() => {
    bodyRef.current?.scrollTo({ top: bodyRef.current.scrollHeight });
  }, [items]);

  if (!open) return null;
  const pr = presence();

  const send = async (text: string) => {
    const t = text.trim();
    if (!t || !run || busy) return;
    setInput("");
    setBusy(true);
    const t0 = Date.now();
    setItems((prev) => [...prev, { kind: "user", text: t }]);
    messagesRef.current = [...messagesRef.current, { role: "user", content: t }];
    const attempt = async (): Promise<void> => {
      const r = await api.chat({
        ticker: run.ticker, date: run.date, agent,
        messages: messagesRef.current.slice(-12), provider,
      });
      if (r.preparing) {
        setItems((prev) => [...prev, { kind: "sys", text: r.message ?? "персона готовится…" }]);
        await new Promise((res) => setTimeout(res, 30000));
        return attempt();
      }
      if (r.error || !r.reply) {
        setItems((prev) => [...prev, { kind: "sys", text: "Ошибка: " + (r.error ?? "пустой ответ") }]);
        return;
      }
      messagesRef.current = [...messagesRef.current, { role: "assistant", content: r.reply }];
      setItems((prev) => [...prev, { kind: "agent", text: r.reply! }]);
      const replies = messagesRef.current.filter((m) => m.role === "assistant").length;
      tokensRef.current += r.usage?.total ?? 0;
      setMeta(`${r.usedTools?.length ? "🌐 " + r.usedTools.join(", ") + " · " : ""}${r.model} · ответ за ${((Date.now() - t0) / 1000).toFixed(1)} с` +
        (r.usage ? ` · ${r.usage.total.toLocaleString("ru-RU")} ток` + (replies > 1 ? ` (всего ${tokensRef.current.toLocaleString("ru-RU")})` : "") : ""));
    };
    try { await attempt(); } catch (e) {
      setItems((prev) => [...prev, { kind: "sys", text: "Сбой связи: " + (e as Error).message }]);
    } finally { setBusy(false); }
  };

  const notes = async () => {
    if (!run) return;
    setItems((prev) => [...prev, { kind: "sys", text: "ищу рабочие заметки…" }]);
    try {
      const r = await api.agentNotes(run.ticker, run.date, agent);
      if (r.notes) setItems((prev) => [...prev.slice(0, -1), { kind: "notes", head: "📝 Мои рабочие заметки", text: r.notes! }]);
      else setItems((prev) => [...prev.slice(0, -1), { kind: "sys", text: r.reason ?? "заметок не нашлось" }]);
    } catch { setItems((prev) => [...prev.slice(0, -1), { kind: "sys", text: "не удалось загрузить заметки" }]); }
  };

  return (
    <div className="fixed inset-y-0 right-0 w-full max-w-[400px] z-50 flex flex-col bg-[#0b0f16]/95 backdrop-blur-2xl border-l border-white/10">
      <div className="flex items-center gap-2 p-4 border-b border-white/10">
        <select value={agent} onChange={(e) => setAgent(e.target.value)}
          className="flex-1 bg-black/40 border border-white/10 rounded-xl px-2 py-2 text-sm outline-none">
          {AGENTS.map(([k, n]) => <option key={k} value={k}>{n}</option>)}
        </select>
        <button onClick={onClose} className="text-white/40 hover:text-white"><X size={18} /></button>
      </div>
      <div className="px-4 py-2 border-b border-white/10 flex items-center gap-2 text-[11px]">
        <span className={pr.cls}>{pr.label}</span>
        <span className="ml-auto" />
        {(["local", "kimi", "deepseek"] as const).map((p) => (
          <button key={p} onClick={() => setProvider(p)}
            className={"px-2 py-1 rounded-full border " + (provider === p ? "border-[#c9ff2a] text-[#c9ff2a]" : "border-white/15 text-white/50")}>
            {p === "local" ? "Локально" : p === "kimi" ? "Kimi" : "DeepSeek"}
          </button>
        ))}
      </div>
      {meta && <div className="px-4 py-1.5 text-[11px] text-white/40 border-b border-white/10">{meta}</div>}
      <div ref={bodyRef} className="flex-1 overflow-y-auto p-4 space-y-2.5 overscroll-contain">
        {items.map((it, i) =>
          it.kind === "sys" ? (
            <div key={i} className="text-center text-[11px] text-white/40">{it.text}</div>
          ) : it.kind === "report" || it.kind === "notes" ? (
            <div key={i} className="rounded-2xl border border-white/10 bg-black/30 p-3 max-h-[300px] overflow-y-auto">
              <div className="text-[11px] font-semibold text-white/50 mb-2">{it.head}</div>
              {it.kind === "notes"
                ? <pre className="text-[11px] text-white/60 whitespace-pre-wrap">{it.text}</pre>
                : <Md text={it.text} />}
            </div>
          ) : (
            <div key={i} className={"max-w-[85%] rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed " +
              (it.kind === "user"
                ? "ml-auto bg-[#c9ff2a]/15 border border-[#c9ff2a]/30 rounded-br-md"
                : "bg-white/5 border border-white/10 rounded-bl-md")}>
              {it.kind === "agent" ? <Md text={it.text} /> : it.text}
            </div>
          )
        )}
        {busy && <div className="text-center text-[11px] text-white/40">думает…</div>}
      </div>
      <div className="p-3 border-t border-white/10">
        <div className="flex flex-wrap gap-1.5 mb-2">
          {CHIPS.map(([label, tpl]) => (
            <button key={label} onClick={() => setInput(tpl.replace("{T}", run?.ticker ?? ""))}
              className="px-2.5 py-1 rounded-full text-[11px] border border-[#c9ff2a]/30 text-[#c9ff2a] hover:bg-[#c9ff2a]/10">
              {label}
            </button>
          ))}
        </div>
        <div className="flex gap-2">
          <input value={input} onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") void send(input); }}
            placeholder="Спросите агента…"
            className="flex-1 bg-black/40 border border-white/10 rounded-full px-4 py-2.5 text-sm outline-none focus:border-[#c9ff2a]/60" />
          <button onClick={() => void notes()} title="Рабочие заметки агента"
            className="px-3 rounded-full border border-white/15 text-white/60 hover:border-[#c9ff2a]/60"><NotebookText size={15} /></button>
          <button onClick={() => void send(input)} disabled={busy}
            className="px-4 rounded-full bg-[#c9ff2a] text-black hover:brightness-110 disabled:opacity-40"><Send size={15} /></button>
        </div>
        <div className="text-[10px] text-white/30 mt-1.5 flex items-center gap-1"><Globe size={10} /> агент может вызывать инструменты для свежих данных</div>
      </div>
    </div>
  );
}

export const TA_AGENT_KEYS = AGENTS.map(([k]) => k);
export const TA_ANALYST_KEYS = ANALYST_KEYS;
