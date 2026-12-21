import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Loader2, Plus, Save, Trash2, X } from "lucide-react";
import { aiApi, errorMessage } from "../ai/api";
import type { AiProfileView, AiSaveProfileInput, AiSettingsView } from "../ai/types";

interface Props {
  settings: AiSettingsView;
  onClose: () => void;
  onSettingsChange: (settings: AiSettingsView) => void;
  /** 服务保存成功后关闭设置，并由助手按新配置继续。 */
  onProfileSaved: (settings: AiSettingsView, isNew: boolean) => void;
}

const fieldCls =
  "w-full rounded-lg border border-[#39414b] bg-[#24292f] px-2.5 py-1.5 text-[12px] text-[#e3e8ee] placeholder-[#6f7a86] outline-none transition-colors focus:border-[#5ba47d]";
const labelCls = "mb-1 block text-[11px] font-medium text-[#aab3be]";
const btnGhost = "inline-flex items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-[12px] text-[#d4d9df] transition-colors hover:bg-white/10 disabled:cursor-default disabled:opacity-45";
const btnPrimary = "inline-flex items-center justify-center gap-1.5 rounded-lg border-0 bg-[#3f8f68] px-3 py-1.5 text-[12px] font-medium text-white transition-colors hover:bg-[#357a59] disabled:cursor-default disabled:opacity-45";

function keyStorageLabel(profile: AiProfileView): string {
  if (!profile.hasApiKey) return "未保存 API Key";
  if (profile.keyStorage === "keychain") return "密钥已保存在系统凭据库；留空将保持不变";
  if (profile.keyStorage === "memory") return "系统凭据库不可用：密钥仅在本次运行内有效，重启后需重新输入";
  return "已保存密钥；留空将保持不变";
}

function ProfileEditor({
  profile,
  onSaved,
  onCancelNew,
}: {
  profile: AiProfileView | null;
  onSaved: (settings: AiSettingsView, isNew: boolean) => void;
  onCancelNew?: () => void;
}) {
  const [name, setName] = useState(profile?.name ?? "");
  const [baseUrl, setBaseUrl] = useState(profile?.baseUrl ?? "");
  const [model, setModel] = useState(profile?.model ?? "");
  const [contextWindowTokens, setContextWindowTokens] = useState(String(profile?.contextWindowTokens ?? 32768));
  const [maxOutputTokens, setMaxOutputTokens] = useState(String(profile?.maxOutputTokens ?? 4096));
  const [apiKey, setApiKey] = useState("");
  const [clearApiKey, setClearApiKey] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    if (saving) return;
    setError(null);
    const cleanName = name.trim();
    const cleanUrl = baseUrl.trim();
    const cleanModel = model.trim();
    const ctx = Number(contextWindowTokens);
    const out = Number(maxOutputTokens);
    if (!cleanName) return setError("请输入服务名称。");
    if (!cleanUrl) return setError("请输入服务地址。");
    try {
      const parsed = new URL(cleanUrl);
      if (!["http:", "https:"].includes(parsed.protocol)) throw new Error();
    } catch {
      return setError("服务地址必须是有效的 http:// 或 https:// 地址。");
    }
    if (!cleanModel) return setError("请输入模型名称。");
    if (!Number.isInteger(ctx) || ctx <= 0) return setError("上下文窗口必须是正整数（tokens）。");
    if (!Number.isInteger(out) || out <= 0) return setError("单次最大输出必须是正整数（tokens）。");
    if (out > ctx) return setError("单次最大输出不应大于上下文窗口。");
    setSaving(true);
    try {
      const input: AiSaveProfileInput = {
        id: profile?.id ?? null,
        name: cleanName,
        baseUrl: cleanUrl,
        model: cleanModel,
        contextWindowTokens: ctx,
        maxOutputTokens: out,
        clearApiKey,
      };
      if (!clearApiKey && apiKey.trim()) input.apiKey = apiKey.trim();
      const view = await aiApi().saveAiProfile(input);
      onSaved(view, !profile);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-col gap-2.5">
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <label>
          <span className={labelCls}>服务名称</span>
          <input className={fieldCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：公司网关 / 本地模型" autoFocus />
        </label>
        <label>
          <span className={labelCls}>模型</span>
          <input className={fieldCls} value={model} onChange={(e) => setModel(e.target.value)} placeholder="例如：gpt-4.1-mini / deepseek-chat" />
        </label>
      </div>
      <label>
        <span className={labelCls}>服务地址（OpenAI 兼容 Chat Completions）</span>
        <input className={fieldCls} value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://api.openai.com/v1" spellCheck={false} />
        <span className="mt-1 block text-[10.5px] leading-relaxed text-[#7f8995]">可填基础地址，后端会补 /chat/completions；也可直接填写完整地址。仅支持 OpenAI 兼容接口。</span>
      </label>
      <div className="grid grid-cols-2 gap-2.5">
        <label>
          <span className={labelCls}>上下文窗口（tokens）</span>
          <input className={fieldCls} type="number" min={1} step={1} value={contextWindowTokens} onChange={(e) => setContextWindowTokens(e.target.value)} />
        </label>
        <label>
          <span className={labelCls}>单次最大输出（tokens）</span>
          <input className={fieldCls} type="number" min={1} step={1} value={maxOutputTokens} onChange={(e) => setMaxOutputTokens(e.target.value)} />
        </label>
      </div>
      <p className="-mt-1 text-[10.5px] leading-relaxed text-[#7f8995]">这两个是模型请求的 token 参数，不是字符上限，也不是总生成次数或总字数限制。生成内容不会被固定字符数截断；实际可用量取决于所选模型的窗口。</p>
      <div className="rounded-xl border border-white/10 bg-white/[0.03] p-2.5">
        <label>
          <span className={labelCls}>API Key（可选，本地无鉴权服务可留空）</span>
          <input
            className={fieldCls}
            type="password"
            autoComplete="new-password"
            value={apiKey}
            disabled={clearApiKey || saving}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder={profile?.hasApiKey ? "已保存密钥，留空保持不变" : "sk-…"}
          />
        </label>
        {profile?.hasApiKey && (
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#9ba4af]">
            <span>{keyStorageLabel(profile)}</span>
            <label className="flex items-center gap-1.5 text-[#d4d9df]">
              <input type="checkbox" className="accent-[#3f8f68]" checked={clearApiKey} onChange={(e) => { setClearApiKey(e.target.checked); if (e.target.checked) setApiKey(""); }} />
              保存时清除已保存密钥
            </label>
          </div>
        )}
        {!profile?.hasApiKey && <p className="mt-1.5 text-[10.5px] text-[#7f8995]">密钥不会写进普通配置文件，保存后也不会再回显。</p>}
      </div>
      {error && <div role="alert" className="rounded-lg border border-[#c74e39]/30 bg-[#c74e39]/10 px-2.5 py-2 text-[11.5px] text-[#f4a595]">{error}</div>}
      <div className="flex items-center justify-end gap-2">
        {!profile && onCancelNew && <button type="button" className={btnGhost} onClick={onCancelNew} disabled={saving}>取消新增</button>}
        <button type="button" className={btnPrimary} onClick={() => void save()} disabled={saving}>
          {saving ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}
          {profile ? "保存服务" : "添加服务"}
        </button>
      </div>
    </div>
  );
}

export function AiSettingsDialog({ settings, onClose, onSettingsChange, onProfileSaved }: Props) {
  const [selectedId, setSelectedId] = useState<string>("new");
  const [rules, setRules] = useState(settings.rules);
  const [rulesSaving, setRulesSaving] = useState(false);
  const [rulesMessage, setRulesMessage] = useState<string | null>(null);
  const [rulesError, setRulesError] = useState<string | null>(null);
  const [rulesDirty, setRulesDirty] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const busy = rulesSaving || deleting !== null;

  useEffect(() => {
    setRules(settings.rules);
    setRulesDirty(false);
  }, [settings.rules]);

  useEffect(() => {
    if (selectedId !== "new" && !settings.profiles.some((p) => p.id === selectedId)) {
      setSelectedId(settings.activeProfileId && settings.profiles.some((p) => p.id === settings.activeProfileId)
        ? settings.activeProfileId
        : settings.profiles[0]?.id ?? "new");
    }
  }, [settings.activeProfileId, settings.profiles, selectedId]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      if (!busy) onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [busy, onClose]);

  const selectedProfile = settings.profiles.find((p) => p.id === selectedId) ?? null;

  const deleteProfile = async (id: string) => {
    if (deleting) return;
    setDeleting(id);
    setListError(null);
    setConfirmDelete(null);
    try {
      const view = await aiApi().deleteAiProfile(id);
      onSettingsChange(view);
      const next = view.activeProfileId && view.profiles.some((p) => p.id === view.activeProfileId)
        ? view.activeProfileId
        : view.profiles[0]?.id ?? "new";
      setSelectedId(next);
    } catch (err) {
      setListError(errorMessage(err));
    } finally {
      setDeleting(null);
    }
  };

  const saveRules = async () => {
    if (rulesSaving) return;
    setRulesSaving(true);
    setRulesError(null);
    setRulesMessage(null);
    try {
      const view = await aiApi().saveAiRules(rules);
      onSettingsChange(view);
      setRules(view.rules);
      setRulesDirty(false);
      setRulesMessage("规则已保存");
    } catch (err) {
      setRulesError(errorMessage(err));
    } finally {
      setRulesSaving(false);
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center bg-black/60 p-4"
      onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="ai-settings-title"
        className="flex max-h-[min(88vh,760px)] w-[min(780px,calc(100vw-24px))] flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#1c2025] text-[#d4d9df] shadow-[0_24px_70px_rgba(0,0,0,0.65)]"
      >
        <div className="flex shrink-0 items-center justify-between border-b border-white/[0.07] px-5 py-3.5">
          <div>
            <h2 id="ai-settings-title" className="m-0 text-[15px] font-semibold text-white">AI 服务与生成规则</h2>
            <p className="mt-0.5 text-[11px] text-[#8e99a5]">OpenAI 兼容 Chat Completions · 配置全局生效</p>
          </div>
          <button type="button" aria-label="关闭 AI 设置" className="rounded-lg p-1.5 text-[#9ba4af] transition-colors hover:bg-white/10 hover:text-white disabled:opacity-40" onClick={onClose} disabled={busy}>
            <X size={16} />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          <section>
            <div className="mb-2 flex items-center justify-between gap-2">
              <div>
                <h3 className="m-0 text-[12.5px] font-semibold text-[#edf1f5]">AI 服务</h3>
                <p className="mt-0.5 text-[11px] text-[#8e99a5]">每个服务独立保存地址、模型、窗口参数与密钥。生成时使用当前选中的服务。</p>
              </div>
              <button type="button" className={btnGhost + " shrink-0"} onClick={() => { setSelectedId("new"); setConfirmDelete(null); }}>
                <Plus size={13} /> 新增服务
              </button>
            </div>
            {settings.profiles.length > 0 ? (
              <div className="grid min-h-[180px] grid-cols-1 gap-3 sm:grid-cols-[200px_minmax(0,1fr)]">
                <div className="flex max-h-[310px] flex-col gap-1 overflow-y-auto rounded-xl border border-white/[0.07] bg-black/10 p-1.5">
                  {settings.profiles.map((profile) => {
                    const active = profile.id === settings.activeProfileId;
                    const selected = selectedId === profile.id;
                    return (
                      <div key={profile.id} className="relative">
                        <button
                          type="button"
                          className={`w-full rounded-lg px-2 py-1.5 text-left text-[11.5px] transition-colors ${selected ? "bg-[#343c45] text-white" : "text-[#b8c1cb] hover:bg-white/5"} ${active ? "pr-7" : ""}`}
                          onClick={() => { setSelectedId(profile.id); setConfirmDelete(null); setListError(null); }}
                        >
                          <span className="block truncate font-medium">{profile.name}</span>
                          <span className="mt-0.5 block truncate text-[10.5px] text-[#8e99a5]">{profile.model || profile.baseUrl}</span>
                          {active && <span className="absolute right-4 top-2 text-[10px] text-[#7cc39a]" title="当前使用">使用中</span>}
                        </button>
                      </div>
                    );
                  })}
                </div>
                <div className="min-w-0 rounded-xl border border-white/[0.07] bg-white/[0.02] p-3.5">
                  <div className="mb-3 flex items-center justify-between gap-2">
                    <span className="text-[11.5px] font-medium text-[#cdd5de]">{selectedId === "new" ? "新增服务" : selectedProfile ? `编辑：${selectedProfile.name}` : ""}</span>
                    {selectedProfile && (
                      confirmDelete === selectedProfile.id ? (
                        <span className="flex items-center gap-1.5 text-[11px]">
                          <span className="text-[#f0a08f]">确定删除？</span>
                          <button type="button" className="rounded-md bg-[#8f3f33] px-2 py-0.5 text-white hover:bg-[#a64b3c]" disabled={deleting !== null} onClick={() => void deleteProfile(selectedProfile.id)}>
                            {deleting === selectedProfile.id ? "删除中…" : "确认删除"}
                          </button>
                          <button type="button" className="rounded-md px-1.5 py-0.5 text-[#b8c1cb] hover:bg-white/10" onClick={() => setConfirmDelete(null)}>取消</button>
                        </span>
                      ) : (
                        <button type="button" className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] text-[#d99b8f] hover:bg-[#c74e39]/10 hover:text-[#f3ad9e]" disabled={busy} onClick={() => setConfirmDelete(selectedProfile.id)}>
                          <Trash2 size={12} /> 删除
                        </button>
                      )
                    )}
                  </div>
                  <ProfileEditor
                    key={selectedId}
                    profile={selectedProfile}
                    onSaved={onProfileSaved}
                    onCancelNew={settings.profiles.length ? () => setSelectedId(settings.activeProfileId ?? settings.profiles[0]?.id ?? "new") : undefined}
                  />
                </div>
              </div>
            ) : (
              <div className="rounded-xl border border-white/[0.07] bg-white/[0.02] p-3.5">
                <p className="mb-3 mt-0 text-[11.5px] text-[#8e99a5]">尚未配置服务。添加后即可在提交输入框旁使用 AI 生成提交信息。</p>
                <ProfileEditor key="new" profile={null} onSaved={onProfileSaved} />
              </div>
            )}
            {listError && <div role="alert" className="mt-2 rounded-lg bg-[#c74e39]/10 px-2.5 py-1.5 text-[11.5px] text-[#f4a595]">{listError}</div>}
          </section>

          <section className="mt-5 border-t border-white/[0.07] pt-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h3 className="m-0 text-[12.5px] font-semibold text-[#edf1f5]">生成规则（全局）</h3>
                <p className="mt-0.5 max-w-[560px] text-[11px] leading-relaxed text-[#8e99a5]">自由描述语言、语气、标题长度、正文组织方式、拆分倾向和破坏性更新判断偏好。拆成多少提交由 AI 按改动的内聚性判断；规则可以描述拆分倾向，但不能预设提交数量。规则不能改变固定提交格式与“只根据改动总结”的约束。</p>
              </div>
              <button
                type="button"
                className="shrink-0 rounded-lg px-2 py-1 text-[11px] text-[#9fd1b4] transition-colors hover:bg-white/5 hover:text-white disabled:opacity-40"
                disabled={rules === settings.defaultRules || rulesSaving}
                onClick={() => { setRules(settings.defaultRules); setRulesDirty(true); setRulesMessage("已恢复默认内容，点击保存规则后生效"); setRulesError(null); }}
              >
                恢复默认
              </button>
            </div>
            <textarea
              aria-label="全局生成规则"
              className={fieldCls + " mt-2.5 min-h-[112px] resize-y font-mono text-[11.5px] leading-relaxed"}
              value={rules}
              onChange={(e) => { setRules(e.target.value); setRulesDirty(true); setRulesMessage(null); }}
              placeholder="例如：使用简体中文；标题控制在 50 字以内；正文按模块分组；只有公共 API 或配置格式不兼容时才标记破坏性更新。"
              rows={6}
              spellCheck={false}
            />
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
              <span className="text-[10.5px] leading-relaxed text-[#7f8995]">提交数、生成次数与总长度没有固定限制；是否拆分及拆成几组完全由本次改动和模型判断。点击生成后，选定改动的差异会发送给当前选中的 AI 服务。</span>
              <button type="button" className={btnPrimary + " shrink-0"} disabled={rulesSaving || !rulesDirty} onClick={() => void saveRules()}>
                {rulesSaving ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />} 保存规则
              </button>
            </div>
            {rulesMessage && <div role="status" className="mt-2 flex items-center gap-1 text-[11px] text-[#8fc8a8]"><Check size={12} /> {rulesMessage}</div>}
            {rulesError && <div role="alert" className="mt-2 text-[11.5px] text-[#f4a595]">{rulesError}</div>}
          </section>
        </div>

        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-white/[0.07] px-5 py-2.5 text-[10.5px] text-[#7f8995]">
          <span>API Key 不会回显；更改服务来源时需重新输入密钥。</span>
          <button type="button" className={btnGhost} onClick={onClose} disabled={busy}>关闭</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
