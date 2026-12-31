"""Vector ngữ nghĩa cho văn bản IDL và mô tả dự án.

Ưu tiên all-MiniLM-L6-v2 (sentence-transformers, chạy local, miễn phí). Không có thì dùng TF-IDF
n-gram ký tự của scikit-learn. Trả về ma trận đã chuẩn hoá: tích vô hướng = cosine.
"""
import re

import numpy as np

MODEL = "sentence-transformers/all-MiniLM-L6-v2"


def idl_text(name, instructions) -> str:
    """'initializeObligation,depositReserveLiquidity' -> 'initialize obligation, deposit reserve liquidity'"""
    raw = f"{name or ''}: {instructions or ''}"
    raw = re.sub(r"([a-z0-9])([A-Z])", r"\1 \2", raw).replace("_", " ")
    return re.sub(r"\s+", " ", raw.replace(",", ", ")).strip().lower()


def encode(texts):
    try:
        from sentence_transformers import SentenceTransformer
        m = SentenceTransformer(MODEL, device="cpu")
        E = m.encode(texts, batch_size=64, normalize_embeddings=True, show_progress_bar=False)
        return np.asarray(E, dtype=np.float32), "minilm"
    except ImportError:
        from sklearn.feature_extraction.text import TfidfVectorizer
        E = TfidfVectorizer(analyzer="char_wb", ngram_range=(3, 5), min_df=2, sublinear_tf=True).fit_transform(texts)
        return E.astype(np.float32), "tfidf"


def cosine(A, B):
    """Ma trận cosine dày giữa các hàng của A và B (A, B dày hoặc thưa, đã chuẩn hoá)."""
    S = A @ B.T
    return np.asarray(S.toarray() if hasattr(S, "toarray") else S, dtype=np.float32)
