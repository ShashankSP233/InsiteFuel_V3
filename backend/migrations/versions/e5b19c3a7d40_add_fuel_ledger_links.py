"""add fuel ledger links

Purely additive: two nullable, indexed columns on ``fuel_transactions``.

- ``transfer_id``: the transfer a ledger row belongs to. Filled for rows
  written from now on; older rows keep NULL and are still traced through
  their reference_type / reference_id, exactly as before.
- ``reverses_transaction_id``: set on a reversal row, pointing at the row it
  cancels. A reversal has the same type and quantity as that row and the
  opposite effect. Older rows keep NULL, which means "not a reversal", so
  every existing row keeps exactly the effect it had.

No existing row is updated, so upgrading a production database changes no
existing data and no balance.

Revision ID: e5b19c3a7d40
Revises: d4a7c2e91f30
Create Date: 2026-12-16 21:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "e5b19c3a7d40"
down_revision: Union[str, Sequence[str], None] = "d4a7c2e91f30"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "fuel_transactions",
        sa.Column("transfer_id", sa.Integer(), nullable=True),
    )
    op.add_column(
        "fuel_transactions",
        sa.Column("reverses_transaction_id", sa.Integer(), nullable=True),
    )
    op.create_foreign_key(
        "fk_fuel_transactions_transfer_id_transfers",
        "fuel_transactions",
        "transfers",
        ["transfer_id"],
        ["id"],
    )
    op.create_foreign_key(
        "fk_fuel_transactions_reverses_transaction_id",
        "fuel_transactions",
        "fuel_transactions",
        ["reverses_transaction_id"],
        ["id"],
    )
    op.create_index(
        "ix_fuel_transactions_transfer_id", "fuel_transactions", ["transfer_id"]
    )
    op.create_index(
        "ix_fuel_transactions_reverses_transaction_id",
        "fuel_transactions",
        ["reverses_transaction_id"],
        unique=True,
    )


def downgrade() -> None:
    op.drop_index(
        "ix_fuel_transactions_reverses_transaction_id", table_name="fuel_transactions"
    )
    op.drop_index("ix_fuel_transactions_transfer_id", table_name="fuel_transactions")
    op.drop_constraint(
        "fk_fuel_transactions_reverses_transaction_id",
        "fuel_transactions",
        type_="foreignkey",
    )
    op.drop_constraint(
        "fk_fuel_transactions_transfer_id_transfers",
        "fuel_transactions",
        type_="foreignkey",
    )
    op.drop_column("fuel_transactions", "reverses_transaction_id")
    op.drop_column("fuel_transactions", "transfer_id")
