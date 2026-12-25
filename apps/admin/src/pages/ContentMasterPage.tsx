import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import { api, apiFetch, ApiError } from '../api';
import { RichTextEditor } from '../components/RichTextEditor';
import AiSlopPanel from '../components/AiSlopPanel';
import MediaPickerModal from '../components/MediaPickerModal';
import { sanitizeArticleHtml } from '../lib/sanitize';
import { stripHtml } from '@newinvest/db/text-utils';

/**
 * ContentMaster — AI-редактор для быстрого производства черновиков.
 * Сценарий: вставить текст или ссылку → дать инструкцию → получить рерайт →
 * выбрать тип → раскрываются параметры → «Создать черновик» → редактор.
 * ТЗ-13: сессии персистентны (история не теряется), ответ стримится (SSE),
 * в сессии модель видит предыдущие ходы.
 */

interface FactItem { claim: string; status: string; comment: string }
interface Source { title: string; url: string; snippet: string }
interface Usage { promptTokens: number; completionTokens: number; totalTokens: number }
interface RewriteResult {
  title: string;
  html?: string;
  excerpt: string;
  mock: boolean;
  sourceUrl: string | null;
  summary?: string;
  report?: FactItem[];
  sources?: Source[];
  sessionId?: number;
  truncated?: boolean;
  usage?: Usage | null;
}

interface ChatMsg {
  role: 'user' | 'assistant';
  instruction: string;
  result?: RewriteResult;
}

interface SessionListItem { id: number; title: string; mode: string; updatedAt: string; messageCount: number }
interface StoredMessage { id: number; role: string; instruction: string; resultJson: string | null }

interface Opt { id: number; label: string }

/** Контекст генерации полей: в автомате — свежие значения из результата рерайта
 *  (state ещё не перерендерился, читать его из замыкания нельзя), в ручном режиме — undefined. */
interface FillCtx { plain: string; title: string; type: string; excerpt: string; thesis: string; metaDescription: string }
interface FillTexts { title: string | null; excerpt: string | null; meta: string | null; thesis: string | null }

/** Явные значения для createDraft (автомат); undefined-поля читаются из state формы. */
interface DraftOverrides {
  type?: string;
  title?: string;
  contentHtml?: string;
  excerpt?: string;
  thesis?: string;
  metaDescription?: string;
  sourceUrl?: string;
  coverMediaId?: number | null;
  trendIds?: number[];
  companyIds?: number[];
  tickerIds?: number[];
  counters?: { likes: number; shares: number; views: number };
}

const TYPES = [
  { value: 'novost', label: 'Новость' },
  { value: 'sobytie', label: 'Событие' },
  { value: 'ideya', label: 'Идея' },
  { value: 'analitika', label: 'Аналитика' },
  { value: 'interesnoe', label: 'Интересное' },
  { value: 'video', label: 'Видео' },
  { value: 'trend', label: 'Тренд' },
] as const;

const RU_TO_LAT: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y',
  к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f',
  х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
};

/** Заголовок → slug (кириллица транслитом, как везде на платформе). */
function slugify(title: string): string {
  if (!title) return '';
  return title
    .toLowerCase()
    .split('')
    .map((ch) => RU_TO_LAT[ch] ?? ch)
    .join('')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || 'novyj-material';
}

/** SSE-клиент для /rewrite?stream=true: meta → delta* → done | error.
 *  fetch + ReadableStream, т.к. EventSource не умеет Authorization-заголовок. */
async function streamRewrite(
  body: Record<string, unknown>,
  onDelta: (text: string) => void,
): Promise<RewriteResult> {
  // apiFetch: на 401 — модалка повторного входа и повтор запроса (тело JSON
  // не расходуется, стрим читаем только после проверки статуса)
  const res = await apiFetch('/admin/content-master/rewrite', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...body, stream: true }),
  });
  if (!res.ok || !res.body) {
    const errBody = await res.json().catch(() => ({}));
    throw new ApiError(res.status, errBody);
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let meta: Record<string, unknown> = {};
  let done: RewriteResult | null = null;
  for (;;) {
    const { done: eof, value } = await reader.read();
    if (eof) break;
    buf += dec.decode(value, { stream: true });
    let sep: number;
    while ((sep = buf.indexOf('\n\n')) >= 0) {
      const raw = buf.slice(0, sep);
      buf = buf.slice(sep + 2);
      const line = raw.split('\n').find((l) => l.startsWith('data: '));
      if (!line) continue;
      const evt = JSON.parse(line.slice(6)) as { type?: string; text?: string; message?: string } & RewriteResult;
      if (evt.type === 'meta') meta = evt as unknown as Record<string, unknown>;
      else if (evt.type === 'delta') onDelta(evt.text ?? '');
      else if (evt.type === 'done') done = evt;
      else if (evt.type === 'error') throw new Error(evt.message ?? 'Ошибка стрима');
    }
  }
  if (!done) throw new Error('Поток закрыт без результата');
  // meta приходит до done — подтягиваем поля, которых может не быть в done
  return { ...meta, ...done } as unknown as RewriteResult;
}

/** Тег-инпут с автодополнением: ввод → дроплист → Enter добавляет.
 *  onCreate: если передан — в дроплисте строка «+ создать «X»», Enter на пустом списке тоже создаёт. */
function TagInput({ label, value, onChange, fetchOptions, placeholder, onCreate }: {
  label: string;
  value: Opt[];
  onChange: (o: Opt[]) => void;
  fetchOptions: (q: string) => Promise<Opt[]>;
  placeholder: string;
  onCreate?: (name: string) => Promise<Opt | null>;
}) {
  const [q, setQ] = useState('');
  const [opts, setOpts] = useState<Opt[]>([]);
  const [open, setOpen] = useState(false);
  const [focused, setFocused] = useState(false);
  const [creating, setCreating] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastQ = useRef<string | null>(null);

  // автодополнение: ТОЛЬКО в фокусе и ТОЛЬКО при реальном изменении текста —
  // иначе дроплист висит сразу и пересобирается после выбора (не даёт вводить)
  useEffect(() => {
    if (!focused) { lastQ.current = null; return; }
    if (lastQ.current === q) return;
    lastQ.current = q;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      fetchOptions(q.trim())
        .then((list) => {
          setOpts(list.slice(0, 8));
          // список пуст — но если есть onCreate, дроплист всё равно показываем (строка создания)
          setOpen(list.length > 0 || Boolean(onCreate && q.trim()));
        })
        .catch(() => { setOpts([]); setOpen(false); });
    }, 200);
    return () => { if (timer.current) clearTimeout(timer.current); };
  }, [q, focused]); // eslint-disable-line react-hooks/exhaustive-deps

  const add = (o: Opt) => {
    onChange([...value, o]);
    setQ('');
    lastQ.current = ''; // сброс текста ≠ изменение запроса — список не пересобираем
    setOpen(false);
  };

  // создание доступно, когда введён текст и нет ТОЧНОГО совпадения в дроплисте
  const exactHit = opts.some((o) => o.label.toLowerCase() === q.trim().toLowerCase());
  const canCreate = Boolean(onCreate && q.trim() && !creating && !exactHit);
  const create = async () => {
    if (!canCreate || !onCreate) return;
    setCreating(true);
    try {
      const opt = await onCreate(q.trim());
      if (opt) add(opt);
    } finally {
      setCreating(false);
    }
  };

  const visibleOpts = opts.filter((o) => !value.some((v) => v.id === o.id));

  return (
    <div className="relative">
      <span className="label">{label}</span>
      <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-950 px-2 py-1.5">
        {value.map((o) => (
          <span key={o.id} className="flex items-center gap-1 rounded-full bg-zinc-800 px-2.5 py-0.5 text-xs text-zinc-200">
            {o.label}
            <button type="button" onClick={() => onChange(value.filter((v) => v.id !== o.id))} className="text-zinc-500 hover:text-red-400">×</button>
          </span>
        ))}
        <input
          className="min-w-32 flex-1 bg-transparent px-1 py-1 text-sm outline-none"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onFocus={() => { setFocused(true); }}
          onBlur={() => { setTimeout(() => { setOpen(false); setFocused(false); }, 150); }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              if (opts[0]) add(opts[0]);
              else if (canCreate) void create();
            }
          }}
          placeholder={placeholder}
        />
      </div>
      {open && (visibleOpts.length > 0 || canCreate) && (
        <ul className="absolute z-10 mt-1 w-full rounded-lg border border-zinc-700 bg-zinc-900 py-1 shadow-lg">
          {canCreate && (
            <li>
              <button type="button" onMouseDown={(e) => { e.preventDefault(); void create(); }} className="w-full px-3 py-1.5 text-left text-sm text-[#beff00] hover:bg-zinc-800">
                {creating ? 'Создаём…' : `+ создать «${q.trim()}»`}
              </button>
            </li>
          )}
          {visibleOpts.map((o) => (
            <li key={o.id}>
              <button type="button" onMouseDown={(e) => { e.preventDefault(); add(o); }} className="w-full px-3 py-1.5 text-left text-sm hover:bg-zinc-800">
                {o.label}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default function ContentMasterPage() {
  const [messages, setMessages] = useState<ChatMsg[]>([]);
  const [source, setSource] = useState('');
  const [instruction, setInstruction] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [active, setActive] = useState<RewriteResult | null>(null);
  const [mode, setMode] = useState<'rewrite' | 'factcheck'>('rewrite');
  const [search, setSearch] = useState(false);
  const [streamText, setStreamText] = useState(''); // живой текст стрима (ТЗ-13)

  // «⚡ Автомат»: фактчек → статья → поля → черновик одной кнопкой.
  // Пауза при спорных фактах — продолжение только по решению автора.
  type AutoStage = 'factcheck' | 'article' | 'fields' | 'draft';
  const AUTO_STAGES: { key: AutoStage; label: string }[] = [
    { key: 'factcheck', label: 'проверка фактов' },
    { key: 'article', label: 'статья' },
    { key: 'fields', label: 'заполнение полей' },
    { key: 'draft', label: 'черновик' },
  ];
  const [autoStage, setAutoStage] = useState<AutoStage | null>(null);
  const [autoTypeSel, setAutoTypeSel] = useState<string>('novost');
  const [autoExcluded, setAutoExcluded] = useState<FactItem[]>([]); // спорные утверждения — исключены автоматически, показываем для сведения
  // контрольные точки для возобновления после сбоя (network error): последний пройденный шаг и его результат
  const [autoCheckpoint, setAutoCheckpoint] = useState<'factcheck' | 'article' | null>(null);
  const [autoArticle, setAutoArticle] = useState<RewriteResult | null>(null);
  const [autoLinks, setAutoLinks] = useState<{ trends: Opt[]; companies: Opt[]; tickers: Opt[] } | null>(null);
  const [autoHelpOpen, setAutoHelpOpen] = useState(false); // «?» — пояснение к автомату

  // сессии (ТЗ-13)
  const [sessionId, setSessionId] = useState<number | null>(null);
  const [sessions, setSessions] = useState<SessionListItem[]>([]);
  const [loadingSession, setLoadingSession] = useState(false);

  // параметры черновика
  const [type, setType] = useState<string>('');
  const [contentHtml, setContentHtml] = useState(''); // тело черновика — редактируется прямо здесь
  // предложенные AI связи (автоизвлечение после ответа)
  const [suggested, setSuggested] = useState<{ trends: Opt[]; companies: Opt[]; tickers: Opt[]; unknown: string[]; mock: boolean } | null>(null);
  const [sugBusy, setSugBusy] = useState(false);
  const [title, setTitle] = useState('');
  const [slug, setSlug] = useState('');
  const [slugTouched, setSlugTouched] = useState(false);
  const [excerpt, setExcerpt] = useState('');
  const [thesis, setThesis] = useState('');
  const [sourceUrl, setSourceUrl] = useState('');
  const [videoUrl, setVideoUrl] = useState('');
  const [accessLevel, setAccessLevel] = useState('public');
  const [trends, setTrends] = useState<Opt[]>([]);
  const [companies, setCompanies] = useState<Opt[]>([]);
  const [tickers, setTickers] = useState<Opt[]>([]);
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<{ id: number; label: string; link: string } | null>(null);

  // ИИ-дозаполнение полей черновика (2026-11-17): те же эндпоинты, что в редакторе статьи
  const [metaDescription, setMetaDescription] = useState('');
  const [titleVariants, setTitleVariants] = useState<string[] | null>(null);
  const [aiBusy, setAiBusy] = useState<string | null>(null); // какая именно кнопка сейчас работает
  const [aiNotice, setAiNotice] = useState<string | null>(null);
  const [coverMediaId, setCoverMediaId] = useState<number | null>(null); // уйдёт в POST при создании
  const [coverPreview, setCoverPreview] = useState<string | null>(null);
  const [genPrompt, setGenPrompt] = useState('');
  const [promptCopied, setPromptCopied] = useState(false);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Промпт обложки в буфер обмена — удобнее, чем выделять текст в textarea вручную. */
  const copyGenPrompt = async () => {
    if (!genPrompt.trim()) return;
    try {
      await navigator.clipboard.writeText(genPrompt.trim());
      setPromptCopied(true);
      if (copyTimer.current) clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setPromptCopied(false), 1500);
    } catch {
      setError('Не удалось скопировать — выделите текст в поле вручную');
    }
  };
  const [coverMock, setCoverMock] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false); // выбор обложки из медиатеки
  const [coverUploadBusy, setCoverUploadBusy] = useState(false); // ТЗ-17: загрузка обложки с диска
  const coverFileRef = useRef<HTMLInputElement>(null);
  // стартовая докрутка лайков/репостов (2026-11-17) — PATCH-ом после создания черновика
  const [likesBaseOffset, setLikesBaseOffset] = useState('0');
  const [sharesBaseOffset, setSharesBaseOffset] = useState('0');
  // просмотры: стартовые + автодокрутка (2026-11-18) — паритет с редактором статьи (ТЗ-03)
  const [viewsBaseOffset, setViewsBaseOffset] = useState('0');
  const [bumpEnabled, setBumpEnabled] = useState(false);
  const [bumpEveryHours, setBumpEveryHours] = useState('24');
  const [bumpMin, setBumpMin] = useState('1');
  const [bumpMax, setBumpMax] = useState('3');

  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [messages, streamText]);

  const autoSlug = useMemo(() => slugify(title), [title]);
  const effectiveSlug = slugTouched ? slug : autoSlug;

  const refreshSessions = async () => {
    try {
      const d = await api<{ sessions: SessionListItem[] }>('/admin/content-master/sessions');
      setSessions(d.sessions);
    } catch { /* список сессий — некритично */ }
  };
  useEffect(() => { void refreshSessions(); }, []);

  const resetWorkspace = () => {
    setMessages([]);
    setSource('');
    setActive(null);
    setSessionId(null);
    setCreated(null);
    setStreamText('');
    setTitleVariants(null);
    setMetaDescription('');
    setCoverMediaId(null);
    setCoverPreview(null);
    setGenPrompt('');
    setAiNotice(null);
    setLikesBaseOffset('0');
    setSharesBaseOffset('0');
    setViewsBaseOffset('0');
    setBumpEnabled(false);
    setBumpEveryHours('24');
    setBumpMin('1');
    setBumpMax('3');
  };

  const applyResult = (res: RewriteResult) => {
    setActive(res);
    // factcheck-ответ не содержит title — иначе undefined уходит в slugify → краш рендера
    setTitle(res.title ?? '');
    setExcerpt(res.excerpt ?? '');
    setContentHtml(res.html ?? (res.summary ? `<p>${res.summary}</p>` : '')); // фактчек без html — итог в тело
    setSlugTouched(false);
    setSlug('');
    // источник в черновик: сначала sourceUrl результата, иначе первый найденный (ТЗ-13 ф.4.2)
    setSourceUrl(res.sourceUrl ?? res.sources?.[0]?.url ?? '');
    setCreated(null);
  };

  const extractEntities = async (text: string): Promise<{ trends: Opt[]; companies: Opt[]; tickers: Opt[] } | null> => {
    if (text.trim().length < 50) { setSuggested(null); return null; }
    setSugBusy(true);
    try {
      const r = await api<{ trends: { id: number; name: string }[]; companies: { id: number; name: string }[]; tickers: { id: number; symbol: string }[]; unknown: string[]; mock: boolean }>(
        '/admin/content-master/extract',
        { method: 'POST', body: JSON.stringify({ text: text.slice(0, 20_000) }) },
      );
      // сервер отдаёт name/symbol, чипсы/теги живут на label — маппим здесь
      const mapped = {
        trends: r.trends.map((t) => ({ id: t.id, label: t.name })),
        companies: r.companies.map((c) => ({ id: c.id, label: c.name })),
        tickers: r.tickers.map((t) => ({ id: t.id, label: t.symbol })),
        unknown: r.unknown,
        mock: r.mock,
      };
      setSuggested(mapped);
      return { trends: mapped.trends, companies: mapped.companies, tickers: mapped.tickers };
    } catch {
      setSuggested(null); // извлечение — удобство, не критично: молча пропускаем
      return null;
    } finally {
      setSugBusy(false);
    }
  };

  /** Человекочитаемое сообщение ошибки API (тело ответа важнее технического «API 409: …»). */
  const errMsg = (e: unknown, fallback: string): string =>
    e instanceof ApiError && (e.body as { error?: string } | null)?.error
      ? String((e.body as { error?: string }).error)
      : e instanceof Error ? e.message : fallback;

  /** Создание компании из инпута связей или чипсы unknown. Ошибки (409 «slug уже есть» и пр.) — на экран. */
  const createUnknownCompany = async (name: string): Promise<Opt | null> => {
    try {
      const res = await api<{ company: { id: number; name: string } }>('/companies', {
        method: 'POST',
        body: JSON.stringify({ name, slug: slugify(name) || `c${Date.now()}` }),
      });
      const opt: Opt = { id: res.company.id, label: res.company.name };
      setCompanies((prev) => (prev.some((c) => c.id === opt.id) ? prev : [...prev, opt]));
      setSuggested((prev) => prev ? { ...prev, unknown: prev.unknown.filter((u) => u !== name) } : prev);
      return opt;
    } catch (e) {
      setError(errMsg(e, 'Не удалось создать компанию'));
      return null;
    }
  };

  /** Создание тренда прямо из инпута связей. */
  const createTrendOpt = async (name: string): Promise<Opt | null> => {
    try {
      const res = await api<{ trend: { id: number; name: string } }>('/trends', {
        method: 'POST',
        body: JSON.stringify({ name, slug: slugify(name) || `t${Date.now()}`, status: 'active' }),
      });
      return { id: res.trend.id, label: res.trend.name };
    } catch (e) {
      setError(errMsg(e, 'Не удалось создать тренд'));
      return null;
    }
  };

  // ---------- ИИ-дозаполнение полей черновика (те же промпты, что в редакторе статьи) ----------

  const TYPE_LABEL: Record<string, string> = {
    novost: 'новость', ideya: 'инвестиционная идея', analitika: 'аналитика',
    sobytie: 'событие', interesnoe: 'интересный разбор', video: 'видео', trend: 'тренд',
  };

  const entityNames = () => [
    ...companies.map((c) => c.label),
    ...tickers.map((t) => t.label),
    ...trends.map((t) => t.label),
  ].join(', ');

  const requireText = (): string | null => {
    const plain = stripHtml(contentHtml);
    if (plain.length < 50) {
      setError('Сначала заполните текст статьи — генерация читает его целиком');
      return null;
    }
    return plain;
  };

  const genText = async (kind: 'title' | 'excerpt' | 'meta' | 'thesis', autoTitle = false, ctx?: FillCtx): Promise<string | null> => {
    const plain = ctx?.plain ?? requireText();
    if (!plain) return null;
    // в автомате поля берём из ctx (свежие), иначе из state формы
    const cTitle = ctx?.title ?? title;
    const cThesis = ctx?.thesis ?? thesis;
    const cExcerpt = ctx?.excerpt ?? excerpt;
    const cType = ctx?.type ?? type;
    const cMeta = ctx?.metaDescription ?? metaDescription;
    setAiBusy(kind);
    setAiNotice(null);
    setError(null);
    try {
      const common = [
        `ЗАГОЛОВОК: ${cTitle}`,
        cThesis ? `ТЕЗИС: ${cThesis}` : '',
        cExcerpt ? `ЛИД: ${cExcerpt}` : '',
        entityNames() ? `УПОМИНАЮТСЯ: ${entityNames()}` : '',
        `ТИП МАТЕРИАЛА: ${TYPE_LABEL[cType] ?? cType ?? 'новость'}`,
      ].filter(Boolean).join('\n');
      let prompt: string;
      let maxChars: number;
      if (kind === 'title') {
        prompt = [
          'Предложи 3 варианта заголовка для статьи инвестиционного медиа.',
          common,
          'ТРЕБОВАНИЯ: каждый вариант до 100 символов; конкретика (цифры, имена, тикеры) вместо общих слов; без кликбейта; ответь ТОЛЬКО тремя строками — по одному варианту на строку, без нумерации и кавычек.',
          `ТЕКСТ: ${plain.slice(0, 6000)}`,
        ].join('\n');
        maxChars = 400;
      } else if (kind === 'excerpt') {
        prompt = [
          'Напиши лид (анонс) к материалу.',
          common,
          'ТРЕБОВАНИЯ: 250±20% знаков, без воды, без «в этой статье мы расскажем», информативно, на русском.',
          `ТЕКСТ: ${plain.slice(0, 6000)}`,
        ].join('\n');
        maxChars = 250;
      } else if (kind === 'meta') {
        prompt = [
          'Прочитай статью и сгенерируй meta description.',
          common,
          cMeta ? `ТЕКУЩИЙ META DESCRIPTION (можно улучшить): ${cMeta}` : '',
          'ТРЕБОВАНИЯ: 200±10% знаков, ключевые слова из текста естественно, без кликбейта, одно предложение или два коротких, на русском.',
          `ТЕКСТ: ${plain.slice(0, 6000)}`,
        ].join('\n');
        maxChars = 200;
      } else {
        prompt = [
          'Сформулируй инвестиционный тезис идеи одним абзацем: что покупаем/во что верим, почему сейчас, какой катализатор.',
          common,
          'ТРЕБОВАНИЯ: до 300 знаков, конкретика вместо общих слов, без обещаний доходности, на русском.',
          `ТЕКСТ: ${plain.slice(0, 6000)}`,
        ].join('\n');
        maxChars = 300;
      }
      const res = await api<{ text: string; mock: boolean }>('/media/generate-text', {
        method: 'POST',
        body: JSON.stringify({ prompt, maxChars, ...(kind === 'meta' ? { persona: 'seo' } : {}) }),
      });
      if (res.mock) setAiNotice('mock — без ключа LLM, собрано из текста');
      if (kind === 'title') {
        const variants = res.text
          .split(/\n/)
          .map((t) => t.replace(/^\s*[-–—\d.)]+\s*|^["«]+|["»]+\s*$/g, '').trim())
          .filter((t) => t.length > 5)
          .slice(0, 3);
        if (autoTitle && variants.length > 0) {
          setTitle(variants[0]); // «Заполнить всё» — применяем первый вариант без вопросов
          setTitleVariants(null);
        } else {
          setTitleVariants(variants.length > 0 ? variants : [res.text.trim()]);
        }
        return variants[0] ?? res.text.trim();
      } else if (kind === 'excerpt') {
        const t = res.text.trim();
        setExcerpt(t);
        return t;
      } else if (kind === 'meta') {
        const t = res.text.trim().slice(0, 300);
        setMetaDescription(t);
        return t;
      } else {
        const t = res.text.trim();
        setThesis(t);
        return t;
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Ошибка генерации');
      return null;
    } finally {
      setAiBusy(null);
    }
  };

  /** Этап 1 обложки: LLM пишет фотореалистичный промпт (редакторируемый). Возвращает промпт. */
  const genCoverPrompt = async (ctx?: FillCtx): Promise<string | null> => {
    const plain = ctx?.plain ?? requireText();
    if (!plain) return null;
    setAiBusy('prompt');
    setAiNotice(null);
    try {
      const prompt = [
        `ЗАГОЛОВОК: ${ctx?.title ?? title}`,
        (ctx?.excerpt ?? excerpt) ? `ЛИД: ${ctx?.excerpt ?? excerpt}` : '',
        (ctx?.thesis ?? thesis) ? `ТЕЗИС: ${ctx?.thesis ?? thesis}` : '',
        `ТИП: ${TYPE_LABEL[ctx?.type ?? type] ?? (ctx?.type ?? type) ?? 'новость'}`,
        `ТЕКСТ: ${plain.slice(0, 4000)}`,
      ].filter(Boolean).join('\n');
      const res = await api<{ text: string; mock: boolean }>('/media/generate-text', {
        method: 'POST',
        body: JSON.stringify({ prompt, maxChars: 700, persona: 'visual' }),
      });
      const t = res.text.trim();
      setGenPrompt(t);
      if (res.mock) setAiNotice('mock — промпт собран из текста, его можно править и копировать');
      return t;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Ошибка генерации промпта');
      return null;
    } finally {
      setAiBusy(null);
    }
  };

  /** ТЗ-17: обложка с диска — зеркало uploadCover из ArticleEditPage (multipart в обход JSON-клиента). */
  const uploadCover = async (file: File) => {
    setCoverUploadBusy(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await apiFetch('/media/upload', { method: 'POST', body: fd });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.message ?? JSON.stringify(body));
      setCoverMediaId(body.media.id);
      setCoverPreview(`${window.location.origin}${body.url}`);
      setCoverMock(false); // загруженная картинка — не mock
      setAiNotice('Обложка загружена с диска ✓');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Ошибка загрузки обложки');
    } finally {
      setCoverUploadBusy(false);
      if (coverFileRef.current) coverFileRef.current.value = ''; // повторный выбор того же файла
    }
  };

  /** Этап 2 обложки: рисуем по промпту через Kimi (media без статьи, coverMediaId в POST черновика).
   *  Возвращает id созданного медиа. promptText — явный промпт (автомат), иначе читаем поле формы. */
  const genCover = async (promptText?: string): Promise<number | null> => {
    const p = (promptText ?? genPrompt).trim();
    if (p.length < 10) {
      setError('Сначала получите промпт («✨ Промпт из текста») — его можно подправить');
      return null;
    }
    setAiBusy('cover');
    setAiNotice(null);
    try {
      const res = await api<{ url: string; mock: boolean; media: { id: number } }>('/media/generate', {
        method: 'POST',
        body: JSON.stringify({ prompt: p }),
      });
      setCoverMediaId(res.media.id);
      setCoverPreview(`${window.location.origin}${res.url}`);
      setCoverMock(res.mock);
      return res.media.id;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Ошибка генерации обложки');
      return null;
    } finally {
      setAiBusy(null);
    }
  };

  /** «Заполнить всё»: гоняет все генерации одним махом. Возвращает id обложки и сгенерированные тексты —
   *  в автомате они идут в createDraft напрямую (state ещё не обновился). */
  const fillAll = async (ctx?: FillCtx) => {
    const empty: FillTexts = { title: null, excerpt: null, meta: null, thesis: null };
    if (aiBusy) return { ok: false, coverMediaId: null, texts: empty };
    setAiNotice(null);
    const t = ctx?.type ?? type;
    // независимые генерации — параллельно; лид зависит от заголовка, обложка — от промпта
    const [titleText, metaText, promptText] = await Promise.all([
      genText('title', true, ctx),
      genText('meta', false, ctx),
      genCoverPrompt(ctx),
    ]);
    const excerptText = t !== 'trend' && (titleText || ctx?.title) ? await genText('excerpt', false, ctx) : null;
    const thesisText = t === 'ideya' ? await genText('thesis', false, ctx) : null;
    const coverId = promptText ? await genCover(promptText) : null;
    const ok = Boolean(titleText) && Boolean(metaText)
      && (t === 'trend' || Boolean(excerptText))
      && (t !== 'ideya' || Boolean(thesisText))
      && Boolean(promptText) && Boolean(coverId);
    setAiNotice(ok ? 'Всё заполнено ✓' : 'Часть полей не заполнена — смотрите ошибки выше');
    return { ok, coverMediaId: coverId, texts: { title: titleText, excerpt: excerptText, meta: metaText, thesis: thesisText } };
  };

  const loadSession = async (id: number) => {
    setLoadingSession(true);
    setError(null);
    try {
      const d = await api<{ session: { id: number; title: string; source: string; mode: string; search: boolean }; messages: StoredMessage[] }>(
        `/admin/content-master/sessions/${id}`,
      );
      const restored: ChatMsg[] = [];
      let lastResult: RewriteResult | null = null;
      for (const m of d.messages) {
        if (m.role === 'user') {
          restored.push({ role: 'user', instruction: m.instruction });
        } else if (m.resultJson) {
          try {
            const result = JSON.parse(m.resultJson) as RewriteResult;
            restored.push({ role: 'assistant', instruction: m.instruction, result });
            lastResult = result;
          } catch { /* битое сообщение пропускаем */ }
        }
      }
      setSessionId(d.session.id);
      setSource(d.session.source);
      setMode('rewrite'); // сессия — это работа над статьёй: новый ход всегда пишет текст; фактчек — по тоглу/пресету
      setSearch(d.session.search);
      setMessages(restored);
      setCreated(null);
      setStreamText('');
      setTitleVariants(null);
      setMetaDescription('');
      setCoverMediaId(null);
      setCoverPreview(null);
      setGenPrompt('');
      setAiNotice(null);
      setLikesBaseOffset('0');
      setSharesBaseOffset('0');
      setViewsBaseOffset('0');
      setBumpEnabled(false);
      setBumpEveryHours('24');
      setBumpMin('1');
      setBumpMax('3');
      if (lastResult) {
        setActive(lastResult);
        setTitle(lastResult.title ?? ''); // factcheck-сессии без title — иначе slugify краш
        setExcerpt(lastResult.excerpt ?? '');
        setContentHtml(lastResult.html ?? (lastResult.summary ? `<p>${lastResult.summary}</p>` : ''));
        setSourceUrl(lastResult.sourceUrl ?? lastResult.sources?.[0]?.url ?? '');
        // чипсы в сессии не хранятся — предлагаем заново по тексту, чтобы не вбивать руками
        void extractEntities(lastResult.html ?? d.session.source);
      } else {
        setActive(null);
        setSuggested(null);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Ошибка загрузки сессии');
    } finally {
      setLoadingSession(false);
    }
  };

  const deleteSession = async (id: number) => {
    try {
      await api(`/admin/content-master/sessions/${id}`, { method: 'DELETE' });
      if (sessionId === id) resetWorkspace();
      await refreshSessions();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Ошибка удаления');
    }
  };

  /** Один ход к модели: стрим, запись ответа в чат и сессию. Общая часть send() и автомата. */
  const runTurn = async (instr: string, turnMode: 'rewrite' | 'factcheck', turnSearch: boolean): Promise<RewriteResult> => {
    const res = await streamRewrite(
      {
        source: source.trim(),
        instruction: instr,
        mode: turnMode,
        search: turnSearch,
        ...(sessionId ? { sessionId } : {}),
      },
      (t) => setStreamText((prev) => prev + t),
    );
    setMessages((m) => [...m, { role: 'assistant', instruction: instr, result: res }]);
    setSessionId(res.sessionId ?? sessionId);
    // фактчек получен → следующий ход почти всегда «напиши статью»: переключаем режим,
    // иначе модель продолжит отвечать списком утверждений вместо текста
    if (turnMode === 'factcheck') setMode('rewrite');
    void refreshSessions();
    return res;
  };

  const send = async () => {
    if (!instruction.trim() || busy) return;
    // без текста/ссылки работаем только в исследовательском режиме (поиск включён)
    if (!source.trim() && !search) {
      setError('Без текста или ссылки нечего обрабатывать — поставьте галочку «искать в интернете», и модель сама найдёт материал по вашему запросу');
      return;
    }
    setBusy(true);
    setError(null);
    setStreamText('');
    const userMsg: ChatMsg = { role: 'user', instruction: instruction.trim() };
    setMessages((m) => [...m, userMsg]);
    try {
      const res = await runTurn(instruction.trim(), mode, search);
      applyResult(res);
      void extractEntities(res.html ?? source); // связи предлагаем автоматически
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Ошибка');
    } finally {
      setBusy(false);
      setStreamText('');
    }
  };

  // ---------- «⚡ Автомат»: фактчек → статья → поля → черновик ----------

  /** Тип контента определяет LLM по итогам фактчека; не распознала — остаётся выбранный в меню.
   *  Админ может поменять тип на паузе (панель спорных фактов) или до старта — селект в меню. */
  const detectType = async (fc: RewriteResult): Promise<void> => {
    const claims = (fc.report ?? []).map((r) => r.claim).join('. ');
    const basis = [fc.summary, claims].filter(Boolean).join('\n').trim() || source.trim();
    if (basis.length < 30) return;
    setAiBusy('detect'); // статус автомата: «определяю тип контента…»
    try {
      const res = await api<{ text: string; mock: boolean }>('/media/generate-text', {
        method: 'POST',
        body: JSON.stringify({
          prompt: [
            'Определи тип контента материала инвестиционного медиа. Доступные типы:',
            'novost — новость (событие дня, отчёт, запуск, сделка)',
            'sobytie — событие (мероприятие, конференция, встреча)',
            'ideya — инвестиционная идея (конкретная рекомендация, во что вложиться)',
            'analitika — аналитика (разбор рынка, тенденций, прогноз)',
            'interesnoe — интересный разбор (научно-популярный, объясняющий)',
            'video — видео (материал о ролике, подкасте, стриме)',
            'trend — тренд (долгосрочное направление, а не разовое событие)',
            'Ответь ОДНИМ словом — значением типа из списка, без пояснений и пунктуации.',
            `МАТЕРИАЛ:\n${basis.slice(0, 4000)}`,
          ].join('\n'),
          maxChars: 20,
        }),
      });
      const v = res.text.trim().toLowerCase().replace(/[^a-z]/g, '');
      if (TYPES.some((t) => t.value === v)) setAutoTypeSel(v);
    } catch { /* не определился — оставляем выбранный в меню тип */ }
    finally { setAiBusy(null); }
  };

  /** Этапы после готового текста статьи: поля → связи → счётчики → черновик.
   *  Отдельной функцией — при сбое (network error) пайплайн возобновляется с этого шага,
   *  статья не переписывается заново. */
  const runFieldsAndDraft = async (
    res: RewriteResult,
    links: { trends: Opt[]; companies: Opt[]; tickers: Opt[] } | null,
  ) => {
    setAutoStage('fields');
    applyResult(res); // в поля панели — для отображения
    setType(autoTypeSel);
    // найденные связи — сразу и в панель (отображение), и в createDraft (запрос, явными значениями)
    if (links) {
      setTrends(links.trends);
      setCompanies(links.companies);
      setTickers(links.tickers);
    }
    // контекст генерации — СВЕЖИЙ, из результата рерайта: state компонента ещё не перерендерился,
    // читать его из замыкания нельзя (иначе генерация видит пустой текст — баг «заполните текст статьи»)
    const ctx: FillCtx = {
      plain: stripHtml(res.html ?? '').trim(),
      title: res.title ?? '',
      type: autoTypeSel,
      excerpt: res.excerpt ?? '',
      thesis: '',
      metaDescription: '',
    };
    const filled = await fillAll(ctx);
    // подстраховка обязательных полей: если AI-генерация сорвалась — из лида/текста рерайта
    const finalTitle = filled.texts.title?.trim() || ctx.title;
    const finalExcerpt = filled.texts.excerpt?.trim() || ctx.excerpt;
    const finalMeta = filled.texts.meta?.trim() || finalExcerpt.slice(0, 200) || ctx.plain.slice(0, 200);
    const finalThesis = filled.texts.thesis?.trim() || '';
    // в поля панели — только для отображения; реальный запрос идёт явными значениями ниже
    setTitle(finalTitle);
    setExcerpt(finalExcerpt);
    setMetaDescription(finalMeta);
    setThesis(finalThesis);
    setContentHtml(res.html ?? '');
    // стартовые счётчики-сидеры — рандом из редакционных диапазонов с гарантией
    // соотношений: лайков больше репостов, просмотров больше лайков (иначе на карточке — дико)
    const likes = 1 + Math.floor(Math.random() * 5);     // 1–5
    const shares = Math.floor(Math.random() * likes);    // 0..likes-1 → лайков строго больше
    const views = 15 + Math.floor(Math.random() * 61);   // 15–75 → строго больше лайков (≤5)
    const counters = { likes, shares, views };
    setLikesBaseOffset(String(counters.likes));
    setSharesBaseOffset(String(counters.shares));
    setViewsBaseOffset(String(counters.views));
    setAutoStage('draft');
    await createDraft({
      type: autoTypeSel,
      title: finalTitle,
      contentHtml: res.html ?? '',
      excerpt: finalExcerpt,
      thesis: finalThesis,
      metaDescription: finalMeta,
      sourceUrl: res.sourceUrl ?? res.sources?.[0]?.url ?? '',
      coverMediaId: filled.coverMediaId,
      trendIds: links?.trends.map((t) => t.id) ?? [],
      companyIds: links?.companies.map((c) => c.id) ?? [],
      tickerIds: links?.tickers.map((t) => t.id) ?? [],
      counters,
    });
    setAutoCheckpoint(null); // пайплайн дошёл до конца — точки возобновления не нужны
  };

  /** Ход «напиши статью» + дальше по пайплайну.
   *  excludedClaims — спорные утверждения, передаются явно (state ещё не перерендерился). */
  const writeArticleAuto = async (excludedClaims: string[]) => {
    setAutoStage('article');
    const typeLabel = TYPE_LABEL[autoTypeSel] ?? autoTypeSel;
    // исключённые спорные утверждения — прямой запрет их упоминания
    const exclusions = excludedClaims.length
      ? `\n\nНЕПОДТВЕРЖДЁННЫЕ УТВЕРЖДЕНИЯ — исключи их из статьи полностью, не упоминай даже критически:\n${excludedClaims.map((c, i) => `${i + 1}) ${c}`).join('\n')}`
      : '';
    const instr = `Напиши готовую статью для раздела «${typeLabel}» на основе исходного текста. Учти результаты проверки фактов из предыдущего шага: подтверждённое оставляй, спорное переписывай осторожно или опускай. Добавь контекст, почему это важно для инвесторов, и ссылки на источники.${exclusions}`;
    setMessages((m) => [...m, { role: 'user', instruction: instr }]);
    const res = await runTurn(instr, 'rewrite', true);
    setAutoArticle(res); // контрольная точка: статья готова
    setAutoCheckpoint('article');
    // связи из каталога (теги ставятся сразу); unknown-компании не создаём — только по клику в чипсе
    const links = await extractEntities(res.html ?? source);
    setAutoLinks(links);
    await runFieldsAndDraft(res, links);
  };

  /** Возобновление после сбоя (network error и т.п.) — с последнего успешно пройденного шага. */
  const resumeAutoFromCheckpoint = async () => {
    if (busy || !autoCheckpoint) return;
    setError(null);
    setBusy(true);
    try {
      if (autoCheckpoint === 'article' && autoArticle) {
        await runFieldsAndDraft(autoArticle, autoLinks);
      } else {
        await writeArticleAuto(autoExcluded.map((d) => d.claim));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Ошибка автомата');
    } finally {
      setBusy(false);
      setStreamText('');
      setAutoStage(null);
    }
  };

  const runAuto = async () => {
    if (busy || autoStage) return;
    if (!source.trim()) {
      setError('Вставьте текст или ссылку — автомат без источника не работает');
      return;
    }
    setError(null);
    setAiNotice(null);
    setCreated(null);
    setAutoExcluded([]); // список исключений — свой для каждого прогона
    setAutoCheckpoint(null); // и контрольные точки возобновления тоже
    setAutoArticle(null);
    setAutoLinks(null);
    setStreamText('');
    setBusy(true);
    setAutoStage('factcheck');
    try {
      const fcInstr = 'Проверь факты в тексте: выдели проверяемые утверждения, оцени каждое и укажи источники';
      setMessages((m) => [...m, { role: 'user', instruction: fcInstr }]);
      const fc = await runTurn(fcInstr, 'factcheck', true);
      if (fc.mock) {
        setError('Автомат остановлен: нет ключа LLM (mock-режим) — настройте провайдера в настройках');
        return;
      }
      setAutoCheckpoint('factcheck'); // контрольная точка: фактчек готов (сессия сохранена на сервере)
      await detectType(fc);
      const report = fc.report ?? [];
      const disputed = report.filter((r) => r.status === 'disputed');
      // все факты спорные — материал без достоверной основы, писать не о чем: полный стоп
      if (report.length > 0 && disputed.length === report.length) {
        setAutoExcluded(disputed);
        setAutoCheckpoint(null); // возобновлять нечего — стоп осознанный, а не сбой
        setError(`Автомат остановлен: все проверяемые факты (${report.length}) оказались спорными — материал без достоверной основы. Исключённые утверждения показаны ниже.`);
        return;
      }
      // часть спорных — исключаем автоматически и продолжаем без остановки
      setAutoExcluded(disputed);
      await writeArticleAuto(disputed.map((d) => d.claim));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Ошибка автомата');
    } finally {
      setBusy(false);
      setStreamText('');
      setAutoStage(null);
    }
  };

  const createDraft = async (overrides?: DraftOverrides) => {
    if (!active || creating) return;
    // явные значения из автомата либо state формы (ручной режим)
    const oType = overrides?.type ?? type;
    const oTitle = overrides?.title ?? title;
    // валидация с понятной ошибкой вместо молча-серой кнопки
    if (!oType) { setError('Выберите тип контента — без него черновик не создать'); return; }
    if (!oTitle.trim()) { setError('Заголовок пуст — задайте его вручную или сгенерируйте'); return; }
    const oHtml = overrides?.contentHtml ?? contentHtml;
    const oExcerpt = overrides?.excerpt ?? excerpt;
    const oThesis = overrides?.thesis ?? thesis;
    const oMeta = overrides?.metaDescription ?? metaDescription;
    const oSourceUrl = overrides?.sourceUrl ?? sourceUrl;
    const oCover = overrides ? overrides.coverMediaId ?? null : coverMediaId;
    const oTrendIds = overrides?.trendIds ?? trends.map((t) => t.id);
    const oCompanyIds = overrides?.companyIds ?? companies.map((c) => c.id);
    const oTickerIds = overrides?.tickerIds ?? tickers.map((t) => t.id);
    // в автомате slug считаем из явного заголовка — effectiveSlug в замыкании ещё старый
    const oSlug = overrides ? slugify(oTitle).slice(0, 80) : effectiveSlug;
    // счётчики: явные значения из автомата либо из полей формы (Number('') || 0 — пустое = 0)
    const seedLikes = overrides?.counters?.likes ?? (Number(likesBaseOffset) || 0);
    const seedShares = overrides?.counters?.shares ?? (Number(sharesBaseOffset) || 0);
    const seedViews = overrides?.counters?.views ?? (Number(viewsBaseOffset) || 0);
    setCreating(true);
    setError(null);
    try {
      // ТРЕНД — отдельная сущность (не статья): свои поля, без связей/счётчиков/доступа
      if (oType === 'trend') {
        const res = await api<{ trend: { id: number } }>('/trends', {
          method: 'POST',
          body: JSON.stringify({
            slug: oSlug,
            name: oTitle.trim(),
            description: oHtml || `<p>${active.summary ?? ''}</p>`,
            status: 'active',
            metaDescription: oMeta.trim() || undefined,
            coverMediaId: oCover ?? undefined,
          }),
        });
        setCreated({ id: res.trend.id, label: 'Тренд создан ✓', link: `/trends/${res.trend.id}/edit` });
        return;
      }
      const created_res = await api<{ article: { id: number } }>('/articles', {
        method: 'POST',
        body: JSON.stringify({
          type: oType,
          slug: oSlug,
          title: oTitle.trim(),
          contentHtml: oHtml || `<p>${active.summary ?? ''}</p>`, // тело могли править руками в панели
          excerpt: oExcerpt.trim() || undefined,
          thesis: oThesis.trim() || undefined,
          metaDescription: oMeta.trim() || undefined,
          coverMediaId: oCover ?? undefined,
          sourceUrl: oSourceUrl.trim() || undefined,
          videoUrl: oType === 'video' && videoUrl.trim() ? videoUrl.trim() : undefined,
          accessLevel,
          status: 'draft',
        }),
      });
      await api(`/articles/${created_res.article.id}/relations`, {
        method: 'PUT',
        body: JSON.stringify({
          trendIds: oTrendIds,
          companyIds: oCompanyIds,
          tickerIds: oTickerIds,
        }),
      });
      // счётчики-докрутки: POST их не принимает (как и в редакторе), досылаем одним PATCH-ом
      if (seedViews > 0 || seedLikes > 0 || seedShares > 0 || bumpEnabled) {
        await api(`/articles/${created_res.article.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            viewsBaseOffset: seedViews,
            likesBaseOffset: seedLikes,
            sharesBaseOffset: seedShares,
            viewsAutoBump: bumpEnabled
              ? {
                  enabled: true,
                  everyHours: Math.min(168, Math.max(1, Number(bumpEveryHours) || 24)),
                  min: Math.max(0, Number(bumpMin) || 0),
                  max: Math.max(0, Number(bumpMax) || 0),
                }
              : null,
          }),
        });
      }
      setCreated({ id: created_res.article.id, label: 'Черновик создан ✓', link: `/articles/${oType}/${oSlug}/edit` });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Ошибка создания');
    } finally {
      setCreating(false);
    }
  };

  // фактический статус автомата — конкретная операция + счётчик стрима, чтобы было видно движение
  let autoStatusLine: string | null = null;
  if (busy) {
    const FIELD_STATUS: Record<string, string> = {
      title: 'подбираю заголовок…',
      excerpt: 'пишу лид…',
      meta: 'составляю SEO-описание…',
      thesis: 'формулирую инвест-тезис…',
      prompt: 'придумываю промпт обложки…',
      cover: 'рисую обложку (Kimi)…',
    };
    const streamed = streamText ? `… получено ${streamText.length.toLocaleString('ru-RU')} зн.` : '';
    if (sugBusy) autoStatusLine = 'ищу связи в справочниках: компании, тренды, тикеры…';
    else if (creating) autoStatusLine = 'создаю черновик: статья, связи, счётчики…';
    else if (autoStage === 'factcheck') autoStatusLine = aiBusy === 'detect' ? 'определяю тип контента…' : `проверяю факты по интернету${streamed || ': ищу утверждения…'}`;
    else if (autoStage === 'article') autoStatusLine = `модель пишет статью${streamed}`;
    else if (autoStage === 'fields') autoStatusLine = (aiBusy && FIELD_STATUS[aiBusy]) || 'заполняю поля…';
    else if (autoStage === 'draft') autoStatusLine = 'создаю черновик…';
  }

  const fetchTrends = async (q: string): Promise<Opt[]> => {
    // ТЗ-13 ф.4.4: серверная фильтрация вместо выкачивания всех трендов
    const d = await api<{ trends: { id: number; name: string }[] }>(`/trends${q ? `?q=${encodeURIComponent(q)}` : ''}`);
    return d.trends.map((t) => ({ id: t.id, label: t.name }));
  };
  const fetchCompanies = async (q: string): Promise<Opt[]> => {
    const d = await api<{ companies: { id: number; name: string }[] }>(`/companies?q=${encodeURIComponent(q)}`);
    return d.companies.map((c) => ({ id: c.id, label: c.name }));
  };
  const fetchTickers = async (q: string): Promise<Opt[]> => {
    const d = await api<{ tickers: { id: number; symbol: string }[] }>(`/tickers?q=${encodeURIComponent(q)}`);
    return d.tickers.map((t) => ({ id: t.id, label: t.symbol }));
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-bold">ContentMaster</h1>
        {created && (
          <Link to={created.link} className="btn text-[#beff00]">
            {created.label} — открыть в редакторе →
          </Link>
        )}
      </div>
      <p className="text-sm text-zinc-500">
        Вставьте текст или ссылку, опишите задачу — AI перепишет материал. Ответ приходит по мере генерации.
        В рамках сессии модель помнит предыдущие ходы — можно просить «сделай короче», «добавь цифры».
      </p>
      {error && <p className="rounded-lg bg-red-500/10 px-3 py-2 text-sm text-red-400">{error}</p>}
      {aiNotice && <p className="rounded-lg bg-green-500/10 px-3 py-2 text-sm text-green-400">{aiNotice}</p>}

      {/* Сессии (ТЗ-13) */}
      <div className="card flex flex-wrap items-center gap-2">
        <span className="label mb-0">Сессии</span>
        <select
          className="input min-w-64 flex-1"
          value={sessionId ?? ''}
          disabled={loadingSession}
          onChange={(e) => {
            const v = e.target.value;
            if (!v) resetWorkspace();
            else void loadSession(Number(v));
          }}
        >
          <option value="">— новая сессия —</option>
          {sessions.map((s) => (
            <option key={s.id} value={s.id}>
              {s.title || `Сессия ${s.id}`} · {s.messageCount} сообщ. · {new Date(s.updatedAt).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}
            </option>
          ))}
        </select>
        {sessionId && (
          <button
            type="button"
            className="rounded-lg border border-zinc-700 px-3 py-1.5 text-xs text-zinc-400 hover:border-red-500/50 hover:text-red-400"
            onClick={() => void deleteSession(sessionId)}
          >
            удалить сессию
          </button>
        )}
      </div>

      {/* Чат */}
      <div ref={listRef} className="card max-h-[420px] space-y-4 overflow-y-auto">
        {messages.length === 0 && (
          <p className="text-sm text-zinc-600">История рерайтов появится здесь. Каждый ответ можно превратить в черновик.</p>
        )}
        {messages.map((m, i) =>
          m.role === 'user' ? (
            <div key={i} className="ml-auto max-w-[80%] rounded-lg bg-zinc-800 px-3 py-2 text-sm text-zinc-200">
              {m.instruction}
            </div>
          ) : (
            m.result && (
              <div key={i} className="max-w-[92%] space-y-2 rounded-lg border border-zinc-700 bg-zinc-900/60 p-4">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="font-semibold">{m.result.title}</h3>
                  <div className="flex shrink-0 gap-2">
                    {m.result.mock && <span className="rounded bg-amber-500/10 px-2 py-0.5 text-xs text-amber-400">mock — нет ключа LLM</span>}
                    <button
                      onClick={() => { setActive(m.result!); setTitle(m.result!.title ?? ''); setExcerpt(m.result!.excerpt ?? ''); setContentHtml(m.result!.html ?? (m.result!.summary ? `<p>${m.result!.summary}</p>` : '')); setSourceUrl(m.result!.sourceUrl ?? m.result!.sources?.[0]?.url ?? ''); setCreated(null); setMode(m.result!.report ? 'factcheck' : 'rewrite'); }}
                      className={`rounded px-2 py-0.5 text-xs ${active === m.result ? 'bg-[#beff00] text-black' : 'bg-zinc-800 text-zinc-300 hover:bg-zinc-700'}`}
                    >
                      {active === m.result ? '✓ выбран' : 'взять за основу'}
                    </button>
                  </div>
                </div>
                {m.result.truncated && (
                  <p className="rounded bg-amber-500/10 px-2 py-1 text-xs text-amber-400">
                    Исходный текст обрезан до 15 000 символов — хвост не передан модели
                  </p>
                )}
                {m.result.excerpt && <p className="text-sm text-zinc-400">{m.result.excerpt}</p>}
                {m.result.summary && <p className="rounded bg-zinc-800/60 px-3 py-2 text-sm text-zinc-200">{m.result.summary}</p>}
                {m.result.report && m.result.report.length > 0 && (
                  <ul className="space-y-1.5">
                    {m.result.report.map((r, ri) => (
                      <li key={ri} className="flex items-start gap-2 text-sm">
                        <span className={`mt-0.5 shrink-0 rounded px-1.5 py-0.5 text-xs ${r.status === 'confirmed' ? 'bg-green-500/10 text-green-400' : r.status === 'disputed' ? 'bg-red-500/10 text-red-400' : 'bg-amber-500/10 text-amber-400'}`}>
                          {r.status === 'confirmed' ? '✓ подтверждено' : r.status === 'disputed' ? '✗ спорно' : '? не проверено'}
                        </span>
                        <span className="text-zinc-300">{r.claim}</span>
                        {r.comment && <span className="text-xs text-zinc-500">— {r.comment}</span>}
                      </li>
                    ))}
                  </ul>
                )}
                {m.result.sources && m.result.sources.length > 0 && (
                  <div>
                    <span className="label">Источники ({m.result.sources.length})</span>
                    <ul className="space-y-1">
                      {m.result.sources.slice(0, 8).map((src, si) => (
                        <li key={si}>
                          <a href={src.url} target="_blank" rel="noopener noreferrer" className="text-sm text-[#c9ff2a] hover:underline">
                            {src.title || src.url}
                          </a>
                          {src.snippet && <span className="ml-2 text-xs text-zinc-500">{src.snippet.slice(0, 120)}</span>}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {m.result.html && (
                  <div
                    className="prose-sm max-h-56 space-y-2 overflow-y-auto rounded border border-zinc-800 bg-zinc-950 p-3 text-sm leading-relaxed text-zinc-300 [&_h2]:mt-3 [&_h2]:font-bold [&_h3]:mt-2 [&_h3]:font-bold [&_ul]:list-disc [&_ul]:pl-5 [&_blockquote]:border-l-2 [&_blockquote]:border-zinc-700 [&_blockquote]:pl-3 [&_a]:text-[#c9ff2a]"
                    dangerouslySetInnerHTML={{ __html: sanitizeArticleHtml(m.result.html) }}
                  />
                )}
                {m.result.usage && (
                  <p className="text-xs text-zinc-600">
                    токенов: {m.result.usage.totalTokens} (вход {m.result.usage.promptTokens} / выход {m.result.usage.completionTokens})
                  </p>
                )}
              </div>
            )
          ),
        )}
        {busy && (
          <div className="max-w-[92%] space-y-2">
            <p className="text-sm text-zinc-500">AI пишет…</p>
            {streamText && (
              <pre className="max-h-40 overflow-y-auto whitespace-pre-wrap rounded border border-zinc-800 bg-zinc-950 p-3 text-sm text-zinc-300">{streamText}</pre>
            )}
          </div>
        )}
      </div>

      {/* Ввод */}
      <div className="card space-y-3">
        <div>
          <label className="label">Текст или ссылка</label>
          <textarea
            className="input min-h-28 w-full font-mono text-xs"
            value={source}
            onChange={(e) => setSource(e.target.value)}
            placeholder="Текст статьи, http(s)-ссылка… или оставьте пустым — с включённым поиском модель сама найдёт материал по запросу справа"
          />
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="rounded-full border border-zinc-700 px-3 py-1 text-xs text-zinc-300 hover:border-[#beff00]/50" onClick={() => { setMode('factcheck'); setSearch(true); setInstruction('Проверь факты в тексте: выдели проверяемые утверждения, оцени каждое и укажи источники'); }}>
            🔍 Проверить факты
          </button>
          <button type="button" className="rounded-full border border-zinc-700 px-3 py-1 text-xs text-zinc-300 hover:border-[#beff00]/50" onClick={() => { setMode('rewrite'); setSearch(true); setInstruction('Найди первоисточник этого материала, уточни факты по актуальным источникам и перепиши с ссылками'); }}>
            🌐 Найти первоисточник
          </button>
          <button type="button" className="rounded-full border border-zinc-700 px-3 py-1 text-xs text-zinc-300 hover:border-[#beff00]/50" onClick={() => { setMode('rewrite'); setSearch(false); setInstruction('Перепиши как новость для инвесторов: сохрани факты, добавь контекст, почему это важно для рынка'); }}>
            ✏️ Новость для инвесторов
          </button>
          <span className="ml-auto flex items-center gap-2">
            <select
              className="input w-36"
              value={autoTypeSel}
              onChange={(e) => setAutoTypeSel(e.target.value)}
              title="Тип контента для автомата"
            >
              {TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
            </select>
            <button
              type="button"
              className="rounded-full border border-[#beff00]/50 px-3 py-1 text-xs font-semibold text-[#beff00] hover:bg-[#beff00]/10 disabled:opacity-40"
              onClick={() => void runAuto()}
              disabled={busy || autoStage !== null || !source.trim()}
              title="Один клик: проверка фактов → статья → заполнение полей → черновик. При спорных фактах — пауза для вашего решения"
            >
              ⚡ Автомат
            </button>
            <button
              type="button"
              className={`flex h-6 w-6 items-center justify-center rounded-full border text-xs ${autoHelpOpen ? 'border-[#beff00] bg-[#beff00]/10 text-[#beff00]' : 'border-zinc-700 text-zinc-400 hover:border-[#beff00]/50 hover:text-[#beff00]'}`}
              onClick={() => setAutoHelpOpen((v) => !v)}
              title="Что делает «Автомат»"
            >
              ?
            </button>
          </span>
        </div>
        {autoHelpOpen && (
          <div className="mt-3 space-y-2 rounded-lg border border-zinc-800 bg-zinc-950/60 p-4 text-sm leading-relaxed text-zinc-300">
            <p className="font-semibold text-zinc-100">⚡ Автомат — производство черновика из новости в один клик</p>
            <ol className="list-decimal space-y-1.5 pl-5">
              <li><strong className="text-zinc-200">Проверка фактов.</strong> Модель выделяет проверяемые утверждения (числа, даты, имена) и сверяет их с интернетом. Результат и источники видны в чате.</li>
              <li><strong className="text-zinc-200">Спорные факты.</strong> Если фактчек не подтвердил какие-то утверждения — они автоматически исключаются из статьи (модель получает запрет на их упоминание), список исключённого показывается для сведения. Исключение: если спорны ВСЕ факты — автомат останавливается, материал без достоверной основы публиковать нельзя.</li>
              <li><strong className="text-zinc-200">Статья.</strong> Модель пишет текст с учётом проверки: подтверждённое остаётся, спорное переписывается осторожно или опускается. Добавляется контекст, почему это важно для инвесторов, и ссылки на источники.</li>
              <li><strong className="text-zinc-200">Заполнение полей.</strong> Автоматически: заголовок, лид, SEO-описание, тезис (для идей), промпт и генерация обложки, а также связи — компании, тренды и тикеры из справочников.</li>
              <li><strong className="text-zinc-200">Черновик.</strong> Создаётся статья со статусом «черновик» — открывается в редакторе, публикация только вручную.</li>
            </ol>
            <ul className="list-disc space-y-1 border-t border-zinc-800 pt-2 pl-5 text-xs text-zinc-400">
              <li><strong className="text-zinc-300">Селект типа</strong> — тип по умолчанию. После фактчека модель определяет тип сама и подставляет его; до старта и на паузе его можно изменить.</li>
              <li><strong className="text-zinc-300">Всё выполняется в браузере:</strong> закрытие вкладки останавливает процесс. Уже сделанные шаги сохраняются в сессии — можно продолжить вручную.</li>
              <li><strong className="text-zinc-300">Без ключа LLM</strong> автомат остановится с сообщением (mock-режим) — настройте провайдера в «Настройки Kimi».</li>
              <li><strong className="text-zinc-300">При обрыве связи</strong> (network error) процесс остановится — появится кнопка «возобновить с последнего шага»: статья не перепишется заново, продолжится с заполнения полей или с шага «статья».</li>
              <li>Дорого по времени? Основные паузы — поиск в интернете и генерация обложки.</li>
            </ul>
          </div>
        )}
        <div>
          <label className="label">Что сделать</label>
          <textarea
            className="input min-h-16 w-full"
            value={instruction}
            onChange={(e) => setInstruction(e.target.value)}
            placeholder="Например: перепиши как новость для инвесторов, сохрани факты, добавь контекст почему это важно"
          />
        </div>
        <div className="flex items-center gap-4">
          <button className="btn" onClick={() => void send()} disabled={busy || (!source.trim() && !search) || !instruction.trim()}>
            {busy ? 'Пишем…' : mode === 'factcheck' ? 'Проверить' : 'Отправить'}
          </button>
          <label className="flex items-center gap-2 text-sm text-zinc-400" title="Работает с обоими провайдерами: модель сама формирует поисковые запросы, исполнение — на платформе">
            <input type="checkbox" checked={search} onChange={(e) => setSearch(e.target.checked)} />
            искать в интернете
          </label>
          <button
            type="button"
            onClick={() => setMode(mode === 'factcheck' ? 'rewrite' : 'factcheck')}
            title="Переключить: фактчек — список проверенных утверждений, рерайт — готовый текст"
            className={`rounded px-2 py-0.5 text-xs ${mode === 'factcheck' ? 'bg-sky-500/10 text-sky-400' : 'bg-zinc-800 text-zinc-400 hover:text-zinc-200'}`}
          >
            режим: {mode === 'factcheck' ? 'фактчек' : 'рерайт'} ⇄
          </button>
          {sessionId && <span className="rounded bg-zinc-800 px-2 py-0.5 text-xs text-zinc-400">сессия #{sessionId}</span>}
        </div>
      </div>

      {/* Прогресс автомата / пауза на спорных фактах */}
      {(autoStage || autoExcluded.length > 0 || autoCheckpoint) && (
        <div className="card space-y-3">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
            <span className="font-semibold text-[#beff00]">⚡ Автомат</span>
            {AUTO_STAGES.map((s, i) => (
              <span key={s.key} className={autoStage === s.key ? 'font-semibold text-[#beff00]' : 'text-zinc-500'}>
                {i + 1}. {s.label}
              </span>
            ))}
            {autoStatusLine && <span className="animate-pulse text-xs font-medium text-[#beff00]">{autoStatusLine}</span>}
          </div>
          {!busy && autoCheckpoint && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-zinc-500">
                Процесс прервался (сбой сети?) — можно продолжить с последнего шага, не начиная сначала:
              </span>
              <button type="button" className="btn-secondary" onClick={() => void resumeAutoFromCheckpoint()}>
                ▶ возобновить с «{autoCheckpoint === 'article' ? 'заполнение полей' : 'статья'}»
              </button>
            </div>
          )}
          {autoExcluded.length > 0 && (
            <div className="space-y-1.5">
              <p className="text-xs text-amber-400">
                {busy
                  ? 'Фактчек нашёл спорные утверждения — они исключены из статьи автоматически (модель получила запрет на их упоминание):'
                  : 'Исключённые спорные утверждения (не попали в статью):'}
              </p>
              <ul className="space-y-1.5">
                {autoExcluded.map((c, i) => (
                  <li key={i} className="rounded bg-amber-500/10 px-3 py-2 text-sm text-zinc-300">
                    <span className="mr-2 rounded bg-amber-500/20 px-1.5 py-0.5 text-xs text-amber-400">⊘ исключено</span>
                    {c.claim}
                    {c.comment && <span className="ml-2 text-xs text-zinc-500">— {c.comment}</span>}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {/* Параметры черновика */}
      {active && (
        <div className="card space-y-4">
          <h2 className="font-semibold">Черновик</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="label">Тип контента</label>
              <select className="input w-full" value={type} onChange={(e) => setType(e.target.value)}>
                <option value="">— выберите тип —</option>
                {TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
              </select>
            </div>
            {type !== 'trend' && (
            <div>
              <label className="label">Доступ</label>
              <select className="input w-full" value={accessLevel} onChange={(e) => setAccessLevel(e.target.value)}>
                <option value="public">Открытый</option>
                <option value="auth">Только авторизованным</option>
                <option value="tariff">По тарифу</option>
              </select>
            </div>
            )}
            {type !== 'trend' && (<>
            <div>
              <label className="label">Стартовые лайки (seed)</label>
              <input className="input w-full" type="number" min={0} max={1000000} value={likesBaseOffset} onChange={(e) => setLikesBaseOffset(e.target.value)} />
              <p className="mt-1 text-xs text-zinc-600">Прибавится к реальным лайкам.</p>
            </div>
            <div>
              <label className="label">Стартовые репосты (seed)</label>
              <input className="input w-full" type="number" min={0} max={1000000} value={sharesBaseOffset} onChange={(e) => setSharesBaseOffset(e.target.value)} />
              <p className="mt-1 text-xs text-zinc-600">Прибавится к реальным репостам.</p>
            </div>
            {/* Просмотры: стартовые + автодокрутка — паритет с секцией «Счётчики» в редакторе статьи (ТЗ-03) */}
            <div>
              <label className="label">Стартовые просмотры (seed)</label>
              <input className="input w-full" type="number" min={0} max={1000000} value={viewsBaseOffset} onChange={(e) => setViewsBaseOffset(e.target.value)} />
              <p className="mt-1 text-xs text-zinc-600">Прибавится к реальным просмотрам на карточках.</p>
            </div>
            <div className="sm:col-span-2">
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={bumpEnabled} onChange={(e) => setBumpEnabled(e.target.checked)} />
                <span className="label">Автодокрутка просмотров (раз в N часов добавляется случайное число из диапазона)</span>
              </label>
              {bumpEnabled && (
                <div className="mt-3 grid gap-4 sm:grid-cols-3">
                  <div>
                    <label className="label">Каждые, часов (1–168)</label>
                    <input className="input w-full" type="number" min={1} max={168} value={bumpEveryHours} onChange={(e) => setBumpEveryHours(e.target.value)} />
                  </div>
                  <div>
                    <label className="label">Мин. добавка</label>
                    <input className="input w-full" type="number" min={0} max={10000} value={bumpMin} onChange={(e) => setBumpMin(e.target.value)} />
                  </div>
                  <div>
                    <label className="label">Макс. добавка</label>
                    <input className="input w-full" type="number" min={0} max={10000} value={bumpMax} onChange={(e) => setBumpMax(e.target.value)} />
                  </div>
                </div>
              )}
            </div>
            </>)}
            <div className="sm:col-span-2">
              <label className="label">Заголовок</label>
              <span className="flex gap-2">
                <input className="input w-full" value={title} onChange={(e) => setTitle(e.target.value)} />
                <button type="button" className="btn-secondary shrink-0" disabled={aiBusy === 'title'} onClick={() => void genText('title')}>
                  {aiBusy === 'title' ? '…' : '✨ Заголовок'}
                </button>
              </span>
              {titleVariants && (
                <span className="mt-2 flex flex-wrap gap-1.5">
                  {titleVariants.map((v) => (
                    <button key={v} type="button"
                      onClick={() => { setTitle(v); setTitleVariants(null); setSlugTouched(false); }}
                      className="rounded-full bg-zinc-800 px-2.5 py-1 text-left text-xs text-zinc-200 hover:bg-[#beff00] hover:text-black"
                      title="Нажмите, чтобы применить этот вариант">
                      {v}
                    </button>
                  ))}
                </span>
              )}
            </div>
            <div>
              <label className="label">Slug</label>
              <input
                className="input w-full font-mono"
                value={effectiveSlug}
                onChange={(e) => { setSlug(e.target.value); setSlugTouched(true); }}
              />
            </div>
            {type !== 'trend' && (
            <div>
              <label className="label">Источник (URL)</label>
              <input className="input w-full font-mono" value={sourceUrl} onChange={(e) => setSourceUrl(e.target.value)} placeholder="https://…" />
            </div>
            )}
            <div className="sm:col-span-2">
              <label className="label">Контент (то, что пойдёт в статью — можно править прямо здесь)</label>
              {/* ТЗ-16: импорт MD подставляет H1 в заголовок и первый абзац в тезис (по чекбоксу) */}
              <RichTextEditor
                value={contentHtml}
                onChange={setContentHtml}
                importFields={{ title, thesis }}
                onImportedMeta={({ title: t, thesis: th }) => {
                  if (t) setTitle(t);
                  if (th) setThesis(th);
                }}
              />
              {/* Аудит готового текста на ИИ-штампы (2026-11-20) */}
              <div className="mt-3">
                <AiSlopPanel getHtml={() => contentHtml} onApply={(html) => setContentHtml(html)} />
              </div>
            </div>
            {type !== 'trend' && (
            <div className="sm:col-span-2">
              <label className="label">Лид (excerpt)</label>
              <span className="flex gap-2">
                <textarea className="input min-h-14 w-full" value={excerpt} onChange={(e) => setExcerpt(e.target.value)} />
                <button type="button" className="btn-secondary h-fit shrink-0" disabled={aiBusy === 'excerpt'} onClick={() => void genText('excerpt')}>
                  {aiBusy === 'excerpt' ? '…' : '✨ Лид'}
                </button>
              </span>
            </div>
            )}
            <div className="sm:col-span-2">
              <label className="label">SEO description (meta)</label>
              <span className="flex gap-2">
                <input className="input w-full" maxLength={300} value={metaDescription} onChange={(e) => setMetaDescription(e.target.value)} />
                <button type="button" className="btn-secondary shrink-0" disabled={aiBusy === 'meta'} onClick={() => void genText('meta')}>
                  {aiBusy === 'meta' ? '…' : '✨ (SEO)'}
                </button>
              </span>
            </div>
            {type === 'ideya' && (
              <div className="sm:col-span-2">
                <label className="label">Тезис идеи</label>
                <span className="flex gap-2">
                  <textarea className="input min-h-14 w-full" value={thesis} onChange={(e) => setThesis(e.target.value)} />
                  <button type="button" className="btn-secondary h-fit shrink-0" disabled={aiBusy === 'thesis'} onClick={() => void genText('thesis')}>
                    {aiBusy === 'thesis' ? '…' : '✨ Тезис'}
                  </button>
                </span>
              </div>
            )}
            {/* Обложка: двухэтапно, как в редакторе — промпт (LLM) → генерация (Kimi); media без статьи, coverMediaId в POST черновика */}
            <div className="sm:col-span-2">
              <label className="label">Обложка</label>
              <div className="flex items-start gap-4">
                {coverPreview ? (
                  <img src={coverPreview} alt="Обложка" className="h-32 w-24 rounded-lg border border-zinc-800 object-cover" />
                ) : (
                  <div className="flex h-32 w-24 items-center justify-center rounded-lg border border-dashed border-zinc-700 text-xs text-zinc-600">нет</div>
                )}
                <span className="flex min-w-0 flex-1 flex-col gap-2">
                  {coverMock && <span className="rounded-full bg-amber-500/10 px-2 py-1 text-xs text-amber-400">mock — без ключа Kimi</span>}
                  <textarea
                    className="input min-h-16 w-full font-mono text-xs"
                    value={genPrompt}
                    onChange={(e) => setGenPrompt(e.target.value)}
                    placeholder="промпт для генерации — «✨ Промпт из текста» или свой"
                  />
                  <span className="flex flex-wrap gap-2">
                    <button type="button" className="btn-secondary" disabled={aiBusy === 'prompt'} onClick={() => void genCoverPrompt()}>
                      {aiBusy === 'prompt' ? '…' : '✨ Промпт из текста'}
                    </button>
                    <button type="button" className="btn-secondary" disabled={!genPrompt.trim()} onClick={() => void copyGenPrompt()} title="Скопировать промпт в буфер обмена">
                      {promptCopied ? 'Скопировано ✓' : '📋 Копировать'}
                    </button>
                    <button type="button" className="btn" disabled={aiBusy === 'cover' || genPrompt.trim().length < 10} onClick={() => void genCover()}>
                      {aiBusy === 'cover' ? 'Рисуем…' : 'Сгенерировать (Kimi)'}
                    </button>
                    <button type="button" className="btn-secondary" onClick={() => setPickerOpen(true)}>
                      🖼 Из галереи
                    </button>
                    {/* ТЗ-17: загрузка готовой обложки с диска */}
                    <input
                      ref={coverFileRef}
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      className="hidden"
                      onChange={(e) => e.target.files?.[0] && void uploadCover(e.target.files[0])}
                    />
                    <button type="button" className="btn-secondary" disabled={coverUploadBusy} onClick={() => coverFileRef.current?.click()}>
                      {coverUploadBusy ? 'Загружаем…' : '📁 С диска'}
                    </button>
                  </span>
                  {pickerOpen && (
                    <MediaPickerModal
                      selectedId={coverMediaId}
                      onClose={() => setPickerOpen(false)}
                      onSelect={(item) => {
                        setCoverMediaId(item.id);
                        setCoverPreview(item.filePath.startsWith('/') ? `${window.location.origin}${item.filePath}` : item.filePath);
                        setCoverMock(false);
                        setPickerOpen(false);
                      }}
                    />
                  )}
                </span>
              </div>
            </div>
            {type === 'video' && (
              <div className="sm:col-span-2">
                <label className="label">URL видео</label>
                <input className="input w-full font-mono" value={videoUrl} onChange={(e) => setVideoUrl(e.target.value)} placeholder="https://youtube.com/…" />
              </div>
            )}
            <div className="sm:col-span-2">
              {(suggested || sugBusy) && (
                <div className="sm:col-span-2 rounded-lg border border-zinc-800 bg-zinc-900/40 p-3">
                  <div className="mb-2 flex items-center justify-between">
                    <span className="label mb-0">Связи из текста (AI) — нажмите, чтобы добавить</span>
                    {sugBusy && <span className="text-xs text-zinc-500">анализ…</span>}
                  </div>
                  {suggested && (
                    <div className="flex flex-wrap gap-1.5">
                      {suggested.trends.map((t) => {
                        const on = trends.some((x) => x.id === t.id);
                        return (
                          <button key={`t${t.id}`} type="button"
                            onClick={() => setTrends(on ? trends.filter((x) => x.id !== t.id) : [...trends, t])}
                            className={`rounded-full px-2.5 py-1 text-xs ${on ? 'bg-[#beff00] font-semibold text-black' : 'bg-zinc-800 text-zinc-300 hover:bg-zinc-700'}`}>
                            {t.label}
                          </button>
                        );
                      })}
                      {suggested.companies.map((c) => {
                        const on = companies.some((x) => x.id === c.id);
                        return (
                          <button key={`c${c.id}`} type="button"
                            onClick={() => setCompanies(on ? companies.filter((x) => x.id !== c.id) : [...companies, c])}
                            className={`rounded-full px-2.5 py-1 text-xs ${on ? 'bg-[#beff00] font-semibold text-black' : 'bg-zinc-800 text-zinc-300 hover:bg-zinc-700'}`}>
                            {c.label}
                          </button>
                        );
                      })}
                      {suggested.tickers.map((tk) => {
                        const on = tickers.some((x) => x.id === tk.id);
                        return (
                          <button key={`k${tk.id}`} type="button"
                            onClick={() => setTickers(on ? tickers.filter((x) => x.id !== tk.id) : [...tickers, tk])}
                            className={`rounded-full px-2.5 py-1 font-mono text-xs ${on ? 'bg-[#beff00] font-semibold text-black' : 'bg-zinc-800 text-zinc-300 hover:bg-zinc-700'}`}>
                            {tk.label}
                          </button>
                        );
                      })}
                      {suggested.unknown.map((u) => (
                        <button key={`u${u}`} type="button" onClick={() => void createUnknownCompany(u)}
                          className="rounded-full border border-dashed border-[#beff00]/50 px-2.5 py-1 text-xs text-[#beff00] hover:bg-[#beff00]/10"
                          title="Создать компанию в справочнике и привязать">
                          + {u}
                        </button>
                      ))}
                      {suggested.mock && <span className="self-center text-xs text-amber-400">(mock — без ключа LLM)</span>}
                      {suggested.trends.length + suggested.companies.length + suggested.tickers.length + suggested.unknown.length === 0 && (
                        <span className="text-xs text-zinc-600">сущности не найдены</span>
                      )}
                    </div>
                  )}
                </div>
              )}
              <TagInput label="Тренды" value={trends} onChange={setTrends} fetchOptions={fetchTrends} placeholder="начните вводить тренд…" onCreate={(name) => createTrendOpt(name)} />
            </div>
            <div className="sm:col-span-2">
              <TagInput label="Компании" value={companies} onChange={setCompanies} fetchOptions={fetchCompanies} placeholder="начните вводить компанию…" onCreate={(name) => createUnknownCompany(name)} />
            </div>
            <div className="sm:col-span-2">
              <TagInput label="Тикеры" value={tickers} onChange={setTickers} fetchOptions={fetchTickers} placeholder="начните вводить тикер…" />
            </div>
          </div>
          <div className="flex items-center gap-3">
            <button className="btn" onClick={() => void createDraft()} disabled={creating}>
              {creating ? 'Создаём…' : 'Создать черновик'}
            </button>
            <button type="button" className="btn-secondary" onClick={() => void fillAll()} disabled={Boolean(aiBusy) || creating}>
              {aiBusy ? `Генерируем (${aiBusy})…` : '✨ Заполнить всё'}
            </button>
            {created && <Link to={created.link} className="text-sm text-[#beff00] hover:underline">Открыть в редакторе →</Link>}
            <span className="text-xs text-zinc-600">Обложку можно поменять и в редакторе статьи</span>
          </div>
        </div>
      )}
    </div>
  );
}
