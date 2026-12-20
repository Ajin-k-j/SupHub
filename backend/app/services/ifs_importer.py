import csv
import io
import re
from dataclasses import dataclass
import openpyxl

_TICKET_REF_RE = re.compile(r"^[A-Za-z]{0,4}\d{3,}$")
_VALID_STATUSES = {"OPEN", "CLOSED", "RESOLVED", "PENDING", "IN PROGRESS", "ON HOLD", "CANCELLED"}

REQUIRED_IFS_COLUMNS: list[str] = [
    "Reference",
    "Date/Time Logged",
    "Priority",
    "Affected Name",
    "Item Name",
    "Category",
    "Status",
    "Summary",
    "SVD Assigned Name",
    "Assigned User Name",
    "Time at Location",
    "Description",
]


class IFSImportValidationError(Exception):
    """Raised when an IFS Assyst export is unreadable or missing required columns."""

    def __init__(self, message: str, missing_columns: list[str] | None = None):
        super().__init__(message)
        self.message = message
        self.missing_columns = missing_columns or []


@dataclass
class ParsedIFSTicket:
    reference: str
    date_time_logged: str
    priority: str
    affected_name: str
    item_name: str
    category: str
    status: str
    summary: str
    svd_assigned_name: str
    assigned_user_name: str
    time_at_location: str
    description: str


def _normalize_cell(val: object) -> str:
    if val is None:
        return ""
    return str(val).strip()


def _parse_rows_from_dicts(headers: list[str], raw_rows: list[list[object]]) -> list[ParsedIFSTicket]:
    cleaned_headers = [h.strip() for h in headers]
    header_index: dict[str, int] = {h: idx for idx, h in enumerate(cleaned_headers) if h}

    missing = [col for col in REQUIRED_IFS_COLUMNS if col not in header_index]
    if missing:
        raise IFSImportValidationError(
            f"Missing required IFS Assyst column(s): {', '.join(missing)}. "
            "Please add these columns when exporting from IFS Assyst and re-import.",
            missing_columns=missing,
        )

    parsed: list[ParsedIFSTicket] = []
    for row in raw_rows:
        if not row or all(_normalize_cell(c) == "" for c in row):
            continue

        def get_col(col_name: str) -> str:
            idx = header_index[col_name]
            return _normalize_cell(row[idx]) if idx < len(row) else ""

        ref = get_col("Reference")
        if not ref:
            continue

        # IFS Assyst CSV exports occasionally split unescaped multiline descriptions across rows.
        # A real ticket row has full columns (or a valid Status/Reference without spaces or JSON punctuation).
        is_full_row = len(row) >= len(cleaned_headers)
        status_val = get_col("Status").upper()
        has_clean_ref = bool(_TICKET_REF_RE.match(ref)) or (
            not any(ch in ref for ch in (' ', '"', "'", "{", "}", ":", ";"))
            and status_val in _VALID_STATUSES
            and is_full_row
        )
        if not has_clean_ref:
            if parsed:
                extra_text = " ".join(_normalize_cell(c) for c in row if _normalize_cell(c))
                if extra_text:
                    parsed[-1].description = f"{parsed[-1].description}\n{extra_text}".strip()
            continue

        parsed.append(
            ParsedIFSTicket(
                reference=ref,
                date_time_logged=get_col("Date/Time Logged"),
                priority=get_col("Priority") or "3 - MODERATE",
                affected_name=get_col("Affected Name"),
                item_name=get_col("Item Name"),
                category=get_col("Category") or "INCIDENT",
                status=(get_col("Status") or "OPEN").upper(),
                summary=get_col("Summary"),
                svd_assigned_name=get_col("SVD Assigned Name"),
                assigned_user_name=get_col("Assigned User Name"),
                time_at_location=get_col("Time at Location"),
                description=get_col("Description"),
            )
        )

    if not parsed:
        raise IFSImportValidationError("The uploaded file contains headers but no valid ticket rows.")

    return parsed


def parse_ifs_file(filename: str, content: bytes) -> list[ParsedIFSTicket]:
    """Parse an IFS Assyst CSV or XLSX export regardless of column order."""
    lower = filename.lower()
    if lower.endswith(".csv"):
        text = content.decode("utf-8-sig", errors="replace")
        reader = csv.reader(io.StringIO(text))
        all_rows = list(reader)
        if not all_rows:
            raise IFSImportValidationError("The uploaded CSV file is empty.")
        return _parse_rows_from_dicts(all_rows[0], all_rows[1:])

    if lower.endswith((".xlsx", ".xlsm")):
        wb = openpyxl.load_workbook(io.BytesIO(content), read_only=True, data_only=True)
        ws = wb.active
        if ws is None:
            raise IFSImportValidationError("The uploaded Excel workbook has no active sheet.")
        all_rows = [list(r) for r in ws.iter_rows(values_only=True)]
        wb.close()
        if not all_rows:
            raise IFSImportValidationError("The uploaded Excel sheet is empty.")
        headers = [_normalize_cell(h) for h in all_rows[0]]
        return _parse_rows_from_dicts(headers, all_rows[1:])

    raise IFSImportValidationError("Unsupported file format. Please upload a .csv or .xlsx IFS Assyst export.")
