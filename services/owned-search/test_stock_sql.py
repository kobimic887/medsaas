"""Offline regression checks for the two read-only stock query plans."""
import unittest
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import stock_sql


class Cancelled(Exception):
    diag = SimpleNamespace(message_primary='canceling statement due to statement timeout')


class StockPlanTest(unittest.TestCase):
    def setUp(self):
        driver = SimpleNamespace(errors=SimpleNamespace(QueryCanceled=Cancelled))
        mock = patch.object(stock_sql, 'psycopg', driver)
        mock.start()
        self.addCleanup(mock.stop)
        self.cur = MagicMock()
        self.rows = [(2, 'CC', {}), (9, 'CO', {})]
        self.cur.fetchall.return_value = self.rows

    def run_query(self):
        return stock_sql.substructure_rows(self.cur, 7, 'm.mol @> qmol_from_smarts(%s::cstring)', 'C~*', 2)

    def test_ordered_cap(self):
        self.assertEqual(self.run_query(), self.rows)
        timeout, select = self.cur.execute.call_args_list
        self.assertIn("'3s'", timeout.args[0])
        sql, args = select.args
        self.assertIn('ORDER BY id OFFSET 0', sql)
        self.assertIn('ORDER BY m.id LIMIT %s', sql)
        self.assertEqual(args, [7, 7, 'C~*', 2])

    def test_timeout_restarts_whole_query(self):
        self.cur.execute.side_effect = [None, Cancelled(), None, None]
        self.assertEqual(self.run_query(), self.rows)
        self.cur.connection.transaction.return_value.__exit__.assert_called_once()
        timeout, select = self.cur.execute.call_args_list[-2:]
        self.assertIn("'18s'", timeout.args[0])
        sql, args = select.args
        self.assertIn('m.dataset_id=%s AND m.mol @> qmol_from_smarts', sql)
        self.assertIn('ORDER BY m.id+0 LIMIT %s', sql)
        self.assertEqual(args, [7, 'C~*', 2])
        self.cur.fetchall.assert_called_once()

    def test_double_timeout_returns_no_rows(self):
        self.cur.execute.side_effect = [None, Cancelled(), None, Cancelled()]
        with self.assertRaises(Cancelled):
            self.run_query()
        self.cur.fetchall.assert_not_called()


if __name__ == '__main__':
    unittest.main()
