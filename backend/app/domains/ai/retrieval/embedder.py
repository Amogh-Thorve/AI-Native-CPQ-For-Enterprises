"""Local embedding helper using sentence-transformers (runs on RTX/CUDA when available, CPU otherwise)."""
import logging
import threading
from typing import List, Optional

import numpy as np

from backend.app.core.config import settings

logger = logging.getLogger(__name__)

_lock = threading.Lock()
_model = None
_load_failed = False

QUERY_PREFIX = "Represent this sentence for searching relevant passages: "


def _get_model():
    global _model, _load_failed
    if _model is not None:
        return _model
    if _load_failed:
        return None
    with _lock:
        if _model is not None:
            return _model
        if _load_failed:
            return None
        try:
            import torch
            from sentence_transformers import SentenceTransformer

            device = "cuda" if torch.cuda.is_available() else "cpu"
            logger.info("Loading local embedding model %s on %s", settings.EMBEDDING_MODEL, device)
            _model = SentenceTransformer(settings.EMBEDDING_MODEL, device=device)
            return _model
        except Exception as exc:
            logger.warning("Local embedding model unavailable (%s); falling back to lexical+trigram retrieval.", exc)
            _load_failed = True
            return None


def is_embedder_ready() -> bool:
    return _model is not None


def encode_documents(texts: List[str]) -> Optional[np.ndarray]:
    """Batch-encode documents into L2-normalized float32 vectors."""
    if not texts:
        return np.zeros((0, 384), dtype=np.float32)
    model = _get_model()
    if model is None:
        return None
    vecs = model.encode(texts, batch_size=32, normalize_embeddings=True, show_progress_bar=False)
    return np.asarray(vecs, dtype=np.float32)


def encode_query(query: str) -> Optional[np.ndarray]:
    """Encode a search query into a normalized 1D float32 vector."""
    model = _get_model()
    if model is None:
        return None
    text = f"{QUERY_PREFIX}{query}" if "bge" in settings.EMBEDDING_MODEL.lower() else query
    vec = model.encode([text], normalize_embeddings=True, show_progress_bar=False)[0]
    return np.asarray(vec, dtype=np.float32)


def pack_vector(vec: np.ndarray) -> bytes:
    return np.asarray(vec, dtype=np.float32).tobytes()


def unpack_vector(blob: bytes) -> np.ndarray:
    return np.frombuffer(blob, dtype=np.float32)
