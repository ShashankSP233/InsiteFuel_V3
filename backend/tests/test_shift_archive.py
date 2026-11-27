import csv
import io
import tempfile
import unittest
import zipfile
from datetime import date
from inspect import signature
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from fastapi import HTTPException

from backend.models.attachment import Attachment
from backend.models.shift import Shift
from backend.models.shift_attachments import ShiftAttachment
from backend.models.sounding import Sounding
from backend.models.transfer import FuelTransfer
from backend.models.transfer_attachment import TransferAttachment
from backend.models.vessel import Vessel
from backend.routes.shift_archive import download_shift_archive
from backend.services.shift_archive_service import ShiftArchiveService


class FakeResult:
    def __init__(self, rows):
        self.rows = rows

    def all(self):
        return self.rows


class FakeDatabase:
    def __init__(
        self,
        vessel,
        shift,
        link,
        attachment,
        transfer=None,
        transfer_link=None,
    ):
        self.vessel = vessel
        self.shift = shift
        self.link = link
        self.attachment = attachment
        self.transfer = transfer
        self.transfer_link = transfer_link

    def scalars(self, statement):
        entity = statement.column_descriptions[0]["entity"]
        if entity is Vessel:
            rows = [self.vessel]
        elif entity is FuelTransfer and self.transfer is not None:
            rows = [self.transfer]
        else:
            rows = []
        return FakeResult(rows)

    def execute(self, statement):
        entities = tuple(
            column["entity"] for column in statement.column_descriptions
        )
        if entities == (Shift, Vessel):
            return FakeResult([(self.shift, self.vessel)])
        if entities == (ShiftAttachment, Attachment):
            rows = [(self.link, self.attachment)] if self.link else []
            return FakeResult(rows)
        if entities == (TransferAttachment, Attachment) and self.transfer_link:
            return FakeResult([(self.transfer_link, self.attachment)])
        if entities in {
            (Sounding, Attachment),
            (TransferAttachment, Attachment),
        }:
            return FakeResult([])
        raise AssertionError(f"Unexpected query: {entities}")


class ShiftArchiveTests(unittest.TestCase):
    def test_archive_has_shift_csv_and_linked_attachment(self):
        with tempfile.TemporaryDirectory() as directory:
            attachment_path = Path(directory) / "sounding.png"
            attachment_path.write_bytes(b"image-bytes")
            vessel = SimpleNamespace(id=12, name="Vessel One")
            shift = SimpleNamespace(
                id=35,
                vessel_id=vessel.id,
                shift_date=date(2026, 11, 5),
                shift_name="MORNING",
                status="CLOSED",
                source="MANUAL",
            )
            attachment = SimpleNamespace(
                id=81,
                storage_path=str(attachment_path),
                original_filename="sounding.png",
            )
            link = SimpleNamespace(
                shift_id=shift.id,
                attachment_id=attachment.id,
                attachment_type="SOUNDING",
            )
            db = FakeDatabase(vessel, shift, link, attachment)

            with patch(
                "backend.services.shift_archive_service.ShiftFuelReportService.get_rows",
                return_value=[
                    {
                        "shift_date": shift.shift_date,
                        "shift_name": shift.shift_name,
                        "remarks": "=1+1",
                    }
                ],
            ):
                result = ShiftArchiveService.create_archive(
                    db,
                    from_date=shift.shift_date,
                    to_date=shift.shift_date,
                    vessel_ids=[vessel.id],
                )

            with zipfile.ZipFile(result) as archive:
                self.assertEqual(
                    set(archive.namelist()),
                    {
                        "Vessel One/2026-11-05_MORNING/shift_details.csv",
                        "Vessel One/2026-11-05_MORNING/sounding.png",
                    },
                )
                self.assertEqual(
                    archive.read(
                        "Vessel One/2026-11-05_MORNING/sounding.png"
                    ),
                    b"image-bytes",
                )
                csv_content = archive.read(
                    "Vessel One/2026-11-05_MORNING/shift_details.csv"
                ).decode("utf-8-sig")
                rows = list(csv.DictReader(io.StringIO(csv_content)))
                self.assertEqual(len(rows), 1)
                self.assertEqual(rows[0]["Shift ID"], str(shift.id))
                self.assertEqual(rows[0]["Shift Status"], "CLOSED")
                self.assertEqual(rows[0]["Remarks"], "'=1+1")

    def test_transfer_attachment_is_added_to_its_selected_shift(self):
        with tempfile.TemporaryDirectory() as directory:
            attachment_path = Path(directory) / "transfer.pdf"
            attachment_path.write_bytes(b"transfer-bytes")
            vessel = SimpleNamespace(id=12, name="Vessel One")
            shift = SimpleNamespace(
                id=35,
                vessel_id=vessel.id,
                shift_date=date(2026, 11, 5),
                shift_name="MORNING",
                status="CLOSED",
                source="MANUAL",
            )
            attachment = SimpleNamespace(
                id=82,
                storage_path=str(attachment_path),
                original_filename="transfer.pdf",
            )
            transfer = SimpleNamespace(
                id=51,
                from_shift_id=shift.id,
                to_shift_id=99,
            )
            transfer_link = SimpleNamespace(
                transfer_id=transfer.id,
                attachment_id=attachment.id,
            )
            db = FakeDatabase(
                vessel,
                shift,
                None,
                attachment,
                transfer=transfer,
                transfer_link=transfer_link,
            )

            with patch(
                "backend.services.shift_archive_service.ShiftFuelReportService.get_rows",
                return_value=[],
            ):
                result = ShiftArchiveService.create_archive(
                    db,
                    from_date=shift.shift_date,
                    to_date=shift.shift_date,
                    vessel_ids=[vessel.id],
                )

            with zipfile.ZipFile(result) as archive:
                self.assertIn(
                    "Vessel One/2026-11-05_MORNING/transfer.pdf",
                    archive.namelist(),
                )
                self.assertEqual(
                    archive.read(
                        "Vessel One/2026-11-05_MORNING/transfer.pdf"
                    ),
                    b"transfer-bytes",
                )

    def test_invalid_archive_path_components_are_safe(self):
        self.assertEqual(
            ShiftArchiveService._safe_component("../vessel\\name", "fallback"),
            "_vessel_name",
        )
        self.assertEqual(
            ShiftArchiveService._safe_component("CON", "fallback"),
            "_CON",
        )

    def test_shift_archive_endpoint_requires_admin(self):
        authorize = signature(download_shift_archive).parameters[
            "current_user"
        ].default.dependency
        with self.assertRaises(HTTPException) as error:
            authorize(current_user=SimpleNamespace(role="MANAGER"))
        self.assertEqual(error.exception.status_code, 403)


if __name__ == "__main__":
    unittest.main()
