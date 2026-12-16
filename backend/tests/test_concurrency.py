"""
Row-locking behaviour that SQLite cannot exercise.

Runs only when INSITEFUEL_TEST_DATABASE_URL points at a disposable PostgreSQL
database: the test creates every table there and drops them afterwards.
Never point it at a real InsiteFuel database.
"""
import os
import threading
import unittest
from datetime import date

from sqlalchemy import create_engine, func, select
from sqlalchemy.orm import sessionmaker

import backend.models  # noqa: F401
from backend.database import Base
from backend.models.fuel import FuelTransaction
from backend.models.project import Project
from backend.models.transfer import TransferStatus
from backend.models.user import User
from backend.models.vessel import Vessel
from backend.services.fuel_service import FuelService
from backend.services.transfer_service import TransferService
from backend.tests.support import dec

TEST_URL = os.environ.get("INSITEFUEL_TEST_DATABASE_URL")


@unittest.skipUnless(TEST_URL, "set INSITEFUEL_TEST_DATABASE_URL to a disposable PostgreSQL database")
class ConcurrentTransferApprovalTest(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine(TEST_URL)
        Base.metadata.drop_all(self.engine)
        Base.metadata.create_all(self.engine)
        self.Session = sessionmaker(bind=self.engine, autoflush=False)
        with self.Session() as db:
            project = Project(name="P", code="P", is_active=True)
            user = User(username="approver", password_hash="x", role="ADMIN")
            db.add_all([project, user])
            db.flush()
            self.user_id = user.id
            ids = [
                Vessel(project_id=project.id, name=name, code=name[0], vessel_type="Barge",
                       is_active=True, fuel_threshold_litres=dec(0))
                for name in ("Alpha", "Bravo")
            ]
            db.add_all(ids)
            db.flush()
            shifts = [
                FuelService.establish_initial_opening_fuel(db, vessel.id, date(2026, 12, 1), dec(1000), user.id)
                for vessel in ids
            ]
            transfer = TransferService.initiate_transfer(
                db, ids[0].id, shifts[0].id, ids[1].id, shifts[1].id, dec(200), user.id,
            )
            TransferService.confirm_receiving(db, transfer.id, dec(190), user.id)
            TransferService.submit_for_manager_review(db, transfer.id, user.id)
            db.commit()
            self.transfer_id = transfer.id

    def tearDown(self):
        Base.metadata.drop_all(self.engine)
        self.engine.dispose()

    def test_two_simultaneous_approvals_post_the_ledger_once(self):
        barrier = threading.Barrier(2)
        outcomes: list[str] = []

        def approve():
            with self.Session() as db:
                # Warm the identity map with the pre-approval state, as a
                # request that read the transfer earlier would have.
                db.get(backend.models.FuelTransfer, self.transfer_id)
                barrier.wait()
                try:
                    TransferService.approve_transfer(db, self.transfer_id, self.user_id)
                    db.commit()
                    outcomes.append("approved")
                except ValueError:
                    db.rollback()
                    outcomes.append("refused")

        threads = [threading.Thread(target=approve) for _ in range(2)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(timeout=30)

        self.assertEqual(sorted(outcomes), ["approved", "refused"])
        with self.Session() as db:
            out_rows = db.scalar(
                select(func.count(FuelTransaction.id)).where(
                    FuelTransaction.reference_type == "TRANSFER",
                    FuelTransaction.reference_id == self.transfer_id,
                    FuelTransaction.transaction_type == "TRANSFER_OUT",
                )
            )
            status = db.get(backend.models.FuelTransfer, self.transfer_id).status
        self.assertEqual(out_rows, 1)
        self.assertEqual(status, TransferStatus.BALANCES_UPDATED.value)


if __name__ == "__main__":
    unittest.main()
