import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Check, Loader2, Plus, Save, Trash2 } from "lucide-react";
import { aiApi, errorMessage } from "../ai/api";
import type { AiProfileView, AiSaveProfileInput, AiSettingsView } from "../ai/types";

interface Props {
  onBusyChange?: (busy: boolean) => void;
}

const fieldCls =
  "w-full rounded-lg border border-vsc-border-strong bg-vsc-input px-2.5 py-1.5 text-[12px] text-vsc-fg placeholder-vsc-fg-dim outline-none transition-colors focus:border-vsc-focus disabled:cursor-default disabled:opacity-55";
const labelCls = "mb-1 block text-[11px] font-medium text-vsc-fg-muted";
const btnGhost = "inline-flex items-center justify-center gap-1.5 rounded-lg border border-vsc-fg-bright/10 bg-vsc-fg-bright/5 px-3 py-1.5 text-[12px] text-vsc-fg transition-colors hover:bg-vsc-fg-bright/10 disabled:cursor-default disabled:opacity-45";
const btnPrimary = "inline-flex items-center justify-center gap-1.5 rounded-lg border-0 bg-vsc-accent px-3 py-1.5 text-[12px] font-medium text-vsc-fg-on-accent transition-colors hover:bg-vsc-accent-hover disabled:cursor-default disabled:opacity-45";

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
  onSavingChange,
}: {
  profile: AiProfileView | null;
  onSaved: (settings: AiSettingsView, isNew: boolean) => void;
  onCancelNew?: () => void;
  onSavingChange?: (saving: boolean) => void;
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
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      onSavingChange?.(false);
    };
  }, [onSavingChange]);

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
    onSavingChange?.(true);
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
      if (!mounted.current) return;
      setApiKey("");
      setClearApiKey(false);
      onSaved(view, !profile);
    } catch (err) {
      if (mounted.current) setError(errorMessage(err));
    } finally {
      if (mounted.current) {
        setSaving(false);
        onSavingChange?.(false);
      }
    }
  };

  return (
    <div className="flex flex-col gap-2.5">
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <label>
          <span className={labelCls}>服务名称</span>
          <input className={fieldCls} value={name} disabled={saving} onChange={(e) => setName(e.target.value)} placeholder="例如：公司网关 / 本地模型" />
        </label>
        <label>
          <span className={labelCls}>模型</span>
          <input className={fieldCls} value={model} disabled={saving} onChange={(e) => setModel(e.target.value)} placeholder="例如：gpt-4.1-mini / deepseek-chat" />
        </label>
      </div>
      <label>
        <span className={labelCls}>服务地址（OpenAI 兼容 Chat Completions）</span>
        <input className={fieldCls} value={baseUrl} disabled={saving} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://api.openai.com/v1" spellCheck={false} />
        <span className="mt-1 block text-[10.5px] leading-relaxed text-vsc-fg-dim">可填基础地址，后端会补 /chat/completions；也可直接填写完整地址。仅支持 OpenAI 兼容接口。</span>
      </label>
      <div className="grid grid-cols-2 gap-2.5">
        <label>
          <span className={labelCls}>上下文窗口（tokens）</span>
          <input className={fieldCls} type="number" min={1} step={1} disabled={saving} value={contextWindowTokens} onChange={(e) => setContextWindowTokens(e.target.value)} />
        </label>
        <label>
          <span className={labelCls}>单次最大输出（tokens）</span>
          <input className={fieldCls} type="number" min={1} step={1} disabled={saving} value={maxOutputTokens} onChange={(e) => setMaxOutputTokens(e.target.value)} />
        </label>
      </div>
      <p className="-mt-1 mb-0 text-[10.5px] leading-relaxed text-vsc-fg-dim">
        两个 token 参数只控制发给模型的上下文预算与单次回答上限，不是字符限制，也不限制生成次数或总长度。实际可用量取决于所选模型的窗口。
      </p>
      <div className="rounded-xl border border-vsc-fg-bright/10 bg-vsc-fg-bright/[0.03] p-2.5">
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
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-vsc-fg-muted">
            <span>{keyStorageLabel(profile)}</span>
            <label className="flex items-center gap-1.5 text-vsc-fg">
              <input type="checkbox" className="accent-vsc-accent" checked={clearApiKey} disabled={saving} onChange={(e) => { setClearApiKey(e.target.checked); if (e.target.checked) setApiKey(""); }} />
              保存时清除已保存密钥
            </label>
          </div>
        )}
        {!profile?.hasApiKey && <p className="mb-0 mt-1.5 text-[10.5px] text-vsc-fg-dim">密钥不会写入普通配置文件，保存后也不会再回显。</p>}
      </div>
      {error && <div role="alert" className="rounded-lg border border-vsc-git-deleted/30 bg-vsc-git-deleted/10 px-2.5 py-2 text-[11.5px] text-vsc-danger-fg">{error}</div>}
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

export function AiSettingsPanel({ onBusyChange }: Props) {
  const [view, setView] = useState<AiSettingsView | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string>("new");
  const [editorSaving, setEditorSaving] = useState(false);
  const [action, setAction] = useState<"select" | "delete" | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [rules, setRules] = useState("");
  const [rulesDirty, setRulesDirty] = useState(false);
  const [rulesSaving, setRulesSaving] = useState(false);
  const [rulesNotice, setRulesNotice] = useState<string | null>(null);
  const [rulesError, setRulesError] = useState<string | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const next = await aiApi().getAiSettings();
      if (!mounted.current) return;
      setView(next);
      setRules(next.rules);
      setRulesDirty(false);
      setSelectedId(next.activeProfileId ?? next.profiles[0]?.id ?? "new");
    } catch (err) {
      if (mounted.current) setLoadError(errorMessage(err) || "无法读取 AI 设置。");
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const busy = loading || editorSaving || action !== null || rulesSaving;
  useEffect(() => { onBusyChange?.(busy); }, [busy, onBusyChange]);

  const selectedProfile = view?.profiles.find((profile) => profile.id === selectedId) ?? null;

  const makeCurrent = async (id: string) => {
    if (!view || action) return;
    setAction("select");
    setActionError(null);
    setNotice(null);
    try {
      const next = await aiApi().selectAiProfile(id);
      if (!mounted.current) return;
      setView(next);
      const profile = next.profiles.find((item) => item.id === next.activeProfileId);
      setNotice(`已将「${profile?.name ?? "所选服务"}」设为当前 AI 服务，下一次生成将使用它。`);
    } catch (err) {
      if (mounted.current) setActionError(errorMessage(err) || "切换当前 AI 服务失败。");
    } finally {
      if (mounted.current) setAction(null);
    }
  };

  const deleteProfile = async (id: string) => {
    if (!view || action) return;
    setAction("delete");
    setActionError(null);
    setNotice(null);
    try {
      const next = await aiApi().deleteAiProfile(id);
      if (!mounted.current) return;
      setView(next);
      setConfirmDelete(null);
      setSelectedId(next.activeProfileId ?? next.profiles[0]?.id ?? "new");
      setNotice("已删除 AI 服务。");
    } catch (err) {
      if (mounted.current) setActionError(errorMessage(err) || "删除 AI 服务失败。");
    } finally {
      if (mounted.current) setAction(null);
    }
  };

  const handleProfileSaved = (next: AiSettingsView, isNew: boolean) => {
    const known = new Set((view?.profiles ?? []).map((profile) => profile.id));
    setView(next);
    setActionError(null);
    if (isNew) {
      const created = next.profiles.find((profile) => !known.has(profile.id));
      setSelectedId(created?.id ?? next.activeProfileId ?? next.profiles[0]?.id ?? "new");
      const active = next.profiles.find((profile) => profile.id === next.activeProfileId);
      setNotice(`已添加「${created?.name ?? "新服务"}」${active && active.id === created?.id ? "，并设为当前使用。" : "。可在右侧点击「设为当前」启用它。"}`);
    } else {
      setSelectedId(selectedId);
      setNotice("服务设置已保存，下一次生成会使用当前服务的配置。");
    }
  };

  const saveRules = async () => {
    if (rulesSaving) return;
    setRulesSaving(true);
    setRulesError(null);
    setRulesNotice(null);
    try {
      const next = await aiApi().saveAiRules(rules);
      if (!mounted.current) return;
      setView(next);
      setRules(next.rules);
      setRulesDirty(false);
      setRulesNotice("生成规则已保存，下一次生成立即生效。");
    } catch (err) {
      if (mounted.current) setRulesError(errorMessage(err) || "保存生成规则失败。");
    } finally {
      if (mounted.current) setRulesSaving(false);
    }
  };

  if (loading) {
    return <div role="status" className="flex items-center gap-2 py-12 text-[12px] text-vsc-fg-muted"><Loader2 size={14} className="animate-spin" /> 正在读取 AI 设置…</div>;
  }
  if (loadError || !view) {
    return (
      <div role="alert" className="rounded-xl border border-vsc-git-deleted/30 bg-vsc-git-deleted/10 p-4 text-[12px] leading-relaxed text-vsc-danger-fg">
        <div>无法读取 AI 设置：{loadError || "未知错误"}</div>
        <button type="button" className={btnGhost + " mt-3"} onClick={() => void load()}>重试</button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <section>
        <div className="mb-2.5 flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 className="m-0 text-[13px] font-semibold text-vsc-fg-bright">AI 服务</h3>
            <p className="mb-0 mt-1 max-w-[560px] text-[11px] leading-relaxed text-vsc-fg-dim">
              提交区的 AI 图标只根据当前暂存区生成并回填<strong className="font-medium text-vsc-fg-muted">一条</strong>提交信息，不会自动暂存或提交，也不会改写 ISSUE 字段。点击生成时，暂存区的改动差异会发送给“当前使用”的服务。
            </p>
          </div>
          <button type="button" className={btnGhost + " shrink-0"} disabled={busy} onClick={() => { setSelectedId("new"); setConfirmDelete(null); setActionError(null); setNotice(null); }}>
            <Plus size={13} /> 新增服务
          </button>
        </div>

        {notice && <div role="status" className="mb-2 flex items-center gap-1.5 rounded-lg border border-vsc-accent/25 bg-vsc-accent/10 px-2.5 py-1.5 text-[11.5px] text-vsc-accent-fg"><Check size={12} className="shrink-0" /> {notice}</div>}
        {actionError && <div role="alert" className="mb-2 rounded-lg border border-vsc-git-deleted/30 bg-vsc-git-deleted/10 px-2.5 py-1.5 text-[11.5px] text-vsc-danger-fg">{actionError}</div>}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-[210px_minmax(0,1fr)]">
          <div className="flex max-h-[340px] flex-col gap-1 overflow-y-auto rounded-xl border border-vsc-fg-bright/[0.07] bg-vsc-inset p-1.5">
            {view.profiles.length === 0 && <div className="px-2 py-4 text-center text-[11px] leading-relaxed text-vsc-fg-dim">尚未添加服务</div>}
            {view.profiles.map((profile) => {
              const active = profile.id === view.activeProfileId;
              const selected = selectedId === profile.id;
              return (
                <button
                  key={profile.id}
                  type="button"
                  aria-current={active ? "true" : undefined}
                  disabled={busy}
                  className={`w-full rounded-lg px-2 py-1.5 text-left text-[11.5px] transition-colors disabled:cursor-default disabled:opacity-70 ${selected ? "bg-vsc-active-inactive text-vsc-fg-bright" : "text-vsc-fg hover:bg-vsc-fg-bright/5"}`}
                  onClick={() => { setSelectedId(profile.id); setConfirmDelete(null); setActionError(null); setNotice(null); }}
                >
                  <span className="flex items-center gap-1.5">
                    <span className="min-w-0 flex-1 truncate font-medium">{profile.name}</span>
                    {active && <span className="shrink-0 rounded-md bg-vsc-accent/20 px-1.5 py-0.5 text-[9.5px] font-medium text-vsc-accent-fg">当前</span>}
                  </span>
                  <span className="mt-0.5 block truncate text-[10.5px] text-vsc-fg-dim">{profile.model || profile.baseUrl}</span>
                </button>
              );
            })}
          </div>

          <div className="min-w-0 rounded-xl border border-vsc-fg-bright/[0.07] bg-vsc-fg-bright/[0.02] p-3.5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11.5px] font-medium text-vsc-fg">{selectedProfile ? `编辑：${selectedProfile.name}` : "新增服务"}</span>
              {selectedProfile && (
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  {selectedProfile.id === view.activeProfileId ? (
                    <span className="inline-flex items-center gap-1 rounded-md bg-vsc-accent/15 px-2 py-1 text-vsc-accent-fg"><Check size={12} /> 当前使用</span>
                  ) : (
                    <button type="button" className="inline-flex items-center gap-1 rounded-md border border-vsc-accent/45 bg-vsc-accent-soft px-2 py-1 text-vsc-accent-fg transition-colors hover:bg-vsc-accent-soft-hover hover:text-vsc-fg-bright disabled:cursor-default disabled:opacity-45" disabled={busy} onClick={() => void makeCurrent(selectedProfile.id)} title="设为当前 AI 服务，下一次生成使用它">
                      {action === "select" ? <Loader2 size={11} className="animate-spin" /> : <Check size={11} />} 设为当前
                    </button>
                  )}
                  {confirmDelete === selectedProfile.id ? (
                    <span className="flex items-center gap-1">
                      <span className="text-vsc-danger-fg">确定删除？</span>
                      <button type="button" className="rounded-md bg-vsc-danger-solid px-2 py-1 text-vsc-fg-on-danger hover:bg-vsc-danger-solid-hover disabled:opacity-50" disabled={busy} onClick={() => void deleteProfile(selectedProfile.id)}>
                        {action === "delete" ? "删除中…" : "确认删除"}
                      </button>
                      <button type="button" className="rounded-md px-1.5 py-1 text-vsc-fg hover:bg-vsc-fg-bright/10" disabled={busy} onClick={() => setConfirmDelete(null)}>取消</button>
                    </span>
                  ) : (
                    <button type="button" className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-vsc-danger-fg transition-colors hover:bg-vsc-git-deleted/10 hover:text-vsc-danger-fg disabled:opacity-45" disabled={busy} onClick={() => { setConfirmDelete(selectedProfile.id); setActionError(null); }}>
                      <Trash2 size={12} /> 删除
                    </button>
                  )}
                </div>
              )}
            </div>
            <ProfileEditor
              key={selectedId}
              profile={selectedProfile}
              onSaved={handleProfileSaved}
              onSavingChange={setEditorSaving}
              onCancelNew={view.profiles.length ? () => setSelectedId(view.activeProfileId ?? view.profiles[0]?.id ?? "new") : undefined}
            />
          </div>
        </div>
      </section>

      <section className="border-t border-vsc-fg-bright/[0.07] pt-5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h3 className="m-0 text-[13px] font-semibold text-vsc-fg-bright">单条提交信息生成规则（全局）</h3>
            <p className="mb-0 mt-1 max-w-[600px] text-[11px] leading-relaxed text-vsc-fg-dim">
              自由描述语言、语气、标题长度、正文组织方式、类型/模块选择倾向，以及何时标记破坏性更新。AI 每次只生成一条提交消息，内容仅基于当前暂存区；规则不能改变固定提交格式和“不虚构改动”的约束。拆分成多个提交不在本功能范围内。
            </p>
          </div>
          <button
            type="button"
            className="shrink-0 rounded-lg px-2 py-1 text-[11px] text-vsc-accent-fg transition-colors hover:bg-vsc-fg-bright/5 hover:text-vsc-fg-bright disabled:cursor-default disabled:opacity-40"
            disabled={rules === view.defaultRules || rulesSaving}
            onClick={() => {
              setRules(view.defaultRules);
              setRulesDirty(view.defaultRules !== view.rules);
              setRulesError(null);
              setRulesNotice(view.defaultRules === view.rules ? null : "已恢复默认内容，点击「保存规则」后生效。");
            }}
          >
            恢复默认
          </button>
        </div>
        <textarea
          aria-label="全局单条提交信息生成规则"
          className={fieldCls + " mt-2.5 min-h-[120px] resize-y font-mono text-[11.5px] leading-relaxed"}
          value={rules}
          disabled={rulesSaving}
          onChange={(e) => { setRules(e.target.value); setRulesDirty(true); setRulesNotice(null); setRulesError(null); }}
          placeholder="例如：使用简体中文；标题简洁明确；正文说明改了什么、为什么和影响；只有确实存在不兼容变化时才写 BREAKING CHANGE。"
          rows={6}
          spellCheck={false}
        />
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <span className="text-[10.5px] leading-relaxed text-vsc-fg-dim">规则对所有服务生效；保存后下一次点击提交区 AI 图标时使用。恢复默认只替换上方文本，仍需点击保存。</span>
          <button type="button" className={btnPrimary + " shrink-0"} disabled={rulesSaving || !rulesDirty} onClick={() => void saveRules()}>
            {rulesSaving ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />} 保存规则
          </button>
        </div>
        {rulesNotice && <div role="status" className="mt-2 flex items-center gap-1.5 text-[11px] text-vsc-accent-fg"><Check size={12} /> {rulesNotice}</div>}
        {rulesError && <div role="alert" className="mt-2 flex items-start gap-1.5 text-[11.5px] leading-relaxed text-vsc-danger-fg"><AlertTriangle size={12} className="mt-0.5 shrink-0" /> {rulesError}</div>}
      </section>
    </div>
  );
}
