"""Deterministic App-only facts; source user IDs are never device IDs."""
from collections import Counter
import json
from data_gateway.app_feedback_sync import ORGANIZED_SQL
from data_gateway.mobile_feedback import decimal_id

def analysis(db,where,values,base,base_values):
    rows=list(db.execute("SELECT id,status,priority,product,issue_type,payload_hash,(SELECT e.new_json FROM feedback_detail_events e WHERE e.issue_id=feedback_issues.id AND json_extract(e.new_json,'$.app_ai') IS NOT NULL ORDER BY e.id DESC LIMIT 1) AS latest_ai,source_record_json,"+ORGANIZED_SQL+' AS organized FROM feedback_issues'+where,values))
    users=Counter();missing=0;organized=0;ai_counts=Counter();known_product=0;types=Counter();missing_type=0
    for row in rows:
        record=json.loads(row['source_record_json'] or '{}')
        try:userid=decimal_id(record.get('userid'),maximum=9223372036854775807)
        except ValueError:userid=None
        if userid is None:missing+=1
        else:users[userid]+=1
        organized+=bool(row['organized'])
        known_product+=bool(row['product'].strip())
        ai=json.loads(row['latest_ai']).get('app_ai') if row['latest_ai'] else None
        state='unprocessed' if not ai or ai.get('state')=='not_attempted' else 'stale' if ai.get('source_hash')!=row['payload_hash'] else ai.get('state','unprocessed')
        ai_counts[state]+=1
        if row['organized']:
            if row['issue_type'].strip():types[row['issue_type']]+=1
            else:missing_type+=1
    statuses=Counter(row['status'] for row in rows)
    priorities=Counter(row['priority'] for row in rows)
    return dict(date_basis='feedback_date',known_users=len(users),known_userid_records=sum(users.values()),missing_userid_count=missing,
        ai_counts=dict(total=len(rows),**{key:ai_counts[key] for key in ('ready','failed','pending','stale','unprocessed')}),
        known_product_count=known_product,unknown_product_count=len(rows)-known_product,organized_type_counts=[dict(issue_type=key,count=count) for key,count in sorted(types.items(),key=lambda pair:(-pair[1],pair[0]))],organized_missing_type_count=missing_type,
        organized=organized,pending_organization=len(rows)-organized,
        unknown_date_count=db.execute('SELECT COUNT(*) FROM feedback_issues'+base+' AND feedback_date IS NULL',base_values).fetchone()[0],
        unknown_date_scope='matching_filters_without_date_range',
        status_counts=dict(total=len(rows),**{status:statuses[status] for status in ('new','in_progress','resolved','deferred','closed')}),
        priority_counts=[dict(priority=key,count=priorities[key]) for key in ('P0','P1','P2','P3')],
        top_users=[dict(userid=key,count=count) for key,count in sorted(users.items(),key=lambda pair:(-pair[1],int(pair[0])))[:20]])
