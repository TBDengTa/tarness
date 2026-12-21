import type { SkillshareResultMap, SkillshareSource } from "@tarness/studio-protocol";
import { isZh } from "../i18n";

function clawHit(zh: boolean) {
  return {
    package: "@studio/service-review",
    description: zh
      ? "检查服务配置与运行日志，保存配置后由使用者明确启动。"
      : "Inspect service config and runtime logs; start services explicitly after saving config.",
    version: "1.2.0",
    downloads: 184,
    updatedAt: 1789948800000,
    source: "clawhub" as const,
  };
}

function dshHits(zh: boolean) {
  return [
    {
      package: "pdf-toolkit",
      description: zh
        ? "常用 PDF 处理：合并与拆分、页面提取与重组、压缩、水印、加密解密、表单填写与 OCR。"
        : "Everyday PDF workflows: merge, split, compress, watermark, secure, fill forms and run OCR.",
      version: "1.0.0",
      downloads: 0,
      updatedAt: 1789948800000,
      source: "dsh" as const,
      category: zh ? "办公套件" : "Office",
      tags: ["pdf", "OCR", zh ? "文档处理" : "documents"],
      author: "DSH",
    },
    {
      package: "poster-design",
      description: zh
        ? "从主题、受众与尺寸出发，生成层次清晰、可直接落地的海报版式与文案建议。"
        : "Turn a brief into a clear poster layout with hierarchy, copy and practical production notes.",
      version: "1.0.0",
      downloads: 0,
      updatedAt: 1789862400000,
      source: "dsh" as const,
      category: zh ? "视觉设计" : "Design",
      tags: [zh ? "海报" : "poster", zh ? "版式" : "layout"],
      author: "DSH",
    },
    {
      package: "code-review",
      description: zh
        ? "按风险优先级审查变更，定位缺陷、回归风险与缺失测试，并给出可执行的修改建议。"
        : "Review changes by risk, find defects, regressions and missing tests, and propose concrete fixes.",
      version: "1.0.0",
      downloads: 0,
      updatedAt: 1789776000000,
      source: "dsh" as const,
      category: zh ? "代码开发" : "Development",
      tags: ["code review", zh ? "质量" : "quality"],
      author: "DSH",
    },
  ];
}

export function getPreviewSkillshareStatus(): SkillshareResultMap["skillshare.status"] {
  return { registry: "https://clawhub.ai", accountAuthenticated: true, publishAuthenticated: true, privateTokenChannel: true, actions: [] };
}

export function getPreviewSkillshareSearch(zh = isZh(), source: SkillshareSource = "dsh"): SkillshareResultMap["skillshare.search"] {
  const hits = source === "dsh" ? dshHits(zh) : [clawHit(zh)];
  return { hits, total: hits.length, totalKind: "exact", page: 0, perPage: 20, hasMore: false };
}

export function getPreviewSkillsharePackage(zh = isZh(), source: SkillshareSource = "dsh"): SkillshareResultMap["skillshare.package"] {
  if (source === "dsh") {
    const hit = dshHits(zh)[0]!;
    return {
      package: hit.package,
      description: hit.description,
      keywords: [hit.category, ...hit.tags],
      owners: ["DSH"],
      tags: { latest: hit.version },
      versions: [{ version: hit.version, integrity: "bundled:dsh", bytes: 3200, fileCount: 1, hasScripts: false, yanked: false, publishedAt: hit.updatedAt }],
      totalVersions: 1,
      source: "dsh",
      category: hit.category,
      readme: zh
        ? "---\nname: pdf-toolkit\ndescription: 常用 PDF 处理：合并与拆分、页面提取与重组、压缩、水印、加密解密、表单填写、扫描件 OCR 与转换。\ncategory: 办公套件\nversion: 1.0.0\n---\n\n# PDF 处理\n\n先确认输入文件数量、页数、是否需要可搜索文字层，以及输出格式要求。"
        : "---\nname: pdf-toolkit\ndescription: Everyday PDF workflows.\ncategory: Office\nversion: 1.0.0\n---\n\n# PDF toolkit\n\nConfirm the input files, page count, text layer and output format before processing.",
      selected: {
        version: { version: hit.version, integrity: "bundled:dsh", bytes: 3200, fileCount: 1, hasScripts: false, yanked: false, publishedAt: hit.updatedAt },
        files: [{ path: "SKILL.md", size: 3200, executable: false }],
        publisher: "DSH",
        provenance: zh ? "DSH 内置精选技能" : "DSH built-in curated skill",
      },
    };
  }
  const hit = clawHit(zh);
  return {
    package: hit.package, description: hit.description, keywords: ["services", "review"], owners: ["studio"], tags: { latest: "1.2.0", stable: "1.1.0" }, totalVersions: 2, source: "clawhub",
    versions: [{ version: "1.2.0", integrity: "sha512-3f9c2a17", bytes: 4120, fileCount: 2, hasScripts: true, yanked: false, publishedAt: hit.updatedAt }, { version: "1.1.0", integrity: "sha512-9b71ce42", bytes: 3000, fileCount: 1, hasScripts: false, yanked: false, publishedAt: hit.updatedAt - 86400000 }],
    selected: { version: { version: "1.2.0", integrity: "sha512-3f9c2a17", bytes: 4120, fileCount: 2, hasScripts: true, yanked: false, publishedAt: hit.updatedAt }, files: [{ path: "SKILL.md", size: 3800, executable: false }, { path: "scripts/check.sh", size: 320, executable: true }], publisher: "studio", provenance: zh ? "ClawHub 社区技能" : "ClawHub community skill" },
  };
}

export function getPreviewSkillshareInstalled(): SkillshareResultMap["skillshare.installed"] {
  const hit = clawHit(true);
  return { total: 1, skills: [{ package: hit.package, scope: "project", range: "^1.0.0", version: "1.1.0", stored: true }] };
}

export function getPreviewSkillshareTokens(): SkillshareResultMap["skillshare.tokens"] {
  const hit = clawHit(true);
  return { tokens: [{ id: "demo-ci", name: "Release CI", packages: [hit.package], createdAt: hit.updatedAt - 86400000, expiresAt: hit.updatedAt + 2592000000 }] };
}

export const PREVIEW_SKILLSHARE_STATUS = getPreviewSkillshareStatus();
export const PREVIEW_SKILLSHARE_SEARCH = getPreviewSkillshareSearch();
export const PREVIEW_SKILLSHARE_PACKAGE = getPreviewSkillsharePackage();
export const PREVIEW_SKILLSHARE_INSTALLED = getPreviewSkillshareInstalled();
export const PREVIEW_SKILLSHARE_TOKENS = getPreviewSkillshareTokens();