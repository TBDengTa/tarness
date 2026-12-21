import type { ModelPresetItem } from "@tarness/client-contract";
import { Brand } from "../../brands";
import { Icon } from "../../icons";
import { getModelAuthTypes } from "../../preview/modelConfigFixtures";
import { formatPresetDesc, formatPresetGroup, formatPresetName } from "./presentation";
import "./provider-catalog.css";

type IconName = Parameters<typeof Icon>[0]["name"];

interface CategoryMeta {
  readonly key: string;
  readonly labelZh: string;
  readonly labelEn: string;
  readonly descZh: string;
  readonly descEn: string;
  readonly icon: IconName;
  readonly tone: string;
  readonly aliases: ReadonlyArray<string>;
}

const CATEGORY_META: ReadonlyArray<CategoryMeta> = [
  {
    key: "foreign-api",
    labelZh: "国外 API",
    labelEn: "Foreign APIs",
    descZh: "海外主流模型厂商的按量 API Key，按 Token 计费",
    descEn: "Pay-as-you-go API keys from leading global model labs",
    icon: "globe",
    tone: "blue",
    aliases: ["国外 API", "国外API", "Foreign APIs", "Foreign API"],
  },
  {
    key: "foreign-subscriptions",
    labelZh: "国外订阅",
    labelEn: "Foreign Subscriptions",
    descZh: "ChatGPT、Copilot、Devin、Gemini 等订阅账号与额度",
    descEn: "Subscription accounts and quotas such as ChatGPT, Copilot, Devin and Gemini",
    icon: "sparkles",
    tone: "purple",
    aliases: ["国外订阅", "国外 订阅", "Foreign Subscriptions", "Foreign Subscription"],
  },
  {
    key: "china-plans",
    labelZh: "国内 Plan",
    labelEn: "China Plans",
    descZh: "火山引擎、智谱、Kimi、千问、MiniMax 等 Coding / Agent 套餐",
    descEn: "Coding and agent plans from Volcengine, Zhipu, Kimi, Qwen, MiniMax and more",
    icon: "layers",
    tone: "teal",
    aliases: ["国内 Plan", "国内Plan", "China Plans", "China Plan"],
  },
  {
    key: "china-apis",
    labelZh: "国内 API",
    labelEn: "China APIs",
    descZh: "国内模型平台的按量 API Key",
    descEn: "Pay-as-you-go API keys from Chinese model platforms",
    icon: "server",
    tone: "amber",
    aliases: ["国内 API", "国内API", "China APIs", "China API"],
  },
  {
    key: "local",
    labelZh: "本地",
    labelEn: "Local",
    descZh: "Ollama、LM Studio、llama.cpp 等本机推理服务",
    descEn: "Local inference servers such as Ollama, LM Studio and llama.cpp",
    icon: "cpu",
    tone: "slate",
    aliases: ["本地", "Local"],
  },
];

function categoryFor(raw: string, zh: boolean): CategoryMeta | undefined {
  const formatted = formatPresetGroup(raw, zh).toLowerCase();
  const normalized = raw.trim().toLowerCase();
  return CATEGORY_META.find((meta) => meta.aliases.some((alias) => {
    const candidate = alias.toLowerCase();
    return candidate === normalized || candidate === formatted;
  }));
}

export interface ProviderCatalogProps {
  readonly presets: ReadonlyArray<{ readonly group: string; readonly items: ReadonlyArray<ModelPresetItem> }>;
  readonly selectedPresetId: string | null;
  readonly zh: boolean;
  readonly query: string;
  readonly onQueryChange: (value: string) => void;
  readonly onSelectPreset: (item: ModelPresetItem) => void;
}

export function ProviderCatalog({ presets, selectedPresetId, zh, query, onQueryChange, onSelectPreset }: ProviderCatalogProps) {
  const L = (zhText: string, enText: string) => zh ? zhText : enText;
  const trimmed = query.trim().toLowerCase();
  const matches = (item: ModelPresetItem) => !trimmed
    || item.name.toLowerCase().includes(trimmed)
    || item.id.toLowerCase().includes(trimmed)
    || item.desc.toLowerCase().includes(trimmed);

  const buckets: Array<{ meta: CategoryMeta | undefined; label: string; desc: string; icon: IconName; tone: string; items: ModelPresetItem[] }> = CATEGORY_META.map((meta) => ({
    meta, label: zh ? meta.labelZh : meta.labelEn, desc: zh ? meta.descZh : meta.descEn, icon: meta.icon, tone: meta.tone, items: [],
  }));
  const extraBuckets = new Map<string, ModelPresetItem[]>();
  for (const group of presets) {
    const meta = categoryFor(group.group, zh);
    if (meta) {
      const bucket = buckets.find((entry) => entry.meta?.key === meta.key);
      bucket?.items.push(...group.items);
    } else {
      const key = formatPresetGroup(group.group, zh);
      const current = extraBuckets.get(key) ?? [];
      current.push(...group.items);
      extraBuckets.set(key, current);
    }
  }
  for (const [label, items] of extraBuckets) {
    buckets.push({ meta: undefined, label, desc: L("其他模型供应商模板", "Other provider templates"), icon: "box", tone: "slate", items });
  }
  const filteredBuckets = buckets.map((bucket) => ({ ...bucket, items: bucket.items.filter(matches) }));
  const visibleCount = filteredBuckets.reduce((sum, bucket) => sum + bucket.items.length, 0);
  const totalPresets = presets.reduce((sum, group) => sum + group.items.length, 0);

  return (
    <div className="pc-root">
      <div className="pc-toolbar">
        <div className="pc-search">
          <Icon name="search" extra="sm" />
          <input
            className="pc-search-input"
            aria-label={L("搜索供应商模板", "Search provider templates")}
            placeholder={L("搜索供应商、模型或关键词…", "Search providers, models, or keywords…")}
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
          />
          {query ? (
            <button type="button" className="pc-search-clear" aria-label={L("清除搜索", "Clear search")} onClick={() => onQueryChange("")}>
              <Icon name="x" extra="xs" />
            </button>
          ) : null}
        </div>
        <span className="pc-search-count">
          {trimmed
            ? L(`匹配 ${visibleCount} 个模板`, `${visibleCount} template${visibleCount === 1 ? "" : "s"} matched`)
            : L(`${totalPresets} 个模板 · ${buckets.length} 个分类`, `${totalPresets} templates · ${buckets.length} groups`)}
        </span>
      </div>

      <div className="pc-categories">
        {filteredBuckets.map((bucket) => {
          if (trimmed && bucket.items.length === 0) return null;
          return (
            <section key={bucket.meta?.key ?? bucket.label} className="pc-category" data-group={bucket.label}>
              <header className="pc-group-head">
                <span className={`pc-group-icon tone-${bucket.tone}`}><Icon name={bucket.icon} /></span>
                <span className="pc-group-title">
                  <span className="pc-group-name">{bucket.label}<span className="pc-group-count">{bucket.items.length}</span></span>
                  <span className="pc-group-desc">{bucket.desc}</span>
                </span>
              </header>
              {bucket.items.length > 0 ? (
                <div className="pc-grid">
                  {bucket.items.map((item) => {
                    const selected = selectedPresetId === item.id;
                    const authLabels = item.auth.map((auth) => getModelAuthTypes(zh).find((entry) => entry.id === auth)?.label ?? auth).join(" · ");
                    return (
                      <button
                        type="button"
                        key={item.id}
                        className={`pc-card${selected ? " is-selected" : ""}`}
                        aria-pressed={selected}
                        title={formatPresetDesc(item.id, item.desc, zh)}
                        onClick={() => onSelectPreset(item)}
                      >
                        <span className="pc-card-top">
                          <span className="pc-card-brand"><Brand id={item.id} name={item.name} extra="sm" /></span>
                          <span className="pc-card-title">
                            <span className="pc-card-name">{formatPresetName(item.id, item.name, zh)}</span>
                            <span className="pc-card-id">{item.id}</span>
                          </span>
                          {item.popular ? <span className="chip purple xs">{L("热门", "Popular")}</span> : null}
                          {item.local ? <span className="chip blue xs">{L("本地", "Local")}</span> : null}
                        </span>
                        <span className="pc-card-desc">{formatPresetDesc(item.id, item.desc, zh)}</span>
                        <span className="pc-card-foot">
                          <span className="pc-auth-pill"><Icon name="key" extra="xs" />{authLabels}</span>
                          <span className="pc-card-go" aria-hidden="true"><Icon name={selected ? "check" : "chevron-r"} extra="xs" /></span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div className="pc-empty">{L("该分类暂无模板", "No templates in this group")}</div>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}