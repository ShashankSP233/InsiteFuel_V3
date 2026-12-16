"""Exports write quantities with two decimals and never change ids."""
import unittest
from decimal import Decimal

from backend.services.export_service import ExportService
from backend.services.number_format import two_dp


class TwoDecimalsTest(unittest.TestCase):
    def test_two_decimals_half_up(self):
        self.assertEqual(two_dp(Decimal("1470")), "1470.00")
        self.assertEqual(two_dp(Decimal("7.5")), "7.50")
        self.assertEqual(two_dp(Decimal("7.505")), "7.51")
        self.assertEqual(two_dp(Decimal("7.504")), "7.50")
        self.assertEqual(two_dp(Decimal("-0.005")), "-0.01")
        self.assertEqual(two_dp("30"), "30.00")

    def test_export_cells(self):
        fmt = ExportService._format_value
        self.assertEqual(fmt(Decimal("30.000")), "30.00")
        self.assertEqual(fmt(7.5), "7.50")
        # Whole numbers such as ids and counts are written as they are.
        self.assertEqual(fmt(12), "12")
        self.assertEqual(fmt(True), "True")
        self.assertEqual(fmt(None), "")


if __name__ == "__main__":
    unittest.main()
