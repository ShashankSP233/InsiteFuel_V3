"""add admin-managed vessel types

Revision ID: b3e8d41c7a92
Revises: c7d2a184e95f
Create Date: 2026-12-16 10:00:00.000000

"""
from datetime import datetime, timedelta, timezone
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "b3e8d41c7a92"
down_revision: Union[str, Sequence[str], None] = "c7d2a184e95f"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


# The list that used to be hard-coded in the app.
DEFAULT_TYPES = [
    "Dredger",
    "Tug Boat",
    "Survey Boat",
    "House Boat",
    "Wooden Boat",
    "Steel Boat",
    "Fiber Boat",
    "Dredge Pump Boat",
    "Tanker",
    "Hopper Barge",
    "Pontoon",
    "Land Equipment",
]


def upgrade() -> None:
    vessel_types = op.create_table(
        "vessel_types",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("name", sa.String(length=50), nullable=False),
        sa.Column("is_active", sa.Boolean(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("name", name="uq_vessel_types_name"),
    )

    # Keep any type already stored on a vessel so no vessel is left with an
    # unknown type.
    bind = op.get_bind()
    existing = [
        row[0]
        for row in bind.execute(
            sa.text(
                "SELECT DISTINCT vessel_type FROM vessels "
                "WHERE vessel_type IS NOT NULL AND vessel_type <> ''"
            )
        )
    ]

    names: list[str] = []
    seen: set[str] = set()
    for name in DEFAULT_TYPES + sorted(existing):
        if name.lower() not in seen:
            seen.add(name.lower())
            names.append(name)

    now = datetime.now(timezone(timedelta(hours=5, minutes=30)))
    op.bulk_insert(
        vessel_types,
        [
            {"name": name, "is_active": True, "created_at": now, "updated_at": now}
            for name in names
        ],
    )


def downgrade() -> None:
    op.drop_table("vessel_types")
