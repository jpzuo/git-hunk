import { useEffect, useRef, useState } from "react";
import { ChartPie, GitBranch, LoaderCircle, X } from "lucide-react";
import type { RepositoryApi } from "../api";
import type { AuthorStats, CommitStatisticsProgress } from "../historyTypes";
import { IconButton } from "./IconButton";
import { AuthorBreakdown } from "./AuthorBreakdown";

interface Props { api: Pick<RepositoryApi, "startCommitStatistics" | "cancelCommitStatisticsRequest">; branch: string; scopeLabel: string; query: string }
function localDate(date: Date) { return [date.getFullYear(), String(date.getMonth()+1).padStart(2,"0"), String(date.getDate()).padStart(2,"0")].join("-"); }
function recentDays(days: number) { if (!days) return {days,start:"",end:""}; const start=new Date(), end=localDate(start); start.setDate(start.getDate()-days+1); return {days,start:localDate(start),end}; }
function midnight(date: string, next=false) { const value=new Date(date+"T00:00:00"); if(next)value.setHours(24,0,0,0); return value.getTime()/1000; }
type Measure = "changes" | "additions" | "deletions";
interface View { rows: AuthorStats[]; state: CommitStatisticsProgress["state"]; scanned: number; total: number|null; completed: number; error: string|null }

function useStatistics({api,branch,query}:Props,since:number|null,until:number|null,enabled:boolean,retry:number) {
  const [view,setView]=useState<View|null>(null); const requestRef=useRef<string|null>(null); const version=useRef(0);
  useEffect(()=>{
    const current=++version.current; let active=true; let requestId:string|null=null; let latest:CommitStatisticsProgress|null=null;
    setView(null);
    if(!enabled)return;
    const timer=window.setTimeout(()=>{
      void api.startCommitStatistics(branch,query,since,until,event=>{
        if(!active||current!==version.current)return;
        if(requestId===null)requestId=event.request_id;
        if(event.request_id!==requestId)return;
        if(latest&&event.sequence<=latest.sequence)return;
        latest=event;
        setView(previous=>{
          const rows=event.rows.length?event.rows:previous?.rows??[];
          return {rows,state:event.state,scanned:event.scanned,total:event.total,completed:event.completed,error:event.error};
        });
      }).then(id=>{
        requestId=id;
        if(active&&current===version.current){requestRef.current=id;if(latest&&latest.request_id===id)setView(previous=>previous??{rows:latest!.rows,state:latest!.state,scanned:latest!.scanned,total:latest!.total,completed:latest!.completed,error:latest!.error});}
        else void api.cancelCommitStatisticsRequest(id).catch(()=>{});
      }).catch(error=>{if(active&&current===version.current)setView({rows:[],state:"failed",scanned:0,total:null,completed:0,error:error instanceof Error?error.message:String(error)});});
    },120);
    return ()=>{active=false;window.clearTimeout(timer);const id=requestId??requestRef.current;requestRef.current=null;if(id)void api.cancelCommitStatisticsRequest(id).catch(()=>{});};
  },[api,branch,query,since,until,enabled,retry]);
  return view;
}

function StatisticsPanel(props:Props) {
  const [range,setRange]=useState(()=>recentDays(7)); const [measure,setMeasure]=useState<Measure>("changes"); const [retry,setRetry]=useState(0); const [activeAuthor,setActiveAuthor]=useState<string|null>(null);
  const all=range.days===0, since=all?null:midnight(range.start), until=all?null:midnight(range.end,true);
  const invalid=!all&&(!range.start||!range.end||!Number.isFinite(since)||!Number.isFinite(until))?"请选择完整的起止日期":since!==null&&until!==null&&since>=until?"开始日期不能晚于结束日期":"";
  const result=useStatistics(props,since,until,!invalid,retry);
  const rows=result?.rows??[]; const done=result?.state==="complete"; const failed=result?.state==="failed";
  return <>
    <div className="flex flex-wrap items-center justify-between gap-3 border-y border-vsc-border-strong bg-vsc-editor px-5 py-3">
      <div className="flex gap-1" role="group" aria-label="时间范围">{[7,30,90,0].map(days=><button key={days} type="button" aria-pressed={days===range.days} className="cursor-pointer rounded-[3px] px-2.5 py-1 hover:bg-vsc-hover aria-pressed:bg-vsc-selection aria-pressed:text-white aria-pressed:ring-1 aria-pressed:ring-vsc-accent" onClick={()=>setRange(recentDays(days))}>{days?`近 ${days} 天`:"全部"}</button>)}</div>
      <div className="flex flex-wrap items-center gap-2">{(["start","end"] as const).map(field=><label key={field} className="flex items-center gap-2 text-vsc-fg-muted">{field==="start"?"从":"至"}<input type="date" aria-label={field==="start"?"开始日期":"结束日期"} className="rounded-[3px] border border-vsc-border-strong bg-vsc-input px-2 py-1 text-vsc-fg focus:border-vsc-link" value={range[field]} onChange={e=>setRange({...range,days:-1,[field]:e.target.value})}/></label>)}</div>
    </div>
    {invalid?<p role="alert" className="p-10 text-center text-vsc-git-modified">{invalid}</p>:!result||result.state==="scanning"?<p role="status" className="flex items-center justify-center gap-2 py-20 text-vsc-fg-muted"><LoaderCircle size={16} className="motion-safe:animate-spin"/>{result?`正在扫描提交：${result.scanned.toLocaleString("zh-CN")}`:"正在扫描提交…"}</p>:failed&&!rows.length?<p role="alert" className="break-words p-10 text-center text-vsc-git-conflict">{result.error} <button type="button" className="cursor-pointer text-vsc-link" onClick={()=>setRetry(n=>n+1)}>重试</button></p>:!rows.length&&done?<p role="status" className="py-20 text-center text-vsc-fg-muted">没有匹配的提交，请调整日期、分支或关键词。</p>:<>
      <AuthorBreakdown rows={rows} ready={done} active={activeAuthor} onActive={setActiveAuthor} measure={measure} onMeasure={setMeasure} completed={result.completed} total={result.total??0} onRetry={failed?()=>setRetry(n=>n+1):undefined} error={failed?result.error:null}/>
    </>}
    <footer className="border-t border-vsc-border-strong px-5 py-3 text-[11.5px] text-vsc-fg-muted">按本地提交时间统计，含起止当天。按作者邮箱归组，缺少邮箱时使用姓名。行数饼图默认按新增＋删除行数计算；净增行数＝新增－删除。合并提交只计次数，二进制文件不计行数。</footer>
  </>;
}

export function CommitStatistics(props:Props) {
  const dialog=useRef<HTMLDialogElement>(null); const [open,setOpen]=useState(false);
  return <><IconButton tooltip="提交统计" icon={<ChartPie size={15}/>} aria-haspopup="dialog" onClick={()=>{dialog.current?.showModal();setOpen(true);}}/>
    <dialog ref={dialog} aria-labelledby="commit-statistics-title" onClose={()=>setOpen(false)} onKeyDown={e=>e.stopPropagation()} onKeyUp={e=>e.stopPropagation()} className="m-auto max-h-[90vh] w-[1050px] max-w-[96vw] overflow-auto rounded-md border border-vsc-border-menu bg-vsc-elevated text-[12px] text-vsc-fg shadow-2xl backdrop:bg-black/55">
      <header className="flex items-center gap-4 px-5 py-4"><h2 id="commit-statistics-title" className="shrink-0 text-[15px] font-semibold text-white">提交统计</h2><span className="flex min-w-0 items-center gap-1.5 text-vsc-fg-muted"><GitBranch size={13} className="shrink-0"/><span className="truncate" title={props.scopeLabel}>{props.scopeLabel}</span>{props.query&&<span className="truncate" title={props.query}>· 筛选 “{props.query}”</span>}</span><button type="button" aria-label="关闭提交统计" onClick={()=>dialog.current?.close()} className="ml-auto cursor-pointer rounded p-1 hover:bg-vsc-active-inactive hover:text-white"><X size={16}/></button></header>
      {open&&<StatisticsPanel {...props}/>}
    </dialog></>;
}
