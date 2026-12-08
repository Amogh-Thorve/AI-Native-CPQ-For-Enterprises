import uuid
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from typing import Dict, List, Optional, Tuple

from sqlalchemy import case, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.domains.customer.models import (
    Contact,
    Customer,
    CustomerAddress,
    CustomerStatus,
    CustomerType,
)
from backend.app.domains.customer.schemas import (
    CountryAnalyticsItem,
    CustomerAnalyticsFilters,
    CustomerAnalyticsResponse,
    CustomerAttentionItem,
    CustomerStatusBreakdown,
    CustomerTypeBreakdown,
    IndustryAnalyticsItem,
    MonthlyCustomerPoint,
    TopCustomerAnalyticsItem,
)
from backend.app.domains.orders.models import Order, OrderStatus
from backend.app.domains.quotes.models import Quote, QuoteStatus

OPEN_QUOTE_STATUSES = [
    QuoteStatus.DRAFT.value,
    QuoteStatus.SUBMITTED.value,
    QuoteStatus.APPROVED.value,
    QuoteStatus.SENT.value,
]
LOST_QUOTE_STATUSES = [
    QuoteStatus.REJECTED.value,
    QuoteStatus.EXPIRED.value,
]


def _month_key(dt: datetime) -> str:
    if dt.tzinfo is not None:
        dt = dt.astimezone(timezone.utc)
    return f"{dt.year:04d}-{dt.month:02d}"


def _build_month_keys(now: datetime, count: int) -> List[str]:
    keys: List[str] = []
    year, month = now.year, now.month
    for _ in range(count):
        keys.append(f"{year:04d}-{month:02d}")
        month -= 1
        if month == 0:
            year -= 1
            month = 12
    keys.reverse()
    return keys


def _customer_filters(
    tenant_id: Optional[uuid.UUID],
    status: Optional[str],
    customer_type: Optional[str],
    industry: Optional[str],
) -> list:
    clauses = []
    if tenant_id is not None:
        clauses.append(Customer.tenant_id == tenant_id)
    if status:
        clauses.append(Customer.status == status.upper())
    if customer_type:
        clauses.append(Customer.customer_type == customer_type.upper())
    if industry:
        clauses.append(func.lower(Customer.industry) == industry.strip().lower())
    return clauses


async def compute_customer_analytics(
    db: AsyncSession,
    tenant_id: Optional[uuid.UUID],
    days: Optional[int] = None,
    status: Optional[str] = None,
    customer_type: Optional[str] = None,
    industry: Optional[str] = None,
) -> CustomerAnalyticsResponse:
    """
    Compute live customer portfolio, pipeline, revenue, and engagement metrics
    directly from PostgreSQL using aggregate queries.
    """
    now = datetime.now(timezone.utc)
    cutoff = now - timedelta(days=days) if days is not None else None
    this_month = _month_key(now)
    prev_dt = now.replace(year=now.year - 1, month=12, day=1) if now.month == 1 else now.replace(month=now.month - 1, day=1)
    last_month = _month_key(prev_dt)

    num_months = 12 if (days is None or days > 180) else 6
    month_keys = _build_month_keys(now, num_months)

    # Available industries across the accessible customer base (before industry filter)
    base_tenant_clause = [Customer.tenant_id == tenant_id] if tenant_id is not None else []
    ind_rows = await db.execute(
        select(Customer.industry)
        .where(*base_tenant_clause, Customer.industry.is_not(None), Customer.industry != "")
        .distinct()
        .order_by(Customer.industry)
    )
    available_industries = sorted({row[0].strip() for row in ind_rows if row[0] and row[0].strip()})

    clauses = _customer_filters(tenant_id, status, customer_type, industry)

    # 1. Fetch lightweight customer rows for matching cohort
    cust_rows = (
        await db.execute(
            select(
                Customer.id,
                Customer.customer_number,
                Customer.legal_name,
                Customer.display_name,
                Customer.status,
                Customer.customer_type,
                Customer.industry,
                Customer.created_at,
            ).where(*clauses)
        )
    ).all()

    total_customers = len(cust_rows)
    status_counts: Dict[str, int] = defaultdict(int)
    type_counts: Dict[str, int] = defaultdict(int)
    industry_counts: Dict[str, int] = defaultdict(int)
    new_by_month: Dict[str, int] = defaultdict(int)
    new_this_month = 0
    new_last_month = 0
    new_in_window = 0

    customer_meta: Dict[int, dict] = {}
    for cid, cnum, legal_name, display_name, c_status, c_type, c_industry, c_created in cust_rows:
        norm_status = str(c_status)
        norm_type = str(c_type)
        norm_ind = c_industry.strip() if c_industry and c_industry.strip() else "Unspecified"
        status_counts[norm_status] += 1
        type_counts[norm_type] += 1
        industry_counts[norm_ind] += 1

        mk = _month_key(c_created)
        new_by_month[mk] += 1
        if mk == this_month:
            new_this_month += 1
        elif mk == last_month:
            new_last_month += 1

        created_utc = c_created.astimezone(timezone.utc) if c_created.tzinfo else c_created.replace(tzinfo=timezone.utc)
        if cutoff is None or created_utc >= cutoff:
            new_in_window += 1

        customer_meta[cid] = {
            "id": cid,
            "customer_number": cnum,
            "name": display_name or legal_name,
            "status": norm_status,
            "customer_type": norm_type,
            "industry": c_industry.strip() if c_industry and c_industry.strip() else None,
            "industry_key": norm_ind,
        }

    # Early exit when cohort is empty
    if total_customers == 0:
        return CustomerAnalyticsResponse(
            total_customers=0,
            active_customers=0,
            prospect_customers=0,
            inactive_customers=0,
            archived_customers=0,
            new_customers_this_month=0,
            new_customers_last_month=0,
            new_customers_in_window=0,
            total_contacts=0,
            customers_with_contacts=0,
            contact_coverage_percent=0.0,
            total_open_pipeline=0.0,
            total_won_revenue=0.0,
            total_orders_value=0.0,
            total_orders_count=0,
            total_quotes_count=0,
            average_deal_size=None,
            quote_win_rate_percent=None,
            available_industries=available_industries,
            by_status=[],
            by_type=[],
            by_industry=[],
            by_country=[],
            monthly=[MonthlyCustomerPoint(month=m, new_customers=0, won_revenue=0.0, quotes_created=0) for m in month_keys],
            top_customers=[],
            attention_accounts=[],
            applied_filters=CustomerAnalyticsFilters(
                days=days,
                status=status.upper() if status else None,
                customer_type=customer_type.upper() if customer_type else None,
                industry=industry,
            ),
        )

    filtered_customer_subq = select(Customer.id).where(*clauses).subquery()

    # 2. Contact counts per customer (no Cartesian product)
    contact_rows = (
        await db.execute(
            select(Contact.customer_id, func.count(Contact.id))
            .where(Contact.customer_id.in_(select(filtered_customer_subq.c.id)))
            .group_by(Contact.customer_id)
        )
    ).all()
    contacts_per_customer: Dict[int, int] = {cid: int(cnt) for cid, cnt in contact_rows}
    total_contacts = sum(contacts_per_customer.values())
    customers_with_contacts = len(contacts_per_customer)
    contact_coverage = round((customers_with_contacts / total_customers) * 100, 1) if total_customers else 0.0

    # 3. Country distribution (distinct customers per country)
    country_rows = (
        await db.execute(
            select(CustomerAddress.country, func.count(func.distinct(CustomerAddress.customer_id)))
            .where(
                CustomerAddress.customer_id.in_(select(filtered_customer_subq.c.id)),
                CustomerAddress.country.is_not(None),
                CustomerAddress.country != "",
            )
            .group_by(CustomerAddress.country)
            .order_by(func.count(func.distinct(CustomerAddress.customer_id)).desc())
            .limit(8)
        )
    ).all()
    by_country = [CountryAnalyticsItem(country=country, customer_count=int(cnt)) for country, cnt in country_rows]

    # 4. Quote aggregates per customer + monthly trend
    quote_clauses = [Quote.customer_id.in_(select(filtered_customer_subq.c.id))]
    if cutoff is not None:
        quote_clauses.append(Quote.created_at >= cutoff)

    quote_rows = (
        await db.execute(
            select(
                Quote.customer_id,
                Quote.status,
                Quote.total_amount,
                Quote.created_at,
                Quote.updated_at,
            ).where(*quote_clauses)
        )
    ).all()

    total_open_pipeline = Decimal(0)
    total_won_revenue = Decimal(0)
    total_quotes_count = len(quote_rows)
    won_count = 0
    lost_count = 0
    won_by_month: Dict[str, Decimal] = defaultdict(Decimal)
    quotes_by_month: Dict[str, int] = defaultdict(int)

    cust_quote_count: Dict[int, int] = defaultdict(int)
    cust_open_pipeline: Dict[int, Decimal] = defaultdict(Decimal)
    cust_won_revenue: Dict[int, Decimal] = defaultdict(Decimal)
    cust_last_quote: Dict[int, datetime] = {}

    for q_cid, q_status, q_total, q_created, q_updated in quote_rows:
        q_status_str = q_status.value if hasattr(q_status, "value") else str(q_status)
        amount = Decimal(q_total or 0)
        cust_quote_count[q_cid] += 1
        quotes_by_month[_month_key(q_created)] += 1

        prev_last = cust_last_quote.get(q_cid)
        if prev_last is None or q_created > prev_last:
            cust_last_quote[q_cid] = q_created

        if q_status_str == QuoteStatus.ACCEPTED.value:
            total_won_revenue += amount
            won_count += 1
            cust_won_revenue[q_cid] += amount
            won_by_month[_month_key(q_updated or q_created)] += amount
        elif q_status_str in OPEN_QUOTE_STATUSES:
            total_open_pipeline += amount
            cust_open_pipeline[q_cid] += amount
        elif q_status_str in LOST_QUOTE_STATUSES:
            lost_count += 1

    average_deal_size = round(float(total_won_revenue / won_count), 2) if won_count else None
    quote_win_rate = round((won_count / (won_count + lost_count)) * 100, 1) if (won_count + lost_count) else None

    # 5. Order aggregates per customer
    order_clauses = [
        Order.customer_id.in_(select(filtered_customer_subq.c.id)),
        Order.status != OrderStatus.CANCELLED.value,
    ]
    if cutoff is not None:
        order_clauses.append(Order.created_at >= cutoff)

    order_rows = (
        await db.execute(
            select(
                Order.customer_id,
                func.count(Order.id),
                func.coalesce(func.sum(Order.total_amount), 0),
            )
            .where(*order_clauses)
            .group_by(Order.customer_id)
        )
    ).all()

    cust_orders_count: Dict[int, int] = {}
    cust_orders_value: Dict[int, Decimal] = {}
    total_orders_count = 0
    total_orders_value = Decimal(0)
    for o_cid, o_cnt, o_val in order_rows:
        cnt = int(o_cnt or 0)
        val = Decimal(o_val or 0)
        cust_orders_count[o_cid] = cnt
        cust_orders_value[o_cid] = val
        total_orders_count += cnt
        total_orders_value += val

    # 6. Breakdowns
    ordered_statuses = [
        CustomerStatus.ACTIVE.value,
        CustomerStatus.PROSPECT.value,
        CustomerStatus.INACTIVE.value,
        CustomerStatus.ARCHIVED.value,
    ]
    by_status = [
        CustomerStatusBreakdown(
            status=st,
            count=status_counts.get(st, 0),
            percentage=round((status_counts.get(st, 0) / total_customers) * 100, 1),
        )
        for st in ordered_statuses
        if status_counts.get(st, 0) > 0
    ]

    ordered_types = [CustomerType.BUSINESS.value, CustomerType.INDIVIDUAL.value]
    by_type = [
        CustomerTypeBreakdown(
            customer_type=tp,
            count=type_counts.get(tp, 0),
            percentage=round((type_counts.get(tp, 0) / total_customers) * 100, 1),
        )
        for tp in ordered_types
        if type_counts.get(tp, 0) > 0
    ]

    ind_open: Dict[str, Decimal] = defaultdict(Decimal)
    ind_won: Dict[str, Decimal] = defaultdict(Decimal)
    for cid, meta in customer_meta.items():
        ind_key = meta["industry_key"]
        ind_open[ind_key] += cust_open_pipeline.get(cid, Decimal(0))
        ind_won[ind_key] += cust_won_revenue.get(cid, Decimal(0))

    by_industry = sorted(
        [
            IndustryAnalyticsItem(
                industry=ind,
                customer_count=cnt,
                open_pipeline=float(ind_open[ind]),
                won_revenue=float(ind_won[ind]),
            )
            for ind, cnt in industry_counts.items()
        ],
        key=lambda item: (item.won_revenue + item.open_pipeline, item.customer_count),
        reverse=True,
    )[:10]

    monthly = [
        MonthlyCustomerPoint(
            month=mk,
            new_customers=new_by_month.get(mk, 0),
            won_revenue=float(won_by_month.get(mk, Decimal(0))),
            quotes_created=quotes_by_month.get(mk, 0),
        )
        for mk in month_keys
    ]

    # 7. Top customers ranked by won revenue + open pipeline + quote count
    customer_items: List[TopCustomerAnalyticsItem] = []
    for cid, meta in customer_meta.items():
        customer_items.append(
            TopCustomerAnalyticsItem(
                id=cid,
                customer_number=meta["customer_number"],
                name=meta["name"],
                industry=meta["industry"],
                status=meta["status"],
                customer_type=meta["customer_type"],
                contacts_count=contacts_per_customer.get(cid, 0),
                quote_count=cust_quote_count.get(cid, 0),
                open_pipeline=float(cust_open_pipeline.get(cid, Decimal(0))),
                won_revenue=float(cust_won_revenue.get(cid, Decimal(0))),
                orders_count=cust_orders_count.get(cid, 0),
                orders_value=float(cust_orders_value.get(cid, Decimal(0))),
                last_quote_at=cust_last_quote.get(cid),
            )
        )

    top_customers = sorted(
        customer_items,
        key=lambda c: (c.won_revenue, c.open_pipeline, c.orders_value, c.quote_count, c.id),
        reverse=True,
    )[:10]

    # 8. Accounts needing attention (open pipeline awaiting close, active accounts without quotes, or missing contacts)
    attention_candidates: List[Tuple[int, float, CustomerAttentionItem]] = []
    for item in customer_items:
        if item.status == CustomerStatus.ARCHIVED.value and (not status or status.upper() != CustomerStatus.ARCHIVED.value):
            continue
        reason: Optional[str] = None
        priority = 0
        if item.open_pipeline > 0 and item.won_revenue == 0:
            priority = 3
            reason = f"${item.open_pipeline:,.0f} open pipeline awaiting close"
        elif item.status == CustomerStatus.ACTIVE.value and item.quote_count == 0:
            priority = 2
            reason = "Active account with no quotes in period"
        elif item.status in (CustomerStatus.ACTIVE.value, CustomerStatus.PROSPECT.value) and item.contacts_count == 0:
            priority = 1
            reason = "Missing stakeholder contact"

        if reason:
            attention_candidates.append(
                (
                    priority,
                    item.open_pipeline,
                    CustomerAttentionItem(
                        id=item.id,
                        customer_number=item.customer_number,
                        name=item.name,
                        status=item.status,
                        industry=item.industry,
                        reason=reason,
                        open_pipeline=item.open_pipeline,
                        quote_count=item.quote_count,
                        contacts_count=item.contacts_count,
                    ),
                )
            )

    attention_candidates.sort(key=lambda t: (t[0], t[1], -t[2].id), reverse=True)
    attention_accounts = [t[2] for t in attention_candidates[:8]]

    return CustomerAnalyticsResponse(
        total_customers=total_customers,
        active_customers=status_counts.get(CustomerStatus.ACTIVE.value, 0),
        prospect_customers=status_counts.get(CustomerStatus.PROSPECT.value, 0),
        inactive_customers=status_counts.get(CustomerStatus.INACTIVE.value, 0),
        archived_customers=status_counts.get(CustomerStatus.ARCHIVED.value, 0),
        new_customers_this_month=new_this_month,
        new_customers_last_month=new_last_month,
        new_customers_in_window=new_in_window,
        total_contacts=total_contacts,
        customers_with_contacts=customers_with_contacts,
        contact_coverage_percent=contact_coverage,
        total_open_pipeline=float(total_open_pipeline),
        total_won_revenue=float(total_won_revenue),
        total_orders_value=float(total_orders_value),
        total_orders_count=total_orders_count,
        total_quotes_count=total_quotes_count,
        average_deal_size=average_deal_size,
        quote_win_rate_percent=quote_win_rate,
        available_industries=available_industries,
        by_status=by_status,
        by_type=by_type,
        by_industry=by_industry,
        by_country=by_country,
        monthly=monthly,
        top_customers=top_customers,
        attention_accounts=attention_accounts,
        applied_filters=CustomerAnalyticsFilters(
            days=days,
            status=status.upper() if status else None,
            customer_type=customer_type.upper() if customer_type else None,
            industry=industry,
        ),
    )

