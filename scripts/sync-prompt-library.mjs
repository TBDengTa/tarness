#!/usr/bin/env node
/**
 * Sync the built-in prompt library from open / free sources.
 *
 * Usage:
 *   node scripts/sync-prompt-library.mjs
 *   node scripts/sync-prompt-library.mjs --only=stylekit,motionsites
 *
 * Generated files are checked in so the app stays fully offline at runtime.
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT_DIR = path.join(ROOT, "apps/workbench-renderer/src/capabilities/promptLibrary/generated");
const DOC_PATH = path.join(ROOT, "docs/PROMPT_LIBRARY_SOURCES.md");

const CATEGORIES = [
  "网页与 UI 设计",
  "动效与 3D",
  "移动端与多屏",
  "提示词工程",
  "写作与内容",
  "营销与增长",
  "效率与职场",
  "学习与教育",
  "编程与技术",
  "角色扮演",
  "生活与健康",
];

const ONLY = process.argv
  .find((arg) => arg.startsWith("--only="))
  ?.slice("--only=".length)
  .split(",")
  .map((item) => item.trim())
  .filter(Boolean);

function enabled(id) {
  return !ONLY?.length || ONLY.includes(id);
}

/** @type {Map<string, {id:string,name:string,description:string,author:string,license:string,licenseUrl:string,homepage:string,count:number,kind:string}>} */
const sources = new Map();
/** @type {Array<Record<string, any>>} */
const entries = [];
/** @type {Map<string, Record<string, string>>} */
const bodies = new Map();

function source(id, info) {
  if (!sources.has(id)) sources.set(id, { ...info, count: 0 });
  return sources.get(id);
}

function cleanText(value) {
  return String(value ?? "")
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function clip(value, max = 120) {
  const text = cleanText(value).replace(/\s+/g, " ");
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function normalizedId(sourceId, rawId) {
  const slug = String(rawId)
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `${sourceId}:${slug || "entry"}`;
}

function pickUniqueStrings(values, max = 5) {
  const seen = new Set();
  const out = [];
  for (const value of values) {
    const text = cleanText(value);
    if (!text || seen.has(text)) continue;
    seen.add(text);
    out.push(text);
    if (out.length >= max) break;
  }
  return out;
}

function extractHexColors(text) {
  const found = [];
  for (const match of String(text).matchAll(/#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b/g)) {
    let hex = match[0].toLowerCase();
    if (hex.length === 4) hex = `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}`;
    if (!found.includes(hex)) found.push(hex);
    if (found.length >= 5) break;
  }
  return found;
}

function stripMarkdown(value) {
  return cleanText(value)
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)]\([^)]*\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^[-*+]\s+/gm, "")
    .replace(/^>\s?/gm, "")
    .replace(/[*_`~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function parseScalar(raw) {
  let value = raw.trim();
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    try {
      if (value.startsWith('"')) return JSON.parse(value);
    } catch {
      /* fall through */
    }
    return value.slice(1, -1);
  }
  if (value.startsWith("[") && value.endsWith("]")) {
    return value
      .slice(1, -1)
      .split(",")
      .map((item) => parseScalar(item))
      .filter(Boolean);
  }
  return value;
}

function parseFrontmatter(markdown) {
  const text = String(markdown ?? "").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  const match = /^---\n([\s\S]*?)\n---\n?/.exec(text);
  if (!match) return { attributes: {}, body: text };
  const attributes = {};
  for (const line of match[1].split("\n")) {
    const pair = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (pair) attributes[pair[1]] = parseScalar(pair[2]);
  }
  return { attributes, body: text.slice(match[0].length) };
}

function extractMarkdownSection(body, heading) {
  const escaped = heading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`^##\\s+${escaped}\\s*$([\\s\\S]*?)(?=^##\\s+|\\s*$)`, "m").exec(body);
  return match?.[1]?.trim() ?? "";
}

function stripOuterFence(text) {
  return cleanText(text)
    .replace(/^`{3,}[^\n]*\n/, "")
    .replace(/\n`{3,}\s*$/, "")
    .trim();
}

function hashText(value) {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function assertEntry(entry, content) {
  if (!entry.id || !entry.title || !entry.summary || !entry.category || !entry.source) {
    throw new Error(`Invalid prompt entry: ${JSON.stringify({ id: entry.id, title: entry.title, source: entry.source })}`);
  }
  if (!CATEGORIES.includes(entry.category)) throw new Error(`Unknown category: ${entry.category}`);
  if (!content || content.length < 30) throw new Error(`Prompt content too short: ${entry.id}`);
}

function addEntry(sourceId, raw, content) {
  const text = cleanText(content);
  const id = raw.id ?? normalizedId(sourceId, `${raw.title}-${hashText(text)}`);
  const info = sources.get(sourceId);
  if (!info) throw new Error(`Unknown source: ${sourceId}`);
  if (bodies.has(id)) return;
  const entry = {
    id,
    title: clip(raw.title, 120),
    summary: clip(raw.summary, 160),
    category: raw.category,
    tags: pickUniqueStrings(raw.tags ?? [], 4),
    source: sourceId,
    sourceName: info.name,
    author: cleanText(raw.author || info.author),
    license: info.license,
    licenseUrl: info.licenseUrl,
    sourceUrl: raw.sourceUrl || info.homepage,
    language: raw.language || "zh",
    kind: raw.kind || "prompt",
    colors: (raw.colors ?? []).slice(0, 5),
    words: text.length,
    hasVariables: /\{\{[^{}]+\}\}|\[[^\]\n]{1,40}\]/.test(text),
  };
  assertEntry(entry, text);
  entries.push(entry);
  bodies.set(id, text);
  info.count += 1;
}

async function fetchText(url, { timeout = 30000, retries = 2, headers = {} } = {}) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const response = await fetch(url, {
        headers: { "User-Agent": "tarness-prompt-library-sync/1.0", ...headers },
        signal: AbortSignal.timeout(timeout),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
      return await response.text();
    } catch (error) {
      lastError = error;
      if (attempt < retries) await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)));
    }
  }
  throw lastError;
}

async function fetchJson(url, options) {
  return JSON.parse(await fetchText(url, options));
}

async function mapPool(items, worker, concurrency = 8) {
  const results = new Array(items.length);
  let cursor = 0;
  const run = async () => {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await worker(items[index], index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, run));
  return results;
}

function inferChineseCategory(text) {
  const s = String(text ?? "");
  if (/代码|编程|程序|开发|算法|sql|python|javascript|java|前端|后端|调试/i.test(s)) return "编程与技术";
  if (/营销|广告|销售|市场|增长|电商|运营|直播|seo/i.test(s)) return "营销与增长";
  if (/翻译|英语|学习|教育|论文|读书|记忆|课程|考试|教师/i.test(s)) return "学习与教育";
  if (/写作|文案|润色|小说|诗歌|文章|报告|标题|剧本/i.test(s)) return "写作与内容";
  if (/健身|健康|饮食|菜谱|旅行|生活|情感|心理|美容|穿搭|运动/i.test(s)) return "生活与健康";
  if (/提示词|prompt|chatgpt|ai\b/i.test(s)) return "提示词工程";
  return "效率与职场";
}

function inferEnglishCategory(act, prompt) {
  const s = `${act} ${prompt}`.toLowerCase();
  if (/developer|programmer|software|code|sql|linux|python|javascript|typescript|react|java\b|devops|algorithm|debug/.test(s)) return "编程与技术";
  if (/marketing|sales|seo|advertis|copywriter|brand|social media|growth/.test(s)) return "营销与增长";
  if (/teacher|tutor|coach|student|educat|language|translator|learn|professor/.test(s)) return "学习与教育";
  if (/writer|author|editor|poet|story|script|screenplay|blog|content/.test(s)) return "写作与内容";
  if (/doctor|nurse|nutrition|fitness|trainer|chef|travel|health|therapist|life coach/.test(s)) return "生活与健康";
  if (/chatgpt|prompt|ai assistant|machine learning|data scientist/.test(s)) return "提示词工程";
  return "角色扮演";
}

// ---------------------------------------------------------------------------
// StyleKit — MIT (https://github.com/AnxForever/stylekit)
// ---------------------------------------------------------------------------
async function syncStyleKit() {
  const info = source("stylekit", {
    id: "stylekit",
    name: "StyleKit",
    description: "开源视觉风格库：154 套网页设计风格、设计令牌与可直接复制给 AI 的界面规范。",
    author: "AnxForever",
    license: "MIT",
    licenseUrl: "https://github.com/AnxForever/stylekit/blob/dev/LICENSE",
    homepage: "https://www.stylekit.top/zh",
    kind: "design",
  });
  const catalog = await fetchJson("https://www.stylekit.top/api/styles");
  const styles = Array.isArray(catalog.styles) ? catalog.styles : [];
  console.log(`[stylekit] styles: ${styles.length}`);
  const rows = await mapPool(
    styles,
    async (style) => {
      try {
        const markdown = stripOuterFence(await fetchText(`https://www.stylekit.top/api/styles/${encodeURIComponent(style.slug)}/md`, { timeout: 30000 }));
        const colors = [
          style.colors?.primary,
          style.colors?.secondary,
          ...(Array.isArray(style.colors?.accent) ? style.colors.accent : []),
        ]
          .filter((value) => typeof value === "string" && /^#/.test(value))
          .map((value) => value.toLowerCase());
        const colorList = pickUniqueStrings([...colors, ...extractHexColors(markdown)], 5);
        addEntry(
          "stylekit",
          {
            id: `stylekit:${style.slug}`,
            title: style.name || style.nameEn || style.slug,
            summary: style.description || style.descriptionEn || `StyleKit 精选界面风格：${style.nameEn || style.name}`,
            category: "网页与 UI 设计",
            tags: pickUniqueStrings([...(style.keywords ?? []), ...(style.tags ?? []), "设计风格", "StyleKit"], 4),
            sourceUrl: `https://www.stylekit.top/zh/styles/${style.slug}`,
            language: "en",
            kind: "design",
            colors: colorList,
          },
          markdown,
        );
        return true;
      } catch (error) {
        console.warn(`[stylekit] skip ${style.slug}: ${error.message}`);
        return false;
      }
    },
    8,
  );
  console.log(`[stylekit] imported: ${rows.filter(Boolean).length}/${styles.length}`);
  void info;
}

// ---------------------------------------------------------------------------
// MotionSites — free entries from the MIT open-source prompt collection
// (https://motionsitesai-main.vercel.app)
// ---------------------------------------------------------------------------
async function syncMotionSites() {
  source("motionsites", {
    id: "motionsites",
    name: "MotionSites",
    description: "高质感动效与 3D 网站提示词，覆盖 Landing Page、Hero、SaaS、作品集与行业页面。",
    author: "MotionSites Community",
    license: "MIT",
    licenseUrl: "https://opensource.org/license/mit",
    homepage: "https://motionsites.ai/",
    kind: "motion",
  });
  const homepage = await fetchText("https://motionsitesai-main.vercel.app", { timeout: 15000 });
  const scriptPath = /src="([^"]*\/assets\/index-[^"]+\.js)"/.exec(homepage)?.[1];
  if (!scriptPath) throw new Error("Cannot locate MotionSites collection bundle");
  const bundle = await fetchText(`https://motionsitesai-main.vercel.app${scriptPath}`, { timeout: 60000 });
  const declaration = /([A-Za-z_$][\w$]*)=\[\{id:`[^`]+`,slug:`[^`]+`/.exec(bundle);
  if (!declaration) throw new Error("Cannot locate MotionSites prompt array");
  const start = declaration.index + declaration[1].length + 1;
  let index = start;
  let depth = 0;
  let quote = null;
  let escaped = false;
  let end = -1;
  for (; index < bundle.length; index++) {
    const char = bundle[index];
    if (quote) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'" || char === "`") {
      quote = char;
      continue;
    }
    if (char === "[" || char === "{" || char === "(") depth++;
    else if (char === "]" || char === "}" || char === ")") {
      depth--;
      if (depth === 0) {
        end = index + 1;
        break;
      }
    }
  }
  if (end < 0) throw new Error("Unterminated MotionSites prompt array");
  const list = vm.runInNewContext(`(${bundle.slice(start, end)})`, Object.create(null), { timeout: 5000 });
  console.log(`[motionsites] collection entries: ${list.length}`);
  let imported = 0;
  for (const item of list) {
    if (!item || typeof item.prompt !== "string") continue;
    if (item.originalCategory === "Premium") continue; // keep free/open entries only
    const prompt = cleanText(item.prompt);
    if (prompt.length < 80) continue;
    const title = cleanText(item.title || item.id || item.slug);
    const tagLine = Array.isArray(item.tags) ? item.tags.filter((tag) => typeof tag === "string") : [];
    const isMotion = /3d|webgl|three\.?js|shader|animation|motion|gsap|framer|parallax|scroll/i.test(
      `${item.category} ${title} ${prompt.slice(0, 600)}`,
    );
    const summary = `${cleanText(item.category || "Landing Page")} · ${isMotion ? "动效与 3D" : "网页"}提示词，适用于 ${cleanText(
      item.pageType || "landing page",
    )} 页面，用 React / Tailwind 还原完整视觉与交互细节。`;
    addEntry(
      "motionsites",
      {
        id: normalizedId("motionsites", item.slug || item.id),
        title: `${title} · ${cleanText(item.category || "Landing Page")}`,
        summary,
        category: isMotion ? "动效与 3D" : "网页与 UI 设计",
        tags: pickUniqueStrings([item.category, item.pageType, ...tagLine, "MotionSites"], 4),
        author: "MotionSites Community",
        sourceUrl: `https://motionsites.ai/design/${item.slug || item.id}`,
        language: "en",
        kind: isMotion ? "motion" : "design",
        colors: extractHexColors(prompt),
      },
      prompt,
    );
    imported++;
  }
  console.log(`[motionsites] imported free entries: ${imported}`);
}

// ---------------------------------------------------------------------------
// ScreenBench — MIT free styles (https://github.com/xintu1314/screenbench)
// ---------------------------------------------------------------------------
async function syncScreenBench() {
  source("screenbench", {
    id: "screenbench",
    name: "ScreenBench",
    description: "开源多屏 UI 设计系统：移动端、折叠屏、手表与 SaaS 仪表盘的完整风格指南与设计令牌。",
    author: "ScreenBench",
    license: "MIT",
    licenseUrl: "https://github.com/xintu1314/screenbench/blob/main/LICENSE",
    homepage: "https://screenbench.dev/",
    kind: "mobile",
  });
  const tree = await fetchJson("https://api.github.com/repos/xintu1314/screenbench/contents/styles", {
    headers: { "User-Agent": "tarness-prompt-library-sync/1.0", Accept: "application/vnd.github+json" },
  });
  const dirs = (Array.isArray(tree) ? tree : []).filter((item) => item.type === "dir");
  console.log(`[screenbench] free styles: ${dirs.length}`);
  const imported = await mapPool(
    dirs,
    async (dir) => {
      try {
        const base = `https://raw.githubusercontent.com/xintu1314/screenbench/main/styles/${dir.name}`;
        const [metaText, guide, tokens] = await Promise.all([
          fetchText(`${base}/meta.json`),
          fetchText(`${base}/guide.md`),
          fetchText(`${base}/tokens.css`, { timeout: 20000 }),
        ]);
        const meta = JSON.parse(metaText);
        const name = cleanText(meta.name || meta.en || dir.name);
        const en = cleanText(meta.en || "");
        const content = [
          `# ${name}${en && en !== name ? ` ${en}` : ""}`,
          "",
          "请基于以下 ScreenBench 多屏 UI 设计系统，构建风格统一、可复用令牌与组件的完整界面：",
          "",
          cleanText(guide),
          "",
          "## 设计令牌（tokens.css）",
          "",
          "```css",
          cleanText(tokens),
          "```",
        ].join("\n");
        addEntry(
          "screenbench",
          {
            id: `screenbench:${dir.name}`,
            title: en ? `${name} · ${en}` : name,
            summary: meta.summary || `${meta.category || "多屏 UI"} · ${meta.scene || "界面设计"}设计系统`,
            category: "移动端与多屏",
            tags: pickUniqueStrings([meta.category, meta.scene, "多屏 UI", "设计系统"], 4),
            author: "ScreenBench",
            sourceUrl: `https://screenbench.dev/studio/`,
            language: "zh",
            kind: "mobile",
            colors: Array.isArray(meta.swatch) ? meta.swatch : extractHexColors(tokens),
          },
          content,
        );
        return true;
      } catch (error) {
        console.warn(`[screenbench] skip ${dir.name}: ${error.message}`);
        return false;
      }
    },
    6,
  );
  console.log(`[screenbench] imported: ${imported.filter(Boolean).length}/${dirs.length}`);
}

// ---------------------------------------------------------------------------
// Yao Open Prompts — CC BY 4.0 (https://github.com/yaojingang/yao-open-prompts)
// ---------------------------------------------------------------------------
const YAO_CATEGORY_MAP = {
  AI方法: "提示词工程",
  AI工作: "效率与职场",
  AI学习: "学习与教育",
  AI生活: "生活与健康",
  AI教育: "学习与教育",
  AI内容: "写作与内容",
  AI编程: "编程与技术",
  AI营销: "营销与增长",
  AI思考: "提示词工程",
};

async function syncYao() {
  source("yao", {
    id: "yao",
    name: "Yao Open Prompts",
    description: "姚金刚开源双语提示词合集，覆盖提示词工程、工作、学习、内容、营销与编程场景。",
    author: "姚金刚",
    license: "CC BY 4.0",
    licenseUrl: "https://github.com/yaojingang/yao-open-prompts/blob/main/LICENSE",
    homepage: "https://github.com/yaojingang/yao-open-prompts",
    kind: "productivity",
  });
  const tree = await fetchJson("https://api.github.com/repos/yaojingang/yao-open-prompts/git/trees/main?recursive=1", {
    headers: { "User-Agent": "tarness-prompt-library-sync/1.0", Accept: "application/vnd.github+json" },
  });
  const files = (tree.tree ?? []).filter(
    (item) => item.type === "blob" && item.path.startsWith("prompts/") && item.path.endsWith(".md") && !/\/README\.md$/i.test(item.path),
  );
  console.log(`[yao] prompt files: ${files.length}`);
  const rows = await mapPool(
    files,
    async (file) => {
      try {
        const markdown = await fetchText(`https://raw.githubusercontent.com/yaojingang/yao-open-prompts/main/${file.path}`, { timeout: 25000 });
        const { attributes, body } = parseFrontmatter(markdown);
        const rawPrompt = extractMarkdownSection(body, "Prompt");
        const content = stripOuterFence(rawPrompt || body);
        if (content.length < 60) return false;
        const intro = stripMarkdown(extractMarkdownSection(body, "简介"));
        const title = cleanText(attributes.title) || stripMarkdown((/^#\s+(.+)$/m.exec(body) ?? [])[1] || file.path);
        const sourceCategory = cleanText(attributes.category) || "AI方法";
        const category = YAO_CATEGORY_MAP[sourceCategory] || inferChineseCategory(`${sourceCategory} ${title}`);
        const rawTags = Array.isArray(attributes.tags)
          ? attributes.tags
          : String(attributes.tags ?? "")
              .split(/[,，、]/)
              .map((item) => item.trim())
              .filter(Boolean);
        const summary =
          intro ||
          `来自《姚金刚提示词合集》的${sourceCategory}提示词，适用于${cleanText(attributes.subcategory) || sourceCategory}场景。`;
        addEntry(
          "yao",
          {
            id: normalizedId("yao", file.path.replace(/^prompts\//, "").replace(/\.md$/, "")),
            title,
            summary,
            category,
            tags: pickUniqueStrings([sourceCategory, attributes.subcategory, ...rawTags, "中文提示词"], 4),
            author: cleanText(attributes.author) || "姚金刚",
            sourceUrl: `https://github.com/yaojingang/yao-open-prompts/blob/main/${file.path}`,
            language: "zh",
            kind: "productivity",
          },
          content,
        );
        return true;
      } catch (error) {
        console.warn(`[yao] skip ${file.path}: ${error.message}`);
        return false;
      }
    },
    8,
  );
  console.log(`[yao] imported: ${rows.filter(Boolean).length}/${files.length}`);
}

// ---------------------------------------------------------------------------
// ChatGPT Shortcut / AiShort — MIT (https://github.com/rockbenben/ChatGPT-Shortcut)
// ---------------------------------------------------------------------------
const AISHORT_TAG_LABELS = {
  write: "写作辅助",
  article: "文章报告",
  code: "编程开发",
  ai: "人工智能",
  living: "生活服务",
  interesting: "趣味科普",
  life: "生活",
  language: "语言翻译",
  education: "教育学习",
  tool: "工具",
  business: "商业职场",
};

async function syncAiShort() {
  source("aishort", {
    id: "aishort",
    name: "ChatGPT Shortcut",
    description: "AiShort 中文场景化提示词库，覆盖写作、编程、学习、职场与日常生活。",
    author: "AiShort / rockbenben",
    license: "MIT",
    licenseUrl: "https://github.com/rockbenben/ChatGPT-Shortcut/blob/main/LICENSE",
    homepage: "https://www.aishort.top/",
    kind: "productivity",
  });
  const list = await fetchJson("https://raw.githubusercontent.com/rockbenben/ChatGPT-Shortcut/main/src/data/prompt_zh-Hans.json", {
    timeout: 45000,
  });
  console.log(`[aishort] items: ${list.length}`);
  let imported = 0;
  for (const item of list) {
    const data = item?.["zh-Hans"];
    if (!data?.title || !data?.prompt) continue;
    const content = cleanText(data.prompt);
    if (content.length < 40) continue;
    const description = cleanText(data.description || data.remark || "");
    const summary = description || `面向「${cleanText(data.title)}」场景的中文提示词模板。`;
    const category = inferChineseCategory(`${data.title} ${description} ${data.remark ?? ""}`);
    const tags = [
      ...(Array.isArray(item.tags) ? item.tags.map((tag) => AISHORT_TAG_LABELS[tag]).filter(Boolean) : []),
      "中文模板",
    ];
    addEntry(
      "aishort",
      {
        id: normalizedId("aishort", `prompt-${item.id ?? data.title}`),
        title: data.title,
        summary,
        category,
        tags: pickUniqueStrings(tags, 4),
        author: "AiShort 社区",
        sourceUrl: item.website || "https://www.aishort.top/",
        language: "zh",
        kind: "productivity",
      },
      content,
    );
    imported++;
  }
  console.log(`[aishort] imported: ${imported}`);
}

// ---------------------------------------------------------------------------
// prompts.chat / awesome-chatgpt-prompts — CC0 1.0
// ---------------------------------------------------------------------------
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (inQuotes) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"') inQuotes = true;
    else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\n") {
      row.push(field);
      field = "";
      if (row.some((value) => value.length)) rows.push(row);
      row = [];
    } else if (char !== "\r") {
      field += char;
    }
  }
  if (field.length || row.length) {
    row.push(field);
    if (row.some((value) => value.length)) rows.push(row);
  }
  return rows;
}

const ROLE_SUMMARY = {
  编程与技术: "让 AI 扮演技术专家，辅助完成开发、调试与架构设计。",
  写作与内容: "让 AI 扮演内容创作者，辅助写作、润色与创意生成。",
  营销与增长: "让 AI 扮演营销顾问，辅助策划、文案与增长分析。",
  学习与教育: "让 AI 扮演导师或学习伙伴，辅助讲解、练习与反馈。",
  生活与健康: "让 AI 扮演生活顾问，提供健康、旅行与日常建议。",
  提示词工程: "让 AI 扮演提示词或 AI 助手，优化指令与协作流程。",
  角色扮演: "经典角色扮演提示词，让 AI 以指定身份完成任务。",
};

async function syncPromptsChat() {
  source("prompts", {
    id: "prompts",
    name: "prompts.chat",
    description: "原 Awesome ChatGPT Prompts 开源提示词库（CC0），精选通用角色、开发与专业任务提示词。",
    author: "prompts.chat community",
    license: "CC0 1.0",
    licenseUrl: "https://github.com/f/awesome-chatgpt-prompts/blob/main/LICENSE-CC0",
    homepage: "https://prompts.chat/",
    kind: "role",
  });
  const csv = await fetchText("https://raw.githubusercontent.com/f/awesome-chatgpt-prompts/main/prompts.csv", { timeout: 60000 });
  const rows = parseCsv(csv);
  const header = rows.shift() ?? [];
  const index = Object.fromEntries(header.map((name, i) => [name.trim(), i]));
  const all = rows
    .map((row) => ({
      act: cleanText(row[index.act ?? 0]),
      prompt: cleanText(row[index.prompt ?? 1]),
      forDevs: String(row[index.for_devs ?? 2] ?? "").toUpperCase() === "TRUE",
      type: cleanText(row[index.type ?? 3]).toUpperCase(),
      contributor: cleanText(row[index.contributor ?? 4]),
    }))
    .filter(
      (row) =>
        row.type === "TEXT" &&
        row.act.length >= 3 &&
        row.act.length <= 80 &&
        row.prompt.length >= 80 &&
        row.prompt.length <= 6000 &&
        !/jailbreak|ignore (all|previous) instructions|do anything now|\bDAN\b|nsfw|sexual|suicide|self[- ]harm|malware|phishing/i.test(
          `${row.act} ${row.prompt}`,
        ),
    );
  const seen = new Set();
  const unique = all.filter((row) => {
    const key = row.act.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const devRows = unique.filter((row) => row.forDevs);
  const otherRows = unique.filter((row) => !row.forDevs);
  const selectedDev = devRows.slice(0, 120);
  const needOther = Math.max(0, 300 - selectedDev.length);
  const step = Math.max(1, Math.floor(otherRows.length / Math.max(1, needOther)));
  const selectedOther = [];
  for (let i = 0; i < otherRows.length && selectedOther.length < needOther; i += step) selectedOther.push(otherRows[i]);
  const selected = [...selectedDev, ...selectedOther];
  console.log(`[prompts] csv rows: ${rows.length}, selected: ${selected.length}`);
  let imported = 0;
  for (const row of selected) {
    const category = inferEnglishCategory(row.act, row.prompt);
    const summary = `${ROLE_SUMMARY[category] ?? ROLE_SUMMARY["角色扮演"]}（角色：${row.act}）`;
    addEntry(
      "prompts",
      {
        id: normalizedId("prompts", `${row.act}-${hashText(row.prompt)}`),
        title: row.act,
        summary,
        category,
        tags: pickUniqueStrings([category, row.forDevs ? "开发者精选" : "通用角色", "英文原文"], 4),
        author: row.contributor || "prompts.chat community",
        sourceUrl: "https://prompts.chat/",
        language: "en",
        kind: category === "角色扮演" ? "role" : "productivity",
      },
      row.prompt,
    );
    imported++;
  }
  console.log(`[prompts] imported: ${imported}`);
}

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------
async function writeOutputs() {
  await mkdir(path.join(OUT_DIR, "sources"), { recursive: true });
  await mkdir(path.dirname(DOC_PATH), { recursive: true });

  const sourceList = [...sources.values()].filter((item) => item.count > 0);
  const sourceOrder = ["stylekit", "motionsites", "screenbench", "yao", "aishort", "prompts"];
  sourceList.sort((a, b) => sourceOrder.indexOf(a.id) - sourceOrder.indexOf(b.id));

  const sortedEntries = [...entries].sort((a, b) => {
    const sourceDelta = sourceOrder.indexOf(a.source) - sourceOrder.indexOf(b.source);
    return sourceDelta || a.title.localeCompare(b.title, "zh-CN");
  });

  // Lightweight index imported on first paint.
  const indexTs = `// AUTO-GENERATED by scripts/sync-prompt-library.mjs. Do not edit by hand.\n` +
    `export const LIBRARY_META = ${JSON.stringify(
      {
        version: 1,
        generatedAt: new Date().toISOString(),
        total: sortedEntries.length,
        categories: CATEGORIES,
        sources: sourceList.map(({ id, name, description, author, license, licenseUrl, homepage, count, kind }) => ({
          id,
          name,
          description,
          author,
          license,
          licenseUrl,
          homepage,
          count,
          kind,
        })),
      },
      null,
      2,
    )} as const;\n\n` +
    `export const LIBRARY_ENTRIES = ${JSON.stringify(sortedEntries, null, 0)} as const;\n`;
  await writeFile(path.join(OUT_DIR, "index.ts"), indexTs, "utf8");

  // Lazy-loaded full-text shards grouped by source.
  for (const info of sourceList) {
    const sourceEntries = sortedEntries.filter((entry) => entry.source === info.id);
    const rows = sourceEntries.map((entry) => ({
      id: entry.id,
      content: bodies.get(entry.id) ?? "",
    }));
    const shardTs = `// AUTO-GENERATED by scripts/sync-prompt-library.mjs. Do not edit by hand.\n` +
      `const prompts: ReadonlyArray<{ readonly id: string; readonly content: string }> = ${JSON.stringify(rows)};\n` +
      `export default prompts;\n`;
    await writeFile(path.join(OUT_DIR, "sources", `${info.id}.ts`), shardTs, "utf8");
  }

  // Human-readable attribution document.
  const lines = [
    "# 内置提示词库数据来源与许可",
    "",
    "> 本文件由 `scripts/sync-prompt-library.mjs` 自动生成。生成的数据文件位于 `apps/workbench-renderer/src/capabilities/promptLibrary/generated/`。",
    "",
    "## 来源概览",
    "",
    "| 来源 | 条目数 | 作者 | 许可 | 主页 |",
    "| --- | ---: | --- | --- | --- |",
    ...sourceList.map(
      (item) =>
        `| ${item.name} | ${item.count} | ${item.author} | [${item.license}](${item.licenseUrl}) | ${item.homepage} |`,
    ),
    "",
    `合计：**${sortedEntries.length}** 条提示词，运行时完全离线可用。`,
    "",
    "## 收录与过滤原则",
    "",
    "- StyleKit：收录官方 API 已发布的视觉风格与 Agent Prompt 指南，遵循 MIT 许可。",
    "- MotionSites：收录开源提示词集合中非 Premium 的公开免费条目，保留来源链接；不收录付费内容。",
    "- ScreenBench：仅收录开源仓库中免费提供的 UI 设计系统（Guide + Design Tokens），不包含 Pro 商业样式。",
    "- Yao Open Prompts：收录中文提示词正文并保留作者、来源与 CC BY 4.0 署名信息。",
    "- ChatGPT Shortcut（AiShort）：收录中文场景提示词，遵循 MIT 许可。",
    "- prompts.chat / awesome-chatgpt-prompts：精选通用角色与专业任务提示词，提示词内容遵循 CC0 1.0。",
    "",
    "## 重新同步",
    "",
    "```bash",
    "node scripts/sync-prompt-library.mjs",
    "node scripts/sync-prompt-library.mjs --only=stylekit,motionsites",
    "```",
    "",
    "同步脚本只读取公开、免费、许可清晰的条目；若上游站点结构变化导致个别来源失败，请检查脚本中的适配器并重新运行。",
    "",
  ];
  await writeFile(DOC_PATH, lines.join("\n"), "utf8");

  console.log(
    `Done: ${sortedEntries.length} entries from ${sourceList.length} sources -> ${path.relative(ROOT, OUT_DIR)}`,
  );
  for (const info of sourceList) console.log(`  - ${info.id}: ${info.count}`);
}

async function main() {
  const steps = [
    ["stylekit", syncStyleKit],
    ["motionsites", syncMotionSites],
    ["screenbench", syncScreenBench],
    ["yao", syncYao],
    ["aishort", syncAiShort],
    ["prompts", syncPromptsChat],
  ];
  for (const [id, run] of steps) {
    if (!enabled(id)) continue;
    try {
      await run();
    } catch (error) {
      console.error(`[${id}] FAILED: ${error.stack || error.message}`);
    }
  }
  if (!entries.length) throw new Error("No prompt entries were imported.");
  await writeOutputs();
}

await main();