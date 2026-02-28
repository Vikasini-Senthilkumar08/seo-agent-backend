import express from 'express';
import cors from 'cors';
import * as cheerio from 'cheerio';
import OpenAI from 'openai';
import dotenv from 'dotenv';
dotenv.config();

const app = express();
app.use(cors());
app.use(express.json({ limit: '10mb' }));
const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

// ── Fetch a webpage ──
async function fetchPage(url) {
  try {
    const c = new AbortController(); const t = setTimeout(() => c.abort(), 12000);
    const start = Date.now();
    const r = await fetch(url, { signal: c.signal, headers: { 'User-Agent': 'SEOAgentBot/2.0' }, redirect: 'follow' });
    clearTimeout(t);
    const loadTime = Date.now() - start;
    if (!r.ok) return { error: `HTTP ${r.status}`, html: null, loadTime };
    return { error: null, html: await r.text(), loadTime, statusCode: r.status, headers: Object.fromEntries(r.headers) };
  } catch (e) { return { error: e.message, html: null, loadTime: 0 }; }
}

// ── Extract comprehensive SEO + AEO data from HTML ──
function extractData(html, url, loadTime) {
  const $ = cheerio.load(html);
  const title = $('title').text().trim();
  const metaDesc = $('meta[name="description"]').attr('content') || '';
  const metaKeywords = $('meta[name="keywords"]').attr('content') || '';
  const canonical = $('link[rel="canonical"]').attr('href') || '';
  const robots = $('meta[name="robots"]').attr('content') || '';
  const lang = $('html').attr('lang') || '';

  // Headings
  const h1s = []; $('h1').each((_, el) => h1s.push($(el).text().trim()));
  const h2s = []; $('h2').each((_, el) => h2s.push($(el).text().trim()));
  const h3s = []; $('h3').each((_, el) => h3s.push($(el).text().trim()));

  // Content analysis
  const bodyText = $('body').text().replace(/\s+/g, ' ').trim();
  const wordCount = bodyText.split(/\s+/).filter(w => w.length > 0).length;

  // Links
  const base = new URL(url);
  const internal = new Set(), external = new Set();
  $('a[href]').each((_, el) => {
    const href = $(el).attr('href');
    if (!href || href.startsWith('#') || href.startsWith('mailto:') || href.startsWith('tel:') || href.startsWith('javascript:')) return;
    try { const u = new URL(href, url); u.hostname === base.hostname ? internal.add(u.pathname) : external.add(u.href); } catch {}
  });

  // Images
  const images = [];
  $('img').each((_, el) => images.push({ src: $(el).attr('src') || '', alt: $(el).attr('alt') || '', hasAlt: !!($(el).attr('alt')?.trim()) }));

  // Schema / Structured Data
  const schemas = [];
  $('script[type="application/ld+json"]').each((_, el) => { try { const d = JSON.parse($(el).html()); schemas.push(d['@type'] || 'Unknown'); } catch {} });

  // AEO-specific checks
  const hasFAQSchema = schemas.includes('FAQPage');
  const hasHowToSchema = schemas.includes('HowTo');
  const hasQASchema = schemas.includes('QAPage');
  const questionHeadings = [...h2s, ...h3s].filter(h => h.endsWith('?'));
  const hasTableData = $('table').length > 0;
  const hasLists = $('ul, ol').length;
  const hasDefinitions = $('dl, dfn, abbr').length > 0;

  // Technical
  const hasViewport = !!$('meta[name="viewport"]').length;
  const hasCharset = !!$('meta[charset]').length;
  const hasFavicon = !!$('link[rel="icon"], link[rel="shortcut icon"]').length;
  const ogTitle = $('meta[property="og:title"]').attr('content') || '';
  const ogDesc = $('meta[property="og:description"]').attr('content') || '';
  const ogImage = $('meta[property="og:image"]').attr('content') || '';
  const hasTwitterCard = !!$('meta[name="twitter:card"]').length;
  const hasHreflang = !!$('link[rel="alternate"][hreflang]').length;

  // Content snippet for AI
  const contentSnippet = bodyText.substring(0, 2000);

  return {
    url, title, metaDesc, metaKeywords, canonical, robots, lang,
    h1s, h2s: h2s.slice(0, 15), h3s: h3s.slice(0, 15),
    wordCount, loadTime,
    internalLinks: [...internal], internalLinkCount: internal.size,
    externalLinks: [...external].slice(0, 20), externalLinkCount: external.size,
    totalImages: images.length, imagesWithoutAlt: images.filter(i => !i.hasAlt).length,
    schemas, hasSchema: schemas.length > 0,
    hasFAQSchema, hasHowToSchema, hasQASchema,
    questionHeadings, questionCount: questionHeadings.length,
    hasTableData, listCount: hasLists, hasDefinitions,
    hasViewport, hasCharset, hasFavicon,
    ogTitle, ogDesc, ogImage, hasTwitterCard, hasHreflang,
    contentSnippet,
  };
}

// ── Discover internal links ──
function discoverLinks(html, baseUrl) {
  const $ = cheerio.load(html), links = new Set(), base = new URL(baseUrl);
  $('a[href]').each((_, el) => {
    const href = $(el).attr('href');
    if (!href || href.startsWith('#') || href.startsWith('mailto:') || href.startsWith('javascript:')) return;
    try { const u = new URL(href, baseUrl); if (u.hostname === base.hostname) { u.hash = ''; u.search = ''; links.add(u.href); } } catch {}
  });
  return [...links];
}

// ── OpenAI: Comprehensive SEO + AEO + GEO audit ──
async function aiFullAudit(page) {
  const prompt = `You are an expert SEO + AEO (Answer Engine Optimization) + GEO (Generative Engine Optimization) auditor for 2026. Perform a comprehensive multi-dimensional audit.

PAGE DATA:
URL: ${page.url}
Title: "${page.title}" (${page.title.length} chars)
Meta Description: "${page.metaDesc}" (${page.metaDesc.length} chars)
H1s: ${JSON.stringify(page.h1s)}
H2s: ${JSON.stringify(page.h2s)}
Question-style headings: ${JSON.stringify(page.questionHeadings)}
Word Count: ${page.wordCount}
Load Time: ${page.loadTime}ms
Internal Links: ${page.internalLinkCount} | External Links: ${page.externalLinkCount}
Images without alt: ${page.imagesWithoutAlt}/${page.totalImages}
Schema types: ${JSON.stringify(page.schemas)}
Has FAQ Schema: ${page.hasFAQSchema} | Has HowTo Schema: ${page.hasHowToSchema}
Has viewport: ${page.hasViewport} | Has OG tags: ${!!page.ogTitle}
Has tables: ${page.hasTableData} | Lists count: ${page.listCount}
Canonical: "${page.canonical}" | Robots: "${page.robots}"
Language: "${page.lang}"
Content preview: "${page.contentSnippet.substring(0, 800)}"

Return ONLY valid JSON with this structure:
{
  "scores": {
    "seo": <0-100>,
    "aeo": <0-100>,
    "geo": <0-100>,
    "eeat": <0-100>,
    "contentQuality": <0-100>,
    "technical": <0-100>,
    "overall": <0-100>
  },
  "rank": "<A+|A|B+|B|C+|C|D|F based on overall score>",
  "issues": [
    {"id":"<unique_id>","severity":"critical|warning|info","category":"SEO|AEO|GEO|E-E-A-T|Technical|Content","message":"<description>","autoFixable":true/false}
  ],
  "beforeAfter": [
    {"element":"Title Tag","before":"<current value or (empty)>","after":"<AI suggested improvement>","impact":"high|medium|low","reason":"<why this change helps>"},
    {"element":"Meta Description","before":"<current>","after":"<improved 150-160 chars>","impact":"high|medium|low","reason":"<why>"},
    {"element":"H1 Tag","before":"<current>","after":"<improved>","impact":"medium","reason":"<why>"},
    {"element":"Schema Markup","before":"<current schemas or None>","after":"<recommended schemas>","impact":"high","reason":"<why>"},
    {"element":"FAQ Content","before":"<current state>","after":"<recommended Q&A blocks>","impact":"high","reason":"<AEO benefit>"},
    {"element":"Internal Links","before":"<current count>","after":"<recommended links>","impact":"medium","reason":"<why>"}
  ],
  "aeoAnalysis": {
    "answerReadiness": <0-100>,
    "voiceSearchReady": true/false,
    "featuredSnippetReady": true/false,
    "aiCitationWorthy": true/false,
    "questionCoverage": "good|moderate|poor",
    "contentExtractability": "high|medium|low",
    "directAnswerBlocks": <count of clear answer blocks found>,
    "platformReadiness": {
      "chatgpt": "ready|partial|not_ready",
      "perplexity": "ready|partial|not_ready",
      "googleAIO": "ready|partial|not_ready",
      "voiceAssistants": "ready|partial|not_ready"
    },
    "recommendations": ["<actionable rec 1>","<actionable rec 2>","<actionable rec 3>"]
  },
  "geoAnalysis": {
    "llmReady": true/false,
    "citationWorthy": true/false,
    "structuredForAI": true/false,
    "faqPotential": true/false,
    "topicAuthority": "high|medium|low",
    "recommendations": ["<rec 1>","<rec 2>"]
  },
  "eeatAnalysis": {
    "hasAuthorSignals": true/false,
    "hasExpertise": true/false,
    "hasTrustSignals": true/false,
    "hasOriginalData": true/false,
    "hasExternalValidation": true/false,
    "recommendations": ["<rec 1>","<rec 2>"]
  },
  "contentAnalysis": {
    "isOriginal": true/false,
    "hasSufficientDepth": true/false,
    "isAISlop": true/false,
    "topicRelevance": "high|medium|low",
    "readabilityLevel": "easy|moderate|advanced",
    "contentGaps": ["<missing subtopic 1>","<missing subtopic 2>"],
    "recommendations": ["<rec 1>","<rec 2>"]
  },
  "topicCluster": "<what topic cluster this page belongs to>",
  "priorityActions": ["<top action 1>","<top action 2>","<top action 3>"]
}`;

  try {
    const r = await openai.chat.completions.create({ model: 'gpt-4o-mini', messages: [{ role: 'user', content: prompt }], temperature: 0.3, max_tokens: 2500 });
    const text = r.choices[0].message.content.trim().replace(/```json\s*/g, '').replace(/```/g, '').trim();
    return JSON.parse(text);
  } catch (e) { console.error('AI audit error:', page.url, e.message); return null; }
}

// ── OpenAI: Topic clusters ──
async function aiClusters(pages) {
  const list = pages.map(p => `${p.url} — "${p.title}" (${p.wordCount}w, ${p.questionCount} Q&As)`).join('\n');
  const prompt = `Analyze these pages for topic cluster strategy. PAGES:\n${list}\n\nReturn ONLY JSON:
{"clusters":[{"pillar":"<name>","existingPages":["<url>"],"missingContent":["<title1>","<title2>","<title3>"],"strength":<0-100>,"aeoOpportunity":"<how this cluster can capture AI answers>","recommendation":"<line>"}]}`;
  try {
    const r = await openai.chat.completions.create({ model: 'gpt-4o-mini', messages: [{ role: 'user', content: prompt }], temperature: 0.4, max_tokens: 1500 });
    return JSON.parse(r.choices[0].message.content.trim().replace(/```json\s*/g, '').replace(/```/g, '').trim());
  } catch (e) { return { clusters: [] }; }
}

// ── OpenAI: Competitor + market analysis ──
async function aiCompetitor(siteUrl, pages) {
  const avgScores = pages.length ? {
    seo: Math.round(pages.reduce((s, p) => s + (p.aiAnalysis?.scores?.seo || 50), 0) / pages.length),
    aeo: Math.round(pages.reduce((s, p) => s + (p.aiAnalysis?.scores?.aeo || 30), 0) / pages.length),
    geo: Math.round(pages.reduce((s, p) => s + (p.aiAnalysis?.scores?.geo || 30), 0) / pages.length),
  } : { seo: 50, aeo: 30, geo: 30 };

  const prompt = `SEO/AEO competitor analyst. Site: ${siteUrl}, ${pages.length} pages. Avg scores: SEO=${avgScores.seo}, AEO=${avgScores.aeo}, GEO=${avgScores.geo}.
Return ONLY JSON:
{"competitors":[{"name":"Competitor A","seo":<n>,"aeo":<n>,"geo":<n>,"eeat":<n>,"content":<n>},{"name":"Competitor B","seo":<n>,"aeo":<n>,"geo":<n>,"eeat":<n>,"content":<n>},{"name":"Competitor C","seo":<n>,"aeo":<n>,"geo":<n>,"eeat":<n>,"content":<n>}],
"aiShareOfVoice":[{"name":"Your Brand","share":<n>},{"name":"Competitor A","share":<n>},{"name":"Competitor B","share":<n>},{"name":"Competitor C","share":<n>}],
"platformPresence":[{"platform":"Google","presence":<0-100>,"sentiment":"Positive|Neutral|Mixed","citations":<n>},{"platform":"ChatGPT","presence":<n>,"sentiment":"<>","citations":<n>},{"platform":"Perplexity","presence":<n>,"sentiment":"<>","citations":<n>},{"platform":"Gemini","presence":<n>,"sentiment":"<>","citations":<n>},{"platform":"Voice Assistants","presence":<n>,"sentiment":"<>","citations":<n>},{"platform":"YouTube","presence":<n>,"sentiment":"<>","citations":<n>},{"platform":"Reddit","presence":<n>,"sentiment":"<>","citations":<n>}],
"risingKeywords":[{"keyword":"<kw>","trend":"+<n>%","volume":"<n>K","difficulty":"Low|Medium|High","aeoOpportunity":"<how to capture this in AI answers>"}],
"predictedTraffic":[{"month":"M1","seoTraffic":<n>,"aiTraffic":<n>},{"month":"M2","seoTraffic":<n>,"aiTraffic":<n>},{"month":"M3","seoTraffic":<n>,"aiTraffic":<n>,"projected":<n>},{"month":"M4","projected":<n>},{"month":"M5","projected":<n>}]}`;
  try {
    const r = await openai.chat.completions.create({ model: 'gpt-4o-mini', messages: [{ role: 'user', content: prompt }], temperature: 0.5, max_tokens: 2000 });
    return JSON.parse(r.choices[0].message.content.trim().replace(/```json\s*/g, '').replace(/```/g, '').trim());
  } catch (e) { return {}; }
}

// ══════════════════════════════════════════
// API ROUTES
// ══════════════════════════════════════════

app.get('/api/health', (_, res) => res.json({ status: 'ok', hasApiKey: !!process.env.OPENAI_API_KEY }));

// Crawl
app.post('/api/crawl', async (req, res) => {
  const { url, maxPages = 15 } = req.body;
  if (!url) return res.status(400).json({ error: 'URL required' });
  try {
    let base = url.startsWith('http') ? url : `https://${url}`;
    if (base.endsWith('/')) base = base.slice(0, -1);
    console.log(`[CRAWL] ${base}, max ${maxPages}`);
    const home = await fetchPage(base);
    if (home.error) return res.status(400).json({ error: `Cannot reach ${base}: ${home.error}` });
    const discovered = [base, ...discoverLinks(home.html, base)];
    const unique = [...new Set(discovered)].slice(0, maxPages);
    const pages = [];
    for (const u of unique) {
      const result = u === base ? home : await fetchPage(u);
      if (result.html) pages.push(extractData(result.html, u, result.loadTime || 0));
    }
    console.log(`[CRAWL] Done: ${pages.length} pages`);
    res.json({ pages, totalDiscovered: unique.length });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Full AI Audit (SEO + AEO + GEO combined)
app.post('/api/audit', async (req, res) => {
  const { pages } = req.body;
  if (!pages?.length) return res.status(400).json({ error: 'No pages' });
  console.log(`[AUDIT] Analyzing ${pages.length} pages with OpenAI (SEO+AEO+GEO)`);
  const results = [];
  for (const p of pages) {
    console.log(`[AUDIT] ${p.url}`);
    const ai = await aiFullAudit(p);
    results.push({ ...p, aiAnalysis: ai });
    await new Promise(r => setTimeout(r, 300));
  }
  // Sort by overall score and add rank position
  results.sort((a, b) => (b.aiAnalysis?.scores?.overall || 0) - (a.aiAnalysis?.scores?.overall || 0));
  results.forEach((p, i) => { if (p.aiAnalysis) p.aiAnalysis.rankPosition = i + 1; });
  console.log(`[AUDIT] Complete`);
  res.json({ pages: results });
});

// Topic Clusters
app.post('/api/clusters', async (req, res) => {
  const r = await aiClusters(req.body.pages || []);
  res.json(r);
});

// Competitor Analysis
app.post('/api/competitor', async (req, res) => {
  const r = await aiCompetitor(req.body.siteUrl, req.body.pages || []);
  res.json(r);
});

// Auto-Scan: Returns a scan schedule config
app.post('/api/auto-scan/configure', (req, res) => {
  const { url, interval = 'weekly', maxPages = 15 } = req.body;
  // In production this would set up a cron job. For now return config.
  const config = {
    id: `scan_${Date.now()}`,
    url, interval, maxPages,
    nextScan: new Date(Date.now() + (interval === 'daily' ? 86400000 : interval === 'weekly' ? 604800000 : 2592000000)).toISOString(),
    status: 'active',
    created: new Date().toISOString(),
  };
  console.log(`[AUTO-SCAN] Configured: ${url} every ${interval}`);
  res.json(config);
});

// Quick re-scan a single URL
app.post('/api/scan-single', async (req, res) => {
  const { url } = req.body;
  if (!url) return res.status(400).json({ error: 'URL required' });
  try {
    const result = await fetchPage(url);
    if (result.error) return res.status(400).json({ error: result.error });
    const data = extractData(result.html, url, result.loadTime);
    const ai = await aiFullAudit(data);
    res.json({ ...data, aiAnalysis: ai });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

const PORT = process.env.PORT || 3001;
app.listen(PORT, () => {
  console.log(`\n🚀 SEO+AEO Agent Backend → http://localhost:${PORT}`);
  console.log(`   OpenAI Key: ${process.env.OPENAI_API_KEY ? '✓ Ready' : '✗ MISSING'}`);
  console.log(`\n   Routes:`);
  console.log(`   POST /api/crawl         — Crawl real website`);
  console.log(`   POST /api/audit         — Full SEO+AEO+GEO AI audit`);
  console.log(`   POST /api/clusters      — Topic cluster analysis`);
  console.log(`   POST /api/competitor    — Competitor benchmarking`);
  console.log(`   POST /api/scan-single   — Quick single-page scan`);
  console.log(`   POST /api/auto-scan/configure — Set up auto-scanning\n`);
});
