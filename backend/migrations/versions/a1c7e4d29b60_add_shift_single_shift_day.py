"""add shift single_shift_day

Purely additive: one nullable column on ``shifts``. It is set on a MORNING
shift to say no evening shift is worked that day; closing that morning then
records an empty, closed evening so the shift chain stays continuous. NULL
(every existing row) means an ordinary day. No existing row is changed.

Revision ID: a1c7e4d29b60
Revises: f3d6a8b2c914
Create Date: 2026-12-17 10:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "a1c7e4d29b60"
down_revision: Union[str, Sequence[str], None] = "f3d6a8b2c914"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "shifts",
        sa.Column("single_shift_day", sa.Boolean(), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("shifts", "single_shift_day")
