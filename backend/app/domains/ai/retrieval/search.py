"""RBAC-scoped 3-signal hybrid search (Postgres tsvector + pg_trgm + local BGE embeddings) via RRF."""
import asyncio
from collections import defaultdict
from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Sequence

import numpy as np
from sqlalchemy import Text, bindparam, or_, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.domains.ai.retrieval.embedder import encode_query, unpack_vector
from backend.app.domains.ai.retrieval.models import AISearchDocument
from backend.app.domains.auth.models import User


@dataclass
class RetrievedDocument:
    id: int
    entity_type: str
    entity_id: int
    title: str
    content: str
    metadata: Dict[str, Any]
    score: float
    signals: List[str]
    href: str


def _user_scope_clauses(user: User, entity_types: Optional[Sequence[str]] = None) -> list:
    roles = {r.name for r in user.roles}
    perms = {p.name for r in user.roles for p in r.permissions}
    org_wide = bool(roles & {"Administrator", "Executive", "Sales Manager"})

    allowed_types = []
    if "catalog.read" in perms or "pricing.read" in perms:
        allowed_types.append("product")
    if "customers.read" in perms or "customer.read" in perms:
        allowed_types.append("customer")
    if "quotes.read" in perms:
        allowed_types.append("quote")
        allowed_types.append("order")
    if "approval.read" in perms or "quotes.read" in perms:
        allowed_types.append("approval_policy")
    allowed_types.append("knowledge")

    if entity_types:
        allowed_types = [t for t in allowed_types if t in entity_types]

    clauses = []
    if allowed_types:
        clauses.append(AISearchDocument.entity_type.in_(allowed_types))
    else:
        clauses.append(AISearchDocument.id == -1)

    if not org_wide:
        # Non-managers see shared catalog/policies/knowledge, own quotes/orders, and own/tenant customers
        clauses.append(
            or_(
                AISearchDocument.entity_type.in_(["product", "approval_policy", "knowledge"]),
                AISearchDocument.owner_id == user.id,
                AISearchDocument.tenant_id == user.id,
            )
        )
    return clauses


async def hybrid_search(
    db: AsyncSession,
    query: str,
    user: User,
    *,
    top_k: int = 8,
    entity_types: Optional[Sequence[str]] = None,
) -> List[RetrievedDocument]:
    """
    Execute 3-signal hybrid retrieval scoped by caller RBAC & ownership:
      1. PostgreSQL tsvector full-text rank (BM25-style lexical precision)
      2. PostgreSQL pg_trgm similarity (typo-tolerant SKU & name matching)
      3. Local BGE-small dense embeddings + NumPy cosine similarity
    Fused via Reciprocal Rank Fusion (RRF, k=60).
    """
    q = (query or "").strip()
    if not q:
        return []

    scope_clauses = _user_scope_clauses(user, entity_types)
    candidate_limit = max(25, top_k * 4)

    # 1. Fetch RBAC-scoped candidates (used for vector scoring and hydrating fused results)
    # Cap at 4000 recent records to stay sub-10ms even on large datasets.
    base_rows = (
        await db.execute(
            select(
                AISearchDocument.id,
                AISearchDocument.entity_type,
                AISearchDocument.entity_id,
                AISearchDocument.title,
                AISearchDocument.content,
                AISearchDocument.metadata_json,
                AISearchDocument.embedding,
            )
            .where(*scope_clauses)
            .order_by(AISearchDocument.updated_at.desc(), AISearchDocument.id.desc())
            .limit(4000)
        )
    ).all()

    if not base_rows:
        return []

    doc_by_id: Dict[int, tuple] = {row[0]: row for row in base_rows}
    allowed_ids = list(doc_by_id.keys())

    # Signal 1: Lexical FTS (tsvector)
    fts_rows = (
        await db.execute(
            select(
                AISearchDocument.id,
                text("ts_rank_cd(tsv, plainto_tsquery('english', :q)) AS rank"),
            )
            .where(
                AISearchDocument.id.in_(allowed_ids),
                text("tsv @@ plainto_tsquery('english', :q)"),
            )
            .params(q=q)
            .order_by(text("rank DESC"))
            .limit(candidate_limit)
        )
    ).all()

    # Signal 2: Fuzzy trigram (pg_trgm)
    trgm_rows = (
        await db.execute(
            select(
                AISearchDocument.id,
                text("similarity(title, :q) AS sim"),
            )
            .where(
                AISearchDocument.id.in_(allowed_ids),
                text("similarity(title, :q) > 0.12"),
            )
            .params(q=q)
            .order_by(text("sim DESC"))
            .limit(candidate_limit)
        )
    ).all()

    # Signal 3: Dense semantic vector similarity
    vec_ranked_ids: List[int] = []
    q_vec = await asyncio.to_thread(encode_query, q)
    if q_vec is not None:
        vec_ids: List[int] = []
        vec_list: List[np.ndarray] = []
        dim = int(q_vec.shape[0])
        for row in base_rows:
            blob = row[6]
            if blob and len(blob) == dim * 4:
                vec_ids.append(row[0])
                vec_list.append(unpack_vector(blob))
        if vec_list:
            mat = np.vstack(vec_list)
            sims = mat @ q_vec
            top_idx = np.argsort(-sims)[:candidate_limit]
            vec_ranked_ids = [vec_ids[int(i)] for i in top_idx if float(sims[int(i)]) > 0.28]

    # Reciprocal Rank Fusion (k=60) + exact identifier match bonus
    rrf_k = 60.0
    scores: Dict[int, float] = defaultdict(float)
    signals: Dict[int, List[str]] = defaultdict(list)

    for rank, (doc_id, _) in enumerate(fts_rows, start=1):
        scores[doc_id] += 1.0 / (rrf_k + rank)
        signals[doc_id].append("lexical")

    for rank, (doc_id, _) in enumerate(trgm_rows, start=1):
        scores[doc_id] += 1.0 / (rrf_k + rank)
        signals[doc_id].append("fuzzy")

    for rank, doc_id in enumerate(vec_ranked_ids, start=1):
        scores[doc_id] += 1.0 / (rrf_k + rank)
        signals[doc_id].append("semantic")

    ql = q.lower()
    for doc_id, row in doc_by_id.items():
        title_l = row[3].lower()
        if ql in title_l or any(tok in title_l for tok in ql.split() if len(tok) >= 4 and ("-" in tok or any(ch.isdigit() for ch in tok))):
            scores[doc_id] += 0.04
            if "exact_id" not in signals[doc_id]:
                signals[doc_id].append("exact_id")

    ranked_ids = sorted(scores.keys(), key=lambda did: scores[did], reverse=True)[:top_k]

    results: List[RetrievedDocument] = []
    for did in ranked_ids:
        _, etype, eid, title, content, meta, _ = doc_by_id[did]
        meta_dict = dict(meta or {})
        results.append(
            RetrievedDocument(
                id=did,
                entity_type=etype,
                entity_id=eid,
                title=title,
                content=content,
                metadata=meta_dict,
                score=round(float(scores[did]), 5),
                signals=signals[did],
                href=str(meta_dict.get("href") or "/copilot"),
            )
        )
    return results
