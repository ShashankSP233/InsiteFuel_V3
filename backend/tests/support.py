"""
Shared fixtures for service tests that run against in-memory SQLite.

SQLite ignores SELECT ... FOR UPDATE, so these tests cover business rules,
not locking. Locking is covered by test_concurrency.py against PostgreSQL.
"""
import unittest
from decimal import Decimal

from sqlalchemy import create_engine
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import sessionmaker

import backend.models  # noqa: F401  (registers every table on Base.metadata)
from backend.database import Base
from backend.models.user import User
from backend.models.vessel import Vessel


@compiles(JSONB, "sqlite")
def _jsonb_as_json_on_sqlite(type_, compiler, **kw):
    return "JSON"


def dec(value) -> Decimal:
    return Decimal(str(value))


class SqliteTestCase(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite://")
        Base.metadata.create_all(self.engine)
        self.db = sessionmaker(bind=self.engine, autoflush=False)()

    def tearDown(self):
        self.db.close()
        self.engine.dispose()

    def make_user(self, username="tester", role="ADMIN") -> User:
        user = User(username=username, password_hash="x", role=role, full_name=username.title())
        self.db.add(user)
        self.db.flush()
        return user

    def make_vessel(self, name="Alpha", code="A1", vessel_type="Dredger", project_id=1) -> int:
        vessel = Vessel(
            project_id=project_id, name=name, code=code, vessel_type=vessel_type,
            is_active=True, fuel_threshold_litres=dec(0),
        )
        self.db.add(vessel)
        self.db.flush()
        return vessel.id
