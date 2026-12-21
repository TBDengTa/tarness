import { SlidingTabs } from "../SlidingTabs";
import { Select } from "../ui/Select";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { WorkspaceDialog } from "../workspaces/Workspace";
import type { CommandInput, StudioClient } from "@tarness/client-contract";
import {
  type SkillshareAction,
  type SkillshareActionState,
  type SkillshareHit,
  type SkillshareResultMap,
  type SkillshareReview,
  type SkillshareSource,
} from "@tarness/studio-protocol";
import { useI18n } from "../i18n";
import { usePreviewMode } from "../preview/PreviewContext";
import { hostErrorMessage, waitReceipt } from "../hostError";
import {
  getPreviewSkillsharePackage,
  getPreviewSkillshareSearch,
  PREVIEW_SKILLSHARE_INSTALLED,
  PREVIEW_SKILLSHARE_STATUS,
} from "../preview/skillsharePreview";
import "./skillshare.css";

const SOURCE_STORAGE_KEY = "tarness.skillshare.source";

type SkillCategory = { id: string; zh: string; en: string };
const SKILL_CATEGORY_DEFS: Array<SkillCategory & { match: RegExp }> = [
  { id: "office", zh: "办公套件", en: "Office", match: /word|ppt|excel|pdf|resume|weekly|official|document|report|slides|sheet|note|markdown|writing|office/i },
  { id: "design", zh: "视觉设计", en: "Design", match: /design|frontend|ui-|ux|css|tailwind|react|vue|chart|diagram|poster|cover|image|draw|canvas|theme|color/i },
  { id: "dev", zh: "代码开发", en: "Development", match: /test|debug|code|review|commit|git|ci-|backend|api|architecture|program|bug/i },
  { id: "content", zh: "内容创作", en: "Content", match: /copy|script|video|product|social|content|marketing|translate|xiaohongshu/i },
  { id: "data", zh: "数据分析", en: "Data", match: /database|sql|postgres|mysql|mongo|redis|supabase|data-|analysis|analytics/i },
  { id: "ops", zh: "运维部署", en: "Operations", match: /log|monitor|deploy|docker|k8s|ops|security|linux|shell|server|devops/i },
];
const SKILL_CATEGORIES: SkillCategory[] = [
  { id: "all", zh: "全部", en: "All" },
  ...SKILL_CATEGORY_DEFS.map(({ match: _match, ...rest }) => rest),
  { id: "other", zh: "其他", en: "Other" },
];
const DSH_CATEGORY_IDS: Record<string, string> = {
  办公套件: "office",
  视觉设计: "design",
  代码开发: "dev",
  内容创作: "content",
  数据分析: "data",
  运维部署: "ops",
};

function readInitialSource(): SkillshareSource {
  try {
    return localStorage.getItem(SOURCE_STORAGE_KEY) === "clawhub" ? "clawhub" : "dsh";
  } catch {
    return "dsh";
  }
}

function sourceLabel(source: SkillshareSource, zh: boolean): string {
  if (source === "dsh") return zh ? "内置精选" : "Built-in picks";
  return zh ? "ClawHub 社区" : "ClawHub community";
}

function categoryLabel(category: SkillCategory, zh: boolean): string {
  return zh ? category.zh : category.en;
}

function skillCategoryMeta(hit: Pick<SkillshareHit, "package" | "description" | "category" | "tags">, zh: boolean): SkillCategory {
  if (hit.category) {
    const mapped = DSH_CATEGORY_IDS[hit.category];
    const found = SKILL_CATEGORY_DEFS.find((item) => item.id === mapped);
    if (found) return { id: found.id, zh: found.zh, en: found.en };
  }
  const text = `${hit.package} ${hit.description} ${(hit.tags ?? []).join(" ")}`;
  const found = SKILL_CATEGORY_DEFS.find((item) => item.match.test(text));
  if (found) return { id: found.id, zh: found.zh, en: found.en };
  return { id: "other", zh: "其他", en: "Other" };
}

function marketPageNumbers(page: number, total: number): number[] {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
  const start = Math.max(1, Math.min(page - 2, total - 5));
  return Array.from({ length: 5 }, (_, i) => start + i);
}

function skillDisplayTitle(pkg: string): string {
  const slug = pkg.includes("/") ? pkg.slice(pkg.lastIndexOf("/") + 1) : pkg;
  return slug.replace(/[-_]+/gu, " ").replace(/\b\w/gu, (letter) => letter.toUpperCase());
}

function skillOwnerHandle(pkg: string): string | undefined {
  return pkg.includes("/") ? pkg.slice(0, pkg.indexOf("/")) : undefined;
}

function mergeHits(current: ReadonlyArray<SkillshareHit>, incoming: ReadonlyArray<SkillshareHit>): SkillshareHit[] {
  const byPackage = new Map<string, SkillshareHit>();
  for (const hit of current) byPackage.set(hit.package, hit);
  for (const hit of incoming) {
    if (!byPackage.has(hit.package)) byPackage.set(hit.package, hit);
  }
  return [...byPackage.values()];
}

const ACTION_LABELS: Record<SkillshareAction["type"], readonly [string, string]> = {
  install: ["安装技能", "Install skills"],
  update: ["更新技能", "Update skills"],
  uninstall: ["移除技能", "Remove skills"],
  publish: ["发布技能包", "Publish package"],
  import: ["导入注册表配置", "Import registry configuration"],
  version: ["更新包版本", "Update package version"],
  "tag.set": ["设置版本标签", "Set version tag"],
  "tag.remove": ["移除版本标签", "Remove version tag"],
  yank: ["修改版本可用性", "Change version availability"],
  deprecate: ["修改弃用说明", "Change deprecation notice"],
  "owner.add": ["添加维护者", "Add maintainer"],
  "owner.remove": ["移除维护者", "Remove maintainer"],
  "token.create": ["新建发布令牌", "Create publishing token"],
  "token.revoke": ["撤销发布令牌", "Revoke publishing token"],
  reload: ["重新加载技能", "Reload skills"],
};
const ACTION_STATES: Record<SkillshareActionState["state"], readonly [string, string]> = {
  ready: ["等待确认", "Ready"],
  running: ["执行中", "Running"],
  completed: ["已完成", "Completed"],
  failed: ["失败", "Failed"],
  uncertain: ["结果待核实", "Outcome unknown"],
};

function SkillshareRequestSummary({ action, zh }: { action: SkillshareAction; zh: boolean }) {
  const t = (cn: string, en: string) => (zh ? cn : en);
  const rows: Array<[string, string]> = [];
  if (action.type === "install" || action.type === "update" || action.type === "uninstall") {
    rows.push([
      t("范围", "Scope"),
      action.scope === "project" ? t("当前项目", "Current project") : t("当前用户", "Current user"),
    ]);
    if ("source" in action && action.source) {
      rows.push([t("来源", "Source"), sourceLabel(action.source, zh)]);
    }
    rows.push([
      t("技能包", "Packages"),
      (action.type === "install" ? action.specs : action.names).join(", ") || t("按原生清单处理", "Use the native manifest"),
    ]);
  } else if ("package" in action) {
    rows.push([t("技能包", "Package"), action.package]);
    if ("version" in action) rows.push([t("版本", "Version"), action.version]);
    if ("tag" in action) rows.push([t("标签", "Tag"), action.tag]);
    if ("username" in action) rows.push([t("维护者", "Maintainer"), action.username]);
    if ("message" in action) rows.push([t("弃用说明", "Deprecation notice"), action.message ?? t("清除说明", "Clear notice")]);
    if ("yanked" in action) {
      rows.push([t("版本可用性", "Version availability"), action.yanked ? t("撤回此版本", "Withdraw version") : t("恢复此版本", "Restore version")]);
    }
  } else if (action.type === "publish" || action.type === "version") {
    rows.push([t("目录", "Directory"), action.directory]);
    if (action.type === "publish") {
      rows.push([t("发布范围", "Publishing scope"), action.scope]);
      rows.push([t("标签", "Tag"), action.tag ?? "latest"]);
    } else rows.push([t("版本变更", "Version change"), action.bump]);
  } else if (action.type === "import") rows.push([t("导入文件", "Import file"), action.file]);
  else if (action.type === "token.create") {
    rows.push([t("名称", "Name"), action.name]);
    rows.push([t("允许发布的包", "Allowed packages"), action.packages.join(", ") || t("全部", "All packages")]);
    rows.push([t("有效期", "Validity"), action.expiresInDays === undefined ? t("沿用原生默认", "Native default") : action.expiresInDays + t(" 天", " days")]);
  } else if (action.type === "token.revoke") rows.push([t("令牌", "Token"), action.id]);
  return rows.length ? (
    <dl className="skillshare-request-summary">
      {rows.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  ) : null;
}

export function SkillsharePane({
  client,
  sessionId,
  available,
  visible = true,
}: {
  client: StudioClient;
  sessionId?: string | undefined;
  available: boolean;
  visible?: boolean;
}) {
  const { preview, marks } = usePreviewMode();
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const t = (cn: string, en: string) => (zh ? cn : en);
  const [source, setSource] = useState<SkillshareSource>(readInitialSource);
  const [tab, setTab] = useState<"browse" | "installed">("browse");
  const [status, setStatus] = useState<SkillshareResultMap["skillshare.status"]>();
  const [search, setSearch] = useState<SkillshareResultMap["skillshare.search"]>();
  const [detail, setDetail] = useState<SkillshareResultMap["skillshare.package"]>();
  const [installed, setInstalled] = useState<SkillshareResultMap["skillshare.installed"]>();
  const [query, setQuery] = useState("");
  const [appliedQuery, setAppliedQuery] = useState("");
  const [sort, setSort] = useState<"relevance" | "downloads" | "recent">("relevance");
  const [marketPage, setMarketPage] = useState(1);
  const [category, setCategory] = useState("all");
  const [scope, setScope] = useState<"project" | "user">("user");
  const [specs, setSpecs] = useState("");
  const [review, setReview] = useState<SkillshareReview>();
  const [allowScripts, setAllowScripts] = useState(false);
  const [allowSecrets, setAllowSecrets] = useState(false);
  const [action, setAction] = useState<SkillshareActionState>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const epoch = useRef(0);
  const sortRef = useRef(sort);
  sortRef.current = sort;
  const lock = useRef(false);
  const confirm = useRef<HTMLButtonElement>(null);
  const enabled = preview || (available && !!sessionId);
  const invoke = useCallback(
    async <K extends keyof SkillshareResultMap>(kind: K, input: CommandInput<K>): Promise<SkillshareResultMap[K]> => {
      const handle = await client.command(kind, input);
      return (await waitReceipt<{ result: SkillshareResultMap[K] }>(client, handle.requestId, 90000)).result;
    },
    [client],
  );

  const run = async (fn: (generation: number) => Promise<void>) => {
    if (lock.current) return;
    const generation = epoch.current;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      await fn(generation);
    } catch (cause) {
      if (generation === epoch.current) setError(hostErrorMessage(cause, "Skillshare request failed"));
    } finally {
      if (generation === epoch.current) {
        lock.current = false;
        setBusy(false);
      }
    }
  };

  const load = useCallback(async () => {
    const generation = epoch.current;
    if (preview) {
      setStatus(PREVIEW_SKILLSHARE_STATUS);
      setSearch(getPreviewSkillshareSearch(zh, source));
      setAppliedQuery("");
      setQuery("");
      setCategory("all");
      setMarketPage(1);
      setInstalled(PREVIEW_SKILLSHARE_INSTALLED);
      return;
    }
    if (!available || !sessionId || !visible) return;
    const [state, inventory, page] = await Promise.all([
      invoke("skillshare.status", { sessionId }),
      invoke("skillshare.installed", { sessionId }),
      invoke("skillshare.search", { sessionId, query: "", sort: sortRef.current, source }),
    ]);
    if (generation === epoch.current) {
      setStatus(state);
      setInstalled(inventory);
      setSearch(page);
      setAppliedQuery("");
      setQuery("");
      setCategory("all");
      setMarketPage(1);
    }
  }, [preview, available, sessionId, invoke, visible, zh, source]);

  useEffect(() => {
    const generation = ++epoch.current;
    lock.current = false;
    setBusy(false);
    setStatus(undefined);
    setSearch(undefined);
    setDetail(undefined);
    setInstalled(undefined);
    setReview(undefined);
    setAction(undefined);
    setError("");
    return () => {
      epoch.current++;
    };
  }, [preview, available, sessionId, invoke, source]);

  useEffect(() => {
    setQuery("");
    setAppliedQuery("");
    setCategory("all");
    setMarketPage(1);
  }, [source]);

  useEffect(() => {
    const generation = epoch.current;
    if (visible) {
      void load().catch((cause) => {
        if (generation === epoch.current) setError(hostErrorMessage(cause, "Registry unavailable"));
      });
    }
  }, [load, visible]);

  useEffect(() => {
    if (review) {
      setAllowScripts(false);
      setAllowSecrets(false);
      confirm.current?.focus();
    }
  }, [review]);

  useEffect(() => {
    if (preview || !sessionId || !visible || !action || action.state !== "running") return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const value = await invoke("skillshare.action", { sessionId, id: action.id });
        if (!alive) return;
        setAction(value.action);
        if (value.action.state === "running") timer = setTimeout(() => void poll(), 1500);
        else await load();
      } catch (cause) {
        if (alive) setError(hostErrorMessage(cause, "Action result is unknown; inspect the registry before submitting again"));
      }
    };
    void poll();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [action?.id, action?.state, preview, sessionId, invoke, load, visible]);

  const switchSource = (next: SkillshareSource) => {
    if (next === source) return;
    try {
      localStorage.setItem(SOURCE_STORAGE_KEY, next);
    } catch {
      // Storage is optional.
    }
    setDetail(undefined);
    setSource(next);
  };

  const prepare = (request: SkillshareAction) =>
    void run(async (generation) => {
      const requestWithSource: SkillshareAction =
        request.type === "install" || request.type === "update"
          ? { ...request, source: request.source ?? source }
          : request;
      if (preview) {
        const id = crypto.randomUUID();
        const scripts = ["install", "publish", "update"].includes(requestWithSource.type) ? ["scripts/check.sh"] : [];
        const packageRows =
          requestWithSource.type === "install"
            ? requestWithSource.specs
            : requestWithSource.type === "update"
              ? requestWithSource.names
              : "package" in requestWithSource
                ? [requestWithSource.package]
                : [];
        const reviewSource = "source" in requestWithSource ? requestWithSource.source : undefined;
        const preparedDetail = getPreviewSkillsharePackage(zh, reviewSource ?? source);
        const targetVersion = preparedDetail.selected?.version.version ?? "1.0.0";
        setReview({
          id,
          digest: "0".repeat(64),
          expiresAt: Date.now() + 600000,
          action: requestWithSource,
          registry: PREVIEW_SKILLSHARE_STATUS.registry,
          remoteWrite: !["install", "update", "uninstall", "version", "reload"].includes(requestWithSource.type),
          ...(reviewSource === undefined ? {} : { source: reviewSource }),
          changes: packageRows.map((packageName) => ({
            package: packageName,
            to: targetVersion,
          })),
          files:
            requestWithSource.type === "install" || requestWithSource.type === "update"
              ? [{ path: "SKILL.md", size: 3200, executable: false }]
              : [],
          filesTotal: requestWithSource.type === "install" || requestWithSource.type === "update" ? 1 : 0,
          scripts,
          secrets: [],
          warnings: marks ? [t("演示操作只更新此界面。", "Demo actions update only this surface.")] : [],
        });
        return;
      }
      const value = await invoke("skillshare.prepare", {
        sessionId: sessionId!,
        action: requestWithSource,
        source: "source" in requestWithSource && requestWithSource.source ? requestWithSource.source : source,
      });
      if (generation === epoch.current) setReview(value.review);
    });

  const submit = () =>
    void run(async (generation) => {
      if (!review) return;
      if (preview) {
        setAction({
          id: review.id,
          type: review.action.type,
          state: "completed",
          message: marks
            ? t("演示操作已完成；没有写入本机或注册表。", "Demo completed; no local or registry writes occurred.")
            : t("操作已完成。", "Completed."),
        });
        setReview(undefined);
        return;
      }
      const value = await invoke("skillshare.execute", {
        sessionId: sessionId!,
        id: review.id,
        digest: review.digest,
        allowScripts,
        allowSecrets,
      });
      if (generation === epoch.current) {
        setAction(value.action);
        setReview(undefined);
      }
    });

  const readPackage = (
    name: string,
    requestedVersion?: string,
    offset?: number,
    packageSource: SkillshareSource = source,
  ) =>
    void run(async (generation) => {
      if (preview) {
        setDetail(getPreviewSkillsharePackage(zh, packageSource));
        return;
      }
      const value = await invoke("skillshare.package", {
        sessionId: sessionId!,
        package: name,
        source: packageSource,
        ...(requestedVersion ? { version: requestedVersion } : {}),
        ...(offset !== undefined ? { offset } : {}),
      });
      if (generation === epoch.current) setDetail(value);
    });

  const requestSearch = (
    queryText: string,
    nextSort: typeof sort,
    options: { readonly append?: boolean; readonly cursor?: string; readonly applied?: string } = {},
  ) =>
    void run(async (generation) => {
      if (preview) {
        const previewResult = getPreviewSkillshareSearch(zh, source);
        if (generation === epoch.current) {
          setSearch(previewResult);
          if (options.append !== true) setAppliedQuery(options.applied ?? queryText.trim());
        }
        return;
      }
      const value = await invoke("skillshare.search", {
        sessionId: sessionId!,
        query: queryText.trim(),
        sort: nextSort,
        source,
        ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
      });
      if (generation !== epoch.current) return;
      if (options.append === true) {
        setSearch((current) => {
          if (current === undefined) return value;
          const { nextCursor: _previousCursor, ...rest } = current;
          return {
            ...rest,
            hits: mergeHits(current.hits, value.hits),
            hasMore: value.hasMore,
            ...(value.nextCursor === undefined ? {} : { nextCursor: value.nextCursor }),
          };
        });
        return;
      }
      setSearch(value);
      setAppliedQuery(options.applied ?? queryText.trim());
    });

  const find = () => {
    const nextQuery = query.trim();
    setCategory("all");
    setMarketPage(1);
    requestSearch(nextQuery, sortRef.current, { applied: nextQuery });
  };

  const browseAll = () => {
    setQuery("");
    setCategory("all");
    setMarketPage(1);
    requestSearch("", sortRef.current, { applied: "" });
  };

  const loadMore = () => {
    if (search?.nextCursor === undefined || !search.hasMore) return;
    requestSearch(appliedQuery, sortRef.current, { append: true, cursor: search.nextCursor });
  };

  const changeSort = (nextSort: typeof sort) => {
    setSort(nextSort);
    sortRef.current = nextSort;
    setCategory("all");
    setMarketPage(1);
    requestSearch(appliedQuery, nextSort, { applied: appliedQuery });
  };

  const actionLabel = (type: SkillshareAction["type"]) => ACTION_LABELS[type][zh ? 0 : 1];
  const stateLabel = (state: SkillshareActionState["state"]) => ACTION_STATES[state][zh ? 0 : 1];
  const allHits = search?.hits ?? [];
  const keyword = query.trim().toLowerCase();
  const classified = useMemo(
    () => allHits.map((hit) => ({ hit, meta: skillCategoryMeta(hit, zh) })),
    [allHits, zh],
  );
  const filtered = classified.filter(({ hit, meta }) => {
    if (category !== "all" && meta.id !== category) return false;
    if (!keyword) return true;
    return `${hit.package} ${hit.description} ${hit.category ?? ""} ${(hit.tags ?? []).join(" ")}`.toLowerCase().includes(keyword);
  });
  const sorted = [...filtered].sort((a, b) => {
    if (sort === "downloads") return (b.hit.downloads ?? 0) - (a.hit.downloads ?? 0);
    if (sort === "recent") return (b.hit.updatedAt ?? 0) - (a.hit.updatedAt ?? 0);
    return 0;
  });
  const categoryCounts = new Map<string, number>();
  for (const item of classified) categoryCounts.set(item.meta.id, (categoryCounts.get(item.meta.id) ?? 0) + 1);
  const marketPageSize = 12;
  const marketTotalPages = Math.max(1, Math.ceil(sorted.length / marketPageSize));
  const safeMarketPage = Math.min(marketPage, marketTotalPages);
  const pagedHits = sorted.slice((safeMarketPage - 1) * marketPageSize, safeMarketPage * marketPageSize);
  const words = (value: string) => value.split(/[\s,]+/u).filter(Boolean);
  const detailSource = detail?.source ?? source;
  const detailCategory = detail
    ? SKILL_CATEGORIES.find((item) => item.id === (detail.category ? DSH_CATEGORY_IDS[detail.category] : undefined))
    : undefined;
  const loadedCount = allHits.length;
  const searchMode = appliedQuery.length > 0;
  const countSummary = source === "dsh"
    ? t(`内置精选 · 共 ${search?.total ?? loadedCount} 个技能`, `Built-in picks · ${search?.total ?? loadedCount} skills`)
    : searchMode
      ? t(`显示前 ${loadedCount} 条匹配结果`, `Showing top ${loadedCount} matches`)
      : t(`已加载 ${loadedCount} 个技能${search?.hasMore ? " · 还有更多" : ""}`, `Loaded ${loadedCount} skills${search?.hasMore ? " · more available" : ""}`);
  const heroDescription =
    source === "dsh"
      ? t(
          "浏览随客户端内置的 30 个精选技能，无需联网即可查看详情并安装到当前技能目录。",
          "Browse the 30 curated skills bundled with the client. No network is needed to inspect and install them into your skills directory.",
        )
      : t(
          "浏览 ClawHub 社区技能目录，按游标分批加载；安装过程不会执行技能包内的脚本。",
          "Browse the ClawHub community skill catalog in cursor-paged batches. Downloaded scripts are never executed during installation.",
        );

  return (
    <section className="skillshare-pane" aria-label={t("技能市场", "Skill market")}>
      <header className="skillshare-hero">
        <div className="skillshare-hero-copy">
          <div className="skillshare-title-row">
            <h3>{t("技能市场", "Skill market")}</h3>
            <span className={`skillshare-source-badge ${source}`}>{sourceLabel(source, zh)}</span>
            {preview ? <span className="chip gray">{t("演示", "Demo")}</span> : null}
          </div>
          <p className="skillshare-hero-desc">{heroDescription}</p>
        </div>
        <div className="skillshare-source-switch" role="tablist" aria-label={t("技能市场来源", "Skill market source")}>
          <button
            type="button"
            role="tab"
            aria-selected={source === "dsh"}
            className={`skillshare-source-option${source === "dsh" ? " active" : ""}`}
            onClick={() => switchSource("dsh")}
          >
            <span className="skillshare-source-title">{t("内置精选", "Built-in picks")}</span>
            <span className="skillshare-source-hint">{t("随包内置 · 30 个", "Bundled · 30")}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={source === "clawhub"}
            className={`skillshare-source-option${source === "clawhub" ? " active" : ""}`}
            onClick={() => switchSource("clawhub")}
          >
            <span className="skillshare-source-title">{t("ClawHub 社区", "ClawHub community")}</span>
            <span className="skillshare-source-hint">{t("社区技能目录", "Community catalog")}</span>
          </button>
        </div>
        <div className="skillshare-hero-status">
          <span className={`skillshare-status-dot ${enabled ? "online" : "offline"}`} aria-hidden="true" />
          <span className="skillshare-status-text">
            {source === "dsh" ? t("本地可用", "Available offline") : status?.registry ?? "clawhub.ai"}
          </span>
          <button
            type="button"
            className="btn small outline"
            disabled={busy || !enabled}
            onClick={() => void run(async () => load())}
          >
            {t("刷新", "Refresh")}
          </button>
        </div>
      </header>

      {!enabled ? (
        <div className="skillshare-notice">
          {t("连接活动 Runtime 后可使用技能市场。", "Connect an active Runtime to use the skill market.")}
        </div>
      ) : null}

      {error ? (
        <div className="skillshare-error-banner" role="alert">
          <span>{error}</span>
          <button
            type="button"
            className="btn small outline"
            disabled={busy || !enabled}
            onClick={() => void run(async () => load())}
          >
            {t("重新加载", "Retry")}
          </button>
        </div>
      ) : null}

      <SlidingTabs
        ariaLabel={t("技能市场视图", "Skill market view")}
        value={tab}
        orientation="horizontal"
        className="workspace-tabs skillshare-tabs"
        items={[
          { id: "browse", icon: "package", label: t("发现与安装", "Discover / install"), buttonId: "skillshare-tab-browse", panelId: "skillshare-browse" },
          { id: "installed", icon: "download", label: t("已安装", "Installed"), buttonId: "skillshare-tab-installed", panelId: "skillshare-installed" },
        ]}
        onChange={setTab}
      />

      {tab === "browse" ? (
        <div className="skillshare-browse" id="skillshare-browse">
          <div className="skillshare-searchbar">
            <input
              className="input skillshare-search-input"
              aria-label={source === "dsh" ? t("搜索内置精选技能", "Search built-in skills") : t("搜索 ClawHub 技能", "Search ClawHub skills")}
              placeholder={t("搜索技能名称、分类或关键词…", "Search skills, categories or keywords…")}
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setMarketPage(1);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  setMarketPage(1);
                  find();
                }
              }}
            />
            <Select
              className="select skillshare-sort-select"
              aria-label={t("搜索排序", "Search order")}
              value={sort}
              onChange={(event) => {
                changeSort(event.target.value as typeof sort);
              }}
            >
              <option value="relevance">{t("相关性", "Relevance")}</option>
              <option value="downloads">{t("下载量", "Downloads")}</option>
              <option value="recent">{t("最近更新", "Recent")}</option>
            </Select>
            <button
              type="button"
              className="btn small primary"
              disabled={busy || !enabled}
              onClick={() => find()}
            >
              {t("搜索", "Search")}
            </button>
            <button
              type="button"
              className="btn small outline"
              disabled={busy || !enabled}
              onClick={() => browseAll()}
            >
              {t("浏览全部", "Browse all")}
            </button>
          </div>

          <div className="skillshare-category-row" role="group" aria-label={t("技能分类", "Skill categories")}>
            {SKILL_CATEGORIES.map((item) => {
              const count = item.id === "all" ? classified.length : categoryCounts.get(item.id) ?? 0;
              if (item.id !== "all" && count === 0) return null;
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`skillshare-category-chip${category === item.id ? " active" : ""}`}
                  onClick={() => {
                    setCategory(item.id);
                    setMarketPage(1);
                  }}
                >
                  {categoryLabel(item, zh)}
                  <span className="skillshare-category-count">{count}</span>
                </button>
              );
            })}
          </div>

          {search ? (
            <div className="skillshare-result-head">
              <span className="skillshare-result-count">
                {countSummary} · {t(`第 ${safeMarketPage}/${marketTotalPages} 页`, `Page ${safeMarketPage}/${marketTotalPages}`)}
              </span>
              {source === "clawhub" && searchMode && search.searchCapped ? (
                <span className="skillshare-result-note">
                  {t("ClawHub 搜索最多返回 100 条，可换更具体关键词", "ClawHub search returns at most 100 results; try a more specific keyword")}
                </span>
              ) : null}
            </div>
          ) : null}

          {!search ? (
            !error ? (
              <div className="skillshare-loading" role="status">
                <span className="skillshare-spinner" aria-hidden="true" />
                <span>{source === "dsh" ? t("正在加载内置精选…", "Loading built-in picks…") : t("正在加载 ClawHub…", "Loading ClawHub…")}</span>
              </div>
            ) : null
          ) : allHits.length === 0 ? (
            <div className="skillshare-empty">
              <strong>{t("没有找到匹配的技能", "No matching skills")}</strong>
              <p>{t("换个关键词或分类试试，或切回全部分类。", "Try another keyword or category, or switch back to all categories.")}</p>
              {query ? (
                <button
                  type="button"
                  className="btn small outline"
                  onClick={() => browseAll()}
                >
                  {t("清空搜索", "Clear search")}
                </button>
              ) : null}
            </div>
          ) : sorted.length === 0 ? (
            <div className="skillshare-empty">
              <strong>{t("当前筛选条件下没有技能", "No skills match these filters")}</strong>
              <button
                type="button"
                className="btn small outline"
                onClick={() => {
                  setCategory("all");
                  setMarketPage(1);
                }}
              >
                {t("查看全部分类", "Show all categories")}
              </button>
            </div>
          ) : (
            <div className="skillshare-grid">
              {pagedHits.map(({ hit, meta }) => {
                const hitSource = hit.source ?? source;
                const owner = skillOwnerHandle(hit.package);
                return (
                  <article className="skillshare-card" key={hit.package}>
                    <div className="skillshare-card-head">
                      <div className="skillshare-card-title">
                        <strong title={hit.package}>{skillDisplayTitle(hit.package)}</strong>
                        <span>
                          {owner ? `${owner.startsWith("@") ? owner : `@${owner}`} · ` : ""}
                          {categoryLabel(meta, zh)} · v{hit.version}
                        </span>
                      </div>
                      <span className={`skillshare-source-tag ${hitSource}`}>{sourceLabel(hitSource, zh)}</span>
                    </div>
                    <p className="skillshare-card-desc">{hit.description || t("暂无简介", "No description")}</p>
                    {hit.tags?.length ? (
                      <div className="skillshare-card-tags">
                        {hit.tags.slice(0, 3).map((tag) => (
                          <span className="skillshare-tag" key={tag}>{tag}</span>
                        ))}
                      </div>
                    ) : null}
                    <div className="skillshare-card-foot">
                      <span className="skillshare-card-stat">
                        {hitSource === "dsh"
                          ? t("内置技能", "Built in")
                          : `${hit.downloads.toLocaleString()} ${t("次下载", "downloads")}`}
                      </span>
                      <button
                        type="button"
                        className="btn small primary"
                        disabled={busy || !enabled}
                        onClick={() => readPackage(hit.package, hit.version, undefined, hitSource)}
                      >
                        {t("查看 / 安装", "View / Install")}
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}

          {marketTotalPages > 1 || search?.hasMore === true ? (
            <div className="skillshare-pagination">
              {marketTotalPages > 1 ? (
                <>
                  <button type="button" className="skillshare-page-btn" disabled={safeMarketPage <= 1} onClick={() => setMarketPage(safeMarketPage - 1)}>
                    {t("上一页", "Previous")}
                  </button>
                  {marketPageNumbers(safeMarketPage, marketTotalPages).map((n) => (
                    <button
                      key={n}
                      type="button"
                      className={`skillshare-page-btn${n === safeMarketPage ? " active" : ""}`}
                      onClick={() => setMarketPage(n)}
                    >
                      {n}
                    </button>
                  ))}
                  <button type="button" className="skillshare-page-btn" disabled={safeMarketPage >= marketTotalPages} onClick={() => setMarketPage(safeMarketPage + 1)}>
                    {t("下一页", "Next")}
                  </button>
                </>
              ) : null}
              {search?.hasMore === true ? (
                <button type="button" className="btn small outline" disabled={busy || !enabled} onClick={() => loadMore()}>
                  {busy ? t("加载更多中…", "Loading more…") : t("加载更多", "Load more")}
                </button>
              ) : null}
            </div>
          ) : null}

          <details className="skillshare-manual">
            <summary>{t("手动安装", "Manual install")}</summary>
            <div className="skillshare-manual-body">
              <label>
                {t("安装包（空格分隔，留空恢复 manifest / lock）", "Package specs (space separated; blank restores manifest / lock)")}
                <input
                  className="input"
                  placeholder={source === "dsh" ? "pdf-toolkit" : "owner/slug@版本"}
                  value={specs}
                  onChange={(event) => setSpecs(event.target.value)}
                />
              </label>
              <label>
                {t("安装范围", "Install scope")}
                <Select className="select" value={scope} onChange={(event) => setScope(event.target.value as typeof scope)}>
                  <option value="project">{t("当前项目", "Project")}</option>
                  <option value="user">{t("当前用户", "User")}</option>
                </Select>
              </label>
              <button
                type="button"
                className="btn small primary"
                disabled={busy || !enabled}
                onClick={() => prepare({ type: "install", specs: words(specs), scope })}
              >
                {t("检查安装请求", "Review installation")}
              </button>
            </div>
            <p className="skillshare-hint">
              {source === "dsh"
                ? t("输入内置精选中的技能名称，例如 pdf-toolkit。", "Enter a built-in pick name, for example pdf-toolkit.")
                : t("输入 ClawHub 的 owner/slug，可附加 @版本号。", "Enter a ClawHub owner/slug, optionally followed by @version.")}
            </p>
          </details>
        </div>
      ) : null}

      {tab === "installed" ? (
        <div className="skillshare-installed" id="skillshare-installed">
          <div className="skillshare-toolbar skillshare-installed-toolbar">
            <label className="skillshare-inline-field">
              <span>{t("安装范围", "Scope")}</span>
              <Select
                className="select"
                aria-label={t("更新范围", "Update scope")}
                value={scope}
                onChange={(event) => setScope(event.target.value as typeof scope)}
              >
                <option value="project">{t("当前项目", "Project")}</option>
                <option value="user">{t("当前用户", "User")}</option>
              </Select>
            </label>
            <button
              type="button"
              className="btn small"
              disabled={busy || !enabled}
              onClick={() => prepare({ type: "update", names: [], scope })}
            >
              {t("检查该范围全部更新", "Review all updates in scope")}
            </button>
            <button
              type="button"
              className="btn small outline"
              disabled={busy || !enabled}
              onClick={() => prepare({ type: "reload" })}
            >
              {t("检查技能重载请求", "Review skill refresh")}
            </button>
          </div>
          <div className="skillshare-installed-grid">
            {installed?.skills.map((row) => {
              const match = allHits.find((item) => item.package === row.package);
              const meta = skillCategoryMeta(
                match ?? { package: row.package, description: "", category: undefined, tags: undefined },
                zh,
              );
              const rowSource = match?.source ?? source;
              return (
                <article className="skillshare-installed-card" key={row.scope + row.package}>
                  <div className="skillshare-installed-head">
                    <div className="skillshare-card-title">
                      <strong title={row.package}>{skillDisplayTitle(row.package)}</strong>
                      <span>{row.package}</span>
                    </div>
                    <span className={`skillshare-scope-pill ${row.scope}`}>
                      {row.scope === "project" ? t("当前项目", "Project") : t("当前用户", "User")}
                    </span>
                  </div>
                  <div className="skillshare-installed-meta">
                    <span className="skillshare-tag">{categoryLabel(meta, zh)}</span>
                    <span className="skillshare-tag">v{row.version ?? "—"}</span>
                    {row.range ? <span className="skillshare-tag">{row.range}</span> : null}
                  </div>
                  <p className="skillshare-card-desc">
                    {match?.description || t("已安装的共享技能包。", "Installed shared skill package.")}
                    {row.stored ? "" : t(" · 需要恢复文件", " · needs restore")}
                  </p>
                  <div className="skillshare-installed-actions">
                    <button
                      type="button"
                      className="btn small outline"
                      disabled={busy || !enabled}
                      onClick={() => readPackage(row.package, row.version, undefined, rowSource)}
                    >
                      {t("查看详情", "Details")}
                    </button>
                    <button
                      type="button"
                      className="btn small outline"
                      disabled={busy || !enabled}
                      onClick={() => prepare({ type: "update", names: [row.package], scope: row.scope, source: rowSource })}
                    >
                      {t("更新", "Update")}
                    </button>
                    <button
                      type="button"
                      className="btn small outline"
                      disabled={busy || !enabled}
                      onClick={() => prepare({ type: "uninstall", names: [row.package], scope: row.scope })}
                    >
                      {t("卸载", "Uninstall")}
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
          {!installed?.skills.length ? (
            <div className="skillshare-empty">
              <strong>{t("尚未安装技能", "No skills installed")}</strong>
              <p>{t("切换到「发现与安装」选择技能，或展开手动安装。", "Switch to Discover / install to choose a skill, or use manual install.")}</p>
            </div>
          ) : null}
          {installed?.nextOffset !== undefined ? (
            <button
              type="button"
              className="btn small outline"
              disabled={busy}
              onClick={() =>
                void run(async (generation) => {
                  const value = await invoke("skillshare.installed", { sessionId: sessionId!, offset: installed.nextOffset! });
                  if (generation === epoch.current) {
                    setInstalled((previous) => ({ ...value, skills: [...(previous?.skills ?? []), ...value.skills] }));
                  }
                })
              }
            >
              {t("加载更多安装", "Load more installations")}
            </button>
          ) : null}
        </div>
      ) : null}

      {detail ? (
        <WorkspaceDialog title={detail.package} onClose={() => setDetail(undefined)}>
          <section className="skillshare-detail">
            <div className="skillshare-detail-head">
              <div className="skillshare-detail-title-wrap">
                <h4>{skillDisplayTitle(detail.package)}</h4>
                <div className="skillshare-detail-meta">
                  <span className={`skillshare-source-tag ${detailSource}`}>{sourceLabel(detailSource, zh)}</span>
                  {detailCategory ? <span className="skillshare-tag">{categoryLabel(detailCategory, zh)}</span> : null}
                  {detail.selected ? <span className="skillshare-tag">v{detail.selected.version.version}</span> : null}
                  {detail.owners.length ? <span className="skillshare-detail-owner">{detail.owners.join(", ")}</span> : null}
                </div>
              </div>
              <div className="skillshare-detail-actions">
                <button
                  type="button"
                  className="btn small primary"
                  disabled={busy || !enabled || detail.versions.length === 0}
                  onClick={() => {
                    setDetail(undefined);
                    prepare({
                      type: "install",
                      specs: [detail.package + (detail.selected ? "@" + detail.selected.version.version : "")],
                      scope: "user",
                      source: detailSource,
                    });
                  }}
                >
                  {t("安装到当前用户", "Install for current user")}
                </button>
                <button
                  type="button"
                  className="btn small outline"
                  onClick={() => {
                    setSpecs(detail.package + (detail.selected ? "@" + detail.selected.version.version : ""));
                    setTab("browse");
                    setDetail(undefined);
                  }}
                >
                  {t("放入安装表单", "Use in install form")}
                </button>
              </div>
            </div>

            {detail.versions.length === 0 ? (
              <div className="skillshare-notice">{t("未找到该技能的可用版本。", "No available versions were found for this skill.")}</div>
            ) : (
              <>
                <p className="skillshare-detail-desc">{detail.description || t("暂无简介", "No description")}</p>
                {detail.keywords.length ? (
                  <div className="skillshare-card-tags">
                    {detail.keywords.slice(0, 8).map((keyword) => (
                      <span className="skillshare-tag" key={keyword}>{keyword}</span>
                    ))}
                  </div>
                ) : null}
                <div className="skillshare-detail-section">
                  <div className="skillshare-detail-label">{t("版本", "Versions")}</div>
                  <div className="skillshare-versions">
                    {detail.versions.map((row) => (
                      <button
                        type="button"
                        className="btn small outline"
                        key={row.version}
                        disabled={busy}
                        onClick={() => readPackage(detail.package, row.version, undefined, detailSource)}
                      >
                        {row.version}
                        {row.yanked ? " · yanked" : ""}
                        {row.deprecated ? " · deprecated" : ""}
                        {row.hasScripts ? " · scripts" : ""}
                      </button>
                    ))}
                    {detail.nextOffset !== undefined ? (
                      <button
                        type="button"
                        className="btn small outline"
                        disabled={busy}
                        onClick={() => readPackage(detail.package, undefined, detail.nextOffset, detailSource)}
                      >
                        {t("更多版本", "More versions")}
                      </button>
                    ) : null}
                  </div>
                </div>
                {detail.selected ? (
                  <div className="skillshare-detail-section">
                    <div className="skillshare-detail-label">{t("来源与文件", "Source and files")}</div>
                    <p className="skillshare-detail-small">
                      {detail.selected.publisher} · {detail.selected.provenance}
                    </p>
                    <div className="skillshare-detail-meta">
                      <span className="skillshare-tag">v{detail.selected.version.version}</span>
                      <span className="skillshare-tag">{detail.selected.version.fileCount} {t("个文件", "files")}</span>
                      {detail.selected.version.hasScripts ? <span className="skillshare-tag warn">{t("包含脚本", "has scripts")}</span> : null}
                    </div>
                    <code className="skillshare-integrity">{detail.selected.version.integrity}</code>
                    {detail.selected.files.length ? (
                      <div className="skillshare-file-list">
                        {detail.selected.files.map((file) => (
                          <div key={file.path}>
                            <code>{file.path}</code>
                            <span>{file.size} B{file.executable ? " · executable" : ""}</span>
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ) : null}
                {detail.readme ? (
                  <div className="skillshare-readme-box">
                    <div className="skillshare-readme-head">
                      <strong>SKILL.md</strong>
                      <span>{t("技能说明预览", "Skill guide preview")}</span>
                    </div>
                    <pre className="skillshare-readme">{detail.readme}</pre>
                  </div>
                ) : null}
              </>
            )}
          </section>
        </WorkspaceDialog>
      ) : null}

      {review ? (
        <section className="skillshare-review" aria-label={t("Skillshare 确认单", "Skillshare review")}>
          <div className="skillshare-review-head">
            <h4>
              {actionLabel(review.action.type)} · {review.remoteWrite ? t("远程写入", "Remote write") : t("本地变更", "Local change")}
            </h4>
            {review.source ? <span className={`skillshare-source-tag ${review.source}`}>{sourceLabel(review.source, zh)}</span> : null}
          </div>
          <p className="skillshare-review-meta">
            {review.remoteWrite ? review.registry : sourceLabel(review.source ?? source, zh)} · {t("到期", "Expires")}:{" "}
            {new Date(review.expiresAt).toLocaleTimeString()}
          </p>
          <SkillshareRequestSummary action={review.action} zh={zh} />
          <details className="skillshare-review-raw">
            <summary>{t("请求详情", "Request details")}</summary>
            <pre>{JSON.stringify(review.action, null, 2)}</pre>
          </details>
          {review.changes.length ? (
            <div className="skillshare-review-changes">
              {review.changes.map((change, index) => (
                <p key={index}>
                  {change.package} · {change.from ?? "—"} → {change.to ?? t("移除 / 维护", "Remove / maintain")} {change.range ?? ""}
                  {change.integrity ? <code className="skillshare-integrity">{change.integrity}</code> : null}
                </p>
              ))}
            </div>
          ) : null}
          {review.sourceDigest ? <code className="skillshare-integrity">SHA256 {review.sourceDigest}</code> : null}
          {review.files.length ? (
            <div className="skillshare-file-list">
              {review.files.map((file) => (
                <div key={file.path}>
                  <code>{file.path}</code>
                  <span>{file.size} B</span>
                </div>
              ))}
            </div>
          ) : null}
          {review.warnings.map((warning, index) => (
            <p className="skillshare-review-warning" key={index}>{warning}</p>
          ))}
          {review.scripts.length ? (
            <>
              <pre className="skillshare-review-code">{review.scripts.join("\n")}</pre>
              <label className="skillshare-check">
                <input
                  type="checkbox"
                  checked={allowScripts}
                  onChange={(event) => setAllowScripts(event.target.checked)}
                />
                {t("已检查并接受这些包含脚本的文件", "I reviewed and accept these script-bearing files")}
              </label>
            </>
          ) : null}
          {review.secrets.length ? (
            <>
              <pre className="skillshare-review-code">
                {review.secrets.map((row) => `${row.path}:${row.line} · ${row.kind}`).join("\n")}
              </pre>
              <label className="skillshare-check">
                <input
                  type="checkbox"
                  checked={allowSecrets}
                  onChange={(event) => setAllowSecrets(event.target.checked)}
                />
                {t("我已检查疑似敏感信息，并明确允许发布这些内容", "I inspected the suspected secrets and explicitly allow publishing them")}
              </label>
            </>
          ) : null}
          <div className="skillshare-review-actions">
            <button
              ref={confirm}
              type="button"
              className="btn small primary"
              disabled={
                busy ||
                !enabled ||
                (!!review.scripts.length && !allowScripts) ||
                (!!review.secrets.length && !allowSecrets)
              }
              onClick={submit}
            >
              {t("确认执行此请求", "Confirm this request")}
            </button>
            <button
              type="button"
              className="btn small outline"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  if (!preview) {
                    await invoke("skillshare.discard", {
                      sessionId: sessionId!,
                      id: review.id,
                    });
                  }
                  setReview(undefined);
                })
              }
            >
              {t("取消确认单", "Discard review")}
            </button>
          </div>
        </section>
      ) : null}

      {action ? (
        <section className={`skillshare-action skillshare-action-${action.state}`} role="status">
          <div className="skillshare-action-head">
            <strong>{actionLabel(action.type)}</strong>
            <span className={`skillshare-state-pill ${action.state}`}>{stateLabel(action.state)}</span>
          </div>
          {action.message ? <p>{action.message}</p> : null}
        </section>
      ) : null}

      {busy ? (
        <p role="status" className="skillshare-busy">
          {t("正在读取 / 准备…", "Reading / preparing…")}
        </p>
      ) : null}
    </section>
  );
}