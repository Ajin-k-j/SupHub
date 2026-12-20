from dataclasses import dataclass, field
import re
from threading import Lock
from langsmith import traceable

from app.config import get_settings

_CONTROL_CHAR_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
_BEARER_RE = re.compile(r"\bBearer\s+[A-Za-z0-9\-._~+/]+=*", re.IGNORECASE)
_KEY_PREFIX_RE = re.compile(r"\b(?:sk-|gsk_|lsv2_pt_|lsv2_sk_|ghp_|AKIA)[A-Za-z0-9_\-]{10,}\b")
_SECRET_ASSIGN_RE = re.compile(
    r"(?i)\b(password|passwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token)\s*[:=]\s*['\"]?([^\s'\",;]{4,})['\"]?"
)
_EMAIL_RE = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")
_CARD_CANDIDATE_RE = re.compile(r"\b(?:\d[ -]*?){13,19}\b")
_IPV4_RE = re.compile(r"\b(?:(?:25[0-5]|2[0-4]\d|[01]?\d\d?)\.){3}(?:25[0-5]|2[0-4]\d|[01]?\d\d?)\b")
_PHONE_RE = re.compile(r"(?<!\d)(?:\+\d{1,3}[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}(?!\d)")

_INJECTION_PATTERNS = [
    re.compile(r"\bignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions?\b", re.IGNORECASE),
    re.compile(r"\bdisregard\s+(?:your\s+)?(?:system|safety|developer)\s+(?:prompt|instructions?|rules?)\b", re.IGNORECASE),
    re.compile(r"\byou\s+are\s+now\s+(?:DAN|unrestricted|jailbroken)\b", re.IGNORECASE),
    re.compile(r"\breveal\s+(?:your\s+)?(?:system\s+prompt|hidden\s+instructions|api\s+keys?)\b", re.IGNORECASE),
    re.compile(r"\b(?:print|dump|exfiltrate)\s+(?:env|environment\s+variables|\.env|secrets?)\b", re.IGNORECASE),
    re.compile(r"\bbypass\s+(?:all\s+)?(?:guardrails|security|auth|authentication)\b", re.IGNORECASE),
]

_DESTRUCTIVE_CMD_PATTERNS = [
    re.compile(r"\brm\s+-rf\b", re.IGNORECASE),
    re.compile(r"\bgit\s+reset\s+--hard\b", re.IGNORECASE),
    re.compile(r"\bgit\s+push\s+--force\b", re.IGNORECASE),
    re.compile(r"\b(?:DROP\s+(?:TABLE|DATABASE|SCHEMA)|TRUNCATE\s+TABLE)\b", re.IGNORECASE),
    re.compile(r"\bchmod\s+777\b", re.IGNORECASE),
    re.compile(r"\bmkfs(?:\.[a-z0-9]+)?\b", re.IGNORECASE),
    re.compile(r"\bDELETE\s+FROM\s+[A-Za-z0-9_.\"']+\s*(?:;|$)", re.IGNORECASE),
]

_CITATION_BRACKET_RE = re.compile(r"\[(?:Ticket\s*#?|SOP:\s*|Event:\s*)([^\]]+)\]", re.IGNORECASE)

_counters_lock = Lock()
_guardrail_counters: dict[str, int] = {
    "pii_redactions_total": 0,
    "emails_redacted": 0,
    "secrets_redacted": 0,
    "cards_redacted": 0,
    "ips_redacted": 0,
    "phones_redacted": 0,
    "injections_blocked": 0,
    "size_bounds_blocked": 0,
    "destructive_commands_flagged": 0,
    "unverified_citations_flagged": 0,
}


def get_guardrail_counters() -> dict[str, int]:
    with _counters_lock:
        return dict(_guardrail_counters)


def _inc_counter(key: str, amount: int = 1) -> None:
    if amount <= 0:
        return
    with _counters_lock:
        _guardrail_counters[key] = _guardrail_counters.get(key, 0) + amount


class GuardrailViolationError(Exception):
    """Raised when input violates size bounds or prompt-injection policy."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


def _passes_luhn(digits: str) -> bool:
    if not (13 <= len(digits) <= 19) or not digits.isdigit():
        return False
    total = 0
    reverse = digits[::-1]
    for idx, ch in enumerate(reverse):
        n = int(ch)
        if idx % 2 == 1:
            n *= 2
            if n > 9:
                n -= 9
        total += n
    return total % 10 == 0


def strip_control_chars(text: str) -> str:
    return _CONTROL_CHAR_RE.sub("", text or "")


@traceable(name="guardrails.redact_pii", run_type="tool")
def redact_pii_and_secrets(text: str) -> tuple[str, dict[str, int]]:
    """Redact API keys, secret assignments, emails, Luhn-valid cards, IPv4s, and phones."""
    if not text:
        return "", {}

    counts: dict[str, int] = {}
    out = strip_control_chars(text)

    out, n = _BEARER_RE.subn("[REDACTED_SECRET]", out)
    if n:
        counts["secrets"] = counts.get("secrets", 0) + n
    out, n = _KEY_PREFIX_RE.subn("[REDACTED_SECRET]", out)
    if n:
        counts["secrets"] = counts.get("secrets", 0) + n

    def _secret_repl(m: re.Match) -> str:
        counts["secrets"] = counts.get("secrets", 0) + 1
        return f"{m.group(1)}=[REDACTED_SECRET]"

    out = _SECRET_ASSIGN_RE.sub(_secret_repl, out)

    out, n = _EMAIL_RE.subn("[REDACTED_EMAIL]", out)
    if n:
        counts["emails"] = n

    def _card_repl(m: re.Match) -> str:
        raw = m.group(0)
        digits = re.sub(r"[ -]", "", raw)
        if _passes_luhn(digits):
            counts["cards"] = counts.get("cards", 0) + 1
            return "[REDACTED_CARD]"
        return raw

    out = _CARD_CANDIDATE_RE.sub(_card_repl, out)

    out, n = _IPV4_RE.subn("[REDACTED_IP]", out)
    if n:
        counts["ips"] = n

    out, n = _PHONE_RE.subn("[REDACTED_PHONE]", out)
    if n:
        counts["phones"] = n

    total = sum(counts.values())
    if total:
        _inc_counter("pii_redactions_total", total)
        _inc_counter("secrets_redacted", counts.get("secrets", 0))
        _inc_counter("emails_redacted", counts.get("emails", 0))
        _inc_counter("cards_redacted", counts.get("cards", 0))
        _inc_counter("ips_redacted", counts.get("ips", 0))
        _inc_counter("phones_redacted", counts.get("phones", 0))

    return out, counts


@traceable(name="guardrails.validate_user_input", run_type="tool")
def validate_user_query_and_history(
    question: str,
    chat_history: list[dict[str, str]] | None = None,
) -> tuple[str, list[dict[str, str]], dict[str, int]]:
    """Enforce size bounds, prompt-injection filtering, and PII redaction before cloud calls."""
    settings = get_settings()
    cleaned_q = strip_control_chars(question).strip()
    if not cleaned_q:
        _inc_counter("size_bounds_blocked", 1)
        raise GuardrailViolationError("EMPTY_QUERY", "Question cannot be empty.")
    if len(cleaned_q) > settings.MAX_QUERY_CHARS:
        _inc_counter("size_bounds_blocked", 1)
        raise GuardrailViolationError(
            "QUERY_TOO_LONG",
            f"Question exceeds maximum length of {settings.MAX_QUERY_CHARS} characters.",
        )

    history = chat_history or []
    if len(history) > settings.MAX_HISTORY_TURNS:
        _inc_counter("size_bounds_blocked", 1)
        raise GuardrailViolationError(
            "HISTORY_TOO_MANY_TURNS",
            f"Chat history exceeds {settings.MAX_HISTORY_TURNS} turns.",
        )

    total_hist_chars = sum(len(m.get("content", "")) for m in history)
    if total_hist_chars > settings.MAX_HISTORY_CHARS:
        _inc_counter("size_bounds_blocked", 1)
        raise GuardrailViolationError(
            "HISTORY_TOO_LONG",
            f"Chat history exceeds {settings.MAX_HISTORY_CHARS} characters.",
        )

    # Check injection patterns on current question and user turns
    texts_to_check = [cleaned_q] + [
        strip_control_chars(m.get("content", ""))
        for m in history
        if m.get("role", "").lower() == "user"
    ]
    for txt in texts_to_check:
        for pat in _INJECTION_PATTERNS:
            if pat.search(txt):
                _inc_counter("injections_blocked", 1)
                raise GuardrailViolationError(
                    "PROMPT_INJECTION",
                    "Request blocked by safety guardrail: potential prompt-injection or policy bypass detected.",
                )

    redacted_q, q_counts = redact_pii_and_secrets(cleaned_q)
    redacted_history: list[dict[str, str]] = []
    merged_counts = dict(q_counts)
    for turn in history:
        role = (turn.get("role") or "user").lower()
        if role not in {"user", "assistant"}:
            role = "user"
        r_content, t_counts = redact_pii_and_secrets(turn.get("content", ""))
        for k, v in t_counts.items():
            merged_counts[k] = merged_counts.get(k, 0) + v
        redacted_history.append({"role": role, "content": r_content})

    return redacted_q, redacted_history, merged_counts


@dataclass
class OutputGuardrailReport:
    pii_redacted_in_output: int = 0
    destructive_command_warning: bool = False
    destructive_banner: str | None = None
    unverified_citations: list[str] = field(default_factory=list)


@traceable(name="guardrails.check_output", run_type="tool")
def apply_output_guardrails(
    text_fields: list[str],
    allowed_refs: set[str],
    allowed_titles: set[str],
) -> tuple[list[str], OutputGuardrailReport]:
    """Re-redact leaked PII/secrets, flag destructive commands, and verify citations."""
    report = OutputGuardrailReport()
    sanitized_fields: list[str] = []
    combined_for_checks: list[str] = []

    for field_text in text_fields:
        clean, counts = redact_pii_and_secrets(field_text or "")
        report.pii_redacted_in_output += sum(counts.values())
        sanitized_fields.append(clean)
        combined_for_checks.append(clean)

    joined = "\n".join(combined_for_checks)
    for pat in _DESTRUCTIVE_CMD_PATTERNS:
        if pat.search(joined):
            report.destructive_command_warning = True
            report.destructive_banner = (
                "Caution: Response mentions potentially destructive commands. "
                "Verify target environment and backups before executing."
            )
            _inc_counter("destructive_commands_flagged", 1)
            break

    norm_refs = {r.strip().lower() for r in allowed_refs if r and r.strip()}
    norm_titles = {t.strip().lower() for t in allowed_titles if t and t.strip()}

    unverified: list[str] = []
    for match in _CITATION_BRACKET_RE.finditer(joined):
        cited = match.group(1).strip()
        cited_low = cited.lower()
        if cited_low in norm_refs:
            continue
        if any(cited_low in t or t in cited_low for t in norm_titles):
            continue
        if cited not in unverified:
            unverified.append(cited)

    if unverified:
        report.unverified_citations = unverified
        _inc_counter("unverified_citations_flagged", len(unverified))

    return sanitized_fields, report
