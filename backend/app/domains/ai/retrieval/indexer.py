"""Indexes CPQ entities into ai_search_documents with incremental hashing + local embeddings."""
import asyncio
import hashlib
import logging
import uuid
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple

from sqlalchemy import delete, func, select, text
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from backend.app.domains.ai.retrieval.embedder import encode_documents, pack_vector
from backend.app.domains.ai.retrieval.models import AISearchDocument
from backend.app.domains.approval.models import ApprovalPolicy
from backend.app.domains.catalog.models import Category, Product
from backend.app.domains.customer.models import Customer
from backend.app.domains.orders.models import Order
from backend.app.domains.quotes.models import Quote

logger = logging.getLogger(__name__)


@dataclass
class IndexRecord:
    entity_type: str
    entity_id: int
    owner_id: Optional[uuid.UUID]
    tenant_id: Optional[uuid.UUID]
    title: str
    content: str
    metadata_json: Dict[str, Any]

    @property
    def content_hash(self) -> str:
        raw = f"{self.title}\n{self.content}".encode("utf-8")
        return hashlib.sha256(raw).hexdigest()


def _sv(v: Any) -> str:
    return v.value if hasattr(v, "value") else str(v)


def _href_for(entity_type: str, entity_id: int) -> str:
    if entity_type == "customer":
        return f"/customers?customerId={entity_id}"
    if entity_type == "quote":
        return f"/quotes?quoteId={entity_id}"
    if entity_type == "product":
        return "/catalog"
    if entity_type == "order":
        return "/orders"
    if entity_type == "approval_policy":
        return "/approvals"
    return "/copilot"


async def _collect_records(db: AsyncSession) -> List[IndexRecord]:
    records: List[IndexRecord] = []

    # 1. Products
    cat_rows = (await db.execute(select(Category.id, Category.name))).all()
    cat_names = {cid: cname for cid, cname in cat_rows}
    products = (await db.execute(select(Product))).scalars().all()
    for p in products:
        cat = cat_names.get(p.category_id, "")
        title = f"{p.name} ({p.sku})"[:255]
        content = (
            f"Product {p.name}, SKU {p.sku}, Category {cat or 'General'}, "
            f"Billing {p.billing_type}, List Price {p.currency} {p.base_price:.2f}, "
            f"Status {'Active' if p.is_active else 'Inactive'}. "
            f"{p.description or ''}"
        ).strip()
        records.append(IndexRecord(
            entity_type="product",
            entity_id=p.id,
            owner_id=None,
            tenant_id=None,
            title=title,
            content=content,
            metadata_json={
                "sku": p.sku,
                "name": p.name,
                "category": cat,
                "billing_type": p.billing_type,
                "base_price": float(p.base_price),
                "currency": p.currency,
                "is_active": bool(p.is_active),
                "href": _href_for("product", p.id),
            },
        ))

    # 2. Customers
    customers = (
        await db.execute(
            select(Customer).options(selectinload(Customer.contacts), selectinload(Customer.addresses))
        )
    ).scalars().all()
    for c in customers:
        name = c.display_name or c.legal_name
        contacts_txt = ", ".join(
            f"{ct.first_name} {ct.last_name} ({ct.email})" for ct in (c.contacts or [])[:3]
        )
        geo_txt = ", ".join(
            f"{a.city}, {a.country}" for a in (c.addresses or [])[:2]
        )
        title = f"{name} [{c.customer_number}]"[:255]
        content = (
            f"Customer {name} (Legal: {c.legal_name}), Number {c.customer_number}, "
            f"Status {_sv(c.status)}, Type {_sv(c.customer_type)}, Industry {c.industry or 'Unspecified'}, "
            f"Email {c.email or 'n/a'}, Contacts: {contacts_txt or 'none'}, Locations: {geo_txt or 'none'}. "
            f"{c.notes or ''}"
        ).strip()
        records.append(IndexRecord(
            entity_type="customer",
            entity_id=c.id,
            owner_id=c.owner_id,
            tenant_id=c.tenant_id,
            title=title,
            content=content,
            metadata_json={
                "customer_number": c.customer_number,
                "name": name,
                "industry": c.industry,
                "status": _sv(c.status),
                "href": _href_for("customer", c.id),
            },
        ))

    # 3. Quotes
    quotes = (
        await db.execute(
            select(Quote).options(selectinload(Quote.items), selectinload(Quote.customer))
        )
    ).scalars().all()
    for q in quotes:
        cust_name = (q.customer.display_name or q.customer.legal_name) if q.customer else f"Customer #{q.customer_id}"
        lines_txt = "; ".join(
            f"{li.product_name or li.sku} x{li.quantity} (disc {float(li.discount_percentage or 0):.1f}%, {q.currency} {float(li.total_price):,.2f})"
            for li in (q.items or [])[:8]
        )
        peak_disc = max((float(li.discount_percentage or 0) for li in (q.items or [])), default=0.0)
        title = f"{q.quote_number} v{q.version} — {cust_name}"[:255]
        content = (
            f"Quote {q.quote_number} v{q.version} '{q.title or 'Untitled'}' for customer {cust_name}, "
            f"Status {_sv(q.status)}, Total {q.currency} {float(q.total_amount):,.2f}, "
            f"Peak discount {peak_disc:.1f}%, "
            f"Valid until {q.valid_until.date().isoformat() if q.valid_until else 'not set'}. "
            f"Lines: {lines_txt or 'none'}. {q.notes or ''}"
        ).strip()
        records.append(IndexRecord(
            entity_type="quote",
            entity_id=q.id,
            owner_id=q.created_by_id,
            tenant_id=None,
            title=title,
            content=content,
            metadata_json={
                "quote_number": q.quote_number,
                "version": q.version,
                "customer_id": q.customer_id,
                "customer_name": cust_name,
                "status": _sv(q.status),
                "total_amount": float(q.total_amount),
                "currency": q.currency,
                "peak_discount_pct": round(peak_disc, 1),
                "href": _href_for("quote", q.id),
            },
        ))

    # 4. Orders
    orders = (
        await db.execute(select(Order).options(selectinload(Order.lines), selectinload(Order.customer)))
    ).scalars().all()
    for o in orders:
        cust_name = (o.customer.display_name or o.customer.legal_name) if o.customer else f"Customer #{o.customer_id}"
        lines_txt = "; ".join(f"{ln.product_name or ln.sku} x{ln.quantity}" for ln in (o.lines or [])[:6])
        title = f"Order {o.order_number} — {cust_name}"[:255]
        content = (
            f"Order {o.order_number} for {cust_name}, Status {_sv(o.status)}, "
            f"Total {o.currency} {float(o.total_amount):,.2f}. Lines: {lines_txt or 'none'}."
        )
        records.append(IndexRecord(
            entity_type="order",
            entity_id=o.id,
            owner_id=o.created_by_id,
            tenant_id=None,
            title=title,
            content=content,
            metadata_json={
                "order_number": o.order_number,
                "customer_id": o.customer_id,
                "customer_name": cust_name,
                "status": _sv(o.status),
                "total_amount": float(o.total_amount),
                "href": _href_for("order", o.id),
            },
        ))

    # 5. Approval Policies
    policies = (await db.execute(select(ApprovalPolicy))).scalars().all()
    for pol in policies:
        title = f"Approval Policy: {pol.name}"[:255]
        content = (
            f"Approval Policy '{pol.name}' ({getattr(pol, 'policy_type', 'DISCOUNT')}), "
            f"Role required {pol.role_required}, Required level {pol.required_level}, "
            f"Discount threshold {pol.discount_threshold}%, Margin threshold {pol.margin_threshold or 'n/a'}%, "
            f"Condition {pol.metric} {pol.op} {pol.threshold if pol.threshold is not None else pol.discount_threshold}, "
            f"Active {pol.is_active}."
        ).strip()
        records.append(IndexRecord(
            entity_type="approval_policy",
            entity_id=pol.id,
            owner_id=None,
            tenant_id=None,
            title=title,
            content=content,
            metadata_json={
                "role_required": pol.role_required,
                "is_active": bool(pol.is_active),
                "href": _href_for("approval_policy", pol.id),
            },
        ))

    return records


async def reindex_all(db: AsyncSession, *, force: bool = False) -> Dict[str, int]:
    """
    Sync ai_search_documents with live CPQ tables.
    Only computes embeddings for new or modified rows (unless force=True).
    """
    records = await _collect_records(db)
    existing_rows = (
        await db.execute(
            select(
                AISearchDocument.id,
                AISearchDocument.entity_type,
                AISearchDocument.entity_id,
                AISearchDocument.content_hash,
                AISearchDocument.embedding,
            )
        )
    ).all()
    existing_map: Dict[Tuple[str, int], Tuple[int, str, Optional[bytes]]] = {
        (et, eid): (doc_id, chash, emb) for doc_id, et, eid, chash, emb in existing_rows
    }

    current_keys = {(r.entity_type, r.entity_id) for r in records}
    stale_ids = [doc_id for key, (doc_id, _, _) in existing_map.items() if key not in current_keys]
    if stale_ids:
        await db.execute(delete(AISearchDocument).where(AISearchDocument.id.in_(stale_ids)))

    to_embed: List[IndexRecord] = []
    unchanged_count = 0
    for rec in records:
        prev = existing_map.get((rec.entity_type, rec.entity_id))
        if not force and prev is not None and prev[1] == rec.content_hash and prev[2] is not None:
            unchanged_count += 1
        else:
            to_embed.append(rec)

    vectors = None
    if to_embed:
        texts = [f"{r.title}\n{r.content}" for r in to_embed]
        vectors = await asyncio.to_thread(encode_documents, texts)

    now = datetime.now(timezone.utc)
    updated_count = 0
    inserted_count = 0
    for idx, rec in enumerate(to_embed):
        emb_bytes = pack_vector(vectors[idx]) if vectors is not None else None
        prev = existing_map.get((rec.entity_type, rec.entity_id))
        if prev is not None:
            doc = await db.get(AISearchDocument, prev[0])
            if doc:
                doc.owner_id = rec.owner_id
                doc.tenant_id = rec.tenant_id
                doc.title = rec.title
                doc.content = rec.content
                doc.metadata_json = rec.metadata_json
                doc.content_hash = rec.content_hash
                if emb_bytes is not None:
                    doc.embedding = emb_bytes
                doc.updated_at = now
                updated_count += 1
        else:
            db.add(AISearchDocument(
                entity_type=rec.entity_type,
                entity_id=rec.entity_id,
                owner_id=rec.owner_id,
                tenant_id=rec.tenant_id,
                title=rec.title,
                content=rec.content,
                metadata_json=rec.metadata_json,
                embedding=emb_bytes,
                content_hash=rec.content_hash,
                updated_at=now,
            ))
            inserted_count += 1

    await db.flush()
    if to_embed:
        await db.execute(
            text(
                "UPDATE ai_search_documents "
                "SET tsv = to_tsvector('english', coalesce(title, '') || ' ' || coalesce(content, '')) "
                "WHERE tsv IS NULL OR updated_at >= :ts"
            ),
            {"ts": now},
        )
    await db.commit()

    return {
        "total_records": len(records),
        "inserted": inserted_count,
        "updated": updated_count,
        "unchanged": unchanged_count,
        "deleted": len(stale_ids),
        "embedded": len(to_embed) if vectors is not None else 0,
    }


async def count_indexed_documents(db: AsyncSession) -> int:
    try:
        return int((await db.execute(select(func.count()).select_from(AISearchDocument))).scalar() or 0)
    except Exception:
        return 0
