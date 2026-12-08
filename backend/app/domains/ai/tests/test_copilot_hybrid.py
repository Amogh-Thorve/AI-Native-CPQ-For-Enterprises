"""End-to-end tests for hybrid retrieval, web grounding safety, Deal Desk simulator, and local Ollama provider."""
import json
import uuid
from decimal import Decimal
from unittest.mock import patch

import httpx
import pytest
from sqlalchemy import delete

from backend.app.core.database import SessionLocal
from backend.app.domains.ai.battlecard import BattlecardRequest, generate_battlecard
from backend.app.domains.ai.insights import ask, ask_stream
from backend.app.domains.ai.llm import Message, OllamaProvider
from backend.app.domains.ai.retrieval import AISearchDocument, hybrid_search, reindex_all
from backend.app.domains.ai.services import AIService
from backend.app.domains.ai.simulator import simulate_deal_scenarios
from backend.app.domains.ai.tests.test_tools import build_world, load_user
from backend.app.domains.ai.web.search import _is_safe_public_url, search_web_grounding, should_search_web


@pytest.mark.asyncio
async def test_hybrid_retrieval_exact_fuzzy_and_rbac():
    async with SessionLocal() as db:
        w = await build_world(db)
        rep_a = await load_user(db, w["rep_a"])
        rep_b = await load_user(db, w["rep_b"])
        exec_user = await load_user(db, w["exec"])

        await reindex_all(db)

        # 1. Exact SKU lookup finds the product for Rep A
        hits_sku = await hybrid_search(db, w["sku"], rep_a, top_k=5)
        assert any(h.entity_type == "product" and h.entity_id == w["product_id"] for h in hits_sku)

        # 2. Typo / fuzzy trigram lookup finds Tools Co A
        typo_query = f"Tools Co A {w['sku'].split('-')[1][:4]}"
        hits_cust = await hybrid_search(db, typo_query, rep_a, top_k=8)
        assert any(h.entity_type == "customer" and h.entity_id == w["cust_a"] for h in hits_cust)

        # 3. RBAC isolation: Rep A MUST NOT retrieve Rep B's quote or customer
        hits_rep_a = await hybrid_search(db, f"Tools Co B {w['sku']}", rep_a, top_k=20)
        assert not any(h.entity_type == "quote" and h.entity_id == w["quote_b"] for h in hits_rep_a)
        assert not any(h.entity_type == "customer" and h.entity_id == w["cust_b"] for h in hits_rep_a)

        # 4. Executive sees both Rep A and Rep B
        hits_exec = await hybrid_search(db, f"Rep B quote {w['sku']}", exec_user, top_k=20)
        assert any(h.entity_type == "quote" and h.entity_id == w["quote_b"] for h in hits_exec)


def test_web_ssrf_guard_and_intent_gating():
    assert not _is_safe_public_url("http://localhost:8000/health")
    assert not _is_safe_public_url("http://127.0.0.1:5432/")
    assert not _is_safe_public_url("http://169.254.169.254/latest/meta-data/")
    assert not _is_safe_public_url("ftp://example.com/file")

    assert should_search_web("Research Salesforce CPQ pricing online", "auto") is True
    assert should_search_web("How many approvals are pending?", "auto") is False
    assert should_search_web("Research Salesforce CPQ pricing online", "off") is False
    assert should_search_web("How many approvals are pending?", "on") is True


@pytest.mark.asyncio
async def test_web_search_grounding_with_mocked_ddgs():
    fake_rows = [
        {"title": "Enterprise CPQ Trends", "href": "https://example.org/cpq", "body": "Modern CPQ uses deterministic pricing."}
    ]
    with patch("backend.app.domains.ai.web.search._ddg_search_sync", return_value=fake_rows):
        res = await search_web_grounding(f"cpq trends {uuid.uuid4().hex[:6]}", max_results=2, fetch_pages=0)
    assert len(res) == 1
    assert res[0].domain == "example.org"
    assert "deterministic pricing" in res[0].snippet


@pytest.mark.asyncio
async def test_deal_desk_simulator_uses_real_pricing_and_masks_margin_for_rep():
    async with SessionLocal() as db:
        w = await build_world(db)
        rep_a = await load_user(db, w["rep_a"])
        exec_user = await load_user(db, w["exec"])

        sim_rep = await simulate_deal_scenarios(AIService(db), w["quote_a"], rep_a, [0, 10, 30])
        assert sim_rep.quote_id == w["quote_a"]
        assert [s.discount_percent for s in sim_rep.scenarios] == [0.0, 10.0, 30.0]
        # 2 laptops @ $1000 = $2000 at 0%, $1800 at 10%, $1400 at 30%
        assert sim_rep.scenarios[0].subtotal == 2000.0
        assert sim_rep.scenarios[1].subtotal == 1800.0
        assert sim_rep.scenarios[2].subtotal == 1400.0
        assert all(s.margin_percentage is None for s in sim_rep.scenarios), "Rep must not see margin"

        sim_exec = await simulate_deal_scenarios(AIService(db), w["quote_a"], exec_user, [0, 10])
        assert all(s.margin_percentage is not None for s in sim_exec.scenarios), "Exec sees margin"


@pytest.mark.asyncio
async def test_ollama_provider_streaming_and_ask_flow():
    sse_body = (
        'data: {"choices":[{"delta":{"content":"Open pipeline "}}]}\n\n'
        'data: {"choices":[{"delta":{"content":"is healthy."}}]}\n\n'
        "data: [DONE]\n\n"
    ).encode("utf-8")

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/chat/completions"):
            payload = json.loads(request.content.decode("utf-8"))
            if payload.get("stream"):
                return httpx.Response(200, content=sse_body, headers={"content-type": "text/event-stream"})
            return httpx.Response(200, json={
                "model": "qwen2.5:3b",
                "choices": [{"message": {"role": "assistant", "content": "Open pipeline is healthy."}}],
                "usage": {"prompt_tokens": 12, "completion_tokens": 6},
            })
        return httpx.Response(404)

    transport = httpx.MockTransport(handler)
    provider = OllamaProvider(model="qwen2.5:3b", transport=transport)
    resp = await provider.generate([Message("user", "hi")], [])
    assert resp.text == "Open pipeline is healthy."
    assert resp.model_version == "qwen2.5:3b"

    chunks = []
    async for delta in provider.generate_stream([Message("user", "hi")]):
        chunks.append(delta)
    assert "".join(chunks) == "Open pipeline is healthy."

    async with SessionLocal() as db:
        w = await build_world(db)
        rep_a = await load_user(db, w["rep_a"])
        ans = await ask(AIService(db), f"Tell me about {w['sku']}", rep_a, web_mode="off")
        assert ans.answer
        assert any(c.source == "db" for c in ans.citations)

        events = []
        async for ev in ask_stream(AIService(db), "How many approvals are pending?", rep_a, web_mode="off"):
            events.append(ev)
        assert any(e.startswith("event: meta") for e in events)
        assert any(e.startswith("event: done") for e in events)

        bc = await generate_battlecard(
            AIService(db),
            BattlecardRequest(competitor="CompetitorX", customer_id=w["cust_a"], allow_web=False),
            rep_a,
        )
        assert bc.competitor == "CompetitorX"
        assert len(bc.objection_handlers) >= 1
