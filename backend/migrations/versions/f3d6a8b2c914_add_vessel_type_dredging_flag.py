"""add vessel type dredging flag

Purely additive: one nullable column on ``vessel_types``. NULL (every
existing row) keeps today's rule: only the type named exactly "Dredger"
needs advancement and dredging hours before a shift closes. An admin can
set the flag per type from Masters; no existing row is changed.

Revision ID: f3d6a8b2c914
Revises: e5b19c3a7d40
Create Date: 2026-12-16 23:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "f3d6a8b2c914"
down_revision: Union[str, Sequence[str], None] = "e5b19c3a7d40"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "vessel_types",
        sa.Column("requires_dredging_data", sa.Boolean(), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("vessel_types", "requires_dredging_data")
