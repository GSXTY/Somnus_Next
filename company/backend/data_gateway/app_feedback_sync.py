"""Bounded server-only reads of user_feedback and durable, revisable source snapshots.

No caller-supplied SQL, model calls, MySQL writes, desktop timer or personal
account impersonation. A rolling ID reconciliation additionally catches late
rows and revisions whose source timestamps do not advance.
"""
from dataclasses import replace
from datetime import datetime, timedelta
import hashlib
import json
import re
import uuid

from agent_core.sql_access import SqlAccessError, run
from data_gateway.mobile_feedback import FIELDS, source_record

SYSTEM_ID = uuid.uuid5(uuid.NAMESPACE_URL, 'somnus:mobile-feedback-server-sync').hex
SYSTEM_AUTHOR = dict(id=SYSTEM_ID, username='app_sync', display_name='手机 App 自动同步')
EPOCH = '1970-01-01 00:00:00.000000'
STATES = ('not_configured', 'never_synced', 'running', 'success', 'failed')
ORGANIZED_SQL = "(source<>'mobile_app' OR payload_hash=(SELECT json_extract(e.new_json,'$.app_review_hash') FROM feedback_detail_events e WHERE e.issue_id=feedback_issues.id AND json_extract(e.new_json,'$.app_review_hash') IS NOT NULL ORDER BY e.id DESC LIMIT 1))"


class SourceRow(dict):
    """Source evidence plus a private SQL pagination key, never serialized."""
    def __init__(self,value,cursor_time=None):
        super().__init__(value);self.cursor_time=cursor_time


class SyncError(ValueError):
    def __init__(self, code):
        super().__init__(code)
        self.code = code


def configured(settings):
    return bool(settings and 'user_feedback' in settings.allowed_tables and settings.driver in ('mysql', 'sqlite'))


def initial_state():
    return dict(state='never_synced', last_success_at=None, last_attempt_at=None, error_code=None,
                backfill_pending=True, new_high_id=None, reconcile_id='0', reconcile_done=False,
                update_cursor=None, update_floor=None, watermark=EPOCH, lease=None, lease_until=0)


def load_state(db):
    row = db.execute('SELECT state_json FROM feedback_app_sync WHERE singleton=1').fetchone()
    return json.loads(row[0]) if row else initial_state()


def save_state(db, state):
    db.execute('INSERT INTO feedback_app_sync(singleton,state_json) VALUES (1,?) '
               'ON CONFLICT(singleton) DO UPDATE SET state_json=excluded.state_json',
               (json.dumps(state,sort_keys=True),))


def status(store):
    with store._db() as db:
        state = load_state(db)
    active = configured(store.app_sync_settings)
    if state['state'] == 'running' and state.get('lease_until',0) <= int(store.clock()):
        state.update(state='failed',error_code='sync_interrupted')
    return dict(state=state['state'] if active else 'not_configured', last_success_at=state['last_success_at'],
                last_attempt_at=state['last_attempt_at'], error_code=state['error_code'] if active else 'not_configured',
                backfill_pending=bool(state['backfill_pending']))


class SqlReader:
    """Reuse the existing guarded/read-only SQL boundary without enlarging its allowlist."""
    def __init__(self, settings, *, runner=None, include_images=False, source_since=None):
        if not configured(settings):
            raise SyncError('source_not_allowed')
        self.settings = replace(settings,max_rows=min(settings.max_rows,200))
        self.runner = runner or run
        self.include_images = include_images
        if source_since is not None:
            if not isinstance(source_since,str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}",source_since):raise SyncError("invalid_cursor")
            datetime.fromisoformat(source_since)
        self.source_since=source_since

    def fetch(self, phase, *, after='0', cursor=None, floor=None, limit=100):
        if not 1 <= limit <= min(self.settings.max_rows,200):
            raise SyncError('invalid_batch_limit')
        number = int(after)
        if not 0 <= number <= 9223372036854775807:
            raise SyncError('invalid_cursor')
        def valid(field):
            return "substr(CAST(" + field + " AS CHAR),1,4) BETWEEN '1970' AND '9999' AND substr(CAST(" + field + " AS CHAR),6,2) BETWEEN '01' AND '12' AND substr(CAST(" + field + " AS CHAR),9,2) BETWEEN '01' AND '31'"
        raw_time = '(CASE WHEN ' + valid('update_time') + ' THEN CAST(update_time AS CHAR) WHEN ' + valid('create_time') + " THEN CAST(create_time AS CHAR) ELSE '1970-01-01 00:00:00' END)"
        # Stable space separator and six microsecond digits on BOTH sides of
        # pagination comparisons. This does not rewrite the stored source dates.
        if self.settings.driver == 'mysql':
            effective = "CONCAT(substr(" + raw_time + ",1,10),' ',substr(" + raw_time + ",12,8),'.',substr(CONCAT(substr(" + raw_time + ",21),'000000'),1,6))"
        else:
            effective = "(substr(" + raw_time + ",1,10)||' '||substr(" + raw_time + ",12,8)||'.'||substr(substr(" + raw_time + ",21)||'000000',1,6))"
        columns = ','.join('CAST(' + name + ' AS CHAR) AS ' + name if name in ('id','pid','userid','type','app_type') else name for name in ((*FIELDS,'img_names') if self.include_images else FIELDS))
        where, order = 'user_feedback.id > ' + str(number), 'user_feedback.id ASC'
        if phase == 'latest':
            where, order = 'user_feedback.id > 0', 'user_feedback.id DESC'
        elif phase == 'updates':
            # Cursor/time values originate only from normalized DB snapshots or
            # our own fixed clock, and are validated before SQL interpolation.
            threshold = floor
            if cursor:
                threshold = cursor[0]
            if not isinstance(threshold,str):
                raise SyncError('invalid_cursor')
            if not re.fullmatch(r'\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?',threshold):
                raise SyncError('invalid_cursor')
            threshold=threshold[:10]+' '+threshold[11:19]+'.'+((threshold[20:] if len(threshold)>19 else '')+'000000')[:6]
            if cursor:
                ident = int(cursor[1])
                if not 0 <= ident <= 9223372036854775807:
                    raise SyncError('invalid_cursor')
                where = '(' + effective + " > '" + threshold + "' OR (" + effective + " = '" + threshold + "' AND user_feedback.id > " + str(ident) + '))'
            else:
                where = effective + " >= '" + threshold + "'"
            order = effective + ' ASC,user_feedback.id ASC'
        elif phase not in ('new','reconcile'):
            raise SyncError('invalid_phase')
        if self.source_since is not None:
            where='('+where+") AND user_feedback.create_time >= '"+self.source_since+"'"
        packet = self.runner('SELECT ' + columns + ','+effective+' AS _sync_time FROM user_feedback WHERE ' + where + ' ORDER BY ' + order + ' LIMIT ' + str(limit),self.settings)
        if packet.get('truncated'):
            raise SyncError('source_batch_truncated')
        result=[]
        for values in packet['rows']:
            row=dict(zip(packet['columns'],values));cursor_time=row.pop('_sync_time')
            result.append(SourceRow(source_record(row),cursor_time))
        return result


def record_hash(record):
    return hashlib.sha256(json.dumps(record,sort_keys=True,ensure_ascii=False).encode()).hexdigest()


def effective_time(record):
    if getattr(record,'cursor_time',None) is not None:return record.cursor_time
    for key in ('update_time','create_time'):
        value = record[key]
        if value:
            try:
                parsed = datetime.fromisoformat(value)
            except ValueError:
                continue
            if parsed.year >= 1970:
                return parsed.strftime('%Y-%m-%d %H:%M:%S.%f')
    return EPOCH


def business_date(record):
    value=record['create_time']
    if value:
        try:return datetime.fromisoformat(value).date().isoformat()
        except ValueError:pass
    return None


def upsert(db, record, now):
    record = source_record(record)
    encoded = json.dumps(record,sort_keys=True,ensure_ascii=False)
    digest = record_hash(record)
    row = db.execute("SELECT id,source_record_json,feedback_date,raw_bytes FROM feedback_issues WHERE source='mobile_app' AND external_id=?",(record['id'],)).fetchone()
    if row:
        ident = row['id']
        if row['source_record_json'] == encoded:
            if row['feedback_date'] is None and business_date(record) is not None:
                db.execute('UPDATE feedback_issues SET feedback_date=? WHERE id=?',(business_date(record),ident))
            return 'unchanged'
        # Retain the old source evidence before replacing any current snapshot.
        content=record['content'] or ''
        raw_total=db.execute('SELECT COALESCE(SUM(raw_bytes),0) FROM feedback_issues').fetchone()[0]
        if raw_total-row['raw_bytes']+len(content.encode())>256*1024*1024:raise SyncError('capacity_reached')
        if row['source_record_json']:
            previous = json.loads(row['source_record_json'])
            db.execute('INSERT OR IGNORE INTO feedback_source_revisions(issue_id,source_hash,source_record_json,observed_at) VALUES (?,?,?,?)',
                       (ident,record_hash(previous),row['source_record_json'],now))
        db.execute('INSERT OR IGNORE INTO feedback_source_revisions(issue_id,source_hash,source_record_json,observed_at) VALUES (?,?,?,?)',
                   (ident,digest,encoded,now))
        # Do not overwrite reviewed public text, priority, assignee, status,
        # resolved_at, archive/withdrawal or original Somnus creation time.
        content = record['content'] or ''
        db.execute('UPDATE feedback_issues SET raw_text=?,raw_bytes=?,source_record_json=?,payload_hash=?,version=version+1,updated_at=?,feedback_date=? WHERE id=?',
                   (content,len(content.encode()),encoded,digest,now,business_date(record),ident))
        return 'updated'
    total, raw_total = db.execute('SELECT COUNT(*),COALESCE(SUM(raw_bytes),0) FROM feedback_issues').fetchone()
    content = record['content'] or ''
    if total >= 20000 or raw_total + len(content.encode()) > 256 * 1024 * 1024:
        raise SyncError('capacity_reached')
    ident = uuid.uuid4().hex
    db.execute('''INSERT INTO feedback_issues(id,client_id,payload_hash,owner_id,owner_username,owner_display_name,
        title,summary,category,product,source,status,classification,raw_text,source_name,raw_bytes,created_at,updated_at,
        priority,external_id,source_record_json,feedback_date) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)''',
        (ident,'app_sync_' + record['id'],digest,SYSTEM_ID,SYSTEM_AUTHOR['username'],SYSTEM_AUTHOR['display_name'],
         'App 反馈 #' + record['id'],'来自手机 App 的反馈，待整理。','other','','mobile_app','new','manual',
         content,'user_feedback',len(content.encode()),now,now,'P2',record['id'],encoded,business_date(record)))
    db.execute('INSERT INTO feedback_source_revisions(issue_id,source_hash,source_record_json,observed_at) VALUES (?,?,?,?)',
               (ident,digest,encoded,now))
    return 'created'


def synchronize(store, *, reader=None, page_size=100, pages_per_phase=3):
    """Run one bounded daily attempt. Each committed page advances its own cursor.

    Latest/new IDs, ordered timestamp updates and rolling full-ID reconciliation
    are independent. A late old timestamp/ID is eventually reached by the next
    reconciliation cycle. No finite daily window can promise immediate coverage
    of arbitrary historical backfills without this independent scan.
    """
    if not configured(store.app_sync_settings):
        raise SyncError('not_configured')
    if type(page_size) is not int or not 1 <= page_size <= 200 or type(pages_per_phase) is not int or not 1 <= pages_per_phase <= 20:
        raise SyncError('invalid_batch_limit')
    reader = reader or SqlReader(store.app_sync_settings)
    now, lease = int(store.clock()), uuid.uuid4().hex
    with store._db(write=True) as db:
        state = load_state(db)
        if state['state'] == 'running' and state.get('lease_until',0) > now:
            raise SyncError('already_running')
        state.update(state='running',last_attempt_at=now,error_code=None,lease=lease,lease_until=now+1200)
        save_state(db,state)
    counts = dict(created=0,updated=0,unchanged=0,scanned=0)

    def commit(records, mutate):
        normalized = [SourceRow(source_record(value),getattr(value,'cursor_time',None)) for value in records]
        if len(normalized) > page_size:
            raise SyncError('source_batch_truncated')
        current_counts = dict(created=0,updated=0,unchanged=0,scanned=0)
        with store._db(write=True) as db:
            fresh = load_state(db)
            if fresh.get('lease') != lease:
                raise SyncError('lease_lost')
            for record in normalized:
                current_counts[upsert(db,record,int(store.clock()))] += 1
                current_counts['scanned'] += 1
            mutate(fresh,normalized)
            fresh['lease_until'] = int(store.clock()) + 1200 if fresh.get('lease') == lease else 0
            save_state(db,fresh)
            state.clear(); state.update(fresh)
        for key,value in current_counts.items():
            counts[key] += value
        return normalized

    try:
        # Bootstrap the latest bounded page, not an unbounded initial table copy.
        if state['new_high_id'] is None:
            records = reader.fetch('latest',limit=page_size)
            commit(records,lambda s,rows:s.update(new_high_id=str(max((int(row['id']) for row in rows),default=0))))
        else:
            for _ in range(pages_per_phase):
                records = reader.fetch('new',after=state['new_high_id'],limit=page_size)
                commit(records,lambda s,rows:s.update(new_high_id=str(max([int(s['new_high_id']),*(int(row['id']) for row in rows)])),new_pending=len(rows)==page_size))
                if len(records) < page_size:
                    break
        if state['update_floor'] is None:
            from data_gateway.feedback import SHANGHAI
            floor = datetime.fromtimestamp(now,SHANGHAI)-timedelta(days=30) if state['watermark'] == EPOCH else datetime.fromisoformat(state['watermark'])-timedelta(days=7)
            commit([],lambda s,rows:s.update(update_floor=floor.strftime('%Y-%m-%d %H:%M:%S.%f')))
        for _ in range(pages_per_phase):
            records = reader.fetch('updates',cursor=state['update_cursor'],floor=state['update_floor'],limit=page_size)
            def update_cursor(s,rows):
                if rows:
                    last = rows[-1]
                    stamp = effective_time(last)
                    s['update_cursor'] = [stamp,last['id']]
                    try:datetime.fromisoformat(stamp)
                    except ValueError:pass
                    else:
                        if stamp>s['watermark']:s['watermark']=stamp
                if len(rows) < page_size:
                    s['update_cursor'] = None; s['update_floor'] = None
            commit(records,update_cursor)
            if len(records) < page_size:
                break
        if state['reconcile_done']:
            commit([],lambda s,rows:s.update(reconcile_id='0',reconcile_done=False))
        for _ in range(pages_per_phase):
            records = reader.fetch('reconcile',after=state['reconcile_id'],limit=page_size)
            def reconcile_cursor(s,rows):
                if rows:
                    s['reconcile_id'] = str(max(int(row['id']) for row in rows))
                if len(rows) < page_size:
                    s['reconcile_done'] = True
            commit(records,reconcile_cursor)
            if len(records) < page_size:
                break
        commit([],lambda s,rows:s.update(state='success',last_success_at=int(store.clock()),error_code=None,lease=None,lease_until=0,
                                        backfill_pending=not s['reconcile_done'] or s['update_cursor'] is not None or s.get('new_pending',False)))
        return dict(status=status(store),counts=counts)
    except Exception as error:
        code = error.code if isinstance(error,SyncError) or getattr(error,'code',None) in ('source_session_expired','source_forbidden','source_query_rejected','source_unavailable','source_read_failed') else 'source_read_failed' if isinstance(error,SqlAccessError) else 'invalid_source_record' if isinstance(error,(ValueError,TypeError,UnicodeError)) else 'sync_failed'
        with store._db(write=True) as db:
            fresh = load_state(db)
            if fresh.get('lease') == lease:
                fresh.update(state='failed',error_code=code,lease=None,lease_until=0,backfill_pending=True)
                save_state(db,fresh)
        raise SyncError(code) from None
