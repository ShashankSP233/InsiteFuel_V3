"""add transfer void columns

Purely additive: three nullable columns on ``transfers``. Existing rows are
not touched (they simply have NULL in the new columns), so upgrading a
production database changes no existing data.

Revision ID: d4a7c2e91f30
Revises: b3e8d41c7a92
Create Date: 2026-12-16 18:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "d4a7c2e91f30"
down_revision: Union[str, Sequence[str], None] = "b3e8d41c7a92"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "transfers",
        sa.Column("voided_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column(
        "transfers",
        sa.Column("voided_by_user_id", sa.Integer(), nullable=True),
    )
    op.add_column(
        "transfers",
        sa.Column("void_reason", sa.String(length=1000), nullable=True),
    )
    op.create_foreign_key(
        "fk_transfers_voided_by_user_id_users",
        "transfers",
        "users",
        ["voided_by_user_id"],
        ["id"],
    )


def downgrade() -> None:
    op.drop_constraint(
        "fk_transfers_voided_by_user_id_users", "transfers", type_="foreignkey"
    )
    op.drop_column("transfers", "void_reason")
    op.drop_column("transfers", "voided_by_user_id")
    op.drop_column("transfers", "voided_at")
