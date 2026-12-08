"""Live Web-Grounded Competitive Battlecard Generator combining internal CPQ history + live online search."""
import json
from typing import List, Optional

from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.domains.ai.retrieval import hybrid_search
from backend.app.domains.ai.web import search_web_grounding
from backend.app.domains.auth.models import User
from backend.app.domains.customer.services import CustomerService
from backend.app.domains.quotes.models import QuoteStatus
from backend.app.domains.quotes.services import QuoteService


class BattlecardCitation(BaseModel):
    id: str
    source: str  # "db" | "web"
    title: str
    url: Optional[str] = None
    href: Optional[str] = None
    snippet: str


class BattlecardRequest(BaseModel):
    competitor: str
    customer_id: Optional[int] = None
    allow_web: bool = True


class BattlecardResponse(BaseModel):
    competitor: str
    customer_name: Optional[str] = None
    positioning_summary: str
    internal_signals: List[str] = []
    objection_handlers: List[str] = []
    recommended_products: List[str] = []
    citations: List[BattlecardCitation] = []
    source: str = "rules"


async def generate_battlecard(ai, req: BattlecardRequest, user: User) -> BattlecardResponse:
    db: AsyncSession = ai.db
    competitor = req.competitor.strip()
    customer_name: Optional[str] = None
    industry: Optional[str] = None
    internal_signals: List[str] = []
    citations: List[BattlecardCitation] = []

    if req.customer_id is not None:
        cust = await CustomerService(db).get_customer(user.id, req.customer_id, current_user=user)
        customer_name = cust.display_name or cust.legal_name
        industry = cust.industry
        quotes = await QuoteService(db).list_quotes(customer_id=cust.id, limit=50, current_user=user)
        won = [q for q in quotes if str(q.status) == QuoteStatus.ACCEPTED.value]
        internal_signals.append(
            f"{customer_name} ({industry or 'General'}) has {len(quotes)} quote(s) on record ({len(won)} won)."
        )
        citations.append(
            BattlecardCitation(
                id="DB-CUST",
                source="db",
                title=f"Customer: {customer_name}",
                href=f"/customers?customerId={cust.id}",
                snippet=internal_signals[-1],
            )
        )

    # Retrieve relevant catalog products & precedent quotes from our hybrid index
    search_q = f"{competitor} {industry or ''} enterprise bundle pricing".strip()
    hits = await hybrid_search(db, search_q, user, top_k=5)
    recommended_products: List[str] = []
    for idx, hit in enumerate(hits, start=1):
        if hit.entity_type == "product":
            recommended_products.append(hit.title)
        citations.append(
            BattlecardCitation(
                id=f"DB-{idx}",
                source="db",
                title=hit.title,
                href=hit.href,
                snippet=hit.content[:220],
            )
        )

    web_context_lines: List[str] = []
    if req.allow_web:
        web_query = f"{competitor} pricing features limitations enterprise CPQ CRM 2025 2026"
        web_hits = await search_web_grounding(web_query, max_results=4, fetch_pages=2)
        for idx, wh in enumerate(web_hits, start=1):
            body = wh.extracted_text or wh.snippet
            web_context_lines.append(f"[WEB-{idx}] {wh.title} ({wh.domain}): {body[:450]}")
            citations.append(
                BattlecardCitation(
                    id=f"WEB-{idx}",
                    source="web",
                    title=f"{wh.title} ({wh.domain})",
                    url=wh.url,
                    snippet=wh.snippet[:240],
                )
            )
        if web_hits:
            internal_signals.append(f"Grounded with {len(web_hits)} live online source(s) on {competitor}.")

    facts = "\n".join([
        f"Competitor: {competitor}",
        f"Target Customer: {customer_name or 'General prospect'} ({industry or 'General industry'})",
        "Internal signals: " + ("; ".join(internal_signals) or "None"),
        "Internal catalog matches: " + (", ".join(recommended_products[:4]) or "None indexed yet"),
        "Live web research:\n" + ("\n".join(web_context_lines) if web_context_lines else "Offline / no web results."),
    ])

    raw_json, source = await ai._generate_json_with_source(
        "Return strict JSON with keys: positioning_summary (2-3 sentences), objection_handlers (array of 3 concise "
        "'Buyer says -> Counter' strings). Use ONLY facts and [WEB-x] snippets provided; cite [WEB-x] inline where relevant.",
        facts,
    )

    if raw_json and isinstance(raw_json.get("positioning_summary"), str):
        handlers = [str(x) for x in (raw_json.get("objection_handlers") or [])][:4]
        return BattlecardResponse(
            competitor=competitor,
            customer_name=customer_name,
            positioning_summary=raw_json["positioning_summary"].strip(),
            internal_signals=internal_signals,
            objection_handlers=handlers,
            recommended_products=recommended_products[:4],
            citations=citations,
            source=source,
        )

    # Deterministic structured fallback
    summary = (
        f"Competitive battlecard against {competitor}"
        + (f" for {customer_name}" if customer_name else "")
        + ". Lead with deterministic backend-governed pricing, instant configuration validation, and transparent approval auditability."
    )
    if web_context_lines:
        summary += f" Live web intelligence collected from {len(web_context_lines)} source(s) (see citations)."
    fallback_handlers = [
        f"\"We are comparing {competitor}'s pricing\" -> Show deterministic multi-tier/block pricing transparency and fast approval SLAs.",
        "\"Can you guarantee valid bundle configurations?\" -> Highlight real-time constraint solver validation preventing invalid BOMs.",
        "\"How fast can we get revised proposals?\" -> Demonstrate instant quote versioning, PDF export, and online buyer acceptance links.",
    ]
    return BattlecardResponse(
        competitor=competitor,
        customer_name=customer_name,
        positioning_summary=summary,
        internal_signals=internal_signals,
        objection_handlers=fallback_handlers,
        recommended_products=recommended_products[:4],
        citations=citations,
        source="rules",
    )
