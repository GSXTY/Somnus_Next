"""Project recorded detection evidence without recomputing any decision or metric."""
import json
import csv


def pick(value, keys):
    return {key: value[key] for key in keys if key in value} if isinstance(value, dict) else {}


def evidence(value):
    result = pick(value, (
        'review_basis', 'engineering_only', 'window_s', 'weak_window_s',
        'weak_subject_duration_s', 'observed_core_duration_s', 'duration_lower_bound_s',
        'observed_window_s', 'onset_bracket_s', 'recovery_bracket_s', 'time_axis_note',
        'reported_window_policy', 'remaining_fractions', 'reference_metric_medians',
        'support_mode', 'quality_flags', 'subject_review_checks', 'cause', 'flow_unit', 'unit',
    ))
    if not isinstance(value, dict):
        return result
    if isinstance(value.get('measured_weak_lobes'), list):
        result['measured_weak_lobes'] = [pick(item, ('start_s', 'end_s', 'peak_s', 'excursion')) for item in value['measured_weak_lobes'] if isinstance(item, dict)]
    reference = value.get('reference')
    if isinstance(reference, dict):
        result['reference'] = {
            side: pick(reference.get(side), ('peak_median', 'metric_medians', 'window_s', 'windows_s',
                'reference_quality_passed', 'reference_quality_reason_codes', 'amplitude_support_count'))
            for side in ('before', 'after')
        }
    metrics = value.get('metrics')
    if isinstance(metrics, dict):
        result['metrics'] = {name: pick(metrics.get(name), ('value', 'remaining_fraction', 'reference', 'scan_method'))
                             for name in ('flow_p95_minus_p5', 'ac_rms') if name in metrics}
    return result


def screen_csv(folder):
    path = folder / 'candidate_duration_screen.csv'
    if not path.is_file():
        return []
    result = []
    try:
        with path.open(encoding='utf-8-sig', newline='') as stream:
            for index, source in enumerate(csv.DictReader(stream)):
                row = pick(source, ('source_candidate_id', 'admitted', 'observed_duration_s',
                    'duration_lower_bound_s', 'code', 'reason', 'measurement_reason_codes'))
                row.update(key=f'screening:csv:{index}', stage='screening', evidence_source='candidate_duration_screen.csv',
                    screening_bounds_s=[source.get('screening_start_s'), source.get('screening_end_s')],
                    observed_subject_s=[source.get('observed_start_s'), source.get('observed_end_s')],
                    supported_window_s=[source.get('supported_start_s'), source.get('supported_end_s')], measurements=[])
                result.append(row)
    except (OSError, csv.Error):
        return []
    return result


def project(folder, expected_digest=''):
    path = folder / 'review_audit.json'
    if not path.is_file():
        return {'decision_evidence_version': 1, 'decision_evidence': screen_csv(folder), 'decision_evidence_note': '此历史报告未记录复核审计证据；只展示已有准入CSV。'}
    try:
        audit = json.loads(path.read_text(encoding='utf-8-sig'))
    except (OSError, ValueError):
        return {'decision_evidence_version': 1, 'decision_evidence': [], 'decision_evidence_note': '审计文件无法读取；未生成或推断判定证据。'}
    if not isinstance(audit, dict):
        return {'decision_evidence_version': 1, 'decision_evidence': [], 'decision_evidence_note': '审计格式不支持。'}
    digest = audit.get('source_sha256')
    if expected_digest and digest and digest != expected_digest:
        return {'decision_evidence_version': 1, 'decision_evidence': [], 'decision_evidence_note': '审计来源校验不一致，未关联候选证据。'}
    records = []
    for index, decision in enumerate(audit.get('decisions') or []):
        if not isinstance(decision, dict):
            continue
        row = pick(decision, ('candidate_id', 'source_candidate_id', 'source_candidate_ids', 'published_candidate_id',
            'status', 'event_status', 'reason', 'type', 'start_s', 'end_s', 'waveform_retained', 'waveform_disposition',
            'duration_class', 'formal_exclusion_basis', 'candidate_origin'))
        row.update(key=f'review:{index}', stage='review', evidence_source='review_audit.json / decisions')
        source = decision.get('source_candidate')
        row['source_candidate'] = pick(source, ('candidate_id', 'source_candidate_id', 'source_candidate_ids', 'proposal_reason', 'start_s', 'end_s'))
        row['formal_timing'] = pick(decision.get('formal_timing'), (
            'valid', 'supported_window_s', 'window_s', 'duration_lower_bound_s', 'duration_supported',
            'reason_codes', 'observed_window_s', 'onset_bracket_s', 'recovery_bracket_s', 'timing_source'))
        row['final_metrics'] = pick(decision.get('final_metrics'), ('flow_p95_minus_p5', 'ac_rms', 'start_s', 'end_s'))
        verification = decision.get('verification') or {}
        row['verification'] = pick(verification, ('verdict', 'code', 'source'))
        row['verification']['evidence'] = evidence(verification.get('evidence')) if isinstance(verification, dict) else {}
        records.append(row)
    for section in ('candidate_duration_admission', 'absence_duration_admission'):
        admission = audit.get(section) or {}
        checks = admission.get('checks') or [] if isinstance(admission, dict) else []
        for index, check in enumerate(checks):
            if not isinstance(check, dict):
                continue
            row = pick(check, ('source_candidate_id', 'admitted', 'screening_bounds_s', 'supported_window_s',
                'observed_subject_s', 'observed_duration_s', 'duration_lower_bound_s', 'status', 'code', 'reason',
                'measurement_reason_codes'))
            row['measurement_diagnostics'] = [pick(item, ('route', 'code', 'local_subject_supported', 'duration_class', 'measured_window_s', 'duration_lower_bound_s'))
                for item in check.get('measurement_diagnostics') or [] if isinstance(item, dict)]
            row.update(key=f'screening:{section}:{index}', stage='screening',
                       evidence_source=f'review_audit.json / {section}')
            row['measurements'] = []
            for measurement in check.get('measurements') or []:
                if isinstance(measurement, dict):
                    row['measurements'].append({
                        **pick(measurement, ('measurement_kind', 'deferred_review_checks')),
                        'evidence': evidence(measurement.get('evidence')),
                    })
            records.append(row)
    if not any(item.get('stage') == 'screening' for item in records):
        records.extend(screen_csv(folder))
    return {'decision_evidence_version': 1, 'decision_evidence': records,
            'decision_evidence_note': '' if digest else '历史审计未记录来源摘要；仅关联同一发布目录内的明确标识。'}
