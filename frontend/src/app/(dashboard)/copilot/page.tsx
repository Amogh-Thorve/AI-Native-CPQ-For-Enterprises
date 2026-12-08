"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowUpRight,
  Calculator,
  Check,
  Copy,
  Database,
  ExternalLink,
  Globe,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  Shield,
  Sparkles,
  Swords,
  TrendingUp,
  Wand2,
  Wrench,
} from "lucide-react";
import { API_BASE, api, errorMessage, tokenStorage } from "@/lib/api";
import { useAuth } from "@/hooks/useAuth";
import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  DataTable,
  PageHeader,
  StatusBadge,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui";
import { SourceTag } from "../quotes/ai-panels";

type CopilotTab = "ask" | "simulator" | "battlecard" | "assistant";
type WebMode = "auto" | "on" | "off";

interface AIStatus {
  gemini_configured: boolean;
  model: string;
  provider: string;
  local_ollama_ready: boolean;
  local_models: string[];
  embedding_model: string;
  indexed_documents: number;
  web_search_enabled: boolean;
}

interface Citation {
  id: string;
  source: "db" | "web";
  entity_type?: string | null;
  title: string;
  href?: string | null;
  url?: string | null;
  snippet: string;
  signals?: string[];
}

interface Turn {
  role: "user" | "assistant";
  text: string;
  source?: string;
  citations?: Citation[];
  webUsed?: boolean;
  latencyMs?: number;
}

interface QuoteSummaryItem {
  id: number;
  quote_number: string;
  title?: string | null;
  status: string;
  total_amount: string;
  currency: string;
  customer?: { legal_name?: string | null; display_name?: string | null } | null;
}

interface DealScenarioOutcome {
  label: string;
  discount_percent: number;
  subtotal: number;
  total_amount: number;
  margin_percentage?: number | null;
  auto_approved: boolean;
  triggered_policies: string[];
  required_roles: string[];
  predicted_win_probability?: number | null;
  expected_revenue?: number | null;
  is_recommended: boolean;
}

interface DealSimulationResponse {
  quote_id: number;
  quote_number: string;
  customer_name: string;
  currency: string;
  current_discount: number;
  recommended_discount?: number | null;
  scenarios: DealScenarioOutcome[];
  summary: string;
  source: string;
}

interface BattlecardResponse {
  competitor: string;
  customer_name?: string | null;
  positioning_summary: string;
  internal_signals: string[];
  objection_handlers: string[];
  recommended_products: string[];
  citations: Citation[];
  source: string;
}

interface AssistantTurn {
  role: "user" | "assistant";
  text: string;
  trace?: { tool: string; ok: boolean; error_code?: string | null; duration_ms: number }[];
  quoteId?: number | null;
  modelVersion?: string;
}

const STARTER_GROUPS = [
  {
    title: "Pipeline & Approvals",
    items: [
      { label: "Open pipeline & pending approvals", prompt: "How much is in my open pipeline and how many approvals are pending?", web: false },
      { label: "Quotes expiring within 14 days", prompt: "Which quotes expire in the next two weeks?", web: false },
    ],
  },
  {
    title: "Customers & Catalog",
    items: [
      { label: "Top customers by deal value", prompt: "Who are my top customers?", web: false },
      { label: "Discount approval rules & products", prompt: "Find enterprise products and approval policies for high discounts", web: false },
    ],
  },
  {
    title: "Live Web Research",
    items: [
      { label: "Compare vs. Salesforce CPQ", prompt: "Research Salesforce CPQ pricing limitations online vs our CPQ", web: true },
      { label: "Enterprise B2B quoting trends", prompt: "Search online for 2026 enterprise CPQ buying trends and summarize", web: true },
    ],
  },
];

const SIM_PRESETS = [
  { id: "conservative", label: "Conservative", values: "0, 5, 10" },
  { id: "balanced", label: "Balanced", values: "0, 5, 10, 15, 20" },
  { id: "aggressive", label: "Aggressive", values: "10, 15, 20, 25, 30" },
];

const COMPETITOR_CHIPS = [
  "Salesforce CPQ",
  "HubSpot Commerce Hub",
  "Conga CPQ",
  "DealHub",
  "Oracle CPQ",
];

const ASSISTANT_PROMPTS = [
  "Find Acme Corporation and list their active quotes",
  "Search active products and price 5 units with a 10% discount",
  "Create a draft quote for Globex Industries with our top active product",
];

function renderInlineBold(text: string) {
  const parts = text.split(/(\*\*[^*]+\*\*)/g);
  return parts.map((part, i) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return (
        <strong key={i} className="font-semibold text-slate-900">
          {part.slice(2, -2)}
        </strong>
      );
    }
    return <React.Fragment key={i}>{part}</React.Fragment>;
  });
}

function FormattedAnswer({ text }: { text: string }) {
  const lines = text.split("\n");
  return (
    <div className="space-y-1.5 leading-relaxed">
      {lines.map((rawLine, idx) => {
        const line = rawLine.trim();
        if (!line) return <div key={idx} className="h-1" />;
        if (line.startsWith("- ") || line.startsWith("* ")) {
          return (
            <div key={idx} className="flex gap-2 pl-1">
              <span className="text-slate-400 select-none">•</span>
              <span>{renderInlineBold(line.slice(2))}</span>
            </div>
          );
        }
        if (/^\d+\.\s/.test(line)) {
          const match = line.match(/^(\d+\.)\s(.*)$/);
          if (match) {
            return (
              <div key={idx} className="flex gap-2 pl-1">
                <span className="font-semibold text-slate-600 select-none">{match[1]}</span>
                <span>{renderInlineBold(match[2])}</span>
              </div>
            );
          }
        }
        return <p key={idx}>{renderInlineBold(line)}</p>;
      })}
    </div>
  );
}

function CitationChips({ citations }: { citations?: Citation[] }) {
  const [expanded, setExpanded] = useState(false);
  if (!citations || citations.length === 0) return null;

  const visible = expanded ? citations : citations.slice(0, 4);
  const dbCount = citations.filter((c) => c.source === "db").length;
  const webCount = citations.filter((c) => c.source === "web").length;

  return (
    <div className="mt-3 pt-2.5 border-t border-slate-200/70 space-y-2">
      <div className="flex items-center justify-between text-[11px] text-slate-500">
        <span>
          Sources:{" "}
          {dbCount > 0 && <span className="font-medium text-slate-700">{dbCount} CRM record{dbCount > 1 ? "s" : ""}</span>}
          {dbCount > 0 && webCount > 0 && " · "}
          {webCount > 0 && <span className="font-medium text-blue-700">{webCount} web source{webCount > 1 ? "s" : ""}</span>}
        </span>
        {citations.length > 4 && (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="text-blue-600 hover:underline font-medium cursor-pointer"
          >
            {expanded ? "Show fewer" : `Show all ${citations.length}`}
          </button>
        )}
      </div>

      <div className="flex flex-wrap gap-1.5">
        {visible.map((c) =>
          c.source === "web" && c.url ? (
            <a
              key={c.id}
              href={c.url}
              target="_blank"
              rel="noopener noreferrer"
              title={c.snippet}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] bg-blue-50 text-blue-700 border border-blue-200 hover:bg-blue-100 transition-colors"
            >
              <Globe size={11} />
              <span className="font-semibold">{c.id}</span>
              <span className="truncate max-w-[180px]">{c.title}</span>
              <ExternalLink size={10} />
            </a>
          ) : (
            <Link
              key={c.id}
              href={c.href || "/copilot"}
              title={c.snippet}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] bg-white text-slate-700 border border-slate-200 hover:bg-slate-50 transition-colors"
            >
              <Database size={11} className="text-slate-500" />
              <span className="font-semibold">{c.id}</span>
              <span className="truncate max-w-[180px]">{c.title}</span>
              <ArrowUpRight size={10} className="text-slate-400" />
            </Link>
          )
        )}
      </div>
    </div>
  );
}

function parseObjectionHandler(raw: string): { objection: string; response: string } {
  const arrowSplit = raw.split(/\s*(?:->|→)\s*/);
  if (arrowSplit.length >= 2) {
    return {
      objection: arrowSplit[0].replace(/^["']|["']$/g, "").trim(),
      response: arrowSplit.slice(1).join(" -> ").trim(),
    };
  }
  return { objection: "Common Buyer Objection", response: raw };
}

export default function CopilotPage() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const canReindex =
    user?.role === "manager" || user?.role === "executive" || user?.role === "admin";

  const [activeTab, setActiveTab] = useState<CopilotTab>("ask");
  const [webMode, setWebMode] = useState<WebMode>("auto");

  // ─── Status & Reindex ───────────────────────────────────────────────────
  const { data: status, refetch: refetchStatus } = useQuery<AIStatus>({
    queryKey: ["ai-status"],
    queryFn: () => api.get<AIStatus>("/ai/status"),
    refetchInterval: 30000,
  });

  const reindex = useMutation({
    mutationFn: () => api.post<{ total_records: number; embedded: number }>("/ai/reindex"),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["ai-status"] });
      refetchStatus();
    },
  });

  // ─── Tab 1: Streaming Ask Copilot ───────────────────────────────────────
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState("");
  const [isStreaming, setIsStreaming] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);

  const sendAsk = async (rawQuestion: string, overrideWeb?: WebMode) => {
    const q = rawQuestion.trim();
    if (!q || isStreaming) return;

    const effectiveWeb = overrideWeb ?? webMode;
    const historyPayload = turns.slice(-8).map((t) => ({ role: t.role, content: t.text }));
    setTurns((prev) => [
      ...prev,
      { role: "user", text: q },
      { role: "assistant", text: "", citations: [] },
    ]);
    setInput("");
    setIsStreaming(true);

    try {
      const token = tokenStorage.get();
      const resp = await fetch(`${API_BASE}/ai/ask/stream`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ question: q, history: historyPayload, web_mode: effectiveWeb }),
      });

      if (!resp.ok || !resp.body) {
        throw new Error(`HTTP ${resp.status}`);
      }

      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let currentEvent = "message";

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";

        for (const rawLine of lines) {
          const line = rawLine.trimEnd();
          if (line.startsWith("event:")) {
            currentEvent = line.slice(6).trim();
          } else if (line.startsWith("data:")) {
            const rawData = line.slice(5).trim();
            if (!rawData) continue;
            try {
              const payload = JSON.parse(rawData);
              if (currentEvent === "meta") {
                setTurns((prev) => {
                  const next = [...prev];
                  const last = { ...next[next.length - 1] };
                  last.source = payload.source;
                  last.webUsed = Boolean(payload.web_used);
                  last.citations = payload.citations || [];
                  next[next.length - 1] = last;
                  return next;
                });
              } else if (currentEvent === "delta") {
                setTurns((prev) => {
                  const next = [...prev];
                  const last = { ...next[next.length - 1] };
                  last.text = (last.text || "") + (payload.text || "");
                  next[next.length - 1] = last;
                  return next;
                });
              } else if (currentEvent === "done") {
                setTurns((prev) => {
                  const next = [...prev];
                  const last = { ...next[next.length - 1] };
                  if (payload.source) last.source = payload.source;
                  if (payload.latency_ms) last.latencyMs = payload.latency_ms;
                  next[next.length - 1] = last;
                  return next;
                });
              }
            } catch {
              // ignore malformed SSE chunk
            }
          }
        }
        endRef.current?.scrollIntoView({ behavior: "smooth" });
      }
    } catch (err) {
      setTurns((prev) => {
        const next = [...prev];
        next[next.length - 1] = {
          role: "assistant",
          text: errorMessage(err, "The copilot could not answer."),
          source: "rules",
        };
        return next;
      });
    } finally {
      setIsStreaming(false);
    }
  };

  // ─── Tab 2: Interactive Discount Simulator ──────────────────────────────
  const { data: quotesList = [] } = useQuery<QuoteSummaryItem[]>({
    queryKey: ["copilot-quotes"],
    queryFn: () => api.get("/quotes/?limit=50"),
    enabled: activeTab === "simulator",
  });
  const [quoteSearch, setQuoteSearch] = useState("");
  const [simQuoteId, setSimQuoteId] = useState<string>("");
  const [simDiscounts, setSimDiscounts] = useState<string>("0, 5, 10, 15, 20");
  const [sliderDiscount, setSliderDiscount] = useState<number>(12);

  const filteredQuotes = useMemo(() => {
    const q = quoteSearch.trim().toLowerCase();
    if (!q) return quotesList;
    return quotesList.filter((item) => {
      const cust = item.customer?.display_name || item.customer?.legal_name || "";
      return (
        item.quote_number.toLowerCase().includes(q) ||
        (item.title || "").toLowerCase().includes(q) ||
        cust.toLowerCase().includes(q)
      );
    });
  }, [quotesList, quoteSearch]);

  const activeSimQuote = useMemo(() => {
    if (simQuoteId) {
      return quotesList.find((q) => String(q.id) === simQuoteId) || filteredQuotes[0];
    }
    return filteredQuotes[0];
  }, [quotesList, filteredQuotes, simQuoteId]);

  const simulate = useMutation({
    mutationFn: ({ quoteId, discountsStr }: { quoteId: number; discountsStr: string }) => {
      const parsed = discountsStr
        .split(",")
        .map((s) => Number(s.trim()))
        .filter((n) => !Number.isNaN(n) && n >= 0 && n <= 95);
      return api.post<DealSimulationResponse>("/ai/simulate-deal", {
        quote_id: quoteId,
        discount_candidates: parsed.length > 0 ? parsed : undefined,
      });
    },
  });

  // Auto-run simulation when opening simulator tab with a quote
  useEffect(() => {
    if (activeTab === "simulator" && activeSimQuote && !simulate.data && !simulate.isPending) {
      simulate.mutate({ quoteId: activeSimQuote.id, discountsStr: simDiscounts });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, activeSimQuote?.id]);

  const runPreset = (values: string) => {
    setSimDiscounts(values);
    if (activeSimQuote) {
      simulate.mutate({ quoteId: activeSimQuote.id, discountsStr: values });
    }
  };

  const addSliderValueAndRun = () => {
    const existing = simDiscounts
      .split(",")
      .map((s) => Number(s.trim()))
      .filter((n) => !Number.isNaN(n));
    const merged = Array.from(new Set([...existing, sliderDiscount])).sort((a, b) => a - b);
    const nextStr = merged.join(", ");
    setSimDiscounts(nextStr);
    if (activeSimQuote) {
      simulate.mutate({ quoteId: activeSimQuote.id, discountsStr: nextStr });
    }
  };

  // ─── Tab 3: Live Battlecard ─────────────────────────────────────────────
  const { data: customersResp } = useQuery<{
    items: { id: number; legal_name: string; display_name?: string | null; industry?: string | null }[];
  }>({
    queryKey: ["copilot-customers"],
    queryFn: () => api.get("/customers/?page=1&page_size=50"),
    enabled: activeTab === "battlecard",
  });
  const [competitor, setCompetitor] = useState("Salesforce CPQ");
  const [battleCustId, setBattleCustId] = useState<string>("");
  const [includeWebInBattlecard, setIncludeWebInBattlecard] = useState(true);
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);

  const battlecard = useMutation({
    mutationFn: (compOverride?: string) =>
      api.post<BattlecardResponse>("/ai/battlecard", {
        competitor: compOverride ?? competitor,
        customer_id: battleCustId ? Number(battleCustId) : undefined,
        allow_web: includeWebInBattlecard,
      }),
  });

  const copyText = async (text: string, idx: number) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedIdx(idx);
      setTimeout(() => setCopiedIdx(null), 1800);
    } catch {
      // clipboard unsupported
    }
  };

  // ─── Tab 4: Quote Assistant ─────────────────────────────────────────────
  const [assistantTurns, setAssistantTurns] = useState<AssistantTurn[]>([]);
  const [assistantInput, setAssistantInput] = useState("");
  const assistantEndRef = useRef<HTMLDivElement>(null);

  const assistantMut = useMutation({
    mutationFn: (message: string) =>
      api.post<{
        reply: string;
        trace: { tool: string; ok: boolean; error_code?: string | null; duration_ms: number }[];
        quote_id?: number | null;
        model_version: string;
      }>("/ai/quote-assistant", {
        message,
        history: assistantTurns.slice(-8).map((t) => ({ role: t.role, content: t.text })),
      }),
    onSuccess: (res) => {
      setAssistantTurns((prev) => [
        ...prev,
        {
          role: "assistant",
          text: res.reply,
          trace: res.trace,
          quoteId: res.quote_id,
          modelVersion: res.model_version,
        },
      ]);
      setTimeout(() => assistantEndRef.current?.scrollIntoView({ behavior: "smooth" }), 50);
    },
    onError: (err) => {
      setAssistantTurns((prev) => [
        ...prev,
        { role: "assistant", text: errorMessage(err, "Quote assistant unavailable.") },
      ]);
    },
  });

  const sendAssistant = (msg: string) => {
    if (!msg.trim() || assistantMut.isPending) return;
    setAssistantTurns((prev) => [...prev, { role: "user", text: msg.trim() }]);
    setAssistantInput("");
    assistantMut.mutate(msg.trim());
  };

  const modeCards: { id: CopilotTab; title: string; subtitle: string; icon: React.ReactNode }[] = [
    {
      id: "ask",
      title: "Ask Copilot",
      subtitle: "Chat with CRM records & live web",
      icon: <Sparkles size={16} />,
    },
    {
      id: "simulator",
      title: "Discount Simulator",
      subtitle: "Test discounts vs. margin & approvals",
      icon: <Calculator size={16} />,
    },
    {
      id: "battlecard",
      title: "Live Battlecard",
      subtitle: "Competitor & objection playbook",
      icon: <Swords size={16} />,
    },
    {
      id: "assistant",
      title: "Quote Assistant",
      subtitle: "Build draft quotes in plain English",
      icon: <Wand2 size={16} />,
    },
  ];

  const recommendedScenario = simulate.data?.scenarios.find((s) => s.is_recommended);

  return (
    <div className="space-y-6">
      <PageHeader
        title="AI Copilot"
        description="Ask pipeline questions, simulate discount trade-offs, research competitors online, and draft quotes."
        actions={
          <div className="flex items-center gap-2.5 flex-wrap">
            <div
              title={
                status
                  ? `Model: ${status.model} · ${status.indexed_documents.toLocaleString()} indexed records · Embedder: ${status.embedding_model}`
                  : "Checking local AI status"
              }
              className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-white border border-slate-200 text-xs text-slate-700"
            >
              <span
                className={`w-2 h-2 rounded-full ${
                  status?.local_ollama_ready ? "bg-emerald-500" : "bg-amber-500"
                }`}
              />
              <span className="font-medium">
                {status?.local_ollama_ready
                  ? `Local AI · ${status.model}`
                  : status?.provider === "gemini"
                    ? `Gemini · ${status.model}`
                    : "Offline Rules Mode"}
              </span>
              {status && (
                <span className="text-slate-400">
                  · {status.indexed_documents.toLocaleString()} docs
                </span>
              )}
            </div>

            {canReindex && (
              <Button
                variant="secondary"
                size="sm"
                icon={<RefreshCw size={13} className={reindex.isPending ? "animate-spin" : ""} />}
                onClick={() => reindex.mutate()}
                disabled={reindex.isPending}
              >
                {reindex.isPending ? "Syncing…" : "Sync Index"}
              </Button>
            )}
          </div>
        }
      />

      {reindex.isSuccess && (
        <div className="px-3.5 py-2 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800">
          Search index updated: {reindex.data.total_records.toLocaleString()} CPQ records synced.
        </div>
      )}

      {/* ─── 4 Clear Feature Cards ──────────────────────────────────────── */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {modeCards.map((card) => {
          const active = activeTab === card.id;
          return (
            <button
              key={card.id}
              type="button"
              onClick={() => setActiveTab(card.id)}
              className={`text-left p-3.5 rounded-xl border transition-all cursor-pointer flex items-start gap-3 ${
                active
                  ? "bg-primary text-white border-primary shadow-sm"
                  : "bg-white text-slate-800 border-slate-200/90 hover:border-slate-300 hover:bg-slate-50/70"
              }`}
            >
              <div
                className={`p-2 rounded-lg shrink-0 ${
                  active ? "bg-white/15 text-white" : "bg-slate-100 text-slate-600"
                }`}
              >
                {card.icon}
              </div>
              <div>
                <div className="text-sm font-semibold leading-tight">{card.title}</div>
                <div
                  className={`text-xs mt-1 ${
                    active ? "text-slate-200" : "text-slate-500"
                  }`}
                >
                  {card.subtitle}
                </div>
              </div>
            </button>
          );
        })}
      </div>

      {/* ─── FEATURE 1: ASK COPILOT (STREAMING + CATEGORIZED + WEB TOGGLE) ─ */}
      {activeTab === "ask" && (
        <Card>
          <CardContent className="p-0">
            {/* Chat body */}
            <div className="min-h-[360px] max-h-[540px] overflow-y-auto p-5 space-y-4">
              {turns.length === 0 ? (
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <div>
                      <h3 className="text-sm font-semibold text-slate-900">
                        What would you like to know?
                      </h3>
                      <p className="text-xs text-slate-500">
                        Click a starter below or ask anything about your pipeline, catalog, or competitors.
                      </p>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                    {STARTER_GROUPS.map((group) => (
                      <div
                        key={group.title}
                        className="p-3.5 rounded-xl bg-canvas-soft border border-hairline space-y-2.5"
                      >
                        <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                          {group.title}
                        </div>
                        <div className="space-y-2">
                          {group.items.map((item) => (
                            <button
                              key={item.label}
                              type="button"
                              onClick={() => sendAsk(item.prompt, item.web ? "on" : undefined)}
                              className="w-full text-left px-3 py-2 rounded-lg bg-white border border-slate-200 hover:border-slate-400 text-xs font-medium text-slate-800 transition-colors cursor-pointer flex items-center justify-between gap-2"
                            >
                              <span>{item.label}</span>
                              {item.web && <Globe size={12} className="text-blue-600 shrink-0" />}
                            </button>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                turns.map((t, i) => (
                  <div key={i} className={t.role === "user" ? "flex justify-end" : "flex justify-start"}>
                    <div
                      className={`max-w-[85%] px-4 py-3 rounded-xl text-sm ${
                        t.role === "user"
                          ? "bg-primary text-white whitespace-pre-wrap"
                          : "bg-canvas-tint text-ink"
                      }`}
                    >
                      {t.role === "user" ? (
                        t.text
                      ) : t.text ? (
                        <FormattedAnswer text={t.text} />
                      ) : isStreaming && i === turns.length - 1 ? (
                        <span className="text-slate-500 italic">Searching records &amp; generating answer…</span>
                      ) : null}

                      {t.role === "assistant" && (t.source || t.webUsed || t.latencyMs) && (
                        <div className="mt-2.5 flex items-center gap-2 flex-wrap">
                          {t.source && <SourceTag source={t.source} />}
                          {t.webUsed && (
                            <span className="inline-flex items-center gap-1 text-[10px] font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded px-1.5 py-0.5">
                              <Globe size={10} /> Web Grounded
                            </span>
                          )}
                          {t.latencyMs && (
                            <span className="text-[10px] text-slate-400">
                              {(t.latencyMs / 1000).toFixed(2)}s
                            </span>
                          )}
                        </div>
                      )}
                      {t.role === "assistant" && <CitationChips citations={t.citations} />}
                    </div>
                  </div>
                ))
              )}
              <div ref={endRef} />
            </div>

            {/* Composer + inline Web toggle */}
            <form
              className="border-t border-hairline p-3.5 bg-canvas-soft/60 space-y-2.5"
              onSubmit={(e) => {
                e.preventDefault();
                sendAsk(input);
              }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2">
                  <span className="text-slate-500 font-medium flex items-center gap-1">
                    <Globe size={12} /> Online Search:
                  </span>
                  <div className="inline-flex rounded-md border border-slate-200 bg-white p-0.5">
                    {(
                      [
                        { id: "auto", label: "Auto" },
                        { id: "on", label: "Always On" },
                        { id: "off", label: "Offline Only" },
                      ] as const
                    ).map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => setWebMode(m.id)}
                        className={`px-2 py-0.5 rounded text-[11px] font-medium cursor-pointer transition-colors ${
                          webMode === m.id
                            ? "bg-slate-900 text-white"
                            : "text-slate-600 hover:text-slate-900"
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                </div>

                {turns.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setTurns([])}
                    disabled={isStreaming}
                    className="inline-flex items-center gap-1 text-slate-500 hover:text-slate-900 cursor-pointer"
                  >
                    <RotateCcw size={12} /> Clear chat
                  </button>
                )}
              </div>

              <div className="flex gap-2">
                <input
                  className="flex-1 px-3.5 py-2.5 bg-white border border-field-border rounded-lg text-sm focus:outline-none focus:border-ink"
                  placeholder="Ask about pipeline, quotes, products, or research a competitor online…"
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                />
                <Button
                  type="submit"
                  variant="primary"
                  icon={<Send size={14} />}
                  disabled={!input.trim() || isStreaming}
                >
                  {isStreaming ? "Thinking…" : "Ask"}
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      )}

      {/* ─── FEATURE 2: INTERACTIVE DISCOUNT SIMULATOR ──────────────────── */}
      {activeTab === "simulator" && (
        <div className="flex flex-col lg:flex-row gap-6 items-start">
          {/* Left control panel */}
          <Card className="w-full lg:w-[340px] shrink-0">
            <CardHeader>
              <div>
                <CardTitle className="text-sm flex items-center gap-2">
                  <Calculator size={15} className="text-slate-600" />
                  Configure Simulation
                </CardTitle>
                <CardDescription>
                  Pick a quote and test how discounts impact price, margin, approvals, and win rate.
                </CardDescription>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-slate-600">Find Quote</label>
                <div className="flex items-center gap-2 px-3 py-1.5 bg-white border border-field-border rounded-md focus-within:border-ink">
                  <Search size={13} className="text-slate-400 shrink-0" />
                  <input
                    value={quoteSearch}
                    onChange={(e) => setQuoteSearch(e.target.value)}
                    placeholder="Filter by quote # or customer…"
                    className="w-full bg-transparent text-xs focus:outline-none border-0 p-0"
                  />
                </div>
                <select
                  value={activeSimQuote ? String(activeSimQuote.id) : ""}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setSimQuoteId(nextId);
                    simulate.mutate({ quoteId: Number(nextId), discountsStr: simDiscounts });
                  }}
                  className="w-full px-3 py-2 bg-white border border-slate-200 rounded-lg text-xs"
                >
                  {filteredQuotes.map((q) => {
                    const cust = q.customer?.display_name || q.customer?.legal_name || "";
                    return (
                      <option key={q.id} value={q.id}>
                        {q.quote_number} · {cust ? `${cust} · ` : ""}${Number(q.total_amount).toLocaleString()} ({q.status})
                      </option>
                    );
                  })}
                </select>
              </div>

              <div className="space-y-2 pt-2 border-t border-slate-100">
                <div className="text-xs font-semibold text-slate-600">Quick Presets</div>
                <div className="flex flex-wrap gap-1.5">
                  {SIM_PRESETS.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => runPreset(p.values)}
                      className={`px-2.5 py-1 rounded-md text-xs font-medium border cursor-pointer transition-colors ${
                        simDiscounts === p.values
                          ? "bg-slate-900 text-white border-slate-900"
                          : "bg-white text-slate-700 border-slate-200 hover:bg-slate-50"
                      }`}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-2 pt-2 border-t border-slate-100">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-slate-600">Test Custom Discount</span>
                  <span className="font-bold text-slate-900">{sliderDiscount}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={40}
                  step={1}
                  value={sliderDiscount}
                  onChange={(e) => setSliderDiscount(Number(e.target.value))}
                  className="w-full accent-slate-900 cursor-pointer"
                />
                <Button
                  variant="secondary"
                  size="sm"
                  className="w-full"
                  onClick={addSliderValueAndRun}
                  disabled={!activeSimQuote || simulate.isPending}
                >
                  Add {sliderDiscount}% &amp; Compare
                </Button>
              </div>

              <div className="space-y-1.5 pt-2 border-t border-slate-100">
                <label className="text-xs font-semibold text-slate-600">Active Scenarios (%)</label>
                <div className="flex gap-2">
                  <input
                    value={simDiscounts}
                    onChange={(e) => setSimDiscounts(e.target.value)}
                    className="flex-1 px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-xs"
                  />
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() =>
                      activeSimQuote &&
                      simulate.mutate({ quoteId: activeSimQuote.id, discountsStr: simDiscounts })
                    }
                    isLoading={simulate.isPending}
                    disabled={!activeSimQuote}
                  >
                    Run
                  </Button>
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Right visual comparison */}
          <div className="flex-1 min-w-0 w-full space-y-4">
            {simulate.error && (
              <Card>
                <CardContent className="py-6 text-sm text-rose-600">
                  {errorMessage(simulate.error, "Could not simulate scenarios for this quote.")}
                </CardContent>
              </Card>
            )}

            {simulate.isPending && !simulate.data && (
              <Card>
                <CardContent className="py-12 text-center text-sm text-slate-500">
                  Running pricing &amp; approval simulations…
                </CardContent>
              </Card>
            )}

            {simulate.data && (
              <>
                {/* Sweet Spot Banner */}
                {recommendedScenario && (
                  <Card className="border-emerald-200 bg-emerald-50/40">
                    <CardContent className="p-5 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <TrendingUp size={16} className="text-emerald-700" />
                          <span className="text-xs font-bold uppercase tracking-wider text-emerald-800">
                            Recommended Sweet Spot · {simulate.data.quote_number}
                          </span>
                          <SourceTag source={simulate.data.source} />
                        </div>
                        <Link href={`/quotes?quoteId=${simulate.data.quote_id}`}>
                          <Button variant="primary" size="sm" icon={<ArrowUpRight size={13} />} iconPosition="right">
                            Open Quote
                          </Button>
                        </Link>
                      </div>

                      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                        <div className="p-2.5 rounded-lg bg-white border border-emerald-100">
                          <div className="text-[11px] text-slate-500">Target Discount</div>
                          <div className="text-lg font-bold text-slate-900">
                            {recommendedScenario.discount_percent.toFixed(1)}%
                          </div>
                        </div>
                        <div className="p-2.5 rounded-lg bg-white border border-emerald-100">
                          <div className="text-[11px] text-slate-500">Quote Total</div>
                          <div className="text-lg font-bold text-slate-900">
                            ${recommendedScenario.total_amount.toLocaleString("en-US", { minimumFractionDigits: 2 })}
                          </div>
                        </div>
                        <div className="p-2.5 rounded-lg bg-white border border-emerald-100">
                          <div className="text-[11px] text-slate-500">Approval Path</div>
                          <div className="text-xs font-semibold text-slate-900 mt-1">
                            {recommendedScenario.auto_approved
                              ? "Auto-Approved"
                              : `Needs ${recommendedScenario.required_roles.join(", ")}`}
                          </div>
                        </div>
                        <div className="p-2.5 rounded-lg bg-white border border-emerald-100">
                          <div className="text-[11px] text-slate-500">Win / Margin</div>
                          <div className="text-xs font-semibold text-slate-900 mt-1">
                            {recommendedScenario.predicted_win_probability != null
                              ? `${recommendedScenario.predicted_win_probability.toFixed(0)}% win`
                              : "No history"}
                            {recommendedScenario.margin_percentage != null
                              ? ` · ${recommendedScenario.margin_percentage.toFixed(1)}% margin`
                              : ""}
                          </div>
                        </div>
                      </div>

                      <p className="text-xs text-slate-700 leading-relaxed">{simulate.data.summary}</p>
                    </CardContent>
                  </Card>
                )}

                <DataTable>
                  <TableHead>
                    <TableRow>
                      <TableHeader>Scenario</TableHeader>
                      <TableHeader className="text-right">Discount</TableHeader>
                      <TableHeader className="text-right">Total</TableHeader>
                      <TableHeader className="text-right">Margin</TableHeader>
                      <TableHeader>Approval Routing</TableHeader>
                      <TableHeader className="text-right">Win Prob</TableHeader>
                      <TableHeader className="text-right">Expected Value</TableHeader>
                    </TableRow>
                  </TableHead>
                  <tbody>
                    {simulate.data.scenarios.map((sc) => (
                      <TableRow key={sc.discount_percent} className={sc.is_recommended ? "bg-emerald-50/40" : ""}>
                        <TableCell className="font-semibold text-slate-900">
                          {sc.label}
                          {sc.is_recommended && (
                            <span className="ml-2 text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800">
                              Best
                            </span>
                          )}
                        </TableCell>
                        <TableCell className="text-right">{sc.discount_percent.toFixed(1)}%</TableCell>
                        <TableCell className="text-right font-semibold">
                          ${sc.total_amount.toLocaleString("en-US", { minimumFractionDigits: 2 })}
                        </TableCell>
                        <TableCell className="text-right">
                          {sc.margin_percentage != null ? `${sc.margin_percentage.toFixed(1)}%` : "Masked"}
                        </TableCell>
                        <TableCell>
                          {sc.auto_approved ? (
                            <StatusBadge status="APPROVED" />
                          ) : (
                            <span className="inline-flex items-center gap-1 text-xs text-amber-700 font-medium">
                              <Shield size={12} /> {sc.required_roles.join(", ")}
                            </span>
                          )}
                        </TableCell>
                        <TableCell className="text-right">
                          {sc.predicted_win_probability != null ? `${sc.predicted_win_probability.toFixed(1)}%` : "—"}
                        </TableCell>
                        <TableCell className="text-right font-medium text-slate-700">
                          {sc.expected_revenue != null
                            ? `$${sc.expected_revenue.toLocaleString("en-US", { minimumFractionDigits: 2 })}`
                            : "—"}
                        </TableCell>
                      </TableRow>
                    ))}
                  </tbody>
                </DataTable>
              </>
            )}
          </div>
        </div>
      )}

      {/* ─── FEATURE 3: INTERACTIVE LIVE BATTLECARD ─────────────────────── */}
      {activeTab === "battlecard" && (
        <div className="space-y-4">
          <Card>
            <CardHeader>
              <div>
                <CardTitle className="text-sm flex items-center gap-2">
                  <Swords size={15} className="text-slate-600" />
                  Competitive Battlecard Builder
                </CardTitle>
                <CardDescription>
                  Pick a competitor or type any vendor to combine your internal CRM history with live online intelligence.
                </CardDescription>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              {/* Quick-pick competitor chips */}
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs text-slate-500 mr-1">Quick pick:</span>
                {COMPETITOR_CHIPS.map((comp) => (
                  <button
                    key={comp}
                    type="button"
                    onClick={() => {
                      setCompetitor(comp);
                      battlecard.mutate(comp);
                    }}
                    className={`px-2.5 py-1 rounded-full text-xs font-medium border cursor-pointer transition-colors ${
                      competitor === comp
                        ? "bg-slate-900 text-white border-slate-900"
                        : "bg-white text-slate-700 border-slate-200 hover:bg-slate-50"
                    }`}
                  >
                    {comp}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-4 gap-3 items-end">
                <div>
                  <label className="text-xs font-semibold text-slate-600 block mb-1">Competitor</label>
                  <input
                    value={competitor}
                    onChange={(e) => setCompetitor(e.target.value)}
                    placeholder="Enter competitor name…"
                    className="w-full px-3 py-2 bg-white border border-slate-200 rounded-lg text-sm"
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold text-slate-600 block mb-1">Target Customer (Optional)</label>
                  <select
                    value={battleCustId}
                    onChange={(e) => setBattleCustId(e.target.value)}
                    className="w-full px-3 py-2 bg-white border border-slate-200 rounded-lg text-sm"
                  >
                    <option value="">General Prospect</option>
                    {(customersResp?.items ?? []).map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.display_name || c.legal_name}
                        {c.industry ? ` (${c.industry})` : ""}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex items-center gap-2 pb-2">
                  <input
                    id="battle-web"
                    type="checkbox"
                    checked={includeWebInBattlecard}
                    onChange={(e) => setIncludeWebInBattlecard(e.target.checked)}
                    className="rounded border-slate-300 cursor-pointer"
                  />
                  <label htmlFor="battle-web" className="text-xs text-slate-700 font-medium cursor-pointer">
                    Include Live Web Intel
                  </label>
                </div>
                <div>
                  <Button
                    variant="primary"
                    className="w-full"
                    onClick={() => battlecard.mutate(undefined)}
                    isLoading={battlecard.isPending}
                    disabled={!competitor.trim()}
                  >
                    Generate Battlecard
                  </Button>
                </div>
              </div>
            </CardContent>
          </Card>

          {battlecard.error && (
            <Card>
              <CardContent className="py-5 text-sm text-rose-600">
                {errorMessage(battlecard.error, "Battlecard generation failed.")}
              </CardContent>
            </Card>
          )}

          {battlecard.data && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              {/* Left: Strategy + Signals + Catalog */}
              <Card className="lg:col-span-5">
                <CardHeader>
                  <div className="flex items-center justify-between gap-2">
                    <CardTitle className="text-sm">
                      vs {battlecard.data.competitor}
                      {battlecard.data.customer_name ? ` · ${battlecard.data.customer_name}` : ""}
                    </CardTitle>
                    <SourceTag source={battlecard.data.source} />
                  </div>
                </CardHeader>
                <CardContent className="space-y-4 text-sm">
                  <div className="p-3.5 rounded-lg bg-canvas-soft border border-hairline text-slate-800 leading-relaxed">
                    {battlecard.data.positioning_summary}
                  </div>

                  {battlecard.data.internal_signals.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                        Account &amp; Web Signals
                      </div>
                      <ul className="list-disc pl-4 text-xs text-slate-600 space-y-1">
                        {battlecard.data.internal_signals.map((s, i) => (
                          <li key={i}>{s}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {battlecard.data.recommended_products.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                        Catalog Matches to Lead With
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {battlecard.data.recommended_products.map((prod) => (
                          <span
                            key={prod}
                            className="px-2 py-1 rounded-md bg-slate-100 text-slate-700 text-xs font-medium"
                          >
                            {prod}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  <CitationChips citations={battlecard.data.citations} />
                </CardContent>
              </Card>

              {/* Right: Interactive Objection Cards with Copy */}
              <Card className="lg:col-span-7">
                <CardHeader>
                  <div>
                    <CardTitle className="text-sm">Objection Handling Playbook</CardTitle>
                    <CardDescription>Click Copy on any counter-argument to paste directly into an email or call notes.</CardDescription>
                  </div>
                </CardHeader>
                <CardContent className="space-y-3">
                  {battlecard.data.objection_handlers.map((raw, i) => {
                    const { objection, response } = parseObjectionHandler(raw);
                    const isCopied = copiedIdx === i;
                    return (
                      <div key={i} className="p-3.5 rounded-xl border border-slate-200 bg-white space-y-2">
                        <div className="flex items-start justify-between gap-2">
                          <div className="text-xs font-semibold text-rose-700">
                            &ldquo;{objection}&rdquo;
                          </div>
                          <button
                            type="button"
                            onClick={() => copyText(response, i)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 text-[11px] font-medium text-slate-600 hover:bg-slate-50 shrink-0 cursor-pointer"
                          >
                            {isCopied ? <Check size={11} className="text-emerald-600" /> : <Copy size={11} />}
                            <span>{isCopied ? "Copied" : "Copy"}</span>
                          </button>
                        </div>
                        <p className="text-xs text-slate-700 leading-relaxed">{response}</p>
                      </div>
                    );
                  })}
                </CardContent>
              </Card>
            </div>
          )}
        </div>
      )}

      {/* ─── FEATURE 4: CONVERSATIONAL QUOTE ASSISTANT ───────────────────── */}
      {activeTab === "assistant" && (
        <Card>
          <CardHeader>
            <div>
              <CardTitle className="text-sm flex items-center gap-2">
                <Wand2 size={15} className="text-slate-600" />
                Conversational Quote Assistant
              </CardTitle>
              <CardDescription>
                Describe what you need in plain English — the assistant looks up customers &amp; products, calculates real backend prices, and builds draft quotes.
              </CardDescription>
            </div>
          </CardHeader>
          <CardContent className="p-0">
            <div className="min-h-[320px] max-h-[500px] overflow-y-auto p-5 space-y-4">
              {assistantTurns.length === 0 ? (
                <div className="space-y-3">
                  <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                    Try a guided task
                  </p>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                    {ASSISTANT_PROMPTS.map((p) => (
                      <button
                        key={p}
                        type="button"
                        onClick={() => sendAssistant(p)}
                        className="text-left p-3 rounded-xl border border-slate-200 bg-canvas-soft hover:bg-white hover:border-slate-400 text-xs font-medium text-slate-800 transition-colors cursor-pointer"
                      >
                        {p}
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                assistantTurns.map((t, i) => (
                  <div key={i} className={t.role === "user" ? "flex justify-end" : "flex justify-start"}>
                    <div
                      className={`max-w-[85%] px-4 py-3 rounded-xl text-sm ${
                        t.role === "user" ? "bg-primary text-white" : "bg-canvas-tint text-ink"
                      }`}
                    >
                      {t.role === "user" ? t.text : <FormattedAnswer text={t.text} />}

                      {t.quoteId && (
                        <div className="mt-3 p-2.5 rounded-lg bg-white border border-emerald-200 flex items-center justify-between gap-3">
                          <span className="text-xs font-semibold text-emerald-800">
                            Draft Quote #{t.quoteId} ready
                          </span>
                          <Link href={`/quotes?quoteId=${t.quoteId}`}>
                            <Button variant="primary" size="sm" icon={<ArrowUpRight size={12} />} iconPosition="right">
                              Open in Quote Builder
                            </Button>
                          </Link>
                        </div>
                      )}

                      {t.trace && t.trace.length > 0 && (
                        <div className="mt-2.5 pt-2 border-t border-slate-200/70 flex flex-wrap gap-1.5">
                          {t.trace.map((tr, idx) => (
                            <span
                              key={idx}
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] border ${
                                tr.ok
                                  ? "bg-white text-slate-600 border-slate-200"
                                  : "bg-rose-50 text-rose-700 border-rose-200"
                              }`}
                            >
                              <Wrench size={10} />
                              <span>{tr.tool.replace(/_/g, " ")}</span>
                              <span className="text-slate-400">
                                {tr.ok ? `${tr.duration_ms}ms` : tr.error_code}
                              </span>
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                ))
              )}
              {assistantMut.isPending && (
                <p className="text-xs text-slate-500 italic">Running CPQ tools…</p>
              )}
              <div ref={assistantEndRef} />
            </div>

            <form
              className="border-t border-hairline p-3.5 bg-canvas-soft/60 flex items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                sendAssistant(assistantInput);
              }}
            >
              {assistantTurns.length > 0 && (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  icon={<RotateCcw size={12} />}
                  onClick={() => setAssistantTurns([])}
                  disabled={assistantMut.isPending}
                >
                  Reset
                </Button>
              )}
              <input
                className="flex-1 px-3.5 py-2.5 bg-white border border-field-border rounded-lg text-sm focus:outline-none focus:border-ink"
                placeholder="Tell the assistant what to price or quote…"
                value={assistantInput}
                onChange={(e) => setAssistantInput(e.target.value)}
              />
              <Button
                type="submit"
                variant="primary"
                icon={<Send size={14} />}
                disabled={!assistantInput.trim() || assistantMut.isPending}
              >
                {assistantMut.isPending ? "Running…" : "Send"}
              </Button>
            </form>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
