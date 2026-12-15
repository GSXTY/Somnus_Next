"""Deterministic shared-field weekly facts; never infer clinical outcomes or owners."""
from collections import Counter
from datetime import datetime
from zoneinfo import ZoneInfo
import hashlib
import json

STATUSES=('new','in_progress','resolved','deferred','closed')
SHANGHAI=ZoneInfo('Asia/Shanghai')


def visibility_fingerprint(db,lower,upper):
    """Published visibility only: progress edits do not invalidate a fixed report."""
    digest=hashlib.sha256(json.dumps([lower,upper],separators=(',',':')).encode())
    for row in db.execute('SELECT id,created_at FROM feedback_issues WHERE withdrawn=0 AND created_at<? ORDER BY id',(upper,)):
        digest.update(json.dumps(tuple(row),separators=(',',':')).encode());digest.update(b'\n')
    return digest.hexdigest()


def model_input_fingerprint(db,lower,upper):
    """Complete visible inputs, not the bounded UI/model evidence subset.

    Withdrawn rows never enter a fresh snapshot. Clock time is deliberately not
    hashed: an unchanged, previously filtered report must remain usable tomorrow.
    """
    queries=(
        ('incoming','SELECT id,title,summary,category,product,status,priority,source,created_at,notes,resolution FROM feedback_issues WHERE withdrawn=0 AND created_at>=? AND created_at<? ORDER BY created_at,id',(lower,upper)),
        ('previous','SELECT id FROM feedback_issues WHERE withdrawn=0 AND created_at>=? AND created_at<? ORDER BY id',(lower-7*86400,lower)),
        ('backlog',"SELECT id,status,priority,created_at FROM feedback_issues WHERE withdrawn=0 AND created_at<? AND status IN ('new','in_progress','deferred') ORDER BY id",(lower,)),
        ('flow',"SELECT DISTINCT i.id FROM feedback_events e JOIN feedback_issues i ON i.id=e.issue_id WHERE i.withdrawn=0 AND e.new_status='resolved' AND e.old_status<>'resolved' AND e.created_at>=? AND e.created_at<? ORDER BY i.id",(lower,upper)),
        ('unknown',"SELECT i.id FROM feedback_issues i WHERE i.withdrawn=0 AND i.status='resolved' AND i.created_at<? AND NOT EXISTS (SELECT 1 FROM feedback_events e WHERE e.issue_id=i.id AND e.new_status='resolved') ORDER BY i.id",(upper,)),
    )
    digest=hashlib.sha256()
    digest.update(json.dumps([lower,upper],separators=(',',':')).encode())
    for name,sql,args in queries:
        digest.update(name.encode())
        for row in db.execute(sql,args):digest.update(json.dumps(tuple(row),ensure_ascii=False,separators=(',',':')).encode('utf-8'));digest.update(b'\n')
    return digest.hexdigest()


def build_analysis(db, lower, upper, snapshot_at):
    fields='id,title,summary,category,product,status,priority,source,created_at,notes,resolution,feedback_date'
    incoming=[dict(row) for row in db.execute('SELECT '+fields+' FROM feedback_issues WHERE withdrawn=0 AND created_at>=? AND created_at<? ORDER BY created_at,id',(lower,upper))]
    previous=db.execute('SELECT COUNT(*) FROM feedback_issues WHERE withdrawn=0 AND created_at>=? AND created_at<?',(lower-7*86400,lower)).fetchone()[0]
    current=len(incoming)
    def groups(key):
        counts=Counter(row[key] for row in incoming)
        return [{key:value,'count':count} for value,count in sorted(counts.items(),key=lambda item:(-item[1],item[0]))]
    products=groups('product')
    for row in products:row['share']=round(row['count']/current*100,1) if current else 0
    backlog=[dict(row) for row in db.execute("SELECT id,status,priority,created_at FROM feedback_issues WHERE withdrawn=0 AND created_at<? AND status IN ('new','in_progress','deferred') ORDER BY created_at,id",(lower,))]
    # Only actual recorded status transitions; imported resolved_at text is never evidence.
    flow=[row[0] for row in db.execute("SELECT DISTINCT i.id FROM feedback_events e JOIN feedback_issues i ON i.id=e.issue_id WHERE i.withdrawn=0 AND e.new_status='resolved' AND e.old_status<>'resolved' AND e.created_at>=? AND e.created_at<? ORDER BY i.id",(lower,upper))]
    unknown=db.execute("SELECT COUNT(*) FROM feedback_issues i WHERE i.withdrawn=0 AND i.status='resolved' AND i.created_at<? AND NOT EXISTS (SELECT 1 FROM feedback_events e WHERE e.issue_id=i.id AND e.new_status='resolved')",(upper,)).fetchone()[0]
    issues=[]
    from data_gateway.app_feedback_sync import ORGANIZED_SQL
    organized={row[0] for row in db.execute('SELECT id FROM feedback_issues WHERE '+ORGANIZED_SQL)}
    for row in [item for item in incoming if item['id'] in organized][:20]:
        issues.append({**{key:row[key] for key in ('id','title','product','category','status','priority')},
                       **{key:(row[key] or '')[:200] for key in ('summary','notes','resolution')}})
    return dict(version=1,date_basis='created_at',snapshot_at=int(snapshot_at),visibility_hash=visibility_fingerprint(db,lower,upper),
        incoming=dict(current=current,previous=previous,delta=current-previous,products=products[:20],
                      app_imports=dict(first_synced=sum(row['source']=='mobile_app' for row in incoming),
                          original_in_period=sum(row['source']=='mobile_app' and bool(row['feedback_date']) and datetime.fromtimestamp(lower,SHANGHAI).date().isoformat()<=row['feedback_date']<datetime.fromtimestamp(upper,SHANGHAI).date().isoformat() for row in incoming),
                          original_outside_period=sum(row['source']=='mobile_app' and bool(row['feedback_date']) and not datetime.fromtimestamp(lower,SHANGHAI).date().isoformat()<=row['feedback_date']<datetime.fromtimestamp(upper,SHANGHAI).date().isoformat() for row in incoming),
                          original_unknown=sum(row['source']=='mobile_app' and not row['feedback_date'] for row in incoming),
                          pending_organization=sum(row['source']=='mobile_app' and row['id'] not in organized for row in incoming)),
                      product_other_count=sum(row['count'] for row in products[20:]),sources=groups('source'),priorities=groups('priority'),
                      status_counts=dict(total=current,**{status:sum(row['status']==status for row in incoming) for status in STATUSES})),
        resolution_flow=dict(count=len(flow),basis='native_resolved_events',source_issue_ids=flow[:200],
                             source_ids_truncated=len(flow)>200,unknown_count=unknown,
                             reason='按系统状态变更记录统计；历史导入记录待补状态流水。'),
        backlog=dict(total=len(backlog),high_priority=sum(row['priority'] in ('P0','P1') for row in backlog),
                     older_7_days=sum(snapshot_at-row['created_at']>=7*86400 for row in backlog),
                     older_30_days=sum(snapshot_at-row['created_at']>=30*86400 for row in backlog),
                     counts=dict(total=len(backlog),**{status:sum(row['status']==status for row in backlog) for status in STATUSES}),
                     source_issue_ids=[row['id'] for row in backlog[:200]],truncated=len(backlog)>200),
        issues=issues,issues_total=current,issues_truncated=current>len(issues))


def analysis_visible(db, analysis, upper=None):
    if upper is not None:
        lower=upper-7*86400
        if isinstance(analysis.get('visibility_hash'),str):
            return analysis['visibility_hash']==visibility_fingerprint(db,lower,upper)
        # Legacy v1 has no complete fingerprint. Old tombstones preceding its
        # snapshot are harmless; later/unknown withdrawals remain conservative.
        if db.execute('SELECT 1 FROM feedback_issues WHERE withdrawn=1 AND created_at<? AND (withdrawn_at IS NULL OR withdrawn_at>=?) LIMIT 1',
                      (upper,analysis['snapshot_at'])).fetchone():return False
    ids=set(row['id'] for row in analysis.get('issues',[]))
    for key in ('backlog','resolution_flow'):ids.update(analysis.get(key,{}).get('source_issue_ids',[]))
    if not ids:return True
    placeholders=','.join('?' for _ in ids)
    return {row[0] for row in db.execute('SELECT id FROM feedback_issues WHERE withdrawn=0 AND id IN ('+placeholders+')',tuple(ids))}==ids


def model_facts(analysis):
    """Full-cohort numerical facts, excluding ledger text and historical source IDs."""
    return dict(version=1,date_basis=analysis['date_basis'],snapshot_at=analysis['snapshot_at'],incoming=analysis['incoming'],
                resolution_flow={key:value for key,value in analysis['resolution_flow'].items() if key not in ('source_issue_ids',)},
                backlog={key:value for key,value in analysis['backlog'].items() if key!='source_issue_ids'})
