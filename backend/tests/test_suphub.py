from pathlib import Path
from fastapi.testclient import TestClient
import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.ai.cost_tracker import seed_pricing_config
from app.ai.embeddings import reset_embedding_provider
from app.config import get_settings
from app.db.database import Base, get_db
from app.main import app


@pytest.fixture()
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("DEMO_ACCESS_CODE", "test-demo-key")
    monkeypatch.setenv("SESSION_SECRET", "test-session-secret-12345")
    monkeypatch.setenv("EMBEDDING_PROVIDER", "hashing")
    monkeypatch.setenv("VECTOR_STORE_BACKEND", "sqlite")
    monkeypatch.setenv("CACHE_BACKEND", "sqlite")
    monkeypatch.setenv("LANGSMITH_TRACING", "false")
    db_path = tmp_path / "test_suphub.db"
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{db_path}")
    get_settings.cache_clear()
    reset_embedding_provider()

    engine = create_engine(f"sqlite:///{db_path}", connect_args={"check_same_thread": False})
    TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
    Base.metadata.create_all(bind=engine)
    with TestingSessionLocal() as s:
        seed_pricing_config(s)

    def override_get_db():
        db = TestingSessionLocal()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_get_db
    with TestClient(app, headers={"X-Demo-Key": "test-demo-key"}) as c:
        yield c
    app.dependency_overrides.clear()
    get_settings.cache_clear()
    reset_embedding_provider()


def test_health(client: TestClient):
    res = client.get("/health")
    assert res.status_code == 200
    assert res.json()["status"] == "ok"


def test_ifs_import_missing_required_column(client: TestClient):
    bad_csv = b"Reference,Summary,Status\n1001,Test issue,OPEN\n"
    res = client.post(
        "/api/tickets/import",
        files={"file": ("bad.csv", bad_csv, "text/csv")},
        data={"import_mode": "SHIFT_START"},
    )
    assert res.status_code == 422
    detail = res.json()["detail"]
    assert "Description" in detail["missing_columns"]
    assert "Item Name" in detail["missing_columns"]


def test_ifs_import_reordered_columns_and_missing_ticket_detection(client: TestClient):
    # Import synthetic shift1 CSV (10 rows)
    rows = [
        "Reference,Date/Time Logged,Priority,Affected Name,Item Name,Category,Status,Summary,SVD Assigned Name,Assigned User Name,Time at Location,Description"
    ]
    rows.append(
        "1266265,12/3/26 3:54 PM,3 - MODERATE,User Zero,Storefront eCommerce,CATALOG INCIDENT,OPEN,Storefront checkout issue,L1.5 Support,Eng One,12/9/26 5:55 AM,Initial details"
    )
    for i in range(1, 10):
        rows.append(
            f"126630{i},12/3/26 4:00 PM,3 - MODERATE,User {i},Storefront eCommerce,INCIDENT,OPEN,Synthetic incident {i},L1.5 Support,Eng One,12/9/26 6:00 AM,Details {i}"
        )
    csv1 = ("\n".join(rows) + "\n").encode("utf-8")

    res1 = client.post(
        "/api/tickets/import",
        files={"file": ("shift1_synthetic.csv", csv1, "text/csv")},
        data={"import_mode": "SHIFT_START"},
    )
    assert res1.status_code == 200
    body1 = res1.json()
    assert body1["created_count"] == 10
    assert body1["missing_flagged_count"] == 0

    # Import a second shift CSV with reordered columns and 9 tickets missing
    second_csv = (
        "Summary,Reference,Description,Status,Date/Time Logged,Priority,Affected Name,Item Name,Category,SVD Assigned Name,Assigned User Name,Time at Location\n"
        "Storefront checkout issue,1266265,Updated details,OPEN,12/3/26 3:54 PM,3 - MODERATE,User Zero,Storefront eCommerce,CATALOG INCIDENT,L1.5 Support,Eng One,12/9/26 5:55 AM\n"
    ).encode("utf-8")

    res2 = client.post(
        "/api/tickets/import",
        files={"file": ("shift2.csv", second_csv, "text/csv")},
        data={"import_mode": "SHIFT_START"},
    )
    assert res2.status_code == 200
    body2 = res2.json()
    assert body2["updated_count"] == 1
    assert body2["missing_flagged_count"] == 9


def test_major_event_and_hybrid_context(client: TestClient, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("SOP_EVENT_CONTEXT_MIN_SCORE", "0.30")
    get_settings.cache_clear()

    ev_res = client.post(
        "/api/events",
        json={
            "title": "SSO access request failing for store",
            "event_type": "Known Issue",
            "affected_item": "Storefront eCommerce",
            "severity": "HIGH",
            "status": "ACTIVE",
            "event_date": "2026-12-09",
            "description": "User still does not have SSO access after approval due to LDAP group sync delay.",
            "created_by": "Eng One",
        },
    )
    assert ev_res.status_code == 200

    t_res = client.post(
        "/api/tickets",
        json={
            "reference": "999001",
            "priority": "2 - HIGH",
            "item_name": "Storefront eCommerce",
            "category": "CATALOG INCIDENT",
            "status": "OPEN",
            "summary": "SSO access request failing for store",
            "assigned_user_name": "Eng One",
            "description": "User still does not have SSO access after approval.",
        },
    )
    assert t_res.status_code == 200
    ticket_id = t_res.json()["id"]

    ctx_res = client.get(f"/api/tickets/{ticket_id}/context")
    assert ctx_res.status_code == 200
    ctx = ctx_res.json()
    assert len(ctx["related_events"]) >= 1
    assert ctx["related_events"][0]["dense_score"] >= 0.30
    assert "SSO" in ctx["related_events"][0]["title"]


def test_historical_dump_and_semantic_clustering(client: TestClient):
    rows = [
        "Reference,Date/Time Logged,Priority,Affected Name,Item Name,Category,Status,Summary,SVD Assigned Name,Assigned User Name,Time at Location,Description"
    ]
    for i in range(1, 6):
        rows.append(f"2000{i},12/1/26,2 - HIGH,U{i},Checkout,INCIDENT,CLOSED,Payment gateway 502 error on checkout,SVD,Eng,12/1/26,Gateway returned 502 timeout")
    for i in range(1, 5):
        rows.append(f"3000{i},12/1/26,3 - MODERATE,U{i},Search,INCIDENT,CLOSED,Product catalog index sync lag,SVD,Eng,12/1/26,Catalog delta job delayed")
    rows.append("T40001,12/1/26,4 - LOW,U9,Access,SERVICE REQUEST,CLOSED,Grant portal role,SVD,Eng,12/1/26,Service request")
    rows.append("50001,12/1/26,4 - LOW,U10,Misc,INCIDENT,CLOSED,Unrelated printer paper jam,SVD,Eng,12/1/26,Office printer jam")
    dump_csv = ("\n".join(rows) + "\n").encode("utf-8")

    res = client.post(
        "/api/tickets/import",
        files={"file": ("synthetic_dump.csv", dump_csv, "text/csv")},
        data={"import_mode": "HISTORICAL_DUMP"},
    )
    assert res.status_code == 200
    body = res.json()
    assert body["total_rows"] == 11
    assert body["created_count"] == 11

    cluster_res = client.post(
        "/api/sops/cluster",
        json={
            "mode": "hybrid",
            "similarity_threshold": 0.65,
            "semantic_weight": 0.7,
            "keyword_weight": 0.3,
            "min_cluster_size": 2,
        },
    )
    assert cluster_res.status_code == 200
    clusters = cluster_res.json()
    assert len(clusters) >= 1
    labels = [c["cluster_label"] for c in clusters]
    assert len(labels) == len(set(labels))
    clustered_total = sum(c["ticket_count"] for c in clusters)
    assert clustered_total < body["total_rows"]


def test_update_ticket_fields_on_reimport(client: TestClient):
    t_res = client.post(
        "/api/tickets",
        json={
            "reference": "1266265",
            "priority": "2 - HIGH",
            "item_name": "H-D.com eCommerce",
            "category": "INCIDENT",
            "status": "OPEN",
            "summary": "Initial Summary",
            "assigned_user_name": "Ajin",
            "description": "Initial description",
        },
    )
    assert t_res.status_code == 200
    tid = t_res.json()["id"]

    csv_bytes = (
        "Reference,Date/Time Logged,Priority,Affected Name,Item Name,Category,Status,Summary,SVD Assigned Name,Assigned User Name,Time at Location,Description\n"
        "1266265,12/3/26 3:54 PM,3 - MODERATE,User,H-D.com eCommerce,INCIDENT,CLOSED,Updated IFS Summary,SVD,Someone,12/9/26,Updated Desc\n"
    ).encode("utf-8")
    imp = client.post(
        "/api/tickets/import",
        files={"file": ("refresh.csv", csv_bytes, "text/csv")},
        data={"import_mode": "HANDOVER_REFRESH"},
    )
    assert imp.status_code == 200

    got = client.get(f"/api/tickets/{tid}").json()
    assert got["summary"] == "Updated IFS Summary"
    assert got["description"] == "Updated Desc"
    assert got["status"] == "CLOSED"


def test_locked_category_and_sop_preserved_on_recluster(client: TestClient):
    cat = client.post("/api/sops/categories", json={"name": "SSO Login Failures", "is_locked": True})
    assert cat.status_code == 200
    sop = client.post(
        "/api/sops",
        json={
            "title": "SSO Reset SOP",
            "domain_item": "All Incidents",
            "category": "INCIDENT",
            "cluster_label": "SSO Login Failures",
            "status": "PUBLISHED",
            "content": "Reset SSO token.",
            "source_ticket_refs": [],
        },
    )
    assert sop.status_code == 200
    assert sop.json()["is_approved"] is False

    app_sop = client.patch(f"/api/sops/{sop.json()['id']}/approve")
    assert app_sop.status_code == 200
    assert app_sop.json()["is_approved"] is True

    # Re-run clustering; locked category & SOP must remain intact
    client.post("/api/sops/cluster")
    clusters = client.get("/api/sops/clusters").json()
    locked = [c for c in clusters if c["cluster_label"] == "SSO Login Failures"]
    assert len(locked) == 1
    assert locked[0]["is_locked"] is True
    assert locked[0]["has_sop"] is True
    assert locked[0]["sop_approved"] is True


def test_pending_approval_ticket_reconsidered_on_higher_threshold(client: TestClient):
    # Create an approved ticket in a locked category
    t1 = client.post(
        "/api/tickets",
        json={
            "reference": "500001",
            "item_name": "H-D.com eCommerce",
            "category": "INCIDENT",
            "status": "CLOSED",
            "summary": "Missing return label for order 111",
            "description": "Customer did not receive return shipping label.",
        },
    ).json()
    # Create an unrelated ticket
    t2 = client.post(
        "/api/tickets",
        json={
            "reference": "500002",
            "item_name": "H-D.com eCommerce",
            "category": "INCIDENT",
            "status": "CLOSED",
            "summary": "LDAP Hybris admin password expired",
            "description": "Cannot login to backoffice due to expired LDAP password.",
        },
    ).json()

    client.post("/api/sops/categories", json={"name": "Return Labels", "is_locked": True})
    client.patch(
        f"/api/sops/tickets/{t1['id']}/cluster",
        json={"cluster_label": "Return Labels"},
    )
    client.patch("/api/sops/categories/approve?cluster_label=Return%20Labels")

    # Run at very low threshold (0.35) -> t2 might match as pending approval
    client.post(
        "/api/sops/cluster",
        json={"mode": "semantic", "similarity_threshold": 0.35, "min_cluster_size": 2},
    )
    # Re-run at strict 0.92 threshold -> t2 (unapproved) must be reconsidered and ejected!
    client.post(
        "/api/sops/cluster",
        json={"mode": "semantic", "similarity_threshold": 0.92, "min_cluster_size": 2},
    )
    got_t2 = client.get(f"/api/tickets/{t2['id']}").json()
    assert got_t2["cluster_label"] is None
    assert got_t2["category_pending_approval"] is False


def test_sop_edit_category_link_and_single_ho_per_shift(client: TestClient):
    client.post("/api/sops/categories", json={"name": "Checkout Errors", "is_locked": False})
    sop = client.post(
        "/api/sops",
        json={
            "title": "Checkout Fix",
            "domain_item": "All Incidents",
            "category": "INCIDENT",
            "cluster_label": None,
            "status": "PUBLISHED",
            "content": "Check cart.",
            "source_ticket_refs": [],
        },
    ).json()
    updated = client.patch(
        f"/api/sops/{sop['id']}",
        json={"cluster_label": "Checkout Errors", "source_ticket_refs": ["7001"]},
    )
    assert updated.status_code == 200
    assert updated.json()["cluster_label"] == "Checkout Errors"

    # Shift HO should not create InvestigationLogs, and shift switch archives Home tickets
    t = client.post(
        "/api/tickets",
        json={
            "reference": "700001",
            "item_name": "H-D.com eCommerce",
            "category": "INCIDENT",
            "status": "OPEN",
            "summary": "Order issue",
            "description": "Details",
        },
    ).json()
    shift = client.get("/api/shifts/active").json()
    fin = client.post(
        f"/api/shifts/{shift['id']}/handover/finalize",
        json={
            "handover_notes": "All good",
            "rows": [{"ticket_id": t["id"], "status": "OPEN", "shift_comments": "Investigating"}],
        },
    )
    assert fin.status_code == 200
    assert len(client.get(f"/api/tickets/{t['id']}").json()["logs"]) == 0

    prep = client.get(f"/api/shifts/{shift['id']}/handover/prepare").json()
    assert prep["already_submitted"] is True
    assert prep["rows"][0]["shift_comments"] == "Investigating"

    # Also verify prepare_handover prefills latest investigation log with type in an active shift
    shift2 = client.get("/api/shifts/active").json()
    t2 = client.post(
        "/api/tickets",
        json={
            "reference": "700002",
            "item_name": "H-D.com eCommerce",
            "category": "INCIDENT",
            "status": "OPEN",
            "summary": "Second order issue",
            "description": "Details",
        },
    ).json()
    client.post(
        f"/api/tickets/{t2['id']}/logs",
        json={"author": "Ajin", "log_type": "Initial Analysis", "content": "Checked logs"},
    )
    prep2 = client.get(f"/api/shifts/{shift2['id']}/handover/prepare").json()
    row_t2 = [r for r in prep2["rows"] if r["ticket_id"] == t2["id"]][0]
    assert row_t2["shift_comments"] == "[Initial Analysis] Checked logs"

    # Start S2 -> Home active tickets cleared
    client.post("/api/shifts/start", json={"shift_code": "S2", "engineer_name": "Lead"})
    active_home = client.get("/api/tickets?is_historical=false").json()
    assert len(active_home) == 0


def test_tasks_endpoint_and_clear_all(client: TestClient):
    res = client.get("/api/events/tasks?pending_only=true")
    assert res.status_code == 200
    assert res.json() == []

    # Safety check: >30 rows mostly CLOSED in SHIFT_START should be blocked
    rows = [
        "Reference,Date/Time Logged,Priority,Affected Name,Item Name,Category,Status,Summary,SVD Assigned Name,Assigned User Name,Time at Location,Description"
    ]
    for i in range(1, 36):
        rows.append(f"600{i},12/1/26,3 - MODERATE,U{i},Storefront,INCIDENT,CLOSED,Old ticket {i},SVD,Eng,12/1/26,Closed desc")
    bulk_closed = ("\n".join(rows) + "\n").encode("utf-8")

    bad_shift = client.post(
        "/api/tickets/import",
        files={"file": ("bulk_closed.csv", bulk_closed, "text/csv")},
        data={"import_mode": "SHIFT_START"},
    )
    assert bad_shift.status_code == 422

    # Clear shift active should preserve historical tickets
    clr_shift = client.delete("/api/tickets/shift-active")
    assert clr_shift.status_code == 200

    clr = client.delete("/api/tickets/all")
    assert clr.status_code == 200
    assert "deleted_tickets" in clr.json()


def test_safe_clear_shift_preserves_closed_logged_and_ho_tickets(client: TestClient):
    # 1. Untouched OPEN ticket (should be hard-deleted on clear_shift_active)
    t_untouched = client.post(
        "/api/tickets",
        json={
            "reference": "800001",
            "item_name": "H-D.com eCommerce",
            "category": "INCIDENT",
            "status": "OPEN",
            "summary": "Untouched ticket",
            "description": "Wrong import",
        },
    ).json()
    # 2. Ticket with InvestigationLog (must be preserved!)
    t_logged = client.post(
        "/api/tickets",
        json={
            "reference": "800002",
            "item_name": "H-D.com eCommerce",
            "category": "INCIDENT",
            "status": "OPEN",
            "summary": "Logged ticket",
            "description": "Has investigation",
        },
    ).json()
    client.post(
        f"/api/tickets/{t_logged['id']}/logs",
        json={"author": "Ajin", "log_type": "Initial Analysis", "content": "Investigated"},
    )
    # 3. Ticket with HO entry in S1, then re-imported in S2 and cleared in S2 (must be preserved!)
    t_ho = client.post(
        "/api/tickets",
        json={
            "reference": "800003",
            "item_name": "H-D.com eCommerce",
            "category": "INCIDENT",
            "status": "OPEN",
            "summary": "HO ticket",
            "description": "In S1 HO",
        },
    ).json()
    s1 = client.get("/api/shifts/active").json()
    client.post(
        f"/api/shifts/{s1['id']}/handover/finalize",
        json={
            "handover_notes": "",
            "rows": [
                {"ticket_id": t_untouched["id"], "status": "OPEN", "shift_comments": "c1"},
                {"ticket_id": t_logged["id"], "status": "OPEN", "shift_comments": "c2"},
                {"ticket_id": t_ho["id"], "status": "CLOSED", "shift_comments": "closed in S1"},
            ],
        },
    )
    # Wait: t_untouched now has an HO entry too! Let's create a fresh untouched one in S2:
    client.post("/api/shifts/start", json={"shift_code": "S2", "engineer_name": "Lead2"})
    t_s2_untouched = client.post(
        "/api/tickets",
        json={
            "reference": "800004",
            "item_name": "H-D.com eCommerce",
            "category": "INCIDENT",
            "status": "OPEN",
            "summary": "S2 wrong import",
            "description": "Should be deleted",
        },
    ).json()
    # Re-import t_ho in S2 (brings it back to is_historical=False)
    csv_bytes = (
        "Reference,Date/Time Logged,Priority,Affected Name,Item Name,Category,Status,Summary,SVD Assigned Name,Assigned User Name,Time at Location,Description\n"
        "800003,12/3/26 3:54 PM,3 - MODERATE,User,H-D.com eCommerce,INCIDENT,OPEN,HO ticket,SVD,Someone,12/9/26,In S1 HO\n"
    ).encode("utf-8")
    client.post(
        "/api/tickets/import",
        files={"file": ("s2.csv", csv_bytes, "text/csv")},
        data={"import_mode": "SHIFT_START"},
    )

    clr_res = client.delete("/api/tickets/shift-active").json()
    assert clr_res["deleted_tickets"] == 1
    assert clr_res["archived_tickets"] >= 1

    # S2 untouched was deleted, S1 HO/logged tickets are preserved!
    assert client.get(f"/api/tickets/{t_s2_untouched['id']}").status_code == 404
    assert client.get(f"/api/tickets/{t_logged['id']}").status_code == 200
    assert client.get(f"/api/tickets/{t_ho['id']}").status_code == 200
    # S1 handover still intact
    s1_ho = client.get(f"/api/shifts/{s1['id']}/handover/prepare").json()
    assert len(s1_ho["rows"]) == 3

    # Switching back to S1 today reuses existing S1 session (no duplicate S1)
    client.post("/api/shifts/start", json={"shift_code": "S1", "engineer_name": "Ajin"})
    shifts = client.get("/api/shifts").json()
    s1_count = sum(1 for s in shifts if s["shift_code"] == "S1")
    assert s1_count == 1
