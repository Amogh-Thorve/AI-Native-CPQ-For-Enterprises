"""Counterfactual Deal Desk & Margin Simulator using deterministic Pricing, Approval, and Win-Rate engines."""
from decimal import Decimal
from typing import Any, List, Optional

from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.domains.approval.models import ApprovalPolicy
from backend.app.domains.auth.models import User
from backend.app.domains.quotes.models import Quote, QuoteStatus
from backend.app.domains.quotes.services import QuoteService

WON = QuoteStatus.ACCEPTED.value
LOST = (QuoteStatus.REJECTED.value, QuoteStatus.EXPIRED.value)
BANDS = [(0, 5), (5, 10), (10, 20), (20, 101)]


class DealScenarioOutcome(BaseModel):
    label: str
    discount_percent: float
    subtotal: float
    total_amount: float
    margin_percentage: Optional[float] = None
    auto_approved: bool
    triggered_policies: List[str] = []
    required_roles: List[str] = []
    predicted_win_probability: Optional[float] = None
    expected_revenue: Optional[float] = None
    is_recommended: bool = False


class DealSimulationRequest(BaseModel):
    quote_id: int
    discount_candidates: Optional[List[float]] = Field(default=None, max_length=8)


class DealSimulationResponse(BaseModel):
    quote_id: int
    quote_number: str
    customer_name: str
    currency: str
    current_discount: float
    recommended_discount: Optional[float] = None
    scenarios: List[DealScenarioOutcome]
    summary: str
    source: str = "rules"


def _sv(v: Any) -> str:
    return v.value if hasattr(v, "value") else str(v)


def _band(d: float) -> int:
    for idx, (lo, hi) in enumerate(BANDS):
        if lo <= d < hi:
            return idx
    return len(BANDS) - 1


def _matches_policy(pol: ApprovalPolicy, max_discount: float, total_amount: Decimal, margin_pct: Optional[Decimal]) -> bool:
    metric = (getattr(pol, "metric", "") or "MAX_LINE_DISCOUNT").upper()
    op = (getattr(pol, "op", "") or "GE").upper()
    thresh = Decimal(str(pol.threshold if pol.threshold is not None else pol.discount_threshold))

    if metric == "BLENDED_MARGIN" or getattr(pol, "policy_type", "DISCOUNT") == "MARGIN":
        if margin_pct is None:
            return False
        val = margin_pct
        if getattr(pol, "policy_type", "DISCOUNT") == "MARGIN" and pol.margin_threshold is not None and pol.threshold is None:
            thresh = Decimal(str(pol.margin_threshold))
            return val < thresh
    elif metric == "QUOTE_TOTAL":
        val = total_amount
    else:
        val = Decimal(str(max_discount))

    if op == "GE":
        return val >= thresh
    if op == "GT":
        return val > thresh
    if op == "LE":
        return val <= thresh
    if op == "LT":
        return val < thresh
    if op == "EQ":
        return val == thresh
    return val >= thresh


async def simulate_deal_scenarios(
    ai,
    quote_id: int,
    user: User,
    discount_candidates: Optional[List[float]] = None,
) -> DealSimulationResponse:
    """
    Runs counterfactual discount scenarios through the real Pricing Engine + Approval Policy Engine +
    historical win-rate band estimator. Zero LLM arithmetic.
    """
    db: AsyncSession = ai.db
    quote = await QuoteService(db).get_quote(quote_id, user)
    await db.refresh(quote, attribute_names=["items", "customer"])

    show_margin = ai._can_see_margin(user)
    perms = {p.name for r in user.roles for p in r.permissions}
    role_name = user.roles[0].name if user.roles else "Unknown"

    current_discount = max((float(i.discount_percentage or 0) for i in quote.items), default=0.0)
    if discount_candidates:
        candidates = sorted({round(max(0.0, min(95.0, float(d))), 1) for d in discount_candidates})
    else:
        candidates = sorted({round(current_discount, 1), 0.0, 5.0, 10.0, 15.0, 20.0, 25.0})[:7]

    policies = list((await db.execute(select(ApprovalPolicy).where(ApprovalPolicy.is_active.is_(True)))).scalars().all())

    # Historical win-rate data (read-only)
    decided = list((await db.execute(
        select(Quote).where(Quote.status.in_([WON, *LOST]), Quote.id != quote.id)
    )).scalars().all())
    won = [q for q in decided if _sv(q.status) == WON]
    base_rate = (len(won) + 1) / (len(decided) + 2) if decided else None
    band_stats = [[0, 0] for _ in BANDS]
    for dq in decided:
        await db.refresh(dq, attribute_names=["items"])
        b = _band(max((float(li.discount_percentage or 0) for li in dq.items), default=0.0))
        band_stats[b][0] += 1
        band_stats[b][1] += 1 if _sv(dq.status) == WON else 0
    cust_decided = [dq for dq in decided if dq.customer_id == quote.customer_id]
    cust_won = sum(1 for dq in cust_decided if _sv(dq.status) == WON)

    quote_service = QuoteService(db)
    tax_rate = Decimal(str(quote.tax_rate_percent or 0))
    outcomes: List[DealScenarioOutcome] = []

    for disc in candidates:
        subtotal = Decimal("0.00")
        total_cost = Decimal("0.00")
        has_cost = True
        for item in quote.items:
            calc = await quote_service._calculate_item_pricing(
                product_id=item.product_id,
                quantity=item.quantity,
                discount_percentage=Decimal(str(disc)),
                price_book_id=quote.price_book_id,
                user_permissions=perms,
                user_id=user.id,
                user_role=role_name,
            )
            subtotal += Decimal(str(calc.total_price))
            if calc.total_cost is not None:
                total_cost += Decimal(str(calc.total_cost))
            else:
                has_cost = False

        tax_amt = (subtotal * tax_rate / Decimal("100")).quantize(Decimal("0.01"))
        total_amt = (subtotal + tax_amt).quantize(Decimal("0.01"))
        blended_margin: Optional[Decimal] = None
        if has_cost and subtotal > 0:
            blended_margin = ((subtotal - total_cost) / subtotal * Decimal("100")).quantize(Decimal("0.1"))

        triggered: List[str] = []
        req_roles: List[str] = []
        for pol in policies:
            if _matches_policy(pol, disc, total_amt, blended_margin):
                triggered.append(pol.name)
                if pol.role_required not in req_roles:
                    req_roles.append(pol.role_required)

        win_prob: Optional[float] = None
        expected_rev: Optional[float] = None
        if decided:
            b_idx = _band(disc)
            band_rate = (band_stats[b_idx][1] + 1) / (band_stats[b_idx][0] + 2)
            cust_rate = (cust_won + 1) / (len(cust_decided) + 2)
            win_prob = round((0.6 * band_rate + 0.25 * base_rate + 0.15 * cust_rate) * 100, 1)
            expected_rev = round(float(total_amt) * (win_prob / 100.0), 2)

        label = "Current" if abs(disc - current_discount) < 0.05 else f"{disc:.0f}% Discount"
        outcomes.append(
            DealScenarioOutcome(
                label=label,
                discount_percent=disc,
                subtotal=float(subtotal),
                total_amount=float(total_amt),
                margin_percentage=float(blended_margin) if (show_margin and blended_margin is not None) else None,
                auto_approved=(len(triggered) == 0),
                triggered_policies=triggered,
                required_roles=req_roles,
                predicted_win_probability=win_prob,
                expected_revenue=expected_rev,
            )
        )

    # Pick recommended sweet-spot: prefer auto-approved + healthy margin (>=20%) maximizing expected revenue or total
    best_idx = 0
    best_score = (-1, -1.0)
    for i, sc in enumerate(outcomes):
        healthy_margin = 1 if (sc.margin_percentage is None or sc.margin_percentage >= 20.0) else 0
        auto_ok = 1 if sc.auto_approved else 0
        val = sc.expected_revenue if sc.expected_revenue is not None else sc.total_amount
        score = (healthy_margin * 2 + auto_ok, float(val))
        if score > best_score:
            best_score = score
            best_idx = i

    recommended_disc: Optional[float] = None
    if outcomes:
        outcomes[best_idx].is_recommended = True
        recommended_disc = outcomes[best_idx].discount_percent

    cust_name = (quote.customer.display_name or quote.customer.legal_name) if quote.customer else f"Customer #{quote.customer_id}"
    rec = outcomes[best_idx] if outcomes else None
    facts = (
        f"Quote {quote.quote_number} for {cust_name}, current discount {current_discount:.1f}%. "
        + "; ".join(
            f"{s.discount_percent:.1f}% -> {quote.currency} {s.total_amount:,.2f}, "
            f"{'auto-approved' if s.auto_approved else 'needs ' + ','.join(s.required_roles)}, "
            f"win {s.predicted_win_probability or 'n/a'}%"
            for s in outcomes
        )
    )
    llm_text, source = await ai._generate_with_source(
        "You are a CPQ Deal Desk advisor. In 2-3 plain-text sentences, highlight the best discount trade-off "
        "between deal value, approval speed, and win rate using ONLY the provided figures.",
        facts,
    )
    if llm_text:
        summary = llm_text
    elif rec:
        summary = (
            f"Recommended target is {rec.discount_percent:.1f}% discount ({quote.currency} {rec.total_amount:,.2f}, "
            + ("auto-approved without escalation" if rec.auto_approved else f"requires {', '.join(rec.required_roles)} approval")
            + (f", ~{rec.predicted_win_probability:.0f}% win probability" if rec.predicted_win_probability is not None else "")
            + ")."
        )
        source = "rules"
    else:
        summary = "Add line items to the quote to simulate discount and approval scenarios."
        source = "rules"

    return DealSimulationResponse(
        quote_id=quote.id,
        quote_number=quote.quote_number,
        customer_name=cust_name,
        currency=quote.currency,
        current_discount=round(current_discount, 1),
        recommended_discount=recommended_disc,
        scenarios=outcomes,
        summary=summary,
        source=source,
    )
