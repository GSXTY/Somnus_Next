import type {IssueFilters} from './feedbackApi';
const colors=['#2ea576','#377cf0','#08a7b3','#efa509','#8962e9','#e66d98','#608de8'];
export function appTypeSegments(rows:{issue_type:string;count:number;category?:string}[],total:number){
 const valid=rows.filter(row=>row.issue_type&&Number.isSafeInteger(row.count)&&row.count>0);
 const classified=valid.reduce((sum,row)=>sum+row.count,0);
 return {rows:valid,classified,remaining:Math.max(0,total-classified)};
}
export function FeedbackAppTypes({rows,total,organized,failed,onFilter}:{rows:{issue_type:string;count:number;category?:string}[];total:number;organized?:number;failed?:number;onFilter(patch:Partial<IssueFilters>):void}){
 const groups=appTypeSegments(rows,total),radius=44,circumference=2*Math.PI*radius;
 let offset=0;
 return <section className="fb-card fb-app-chart fb-app-type-card"><header><h2>问题类型分布</h2><small>数量 / 占比</small></header>
 <div className="fb-app-classification-summary"><strong>已整理 {organized??groups.classified} / {total} 条</strong><span>覆盖率 {total?((organized??groups.classified)/total*100).toFixed(1):'0.0'}%</span></div><div className="fb-app-type-layout"><div className="fb-app-type-chart"><svg viewBox="0 0 120 120" role="img" aria-label={`共 ${total} 条反馈，已分类 ${groups.classified} 条，待归类 ${groups.remaining} 条`}><circle cx="60" cy="60" r={radius} fill="none" stroke="var(--fb-border,#e7ece8)" strokeWidth="16"/>{groups.rows.map((row,index)=>{const length=total?row.count/total*circumference:0,start=offset;offset+=length;return <circle key={row.issue_type} cx="60" cy="60" r={radius} fill="none" stroke={colors[index%colors.length]} strokeWidth="16" strokeDasharray={`${length} ${circumference}`} strokeDashoffset={-start} transform="rotate(-90 60 60)"/>;})}<text x="60" y="57" textAnchor="middle" className="fb-app-type-total">{total}</text><text x="60" y="76" textAnchor="middle" className="fb-app-type-caption">总反馈</text></svg></div>
 <div className="fb-app-type-legend">{groups.rows.map((row,index)=><button type="button" key={row.issue_type} onClick={()=>onFilter('category' in row&&typeof row.category==='string'?{category:row.category}:{issue_type:row.issue_type})} aria-label={`${row.issue_type}，${row.count} 条，占 ${total?(row.count/total*100).toFixed(1):'0.0'}%，查看反馈`}><i style={{background:colors[index%colors.length]}}/><span>{row.issue_type}</span><strong>{row.count}</strong><small>{total?(row.count/total*100).toFixed(1):'0.0'}%</small></button>)}{groups.remaining>0&&<div className="fb-app-type-remaining"><i/><span>待归类</span><strong>{groups.remaining}</strong><small>{total?(groups.remaining/total*100).toFixed(1):'0.0'}%</small></div>}</div>
 </div>{typeof failed==='number'&&failed>0&&<p className="fb-app-classification-warning">AI 整理失败 {failed} 条，仍计入待归类；原反馈完整保留。</p>}<p className="fb-app-chart-note">占比以当前范围全部反馈为分母；点击分类查看明细。</p></section>;
}
