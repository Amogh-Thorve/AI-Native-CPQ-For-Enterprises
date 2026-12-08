"use client";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import {
  AlertCircle,
  ArrowUpRight,
  BarChart3,
  Building2,
  Download,
  Globe2,
  RefreshCw,
  ShieldAlert,
  TrendingUp,
  UserCheck,
  Users,
} from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { useAuth } from "@/hooks/useAuth";
import type {
  CustomerAnalyticsResponse,
  TopCustomerAnalyticsItem,
} from "@/types/customer";
import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  DataTable,
  FilterSelect,
  MetricCard,
  PageHeader,
  StatusBadge,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui";

type TrendMetric = "won_revenue" | "new_customers" | "quotes_created";
type SortField = "won_revenue" | "open_pipeline" | "orders_value" | "quote_count";

const usd = (n: number) =>
  `$${n.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;

const compactUsd = (n: number) => {
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `$${(n / 1_000).toFixed(1)}K`;
  return `$${n.toFixed(0)}`;
};

function monthDelta(
  cur: number,
  prev: number
): { value: string; isPositive: boolean } | undefined {
  if (prev <= 0) return undefined;
  const pct = ((cur - prev) / prev) * 100;
  return {
    value: `${pct >= 0 ? "+" : ""}${pct.toFixed(1)}% MoM`,
    isPositive: pct >= 0,
  };
}

export default function CustomerAnalyticsPage() {
  const router = useRouter();
  const { user, isLoading: authLoading } = useAuth();

  const canViewAnalytics =
    user?.role === "manager" ||
    user?.role === "executive" ||
    user?.role === "admin";

  // Interactive filter state
  const [daysFilter, setDaysFilter] = useState<string>("");
  const [statusFilter, setStatusFilter] = useState<string>("");
  const [typeFilter, setTypeFilter] = useState<string>("");
  const [industryFilter, setIndustryFilter] = useState<string>("");

  // Interactive chart & table controls
  const [trendMetric, setTrendMetric] = useState<TrendMetric>("won_revenue");
  const [sortField, setSortField] = useState<SortField>("won_revenue");
  const [isExporting, setIsExporting] = useState(false);

  const queryParams = useMemo(() => {
    const params = new URLSearchParams();
    if (daysFilter) params.append("days", daysFilter);
    if (statusFilter) params.append("status", statusFilter);
    if (typeFilter) params.append("customer_type", typeFilter);
    if (industryFilter) params.append("industry", industryFilter);
    return params.toString();
  }, [daysFilter, statusFilter, typeFilter, industryFilter]);

  const {
    data,
    isLoading,
    isFetching,
    error,
    refetch,
  } = useQuery<CustomerAnalyticsResponse>({
    queryKey: ["customer-analytics", queryParams],
    queryFn: () =>
      api.get<CustomerAnalyticsResponse>(
        `/customers/analytics${queryParams ? `?${queryParams}` : ""}`
      ),
    enabled: !authLoading && canViewAnalytics,
  });

  const sortedTopCustomers = useMemo(() => {
    if (!data?.top_customers) return [];
    return [...data.top_customers].sort(
      (a: TopCustomerAnalyticsItem, b: TopCustomerAnalyticsItem) =>
        b[sortField] - a[sortField]
    );
  }, [data?.top_customers, sortField]);

  const hasActiveFilters = Boolean(
    daysFilter || statusFilter || typeFilter || industryFilter
  );

  const clearFilters = () => {
    setDaysFilter("");
    setStatusFilter("");
    setTypeFilter("");
    setIndustryFilter("");
  };

  const handleExportCsv = async () => {
    try {
      setIsExporting(true);
      const blob = await api.download(
        `/customers/analytics/export${queryParams ? `?${queryParams}` : ""}`
      );
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "customer-analytics.csv";
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      alert(errorMessage(err, "Failed to export analytics CSV."));
    } finally {
      setIsExporting(false);
    }
  };

  if (!authLoading && user && !canViewAnalytics) {
    return (
      <div className="space-y-6">
        <PageHeader
          title="Customer Analytics"
          description="Portfolio performance, conversion, and account insights"
          backHref="/customers"
          backLabel="Back to Customers"
        />
        <Card>
          <CardContent className="py-12 flex flex-col items-center text-center space-y-3">
            <div className="p-3 rounded-full bg-amber-50 text-amber-600 border border-amber-200">
              <ShieldAlert size={22} />
            </div>
            <h2 className="text-base font-semibold text-slate-900">
              Manager or Executive Access Required
            </h2>
            <p className="text-sm text-slate-500 max-w-md">
              Your current role does not include the{" "}
              <code className="text-xs bg-slate-100 px-1.5 py-0.5 rounded">
                customer.analytics
              </code>{" "}
              permission. Contact an administrator if you need access.
            </p>
            <Link href="/customers">
              <Button variant="secondary" size="sm">
                Return to Customers
              </Button>
            </Link>
          </CardContent>
        </Card>
      </div>
    );
  }

  const maxTrendVal = Math.max(
    1,
    ...(data?.monthly ?? []).map((m) => m[trendMetric])
  );
  const maxIndustryVal = Math.max(
    1,
    ...(data?.by_industry ?? []).map(
      (i) => i.won_revenue + i.open_pipeline || i.customer_count
    )
  );
  const maxCountryVal = Math.max(
    1,
    ...(data?.by_country ?? []).map((c) => c.customer_count)
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title="Customer Analytics"
        description="Live portfolio health, quote pipeline, won revenue, and account engagement."
        backHref="/customers"
        backLabel="Back to Customers"
        badge={
          data ? (
            <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-slate-100 text-slate-700 border border-slate-200">
              {data.total_customers.toLocaleString()} accounts in scope
            </span>
          ) : null
        }
        actions={
          <>
            <Button
              variant="secondary"
              size="sm"
              icon={
                <RefreshCw
                  size={14}
                  className={isFetching ? "animate-spin" : ""}
                />
              }
              onClick={() => refetch()}
              disabled={isFetching}
            >
              Refresh
            </Button>
            <Button
              variant="secondary"
              size="sm"
              icon={<Download size={14} />}
              onClick={handleExportCsv}
              isLoading={isExporting}
              disabled={!data}
            >
              Export CSV
            </Button>
            <Link href="/dashboard">
              <Button variant="primary" size="sm" icon={<BarChart3 size={14} />}>
                Workspace Overview
              </Button>
            </Link>
          </>
        }
      />

      {/* ─── Filter Bar ──────────────────────────────────────────── */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-white p-3.5 rounded-xl border border-slate-200/80 shadow-xs">
        <div className="flex flex-wrap items-center gap-2.5">
          <FilterSelect
            label="Timeframe"
            value={daysFilter}
            onChange={(e) => setDaysFilter(e.target.value)}
          >
            <option value="">All Time</option>
            <option value="30">Last 30 Days</option>
            <option value="90">Last 90 Days</option>
            <option value="180">Last 6 Months</option>
            <option value="365">Last 12 Months</option>
          </FilterSelect>

          <FilterSelect
            label="Status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
          >
            <option value="">All Statuses</option>
            <option value="ACTIVE">Active</option>
            <option value="PROSPECT">Prospect</option>
            <option value="INACTIVE">Inactive</option>
            <option value="ARCHIVED">Archived</option>
          </FilterSelect>

          <FilterSelect
            label="Type"
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
          >
            <option value="">All Types</option>
            <option value="BUSINESS">Business</option>
            <option value="INDIVIDUAL">Individual</option>
          </FilterSelect>

          <FilterSelect
            label="Industry"
            value={industryFilter}
            onChange={(e) => setIndustryFilter(e.target.value)}
          >
            <option value="">All Industries</option>
            {(data?.available_industries ?? []).map((ind) => (
              <option key={ind} value={ind}>
                {ind}
              </option>
            ))}
          </FilterSelect>

          {hasActiveFilters && (
            <button
              onClick={clearFilters}
              className="text-xs text-slate-600 hover:text-slate-900 font-semibold px-2.5 py-1.5 rounded-md hover:bg-slate-100 transition-colors cursor-pointer"
            >
              Clear filters
            </button>
          )}
        </div>

        <div className="text-xs text-slate-500">
          {daysFilter
            ? `Showing activity from the last ${daysFilter} days`
            : "Showing full account history"}
        </div>
      </div>

      {error && (
        <div className="flex items-center gap-2.5 p-4 rounded-xl bg-rose-50 border border-rose-200 text-sm text-rose-700">
          <AlertCircle size={16} className="shrink-0" />
          <span>{errorMessage(error, "Could not load customer analytics.")}</span>
        </div>
      )}

      {isLoading && (
        <div className="py-12 text-center text-sm text-slate-500">
          <RefreshCw size={18} className="animate-spin inline-block mr-2 text-blue-600" />
          Computing live customer analytics…
        </div>
      )}

      {data && (
        <>
          {/* ─── KPI Cards ────────────────────────────────────────── */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <MetricCard
              title="Matching Accounts"
              value={data.total_customers.toLocaleString()}
              trend={monthDelta(
                data.new_customers_this_month,
                data.new_customers_last_month
              )}
              subtext={`${data.active_customers} active · ${data.prospect_customers} prospects · ${data.new_customers_in_window} new in window`}
              icon={<Users size={18} className="text-blue-600" />}
            />
            <MetricCard
              title="Won Quote Revenue"
              value={usd(data.total_won_revenue)}
              subtext={`${data.total_orders_count} booked order(s) · ${usd(data.total_orders_value)}`}
              icon={<TrendingUp size={18} className="text-emerald-600" />}
            />
            <MetricCard
              title="Open Quote Pipeline"
              value={usd(data.total_open_pipeline)}
              subtext={`${data.total_quotes_count} quotes · ${
                data.quote_win_rate_percent != null
                  ? `${data.quote_win_rate_percent}% win rate`
                  : "No decided quotes"
              }${
                data.average_deal_size != null
                  ? ` · Avg ${compactUsd(data.average_deal_size)}`
                  : ""
              }`}
              icon={<Building2 size={18} className="text-amber-600" />}
            />
            <MetricCard
              title="Contact Coverage"
              value={`${data.contact_coverage_percent}%`}
              subtext={`${data.customers_with_contacts} of ${data.total_customers} accounts (${data.total_contacts} contacts)`}
              icon={<UserCheck size={18} className="text-teal-600" />}
            />
          </div>

          {/* ─── Monthly Trend + Portfolio Breakdown ──────────────── */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
            <Card className="lg:col-span-2">
              <CardHeader className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div>
                  <CardTitle className="text-sm">
                    Monthly Portfolio Trend
                  </CardTitle>
                  <CardDescription>
                    Last {data.monthly.length} months across matching accounts
                  </CardDescription>
                </div>
                <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs">
                  {(
                    [
                      { id: "won_revenue", label: "Won Revenue" },
                      { id: "new_customers", label: "New Accounts" },
                      { id: "quotes_created", label: "Quotes" },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      onClick={() => setTrendMetric(tab.id)}
                      className={`px-2.5 py-1 rounded-md font-medium transition-colors cursor-pointer ${
                        trendMetric === tab.id
                          ? "bg-white text-slate-900 shadow-xs"
                          : "text-slate-500 hover:text-slate-800"
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
              </CardHeader>
              <CardContent>
                <div className="flex items-end gap-2.5 h-48 pt-4">
                  {data.monthly.map((m) => {
                    const val = m[trendMetric];
                    const pct = (val / maxTrendVal) * 100;
                    const label =
                      trendMetric === "won_revenue"
                        ? val > 0
                          ? compactUsd(val)
                          : ""
                        : val > 0
                          ? String(val)
                          : "";
                    return (
                      <div
                        key={m.month}
                        className="flex-1 flex flex-col items-center justify-end gap-1.5 h-full group"
                        title={`${m.month}: ${usd(m.won_revenue)} won, ${m.new_customers} new account(s), ${m.quotes_created} quote(s)`}
                      >
                        <span className="text-[10px] font-medium text-slate-500">
                          {label}
                        </span>
                        <div className="w-full flex items-end justify-center flex-1">
                          <div
                            className={`w-full max-w-[36px] rounded-t transition-all duration-200 min-h-[3px] ${
                              trendMetric === "won_revenue"
                                ? "bg-emerald-500/85 group-hover:bg-emerald-600"
                                : trendMetric === "new_customers"
                                  ? "bg-blue-500/85 group-hover:bg-blue-600"
                                  : "bg-amber-500/85 group-hover:bg-amber-600"
                            }`}
                            style={{ height: `${Math.max(val > 0 ? 6 : 2, pct)}%` }}
                          />
                        </div>
                        <span className="text-[10px] text-slate-400">
                          {m.month.slice(5)}/{m.month.slice(2, 4)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-sm">Portfolio Segmentation</CardTitle>
                <CardDescription>
                  Click any segment to filter the dashboard
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-5">
                <div className="space-y-2.5">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    By Status
                  </div>
                  {data.by_status.length === 0 ? (
                    <p className="text-xs text-slate-500">No accounts match.</p>
                  ) : (
                    data.by_status.map((s) => {
                      const active = statusFilter === s.status;
                      return (
                        <button
                          key={s.status}
                          onClick={() =>
                            setStatusFilter(active ? "" : s.status)
                          }
                          className={`w-full text-left p-2 rounded-lg border transition-colors cursor-pointer ${
                            active
                              ? "border-blue-400 bg-blue-50/60"
                              : "border-transparent hover:bg-slate-50"
                          }`}
                        >
                          <div className="flex items-center justify-between text-xs mb-1">
                            <StatusBadge status={s.status} />
                            <span className="font-semibold text-slate-800">
                              {s.count.toLocaleString()}{" "}
                              <span className="text-slate-400 font-normal">
                                ({s.percentage}%)
                              </span>
                            </span>
                          </div>
                          <div className="h-1.5 rounded-full bg-slate-100">
                            <div
                              className="h-1.5 rounded-full bg-slate-700"
                              style={{ width: `${s.percentage}%` }}
                            />
                          </div>
                        </button>
                      );
                    })
                  )}
                </div>

                <div className="space-y-2.5 pt-3 border-t border-slate-100">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    By Customer Type
                  </div>
                  {data.by_type.map((t) => {
                    const active = typeFilter === t.customer_type;
                    return (
                      <button
                        key={t.customer_type}
                        onClick={() =>
                          setTypeFilter(active ? "" : t.customer_type)
                        }
                        className={`w-full text-left p-2 rounded-lg border transition-colors cursor-pointer ${
                          active
                            ? "border-blue-400 bg-blue-50/60"
                            : "border-transparent hover:bg-slate-50"
                        }`}
                      >
                        <div className="flex items-center justify-between text-xs mb-1">
                          <span className="font-medium text-slate-700">
                            {t.customer_type}
                          </span>
                          <span className="font-semibold text-slate-800">
                            {t.count.toLocaleString()} ({t.percentage}%)
                          </span>
                        </div>
                        <div className="h-1.5 rounded-full bg-slate-100">
                          <div
                            className="h-1.5 rounded-full bg-blue-500"
                            style={{ width: `${t.percentage}%` }}
                          />
                        </div>
                      </button>
                    );
                  })}
                </div>
              </CardContent>
            </Card>
          </div>

          {/* ─── Industry & Geography Breakdown ───────────────────── */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
            <Card>
              <CardHeader>
                <CardTitle className="text-sm">Top Industries</CardTitle>
                <CardDescription>
                  Ranked by won revenue and open pipeline (click to filter)
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                {data.by_industry.length === 0 ? (
                  <p className="text-sm text-slate-500">
                    No industry metadata recorded yet.
                  </p>
                ) : (
                  data.by_industry.map((ind) => {
                    const combined =
                      ind.won_revenue + ind.open_pipeline || ind.customer_count;
                    const canFilter = ind.industry !== "Unspecified";
                    const isSelected =
                      industryFilter.toLowerCase() ===
                      ind.industry.toLowerCase();
                    return (
                      <button
                        key={ind.industry}
                        disabled={!canFilter}
                        onClick={() =>
                          canFilter &&
                          setIndustryFilter(isSelected ? "" : ind.industry)
                        }
                        className={`w-full text-left p-2 rounded-lg border transition-colors ${
                          canFilter ? "cursor-pointer" : "cursor-default"
                        } ${
                          isSelected
                            ? "border-blue-400 bg-blue-50/60"
                            : "border-transparent hover:bg-slate-50"
                        }`}
                      >
                        <div className="flex items-center justify-between text-xs mb-1">
                          <span className="font-semibold text-slate-800">
                            {ind.industry}{" "}
                            <span className="font-normal text-slate-400">
                              ({ind.customer_count} acct)
                            </span>
                          </span>
                          <span className="text-slate-600">
                            {usd(ind.won_revenue)} won ·{" "}
                            <span className="text-slate-400">
                              {compactUsd(ind.open_pipeline)} pipe
                            </span>
                          </span>
                        </div>
                        <div className="h-1.5 rounded-full bg-slate-100">
                          <div
                            className="h-1.5 rounded-full bg-blue-600"
                            style={{
                              width: `${Math.max(4, (combined / maxIndustryVal) * 100)}%`,
                            }}
                          />
                        </div>
                      </button>
                    );
                  })
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-sm flex items-center gap-2">
                  <Globe2 size={15} className="text-slate-500" />
                  Geographic Distribution
                </CardTitle>
                <CardDescription>
                  Accounts by recorded billing or shipping country
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                {data.by_country.length === 0 ? (
                  <p className="text-sm text-slate-500">
                    No customer addresses recorded for matching accounts yet.
                  </p>
                ) : (
                  data.by_country.map((c) => (
                    <div key={c.country} className="space-y-1">
                      <div className="flex justify-between text-xs">
                        <span className="font-medium text-slate-700">
                          {c.country}
                        </span>
                        <span className="text-slate-600 font-semibold">
                          {c.customer_count} account(s)
                        </span>
                      </div>
                      <div className="h-1.5 rounded-full bg-slate-100">
                        <div
                          className="h-1.5 rounded-full bg-teal-500"
                          style={{
                            width: `${(c.customer_count / maxCountryVal) * 100}%`,
                          }}
                        />
                      </div>
                    </div>
                  ))
                )}
              </CardContent>
            </Card>
          </div>

          {/* ─── Top Customers Table ──────────────────────────────── */}
          <div className="space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-slate-800">
                  Top Customers
                </h2>
                <p className="text-xs text-slate-500">
                  Click any row to open the customer profile in Customer Management
                </p>
              </div>
              <div className="flex items-center gap-2 text-xs">
                <span className="text-slate-500">Sort by:</span>
                {(
                  [
                    { id: "won_revenue", label: "Won Revenue" },
                    { id: "open_pipeline", label: "Open Pipeline" },
                    { id: "orders_value", label: "Orders Value" },
                    { id: "quote_count", label: "Quote Count" },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    onClick={() => setSortField(opt.id)}
                    className={`px-2.5 py-1 rounded-md border text-xs font-medium cursor-pointer transition-colors ${
                      sortField === opt.id
                        ? "bg-slate-900 text-white border-slate-900"
                        : "bg-white text-slate-600 border-slate-200 hover:bg-slate-50"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <DataTable>
              <TableHead>
                <TableRow>
                  <TableHeader>Customer</TableHeader>
                  <TableHeader>Industry</TableHeader>
                  <TableHeader>Status</TableHeader>
                  <TableHeader className="text-right">Contacts</TableHeader>
                  <TableHeader className="text-right">Quotes</TableHeader>
                  <TableHeader className="text-right">Open Pipeline</TableHeader>
                  <TableHeader className="text-right">Won Revenue</TableHeader>
                  <TableHeader className="text-right">Orders</TableHeader>
                </TableRow>
              </TableHead>
              <tbody>
                {sortedTopCustomers.length === 0 ? (
                  <TableRow>
                    <TableCell
                      colSpan={8}
                      className="text-center py-8 text-slate-500"
                    >
                      No customers match the current filters.
                    </TableCell>
                  </TableRow>
                ) : (
                  sortedTopCustomers.map((c) => (
                    <TableRow
                      key={c.id}
                      onClick={() => router.push(`/customers?customerId=${c.id}`)}
                      className="cursor-pointer hover:bg-blue-50/50"
                    >
                      <TableCell>
                        <div className="font-semibold text-slate-900 flex items-center gap-1.5">
                          <span>{c.name}</span>
                          <ArrowUpRight size={13} className="text-slate-400" />
                        </div>
                        <div className="text-[11px] text-slate-400">
                          {c.customer_number}
                        </div>
                      </TableCell>
                      <TableCell className="text-slate-600">
                        {c.industry || "—"}
                      </TableCell>
                      <TableCell>
                        <StatusBadge status={c.status} />
                      </TableCell>
                      <TableCell className="text-right text-slate-600">
                        {c.contacts_count}
                      </TableCell>
                      <TableCell className="text-right text-slate-600">
                        {c.quote_count}
                      </TableCell>
                      <TableCell className="text-right font-medium text-slate-700">
                        {usd(c.open_pipeline)}
                      </TableCell>
                      <TableCell className="text-right font-semibold text-emerald-700">
                        {usd(c.won_revenue)}
                      </TableCell>
                      <TableCell className="text-right text-slate-600">
                        {c.orders_count > 0
                          ? `${c.orders_count} (${compactUsd(c.orders_value)})`
                          : "—"}
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </tbody>
            </DataTable>
          </div>

          {/* ─── Accounts Needing Attention ───────────────────────── */}
          <Card>
            <CardHeader>
              <CardTitle className="text-sm">
                Accounts Needing Attention
              </CardTitle>
              <CardDescription>
                Open deals awaiting close, active accounts without quotes, or missing contacts
              </CardDescription>
            </CardHeader>
            <CardContent>
              {data.attention_accounts.length === 0 ? (
                <p className="text-sm text-slate-500">
                  No follow-up flags for the current customer filter.
                </p>
              ) : (
                <div className="divide-y divide-slate-100">
                  {data.attention_accounts.map((acct) => (
                    <div
                      key={acct.id}
                      className="py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
                    >
                      <div className="space-y-0.5">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-semibold text-slate-900">
                            {acct.name}
                          </span>
                          <StatusBadge status={acct.status} />
                          {acct.industry && (
                            <span className="text-xs text-slate-400">
                              {acct.industry}
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-slate-600">{acct.reason}</p>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <Link href={`/customers?customerId=${acct.id}`}>
                          <Button variant="secondary" size="sm">
                            Open Account
                          </Button>
                        </Link>
                        <Link href="/quotes">
                          <Button variant="primary" size="sm">
                            Quote Builder
                          </Button>
                        </Link>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}

