import unittest

from stats import average, top


class StatsTest(unittest.TestCase):
    def test_average(self):
        self.assertEqual(average([1, 2, 3]), 2)

    def test_average_empty(self):
        with self.assertRaisesRegex(ValueError, "at least one value"):
            average([])

    def test_top(self):
        self.assertEqual(top([1, 3, 2], 2), [3, 2])
        self.assertEqual(top([1, 3, 2], 0), [])


if __name__ == "__main__":
    unittest.main()
