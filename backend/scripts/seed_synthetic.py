"""Idempotent synthetic dataset generator for SupHub (~45 tickets, 6 SOPs, 3 Major Events).

Usage:
  Direct DB mode (uses DATABASE_URL from backend/.env):
    python scripts/seed_synthetic.py

  API mode (against local or deployed backend):
    python scripts/seed_synthetic.py --api-url https://your-backend.vercel.app --demo-key YOUR_DEMO_KEY
"""

import argparse
from datetime import date, timedelta
import json
from pathlib import Path
import sys
import httpx

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

CLUSTERS = [
    ("Payment Gateway 502", "Checkout Service", "2 - HIGH", "Payment gateway returning 502 Bad Gateway during card capture", "Upstream payment processor TLS handshake timed out on checkout worker pods."),
    ("Catalog Index Lag", "Catalog Search", "3 - MODERATE", "Product catalog delta index delayed after merchandising publish", "Incremental search indexer queue backed up behind large SKU price batch."),
    ("Batch Job Delay", "Order Fulfillment", "3 - MODERATE", "Nightly order export batch job missed SLA window", "ERP export cron job waited on warehouse inventory lock for 45 minutes."),
    ("SSO Login Loop", "Identity & Auth", "2 - HIGH", "Customer SSO login stuck in SAML redirect loop", "Identity provider clock skew caused SAML assertion NotBefore validation failure."),
    ("Promo Pricing Mismatch", "Promotions Engine", "3 - MODERATE", "Cart promo code discount not applied on bundled SKUs", "Promotion eligibility rule cache served stale threshold for multi-item bundles."),
    ("Return Label Timeout", "Returns Portal", "4 - LOW", "Carrier API timeout generating return shipping label PDF", "Carrier label endpoint returned HTTP 504 on international postal codes."),
]

SYNTHETIC_SOPS = [
    {
        "title": "SOP: Mitigating Payment Gateway 502 Timeouts",
        "domain_item": "Checkout Service",
        "category": "INCIDENT",
        "cluster_label": "Payment Gateway 502",
        "status": "PUBLISHED",
        "content": "1. Check payment-gateway pod TLS connection pool saturation.\n2. Verify upstream processor status page.\n3. Recycle stalled checkout-worker pods if error rate > 2%.",
        "source_ticket_refs": ["SYN-1001", "SYN-1002"],
    },
    {
        "title": "SOP: Clearing Catalog Delta Index Backlog",
        "domain_item": "Catalog Search",
        "category": "INCIDENT",
        "cluster_label": "Catalog Index Lag",
        "status": "PUBLISHED",
        "content": "1. Inspect search-indexer queue depth.\n2. Pause bulk price feed if queue > 10k.\n3. Trigger incremental delta reindex for affected store.",
        "source_ticket_refs": ["SYN-1008", "SYN-1009"],
    },
    {
        "title": "SOP: Recovering Delayed Nightly Fulfillment Batch",
        "domain_item": "Order Fulfillment",
        "category": "INCIDENT",
        "cluster_label": "Batch Job Delay",
        "status": "PUBLISHED",
        "content": "1. Check inventory lock table for long-running transactions.\n2. Re-run order-export job with --resume-checkpoint.",
        "source_ticket_refs": ["SYN-1015"],
    },
    {
        "title": "SOP: Resolving SAML SSO Redirect Loops",
        "domain_item": "Identity & Auth",
        "category": "INCIDENT",
        "cluster_label": "SSO Login Loop",
        "status": "PUBLISHED",
        "content": "1. Verify IdP metadata certificate expiry and NTP clock sync.\n2. Clear session cookie cache for affected tenant.",
        "source_ticket_refs": ["SYN-1022"],
    },
    {
        "title": "SOP: Refreshing Promotions Rule Cache",
        "domain_item": "Promotions Engine",
        "category": "INCIDENT",
        "cluster_label": "Promo Pricing Mismatch",
        "status": "PUBLISHED",
        "content": "1. Invalidate promo-engine Redis key for active campaign ID.\n2. Re-verify bundle discount calculation in staging cart.",
        "source_ticket_refs": ["SYN-1029"],
    },
    {
        "title": "SOP: Carrier Return Label 504 Fallback",
        "domain_item": "Returns Portal",
        "category": "INCIDENT",
        "cluster_label": "Return Label Timeout",
        "status": "PUBLISHED",
        "content": "1. Retry label generation via secondary carrier endpoint.\n2. If persistent, issue manual RMA label and notify customer.",
        "source_ticket_refs": ["SYN-1036"],
    },
]


def build_synthetic_tickets() -> list[dict]:
    tickets: list[dict] = []
    ref_num = 1001
    for c_idx, (label, item, prio, summary_base, desc_base) in enumerate(CLUSTERS):
        for j in range(7):
            status = "OPEN" if (j == 6 and c_idx < 4) else "CLOSED"
            tickets.append(
                {
                    "reference": f"SYN-{ref_num}",
                    "priority": prio,
                    "item_name": item,
                    "category": "INCIDENT",
                    "status": status,
                    "summary": f"{summary_base} (#{j + 1})",
                    "assigned_user_name": f"Support Eng {(j % 3) + 1}",
                    "description": f"{desc_base} Synthetic reproduction case #{j + 1} for {label}.",
                    "cluster_label": label if status == "CLOSED" else None,
                }
            )
            ref_num += 1

    # Add 3 Service Requests (T-prefix)
    for k in range(1, 4):
        tickets.append(
            {
                "reference": f"T-900{k}",
                "priority": "4 - LOW",
                "item_name": "Identity & Auth",
                "category": "SERVICE REQUEST",
                "status": "OPEN" if k == 1 else "CLOSED",
                "summary": f"Grant read-only ops dashboard access for analyst {k}",
                "assigned_user_name": "Support Eng 1",
                "description": f"Synthetic service request {k} for role provisioning.",
                "cluster_label": None,
            }
        )
    return tickets


def build_synthetic_events() -> list[dict]:
    today = date.today()
    return [
        {
            "title": "Payment Gateway TLS Certificate Rotation",
            "event_type": "Major Event",
            "affected_item": "Checkout Service",
            "severity": "HIGH",
            "status": "ACTIVE",
            "event_date": today.isoformat(),
            "description": "Scheduled TLS cert rotation on payment-gateway; monitor for transient 502 errors.",
            "created_by": "Release Ops",
        },
        {
            "title": "Catalog Search Indexer v2.4 Rollout",
            "event_type": "Update",
            "affected_item": "Catalog Search",
            "severity": "MEDIUM",
            "status": "SCHEDULED",
            "event_date": (today + timedelta(days=1)).isoformat(),
            "description": "Deploying batching optimization to reduce catalog delta lag.",
            "created_by": "Platform Team",
        },
        {
            "title": "Known Issue: Carrier Label API Intermittent 504",
            "event_type": "Known Issue",
            "affected_item": "Returns Portal",
            "severity": "LOW",
            "status": "ACTIVE",
            "event_date": today.isoformat(),
            "description": "International postal code requests intermittently time out at carrier gateway.",
            "created_by": "Support Lead",
        },
    ]


def seed_via_api(api_url: str, demo_key: str) -> None:
    base = api_url.rstrip("/")
    headers = {"X-Demo-Key": demo_key}
    with httpx.Client(timeout=30.0, headers=headers) as client:
        existing_refs = {t["reference"] for t in client.get(f"{base}/api/tickets").raise_for_status().json()}
        created_t = 0
        for tk in build_synthetic_tickets():
            if tk["reference"] in existing_refs:
                continue
            r = client.post(
                f"{base}/api/tickets",
                json={
                    "reference": tk["reference"],
                    "priority": tk["priority"],
                    "item_name": tk["item_name"],
                    "category": tk["category"],
                    "status": tk["status"],
                    "summary": tk["summary"],
                    "assigned_user_name": tk["assigned_user_name"],
                    "description": tk["description"],
                },
            )
            r.raise_for_status()
            created_t += 1

        existing_sops = {s["title"] for s in client.get(f"{base}/api/sops").raise_for_status().json()}
        created_s = 0
        for sop in SYNTHETIC_SOPS:
            if sop["title"] in existing_sops:
                continue
            client.post(f"{base}/api/sops", json=sop).raise_for_status()
            created_s += 1

        existing_ev = {e["title"] for e in client.get(f"{base}/api/events").raise_for_status().json()}
        created_e = 0
        for ev in build_synthetic_events():
            if ev["title"] in existing_ev:
                continue
            client.post(f"{base}/api/events", json=ev).raise_for_status()
            created_e += 1

    print(f"API seed complete: +{created_t} tickets, +{created_s} SOPs, +{created_e} events.")


def seed_direct_db() -> None:
    from app.ai.cost_tracker import seed_pricing_config
    from app.ai.indexer import index_major_event, index_sop, index_tickets_batch
    from app.db.database import SessionLocal, init_db
    from app.db.models import MajorEvent, SOPDoc, Ticket

    init_db()
    db = SessionLocal()
    try:
        seed_pricing_config(db)
        existing_refs = {r[0] for r in db.query(Ticket.reference).all()}
        new_tickets: list[Ticket] = []
        for tk in build_synthetic_tickets():
            if tk["reference"] in existing_refs:
                continue
            obj = Ticket(
                reference=tk["reference"],
                priority=tk["priority"],
                item_name=tk["item_name"],
                category=tk["category"],
                status=tk["status"],
                summary=tk["summary"],
                assigned_user_name=tk["assigned_user_name"],
                description=tk["description"],
                cluster_label=tk["cluster_label"],
                source="SYNTHETIC_SEED",
                is_historical=(tk["status"] == "CLOSED"),
            )
            db.add(obj)
            new_tickets.append(obj)
        db.flush()
        index_tickets_batch(db, new_tickets)

        existing_sops = {r[0] for r in db.query(SOPDoc.title).all()}
        created_s = 0
        for sop in SYNTHETIC_SOPS:
            if sop["title"] in existing_sops:
                continue
            obj = SOPDoc(
                title=sop["title"],
                domain_item=sop["domain_item"],
                category=sop["category"],
                cluster_label=sop["cluster_label"],
                status=sop["status"],
                content=sop["content"],
                source_ticket_refs=json.dumps(sop["source_ticket_refs"]),
            )
            db.add(obj)
            db.flush()
            index_sop(db, obj)
            created_s += 1

        existing_ev = {r[0] for r in db.query(MajorEvent.title).all()}
        created_e = 0
        for ev in build_synthetic_events():
            if ev["title"] in existing_ev:
                continue
            obj = MajorEvent(
                title=ev["title"],
                event_type=ev["event_type"],
                affected_item=ev["affected_item"],
                severity=ev["severity"],
                status=ev["status"],
                event_date=date.fromisoformat(ev["event_date"]),
                description=ev["description"],
                created_by=ev["created_by"],
            )
            db.add(obj)
            db.flush()
            index_major_event(db, obj)
            created_e += 1

        db.commit()
        print(f"Direct DB seed complete: +{len(new_tickets)} tickets, +{created_s} SOPs, +{created_e} events.")
    finally:
        db.close()


def main() -> None:
    parser = argparse.ArgumentParser(description="Seed synthetic data into SupHub.")
    parser.add_argument("--api-url", default="", help="Optional backend URL (e.g. http://127.0.0.1:8000)")
    parser.add_argument("--demo-key", default="", help="Demo Access Key when using --api-url")
    args = parser.parse_args()

    if args.api_url:
        if not args.demo_key:
            raise SystemExit("--demo-key is required when using --api-url")
        seed_via_api(args.api_url, args.demo_key)
    else:
        seed_direct_db()


if __name__ == "__main__":
    main()
