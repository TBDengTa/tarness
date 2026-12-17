import { useEffect, useState } from "react";
import type { ConfigWriteResult, StudioClient } from "@tarness/client-contract";
import { Icon } from "../icons";
import { hostErrorMessage, waitReceipt } from "../hostError";
import { useI18n } from "../i18n";

export type CapabilityCreateKind = "skill" | "mcp" | "plugin";

type DialogProps = {
  readonly kind: CapabilityCreateKind;
  readonly client: StudioClient;
  readonly preview: boolean;
  readonly onClose: () => void;
  readonly onCreated: (message?: string) => void;
  readonly onAiCreate?: (prompt: string) => void;
};

function fieldValue(value: string): string {
  return value.trim();
}

export function CapabilityCreateDialog({ kind, client, preview, onClose, onCreated, onAiCreate }: DialogProps) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const t = (cn: string, en: string) => (zh ? cn : en);
  const [skillMode, setSkillMode] = useState<"manual" | "ai">("manual");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [instructions, setInstructions] = useState("");
  const [icon, setIcon] = useState("");
  const [scope, setScope] = useState<"project" | "user">("project");
  const [command, setCommand] = useState("");
  const [argsText, setArgsText] = useState("");
  const [envText, setEnvText] = useState("");
  const [template, setTemplate] = useState<"tool" | "command" | "bootstrap">("tool");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  const title = kind === "skill" ? t("创建技能", "Create skill") : kind === "mcp" ? t("创建 MCP 服务", "Create MCP server") : t("创建插件", "Create plugin");
  const subtitle = kind === "skill"
    ? t("在项目中创建或让 AI 帮你编写一个 SKILL.md", "Create a SKILL.md by hand or let AI draft it for you")
    : kind === "mcp"
      ? t("登记一个本地 stdio MCP 服务，保存后重启 Runtime 生效", "Register a local stdio MCP server; restart Runtime to apply")
      : t("生成一个本地 dsh 插件包并登记到当前配置", "Scaffold a local dsh plugin bundle and register it");

  const submitAiSkill = () => {
    const finalName = fieldValue(name);
    const finalDesc = fieldValue(description);
    if (finalName.length < 2) {
      setError(t("请填写技能名称（至少 2 个字符）", "Enter a skill name (at least 2 characters)"));
      return;
    }
    if (finalDesc.length === 0) {
      setError(t("请简单描述这个技能的用途", "Describe what this skill should do"));
      return;
    }
    if (onAiCreate === undefined) {
      setError(t("当前工作台不支持 AI 创建入口", "AI creation is unavailable in this workbench"));
      return;
    }
    const prompt = [
      `请帮我创建一个 Tarness 技能，名称为「${finalName}」。`,
      `用途说明：${finalDesc}`,
      `请先查看当前项目结构，然后在项目的 \`.dsh/skills/${finalName}/SKILL.md\` 创建完整的中文技能文件。`,
      "文件需要包含 YAML frontmatter（name、description、version、icon）以及清晰的适用场景、执行步骤、检查清单和输出格式。",
      "写好后请简要说明文件路径和使用方式。",
    ].join("\n");
    onAiCreate(prompt);
    onClose();
  };

  const submit = async () => {
    if (preview) {
      setError(t("预览模式下不能创建，请在真实工作台中使用。", "Creation is unavailable in preview mode."));
      return;
    }
    const finalName = fieldValue(name);
    if (finalName.length < 2) {
      setError(kind === "plugin" ? t("请填写插件名称（至少 2 个字符）", "Enter a plugin name") : t("请填写名称（至少 2 个字符）", "Enter a name"));
      return;
    }
    if (kind === "skill" && fieldValue(description).length === 0) {
      setError(t("请填写技能简介", "Enter a skill description"));
      return;
    }
    if (kind === "mcp" && fieldValue(command).length === 0) {
      setError(t("请填写启动命令", "Enter a launch command"));
      return;
    }
    setBusy(true);
    setError("");
    try {
      let handle: Awaited<ReturnType<StudioClient["command"]>>;
      if (kind === "skill") {
        handle = await client.command("skills.create", {
          name: finalName,
          description: fieldValue(description),
          ...(fieldValue(instructions) === "" ? {} : { instructions: instructions.trim() }),
          ...(fieldValue(icon) === "" ? {} : { icon: fieldValue(icon) }),
          scope,
        });
      } else if (kind === "mcp") {
        const args = argsText.split(/\r?\n/u).map(item => item.trim()).filter(item => item.length > 0);
        const env: Record<string, string> = {};
        for (const line of envText.split(/\r?\n/u)) {
          const trimmed = line.trim();
          if (trimmed.length === 0) continue;
          const index = trimmed.indexOf("=");
          if (index <= 0) continue;
          env[trimmed.slice(0, index).trim()] = trimmed.slice(index + 1);
        }
        handle = await client.command("mcp.create", {
          name: finalName,
          description: fieldValue(description) || undefined,
          command: fieldValue(command),
          ...(args.length === 0 ? {} : { args }),
          ...(Object.keys(env).length === 0 ? {} : { env }),
        });
      } else {
        handle = await client.command("plugins.create", {
          name: finalName,
          ...(fieldValue(description) === "" ? {} : { description: fieldValue(description) }),
          template,
        });
      }
      const receipt = await waitReceipt<ConfigWriteResult>(client, handle.requestId);
      if (receipt.applied === false) {
        setError(receipt.message ?? t("创建失败", "Creation failed"));
        return;
      }
      onCreated(receipt.message ?? t("创建成功", "Created"));
      onClose();
    } catch (cause) {
      setError(hostErrorMessage(cause, t("创建失败", "Creation failed")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop create-project-backdrop" role="presentation" onMouseDown={() => { if (!busy) onClose(); }}>
      <section className="modal create-project-modal cap-create-modal" role="dialog" aria-modal="true" aria-labelledby="capCreateTitle" onMouseDown={event => event.stopPropagation()}>
        <div className="create-project-head">
          <div>
            <span className="create-project-kicker">{kind === "skill" ? "SKILL" : kind === "mcp" ? "MCP" : "PLUGIN"}</span>
            <h2 id="capCreateTitle">{title}</h2>
            <p className="muted small" style={{ margin: "4px 0 0" }}>{subtitle}</p>
          </div>
          <button type="button" className="icon-btn" aria-label={t("关闭", "Close")} disabled={busy} onClick={onClose}>
            <Icon name="x" />
          </button>
        </div>
        <div className="create-project-body cap-create-body">
          {kind === "skill" ? (
            <div className="cap-create-mode" role="tablist" aria-label={t("创建方式", "Creation mode")}>
              <button type="button" role="tab" aria-selected={skillMode === "manual"} className={skillMode === "manual" ? "active" : ""} onClick={() => setSkillMode("manual")}>
                <Icon name="file-plus" extra="sm" /> {t("手动创建", "Manual")}
              </button>
              <button type="button" role="tab" aria-selected={skillMode === "ai"} className={skillMode === "ai" ? "active" : ""} onClick={() => setSkillMode("ai")}>
                <Icon name="sparkles" extra="sm" /> {t("AI 帮我创建", "Let AI create")}
              </button>
            </div>
          ) : null}
          {kind === "skill" && skillMode === "ai" ? (
            <div className="cap-create-ai-note">
              <Icon name="sparkles" extra="sm" />
              <span>{t("填写技能名称和用途后，将跳转到工作台并自动填入创建指令；发送消息后由当前 AI 生成完整的中文 SKILL.md。", "Fill in the name and purpose, then the workbench composer is prefilled; send the message and AI will write the SKILL.md.")}</span>
            </div>
          ) : null}
          <label className="cap-create-field">
            <span>{t("名称", "Name")}{kind === "plugin" ? t("（可用中文，自动生成英文包名）", "") : ""}</span>
            <input className="input" value={name} autoFocus placeholder={kind === "skill" ? "database-review" : kind === "mcp" ? "my-mcp-server" : "我的本地插件"} onChange={event => setName(event.target.value)} />
          </label>
          <label className="cap-create-field">
            <span>{kind === "skill" ? t("技能简介（中文）", "Description") : kind === "plugin" ? t("插件简介（中文）", "Description") : t("服务简介（中文）", "Description")}</span>
            <textarea className="input cap-create-textarea" rows={3} value={description} placeholder={kind === "skill" ? "说明这个技能解决什么问题、适合什么场景" : kind === "mcp" ? "说明这个 MCP 服务提供哪些能力" : "说明这个插件的用途"} onChange={event => setDescription(event.target.value)} />
          </label>
          {kind === "skill" && skillMode === "manual" ? (
            <>
              <div className="cap-create-row">
                <label className="cap-create-field">
                  <span>{t("安装范围", "Scope")}</span>
                  <select className="input" value={scope} onChange={event => setScope(event.target.value as typeof scope)}>
                    <option value="project">{t("当前项目（.dsh/skills）", "Current project")}</option>
                    <option value="user">{t("当前用户（个人技能库）", "Current user")}</option>
                  </select>
                </label>
                <label className="cap-create-field">
                  <span>{t("图标标识（可选）", "Icon (optional)")}</span>
                  <input className="input" value={icon} placeholder="book / database / design" onChange={event => setIcon(event.target.value)} />
                </label>
              </div>
              <label className="cap-create-field">
                <span>{t("技能正文（可选，留空使用默认模板）", "Instructions (optional)")}</span>
                <textarea className="input cap-create-textarea" rows={5} value={instructions} placeholder={t("例如：1. 先分析需求；2. 给出实现步骤；3. 输出检查清单……", "e.g. 1. Analyze requirements; 2. Provide steps; 3. Output a checklist...")} onChange={event => setInstructions(event.target.value)} />
              </label>
            </>
          ) : null}
          {kind === "mcp" ? (
            <>
              <label className="cap-create-field">
                <span>{t("启动命令", "Command")}</span>
                <input className="input" value={command} placeholder="npx / node / C:\path\to\server.exe" onChange={event => setCommand(event.target.value)} />
              </label>
              <div className="cap-create-row">
                <label className="cap-create-field">
                  <span>{t("启动参数（每行一个）", "Arguments (one per line)")}</span>
                  <textarea className="input cap-create-textarea" rows={4} value={argsText} placeholder={"-y\n@modelcontextprotocol/server-filesystem\n."} onChange={event => setArgsText(event.target.value)} />
                </label>
                <label className="cap-create-field">
                  <span>{t("环境变量（KEY=VALUE，每行一个）", "Environment (KEY=VALUE per line)")}</span>
                  <textarea className="input cap-create-textarea" rows={4} value={envText} placeholder="API_KEY=your-key" onChange={event => setEnvText(event.target.value)} />
                </label>
              </div>
            </>
          ) : null}
          {kind === "plugin" ? (
            <label className="cap-create-field">
              <span>{t("插件模板", "Template")}</span>
              <select className="input" value={template} onChange={event => setTemplate(event.target.value as typeof template)}>
                <option value="tool">{t("工具插件", "Tool plugin")}</option>
                <option value="command">{t("指令插件", "Command plugin")}</option>
                <option value="bootstrap">{t("基础插件", "Bootstrap plugin")}</option>
              </select>
            </label>
          ) : null}
          {error ? (
            <p className="cap-create-error" role="alert"><Icon name="alert-c" extra="xs" /> {error}</p>
          ) : null}
        </div>
        <div className="create-project-foot">
          <button type="button" className="btn outline" disabled={busy} onClick={onClose}>{t("取消", "Cancel")}</button>
          {kind === "skill" && skillMode === "ai" ? (
            <button type="button" className="btn primary" disabled={busy} onClick={submitAiSkill}>
              <Icon name="sparkles" extra="sm" /> {t("让 AI 创建", "Create with AI")}
            </button>
          ) : (
            <button type="button" className="btn primary" disabled={busy} onClick={() => void submit()}>
              <Icon name={kind === "skill" ? "file-plus" : kind === "mcp" ? "plug" : "package"} extra="sm" />
              {busy ? t("创建中…", "Creating…") : t("创建", "Create")}
            </button>
          )}
        </div>
      </section>
    </div>
  );
}