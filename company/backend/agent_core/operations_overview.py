"""Read-only operational views derived exclusively from an aggregate dashboard.

This module has no database/network access. In particular, summing daily users
produces reporting person-days, never a period-distinct user count.
"""
from datetime import date, timedelta
import math


def _number(value):
    return value if type(value) in (int, float) and math.isfinite(value) and value >= 0 else None


def _dates(packet):
    period = packet.get('period') or {}
    try:
        start, end = (date.fromisoformat(period[key]) for key in ('start_date', 'end_date'))
    except (KeyError, TypeError, ValueError):
        return []
    # Daily aggregate windows stay bounded by the supported maximum.
    count = (end - start).days + 1
    if not 1 <= count <= 30:
        return []
    return [(start + timedelta(days=index)).isoformat() for index in range(count)]


def operations_overview(packet):
    """Create a bounded, non-identifying view without trusting upstream extensions."""
    days = _dates(packet)
    total_days = len(days)
    columns, rows, summary, observations = [], [], [], []
    home = packet.get('home')
    if isinstance(home, dict):
        charts = home.get('charts') if isinstance(home.get('charts'), list) else []
        for index, chart in enumerate(charts[:12]):
            if not isinstance(chart, dict):
                continue
            label, unit = chart.get('label'), chart.get('unit')
            if not isinstance(label, str) or not isinstance(unit, str):
                continue
            key = f'series_{index}'
            columns.append(dict(key=key, label=label[:160], unit=unit[:80]))
        points = {}
        for column in columns:
            chart = charts[int(column['key'].split('_')[1])]
            # Duplicate dates are ambiguous. Keep them unknown rather than
            # selecting an arbitrary record or adding repeated counts.
            by_day, duplicates = {}, set()
            for point in chart.get('points', [])[:400]:
                if not isinstance(point, dict) or point.get('date') not in days:
                    continue
                day = point['date']
                if day in by_day:
                    duplicates.add(day)
                by_day[day] = _number(point.get('value'))
            points[column['key']] = {day: None if day in duplicates else value for day, value in by_day.items()}
        rows = [dict(date=day, values={column['key']: points[column['key']].get(day) for column in columns}) for day in days]
    else:
        basis = packet.get('metric_basis') or {}
        user_label = '使用用户' if basis.get('active_users') == 'users_with_usage' else '上报用户'
        columns = [dict(key='active_users', label=user_label, unit='人'),
                   dict(key='treatment_hours', label='上报使用时长', unit='小时'),
                   dict(key='mean_hours', label='同日人均上报时长', unit='小时 / 人')]
        by_day, duplicates = {}, set()
        for row in packet.get('daily', [])[:400]:
            if not isinstance(row, dict) or row.get('date') not in days:
                continue
            day = row['date']
            if day in by_day:
                duplicates.add(day)
            by_day[day] = row
        for day in days:
            row = {} if day in duplicates else by_day.get(day, {})
            users, hours = _number(row.get('active_users')), _number(row.get('treatment_hours'))
            average = _number(hours / users) if users is not None and users > 0 and hours is not None else None
            rows.append(dict(date=day, values=dict(active_users=users, treatment_hours=hours, mean_hours=average)))

    def metric(key, label, values, unit, note):
        known = [value for value in values if value is not None]
        summary.append(dict(key=key, label=label, value=_number(sum(known)) if known else None, unit=unit,
                            known_days=len(known), total_days=total_days, note=note))

    if not isinstance(home, dict):
        metric('reporting_person_days', '已返回上报人日', [row['values']['active_users'] for row in rows], '人日',
               '同一用户跨日重复计入；不是周期去重人数。')
        metric('reported_hours', '已返回上报时长合计', [row['values']['treatment_hours'] for row in rows], '小时',
               '仅合计已返回数值；上报完整性尚未确认。')
        paired = [row for row in rows if row['values']['active_users'] is not None and row['values']['treatment_hours'] is not None]
        denominator = sum(row['values']['active_users'] for row in paired)
        numerator = sum(row['values']['treatment_hours'] for row in paired)
        incoherent = any(row['values']['active_users'] == 0 and row['values']['treatment_hours'] > 0 for row in paired)
        summary.append(dict(key='mean_person_day_hours', label='已返回日期人日均时长',
                            value=_number(numerator / denominator) if denominator > 0 and not incoherent else None, unit='小时 / 人日',
                            known_days=len(paired), total_days=total_days,
                            note='存在人数为零但时长为正的记录，暂不计算人日平均。' if incoherent else '仅使用人数与时长均已返回的相同日期；并非每人周期累计时长。'))
    else:
        for column in columns:
            label, unit = column['label'], column['unit']
            # Only confirmed count-series have an additive period interpretation.
            if '用户' in label and unit == '人':
                total_label, total_unit = '已返回上报人日', '人日'
            elif '鼾声' in label and unit == '次':
                total_label, total_unit = '已返回鼾声次数合计', '次'
            elif '成功' in label and unit == '次':
                total_label, total_unit = '已返回设备上报成功次数合计', '次'
            elif '设备' in label and unit == '台':
                total_label, total_unit = '已返回上报设备日', '台日'
            else:
                continue
            metric(column['key'], total_label, [row['values'][column['key']] for row in rows], total_unit,
                   '仅合计已返回日期；跨日重复主体不去重，数据仍可能补充。')

    for column in columns:
        if column['key'] == 'mean_hours':
            continue
        known = [(row['date'], row['values'][column['key']]) for row in rows if row['values'][column['key']] is not None]
        if known:
            day, value = max(known, key=lambda item: item[1])
            ties = sum(item[1] == value for item in known)
            tie_note = f'，另有 {ties - 1} 天并列' if ties > 1 else ''
            observations.append(dict(kind='peak', date=day,
                                     text=f"已返回日期中，{column['label']}最高为 {value:g} {column['unit']}（{day}{tie_note}）。"))
    known_days = sum(any(value is not None for value in row['values'].values()) for row in rows)
    observations.append(dict(kind='coverage', text=f'当前范围 {total_days} 天，{known_days} 天有可展示数值；不代表日报已完整入库。'))
    return dict(schema_version=1,
                 capabilities=dict(range_days=total_days, supported_range_days=[7, 14, 30], user_analysis=False, user_history=False, model_comparison=False,
                                  usage_distribution=False, custom_date_range=False),
                coverage=dict(basis='returned_aggregate', returned_days=known_days, period_total_days=total_days, complete=False),
                summary=summary, daily=dict(columns=columns, rows=rows), observations=observations[:13])


def attach_operations(packet):
    """Attach only to an available live response; never expose private user rows."""
    source = packet.get('source') or {}
    if source.get('mode') == 'live' and source.get('connected') is True:
        packet['operations'] = operations_overview(packet)
    return packet
