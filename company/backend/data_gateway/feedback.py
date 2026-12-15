"""Authenticated team feedback: shared reading, account-scoped write permissions."""
from contextlib import contextmanager, closing
from datetime import date, datetime, time as day_time, timedelta
import hashlib
import csv
import io
import json
import os
from pathlib import Path
import re
import sqlite3
import time
import uuid
from zoneinfo import ZoneInfo

from data_gateway.accounts import AccountError
from data_gateway.app_feedback_sync import SYSTEM_ID
from data_gateway.feedback_details import ISSUE_TYPES, prepare_create, structured as validate_structured, field_text, SORTS, OPTION_KEYS, options as validate_options, status_fields, bulk_body

CATEGORIES = ('product', 'bug', 'service', 'feature', 'other')
STATUSES = ('new', 'in_progress', 'resolved', 'deferred', 'closed')
PRIORITIES = ('P0', 'P1', 'P2', 'P3')
SOURCES = ('manual', 'chat_import', 'mobile_app')
RAW_LIMIT = 256 * 1024
BODY_LIMIT = 512 * 1024
PUBLIC_LIMIT = 128 * 1024
SHANGHAI = ZoneInfo('Asia/Shanghai')
PUBLIC_COLUMNS = ('version,id,title,summary,category,product,source,status,owner_id,owner_username,owner_display_name,created_at,updated_at,classification,raw_bytes,'
    'priority,assignee_id,assignee_username,assignee_display_name,archived,resolved_at,withdrawn,withdrawn_at,external_id,'
    "user_uid,customer_tier,json_extract(structured_json,'$.customer_name') AS private_customer_name,json_extract(structured_json,'$.description') AS private_description,"
    'module,feedback_date,firmware_version,issue_type,notes,resolution,status_reason,closed_at,(structured_json IS NOT NULL) AS has_structured,'
    "CASE WHEN source='mobile_app' THEN substr(raw_text,1,160) ELSE NULL END AS app_content_preview,"
    "json_extract(source_record_json,'$.userid') AS app_userid,payload_hash,(SELECT json_extract(e.new_json,'$.app_ai') FROM feedback_detail_events e WHERE e.issue_id=feedback_issues.id AND json_extract(e.new_json,'$.app_ai') IS NOT NULL ORDER BY e.id DESC LIMIT 1) AS app_ai_json,(SELECT json_extract(e.new_json,'$.app_review_hash') FROM feedback_detail_events e WHERE e.issue_id=feedback_issues.id AND json_extract(e.new_json,'$.app_review_hash') IS NOT NULL ORDER BY e.id DESC LIMIT 1) AS app_review_hash,(SELECT e.new_json FROM feedback_detail_events e WHERE e.issue_id=feedback_issues.id AND json_extract(e.new_json,'$.app_review_hash') IS NOT NULL ORDER BY e.id DESC LIMIT 1) AS app_review_json,"
    '(SELECT COUNT(*) FROM feedback_attachments a WHERE a.issue_id=feedback_issues.id) AS attachment_count')
WEEK_COLUMNS = 'id,title,summary,category,product,status,created_at'


def fail(code='invalid_request', message='反馈请求格式无效', status=400):
    return AccountError(code, message, status)


def text(value, maximum, *, empty=False):
    if not isinstance(value, str): raise fail()
    value = value.strip()
    if len(value) > maximum or (not empty and not value) or any(ord(c) < 32 and c not in '\n\r\t' or ord(c) == 127 for c in value):
        raise fail()
    try: value.encode('utf-8')
    except UnicodeError: raise fail() from None
    return value


def category_for(title, summary, product):
    public = (title + '\n' + summary + '\n' + product).lower()
    for category, words in [('bug', ('报错', '故障', '闪退', 'bug', '错误', '异常')),
                            ('feature', ('建议', '新增', '希望', '优化', '功能请求')),
                            ('service', ('售后', '退款', '投诉', '客服', '服务')),
                            ('product', ('参数', '规格', '说明', '使用', '操作', '型号'))]:
        if any(word in public for word in words): return category
    return 'other'


def week_bounds(value):
    try:
        start = date.fromisoformat(value)
        if start.weekday() or not 2020 <= start.year <= 2100: raise ValueError
    except (TypeError, ValueError): raise fail('invalid_request', '周范围必须是周一日期 YYYY-MM-DD') from None
    end = start + timedelta(days=7)
    return (start.isoformat(), end.isoformat(),
            int(datetime.combine(start, day_time.min, SHANGHAI).timestamp()),
            int(datetime.combine(end, day_time.min, SHANGHAI).timestamp()))


def previous_week(timestamp):
    local = datetime.fromtimestamp(timestamp, SHANGHAI).date()
    return (local - timedelta(days=local.weekday() + 7)).isoformat()


class Feedback:
    def __init__(self, database, accounts, *, clock=time.time, weekly_ai=None, ai_database=None, app_sync_settings=None):
        self.database = Path(database).expanduser().absolute()
        self.accounts, self.clock = accounts, clock
        self.weekly_ai = weekly_ai
        self.app_sync_settings = app_sync_settings
        self.ai_database = Path(ai_database or "/var/lib/somnus-gateway/feedback-weekly-ai.sqlite3").expanduser().absolute()
        if self.database == accounts.database: raise ValueError('Feedback requires a separate SQLite database')
        self.database.parent.mkdir(parents=True, exist_ok=True)
        if self.database.is_symlink() or getattr(self.database.lstat() if self.database.exists() else None, 'st_file_attributes', 0) & 0x400:
            raise ValueError('Feedback database must not be linked')
        with self._db(write=True) as db:
            version = db.execute('PRAGMA user_version').fetchone()[0]
            tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")}
            expected = {'feedback_issues', 'feedback_events', 'feedback_reports'}
            sync_tables = {'feedback_source_revisions', 'feedback_app_sync'}
            if (version not in (0, 1, 2, 3, 4, 5, 6, 7, 8) or version == 0 and tables
                    or version == 1 and tables != expected or version in (2, 3, 4) and tables != expected | {'feedback_attachments'}
                    or version == 5 and tables != expected | {'feedback_attachments'} | sync_tables
                    or version in (6,7,8) and tables != expected | {'feedback_attachments','feedback_detail_events'} | sync_tables | ({'feedback_options','feedback_bulk_requests'} if version>=7 else set())):
                raise ValueError('Use a dedicated feedback SQLite database')
            db.execute('''CREATE TABLE IF NOT EXISTS feedback_issues (
                id TEXT PRIMARY KEY, client_id TEXT NOT NULL, payload_hash TEXT NOT NULL,
                owner_id TEXT NOT NULL, owner_username TEXT NOT NULL, owner_display_name TEXT NOT NULL,
                title TEXT NOT NULL, summary TEXT NOT NULL, category TEXT NOT NULL, product TEXT NOT NULL,
                source TEXT NOT NULL, status TEXT NOT NULL, classification TEXT NOT NULL,
                raw_text TEXT NOT NULL, source_name TEXT NOT NULL, raw_bytes INTEGER NOT NULL,
                created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, UNIQUE(owner_id,client_id))''')
            db.execute('CREATE INDEX IF NOT EXISTS feedback_created ON feedback_issues(created_at DESC,id DESC)')
            db.execute('CREATE INDEX IF NOT EXISTS feedback_owner_time ON feedback_issues(owner_id,created_at)')
            db.execute('''CREATE TABLE IF NOT EXISTS feedback_events (
                id INTEGER PRIMARY KEY, issue_id TEXT NOT NULL, actor_id TEXT NOT NULL,
                old_status TEXT NOT NULL, new_status TEXT NOT NULL, created_at INTEGER NOT NULL)''')
            db.execute('''CREATE TABLE IF NOT EXISTS feedback_reports (
                id TEXT PRIMARY KEY, week_start TEXT UNIQUE NOT NULL, week_end TEXT NOT NULL,
                generated_at INTEGER NOT NULL, issue_count INTEGER NOT NULL, report_json TEXT NOT NULL)''')
            if version in (0, 1):
                for definition in ("priority TEXT NOT NULL DEFAULT 'P2' CHECK(priority IN ('P0','P1','P2','P3'))",
                    'assignee_id TEXT', 'assignee_username TEXT', 'assignee_display_name TEXT',
                    'archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0,1))', 'resolved_at INTEGER'):
                    db.execute('ALTER TABLE feedback_issues ADD COLUMN ' + definition)
                db.execute('''UPDATE feedback_issues SET resolved_at=(
                    SELECT e.created_at FROM feedback_events e WHERE e.issue_id=feedback_issues.id
                    AND e.new_status='resolved' ORDER BY e.id DESC LIMIT 1) WHERE status='resolved' ''')
            db.execute('''CREATE TABLE IF NOT EXISTS feedback_attachments (
                id TEXT PRIMARY KEY, issue_id TEXT NOT NULL, client_id TEXT NOT NULL,
                payload_hash TEXT NOT NULL, mime TEXT NOT NULL, byte_count INTEGER NOT NULL,
                width INTEGER NOT NULL, height INTEGER NOT NULL, created_at INTEGER NOT NULL,
                position INTEGER NOT NULL, uploader_id TEXT NOT NULL, blob BLOB NOT NULL,
                UNIQUE(issue_id,client_id))''')
            db.execute('CREATE INDEX IF NOT EXISTS feedback_attachment_issue ON feedback_attachments(issue_id,position)')
            db.execute('CREATE INDEX IF NOT EXISTS feedback_assigned ON feedback_issues(assignee_id,archived,created_at)')
            if version < 3:
                db.execute('ALTER TABLE feedback_issues ADD COLUMN withdrawn INTEGER NOT NULL DEFAULT 0 CHECK(withdrawn IN (0,1))')
                db.execute('ALTER TABLE feedback_issues ADD COLUMN withdrawn_at INTEGER')
            if version < 4:
                db.execute('ALTER TABLE feedback_issues ADD COLUMN external_id TEXT')
                db.execute('ALTER TABLE feedback_issues ADD COLUMN source_record_json TEXT')
            db.execute("CREATE UNIQUE INDEX IF NOT EXISTS feedback_mobile_source ON feedback_issues(source,external_id) WHERE source='mobile_app'")
            db.execute('''CREATE TABLE IF NOT EXISTS feedback_source_revisions (
                id INTEGER PRIMARY KEY, issue_id TEXT NOT NULL, source_hash TEXT NOT NULL,
                source_record_json TEXT NOT NULL, observed_at INTEGER NOT NULL,
                UNIQUE(issue_id,source_hash))''')
            db.execute('CREATE TABLE IF NOT EXISTS feedback_app_sync (singleton INTEGER PRIMARY KEY CHECK(singleton=1),state_json TEXT NOT NULL)')
            if version < 6:
                for definition in ('feedback_date TEXT',"firmware_version TEXT NOT NULL DEFAULT ''","issue_type TEXT NOT NULL DEFAULT ''",
                                   "user_uid TEXT NOT NULL DEFAULT ''","customer_tier TEXT NOT NULL DEFAULT ''",
                                   'structured_json TEXT',"notes TEXT NOT NULL DEFAULT ''","resolution TEXT NOT NULL DEFAULT ''",
                                   "status_reason TEXT NOT NULL DEFAULT ''",'closed_at INTEGER'):
                    db.execute('ALTER TABLE feedback_issues ADD COLUMN '+definition)
                db.execute("ALTER TABLE feedback_events ADD COLUMN reason TEXT NOT NULL DEFAULT ''")
            db.execute('''CREATE TABLE IF NOT EXISTS feedback_detail_events (
                id INTEGER PRIMARY KEY,issue_id TEXT NOT NULL,actor_id TEXT NOT NULL,
                old_json TEXT NOT NULL,new_json TEXT NOT NULL,created_at INTEGER NOT NULL)''')
            if version<7:db.execute("ALTER TABLE feedback_issues ADD COLUMN module TEXT NOT NULL DEFAULT ''")
            db.execute('CREATE TABLE IF NOT EXISTS feedback_options (singleton INTEGER PRIMARY KEY CHECK(singleton=1),options_json TEXT NOT NULL)')
            db.execute('CREATE TABLE IF NOT EXISTS feedback_bulk_requests (owner_id TEXT NOT NULL,client_id TEXT NOT NULL,payload_hash TEXT NOT NULL,result_json TEXT NOT NULL,created_at INTEGER NOT NULL,PRIMARY KEY(owner_id,client_id))')
            if version<8:db.execute('ALTER TABLE feedback_issues ADD COLUMN version INTEGER NOT NULL DEFAULT 1')
            tracked=('title','summary','product','category','status','priority','assignee_id','assignee_username','assignee_display_name','archived','withdrawn','status_reason','resolved_at','closed_at','notes','resolution','feedback_date','firmware_version','issue_type','module','user_uid','customer_tier','structured_json','raw_text','source_record_json')
            condition=' OR '.join('NEW.'+key+' IS NOT OLD.'+key for key in tracked)
            db.execute('CREATE TRIGGER IF NOT EXISTS feedback_issue_revision AFTER UPDATE OF '+','.join(tracked)+' ON feedback_issues WHEN '+condition+' BEGIN UPDATE feedback_issues SET version=OLD.version+1 WHERE id=NEW.id; END')
            db.execute('PRAGMA user_version=8')
        self.database.chmod(0o600)

    @contextmanager
    def _db(self, *, write=False):
        db = sqlite3.connect(self.database, timeout=15, isolation_level=None)
        db.row_factory = sqlite3.Row
        try:
            db.execute('PRAGMA secure_delete=ON')
            db.execute('BEGIN IMMEDIATE' if write else 'BEGIN')
            yield db
            db.commit()
        except BaseException:
            db.rollback(); raise
        finally: db.close()

    @contextmanager
    def _user(self, token, *, with_db=False):
        # Keep the account read transaction until the authorized feedback operation commits.
        with self.accounts._db() as db:
            user = self.accounts._session(db, token)
            yield (user, db) if with_db else user

    @staticmethod
    def _dto(row, user, *, brief=False):
        owner = row['owner_id'] == user['id'] or user['role'] == 'admin'
        result = {'version':row['version'],**{key: row[key] for key in ('id', 'title', 'summary', 'category', 'product', 'source',
                    'status', 'classification', 'created_at', 'updated_at')},
                'author': dict(id=row['owner_id'], username=row['owner_username'], display_name=row['owner_display_name']),
                'priority': row['priority'], 'assignee': (dict(id=row['assignee_id'], username=row['assignee_username'], display_name=row['assignee_display_name']) if row['assignee_id'] else None),
                'withdrawn': bool(row['withdrawn']), 'withdrawn_at': row['withdrawn_at'], 'can_withdraw': owner,
                'archived': bool(row['archived']), 'resolved_at': row['resolved_at'], 'has_raw': bool(row['raw_bytes']) or row['source'] == 'mobile_app' or bool(row['has_structured']),
                'attachment_count': row['attachment_count'], 'can_manage': owner,
                'can_view_raw': True, 'can_update_status': not row['withdrawn'] and (owner or row['assignee_id'] == user['id'])}
        result.update(module=row['module'],feedback_date=row['feedback_date'],firmware_version=row['firmware_version'],issue_type=row['issue_type'],
                      notes=row['notes'],resolution=row['resolution'],status_reason=row['status_reason'],closed_at=row['closed_at'],
                      can_edit_details=owner and row['source']!='mobile_app' and not row['withdrawn'],
                      can_update_processing=not row['withdrawn'] and (owner or row['assignee_id']==user['id']))
        result['private_customer']=dict(user_uid=row['user_uid'],customer_name=row['private_customer_name'] or '',customer_tier=row['customer_tier'])
        result['private_description_preview']=(row['private_description'] or '')[:160]
        if brief:
            truncated=any(len(result[key])>160 for key in ('notes','resolution','status_reason'))
            for key in ('notes','resolution','status_reason'):
                if len(result[key])>160:result[key]=result[key][:160]+'…'
            if truncated:result['processing_text_truncated']=True
        if row['source'] == 'mobile_app':
            result['app_userid']=str(row['app_userid']) if row['app_userid'] is not None else None
            stored_ai=json.loads(row['app_ai_json']) if row['app_ai_json'] else None
            result['app_ai']=None if stored_ai is None else {key:stored_ai.get(key) for key in ('state','error_code','priority_suggestion','theme')}
            if stored_ai and stored_ai.get('source_hash')!=row['payload_hash']:result['app_ai'].update(state='stale',error_code='app_ai_source_changed')
            if stored_ai:result['app_ai']['can_retry']=(stored_ai.get('source_hash')!=row['payload_hash'] or stored_ai.get('attempts',1)<2) and result['app_ai']['state'] in ('failed','stale')
            reviewed=row['app_review_hash']
            result['app_review']=dict(state='organized' if reviewed==row['payload_hash'] else 'pending',source_updated=bool(reviewed and reviewed!=row['payload_hash']))
            result['can_organize']=not row['withdrawn'] and (user['role']=='admin' or row['assignee_id']==user['id'])
            result['external_ref'] = {'table': 'user_feedback', 'id': row['external_id']}
            result['author_kind'] = 'system' if row['owner_id'] == SYSTEM_ID else 'person'
            result['app_content_preview'] = row['app_content_preview'] or ''
        return result

    @staticmethod
    def _ident(value):
        if not isinstance(value, str) or not re.fullmatch(r'[a-f0-9]{32}', value): raise fail()
        return value

    @staticmethod
    def _pagination(params):
        try:
            offset, limit = int(params.get('offset', 0)), int(params.get('limit', 10))
            if not 0 <= offset <= 20000 or not 1 <= limit <= 10: raise ValueError
        except (ValueError, TypeError): raise fail() from None
        return offset, limit

    def _window(self, params):
        period = params.get('range', 'all')
        if period not in ('all', '7d', '14d', '30d', '90d', 'custom'): raise fail()
        if period == 'all':
            if params.get('date_from') or params.get('date_to'): raise fail()
            return None, None, None, None
        today = datetime.fromtimestamp(self.clock(), SHANGHAI).date()
        if period == 'custom':
            try:
                first = date.fromisoformat(params['date_from']); last = date.fromisoformat(params['date_to'])
                minimum_year=1970 if params.get('source_group')=='mobile_app' or params.get('source')=='mobile_app' else 2020
                if not minimum_year <= first.year <= last.year <= 2100 or not 0 <= (last - first).days <= 3660: raise ValueError
            except (KeyError, ValueError, TypeError): raise fail() from None
        else:
            if params.get('date_from') or params.get('date_to'): raise fail()
            first, last = today - timedelta(days=int(period[:-1]) - 1), today
        end = last + timedelta(days=1)
        return first, end, int(datetime.combine(first, day_time.min, SHANGHAI).timestamp()), int(datetime.combine(end, day_time.min, SHANGHAI).timestamp())

    def _query(self, params, user=None, *, overview=False, include_time=True):
        common = {'range','date_from','date_to','product','category','source','source_group','date_basis','firmware_version','issue_type','reporter_id','user_uid','app_userid','customer_tier','module'}
        if set(params) - (common if overview else common | {'offset','limit','status','status_group','q','week','view','priority','assignee_id','sort'}): raise fail()
        if params.get('sort') and params['sort'] not in SORTS:raise fail()
        view = 'all' if overview else params.get('view', 'all')
        if view not in ('all', 'mine', 'assigned', 'archived', 'withdrawn'): raise fail()
        clauses, values = ['withdrawn=?'], [int(view == 'withdrawn')]
        if view == 'withdrawn':
            if user['role'] != 'admin': clauses.append('owner_id=?'); values.append(user['id'])
        else: clauses.append('archived=?'); values.append(int(view == 'archived'))
        if view == 'mine': clauses.append('owner_id=?'); values.append(user['id'])
        if view == 'assigned': clauses.append('assignee_id=?'); values.append(user['id'])
        if params.get('product'):
            clauses.append('product=?'); values.append(text(params['product'], 80))
        if params.get('source_group'):
            if params.get('source') or params['source_group'] not in ('manual','mobile_app'):
                raise fail()
            clauses.append("source IN ('manual','chat_import')" if params['source_group'] == 'manual' else "source='mobile_app'")
        if params.get('app_userid') is not None:
            from data_gateway.mobile_feedback import decimal_id
            if params.get('source_group')!='mobile_app':raise fail()
            try:uid=decimal_id(params['app_userid'],maximum=9223372036854775807,nullable=False)
            except ValueError:raise fail() from None
            clauses.append("CAST(json_extract(source_record_json,'$.userid') AS TEXT)=?");values.append(uid)
        if params.get('status_group'):
            if params.get('status') or params['status_group'] not in ('active','finished','open'):raise fail()
            clauses.append("status IN ('new','in_progress')" if params['status_group']=='active' else "status IN ('resolved','closed')" if params['status_group']=='finished' else "status NOT IN ('resolved','closed')")
        first, end, lower, upper = self._window(params)
        basis=params.get('date_basis','feedback' if params.get('source_group')=='mobile_app' else 'created')
        if params.get('source_group')=='mobile_app' and basis!='feedback':raise fail()
        if basis not in ('created','feedback'):raise fail()
        if include_time and lower is not None:
            if basis=='feedback':
                clauses.extend(['feedback_date>=?','feedback_date<?']);values.extend((first.isoformat(),end.isoformat()))
            else:
                clauses.extend(['created_at>=?', 'created_at<?']); values.extend((lower, upper))
        for key,limit in (('firmware_version',80),('issue_type',80),('module',80)):
            if params.get(key):
                clauses.append(key+'=?');values.append(text(params[key],limit))
        if params.get('reporter_id'):
            clauses.append('owner_id=?');values.append(self._ident(params['reporter_id']))
        for key in ('user_uid','customer_tier'):
            if params.get(key):
                clauses.append(key+'=?');values.append(text(params[key],80))
        for key, choices in [('status', STATUSES), ('category', CATEGORIES), ('source', SOURCES)]:
            value = params.get(key)
            if value:
                if value not in choices: raise fail()
                clauses.append(key + '=?'); values.append(value)
        if params.get('q'):
            q = text(params['q'], 64).replace('\\', '\\\\').replace('%', '\\%').replace('_', '\\_')
            private_search = bool(user)
            clauses.append("(title LIKE ? ESCAPE '\\' OR summary LIKE ? ESCAPE '\\' OR product LIKE ? ESCAPE '\\'" + (" OR (source='mobile_app' AND raw_text LIKE ? ESCAPE '\\')" if private_search else '') + ')')
            values.extend(['%' + q + '%'] * 3)
            if private_search:
                values.append('%' + q + '%')
        if params.get('week'):
            _, _, start, end = week_bounds(params['week'])
            clauses.extend(['created_at>=?', 'created_at<?']); values.extend((start, end))
        if params.get('priority'):
            if params['priority'] == 'high': clauses.extend(["priority IN ('P0','P1')", "status NOT IN ('resolved','closed')"])
            elif params['priority'] in PRIORITIES: clauses.append('priority=?'); values.append(params['priority'])
            else: raise fail()
        if params.get('assignee_id'):
            if params['assignee_id'] == 'unassigned': clauses.extend(['assignee_id IS NULL', "status IN ('new','in_progress')"])
            else: clauses.append('assignee_id=?'); values.append(self._ident(params['assignee_id']))
        return (' WHERE ' + ' AND '.join(clauses) if clauses else ''), values

    def _assignee(self, ident, db=None):
        if ident is None: return None
        ident = self._ident(ident)
        if db is not None:
            row = db.execute('SELECT id,username,display_name FROM account_users WHERE id=? AND active=1', (ident,)).fetchone()
            if row is None: raise fail('invalid_request', '请选择有效的活跃负责人')
            return dict(row)
        with self.accounts._db() as db:
            row = db.execute('SELECT id,username,display_name FROM account_users WHERE id=? AND active=1', (ident,)).fetchone()
            if row is None: raise fail('invalid_request', '请选择有效的活跃负责人')
            return dict(row)

    def assignees(self, token):
        with self.accounts._db() as db:
            self.accounts._session(db, token)
            return {'items': [dict(row) for row in db.execute('SELECT id,username,display_name FROM account_users WHERE active=1 ORDER BY username LIMIT 100')]}

    @staticmethod
    def _validate_dictionary(db,fields):
        row=db.execute('SELECT options_json FROM feedback_options WHERE singleton=1').fetchone()
        choices=json.loads(row[0]) if row else {key:list(ISSUE_TYPES) if key=='issue_types' else [] for key in OPTION_KEYS}
        mapping=dict(product='product_models',firmware_version='firmware_versions',issue_type='issue_types',module='modules',customer_tier='customer_tiers')
        for key,value in fields.items():
            if key in mapping and value and value not in choices[mapping[key]]:
                raise fail('invalid_feedback_option','Select an existing administrator-maintained '+key+' option',400)

    def create(self, token, body):
        allowed = {'client_id','title','summary','category','product','source','raw_text','source_name','priority','assignee_id','structured','share_description','notes','resolution','status','reason','resolved_at','closed_at'}
        if not isinstance(body, dict) or set(body) - allowed: raise fail()
        try:body=prepare_create(body)
        except (ValueError,TypeError,UnicodeError):raise fail() from None
        client = body.get('client_id')
        if not isinstance(client, str) or not re.fullmatch(r'[A-Za-z0-9_-]{16,80}', client): raise fail()
        title, summary = text(body.get('title'), 120), text(body.get('summary'), 1200)
        product = text(body.get('product', ''), 80, empty=True)
        source = body.get('source', 'manual')
        if source == 'mobile_app':
            raise fail('invalid_request', 'App feedback is created only by the server synchronization service')
        category = body.get('category', 'auto')
        if source not in SOURCES or category not in (*CATEGORIES, 'auto'): raise fail()
        raw = body.get('raw_text', '')
        if not isinstance(raw, str): raise fail()
        try: raw_bytes = len(raw.encode('utf-8'))
        except UnicodeError: raise fail() from None
        if raw_bytes > RAW_LIMIT or any(ord(c) < 32 and c not in '\n\r\t' or ord(c) == 127 for c in raw):
            raise fail('invalid_request', '原始记录须为不超过 256KiB 的 UTF-8 纯文本')
        name = text(body.get('source_name', ''), 128, empty=True)
        if any(c in name for c in '/\\\n\r\t'): raise fail()
        if source == 'chat_import' and (not raw or not re.search(r'\.(txt|md|csv|json)\Z', name, re.I)):
            raise fail('invalid_request', '聊天导入仅接受已明确选择的 TXT/MD/CSV/JSON 文本')
        classification = 'rules' if category == 'auto' else 'manual'
        category = category_for(title, summary, product) if category == 'auto' else category
        payload = dict(title=title, summary=summary, category=category, classification=classification,
                       product=product, source=source, raw_text=raw, source_name=name)
        try:
            initial_status,initial_reason=status_fields(body.get('status','new'),body.get('reason'))
            initial_resolved=body.get('resolved_at')
            if initial_resolved is not None and (initial_status!='resolved' or type(initial_resolved) is not int or not 1577808000<=initial_resolved<=int(self.clock())):raise ValueError
            initial_closed=body.get('closed_at')
            if initial_closed is not None and (initial_status!='closed' or type(initial_closed) is not int or not 1577808000<=initial_closed<=int(self.clock())):raise ValueError
            if (initial_resolved is not None or initial_closed is not None) and body.get('structured'):
                business_day=body['structured']['feedback_date']
                if datetime.fromtimestamp(initial_resolved if initial_resolved is not None else initial_closed,SHANGHAI).date().isoformat()<business_day:raise ValueError
        except (ValueError,TypeError):raise fail() from None
        detail=body.get('structured')
        if detail is not None:payload['structured']=detail
        for key in ('notes','resolution'):
            if key in body:payload[key]=field_text(body[key],4000)
        if any(key in body for key in ('status','reason','resolved_at','closed_at')):payload['initial_workflow']=dict(status=initial_status,reason=initial_reason,resolved_at=initial_resolved,closed_at=initial_closed)
        digest = hashlib.sha256(json.dumps(payload, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
        priority = body.get('priority', 'P2')
        if priority not in PRIORITIES: raise fail()
        assignee_id = body.get('assignee_id')
        if assignee_id is not None: self._ident(assignee_id)
        if priority != 'P2' or assignee_id is not None:
            digest = hashlib.sha256((digest + json.dumps({'priority': priority, 'assignee_id': assignee_id}, sort_keys=True)).encode()).hexdigest()
        with self._user(token, with_db=True) as (user, account_db), self._db(write=True) as db:
            old = db.execute('SELECT ' + PUBLIC_COLUMNS + ',payload_hash FROM feedback_issues WHERE owner_id=? AND client_id=?', (user['id'], client)).fetchone()
            if old:
                if old['payload_hash'] != digest: raise fail('conflict', '同一提交标识不能重复用于不同内容', 409)
                return dict(issue=self._dto(old, user), created=False)
            selected=dict(product=product)
            if detail is not None:selected.update({key:detail.get(key,'') for key in ('firmware_version','issue_type','module','customer_tier')})
            self._validate_dictionary(db,selected)
            assignee = self._assignee(assignee_id, account_db)
            total, raw_total = db.execute('SELECT COUNT(*),COALESCE(SUM(raw_bytes+COALESCE(length(CAST(structured_json AS BLOB)),0)),0) FROM feedback_issues').fetchone()
            detail_bytes=len(json.dumps(detail,ensure_ascii=False).encode()) if detail is not None else 0
            if total >= 20000 or raw_total + raw_bytes + detail_bytes > 256 * 1024 * 1024:
                raise fail('capacity_reached', '团队反馈存储额度已达上限，请联系管理员', 409)
            now = int(self.clock())
            if db.execute('SELECT COUNT(*) FROM feedback_issues WHERE owner_id=? AND created_at>=?', (user['id'], now - 86400)).fetchone()[0] >= 100:
                raise fail('rate_limited', '今日提交数量已达上限', 429)
            ident = uuid.uuid4().hex
            db.execute('''INSERT INTO feedback_issues(id,client_id,payload_hash,owner_id,owner_username,owner_display_name,title,summary,
                category,product,source,status,classification,raw_text,source_name,raw_bytes,created_at,updated_at,
                priority,assignee_id,assignee_username,assignee_display_name,external_id,source_record_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)''',
                (ident, client, digest, user['id'], user['username'], user['display_name'], title, summary,
                 category, product, source, initial_status, classification, raw, name, raw_bytes, now, now,
                 priority, assignee['id'] if assignee else None, assignee['username'] if assignee else None, assignee['display_name'] if assignee else None,
                 None, None))
            db.execute('UPDATE feedback_issues SET status_reason=?,resolved_at=?,closed_at=? WHERE id=?',(initial_reason,initial_resolved,initial_closed,ident))
            if initial_status!='new':
                db.execute('INSERT INTO feedback_events(issue_id,actor_id,old_status,new_status,created_at,reason) VALUES (?,?,?,?,?,?)',(ident,user['id'],'new',initial_status,now,initial_reason))
            row = db.execute('SELECT ' + PUBLIC_COLUMNS + ' FROM feedback_issues WHERE id=?', (ident,)).fetchone()
            if detail is not None or 'notes' in body or 'resolution' in body:
                db.execute('UPDATE feedback_issues SET feedback_date=?,firmware_version=?,issue_type=?,user_uid=?,customer_tier=?,structured_json=?,notes=?,resolution=?,module=? WHERE id=?',
                           (detail['feedback_date'] if detail else None,detail.get('firmware_version','') if detail else '',detail['issue_type'] if detail else '',
                            detail.get('user_uid','') if detail else '',detail.get('customer_tier','') if detail else '',json.dumps(detail,ensure_ascii=False) if detail else None,
                            body.get('notes',''),body.get('resolution',''),detail.get('module','') if detail else '',ident))
                row=db.execute('SELECT '+PUBLIC_COLUMNS+' FROM feedback_issues WHERE id=?',(ident,)).fetchone()
            return dict(issue=self._dto(row, user), created=True)

    def issues(self, token, params):
        offset, limit = self._pagination(params)
        with self._user(token) as user, self._db() as db:
            where, values = self._query(params, user)
            total = db.execute('SELECT COUNT(*) FROM feedback_issues' + where, values).fetchone()[0]
            rows = db.execute('SELECT ' + PUBLIC_COLUMNS + ' FROM feedback_issues' + where + ' ORDER BY '+SORTS.get(params.get('sort'),'created_at DESC,id DESC')+' LIMIT ? OFFSET ?', [*values, limit, offset])
            return dict(items=[self._dto(row,user,brief=True) for row in rows], total=total, offset=offset, limit=limit,source_group=params.get('source_group'),source_scoping_supported=True)

    def issue(self, token, ident, *, raw=False):
        ident = self._ident(ident)
        with self._user(token) as user, self._db() as db:
            row = db.execute('SELECT ' + PUBLIC_COLUMNS + ' FROM feedback_issues WHERE id=?', (ident,)).fetchone()
            if row is None: raise fail('not_found', '反馈不存在', 404)
            self._visible(row, user)
            if not raw: return dict(issue=self._dto(row, user))
            private = db.execute('SELECT raw_text,source_name,raw_bytes,source_record_json,structured_json FROM feedback_issues WHERE id=?', (ident,)).fetchone()
            result = {key: private[key] for key in ('raw_text', 'source_name', 'raw_bytes')}
            if row['source'] == 'mobile_app':
                from data_gateway.mobile_feedback import source_record
                result['source_record'] = source_record(json.loads(private['source_record_json']))
            if private['structured_json'] is not None:result['structured']=json.loads(private['structured_json'])
            return dict(id=ident, source=row['source'], **result)

    @staticmethod
    def _check_version(row,expected,required=False):
        # Internal jobs/legacy in-process fixtures may omit the precondition.
        # Every external HTTP/native/local-provider write passes required=True.
        if expected is None:
            if required:raise fail('issue_version_required','Reload this feedback before saving; a record version is required',428)
            return
        if type(expected) is not int or not 1<=expected<=2**53-1:raise fail()
        if expected!=row['version']:raise fail('issue_version_conflict','This feedback changed. Reload it before saving your draft.',409)

    def set_status(self, token, ident, status, reason=None,expected_version=None,*,require_version=False):
        ident = self._ident(ident)
        if status not in STATUSES: raise fail()
        try:
            if reason is not None:reason=field_text(reason,1000)
            if status in ('deferred','closed'):
                if not reason or not reason.strip():raise ValueError
            elif reason:raise ValueError
        except (ValueError,TypeError,UnicodeError):raise fail('invalid_request','A reason is required for deferred/closed feedback') from None
        reason=reason or ''
        with self._user(token) as user, self._db(write=True) as db:
            row = db.execute('SELECT ' + PUBLIC_COLUMNS + ' FROM feedback_issues WHERE id=?', (ident,)).fetchone()
            if row is None: raise fail('not_found', '反馈不存在', 404)
            self._visible(row, user)
            self._active(row)
            if row['owner_id'] != user['id'] and user['role'] != 'admin' and row['assignee_id'] != user['id']: raise fail('forbidden', '仅提交者、管理员和负责人可修改状态', 403)
            self._check_version(row,expected_version,require_version)
            if row['status'] != status or row['status_reason']!=reason:
                now = int(self.clock())
                db.execute('INSERT INTO feedback_events(issue_id,actor_id,old_status,new_status,created_at,reason) VALUES (?,?,?,?,?,?)', (ident, user['id'], row['status'], status, now,reason))
                db.execute('UPDATE feedback_issues SET status=?,updated_at=?,resolved_at=?,closed_at=?,status_reason=? WHERE id=?',
                           (status,now,now if status=='resolved' else None,now if status=='closed' else None,reason,ident))
            return dict(issue=self._dto(db.execute('SELECT ' + PUBLIC_COLUMNS + ' FROM feedback_issues WHERE id=?', (ident,)).fetchone(), user))

    @staticmethod
    def _counts(db, where='', values=()):
        result = dict(total=0, new=0, in_progress=0, resolved=0,deferred=0,closed=0)
        for status, count in db.execute('SELECT status,COUNT(*) FROM feedback_issues' + where + ' GROUP BY status', values):
            result[status] = count; result['total'] += count
        return result

    def overview(self, token, params=None):
        params = params or {}
        with self._user(token) as user, self._db() as db:
            where, values = self._query(params, user, overview=True)
            latest = db.execute('SELECT id FROM feedback_reports ORDER BY week_start DESC LIMIT 1').fetchone()
            counts = self._counts(db, where, values)
            counts['unassigned'] = db.execute('SELECT COUNT(*) FROM feedback_issues' + where + " AND assignee_id IS NULL AND status IN ('new','in_progress')", values).fetchone()[0]
            counts['high_priority_open'] = db.execute('SELECT COUNT(*) FROM feedback_issues' + where + " AND priority IN ('P0','P1') AND status NOT IN ('resolved','closed')", values).fetchone()[0]
            owners = []
            for row in db.execute('SELECT assignee_id,assignee_username,assignee_display_name,COUNT(*) AS n FROM feedback_issues' + where + ' GROUP BY assignee_id,assignee_username,assignee_display_name ORDER BY n DESC,assignee_id', values):
                owners.append(dict(assignee=dict(id=row[0], username=row[1], display_name=row[2]) if row[0] else None, count=row[3]))
            first, end, lower, upper = self._window(params)
            base, base_values = self._query(params, user, overview=True, include_time=False)
            business_basis=params.get('date_basis','feedback' if params.get('source_group')=='mobile_app' else 'created')=='feedback'
            if first is None:
                earliest = db.execute('SELECT MIN('+('feedback_date' if business_basis else 'created_at')+') FROM feedback_issues' + base, base_values).fetchone()[0]
                first = (date.fromisoformat(earliest) if business_basis else datetime.fromtimestamp(earliest, SHANGHAI).date()) if earliest is not None else datetime.fromtimestamp(self.clock(), SHANGHAI).date()
                end = datetime.fromtimestamp(self.clock(), SHANGHAI).date() + timedelta(days=1)
                lower = int(datetime.combine(first, day_time.min, SHANGHAI).timestamp())
                upper = int(datetime.combine(end, day_time.min, SHANGHAI).timestamp())
            span = (end - first).days
            bucket = 'day' if span <= 90 else 'week' if span <= 730 else 'month' if span <= 3660 else 'year'
            def key(day):
                if bucket == 'week': return day - timedelta(days=day.weekday())
                if bucket == 'month': return day.replace(day=1)
                if bucket == 'year': return day.replace(month=1, day=1)
                return day
            points = {}
            day = first
            while day < end:
                label = key(day).isoformat()
                points.setdefault(label, dict(date=label, count=0, resolved=0))
                day += timedelta(days=1)
            for field, target in [('created_at', 'count'), ('resolved_at', 'resolved')]:
                if business_basis:
                    sql='SELECT feedback_date,COUNT(*) FROM feedback_issues'+base+' AND feedback_date>=? AND feedback_date<?'+(" AND status='resolved'" if target=='resolved' else '')+' GROUP BY 1'
                    interval=[first.isoformat(),end.isoformat()]
                else:
                    sql = 'SELECT date(' + field + ", 'unixepoch', '+8 hours'),COUNT(*) FROM feedback_issues" + base
                    sql += ' AND ' + field + '>=? AND ' + field + '<? GROUP BY 1'
                    interval=[lower,upper]
                for label, count in db.execute(sql, [*base_values,*interval]):
                    item = points.get(key(date.fromisoformat(label)).isoformat())
                    if item is not None: item[target] += count
            from data_gateway.app_feedback_sync import status as sync_status
            result=dict(enabled=True, schema_version=3, structured_feedback_supported=True,manual_workflow_supported=True,dictionary_options_enforced=True,version_conflicts_supported=True,mobile_app_import_supported=False,
                sources=[dict(source=source, count=count) for source, count in db.execute('SELECT source,COUNT(*) FROM feedback_issues' + where + ' GROUP BY source ORDER BY source', values)],
                current_user={key: bool(user[key]) if key == 'active' else user[key] for key in ('id', 'username', 'display_name', 'role', 'active')}, counts=counts,
                categories=[dict(category=key, count=count) for key, count in db.execute('SELECT category,COUNT(*) FROM feedback_issues' + where + ' GROUP BY category ORDER BY COUNT(*) DESC,category', values)],
                products=[dict(product=key, count=count) for key, count in db.execute('SELECT product,COUNT(*) FROM feedback_issues' + where + ' GROUP BY product ORDER BY COUNT(*) DESC,product LIMIT 20', values)],
                priorities=[dict(priority=key, count=count) for key, count in db.execute('SELECT priority,COUNT(*) FROM feedback_issues' + where + ' GROUP BY priority ORDER BY priority', values)],
                assignees=owners, trend=[points[key] for key in sorted(points)], trend_bucket=bucket,
                resolution_unknown_count=db.execute('SELECT COUNT(*) FROM feedback_issues' + where + " AND status='resolved' AND resolved_at IS NULL", values).fetchone()[0],
                latest_weekly_report_id=latest[0] if latest else None)
            result.update(source_group=params.get('source_group'),source_scoping_supported=True,date_basis='feedback' if business_basis else 'created')
            ai_enabled=False
            if self.weekly_ai is not None:
                try:self.weekly_ai.weekly_profile();ai_enabled=True
                except AccountError:pass
            result['app_ai']=dict(supported=True,enabled=ai_enabled,can_analyze=ai_enabled and user['role']=='admin')
            if params.get('source_group'):
                result.update(weekly_supported=False,latest_weekly_report_id=None)
            if params.get('source_group')=='mobile_app':
                from data_gateway.app_feedback_analysis import analysis
                from data_gateway.app_feedback_sync import ORGANIZED_SQL
                result['app_analysis']=analysis(db,where,values,base,base_values)
                reviewed=where+' AND '+ORGANIZED_SQL
                result['categories']=[dict(category=key,count=count) for key,count in db.execute('SELECT category,COUNT(*) FROM feedback_issues'+reviewed+' GROUP BY category ORDER BY COUNT(*) DESC,category',values)]
                result['products']=[dict(product=key,count=count) for key,count in db.execute('SELECT product,COUNT(*) FROM feedback_issues'+reviewed+' GROUP BY product ORDER BY COUNT(*) DESC,product LIMIT 20',values)]
            if user['role']=='admin':
                from data_gateway.app_feedback_sync import configured
                result['app_sync']=dict(sync_status(self),supported=True,can_sync=configured(self.app_sync_settings))
            durations=[]
            for feedback_day,resolved in db.execute('SELECT feedback_date,resolved_at FROM feedback_issues'+where+" AND status='resolved' AND feedback_date IS NOT NULL AND resolved_at IS NOT NULL",values):
                start=int(datetime.combine(date.fromisoformat(feedback_day),day_time.min,SHANGHAI).timestamp())
                if resolved>=start:durations.append((resolved-start)/86400)
            classified_where=reviewed if params.get('source_group')=='mobile_app' else where
            result.update(date_basis='feedback' if business_basis else 'created',
                          firmwares=[dict(firmware_version=k,count=n) for k,n in db.execute('SELECT firmware_version,COUNT(*) FROM feedback_issues'+where+" AND firmware_version!='' GROUP BY firmware_version ORDER BY COUNT(*) DESC,firmware_version LIMIT 20",values)],
                          issue_types=[dict(issue_type=k,count=n) for k,n in db.execute('SELECT issue_type,COUNT(*) FROM feedback_issues'+classified_where+" AND issue_type!='' GROUP BY issue_type ORDER BY COUNT(*) DESC,issue_type LIMIT 20",values)],
                          reporters=[dict(reporter=dict(id=row[0],username=row[1],display_name=row[2]),count=row[3]) for row in db.execute('SELECT owner_id,owner_username,owner_display_name,COUNT(*) FROM feedback_issues'+where+' GROUP BY owner_id,owner_username,owner_display_name ORDER BY COUNT(*) DESC,owner_id LIMIT 101',values)],
                          unknown_feedback_date_count=db.execute('SELECT COUNT(*) FROM feedback_issues'+base+' AND feedback_date IS NULL',base_values).fetchone()[0],
                          workflow=dict(active_count=counts['new']+counts['in_progress'],deferred_count=counts['deferred'],closed_count=counts['closed'],
                                        closure_rate=round((counts['resolved']+counts['closed'])/counts['total']*100,2) if counts['total'] else None,
                                        resolution_rate=round(counts['resolved']/counts['total']*100,2) if counts['total'] else None,
                                        average_resolution_days=round(sum(durations)/len(durations),2) if durations else None,resolution_sample_count=len(durations)))
            today=datetime.fromtimestamp(self.clock(),SHANGHAI).date()
            recent_points=[]
            recent_field='feedback_date' if business_basis else "date(created_at,'unixepoch','+8 hours')"
            recent_counts=dict(db.execute('SELECT '+recent_field+',COUNT(*) FROM feedback_issues'+base+' AND '+recent_field+'>=? AND '+recent_field+'<=? GROUP BY 1',[*base_values,(today-timedelta(days=13)).isoformat(),today.isoformat()]))
            for offset in range(13,-1,-1):
                label=(today-timedelta(days=offset)).isoformat()
                recent_points.append(dict(date=label,count=recent_counts.get(label,0)))
            result['recent14_trend']=recent_points
            result['recent7_count']=sum(point['count'] for point in recent_points[-7:])
            result['modules']=[dict(module=k,count=n) for k,n in db.execute('SELECT module,COUNT(*) FROM feedback_issues'+where+" AND module!='' GROUP BY module ORDER BY COUNT(*) DESC,module LIMIT 20",values)]
            result['issue_type_other_count']=db.execute('SELECT COUNT(*) FROM feedback_issues'+classified_where+" AND issue_type!=''",values).fetchone()[0]-sum(item['count'] for item in result['issue_types'])
            result['module_other_count']=db.execute('SELECT COUNT(*) FROM feedback_issues'+where+" AND module!=''",values).fetchone()[0]-sum(item['count'] for item in result['modules'])
            for reporter in result['reporters']:
                reporter['counts']=self._counts(db,where+' AND owner_id=?',[*values,reporter['reporter']['id']])
            from collections import Counter
            uids=Counter()
            for source,uid,record_json in db.execute('SELECT source,user_uid,source_record_json FROM feedback_issues'+where,values):
                if source=='mobile_app':
                    source_row=json.loads(record_json) if record_json else {}
                    uid=source_row.get('userid');namespace='app_userid'
                else:namespace='manual_uid'
                if uid:uids[(namespace,str(uid))]+=1
            result['top_uids']=[dict(namespace=namespace,uid=uid,count=count) for (namespace,uid),count in sorted(uids.items(),key=lambda pair:(-pair[1],pair[0]))[:10]]
            return result

    def options(self,token,body=None):
        with self._user(token) as user,self._db(write=body is not None) as db:
            if body is not None:
                if user['role']!='admin':raise fail('forbidden','Only administrators can edit shared options',403)
                try:
                    if not isinstance(body,dict) or set(body)!={'options'}:raise ValueError
                    value=validate_options(body['options'])
                except (ValueError,TypeError,UnicodeError):raise fail() from None
                if not value['issue_types']:raise fail('invalid_feedback_option','At least one issue type is required',400)
                db.execute('INSERT INTO feedback_options(singleton,options_json) VALUES (1,?) ON CONFLICT(singleton) DO UPDATE SET options_json=excluded.options_json',(json.dumps(value,ensure_ascii=False),))
            row=db.execute('SELECT options_json FROM feedback_options WHERE singleton=1').fetchone()
            value=json.loads(row[0]) if row else {key:list(ISSUE_TYPES) if key=='issue_types' else [] for key in OPTION_KEYS}
            return dict(options=value,can_manage=user['role']=='admin')

    def bulk(self,token,body,*,require_version=False):
        try:body=bulk_body(body)
        except (ValueError,TypeError,UnicodeError):raise fail() from None
        digest=hashlib.sha256(json.dumps(body,ensure_ascii=False,sort_keys=True).encode()).hexdigest()
        action,changes=body['action'],body['changes']
        with self._user(token,with_db=True) as (user,account_db),self._db(write=True) as db:
            old=db.execute('SELECT payload_hash,result_json FROM feedback_bulk_requests WHERE owner_id=? AND client_id=?',(user['id'],body['client_id'])).fetchone()
            if old and old['payload_hash']!=digest:raise fail('conflict','Bulk request changed; use a new request ID',409)
            if not old and db.execute('SELECT COUNT(*) FROM feedback_bulk_requests').fetchone()[0]>=20000:raise fail('capacity_reached','Bulk request storage limit reached',409)
            previous=json.loads(old['result_json']) if old else None
            results=[]
            for index,ident in enumerate(body['ids']):
                try:
                    row=db.execute('SELECT '+PUBLIC_COLUMNS+' FROM feedback_issues WHERE id=?',(ident,)).fetchone()
                    if row is None:raise fail('not_found','Feedback not found',404)
                    self._visible(row,user);self._active(row)
                    owner=user['role']=='admin' or row['owner_id']==user['id']
                    if not owner and not (action=='status' and row['assignee_id']==user['id']):raise fail('forbidden','Cannot update this feedback',403)
                    if previous is not None:
                        results.append(previous['results'][index]);continue
                    self._check_version(row,body.get('expected_versions',{}).get(ident),require_version)
                    updates={}
                    if action=='status':
                        status,reason=status_fields(changes['status'],changes.get('reason'))
                        if row['status']!=status or row['status_reason']!=reason:
                            now=int(self.clock())
                            updates=dict(status=status,status_reason=reason,resolved_at=now if status=='resolved' else None,closed_at=now if status=='closed' else None)
                            db.execute('INSERT INTO feedback_events(issue_id,actor_id,old_status,new_status,created_at,reason) VALUES (?,?,?,?,?,?)',(ident,user['id'],row['status'],status,now,reason))
                    elif action=='assign':
                        assigned=self._assignee(changes['assignee_id'],account_db)
                        updates=dict(assignee_id=assigned['id'] if assigned else None,assignee_username=assigned['username'] if assigned else None,assignee_display_name=assigned['display_name'] if assigned else None)
                    elif action=='priority':updates=dict(priority=changes['priority'])
                    else:updates=dict(archived=int(changes['archived']))
                    updates={key:value for key,value in updates.items() if row[key]!=value}
                    if updates:
                        db.execute('INSERT INTO feedback_detail_events(issue_id,actor_id,old_json,new_json,created_at) VALUES (?,?,?,?,?)',(ident,user['id'],json.dumps({key:row[key] for key in updates}),json.dumps(updates),int(self.clock())))
                        db.execute('UPDATE feedback_issues SET '+','.join(key+'=?' for key in updates)+',updated_at=? WHERE id=?',(*updates.values(),int(self.clock()),ident))
                    results.append(dict(id=ident,ok=True))
                except AccountError as error:results.append(dict(id=ident,ok=False,error_code=error.code))
            result=dict(results=results,succeeded=sum(item['ok'] for item in results),failed=sum(not item['ok'] for item in results),replayed=old is not None)
            if not old:db.execute('INSERT INTO feedback_bulk_requests(owner_id,client_id,payload_hash,result_json,created_at) VALUES (?,?,?,?,?)',(user['id'],body['client_id'],digest,json.dumps(result),int(self.clock())))
            return result

    def manage(self, token, ident, body,*,require_version=False):
        ident = self._ident(ident)
        if not isinstance(body, dict) or not body or set(body) - {'priority', 'assignee_id', 'archived','expected_version'}: raise fail()
        if 'priority' in body and body['priority'] not in PRIORITIES: raise fail()
        if 'archived' in body and type(body['archived']) is not bool: raise fail()
        with self._user(token, with_db=True) as (user, account_db), self._db(write=True) as db:
            row=self._private_issue(db,user,ident)
            self._active(row);self._check_version(row,body.get('expected_version'),require_version)
            assigned = self._assignee(body['assignee_id'], account_db) if 'assignee_id' in body else None
            changes, values = [], []
            for field in ('priority', 'archived'):
                if field in body: changes.append(field + '=?'); values.append(int(body[field]) if field == 'archived' else body[field])
            if 'assignee_id' in body:
                changes.extend(['assignee_id=?', 'assignee_username=?', 'assignee_display_name=?'])
                values.extend([assigned['id'], assigned['username'], assigned['display_name']] if assigned else [None, None, None])
            changes.append('updated_at=?'); values.extend([int(self.clock()), ident])
            db.execute('UPDATE feedback_issues SET ' + ','.join(changes) + ' WHERE id=?', values)
            return {'issue': self._dto(db.execute('SELECT ' + PUBLIC_COLUMNS + ' FROM feedback_issues WHERE id=?', (ident,)).fetchone(), user)}

    def edit(self,token,ident,body,*,require_version=False):
        ident=self._ident(ident)
        allowed={'structured','title','summary','product','notes','resolution','expected_version'}
        if not isinstance(body,dict) or not body or set(body)-allowed:raise fail()
        with self._user(token) as user,self._db(write=True) as db:
            row=db.execute('SELECT '+PUBLIC_COLUMNS+',structured_json,user_uid,customer_tier FROM feedback_issues WHERE id=?',(ident,)).fetchone()
            if row is None:raise fail('not_found','Feedback not found',404)
            self._visible(row,user);self._active(row)
            owner=row['owner_id']==user['id'] or user['role']=='admin'
            if not owner and row['assignee_id']!=user['id']:raise fail('forbidden','Cannot edit feedback',403)
            if set(body)-{'notes','resolution','expected_version'} and (not owner or row['source']=='mobile_app'):
                raise fail('forbidden','App source is read-only; only authorized manual feedback can be edited',403)
            self._check_version(row,body.get('expected_version'),require_version)
            updates={}
            try:
                for key,limit in (('title',120),('summary',1200),('product',80),('notes',4000),('resolution',4000)):
                    if key in body:updates[key]=field_text(body[key],limit,required=key in ('title','summary'))
                if 'structured' in body:
                    patch=validate_structured(body['structured'],partial=True)
                    detail=json.loads(row['structured_json']) if row['structured_json'] else {}
                    detail.update(patch)
                    updates['structured_json']=json.dumps(detail,ensure_ascii=False)
                    for key in ('feedback_date','firmware_version','issue_type','user_uid','customer_tier','module'):
                        if key in patch:updates[key]=patch[key]
            except (ValueError,TypeError,UnicodeError):raise fail() from None
            updates={key:value for key,value in updates.items() if row[key]!=value}
            self._validate_dictionary(db,updates)
            if 'structured_json' in updates:
                changed_detail=json.loads(updates['structured_json'])
                if changed_detail.get('description') and changed_detail.get('description')!=(json.loads(row['structured_json'] or '{}')).get('description'):
                    derived=changed_detail['description'].strip()[:1200]
                    if 'summary' not in body:updates['summary']=derived
                    if 'title' not in body:updates['title']=derived.splitlines()[0][:120]
            if 'structured_json' in updates:
                total=db.execute('SELECT COALESCE(SUM(raw_bytes+COALESCE(length(CAST(structured_json AS BLOB)),0)),0) FROM feedback_issues').fetchone()[0]
                if total+len(updates['structured_json'].encode())-len((row['structured_json'] or '').encode())>256*1024*1024:
                    raise fail('capacity_reached','Private feedback storage limit reached',409)
            if updates:
                now=int(self.clock())
                db.execute('INSERT INTO feedback_detail_events(issue_id,actor_id,old_json,new_json,created_at) VALUES (?,?,?,?,?)',
                           (ident,user['id'],json.dumps({key:row[key] for key in updates},ensure_ascii=False),json.dumps(updates,ensure_ascii=False),now))
                db.execute('UPDATE feedback_issues SET '+','.join(key+'=?' for key in updates)+',updated_at=? WHERE id=?',(*updates.values(),now,ident))
            return {'issue':self._dto(db.execute('SELECT '+PUBLIC_COLUMNS+' FROM feedback_issues WHERE id=?',(ident,)).fetchone(),user)}

    def app_analysis(self,token,body):
        from data_gateway.app_feedback_ai import run
        return run(self,token,body)

    def app_sync(self,token,body=None):
        from data_gateway.app_feedback_sync import status, synchronize, configured, SyncError
        with self._user(token) as user:
            if user['role']!='admin':raise fail('forbidden','Only administrators can synchronize App feedback',403)
            if body is not None:
                if body!={}:raise fail()
                try:synchronize(self)
                except SyncError as error:raise fail(error.code,'App feedback synchronization did not complete; retry from the saved checkpoint',409 if error.code=='already_running' else 503) from None
            return dict(sync=dict(status(self),supported=True,can_sync=configured(self.app_sync_settings)))

    def organize(self,token,ident,body):
        ident=self._ident(ident)
        if not isinstance(body,dict) or set(body)-{'expected_version','title','summary','product','structured'} or not {'title','summary','product','expected_version'}<=set(body):raise fail()
        with self._user(token) as user,self._db(write=True) as db:
            row=db.execute('SELECT '+PUBLIC_COLUMNS+',structured_json FROM feedback_issues WHERE id=?',(ident,)).fetchone()
            if row is None:raise fail('not_found','Feedback not found',404)
            self._visible(row,user);self._active(row)
            if row['source']!='mobile_app' or not (user['role']=='admin' or row['assignee_id']==user['id']):raise fail('forbidden','Only administrators or the assignee can organize App feedback',403)
            self._check_version(row,body['expected_version'],True)
            try:
                updates={key:field_text(body[key],limit,required=key in ('title','summary')) for key,limit in (('title',120),('summary',1200),('product',80))}
                detail=validate_structured(body.get('structured',{}),partial=True)
                if set(detail)-{'module','firmware_version','issue_type'}:raise ValueError()
            except (ValueError,TypeError,UnicodeError):raise fail() from None
            updates.update(detail);self._validate_dictionary(db,updates)
            existing=json.loads(row['structured_json'] or '{}');existing.update(detail)
            updates['structured_json']=json.dumps(existing,ensure_ascii=False)
            updates['category']=category_for(updates['title'],updates['summary'],updates['product'])
            updates['classification']='manual'
            now=int(self.clock())
            event=dict(updates,app_review_hash=row['payload_hash'])
            db.execute('INSERT INTO feedback_detail_events(issue_id,actor_id,old_json,new_json,created_at) VALUES (?,?,?,?,?)',(ident,user['id'],'{}',json.dumps(event,ensure_ascii=False),now))
            db.execute('UPDATE feedback_issues SET '+','.join(key+'=?' for key in updates)+',updated_at=? WHERE id=?',(*updates.values(),now,ident))
            return dict(issue=self._dto(db.execute('SELECT '+PUBLIC_COLUMNS+' FROM feedback_issues WHERE id=?',(ident,)).fetchone(),user))

    def export_csv(self,token,params):
        # Shared, reviewed columns only. Customer/UID/source description columns
        # are deliberately absent, including for an administrator's download.
        with self._user(token) as user,self._db() as db:
            clean={key:value for key,value in params.items() if key not in ('offset','limit')}
            where,values=self._query(clean,user)
            total=db.execute('SELECT COUNT(*) FROM feedback_issues'+where,values).fetchone()[0]
            if total>1000:raise fail('export_too_large','Narrow the filters before exporting more than 1000 rows',413)
            rows=db.execute('SELECT '+PUBLIC_COLUMNS+' FROM feedback_issues'+where+' ORDER BY '+SORTS.get(clean.get('sort'),'created_at DESC,id DESC'),values)
            output=io.StringIO(newline='');writer=csv.writer(output)
            columns=('id','source','feedback_date','created_at','title','summary','product','firmware_version','issue_type','module','priority','status','owner_display_name','assignee_display_name','notes','resolution','status_reason','resolved_at','closed_at')
            writer.writerow(columns)
            def safe(value):
                value='' if value is None else str(value)
                return "'"+value if value.lstrip(' \t\r\n').startswith(('=','+','-','@')) or value.startswith(('\t','\r','\n')) else value
            for row in rows:writer.writerow(safe(row[key]) for key in columns)
            data=('\ufeff'+output.getvalue()).encode('utf-8')
            if len(data)>4*1024*1024:raise fail('export_too_large','Export exceeds 4MiB; narrow the filters',413)
            return data

    @staticmethod
    def _private_issue(db, user, ident):
        row = db.execute('SELECT owner_id,withdrawn,version FROM feedback_issues WHERE id=?', (ident,)).fetchone()
        if row is None: raise fail('not_found', '反馈不存在', 404)
        Feedback._visible(row, user)
        if row['owner_id'] != user['id'] and user['role'] != 'admin': raise fail('forbidden', '仅提交者和管理员可访问私有材料或管理反馈', 403)

        return row

    @staticmethod
    def _visible(row, user):
        if row['withdrawn'] and row['owner_id'] != user['id'] and user['role'] != 'admin':
            raise fail('not_found', 'Issue not found', 404)

    @staticmethod
    def _active(row):
        if row['withdrawn']: raise fail('issue_withdrawn', 'Restore feedback before making changes', 409)

    def withdraw(self, token, ident, body,*,require_version=False):
        ident = self._ident(ident)
        if not isinstance(body, dict) or set(body)-{'withdrawn','expected_version'} or 'withdrawn' not in body or type(body['withdrawn']) is not bool: raise fail()
        with self._user(token) as user, self._db(write=True) as db:
            row = self._private_issue(db, user, ident)
            self._check_version(row,body.get('expected_version'),require_version)
            if bool(row['withdrawn']) != body['withdrawn']:
                now = int(self.clock())
                db.execute('UPDATE feedback_issues SET withdrawn=?,withdrawn_at=?,updated_at=? WHERE id=?', (int(body['withdrawn']), now if body['withdrawn'] else None, now, ident))
            return {'issue': self._dto(db.execute('SELECT ' + PUBLIC_COLUMNS + ' FROM feedback_issues WHERE id=?', (ident,)).fetchone(), user)}

    @staticmethod
    def _attachment(row):
        return dict(id=row['id'], mime=row['mime'], bytes=row['byte_count'], width=row['width'],
                    height=row['height'], created_at=row['created_at'], position=row['position'])

    @staticmethod
    def _readable_issue(db,user,ident):
        row=db.execute('SELECT owner_id,withdrawn,version FROM feedback_issues WHERE id=?',(ident,)).fetchone()
        if row is None:raise fail('not_found','Issue not found',404)
        Feedback._visible(row,user)
        return row

    def attachments(self, token, ident):
        ident = self._ident(ident)
        with self._user(token) as user, self._db() as db:
            self._readable_issue(db, user, ident)
            return {'items': [self._attachment(row) for row in db.execute('SELECT id,mime,byte_count,width,height,created_at,position FROM feedback_attachments WHERE issue_id=? ORDER BY position,id', (ident,))]}

    def authorize_attachment_upload(self,token,ident):
        ident=self._ident(ident)
        with self._user(token) as user,self._db() as db:
            self._active(self._private_issue(db,user,ident))

    def upload_attachment(self, token, ident, client_id, data, mime):
        from data_gateway.feedback_images import validate_image, IMAGE_LIMIT
        ident = self._ident(ident)
        if not isinstance(client_id, str) or not re.fullmatch(r'[A-Za-z0-9_-]{16,80}', client_id): raise fail()
        if not isinstance(data, bytes): raise fail()
        if len(data) > IMAGE_LIMIT: raise fail('image_too_large', '截图不能超过 5MiB', 413)
        if mime not in ('image/png', 'image/jpeg', 'image/webp'): raise fail('invalid_attachment', '仅支持 PNG/JPEG/WebP', 415)
        hashing = hashlib.sha256(data); hashing.update(mime.encode('ascii')); digest = hashing.hexdigest()
        with self._user(token) as user, self._db() as db:
            self._active(self._private_issue(db, user, ident))
            existing = db.execute('SELECT id,mime,byte_count,width,height,created_at,position,payload_hash FROM feedback_attachments WHERE issue_id=? AND client_id=?', (ident, client_id)).fetchone()
            if existing:
                if existing['payload_hash'] != digest: raise fail('conflict', '附件提交标识已用于不同内容', 409)
                return dict(attachment=self._attachment(existing), created=False)
        dimensions = validate_image(data, mime)
        with self._user(token) as user, self._db(write=True) as db:
            self._active(self._private_issue(db, user, ident))
            existing = db.execute('SELECT id,mime,byte_count,width,height,created_at,position,payload_hash FROM feedback_attachments WHERE issue_id=? AND client_id=?', (ident, client_id)).fetchone()
            if existing:
                if existing['payload_hash'] != digest: raise fail('conflict', '附件提交标识已用于不同内容', 409)
                return dict(attachment=self._attachment(existing), created=False)
            count, total, position = db.execute('SELECT COUNT(*),COALESCE(SUM(byte_count),0),COALESCE(MAX(position),-1)+1 FROM feedback_attachments WHERE issue_id=?', (ident,)).fetchone()
            global_total = db.execute('SELECT COALESCE(SUM(byte_count),0) FROM feedback_attachments').fetchone()[0]
            if count >= 10 or total + len(data) > 50 * 1024 * 1024 or global_total + len(data) > 256 * 1024 * 1024:
                raise fail('capacity_reached', '截图数量或存储额度已达上限', 409)
            aid = uuid.uuid4().hex
            db.execute('INSERT INTO feedback_attachments VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
                (aid, ident, client_id, digest, mime, len(data), dimensions['width'], dimensions['height'], int(self.clock()), position, user['id'], data))
            row = db.execute('SELECT id,mime,byte_count,width,height,created_at,position FROM feedback_attachments WHERE id=?', (aid,)).fetchone()
            return dict(attachment=self._attachment(row), created=True)

    def attachment(self, token, ident, aid):
        ident, aid = self._ident(ident), self._ident(aid)
        with self._user(token) as user, self._db() as db:
            self._readable_issue(db, user, ident)
            row = db.execute('SELECT mime,blob FROM feedback_attachments WHERE id=? AND issue_id=?', (aid, ident)).fetchone()
            if row is None: raise fail('not_found', '截图不存在', 404)
            return dict(mime=row['mime'], data=bytes(row['blob']))

    @staticmethod
    def _meta(row):
        return {**{key: row[key] for key in ('id', 'week_start', 'week_end', 'generated_at', 'issue_count')}, 'method': 'rules-v1', 'model_status': 'not_enabled'}

    def _report_snapshot_current(self,db,report):
        _,_,lower,upper=week_bounds(report['week_start'])
        refs=set(report.get('source_issue_ids',[]))
        for question in report.get('questions',[]):refs.update(question.get('source_issue_ids',[]))
        if refs:
            placeholders=','.join('?' for _ in refs)
            if {row[0] for row in db.execute('SELECT id FROM feedback_issues WHERE withdrawn=0 AND id IN ('+placeholders+')',tuple(refs))}!=refs:return False
        if 'analysis' in report:
            from data_gateway.weekly_analysis import analysis_visible
            return analysis_visible(db,report['analysis'],upper)
        # Legacy immutable snapshots have no full input hash. Compare their real
        # public projection, not the existence of unrelated historical withdrawals.
        current=db.execute('SELECT COUNT(*) FROM feedback_issues WHERE withdrawn=0 AND created_at>=? AND created_at<?',(lower,upper)).fetchone()[0]
        return current==report['source_issue_count']

    def reports(self, token, params):
        if set(params) - {'offset', 'limit','source_group'}: raise fail()
        offset, limit = self._pagination(params)
        with self._user(token), self._db() as db:
            if params.get('source_group'):
                if params['source_group'] not in ('manual','mobile_app'):raise fail()
                return dict(items=[],total=0,offset=offset,limit=limit,source_group=params['source_group'],source_scoping_supported=True,weekly_supported=False,unsupported_reason='source_scope_not_supported')
            items = []
            for row in db.execute('SELECT id,week_start,week_end,generated_at,issue_count,report_json FROM feedback_reports ORDER BY week_start DESC LIMIT ? OFFSET ?', (limit, offset)):
                item = self._meta(row)
                _, _, lower, upper = week_bounds(row['week_start'])
                stored=json.loads(row['report_json'])
                if not self._report_snapshot_current(db,stored):
                    item.update(issue_count=db.execute('SELECT COUNT(*) FROM feedback_issues WHERE withdrawn=0 AND created_at>=? AND created_at<?', (lower, upper)).fetchone()[0], filtered_withdrawn=True, projection='current_visible')
                ai = self._ai_read(row["id"])
                if ai is not None: item["ai_status"] = "failed" if ai.get("_invalid") else "stale" if item.get("filtered_withdrawn") else self._ai_visible(db, ai)["status"]
                items.append(item)
            return dict(items=items, total=db.execute('SELECT COUNT(*) FROM feedback_reports').fetchone()[0], offset=offset, limit=limit)

    def report(self, token, ident):
        if not isinstance(ident, str) or not re.fullmatch(r'week_\d{4}-\d{2}-\d{2}', ident): raise fail()
        with self._user(token), self._db() as db:
            row = db.execute('SELECT report_json FROM feedback_reports WHERE id=?', (ident,)).fetchone()
            if row is None: raise fail('not_found', '周报尚未生成', 404)
            report = json.loads(row[0])
            _, _, lower, upper = week_bounds(report['week_start'])
            if not self._report_snapshot_current(db,report):
                report = self._build_report(db, report['week_start'], report['week_end'], report['generated_at'])
                report.update(filtered_withdrawn=True, projection='current_visible')
            ai = self._ai_read(ident)
            if ai is not None:
                ai = self._ai_empty('failed',report['source_issue_count'],0) if ai.get('_invalid') else self._ai_visible(db, ai)
                if report.get('filtered_withdrawn') or not set(ai['source_issue_ids']) <= set(report['source_issue_ids']):
                    ai = self._ai_empty('stale', report['source_issue_count'], ai['generated_at'])
                report['ai'] = ai
            return {'report': report}

    def _build_report(self, db, start, end, generated_at):
        _, _, lower, upper = week_bounds(start)
        where, bounds = ' WHERE withdrawn=0 AND created_at>=? AND created_at<?', (lower, upper)
        counts = self._counts(db, where, bounds)
        categories = [dict(category=key, count=count) for key, count in db.execute('SELECT category,COUNT(*) FROM feedback_issues' + where + ' GROUP BY category ORDER BY COUNT(*) DESC,category', bounds)]
        products = [dict(product=key, count=count) for key, count in db.execute('SELECT product,COUNT(*) FROM feedback_issues' + where + ' GROUP BY product ORDER BY COUNT(*) DESC,product LIMIT 20', bounds)]
        groups = {}; sources = []
        for row in db.execute('SELECT ' + WEEK_COLUMNS + ' FROM feedback_issues' + where + ' ORDER BY created_at,id', bounds):
            if len(sources) < 200: sources.append(row['id'])
            key = (row['category'], row['product'], re.sub(r'\s+', '', row['title']).casefold())
            item = groups.setdefault(key, dict(title=row['title'], summary=row['summary'][:200], category=row['category'], product=row['product'], count=0, source_issue_ids=[]))
            item['count'] += 1
            if len(item['source_issue_ids']) < 10: item['source_issue_ids'].append(row['id'])
        questions = sorted(groups.values(), key=lambda item: (-item['count'], item['title'], item['product']))[:10]
        summary = f'{start} 至 {end}（上海时区，结束日期不含）：收到 {counts["total"]} 条反馈。规则统计汇总。\n'
        summary += '\n'.join(f'- {item["category"]} / {item["product"] or "未指定产品"}：{item["title"]}（{item["count"]}条）\n  {item["summary"]}' for item in questions)
        report = dict(id='week_' + start, week_start=start, week_end=end, generated_at=generated_at, issue_count=counts['total'], method='rules-v1', model_status='not_enabled',
            counts=counts, categories=categories, products=products, questions=questions, summary_text=summary,
            source_issue_ids=sources, source_issue_count=counts['total'], source_ids_truncated=counts['total'] > len(sources),
            questions_truncated=len(groups) > len(questions), question_group_count=len(groups))
        from data_gateway.weekly_analysis import build_analysis
        report['analysis']=build_analysis(db,lower,upper,int(self.clock()))
        return report

    def generate_week(self, start=None):
        """Server timer entry. Explicit public projection; raw/filenames never selected."""
        start, end, lower, upper = week_bounds(start or previous_week(self.clock()))
        if upper > self.clock(): raise fail('invalid_request', '只能生成已经结束的完整周报')
        ident = 'week_' + start
        with self._db(write=True) as db:
            existing = db.execute('SELECT report_json FROM feedback_reports WHERE id=?', (ident,)).fetchone()
            if existing: return json.loads(existing[0])
            report = self._build_report(db, start, end, int(self.clock()))
            encoded = json.dumps(report, ensure_ascii=False, separators=(',', ':'))
            if len(encoded.encode()) > PUBLIC_LIMIT: raise fail('service_unavailable', '周报展示数据超过安全限额', 503)
            db.execute('INSERT INTO feedback_reports VALUES (?,?,?,?,?,?)', (ident, start, end, report['generated_at'], report['issue_count'], encoded))
        if (self.weekly_ai is not None and start == previous_week(self.clock())
                and (not getattr(self,'weekly_ai_publish_from',None) or start>=self.weekly_ai_publish_from)):
            try: self.enrich_week(start)
            except (AccountError, OSError, sqlite3.Error, ValueError): pass
        return report

    def generate_due_weeks(self):
        """Bounded catch-up after timer/server downtime; existing reports remain immutable."""
        last = date.fromisoformat(previous_week(self.clock()))
        with self._db() as db:
            earliest = db.execute('SELECT MIN(created_at) FROM feedback_issues').fetchone()[0]
            first_report = db.execute('SELECT MIN(week_start) FROM feedback_reports').fetchone()[0]
            dates = [last]
            if earliest is not None:
                day = datetime.fromtimestamp(earliest, SHANGHAI).date()
                dates.append(day - timedelta(days=day.weekday()))
            if first_report: dates.append(date.fromisoformat(first_report))
            current = min(dates)
            existing = {row[0] for row in db.execute('SELECT week_start FROM feedback_reports')}
        due = []
        while current <= last:
            if current.isoformat() not in existing: due.append(current.isoformat())
            current += timedelta(days=7)
        reports = [self.generate_week(value) for value in due[:52]]
        return dict(generated_ids=[report['id'] for report in reports], pending_weeks=max(0, len(due) - 52), method='rules-v1', model_status='not_enabled')

    def _archive_legacy_report(self, backup):
        """Durably archive exact old rows BEFORE changing either database."""
        directory=self.database.parent/'weekly-report-backups'
        for ancestor in (directory,*directory.parents):
            if ancestor.is_symlink():raise fail('report_replacement_unavailable','Linked backup directory is not supported',409)
        directory.mkdir(mode=0o700,exist_ok=True)
        os.chmod(directory,0o700)
        encoded=json.dumps(backup,ensure_ascii=False,sort_keys=True,separators=(',',':')).encode('utf-8')
        digest=hashlib.sha256(encoded).hexdigest()
        path=directory/(backup['week_id']+'-'+digest+'.json')
        if path.is_symlink():raise fail('report_replacement_unavailable','Linked archive is not supported',409)
        try:
            descriptor=os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
        except FileExistsError:
            if not path.is_file() or path.read_bytes()!=encoded:raise fail('report_replacement_unavailable','Backup integrity check failed',409)
        else:
            with os.fdopen(descriptor,'wb') as stream:
                stream.write(encoded);stream.flush();os.fsync(stream.fileno())
        # Persist the directory entry on Linux before committing the replacement.
        if os.name=='posix':
            descriptor=os.open(directory,os.O_RDONLY|os.O_DIRECTORY)
            try:os.fsync(descriptor)
            finally:os.close(descriptor)
        return path

    def replace_legacy_week(self,start):
        """Explicit operator-only, single-week replacement. Never called by GET or timers.

        Keeps one stable report ID. Exact previous rules/AI rows remain only in a
        private archive; incoming feedback, events and attachments are untouched.
        No model is called here. Subsequent explicit enrichment has one new claim.
        """
        start,end,_,upper=week_bounds(start)
        if upper>self.clock():raise fail('invalid_request','Only a completed Shanghai week can be replaced',400)
        ident='week_'+start
        ai=self.ai_database
        if not self.database.is_file():raise fail('report_replacement_unavailable','Existing feedback database is required',409)
        if ai==self.database or ai==self.accounts.database:raise fail('report_replacement_unavailable','A dedicated weekly AI database is required',409)
        for path in (self.database,ai):
            for ancestor in (path,*path.parents):
                if ancestor.is_symlink():raise fail('report_replacement_unavailable','Linked database is not supported',409)
        if ai.exists() and not ai.is_file():raise fail('report_replacement_unavailable','Weekly AI database is unavailable',409)
        with closing(sqlite3.connect(self.database,timeout=15,isolation_level=None)) as db:
            db.row_factory=sqlite3.Row
            attached=False
            if ai.is_file():
                db.execute('ATTACH DATABASE ? AS previous_ai',(str(ai),));attached=True
                tables={row[0] for row in db.execute("SELECT name FROM previous_ai.sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")}
                if tables-{'weekly_ai'}:raise fail('report_replacement_unavailable','A dedicated weekly AI database is required',409)
                has_ai_table='weekly_ai' in tables
            else:has_ai_table=False
            # Multi-database SQLite atomic commit requires rollback journals.
            for schema in ('main',*(('previous_ai',) if attached else ())):
                if db.execute('PRAGMA '+schema+'.journal_mode').fetchone()[0] not in ('delete','truncate','persist'):
                    raise fail('report_replacement_unavailable','Finish database checkpointing before replacement',409)
                if db.execute('PRAGMA '+schema+'.synchronous').fetchone()[0]<2:
                    raise fail('report_replacement_unavailable','Durable database settings are required',409)
            db.execute('BEGIN IMMEDIATE')
            try:
                old=db.execute('SELECT * FROM feedback_reports WHERE id=?',(ident,)).fetchone()
                original=json.loads(old['report_json']) if old else None
                if original and isinstance(original.get('analysis'),dict) and original['analysis'].get('version')==1:
                    db.rollback()
                    return dict(original,replaced=False,created=False,backup_created=False)
                old_ai=db.execute('SELECT report_id,value_json FROM previous_ai.weekly_ai WHERE report_id=?',(ident,)).fetchone() if has_ai_table else None
                if old_ai:
                    try:prior=json.loads(old_ai['value_json'])
                    except (ValueError,TypeError):prior={}
                    if prior.get('status')=='pending' and int(self.clock())-prior.get('generated_at',int(self.clock()))<600:
                        raise fail('report_replacement_busy','Wait for the in-flight model request before replacing this week',409)
                generated=int(self.clock())
                report=self._build_report(db,start,end,generated)
                if original:
                    report['rebuild']=dict(reason='legacy_format_replacement',rebuilt_at=generated,
                        previous_generated_at=original['generated_at'],source_scope='current_visible')
                encoded=json.dumps(report,ensure_ascii=False,separators=(',',':'))
                if len(encoded.encode('utf-8'))>PUBLIC_LIMIT:raise fail('service_unavailable','Weekly report exceeds the supported size',503)
                backup_created=old is not None or old_ai is not None
                if backup_created:
                    self._archive_legacy_report(dict(version=1,week_id=ident,rules_row=dict(old) if old else None,
                        ai_row=dict(old_ai) if old_ai else None,
                        rules_sha256=hashlib.sha256(old['report_json'].encode('utf-8')).hexdigest() if old else None,
                        ai_sha256=hashlib.sha256(old_ai['value_json'].encode('utf-8')).hexdigest() if old_ai else None))
                if old:
                    db.execute('UPDATE feedback_reports SET week_start=?,week_end=?,generated_at=?,issue_count=?,report_json=? WHERE id=?',
                        (start,end,generated,report['issue_count'],encoded,ident))
                else:
                    db.execute('INSERT INTO feedback_reports VALUES (?,?,?,?,?,?)',(ident,start,end,generated,report['issue_count'],encoded))
                if old_ai:db.execute('DELETE FROM previous_ai.weekly_ai WHERE report_id=?',(ident,))
                db.commit()
                return dict(report,replaced=old is not None,created=old is None,backup_created=backup_created)
            except BaseException:
                db.rollback();raise


    @contextmanager
    def _ai_db(self):
        path = self.ai_database
        if path == self.database or path == self.accounts.database or path.is_symlink():
            raise ValueError('Weekly AI requires a separate ordinary SQLite file')
        path.parent.mkdir(parents=True, exist_ok=True)
        db = sqlite3.connect(path, timeout=10)
        os.chmod(path, 0o600)
        try:
            tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")}
            if tables - {'weekly_ai'}: raise ValueError('Dedicated weekly AI database required')
            db.execute('CREATE TABLE IF NOT EXISTS weekly_ai (report_id TEXT PRIMARY KEY, value_json TEXT NOT NULL)')
            db.commit()
            db.row_factory = sqlite3.Row
            yield db
        finally:
            db.close()

    @staticmethod
    def _ai_empty(status, total, generated_at):
        return dict(status=status, method='model-v1', generated_at=generated_at, profile=None,
            coverage=dict(total_issue_count=total, included_issue_count=0, truncated=total>0),
            source_issue_ids=[], summary=None)

    def _ai_read(self, ident):
        # GET never creates a database, claims work or calls a provider.
        if not self.ai_database.exists(): return None
        if self.ai_database.is_symlink(): return None
        try:
            with closing(sqlite3.connect(self.ai_database.as_uri()+'?mode=ro',uri=True,timeout=2)) as db:
                row=db.execute('SELECT value_json FROM weekly_ai WHERE report_id=?',(ident,)).fetchone()
                if row is None: return None
                try: return self._ai_validate(json.loads(row[0]))
                except (ValueError,TypeError,KeyError,AccountError,RecursionError): return {'_invalid':True}
        except (OSError,sqlite3.Error,ValueError):
            return None

    @staticmethod
    def _ai_validate(value):
        if (not isinstance(value,dict) or set(value)-{'status','method','generated_at','profile','coverage','source_issue_ids','summary','retry','provider_attempted','snapshot'}
                or not {'status','method','generated_at','profile','coverage','source_issue_ids','summary'}<=set(value)): raise ValueError()
        if value['status'] not in ('ready','pending','failed','not_enabled','empty','stale') or value['method']!='model-v1': raise ValueError()
        if type(value['generated_at']) is not int or value['generated_at']<0: raise ValueError()
        if 'provider_attempted' in value and type(value['provider_attempted']) is not bool:raise ValueError()
        if 'snapshot' in value:
            snapshot=value['snapshot']
            if (not isinstance(snapshot,dict) or set(snapshot)!={'week_start','visibility_hash'}
                    or not isinstance(snapshot['visibility_hash'],str) or not re.fullmatch('[a-f0-9]{64}',snapshot['visibility_hash'])):raise ValueError()
            week_bounds(snapshot['week_start'])
        if 'retry' in value:
            retry=value['retry']
            if (not isinstance(retry,dict) or set(retry)!={'attempts','next_retry_at','safe_to_retry'}
                    or type(retry['attempts']) is not int or not 1<=retry['attempts']<=3
                    or type(retry['next_retry_at']) is not int or retry['next_retry_at']<0
                    or type(retry['safe_to_retry']) is not bool):raise ValueError()
        ids=value['source_issue_ids']; coverage=value['coverage']
        if (not isinstance(ids,list) or len(ids)>50 or any(not isinstance(i,str) or not re.fullmatch('[a-f0-9]{32}',i) for i in ids)
                or len(set(ids))!=len(ids)): raise ValueError()
        if not isinstance(coverage,dict) or set(coverage)!={'total_issue_count','included_issue_count','truncated'}: raise ValueError()
        total,included=coverage['total_issue_count'],coverage['included_issue_count']
        if type(total) is not int or type(included) is not int or not 0<=included<=total or included!=len(ids): raise ValueError()
        if type(coverage['truncated']) is not bool or coverage['truncated']!=(included<total): raise ValueError()
        profile=value['profile']
        if profile is not None:
            if not isinstance(profile,dict) or set(profile)!={'id','label','model','vision'}: raise ValueError()
            if not isinstance(profile['id'],str) or not re.fullmatch('[A-Za-z0-9][A-Za-z0-9_-]{0,63}',profile['id']) or type(profile['vision']) is not bool: raise ValueError()
            text(profile['label'],80); text(profile['model'],120)
        summary=value['summary']
        if value['status']!='ready':
            if summary is not None: raise ValueError()
            return value
        if (profile is None or not isinstance(summary,dict) or set(summary)-{'overview','highlights','recommendations','themes','outcomes','actions'}
                or not {'overview','highlights','recommendations'}<=set(summary)): raise ValueError()
        text(summary['overview'],1200)
        for key in ('highlights','recommendations',*(key for key in ('themes','outcomes','actions') if key in summary)):
            items=summary[key]
            if not isinstance(items,list) or len(items)>5: raise ValueError()
            for item in items:
                if not isinstance(item,dict) or set(item)!={'text','source_issue_ids'}: raise ValueError()
                text(item['text'],600)
                refs=item['source_issue_ids']
                if (not isinstance(refs,list) or not 1<=len(refs)<=10 or any(not isinstance(i,str) for i in refs)
                        or len(set(refs))!=len(refs) or not set(refs)<=set(ids)): raise ValueError()
        return value

    def _ai_visible(self, db, ai):
        if 'snapshot' in ai:
            from data_gateway.weekly_analysis import visibility_fingerprint
            _,_,lower,upper=week_bounds(ai['snapshot']['week_start'])
            if ai['snapshot']['visibility_hash']!=visibility_fingerprint(db,lower,upper):
                return self._ai_empty('stale',ai['coverage']['total_issue_count'],ai['generated_at'])
        ids = ai['source_issue_ids']
        if ids:
            placeholders = ','.join('?' for _ in ids)
            visible = {row[0] for row in db.execute('SELECT id FROM feedback_issues WHERE withdrawn=0 AND id IN ('+placeholders+')',ids)}
            if visible != set(ids):
                return self._ai_empty('stale',ai['coverage']['total_issue_count'],ai['generated_at'])
        return ai

    @staticmethod
    def _proven_unpaid_stale(value):
        if value.get('status')!='stale':return False
        if 'provider_attempted' in value:return value['provider_attempted'] is False
        # Exact old bug shape: pre-provider stale retained retry metadata. The
        # old post-provider stale branch discarded it, so absent proof stays paid/unknown.
        return (isinstance(value.get('retry'),dict) and value.get('source_issue_ids')==[]
            and value.get('coverage',{}).get('included_issue_count')==0
            and value.get('profile') is None and value.get('summary') is None)

    def enrich_week(self, start, *, retry_due=False, force_retry=False):
        """Privileged server operator/timer only. One persistent paid attempt per week."""
        start,end,lower,upper=week_bounds(start)
        if upper>self.clock(): raise fail()
        ident='week_'+start
        with self._db() as db:
            stored=db.execute('SELECT report_json FROM feedback_reports WHERE id=?',(ident,)).fetchone()
            if stored is None: raise fail('not_found','Rules report must exist first',404)
            report=json.loads(stored[0])
            snapshot_current=self._report_snapshot_current(db,report)
            if not snapshot_current:
                report=self._build_report(db,start,end,report['generated_at'])
            allowed=set(report['source_issue_ids'])
            sources=[]
            from data_gateway.weekly_analysis import model_facts,visibility_fingerprint,model_input_fingerprint
            input_visibility=visibility_fingerprint(db,lower,upper)
            input_revision=model_input_fingerprint(db,lower,upper)
            facts=model_facts(report['analysis']) if 'analysis' in report else None
            facts_bytes=len(json.dumps(facts,ensure_ascii=False).encode()) if facts else 0
            from data_gateway.app_feedback_sync import ORGANIZED_SQL
            for row in db.execute('SELECT id,title,summary,category,product,status,priority,notes,resolution FROM feedback_issues WHERE withdrawn=0 AND created_at>=? AND created_at<? AND '+ORGANIZED_SQL+' ORDER BY created_at,id',(lower,upper)):
                if row['id'] not in allowed: continue
                candidate=dict(row)
                if facts is None:
                    candidate={key:candidate[key] for key in ('id','title','summary','category','product')}
                else:
                    for key in ('summary','notes','resolution'):candidate[key]=(candidate[key] or '')[:400]
                if len(sources)>=50 or len(json.dumps(sources+[candidate],ensure_ascii=False).encode('utf-8'))+facts_bytes>30000: break
                sources.append(candidate)
        total=report['source_issue_count']
        base=self._ai_empty('pending',total,int(self.clock()))
        base['source_issue_ids']=[row['id'] for row in sources]
        base['coverage'].update(included_issue_count=len(sources),truncated=len(sources)<total)
        payload=dict(week_start=start,week_end=end,counts=report['counts'],coverage=base['coverage'],sources=sources)
        if facts is not None:payload.update(detailed_analysis_version=1,analysis=facts)
        profile=None
        if not snapshot_current:
            base=self._ai_empty('stale',total,int(self.clock()))
        elif not sources:
            base=self._ai_empty('empty',total,int(self.clock()))
        else:
            try:
                if self.weekly_ai is None: raise fail('ai_unavailable')
                profile=self.weekly_ai.weekly_profile()
            except AccountError:
                base=self._ai_empty('not_enabled',total,int(self.clock()))
        base.update(provider_attempted=False,snapshot=dict(week_start=start,visibility_hash=input_visibility))
        # Commit the unique claim BEFORE networking, never hold a SQLite lock while waiting.
        with self._ai_db() as db:
            db.execute('BEGIN IMMEDIATE')
            row=db.execute('SELECT value_json FROM weekly_ai WHERE report_id=?',(ident,)).fetchone()
            if row:
                existing=json.loads(row[0])
                self._ai_validate(existing)
                previous=existing.get('retry',dict(attempts=1,next_retry_at=0,safe_to_retry=False))
                unpaid_stale=self._proven_unpaid_stale(existing)
                if retry_due:
                    if (not (previous['safe_to_retry'] or unpaid_stale) or previous['attempts']>=3
                            or int(self.clock())<previous['next_retry_at']):return existing
                elif force_retry:
                    if (existing['status'] not in ('failed','pending','stale') or previous['attempts']>=3
                            or existing['status']=='pending' and int(self.clock())-existing['generated_at']<600):return existing
                elif existing['status'] not in ('not_enabled',) and not (unpaid_stale and previous['attempts']<3): return existing
                db.execute('DELETE FROM weekly_ai WHERE report_id=?',(ident,))
            elif retry_due:
                return self._ai_empty('not_enabled',total,int(self.clock()))
            attempts=(previous['attempts']+1) if row else 1
            base['retry']=dict(attempts=min(attempts,3),next_retry_at=int(self.clock())+(900 if attempts==1 else 3600),
                               safe_to_retry=base['status'] in ('not_enabled','stale') and attempts<3)
            # This durable claim precedes networking. A crash after it is ambiguous
            # and never automatically repeats a potentially paid request.
            base['provider_attempted']=base['status']=='pending'
            db.execute('INSERT INTO weekly_ai VALUES (?,?)',(ident,json.dumps(base,ensure_ascii=False)))
            db.commit()
        if base['status']!='pending': return base
        try:
            summary=self.weekly_ai.weekly_summary(payload,profile)
            if payload.get('detailed_analysis_version')==1 and (not {'themes','outcomes','actions'}<=set(summary)
                    or not any(summary.get(key) for key in ('themes','outcomes','actions'))):raise ValueError('Incomplete detailed analysis')
            base.update(status='ready',summary=summary,profile=self.weekly_ai.public(profile),generated_at=int(self.clock()))
            self._ai_validate(base)
            with self._db() as db:
                if model_input_fingerprint(db,lower,upper)!=input_revision:
                    total=db.execute('SELECT COUNT(*) FROM feedback_issues WHERE withdrawn=0 AND created_at>=? AND created_at<?',(lower,upper)).fetchone()[0]
                    stale=self._ai_empty('stale',total,int(self.clock()))
                    stale.update(provider_attempted=True,snapshot=base['snapshot'],retry=dict(base['retry'],safe_to_retry=False))
                    base=stale
        except Exception as error:
            # Deliberately no retry, exception body, raw content or provider-error logging.
            base.update(status='failed',summary=None,profile=None)
            # Only the local concurrency gate proves no provider request was sent.
            base['retry']['safe_to_retry']=isinstance(error,AccountError) and error.code=='ai_busy' and attempts<3
            if isinstance(error,AccountError) and error.code=='ai_busy':base['provider_attempted']=False
        with self._ai_db() as db:
            db.execute('UPDATE weekly_ai SET value_json=? WHERE report_id=?',(json.dumps(base,ensure_ascii=False),ident))
            db.commit()
        return base

# Additive human workflow; existing schema8 rows/history remain authoritative.
from data_gateway.manual_feedback_workflow import install as _install_manual_workflow
_install_manual_workflow(Feedback)


# SOMNUS DIRECT FEEDBACK WORKFLOW V1
from data_gateway.direct_feedback_workflow import install_manual as _install_direct_manual
_install_direct_manual(Feedback)
