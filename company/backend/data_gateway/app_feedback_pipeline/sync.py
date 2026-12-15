"""Bounded read-only source keysets; snapshot and cursor commit together."""
from datetime import datetime,timedelta,timezone
from dataclasses import replace
import re
import uuid
from agent_core.sql_access import run
from .store import FIELDS,SCOPE_FROM,PipelineError,validate_source

class SourceReader:
    def __init__(self,settings,*,runner=None):
        if settings.driver not in ('mysql','sqlite') or settings.allowed_tables and 'user_feedback' not in settings.allowed_tables:raise PipelineError('source_not_allowed',503)
        narrowed=replace(settings,allowed_tables=('user_feedback',)) if not settings.allowed_tables else settings
        self.settings,self.runner=narrowed,runner or run
    def fetch(self,phase,*,after='0',cursor=None,floor=None,limit=100):
        if phase not in ('latest','new','updates','reconcile') or type(limit) is not int or not 1<=limit<=min(200,self.settings.max_rows):raise PipelineError('invalid_sync_parameters')
        if not re.fullmatch(r'\d{1,19}',str(after)):raise PipelineError('invalid_cursor')
        if phase=='updates':
            floor=cursor[0] if cursor else floor
            if not isinstance(floor,str) or not re.fullmatch(r'\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d{1,6})?',floor):raise PipelineError('invalid_cursor')
            floor=floor[:19]+'.'+((floor[20:] if len(floor)>19 else '')+'000000')[:6]
        raw="(CASE WHEN update_time IS NOT NULL AND substr(CAST(update_time AS CHAR),1,4)>='1970' THEN CAST(update_time AS CHAR) ELSE CAST(create_time AS CHAR) END)"
        if self.settings.driver=='mysql':stamp="CONCAT(substr("+raw+",1,10),' ',substr("+raw+",12,8),'.',substr(CONCAT(substr("+raw+",21),'000000'),1,6))"
        else:stamp="(substr("+raw+",1,10)||' '||substr("+raw+",12,8)||'.'||substr(substr("+raw+",21)||'000000',1,6))"
        where='id>'+str(int(after));order='id ASC'
        if phase=='latest':where='id>0';order='id DESC'
        elif phase=='updates':
            where=stamp+">='"+floor+"'"
            if cursor:
                if not re.fullmatch(r'\d{1,19}',str(cursor[1])):raise PipelineError('invalid_cursor')
                where='('+stamp+">'"+floor+"' OR ("+stamp+"='"+floor+"' AND id>"+str(int(cursor[1]))+'))'
            order=stamp+' ASC,id ASC'
        columns=','.join('CAST('+name+' AS CHAR) AS '+name if name in ('id','pid','userid','type','app_type') else name for name in FIELDS)
        sql='SELECT '+columns+','+stamp+" AS _sync_time FROM user_feedback WHERE create_time>='"+SCOPE_FROM+" 00:00:00' AND ("+where+') ORDER BY '+order+' LIMIT '+str(limit)
        packet=self.runner(sql,self.settings)
        if packet.get('truncated') or len(packet.get('rows',[]))>limit:raise PipelineError('source_batch_truncated',503)
        if packet.get('columns')!=[*FIELDS,'_sync_time']:raise PipelineError('invalid_source_schema',503)
        output=[]
        for values in packet['rows']:
            if len(values)!=len(packet['columns']):raise PipelineError('invalid_source_schema',503)
            row=dict(zip(packet['columns'],values));stamp_value=row.pop('_sync_time');output.append((validate_source(row),stamp_value))
        return output

def sync(store,reader,*,page_size=100,pages_per_phase=3):
    if type(pages_per_phase) is not int or not 1<=pages_per_phase<=5:raise PipelineError('invalid_sync_parameters')
    now=int(store.clock());lease=uuid.uuid4().hex
    initial=dict(state='not_started',scope_from=SCOPE_FROM,high_id=None,reconcile_id='0',reconcile_done=False,update_cursor=None,update_floor=None,last_success_at=None,last_attempt_at=None,error_code=None,backfill_pending=True)
    with store.db(write=True) as db:
        state=store.meta(db,'sync',initial)
        if (state.get('lease_until') or 0)>now:raise PipelineError('sync_busy',409)
        state.update(state='running',last_attempt_at=now,error_code=None,lease_id=lease,lease_until=now+300);store.set_meta(db,'sync',state)
    counts={'created':0,'updated':0,'unchanged':0}
    def commit(rows,change):
        with store.db(write=True) as db:
            current=store.meta(db,'sync')
            if current.get('lease_id')!=lease:raise PipelineError('sync_claim_lost',409)
            for row,_ in rows:counts[store.ingest(db,row)]+=1
            change(current,rows);current['lease_until']=int(store.clock())+300
            store.set_meta(db,'sync',current);state.clear();state.update(current)
    try:
        if state['high_id'] is None:
            rows=reader.fetch('latest',limit=page_size)
            commit(rows,lambda s,r:s.update(high_id=str(max((int(x[0]['id']) for x in r),default=0))))
        else:
            for _ in range(pages_per_phase):
                rows=reader.fetch('new',after=state['high_id'],limit=page_size)
                commit(rows,lambda s,r:s.update(high_id=str(max([int(s['high_id']),*(int(x[0]['id']) for x in r)])),new_pending=len(r)==page_size))
                if len(rows)<page_size:break
        if state['update_floor'] is None:
            floor=(datetime.fromtimestamp(now,timezone.utc)-timedelta(days=35)).strftime('%Y-%m-%d %H:%M:%S.000000')
            floor=max(floor,SCOPE_FROM+' 00:00:00.000000')
            commit([],lambda s,r:s.update(update_floor=floor))
        for _ in range(pages_per_phase):
            rows=reader.fetch('updates',cursor=state['update_cursor'],floor=state['update_floor'],limit=page_size)
            def cursor(s,r):
                if r:s['update_cursor']=[r[-1][1],r[-1][0]['id']]
                if len(r)<page_size:s.update(update_cursor=None,update_floor=None)
            commit(rows,cursor)
            if len(rows)<page_size:break
        if state['reconcile_done']:commit([],lambda s,r:s.update(reconcile_id='0',reconcile_done=False))
        for _ in range(pages_per_phase):
            rows=reader.fetch('reconcile',after=state['reconcile_id'],limit=page_size)
            def reconciled(s,r):
                if r:s['reconcile_id']=str(max(int(x[0]['id']) for x in r))
                if len(r)<page_size:s['reconcile_done']=True
            commit(rows,reconciled)
            if len(rows)<page_size:break
        with store.db(write=True) as db:
            state=store.meta(db,'sync')
            if state.get('lease_id') != lease:
                raise PipelineError('sync_claim_lost',409)
            state.update(state='success',last_success_at=int(store.clock()),error_code=None,lease_id=None,lease_until=0,backfill_pending=not state['reconcile_done'] or state['update_cursor'] is not None or state.get('new_pending',False));store.set_meta(db,'sync',state)
        return dict(state=state['state'],counts=counts,backfill_pending=state['backfill_pending'])
    except Exception as error:
        code=error.code if isinstance(error,PipelineError) else 'source_read_failed'
        with store.db(write=True) as db:
            state=store.meta(db,'sync')
            if state.get('lease_id') != lease:
                raise PipelineError('sync_claim_lost',409) from None
            state.update(state='failed',error_code=code,lease_id=None,lease_until=0,backfill_pending=True);store.set_meta(db,'sync',state)
        raise PipelineError(code,503) from None
