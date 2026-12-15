"""Bounded dashboard date windows; days are Shanghai business calendar days."""
from datetime import timedelta

from agent_core.analytics import SHANGHAI

SUPPORTED_DAYS = (7, 14, 30)


def checked_days(value=7):
    if type(value) is not int or value not in SUPPORTED_DAYS:
        raise ValueError('Dashboard days must be 7, 14 or 30')
    return value


def query_days(query):
    values = query.get('days', ['7'])
    if not isinstance(values, (list, tuple)) or len(values) != 1 or values[0] not in ('7', '14', '30'):
        raise ValueError('Dashboard days must be 7, 14 or 30')
    return int(values[0])


def date_window(now, days=7):
    days = checked_days(days)
    local = now.astimezone(SHANGHAI)
    end = local.date() - timedelta(days=1)
    return end - timedelta(days=days - 1), end
