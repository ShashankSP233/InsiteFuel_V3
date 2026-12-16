import csv
import io
import re
from collections import Counter
from datetime import date, datetime
from decimal import Decimal
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from backend.models.attachment import Attachment
from backend.models.shift import Shift
from backend.models.shift_attachments import ShiftAttachment
from backend.models.sounding import Sounding
from backend.models.transfer import FuelTransfer
from backend.models.transfer_attachment import TransferAttachment
from backend.models.vessel import Vessel
from backend.services.shift_fuel_report_service import ShiftFuelReportService
from backend.services.attachment_service import attachment_file_path
from backend.services.number_format import two_dp


SHIFT_DETAIL_COLUMNS = [
    ("Shift ID", "shift_id"),
    ("Shift Status", "status"),
    ("Shift Source", "source"),
    ("Vessel Name", "vessel_name"),
    ("Shift Date", "shift_date"),
    ("Shift Name", "shift_name"),
    ("Fuel Received Quantity (L)", "fuel_received_quantity"),
    ("Fuel Received From", "fuel_received_from"),
    ("Main Engine Start Time", "main_engine_start_time"),
    ("Main Engine Close Time", "main_engine_close_time"),
    ("Main Engine Total Running H/R", "main_engine_running_hours"),
    ("Main Engine Consumption (L)", "main_engine_consumption"),
    ("AUX Engine Start Time", "aux_engine_start_time"),
    ("AUX Engine Close Time", "aux_engine_close_time"),
    ("AUX Engine Total Running H/R", "aux_engine_running_hours"),
    ("AUX Engine Consumption (L)", "aux_engine_consumption"),
    ("DG Start Time", "dg_start_time"),
    ("DG Close Time", "dg_close_time"),
    ("DG Total Running H/R", "dg_running_hours"),
    ("DG Consumption (L)", "dg_consumption"),
    ("Total F.O Consumption of the Vessel (L)", "total_vessel_fo_consumption"),
    ("Transfer Out (L)", "transfer_out_quantity"),
    ("Transfer Out Vessel", "transfer_out_vessels"),
    ("Transfer In (L)", "transfer_in_quantity"),
    ("Transfer In Vessel", "transfer_in_vessels"),
    ("Opening Fuel (L)", "opening_fuel"),
    ("Closing Fuel (L)", "closing_fuel"),
    ("Advancement (m)", "advancement_m"),
    ("Dredging Hours", "dredging_hours"),
    ("Sounding / Fuel Level (L)", "sounding_fuel_level_litres"),
    ("Remarks", "remarks"),
]


class ShiftArchiveService:
    @staticmethod
    def _safe_component(value: str, fallback: str) -> str:
        component = re.sub(
            r'[<>:"/\\|?*\x00-\x1f]',
            "_",
            value,
        ).strip(" .")
        if not component or component in {".", ".."}:
            component = fallback
        if component.upper().split(".")[0] in {
            "CON", "PRN", "AUX", "NUL",
            *(f"COM{number}" for number in range(1, 10)),
            *(f"LPT{number}" for number in range(1, 10)),
        }:
            component = f"_{component}"
        return component[:150]

    @staticmethod
    def _csv_value(value) -> str:
        if value is None:
            return ""
        if isinstance(value, (date, datetime)):
            text = value.isoformat()
        elif isinstance(value, Decimal):
            text = two_dp(value)
        else:
            text = str(value)
        if text.startswith(("=", "+", "-", "@", "\t", "\r")):
            return f"'{text}"
        return text

    @staticmethod
    def _unique_archive_path(path: str, used_paths: set[str]) -> str:
        if path not in used_paths:
            used_paths.add(path)
            return path
        folder, separator, filename = path.rpartition("/")
        stem, extension = Path(filename).stem, Path(filename).suffix
        duplicate = 2
        while True:
            candidate_name = f"{stem} ({duplicate}){extension}"
            candidate = f"{folder}{separator}{candidate_name}"
            if candidate not in used_paths:
                used_paths.add(candidate)
                return candidate
            duplicate += 1

    @staticmethod
    def create_archive(
        db: Session,
        *,
        from_date: date,
        to_date: date,
        vessel_ids: list[int],
    ) -> io.BytesIO:
        if from_date > to_date:
            raise ValueError("From date cannot be later than To date.")
        selected_ids = list(dict.fromkeys(vessel_ids))
        if not selected_ids:
            raise ValueError("Select at least one vessel.")

        vessels = db.scalars(
            select(Vessel).where(Vessel.id.in_(selected_ids))
        ).all()
        vessels_by_id = {vessel.id: vessel for vessel in vessels}
        if len(vessels_by_id) != len(selected_ids):
            raise ValueError("One or more selected vessels do not exist.")

        shift_rows = db.execute(
            select(Shift, Vessel)
            .join(Vessel, Vessel.id == Shift.vessel_id)
            .where(
                Shift.vessel_id.in_(selected_ids),
                Shift.shift_date >= from_date,
                Shift.shift_date <= to_date,
            )
            .order_by(
                Vessel.name.asc(),
                Shift.shift_date.asc(),
                Shift.shift_name.asc(),
                Shift.id.asc(),
            )
        ).all()
        if not shift_rows:
            raise LookupError("No shifts found for the selected vessels and dates.")

        shifts = [shift for shift, _ in shift_rows]
        shift_ids = [shift.id for shift in shifts]
        exported_vessels = {
            vessel.id: vessel
            for _, vessel in shift_rows
        }
        safe_vessel_names = {
            vessel_id: ShiftArchiveService._safe_component(
                vessel.name,
                f"Vessel {vessel.id}",
            )
            for vessel_id, vessel in exported_vessels.items()
        }
        vessel_name_counts = Counter(safe_vessel_names.values())
        shift_paths: dict[int, str] = {}
        used_shift_folders: set[str] = set()
        for shift, vessel in shift_rows:
            vessel_folder = safe_vessel_names[vessel.id]
            if vessel_name_counts[vessel_folder] > 1:
                vessel_folder = f"{vessel_folder} [{vessel.id}]"
            shift_label = (
                f"{shift.shift_date}_{shift.shift_name}"
                if shift.shift_name
                else f"{shift.shift_date}_SHIFT_{shift.id}"
            )
            shift_folder = ShiftArchiveService._safe_component(
                shift_label,
                f"Shift {shift.id}",
            )
            shift_path = f"{vessel_folder}/{shift_folder}"
            if shift_path in used_shift_folders:
                shift_path = f"{shift_path} [{shift.id}]"
            used_shift_folders.add(shift_path)
            shift_paths[shift.id] = shift_path

        report_rows_by_vessel: dict[int, dict[tuple[date, str | None], dict]] = {}
        for vessel_id in selected_ids:
            report_rows = ShiftFuelReportService.get_rows(
                db,
                from_date=from_date,
                to_date=to_date,
                vessel_id=vessel_id,
            )
            report_rows_by_vessel[vessel_id] = {
                (row["shift_date"], row["shift_name"]): row for row in report_rows
            }

        output = io.BytesIO()
        used_paths: set[str] = set()
        written_attachments: set[tuple[int, int]] = set()
        with ZipFile(output, "w", compression=ZIP_DEFLATED) as archive:
            for shift, vessel in shift_rows:
                details = report_rows_by_vessel[shift.vessel_id].get(
                    (shift.shift_date, shift.shift_name),
                    {},
                )
                details = {
                    **details,
                    "shift_id": shift.id,
                    "status": shift.status,
                    "source": shift.source,
                }
                csv_output = io.StringIO(newline="")
                writer = csv.writer(csv_output)
                writer.writerow([header for header, _ in SHIFT_DETAIL_COLUMNS])
                writer.writerow(
                    [
                        ShiftArchiveService._csv_value(details.get(field))
                        for _, field in SHIFT_DETAIL_COLUMNS
                    ]
                )
                csv_path = ShiftArchiveService._unique_archive_path(
                    f"{shift_paths[shift.id]}/shift_details.csv",
                    used_paths,
                )
                archive.writestr(csv_path, "\ufeff" + csv_output.getvalue())

            def add_attachment(shift_id: int, attachment: Attachment) -> None:
                key = (shift_id, attachment.id)
                if shift_id not in shift_paths or key in written_attachments:
                    return
                attachment_path = attachment_file_path(attachment)
                content = attachment_path.read_bytes()
                filename = ShiftArchiveService._safe_component(
                    attachment.original_filename,
                    f"attachment_{attachment.id}",
                )
                archive_path = ShiftArchiveService._unique_archive_path(
                    f"{shift_paths[shift_id]}/{filename}",
                    used_paths,
                )
                archive.writestr(archive_path, content)
                written_attachments.add(key)

            shift_attachment_rows = db.execute(
                select(ShiftAttachment, Attachment)
                .join(Attachment, Attachment.id == ShiftAttachment.attachment_id)
                .where(ShiftAttachment.shift_id.in_(shift_ids))
            ).all()
            for link, attachment in shift_attachment_rows:
                add_attachment(link.shift_id, attachment)

            sounding_rows = db.execute(
                select(Sounding, Attachment)
                .join(Attachment, Attachment.id == Sounding.attachment_id)
                .where(Sounding.shift_id.in_(shift_ids))
            ).all()
            for sounding, attachment in sounding_rows:
                add_attachment(sounding.shift_id, attachment)

            transfers = db.scalars(
                select(FuelTransfer).where(
                    or_(
                        FuelTransfer.from_shift_id.in_(shift_ids),
                        FuelTransfer.to_shift_id.in_(shift_ids),
                    )
                )
            ).all()
            if transfers:
                transfer_ids = [transfer.id for transfer in transfers]
                transfers_by_id = {transfer.id: transfer for transfer in transfers}
                transfer_attachment_rows = db.execute(
                    select(TransferAttachment, Attachment)
                    .join(
                        Attachment,
                        Attachment.id == TransferAttachment.attachment_id,
                    )
                    .where(TransferAttachment.transfer_id.in_(transfer_ids))
                ).all()
                for link, attachment in transfer_attachment_rows:
                    transfer = transfers_by_id[link.transfer_id]
                    add_attachment(transfer.from_shift_id, attachment)
                    add_attachment(transfer.to_shift_id, attachment)

        output.seek(0)
        return output
