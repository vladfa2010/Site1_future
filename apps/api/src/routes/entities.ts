/**
 * Граф знаний: компании, тикеры, индустрии, тренды.
 * Чтение — публичное, создание — admin/super_admin.
 */
import { Router } from 'express';
import { z } from 'zod';
import { and, desc, eq, ilike, or, sql, type SQL } from 'drizzle-orm';
import {
  db,
  companies,
  tickers,
  industries,
  trends,
  articles,
  companyIndustries,
  articleCompanies,
  articleTrends,
  fundingRounds,
  media,
  tariffPlans,
  favorites,
  subscriptions,
  metaFields,
} from '@newinvest/db';
import { authRequired, optionalAuth, requireRole } from '../middleware/auth.js';
import { virtualViewsSql } from '../services/viewsBump.js';
import { accessCondition, isAdmin } from './articles.js';

export const entitiesRouter = Router();

const slugSchema = z.string().regex(/^[a-z0-9-]+$/, 'slug: латиница, цифры, дефис');

/** Транслитерация кириллицы → латиница для поиска по slug (зеркало slugify админки):
 *  запрос «тесла» должен находить компанию «Tesla» со slug «tesla». */
const RU_TO_LAT: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y',
  к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f',
  х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
};
function translit(q: string): string {
  return q.toLowerCase().split('').map((ch) => RU_TO_LAT[ch] ?? ch).join('');
}

// ---------- Компании ----------

entitiesRouter.get('/companies', async (req, res) => {
  const q = (req.query.q as string | undefined)?.trim();
  const conditions: SQL[] = [];
  if (q) {
    // имя кириллицей/латиницей ИЛИ slug по транслиту («тесла» → «tesla»)
    const tr = translit(q);
    conditions.push(or(ilike(companies.name, `%${q}%`), ilike(companies.slug, `%${tr}%`))!);
  }
  const rows = await db
    .select()
    .from(companies)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(companies.name)
    .limit(100);
  res.json({ companies: rows });
});

// GET /api/companies/spacex — карточка: тикеры, индустрии, статьи (главный SEO-шаблон)
entitiesRouter.get('/companies/:slug', async (req, res) => {
  const [company] = await db.select().from(companies).where(eq(companies.slug, req.params.slug)).limit(1);
  if (!company) {
    res.status(404).json({ error: 'not found' });
    return;
  }
  const companyTickers = await db.select().from(tickers).where(eq(tickers.companyId, company.id));
  const companyIndustriesList = await db
    .select({ id: industries.id, name: industries.name, slug: industries.slug })
    .from(companyIndustries)
    .innerJoin(industries, eq(companyIndustries.industryId, industries.id))
    .where(eq(companyIndustries.companyId, company.id));
  const companyArticles = await db
    .select({
      id: articles.id,
      type: articles.type,
      slug: articles.slug,
      title: articles.title,
      excerpt: articles.excerpt,
      publishedAt: articles.publishedAt,
      viewsCount: virtualViewsSql, // ТЗ-03: счётчик на карточках (покрытие всех списков)
    })
    .from(articleCompanies)
    .innerJoin(articles, eq(articleCompanies.articleId, articles.id))
    .where(and(eq(articleCompanies.companyId, company.id), eq(articles.status, 'published')))
    .orderBy(sql`${articles.publishedAt} desc nulls last`)
    .limit(50);

  // Раунды финансирования — только если внесены (раздел 4.3)
  const rounds = await db
    .select()
    .from(fundingRounds)
    .where(eq(fundingRounds.companyId, company.id))
    .orderBy(desc(fundingRounds.date))
    .limit(50);

  res.json({ company, tickers: companyTickers, industries: companyIndustriesList, articles: companyArticles, fundingRounds: rounds });
});

const companySchema = z.object({
  slug: slugSchema,
  name: z.string().min(1),
  oneLiner: z.string().optional(),
  description: z.string().optional(),
  logoMediaId: z.number().int().optional(),
  website: z.string().url().refine((u) => /^https?:\/\//i.test(u), { message: 'website: только http(s)' }).optional(),
  country: z.string().optional(),
  foundedYear: z.number().int().optional(),
  isPublic: z.boolean().optional(),
  industryIds: z.array(z.number().int()).optional(),
});

entitiesRouter.post('/companies', authRequired, requireRole('admin', 'super_admin'), async (req, res) => {
  const parsed = companySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'validation', details: parsed.error.flatten() });
    return;
  }
  const { industryIds, ...data } = parsed.data;
  // 409 вместо ВЕЧНОГО зависания: без проверки уникальный конфликт slug улетал
  // в unhandledRejection (Express 4 не ловит async-ошибки) — клиент крутил
  // спинер бесконечно (баг «создаём… и ничего не происходит», 2026-11-26)
  const [hit] = await db.select({ id: companies.id }).from(companies).where(eq(companies.slug, data.slug)).limit(1);
  if (hit) {
    res.status(409).json({ error: 'Такой slug уже есть у компании', code: 'SLUG_EXISTS' });
    return;
  }
  try {
    const [company] = await db.insert(companies).values(data).returning();
    if (industryIds?.length) {
      await db.insert(companyIndustries).values(industryIds.map((industryId) => ({ companyId: company.id, industryId })));
    }
    res.status(201).json({ company });
  } catch (e) {
    if ((e as { code?: string }).code === '23505') {
      res.status(409).json({ error: 'Запись с таким slug уже есть', code: 'SLUG_EXISTS' });
      return;
    }
    throw e;
  }
});

// PATCH /api/companies/:id — редактирование карточки (admin)
entitiesRouter.patch('/companies/:id', authRequired, requireRole('admin', 'super_admin'), async (req, res) => {
  const id = Number(req.params.id);
  const parsed = companySchema.partial().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'validation', details: parsed.error.flatten() });
    return;
  }
  const { industryIds, ...data } = parsed.data;
  const [company] = await db.update(companies).set(data).where(eq(companies.id, id)).returning();
  if (!company) {
    res.status(404).json({ error: 'not found' });
    return;
  }
  if (industryIds) {
    await db.delete(companyIndustries).where(eq(companyIndustries.companyId, id));
    if (industryIds.length) {
      await db.insert(companyIndustries).values(industryIds.map((industryId) => ({ companyId: id, industryId })));
    }
  }
  res.json({ company });
});

// DELETE /api/companies/:id — только admin/super_admin.
// Каскадом удалятся: company_industries, company_trends, funding_rounds, article_companies.
// tickers.company_id — FK БЕЗ cascade: обнуляем вручную, иначе удаление упадёт.
// favorites/subscriptions/meta_fields — связь через entityType/ownerType + id без FK: чистим вручную.
entitiesRouter.delete('/companies/:id', authRequired, requireRole('admin', 'super_admin'), async (req, res) => {
  const id = Number(req.params.id);
  const [existing] = await db.select({ id: companies.id }).from(companies).where(eq(companies.id, id)).limit(1);
  if (!existing) {
    res.status(404).json({ error: 'not found' });
    return;
  }
  await db.transaction(async (tx) => {
    await tx.update(tickers).set({ companyId: null }).where(eq(tickers.companyId, id));
    await tx.delete(favorites).where(and(eq(favorites.entityType, 'company'), eq(favorites.entityId, id)));
    await tx.delete(subscriptions).where(and(eq(subscriptions.entityType, 'company'), eq(subscriptions.entityId, id)));
    await tx.delete(metaFields).where(and(eq(metaFields.ownerType, 'company'), eq(metaFields.ownerId, id)));
    await tx.delete(companies).where(eq(companies.id, id));
  });
  res.json({ ok: true });
});

// POST /api/companies/:id/rounds — раунд финансирования (admin).
// sourceUrl обязателен: каждая цифра — со ссылкой на новость/раскрытие.
const roundSchema = z.object({
  stage: z.string().optional(), // seed | series-a..e | ipo | grant | mna
  date: z.coerce.date().optional(),
  amount: z.string().optional(), // NUMERIC приходит строкой, чтобы не терять точность
  currency: z.string().optional(),
  postMoneyValuation: z.string().optional(),
  investors: z.array(z.string()).optional(),
  sourceUrl: z.string().url().refine((u) => /^https?:\/\//i.test(u), { message: 'sourceUrl: только http(s)' }),
  status: z.string().optional(),
});

entitiesRouter.post('/companies/:id/rounds', authRequired, requireRole('admin', 'super_admin'), async (req, res) => {
  const companyId = Number(req.params.id);
  const parsed = roundSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'validation', details: parsed.error.flatten() });
    return;
  }
  const [company] = await db.select({ id: companies.id }).from(companies).where(eq(companies.id, companyId)).limit(1);
  if (!company) {
    res.status(404).json({ error: 'company not found' });
    return;
  }
  const { date, ...rest } = parsed.data;
  const [round] = await db
    .insert(fundingRounds)
    .values({ ...rest, date: date ? date.toISOString().slice(0, 10) : undefined, companyId })
    .returning();
  res.status(201).json({ round });
});

// ---------- Тарифные планы (пейволл, модель PULSE PAYMENTS.md §3.1) ----------

const planSchema = z.object({
  slug: slugSchema,
  name: z.string().min(1),
  description: z.string().optional(),
  priceMonthly: z.string().optional(), // NUMERIC строкой, точность
  priceYearly: z.string().optional(),
  yearlyDiscount: z.number().int().optional(),
  features: z.record(z.string(), z.unknown()).optional(), // {telegram,email,aiSummary,earlyAccess,...}
  isActive: z.boolean().optional(),
  comingSoonLabel: z.string().nullable().optional(),
  sortOrder: z.number().int().optional(),
});

entitiesRouter.get('/tariff-plans', async (_req, res) => {
  const plans = await db.select().from(tariffPlans).orderBy(tariffPlans.sortOrder);
  res.json({ plans: plans.map((p) => ({ ...p, features: JSON.parse(p.features) })) });
});

entitiesRouter.post('/tariff-plans', authRequired, requireRole('admin', 'super_admin'), async (req, res) => {
  const parsed = planSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'validation', details: parsed.error.flatten() });
    return;
  }
  const { features, slug, ...data } = parsed.data;
  const values = { slug, ...data, features: JSON.stringify(features ?? {}) };
  const [row] = await db.insert(tariffPlans).values(values)
    .onConflictDoUpdate({
      target: tariffPlans.slug,
      set: { ...data, features: JSON.stringify(features ?? {}) }, // slug не трогаем
    })
    .returning();
  res.status(201).json({ plan: { ...row, features: JSON.parse(row.features) } });
});

// PATCH /api/tariff-plans/:id — редактирование плана
entitiesRouter.patch('/tariff-plans/:id', authRequired, requireRole('admin', 'super_admin'), async (req, res) => {
  const parsed = planSchema.omit({ slug: true }).partial().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'validation', details: parsed.error.flatten() });
    return;
  }
  const { features, ...data } = parsed.data;
  const updates: Record<string, unknown> = { ...data };
  if (features) updates.features = JSON.stringify(features);
  const [row] = await db.update(tariffPlans).set(updates).where(eq(tariffPlans.id, Number(req.params.id))).returning();
  if (!row) {
    res.status(404).json({ error: 'not found' });
    return;
  }
  res.json({ plan: { ...row, features: JSON.parse(row.features) } });
});

// ---------- Тикеры ----------

// GET /api/tickers?q=spc — автодополнение для привязок в админке
entitiesRouter.get('/tickers', async (req, res) => {
  const q = req.query.q as string | undefined;
  const rows = await db
    .select({
      id: tickers.id,
      name: tickers.symbol, // EntityCloud/фильтры ищут по name — у тикеров подпись = символ
      symbol: tickers.symbol,
      slug: tickers.slug,
      exchange: tickers.exchange,
      companyId: tickers.companyId,
      companyName: companies.name,
    })
    .from(tickers)
    .leftJoin(companies, eq(tickers.companyId, companies.id))
    .where(
      q
        ? or(
            ilike(tickers.symbol, `%${q.toUpperCase()}%`),
            ilike(tickers.symbol, `%${translit(q).toUpperCase()}%`),
            ilike(tickers.slug, `%${translit(q).toLowerCase()}%`),
          )
        : undefined,
    )
    .orderBy(tickers.symbol)
    .limit(50);
  res.json({ tickers: rows });
});

const tickerSchema = z.object({
  slug: slugSchema,
  symbol: z.string().min(1),
  companyId: z.number().int().optional(),
  exchange: z.string().optional(),
  currency: z.string().optional(),
  instrument: z.string().optional(),
});

entitiesRouter.post('/tickers', authRequired, requireRole('admin', 'super_admin'), async (req, res) => {
  const parsed = tickerSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'validation', details: parsed.error.flatten() });
    return;
  }
  const [hit] = await db.select({ id: tickers.id }).from(tickers).where(eq(tickers.symbol, parsed.data.symbol)).limit(1);
  if (hit) {
    res.status(409).json({ error: 'Такой тикер уже есть', code: 'SYMBOL_EXISTS' });
    return;
  }
  try {
    const [ticker] = await db.insert(tickers).values(parsed.data).returning();
    res.status(201).json({ ticker });
  } catch (e) {
    // у tickers два unique: symbol и slug (SPCX/spcx) — любой конфликт → 409, не висим
    if ((e as { code?: string }).code === '23505') {
      res.status(409).json({ error: 'Тикер с таким символом или slug уже есть', code: 'SYMBOL_EXISTS' });
      return;
    }
    throw e;
  }
});

// DELETE /api/tickers/:id — только admin/super_admin.
// article_tickers удаляются каскадом; subscriptions (entityType='ticker') — без FK, чистим вручную.
entitiesRouter.delete('/tickers/:id', authRequired, requireRole('admin', 'super_admin'), async (req, res) => {
  const id = Number(req.params.id);
  const [existing] = await db.select({ id: tickers.id }).from(tickers).where(eq(tickers.id, id)).limit(1);
  if (!existing) {
    res.status(404).json({ error: 'not found' });
    return;
  }
  await db.transaction(async (tx) => {
    await tx.delete(subscriptions).where(and(eq(subscriptions.entityType, 'ticker'), eq(subscriptions.entityId, id)));
    await tx.delete(tickers).where(eq(tickers.id, id));
  });
  res.json({ ok: true });
});

// ---------- Индустрии ----------

entitiesRouter.get('/industries', async (_req, res) => {
  const rows = await db.select().from(industries).orderBy(industries.name).limit(100);
  res.json({ industries: rows });
});

entitiesRouter.post('/industries', authRequired, requireRole('admin', 'super_admin'), async (req, res) => {
  const parsed = z.object({ slug: slugSchema, name: z.string().min(1), description: z.string().optional() }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'validation', details: parsed.error.flatten() });
    return;
  }
  const [hit] = await db.select({ id: industries.id }).from(industries).where(eq(industries.slug, parsed.data.slug)).limit(1);
  if (hit) {
    res.status(409).json({ error: 'Такой slug уже есть у индустрии', code: 'SLUG_EXISTS' });
    return;
  }
  try {
    const [row] = await db.insert(industries).values(parsed.data).returning();
    res.status(201).json({ industry: row });
  } catch (e) {
    // гонка двух параллельных созданий: препроверка прошла у обоих (аудит ревью)
    if ((e as { code?: string }).code === '23505') {
      res.status(409).json({ error: 'Запись с таким slug уже есть', code: 'SLUG_EXISTS' });
      return;
    }
    throw e;
  }
});

// DELETE /api/industries/:id — только admin/super_admin.
// company_industries, trend_industries, article_industries удаляются каскадом.
entitiesRouter.delete('/industries/:id', authRequired, requireRole('admin', 'super_admin'), async (req, res) => {
  const id = Number(req.params.id);
  const [existing] = await db.select({ id: industries.id }).from(industries).where(eq(industries.id, id)).limit(1);
  if (!existing) {
    res.status(404).json({ error: 'not found' });
    return;
  }
  await db.delete(industries).where(eq(industries.id, id));
  res.json({ ok: true });
});

// ---------- Тренды ----------

entitiesRouter.get('/trends', async (req, res) => {
  // ТЗ-13: серверная фильтрация по ?q — админка (ContentMaster) шлёт подстроку
  // вместо выкачивания всех 100 трендов и фильтрации на клиенте.
  const q = (req.query.q as string | undefined)?.trim();
  const rows = await db
    .select({ trend: trends, coverUrl: media.filePath })
    .from(trends)
    .leftJoin(media, eq(trends.coverMediaId, media.id))
    .where(
      q
        ? or(ilike(trends.name, `%${q.slice(0, 60)}%`), ilike(trends.slug, `%${translit(q).slice(0, 60)}%`))
        : undefined,
    )
    .orderBy(trends.name)
    .limit(q ? 20 : 100);
  res.json({ trends: rows.map(({ trend, coverUrl }) => ({ ...trend, coverUrl })) });
});

// GET /api/trends/kosmos — лендинг-тренд: лонгрид + статьи
// ТЗ-06 (аддендум v2.1 №8): лента тренда фильтруется по пейволлу — иначе анону
// в кандидаты автоподгрузки («следующий материал») попадали бы закрытые статьи
// и страница превращалась бы в череду встроенных paywall-блоков.
entitiesRouter.get('/trends/:slug', optionalAuth, async (req, res) => {
  const [trend] = await db.select().from(trends).where(eq(trends.slug, req.params.slug)).limit(1);
  if (!trend) {
    res.status(404).json({ error: 'not found' });
    return;
  }
  const conditions: SQL[] = [eq(articleTrends.trendId, trend.id), eq(articles.status, 'published')];
  const acc = accessCondition(req.user, isAdmin(req.user?.role));
  if (acc) conditions.push(acc);
  const trendArticles = await db
    .select({
      id: articles.id,
      type: articles.type,
      slug: articles.slug,
      title: articles.title,
      excerpt: articles.excerpt,
      publishedAt: articles.publishedAt,
      coverUrl: media.filePath,
      videoUrl: articles.videoUrl,
      viewsCount: virtualViewsSql, // ТЗ-03
    })
    .from(articleTrends)
    .innerJoin(articles, eq(articleTrends.articleId, articles.id))
    .leftJoin(media, eq(articles.coverMediaId, media.id))
    .where(and(...conditions))
    .orderBy(sql`${articles.publishedAt} desc nulls last`)
    .limit(50);
  // обложка тренда + SEO meta — редактору (2026-11-20)
  const [cover] = await db.select({ filePath: media.filePath }).from(media)
    .where(eq(media.id, trend.coverMediaId ?? -1)).limit(1);
  const [meta] = await db.select({ value: metaFields.value }).from(metaFields)
    .where(and(eq(metaFields.ownerType, 'trend'), eq(metaFields.ownerId, trend.id), eq(metaFields.key, 'meta_description'))).limit(1);
  res.json({ trend, articles: trendArticles, coverUrl: cover?.filePath ?? null, meta: { description: meta?.value ?? null } });
});

const trendSchema = z.object({
  slug: slugSchema,
  name: z.string().min(1),
  description: z.string().optional(), // лонгрид лендинга
  status: z.enum(['active', 'closed']).optional(),
  coverMediaId: z.number().int().nullable().optional(), // 2026-11-20: обложка как у статей (null — снять)
  metaDescription: z.string().max(300).optional(), // SEO (meta_fields, ownerType 'trend')
});

// meta_description тренда — в meta_fields, как у статей
async function saveTrendMeta(trendId: number, value: string): Promise<void> {
  await db.insert(metaFields)
    .values({ ownerType: 'trend', ownerId: trendId, key: 'meta_description', value })
    .onConflictDoUpdate({ target: [metaFields.ownerType, metaFields.ownerId, metaFields.key], set: { value } });
}

entitiesRouter.post('/trends', authRequired, requireRole('admin', 'super_admin'), async (req, res) => {
  const parsed = trendSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'validation', details: parsed.error.flatten() });
    return;
  }
  const { metaDescription, ...data } = parsed.data;
  // 409 вместо пустого 500 при коллизии slug (как в статьях)
  const [hit] = await db.select({ id: trends.id }).from(trends).where(eq(trends.slug, data.slug)).limit(1);
  if (hit) {
    res.status(409).json({ error: 'Такой slug уже есть у тренда', code: 'SLUG_EXISTS' });
    return;
  }
  let row: typeof trends.$inferSelect;
  try {
    [row] = await db.insert(trends).values(data).returning();
  } catch (e) {
    // гонка параллельных созданий: препроверка не спасает — конфликт slug → 409
    if ((e as { code?: string }).code === '23505') {
      res.status(409).json({ error: 'Такой slug уже есть у тренда', code: 'SLUG_EXISTS' });
      return;
    }
    throw e;
  }
  if (metaDescription) await saveTrendMeta(row.id, metaDescription);
  res.status(201).json({ trend: row });
});

// PATCH /api/trends/:id — редактирование тренда (admin)
entitiesRouter.patch('/trends/:id', authRequired, requireRole('admin', 'super_admin'), async (req, res) => {
  const parsed = trendSchema.partial().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'validation', details: parsed.error.flatten() });
    return;
  }
  const { metaDescription, ...data } = parsed.data;
  const [row] = await db.update(trends).set(data).where(eq(trends.id, Number(req.params.id))).returning();
  if (!row) {
    res.status(404).json({ error: 'not found' });
    return;
  }
  if (metaDescription !== undefined) await saveTrendMeta(row.id, metaDescription);
  res.json({ trend: row });
});

// DELETE /api/trends/:id — только admin/super_admin.
// Каскадом удалятся: article_trends, trend_industries, company_trends.
// favorites/subscriptions/meta_fields — без FK (entityType/ownerType + id), чистим вручную.
entitiesRouter.delete('/trends/:id', authRequired, requireRole('admin', 'super_admin'), async (req, res) => {
  const id = Number(req.params.id);
  const [existing] = await db.select({ id: trends.id }).from(trends).where(eq(trends.id, id)).limit(1);
  if (!existing) {
    res.status(404).json({ error: 'not found' });
    return;
  }
  await db.transaction(async (tx) => {
    await tx.delete(favorites).where(and(eq(favorites.entityType, 'trend'), eq(favorites.entityId, id)));
    await tx.delete(subscriptions).where(and(eq(subscriptions.entityType, 'trend'), eq(subscriptions.entityId, id)));
    await tx.delete(metaFields).where(and(eq(metaFields.ownerType, 'trend'), eq(metaFields.ownerId, id)));
    await tx.delete(trends).where(eq(trends.id, id));
  });
  res.json({ ok: true });
});
