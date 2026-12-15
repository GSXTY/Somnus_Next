"""Read-only App workflow audit queries. No SQL access or source-body projection."""
from datetime import date, datetime, time, timedelta
import re
from zoneinfo import ZoneInfo
from data_gateway import feedback_lifecycle as lifecycle
from .store import PipelineError, SCOPE_FROM

ZONE = ZoneInfo('Asia/Shanghai')
KEYS = {'offset', 'limit', 'actor_id', 'mine', 'handled_only', 'start_date', 'end_date', 'item_id', 'source_id'}

def filters(params, actor):
    if not actor or not actor.get('active') or actor.get('role') not in ('admin', 'member'):
        raise PipelineError('forbidden', 403)
    params = dict(params or {})
    if set(params) - KEYS: raise PipelineError('invalid_filter')
    def number(key, default, maximum):
        value = params.get(key, default)
        if isinstance(value, bool) or not re.fullmatch(r'[0-9]+', str(value)): raise PipelineError('invalid_pagination')
        value = int(value)
        if not (0 if key == 'offset' else 1) <= value <= maximum: raise PipelineError('invalid_pagination')
        return value
    offset, limit = number('offset', 0, 100000), number('limit', 20, 50)
    def flag(key):
        value = params.get(key, 'false')
        if value not in ('true', 'false'): raise PipelineError('invalid_filter')
        return value == 'true'
    mine, handled = flag('mine'), flag('handled_only')
    actor_id = params.get('actor_id')
    if mine and actor_id is not None: raise PipelineError('invalid_filter')
    if mine: actor_id = actor['id']
    if actor_id is not None and (not isinstance(actor_id, str) or not re.fullmatch('[a-f0-9]{32}', actor_id)):
        raise PipelineError('invalid_filter')
    clauses, values = ['s.feedback_date>=?'], [SCOPE_FROM]
    if actor_id: clauses.append('e.actor_id=?'); values.append(actor_id)
    for key, column, pattern in (('item_id', 's.id', '[a-f0-9]{32}'), ('source_id', 's.source_id', '[0-9]{1,20}')):
        if key in params:
            if not isinstance(params[key], str) or not re.fullmatch(pattern, params[key]): raise PipelineError('invalid_filter')
            clauses.append(column+'=?'); values.append(params[key])
    first, last = params.get('start_date'), params.get('end_date')
    if (first is None) != (last is None): raise PipelineError('invalid_date_range')
    if first is not None:
        try:
            start, end = date.fromisoformat(first), date.fromisoformat(last)
            if start.isoformat()!=first or end.isoformat()!=last or not 2020<=start.year<=end.year<=2100 or end<start or (end-start).days>366: raise ValueError()
        except (ValueError, TypeError): raise PipelineError('invalid_date_range') from None
        clauses.extend(('e.created_at>=?', 'e.created_at<?'))
        values.extend((int(datetime.combine(start,time.min,ZONE).timestamp()), int(datetime.combine(end+timedelta(days=1),time.min,ZONE).timestamp())))
    if handled:
        clauses.append("""e.meaningful=1 AND NOT EXISTS (
            SELECT 1 FROM handling.handling_events r WHERE r.source_id=e.source_id
            AND json_extract(r.new_json,'$._lifecycle.target_event_id')=e.id
            AND (r.action='retract_effective' OR (e.action='follow_up' AND r.action='retract_progress')))""")
    return params, offset, limit, ' AND '.join(clauses), values

def query(service, params, actor):
    params, offset, limit, where, values = filters(params, actor)
    with service.read_db() as db:
        if not service.handling_available(db): raise PipelineError('handling_not_initialized', 503)
        base = ' FROM handling.handling_events e JOIN pipeline_sources s ON s.source_id=e.source_id WHERE '+where
        total = db.execute('SELECT COUNT(*)'+base, values).fetchone()[0]
        distinct = db.execute('SELECT COUNT(DISTINCT e.source_id)'+base, values).fetchone()[0]
        rows = db.execute('SELECT e.id,e.source_id,s.id AS item_id,e.created_at,e.version'+base+' ORDER BY e.created_at DESC,e.source_id,e.version DESC,e.id LIMIT ? OFFSET ?', (*values,limit,offset)).fetchall()
        grouped, items = {}, []
        for row in rows:
            sid = row['source_id']
            if sid not in grouped:
                grouped[sid] = {e['id']: e for e in lifecycle.project(lifecycle.load_app(db,sid,'handling.'),actor)}
            projected = lifecycle.page([grouped[sid][row['id']]],0,1)[0]
            items.append(dict(projected,item_id=row['item_id'],source_id=sid,source='mobile_app'))
        # Bound the complete response without silently skipping rows on pagination.
        import json
        used, bounded = 2048, []
        for item in items:
            size = len(json.dumps(item,ensure_ascii=False).encode('utf-8'))
            if bounded and used+size>110000: break
            bounded.append(item); used+=size
    return dict(schema_version=1,workflow_version=1,lifecycle_version=1,effective_retraction_version=1,
        source='mobile_app',basis='actual_workflow_events',handled_basis='effective_meaningful_events',
        timezone='Asia/Shanghai',current_actor={key:actor[key] for key in ('id','username','display_name')},
        total=total,distinct_feedback_count=distinct,offset=offset,limit=limit,items=bounded,
        next_offset=offset+len(bounded) if offset+len(bounded)<total else None,
        coverage_basis='app_workflow_v1_events_only',source_scope_from=SCOPE_FROM)
