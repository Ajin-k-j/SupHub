"""Reset all SupHub database tables (tickets, logs, HO, events, SOPs, vectors, cache, telemetry, rate limits).

Leaves the schema intact and re-seeds default model pricing config so you can start fresh with real data.

Usage:
  cd backend
  .\\.venv\\Scripts\\python.exe scripts\\reset_db.py --yes
"""

import argparse
from pathlib import Path
import sys

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.ai.cost_tracker import seed_pricing_config
from app.db.database import SessionLocal, init_db
from app.db.models import (
    AIResponseCache,
    HandoverEntry,
    InvestigationLog,
    MajorEvent,
    ModelPricingConfig,
    RateLimitBucket,
    ShiftSession,
    ShiftTask,
    SOPDoc,
    Ticket,
    TicketCategory,
    TicketImportHistory,
    UsageLog,
    VectorChunk,
)


def main() -> None:
    parser = argparse.ArgumentParser(description="Wipe all SupHub data and start fresh.")
    parser.add_argument("--yes", action="store_true", help="Skip interactive confirmation prompt.")
    args = parser.parse_args()

    if not args.yes:
        confirm = input("This will DELETE ALL tickets, logs, HO, events, SOPs, cache, and telemetry. Type 'RESET' to continue: ")
        if confirm.strip() != "RESET":
            print("Aborted.")
            return

    init_db()
    db = SessionLocal()
    try:
        tables = [
            UsageLog,
            AIResponseCache,
            RateLimitBucket,
            VectorChunk,
            HandoverEntry,
            InvestigationLog,
            TicketImportHistory,
            ShiftTask,
            MajorEvent,
            SOPDoc,
            Ticket,
            TicketCategory,
            ShiftSession,
            ModelPricingConfig,
        ]
        counts: dict[str, int] = {}
        for model_cls in tables:
            deleted = db.query(model_cls).delete(synchronize_session=False)
            counts[model_cls.__tablename__] = int(deleted or 0)
        db.commit()

        seed_pricing_config(db)
        print("Database reset complete. Rows deleted:")
        for tbl, cnt in counts.items():
            print(f"  - {tbl}: {cnt}")
        print("Re-seeded default model_pricing_config. Ready for fresh data!")
    finally:
        db.close()


if __name__ == "__main__":
    main()
