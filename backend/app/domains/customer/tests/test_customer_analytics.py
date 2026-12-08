import uuid
from decimal import Decimal
import httpx
from fastapi import status
from sqlalchemy import delete, select

from backend.app.core.database import SessionLocal
from backend.app.domains.auth.models import Role, User
from backend.app.domains.auth.schemas import LoginRequest, UserCreate
from backend.app.domains.auth.services import AuthService
from backend.app.domains.customer.models import (
    AddressType,
    Contact,
    Customer,
    CustomerAddress,
    CustomerStatus,
    CustomerType,
)
from backend.app.domains.quotes.models import Quote, QuoteStatus
from backend.app.main import app


async def _register_with_role(db, email: str, role_name: str, password: str) -> User:
    auth_service = AuthService(db)
    user = await auth_service.register_user(
        UserCreate(
            email=email,
            first_name="Test",
            last_name="User",
            username=email.split("@")[0],
            password=password,
            confirm_password=password,
        )
    )
    await db.flush()
    role = (await db.execute(select(Role).where(Role.name == role_name))).scalars().first()
    assert role is not None, f"Missing seeded role {role_name}"
    user = await auth_service.user_repo.get_by_id(user.id)
    user.roles = [role]
    db.add(user)
    await db.commit()
    return user


async def run_analytics_tests():
    print("\nRunning Customer Analytics end-to-end tests...")
    suffix = uuid.uuid4().hex[:8]
    password = "Password123!"
    rep_email = f"anl_rep_{suffix}@cpq.com"
    exec_email = f"anl_exec_{suffix}@cpq.com"
    industry_tag = f"AnlTestInd_{suffix}"

    created_user_ids = []
    created_customer_ids = []
    created_quote_ids = []

    try:
        async with SessionLocal() as db:
            rep_user = await _register_with_role(db, rep_email, "Sales Representative", password)
            exec_user = await _register_with_role(db, exec_email, "Executive", password)
            created_user_ids.extend([rep_user.id, exec_user.id])

            auth_service = AuthService(db)
            rep_token = (await auth_service.authenticate(LoginRequest(email=rep_email, password=password))).access_token
            exec_token = (await auth_service.authenticate(LoginRequest(email=exec_email, password=password))).access_token
            await db.commit()

            # Create two customers in a unique industry so assertions are deterministic
            cust_active = Customer(
                tenant_id=exec_user.id,
                customer_number=f"ANL-A-{suffix}",
                legal_name=f"Analytics Active {suffix}",
                display_name=f"Analytics Active {suffix}",
                customer_type=CustomerType.BUSINESS.value,
                industry=industry_tag,
                status=CustomerStatus.ACTIVE.value,
                created_by=exec_user.id,
                updated_by=exec_user.id,
            )
            cust_prospect = Customer(
                tenant_id=exec_user.id,
                customer_number=f"ANL-P-{suffix}",
                legal_name=f"Analytics Prospect {suffix}",
                display_name=f"Analytics Prospect {suffix}",
                customer_type=CustomerType.INDIVIDUAL.value,
                industry=industry_tag,
                status=CustomerStatus.PROSPECT.value,
                created_by=exec_user.id,
                updated_by=exec_user.id,
            )
            db.add_all([cust_active, cust_prospect])
            await db.flush()
            created_customer_ids.extend([cust_active.id, cust_prospect.id])

            # Add contact on active customer only (50% coverage) + address on both
            contact = Contact(
                customer_id=cust_active.id,
                first_name="Jane",
                last_name="Doe",
                email=f"jane_{suffix}@example.com",
                is_primary=True,
            )
            addr1 = CustomerAddress(
                customer_id=cust_active.id,
                address_type=AddressType.BILLING.value,
                line1="100 Main St",
                city="Austin",
                state="TX",
                postal_code="78701",
                country="United States",
                is_primary=True,
            )
            addr2 = CustomerAddress(
                customer_id=cust_prospect.id,
                address_type=AddressType.BILLING.value,
                line1="200 Queen St",
                city="Toronto",
                state="ON",
                postal_code="M5H 2N2",
                country="Canada",
                is_primary=True,
            )
            db.add_all([contact, addr1, addr2])

            # Create 1 ACCEPTED quote ($12,500) on active customer and 1 DRAFT quote ($5,000) on prospect
            q_won = Quote(
                quote_number=f"Q-ANL-W-{suffix}",
                version=1,
                title="Won Enterprise Deal",
                status=QuoteStatus.ACCEPTED.value,
                currency="USD",
                subtotal=Decimal("12500.00"),
                total_amount=Decimal("12500.00"),
                margin_percentage=Decimal("25.00"),
                customer_id=cust_active.id,
                created_by_id=exec_user.id,
            )
            q_open = Quote(
                quote_number=f"Q-ANL-O-{suffix}",
                version=1,
                title="Open Prospect Deal",
                status=QuoteStatus.DRAFT.value,
                currency="USD",
                subtotal=Decimal("5000.00"),
                total_amount=Decimal("5000.00"),
                margin_percentage=Decimal("20.00"),
                customer_id=cust_prospect.id,
                created_by_id=exec_user.id,
            )
            db.add_all([q_won, q_open])
            await db.flush()
            created_quote_ids.extend([q_won.id, q_open.id])
            await db.commit()

        rep_headers = {"Authorization": f"Bearer {rep_token}"}
        exec_headers = {"Authorization": f"Bearer {exec_token}"}

        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            # 1. RBAC: Sales Rep cannot access customer analytics or export
            res_rep = await client.get("/api/v1/customers/analytics", headers=rep_headers)
            assert res_rep.status_code == status.HTTP_403_FORBIDDEN

            res_rep_exp = await client.get("/api/v1/customers/analytics/export", headers=rep_headers)
            assert res_rep_exp.status_code == status.HTTP_403_FORBIDDEN

            # 2. Executive gets real aggregated metrics scoped by industry filter
            res_exec = await client.get(
                f"/api/v1/customers/analytics?industry={industry_tag}",
                headers=exec_headers,
            )
            assert res_exec.status_code == status.HTTP_200_OK
            payload = res_exec.json()

            assert payload["total_customers"] == 2
            assert payload["active_customers"] == 1
            assert payload["prospect_customers"] == 1
            assert payload["total_contacts"] == 1
            assert payload["customers_with_contacts"] == 1
            assert payload["contact_coverage_percent"] == 50.0
            assert payload["total_won_revenue"] == 12500.0
            assert payload["total_open_pipeline"] == 5000.0
            assert payload["total_quotes_count"] == 2
            assert payload["quote_win_rate_percent"] == 100.0
            assert payload["average_deal_size"] == 12500.0
            assert industry_tag in payload["available_industries"]
            assert len(payload["top_customers"]) == 2
            assert payload["top_customers"][0]["id"] == cust_active.id
            assert payload["top_customers"][0]["won_revenue"] == 12500.0
            assert len(payload["attention_accounts"]) == 1
            assert payload["attention_accounts"][0]["id"] == cust_prospect.id
            countries = {c["country"]: c["customer_count"] for c in payload["by_country"]}
            assert countries == {"United States": 1, "Canada": 1}

            # 3. Combined status filter narrows cohort
            res_active = await client.get(
                f"/api/v1/customers/analytics?industry={industry_tag}&status=ACTIVE",
                headers=exec_headers,
            )
            assert res_active.status_code == status.HTTP_200_OK
            active_payload = res_active.json()
            assert active_payload["total_customers"] == 1
            assert active_payload["total_won_revenue"] == 12500.0
            assert active_payload["total_open_pipeline"] == 0.0

            # 4. CSV export returns real CSV rows
            res_csv = await client.get(
                f"/api/v1/customers/analytics/export?industry={industry_tag}",
                headers=exec_headers,
            )
            assert res_csv.status_code == status.HTTP_200_OK
            assert "text/csv" in res_csv.headers["content-type"]
            csv_lines = res_csv.text.strip().splitlines()
            assert len(csv_lines) == 3  # header + 2 customers
            assert f"ANL-A-{suffix}" in res_csv.text
            assert f"ANL-P-{suffix}" in res_csv.text

        print("   OK: Customer Analytics RBAC, aggregations, filters, and CSV export passed")
    finally:
        async with SessionLocal() as db:
            if created_quote_ids:
                await db.execute(delete(Quote).where(Quote.id.in_(created_quote_ids)))
            if created_customer_ids:
                await db.execute(delete(Customer).where(Customer.id.in_(created_customer_ids)))
            if created_user_ids:
                await db.execute(delete(User).where(User.id.in_(created_user_ids)))
            await db.commit()
