"""How quantities are written in exports: always two decimal places."""
from decimal import ROUND_HALF_UP, Decimal

CENTS = Decimal("0.01")


def two_dp(value) -> str:
    """1470 -> "1470.00", Decimal("7.505") -> "7.51". Stored values are not changed."""
    return str(Decimal(str(value)).quantize(CENTS, rounding=ROUND_HALF_UP))
