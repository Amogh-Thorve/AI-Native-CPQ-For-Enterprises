"""Free online web research with SSRF protection, clean text extraction, and TTL caching."""
import asyncio
import ipaddress
import logging
import socket
import time
from dataclasses import dataclass
from typing import Dict, List, Optional, Tuple
from urllib.parse import urlparse

import httpx

logger = logging.getLogger(__name__)

_CACHE_TTL_SECONDS = 6 * 3600
_MAX_CACHE_ENTRIES = 200
_search_cache: Dict[Tuple[str, int], Tuple[float, List["WebResult"]]] = {}

_WEB_INTENT_KEYWORDS = (
    "online", "web", "internet", "search", "latest", "news", "competitor", "versus", "vs ",
    "compare", "salesforce", "hubspot", "conga", "dealhub", "oracle", "sap", "zoho", "pipedrive",
    "benchmark", "market", "industry", "regulation", "compliance", "hipaa", "gdpr", "soc2", "soc 2",
    "iso 27001", "tariff", "inflation", "research", "company info", "about ",
)


@dataclass
class WebResult:
    title: str
    url: str
    domain: str
    snippet: str
    extracted_text: str = ""


def should_search_web(question: str, web_mode: str = "auto") -> bool:
    mode = (web_mode or "auto").lower()
    if mode == "off":
        return False
    if mode == "on":
        return True
    ql = (question or "").lower()
    return any(kw in ql for kw in _WEB_INTENT_KEYWORDS)


def _is_safe_public_url(raw_url: str) -> bool:
    try:
        parsed = urlparse(raw_url)
        if parsed.scheme not in ("http", "https") or not parsed.hostname:
            return False
        host = parsed.hostname.lower()
        if host in ("localhost", "127.0.0.1", "::1") or host.endswith(".local"):
            return False
        infos = socket.getaddrinfo(host, None)
        for info in infos:
            ip_str = info[4][0].split("%")[0]
            ip = ipaddress.ip_address(ip_str)
            if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast:
                return False
        return True
    except Exception:
        return False


def _ddg_search_sync(query: str, max_results: int) -> List[Dict[str, str]]:
    from ddgs import DDGS

    with DDGS(timeout=5) as ddgs:
        rows = list(ddgs.text(query, max_results=max_results))
    out: List[Dict[str, str]] = []
    for r in rows:
        url = r.get("href") or r.get("url") or ""
        title = r.get("title") or ""
        body = r.get("body") or r.get("snippet") or ""
        if url and title:
            out.append({"title": title, "url": url, "snippet": body})
    return out


async def _fetch_page_excerpt(client: httpx.AsyncClient, url: str) -> str:
    if not await asyncio.to_thread(_is_safe_public_url, url):
        return ""
    try:
        resp = await client.get(url, follow_redirects=True)
        if resp.status_code >= 400:
            return ""
        ctype = (resp.headers.get("content-type") or "").lower()
        if "text/html" not in ctype and "text/plain" not in ctype:
            return ""
        html = resp.text[:400_000]
        if "text/plain" in ctype:
            return " ".join(html.split())[:900]
        try:
            import trafilatura

            extracted = trafilatura.extract(html, include_comments=False, include_tables=False)
            if extracted:
                return " ".join(extracted.split())[:900]
        except Exception:
            pass
        from bs4 import BeautifulSoup

        soup = BeautifulSoup(html, "lxml")
        for tag in soup(["script", "style", "nav", "footer", "header"]):
            tag.decompose()
        return " ".join(soup.get_text(" ").split())[:900]
    except Exception:
        return ""


async def search_web_grounding(
    query: str,
    *,
    max_results: int = 4,
    fetch_pages: int = 2,
) -> List[WebResult]:
    """
    Search DuckDuckGo (free, no API key) and optionally extract excerpts from top pages.
    """
    q = (query or "").strip()
    if not q:
        return []

    key = (q.lower(), max_results)
    now = time.time()
    cached = _search_cache.get(key)
    if cached and now - cached[0] < _CACHE_TTL_SECONDS:
        return cached[1]

    try:
        raw_hits = await asyncio.wait_for(asyncio.to_thread(_ddg_search_sync, q, max_results), timeout=6.0)
    except Exception as exc:
        logger.warning("Web search failed for %r: %s", q, exc)
        return []

    results: List[WebResult] = []
    for hit in raw_hits[:max_results]:
        raw_url = (hit.get("url") or hit.get("href") or "").strip()
        if not raw_url:
            continue
        domain = urlparse(raw_url).hostname or ""
        results.append(
            WebResult(
                title=(hit.get("title") or "").strip(),
                url=raw_url,
                domain=domain.removeprefix("www."),
                snippet=(hit.get("snippet") or hit.get("body") or "").strip()[:400],
            )
        )

    if fetch_pages > 0 and results:
        async with httpx.AsyncClient(
            timeout=4.0,
            headers={"User-Agent": "CPQ-Cognitive-Research/1.0"},
        ) as client:
            tasks = [_fetch_page_excerpt(client, r.url) for r in results[:fetch_pages]]
            excerpts = await asyncio.gather(*tasks, return_exceptions=True)
            for res, ex in zip(results[:fetch_pages], excerpts):
                if isinstance(ex, str) and ex:
                    res.extracted_text = ex

    if len(_search_cache) >= _MAX_CACHE_ENTRIES:
        oldest_key = min(_search_cache.keys(), key=lambda k: _search_cache[k][0])
        _search_cache.pop(oldest_key, None)
    _search_cache[key] = (now, results)
    return results
