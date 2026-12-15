/* Source-backed drilldowns. Main V1 KPI calculations remain in script.js/v1-engine.js. */
(() => {
  const $=id=>document.getElementById(id), M=V3Metrics;
  const aggregateForMode=(list)=>M.aggregateForMode?M.aggregateForMode(list):M.aggregate(list);
  const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const fmt=(v,d=0)=>v===null||v===undefined?'—':Number(v).toLocaleString('th-TH',{maximumFractionDigits:d,minimumFractionDigits:d});
  const dmy=iso=>/^\d{4}-\d{2}-\d{2}$/.test(String(iso||''))?String(iso).split('-').reverse().join('/'):'—';
  let source=null,rows=[],roster=new Map(),startDateById=new Map(),firstSeenById=new Map(),sortDashboard=null,sortPeopleByDate={},historyByDate=new Map(),active='overview',payload=null,tableState={},selectedStaff='';
  const labels={fullRack:'Full Rack',halfRack:'Half Rack',ea:'Micro Rack',pickToSort:'Pick to Sort',mezzanine:'Mezzanine'};
  const zones=ZONE_GROUPS.flatMap(g=>g.zones.map(z=>({...z,group:g.key})));
  const zoneCache=new Map();
  function zone(row){const text=String(row[33]||'').toUpperCase().trim();if(zoneCache.has(text))return zoneCache.get(text);
    let found=null;
    for(const z of zones){const codes=z.label.split('-');if(z.label==='AA-AF')codes.push('AB','AC','AD','AE');if(z.label==='BI-BK')codes.push('BJ');if(codes.some(code=>new RegExp(`(?:^|[^A-Z])${code}(?:$|[^A-Z0-9]|\\d)`,'i').test(text))){found=z;break;}}
    zoneCache.set(text,found);return found;
  }
  function effectiveRows(list){
    // BE is rebuilt only from Sort_Data or a saved Sort_Data shift split.
    return (list||[]).filter(row=>row?._beHistory||row?._sortData||zone(row)?.key!=='pickToSortBe');
  }
  const BE_HISTORY_CUTOFF='2026-09-29';
  function canUseBeHistory(){
    const filters=V3Data.filters||{},system=String(filters.system||'ALL').trim().toUpperCase(),owner=String(filters.owner||'ALL').trim().toUpperCase(),shift=String(filters.shift||'ALL').trim().toUpperCase();
    return (system==='ALL'||system==='BPS')&&owner==='ALL'&&M.normalizeShift(shift)==='ALL';
  }
  function canUseShiftBeHistory(){
    const filters=V3Data.filters||{},system=String(filters.system||'ALL').trim().toUpperCase(),owner=String(filters.owner||'ALL').trim().toUpperCase();
    return (system==='ALL'||system==='BPS')&&owner==='ALL';
  }
  function beHistoryEntry(date,shift='ALL'){
    if(!date||date<BE_HISTORY_CUTOFF)return null;
    const selectedShift=M.normalizeShift(shift);
    if(selectedShift!=='ALL'){
      const saved=historyByDate.get(date),entry=saved?.shiftBreakdown?.[selectedShift];
      if(!entry||Number(entry.productivity)<=0)return null;
      return {date,totalPick:Number(entry.totalPick)||0,productivity:Number(entry.productivity),activeHours:Number(entry.activeHours)||(Number(entry.totalPick)||0)/(Number(entry.productivity)||1),people:Math.max(0,Number(entry.people)||0),count:1,validPeople:Math.max(0,Number(entry.validPeople)||0),excluded:Math.max(0,Number(entry.excluded)||0),rows:Number(entry.rows)||Number(entry.people)||0,timeSlots:entry.timeSlots||null,source:'V3 History · Sort_Data'};
    }
    if(sortDashboard&&sortDashboard.date===date&&Number(sortDashboard.productivity)>0){
      const saved=historyByDate.get(date)||{};
      const totalPick=Number(sortDashboard.total)||0,productivity=Number(sortDashboard.productivity);
      return {date,totalPick,productivity,activeHours:Number(saved.activeHours)||(productivity>0?totalPick/productivity:0),metricCount:1,people:Math.max(1,Number(sortDashboard.people)||Number(saved.people)||1),rows:Number(saved.rows)||Number(saved.people)||1,timeSlots:saved.timeSlots||null,source:'V3 History · Dashboard'};
    }
    const saved=historyByDate.get(date);
    return saved&&Number(saved.productivity)>0?{...saved,totalPick:Number(saved.totalPick)||0,productivity:Number(saved.productivity),activeHours:Number(saved.activeHours)||(Number(saved.productivity)>0?(Number(saved.totalPick)||0)/Number(saved.productivity):0),metricCount:1,people:Math.max(1,Number(saved.people)||1)}:null;
  }
  function beTimeSlots(date,shift='ALL'){
    const selectedShift=M.normalizeShift(shift),saved=historyByDate.get(date);
    if(selectedShift!=='ALL')return sortPeopleByDate[date]?.shifts?.[selectedShift]?.timeSlots||saved?.shiftBreakdown?.[selectedShift]?.timeSlots||null;
    return saved?.timeSlots||M.sortTimeSummary(source?.sheets||{})[date]?.slots||null;
  }
  function beSortLines(date,shift='ALL'){
    const selectedShift=M.normalizeShift(shift),saved=historyByDate.get(date);
    return selectedShift==='ALL'?Number(saved?.sortLines)||Number(sortPeopleByDate[date]?.lines)||0:Number(sortPeopleByDate[date]?.shifts?.[selectedShift]?.lines)||Number(saved?.shiftBreakdown?.[selectedShift]?.sortLines)||0;
  }
  function syntheticBeRows(date,entry){
    const [year,month,day]=String(date).split('-').map(Number),row=new Array(43).fill('');
    row[2]=`Date(${year},${month-1},${day})`;row[3]=`__BE_TEAM_${date}_${M.normalizeShift(entry?.shift||'ALL')}`;row[4]=Number(entry?.totalPick)||0;row[31]=Number(entry?.productivity)||0;row[32]=entry?.shift||'';row[33]='BE';row[34]='';row[35]=entry?.owner||'UNKNOWN';row[36]='Pick to Sort';row._beHistory=true;row._bePeople=Math.max(0,Number(entry?.metricCount)||Number(entry?.count)||1);row._beHeadcount=Math.max(0,Number(entry?.people)||0);row._beRows=Math.max(0,Number(entry?.rows)||Number(entry?.people)||0);row._beHours=Number(entry?.activeHours)||(Number(entry?.totalPick)||0)/(Number(entry?.productivity)||1);row._beSource=String(entry?.source||'V3 History');
    if(entry?.timeSlots){for(let hour=0;hour<24;hour+=1){const from=String((7+hour)%24).padStart(2,'0'),to=String((8+hour)%24).padStart(2,'0');row[7+hour]=Number(entry.timeSlots[`${from}:00-${to}:00`]?.total)||0;}}
    return [row];
  }
  function syntheticSortRow(date,person){
    const [year,month,day]=String(date).split('-').map(Number),row=new Array(43).fill('');
    row[2]=`Date(${year},${month-1},${day})`;row[3]=String(person?.userId||'').trim();row[4]=Number(person?.total)||0;row[6]=Number(person?.hours)||0;row[31]=person?.valid?Number(person.productivity)||0:'Not Count';row[32]=person?.shift||'';row[33]='BE';row[34]=person?.affiliation||'Pick to Sort';row[35]=person?.owner||'UNKNOWN';row[36]='Pick to Sort';row._sortData=true;row._sortDataFirst=person?.first instanceof Date?person.first.getTime():Number(person?.first)||0;row._sortDataLast=person?.last instanceof Date?person.last.getTime():Number(person?.last)||0;row._sortDataLines=Number(person?.lines)||0;row._sortDataValid=Boolean(person?.valid);return row;
  }
  function sortDataZoneDetailRows(){
    const filters=V3Data.filters||{},system=String(filters.system||'ALL').trim().toUpperCase();
    if(system!=='ALL'&&system!=='BPS')return [];
    const start=$('startDate')?.value||'',end=$('endDate')?.value||'';
    return Object.entries(sortPeopleByDate)
      .filter(([date])=>date&&(!start||date>=start)&&(!end||date<=end))
      .flatMap(([date,group])=>(group.people||[]).map(person=>syntheticSortRow(date,person)))
      .filter(row=>M.matches(row,filters))
      .sort((a,b)=>M.date(b[2]).localeCompare(M.date(a[2]))||String(a[3]||'').localeCompare(String(b[3]||''),'en'));
  }
  function historyAwareRows(list,dateHints=[]){
    const effective=effectiveRows(list||[]),sourceDates=new Set(effective.map(r=>M.date(r[2])).filter(Boolean)),dates=new Set([...sourceDates,...(dateHints||[]).filter(Boolean)]),out=[];
    effective.forEach(row=>{if(zone(row)?.key!=='pickToSortBe')out.push(row);});
    const start=$('startDate')?.value||'',end=$('endDate')?.value||'';
    if(!(dateHints||[]).length)[...Object.keys(sortPeopleByDate),...historyByDate.keys()].forEach(date=>{if((!start||date>=start)&&(!end||date<=end))dates.add(date);});
    const filters=V3Data.filters||{},system=String(filters.system||'ALL').trim().toUpperCase(),selectedShift=M.normalizeShift(filters.shift||'ALL'),canUseSort=(system==='ALL'||system==='BPS');
    if(!canUseSort)return out;
    for(const date of [...dates].sort()){
      if(selectedShift==='ALL'&&canUseBeHistory()){
        const entry=beHistoryEntry(date);if(entry){out.push(...syntheticBeRows(date,entry));continue;}
      }
      const group=sortPeopleByDate[date],sortRows=canUseSort&&group?(group.people||[]).filter(person=>(selectedShift==='ALL'||M.normalizeShift(person.shift)===selectedShift)).map(person=>syntheticSortRow(date,person)).filter(row=>M.matches(row,filters)):[];
      if(sortRows.length){out.push(...sortRows);continue;}
      if(selectedShift!=='ALL'&&canUseShiftBeHistory()){
        const entry=beHistoryEntry(date,selectedShift);if(entry)out.push(...syntheticBeRows(date,{...entry,shift:`SHIFT ${selectedShift}`}));
      }
    }
    return out;
  }
  function visible(){const start=$('startDate').value,end=$('endDate').value,filtered=rows.filter(r=>{const d=M.date(r[2]);if(!d||(start&&d<start)||(end&&d>end))return false;return zone(r)?.key==='pickToSortBe'||M.matches(r,V3Data.filters);});return historyAwareRows(filtered);}
  function visibleAllDates(){
    const filters=V3Data.filters||{};
    const filtered=rows.filter(r=>M.date(r[2])&&(zone(r)?.key==='pickToSortBe'||M.matches(r,filters)));
    const dateHints=[...new Set([...filtered.map(r=>M.date(r[2])),...Object.keys(sortPeopleByDate),...historyByDate.keys()])].filter(Boolean).sort();
    return historyAwareRows(filtered,dateHints);
  }
  function zoneAggregate(key,records,dateHints){
    const rowsForZone=records||[],base=M.aggregate(rowsForZone);if(key!=='pickToSortBe')return base;
    const historyRows=rowsForZone.filter(row=>row._beHistory),sortRows=rowsForZone.filter(row=>row._sortData),groups=new Map();
    sortRows.forEach(row=>{const date=M.date(row[2]),shift=M.normalizeShift(row[32]),key=`${date}|${shift}`;let group=groups.get(key);if(!group){group={date,shift,total:0,first:Infinity,last:-Infinity,lines:0,people:0,excluded:0};groups.set(key,group);}group.total+=M.number(row[4]);group.first=Math.min(group.first,Number(row._sortDataFirst)||Infinity);group.last=Math.max(group.last,Number(row._sortDataLast)||-Infinity);group.lines+=Number(row._sortDataLines)||0;group.people+=1;if(!row._sortDataValid)group.excluded+=1;});
    const raw={total:0,hours:0,count:0,rows:0,excluded:0,people:0};
    groups.forEach(group=>{const hours=M.sortShiftHours?.(group.date,group.shift,group.first,group.last)||0;raw.total+=group.total;raw.hours+=hours;raw.count+=hours>0?1:0;raw.rows+=group.lines;raw.excluded+=group.excluded;raw.people+=group.people;});
    const combined={...raw,sum:raw.total};
    historyRows.forEach(row=>{const average=Number(row[31])||0,total=Number(row[4])||0,hours=Number(row._beHours)||(average>0?total/average:0),headcount=Math.max(0,Number(row._beHeadcount)||0);combined.total+=total;combined.sum+=total;combined.hours+=hours;combined.count+=Number(row._bePeople)||1;combined.rows+=Number(row._beRows)||headcount;combined.people+=headcount;});
    return {...combined,average:combined.hours?combined.total/combined.hours:null,source:sortRows.length?(historyRows.length?'History + Sort_Data':'Sort_Data'):(historyRows[0]?historyRows[0]._beSource||'V3 History':'Sort_Data')};
  }
  function employeeStartDate(id){return M.tenureStart(String(id||'').trim(),startDateById,firstSeenById);}
  function employeeTenureContext(){const dates=rows.filter(r=>M.date(r[2])&&M.matches(r,V3Data.filters)).map(r=>M.date(r[2])).sort();const anchor=dates[dates.length-1]||'';return {anchor,cutoff:anchor?M.tenureCutoff(anchor):''};}
  function employeeTenure(id,context){const start=employeeStartDate(id),isNew=Boolean(start&&context?.cutoff&&start>context.cutoff);return {key:isNew?'new':'old',label:isNew?'พนักงานใหม่':'พนักงานเก่า',startDate:start};}
  function cards(list){return `<div class="kpis v3-kpis">${list.map(([title,value,note])=>`<article class="kpi v3-kpi"><span>${esc(title)}</span><strong>${value}</strong><small>${esc(note||'')}</small></article>`).join('')}</div>`;}
  function stats(records,zoneKey,dateHints=[]){const prepared=historyAwareRows(records,dateHints),s=zoneKey?zoneAggregate(zoneKey,prepared,dateHints):(globalThis.V3Weighting&&V3Data.filters.calculationMode==='weighted'?globalThis.V3Weighting.rows(prepared):M.aggregate(prepared)),isBe=zoneKey==='pickToSortBe',totalLabel=isBe?'Total Sort UOM':'Total Pick',modeNote=V3Data.filters.calculationMode==='weighted'&&!zoneKey?' · Weight% ตาม Type/Zone':'',metricNote=isBe?(s.source==='Sort_Data'?'Sort_Data · Total Sort UOM ÷ Active Hours ของกะ':s.source?.startsWith('History')?'Sort_Data/V3 History · Total Sort UOM ÷ Active Hours ของกะ':'Total Sort UOM ÷ Active Hours ของกะ'):'Pick/ชม. · เฉลี่ยจากแถวที่นับได้'+modeNote;return cards([[totalLabel,fmt(s.total),'รวมยอดจากข้อมูลต้นทางในช่วงที่เลือก'],['Productivity',fmt(s.average,0),metricNote],[isBe?'กะ/วันเข้าเฉลี่ย':'แถวที่นำไปเฉลี่ย',fmt(s.count),isBe?`${fmt(s.excluded)} พนักงานไม่เข้าเกณฑ์รายบุคคล`:`${fmt(s.excluded)} แถวไม่เข้าเฉลี่ย`],['พนักงานที่มีรายการ',fmt(s.people),`${fmt(s.rows)} ${isBe?'บรรทัดต้นทาง':'แถวต้นทาง'}`]]);}
  function addDays(iso,days){const d=new Date(String(iso||'')+'T00:00:00Z');if(Number.isNaN(d.getTime()))return '';d.setUTCDate(d.getUTCDate()+days);return d.toISOString().slice(0,10);}
  function addMonthKey(month,months){const d=new Date(`${String(month||'')}-01T00:00:00Z`);if(Number.isNaN(d.getTime()))return '';d.setUTCMonth(d.getUTCMonth()+months);return d.toISOString().slice(0,7);}
  function weekStart(iso){const d=new Date(String(iso||'')+'T00:00:00Z');if(Number.isNaN(d.getTime()))return '';const day=d.getUTCDay();d.setUTCDate(d.getUTCDate()-(day===0?6:day-1));return d.toISOString().slice(0,10);}
  function rangeRows(list,start,end){return list.filter(r=>{const d=M.date(r[2]);return d&&(!start||d>=start)&&(!end||d<=end);});}
  function rangeLabel(start,end){if(!start&&!end)return 'ไม่มีข้อมูล';if(start===end)return dmy(start);return `${dmy(start)}–${dmy(end)}`;}
  function comparisonChange(current,previous){
    if(current.average===null)return {className:'empty',label:'ไม่มีข้อมูลช่วงล่าสุด'};
    if(previous.average===null)return {className:'empty',label:'ยังไม่มีช่วงก่อนหน้าให้เทียบ'};
    const delta=current.average-previous.average,pct=previous.average?delta/previous.average*100:null;
    if(Math.abs(delta)<0.05)return {className:'flat',label:'ทรงตัว · 0.0%'};
    const sign=delta>0?'+':'';
    return {className:delta>0?'up':'down',label:`${delta>0?'↑':'↓'} ${sign}${fmt(delta,1)} Pick/ชม. · ${sign}${fmt(pct,1)}%`};
  }
  function dateRange(start,end){const out=[];for(let d=start;d&&end&&d<=end;d=addDays(d,1))out.push(d);return out;}
  function periodStatsFor(list,periods,zoneKey){const calc=(start,end)=>{const hints=dateRange(start,end),prepared=historyAwareRows(rangeRows(list,start,end),hints);return zoneKey?zoneAggregate(zoneKey,prepared,hints):(V3Data.filters.calculationMode==='weighted'&&globalThis.V3Weighting?globalThis.V3Weighting.rows(prepared):M.aggregate(prepared));};return periods.map(p=>({...p,current:calc(p.currentStart,p.currentEnd),previous:calc(p.previousStart,p.previousEnd)}));}
  function miniComparisonHtml(stats,key,label){
    const items=stats.map(item=>{
      const current=item.current[key],previous=item.previous[key],code=item.key==='day'?'1D':item.key==='week'?'7D':'30D';
      if(current===null||current===undefined||previous===null||previous===undefined||!Number.isFinite(Number(previous))||Number(previous)===0)return `<span class="v3-kpi-period-item empty"><b>${code}</b> —</span>`;
      const delta=Number(current)-Number(previous),pct=delta/Number(previous)*100;
      if(Math.abs(delta)<0.005)return `<span class="v3-kpi-period-item flat"><b>${code}</b> — 0.0%</span>`;
      const sign=delta>0?'+':'';
      return `<span class="v3-kpi-period-item ${delta>0?'up':'down'}"><b>${code}</b> ${delta>0?'↑':'↓'} ${sign}${fmt(pct,1)}%</span>`;
    }).join('');
    return `<div class="v3-kpi-period-label">${esc(label)}</div><div class="v3-kpi-period-items">${items}</div>`;
  }
  function renderOverviewPeriodCards(periodStats,bpsStats){
    const put=(id,html)=>{const el=$(id);if(el)el.innerHTML=html;};
    put('overviewTotalPickCompare',miniComparisonHtml(periodStats,'total','เทียบยอดจากช่วงก่อนหน้า'));
    put('overviewProductivityCompare',miniComparisonHtml(periodStats,'average','เทียบ Productivity จากช่วงก่อนหน้า'));
    put('overviewPeopleCompare',miniComparisonHtml(periodStats,'people','เทียบจำนวนคนจากช่วงก่อนหน้า'));
    put('overviewPickToSortCompare',miniComparisonHtml(bpsStats,'average','เทียบ Productivity BPS จากช่วงก่อนหน้า'));
    put('overviewTargetCompare','<span class="v3-kpi-period-static">เกณฑ์ Target เดียวกันทุกช่วง</span>');
  }
  function renderPeriodComparison(){
    const host=$('v3PeriodCompare');if(!host)return;
    if(active!=='overview'){host.hidden=true;host.innerHTML='';return;}
    if(!rows.length){host.hidden=true;return;}
    host.hidden=false;
    const filtered=effectiveRows(rows.filter(r=>M.date(r[2])&&M.matches(r,V3Data.filters)));
    const start=$('startDate')?.value||'',end=$('endDate')?.value||'';
    const selected=rangeRows(filtered,start,end);
    const selectedDates=[...new Set(selected.map(r=>M.date(r[2])))].sort();
    const beforeEnd=filtered.map(r=>M.date(r[2])).filter(d=>!end||d<=end).sort().pop()||'';
    const anchor=selectedDates[selectedDates.length-1]||beforeEnd;
    if(!anchor){host.innerHTML='<div class="v3-period-compare-empty">ยังไม่มีข้อมูล Productivity ที่ใช้เปรียบเทียบ</div>';return;}
    const allDates=[...new Set(filtered.map(r=>M.date(r[2])))].sort();
    const previousWorkday=allDates.filter(d=>d<anchor).pop()||'';
    const periods=[
      {key:'day',title:'ย้อนหลัง 1 วัน',currentStart:anchor,currentEnd:anchor,previousStart:previousWorkday,previousEnd:previousWorkday,context:'เทียบวันทำงานก่อนหน้า'},
      {key:'week',title:'ย้อนหลัง 1 อาทิตย์',currentStart:addDays(anchor,-6),currentEnd:anchor,previousStart:addDays(anchor,-13),previousEnd:addDays(anchor,-7),context:'เทียบ 7 วันก่อนหน้า'},
      {key:'month',title:'ย้อนหลัง 1 เดือน',currentStart:addDays(anchor,-29),currentEnd:anchor,previousStart:addDays(anchor,-59),previousEnd:addDays(anchor,-30),context:'เทียบ 30 วันก่อนหน้า'}
    ];
    const periodStats=periodStatsFor(filtered,periods),bpsStats=periodStatsFor(filtered.filter(r=>M.system(r)==='BPS'),periods);
    renderOverviewPeriodCards(periodStats,bpsStats);
    const cardsHtml=periodStats.map(p=>{
      const current=p.current,previous=p.previous,change=comparisonChange(current,previous);
      const code=p.key==='day'?'1D':p.key==='week'?'7D':'30D';
      return `<article class="v3-period-card v3-period-card-${change.className}">
        <div class="v3-period-card-head"><div class="v3-period-title"><span class="v3-period-badge">${code}</span><div><strong>${esc(p.title)}</strong><small>${esc(p.context)}</small></div></div><span class="v3-period-context">Productivity</span></div>
        <div class="v3-period-values"><div class="v3-period-current"><small>ช่วงล่าสุด</small><b>${fmt(current.average,0)}</b><em>Pick/ชม.</em></div><div class="v3-period-vs">vs</div><div class="v3-period-previous"><small>ช่วงก่อนหน้า</small><b>${fmt(previous.average,0)}</b><em>Pick/ชม.</em></div></div>
        <div class="v3-period-change ${change.className}">${esc(change.label)}</div>
        <div class="v3-period-range">${rangeLabel(p.currentStart,p.currentEnd)} <span>เทียบกับ</span> ${rangeLabel(p.previousStart,p.previousEnd)}</div>
        <div class="v3-period-meta">นับ AF &gt; 0: ${fmt(current.count)} / ${fmt(previous.count)} แถว · Total Pick: ${fmt(current.total)} / ${fmt(previous.total)}</div>
      </article>`;
    }).join('');
    const selectedText=start||end?`${dmy(start||anchor)}${start&&end?'–'+dmy(end):''}`:'ทั้งหมด';
    host.innerHTML=`<div class="v3-period-compare-head"><div class="v3-period-heading"><span class="v3-period-heading-icon">↗</span><div><strong>เปรียบเทียบ Productivity</strong><span>ใช้ตัวกรอง Owner ระบบ และกะเดียวกันทุกหน้า · ล่าสุดอ้างอิงวันที่ ${esc(dmy(anchor))}</span></div></div><div class="v3-period-toolbar"><span class="v3-period-legend up">↑ ดีขึ้น</span><span class="v3-period-legend down">↓ ลดลง</span><small>ช่วงที่เลือก: ${esc(selectedText)}</small></div></div><div class="v3-period-compare-grid">${cardsHtml}</div>`;
  }
  function csvExport(items,columns,name){const csv=[columns.map(c=>c.title),...items.map(item=>columns.map(c=>c.value(item)))].map(row=>row.map(value=>{let text=String(value??'');if(/^[=+@\-\t\r]/.test(text))text="'"+text;return '"'+text.replace(/"/g,'""')+'"';}).join(',')).join('\r\n');const url=URL.createObjectURL(new Blob(['\ufeff'+csv],{type:'text/csv;charset=utf-8'}));const a=document.createElement('a');a.href=url;a.download=name+'.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
  /* กดหัวคอลัมน์เพื่อเรียง ครั้งแรกมาก -> น้อย ครั้งที่สองน้อย -> มาก ครั้งที่สามกลับลำดับตั้งต้น
     ต้องเก็บลำดับตั้งต้นไว้ได้ เพราะบางตารางจัดลำดับมาก่อนแล้ว
     (การ์ด Not Found ดันคนที่ออกแล้วไปท้าย, ตารางพนักงานเก่าเรียงตาม Productivity) */
  const SORT_ARROW={desc:'\u2193',asc:'\u2191'};
  function sortValue(column,item){
    let raw;
    try{raw=column.sortValue?column.sortValue(item):column.value(item);}catch(e){return null;}
    if(raw===null||raw===undefined||raw==='')return null;
    if(typeof raw==='number')return Number.isFinite(raw)?raw:null;
    const text=String(raw).trim();
    if(!text||text==='\u2014')return null;
    if(column.num){const n=Number(text.replace(/[,\s]/g,''));return Number.isFinite(n)?n:null;}
    return text;
  }
  function sortItems(list,column,dir){
    const sign=dir==='asc'?1:-1;
    return list.map((item,i)=>({item,i,v:sortValue(column,item)})).sort((a,b)=>{
      // ค่าว่างไปท้ายรายการเสมอไม่ว่าจะเรียงทางไหน เพื่อไม่ให้ช่องว่างบังของจริง
      if(a.v===null&&b.v===null)return a.i-b.i;
      if(a.v===null)return 1;
      if(b.v===null)return -1;
      if(typeof a.v==='number'&&typeof b.v==='number')return (a.v-b.v)*sign||(a.i-b.i);
      return String(a.v).localeCompare(String(b.v),'th')*sign||(a.i-b.i);
    }).map(x=>x.item);
  }
  function table(container,key,items,columns,options={}){
    const state=tableState[key]||(tableState[key]={q:'',page:1,mode:'all',sortCol:null,sortDir:'desc'});
    if(state.sortCol!==null&&state.sortCol!==undefined&&state.sortCol>=columns.length)state.sortCol=null;
    container.innerHTML=`<div class="card v3-card"><div class="v3-toolbar"><input aria-label="ค้นหา ${esc(key)}" placeholder="ค้นหารหัส ชื่อ โซน สังกัด…" value="${esc(state.q)}"><select aria-label="สถานะรายการ"><option value="all">ทั้งหมด</option><option value="valid">เข้าเฉลี่ย Productivity</option><option value="excluded">ไม่เข้าเฉลี่ย Productivity</option></select><button type="button" data-export>Export CSV</button><span data-count></span><span class="v3-sorthint" data-sorthint></span></div><div class="v3-table-wrap"><table class="affiliation-table v3-table"><thead><tr>${columns.map((c,i)=>`<th class="${c.num?'num ':''}v3-th-sort" data-sort-col="${i}" role="button" tabindex="0" title="กดเพื่อเรียงจากมากไปน้อย กดซ้ำเพื่อสลับ">${esc(c.title)}<span class="v3-sortmark is-off">\u21c5</span></th>`).join('')}</tr></thead><tbody></tbody></table></div><div class="v3-pager"><button data-prev>← ก่อนหน้า</button><span data-page></span><button data-next>ถัดไป →</button></div></div>`;
    const input=container.querySelector('input'),select=container.querySelector('select');select.value=state.mode;if(!options.valid)select.hidden=true;
    let filtered=[];
    function paint(){const q=state.q.toLowerCase();filtered=items.filter(item=>(!q||columns.some(c=>String(c.value(item)??'').toLowerCase().includes(q)))&&(!options.valid||state.mode==='all'||(state.mode==='valid'?options.valid(item):!options.valid(item))));
      if(state.sortCol!==null&&state.sortCol!==undefined&&columns[state.sortCol])filtered=sortItems(filtered,columns[state.sortCol],state.sortDir);
      const pages=Math.max(1,Math.ceil(filtered.length/50));state.page=Math.min(state.page,pages);
      container.querySelector('tbody').innerHTML=filtered.slice((state.page-1)*50,state.page*50).map(item=>`<tr>${columns.map(c=>`<td class="${c.num?'num':''}">${c.html?c.html(item):esc(c.value(item))}</td>`).join('')}</tr>`).join('')||`<tr><td colspan="${columns.length}">ไม่มีรายการตามตัวกรอง</td></tr>`;
      container.querySelector('[data-page]').textContent=`หน้า ${state.page} / ${pages}`;container.querySelector('[data-count]').textContent=`${fmt(filtered.length)} รายการ`;
      container.querySelector('[data-prev]').disabled=state.page<=1;container.querySelector('[data-next]').disabled=state.page>=pages;
      const on=state.sortCol!==null&&state.sortCol!==undefined&&columns[state.sortCol];
      const hint=container.querySelector('[data-sorthint]');
      if(hint)hint.textContent=on?`เรียงตาม ${columns[state.sortCol].title} ${state.sortDir==='desc'?'มาก \u2192 น้อย':'น้อย \u2192 มาก'}`:'กดหัวคอลัมน์เพื่อเรียง';
      container.querySelectorAll('[data-sort-col]').forEach(cell=>{
        const i=Number(cell.dataset.sortCol),active=on&&state.sortCol===i;
        cell.classList.toggle('is-on',Boolean(active));
        cell.setAttribute('aria-sort',active?(state.sortDir==='asc'?'ascending':'descending'):'none');
        const mark=cell.querySelector('.v3-sortmark');
        if(mark){mark.textContent=active?SORT_ARROW[state.sortDir]:'\u21c5';mark.classList.toggle('is-off',!active);}
      });
    }
    function toggleSort(i){
      if(state.sortCol!==i){state.sortCol=i;state.sortDir='desc';}   // ครั้งแรก มาก -> น้อย
      else if(state.sortDir==='desc')state.sortDir='asc';            // ครั้งที่สอง น้อย -> มาก
      else{state.sortCol=null;state.sortDir='desc';}                 // ครั้งที่สาม กลับลำดับตั้งต้น
      state.page=1;paint();
    }
    const head=container.querySelector('thead');
    head.addEventListener('click',e=>{const cell=e.target.closest('[data-sort-col]');if(cell)toggleSort(Number(cell.dataset.sortCol));});
    head.addEventListener('keydown',e=>{if(e.key!=='Enter'&&e.key!==' ')return;const cell=e.target.closest('[data-sort-col]');if(cell){e.preventDefault();toggleSort(Number(cell.dataset.sortCol));}});
    input.oninput=()=>{state.q=input.value;state.page=1;paint();};select.onchange=()=>{state.mode=select.value;state.page=1;paint();};
    container.querySelector('[data-prev]').onclick=()=>{state.page--;paint();};container.querySelector('[data-next]').onclick=()=>{state.page++;paint();};container.querySelector('[data-export]').onclick=()=>csvExport(filtered,columns,'V3-'+key);paint();
  }
  const recordColumns=[
    {title:'วันที่',value:r=>M.date(r[2])},
    {title:'User ID',value:r=>r[3]||'Not Found'}, {title:'ชื่อพนักงาน',value:r=>M.personName(r,roster),html:r=>{const nd=M.personName(r,roster);const raw=String(r[1]||'').trim();const nick=M.personNickname(r,roster);const extra=[nick?'ชื่อเล่น '+esc(nick):'',(raw&&raw!==nd)?'ในข้อมูลผลงาน: '+esc(raw):'',M.inRoster(r,roster)?'':'ไม่พบในทะเบียน'].filter(Boolean).join(' · ');return esc(nd)+(extra?`<span class="sub">${extra}</span>`:'');}},
    {title:'วันเริ่มงาน',value:r=>employeeStartDate(r[3])||'',html:r=>dmy(employeeStartDate(r[3]))},
    {title:'ระบบ',value:r=>M.system(r)}, {title:'กะ',value:r=>r[32]||'Not Found'},
    {title:'Zone',value:r=>r[33]||'Not Found'}, {title:'สังกัด',value:r=>r[34]||'Not Found'},
    {title:'BU',value:r=>r[35]||'Not Found'}, {title:'Type Pick',value:r=>r[36]||'Not Found'},
    {title:'Total Pick',value:r=>M.number(r[4]),num:true,html:r=>fmt(M.number(r[4]))},
    {title:'ชั่วโมงทำงาน',value:r=>M.number(r[6]),num:true,html:r=>fmt(M.number(r[6]),1)},
    {title:'ค่าเฉลี่ย/ชม.',value:r=>r[31]||'ว่าง',num:true,html:r=>{const value=M.number(r[31]);return value>0?fmt(Math.round(value)):esc(r[31]||'ว่าง');}},
    {title:'สถานะ',value:r=>M.number(r[31])>0?'เข้าเฉลี่ย':'ไม่เข้าเฉลี่ย',html:r=>`<span class="pill v3-pill ${M.number(r[31])>0?'good':'warn'}">${M.number(r[31])>0?'เข้าเฉลี่ย':'ไม่เข้าเฉลี่ย'}</span>`}
  ];
  function recordsPage(){if(!$('v3Records'))return;const data=visible();$('v3Records').innerHTML=stats(data)+'<div id="v3RecordsTable"></div>';table($('v3RecordsTable'),'records',data,recordColumns,{valid:r=>M.number(r[31])>0});}
  let zoneMtdChart=null,zoneWeeklyChart=null,zoneMonthlyChart=null;
  function destroyZoneMtdChart(){if(zoneMtdChart){try{zoneMtdChart.destroy();}catch(e){}zoneMtdChart=null;}}
  function destroyZoneWeeklyChart(){if(zoneWeeklyChart){try{zoneWeeklyChart.destroy();}catch(e){}zoneWeeklyChart=null;}}
  function destroyZoneMonthlyChart(){if(zoneMonthlyChart){try{zoneMonthlyChart.destroy();}catch(e){}zoneMonthlyChart=null;}}
  function destroyZoneCharts(){destroyZoneMtdChart();destroyZoneWeeklyChart();destroyZoneMonthlyChart();}
  function zoneMonthLabel(month){if(!month)return '—';const d=new Date(`${month}-01T00:00:00Z`);return Number.isNaN(d.getTime())?'—':d.toLocaleDateString('th-TH',{month:'long',year:'numeric',timeZone:'UTC'});}
  function zoneMtdModel(selectedKey,target){
    const selectedShift=M.normalizeShift(V3Data.filters.shift),historyDates=selectedKey==='pickToSortBe'?[...historyByDate.entries()].filter(([,item])=>selectedShift==='ALL'?(Number(item.totalPick)>0||Number(item.productivity)>0):Number(item.shiftBreakdown?.[selectedShift]?.productivity)>0).map(([date])=>date):[],sortDates=selectedKey==='pickToSortBe'?Object.keys(sortPeopleByDate).filter(date=>(sortPeopleByDate[date].people||[]).some(person=>(selectedShift==='ALL'||M.normalizeShift(person.shift)===selectedShift)&&M.matches(syntheticSortRow(date,person),V3Data.filters))):[],dateHints=[...new Set([...historyDates,...sortDates])];
    const filtered=historyAwareRows(rows.filter(r=>{const d=M.date(r[2]);return d&&M.matches(r,V3Data.filters);}),dateHints);
    const anchor=[...new Set(filtered.map(r=>M.date(r[2])).filter(Boolean).concat(historyDates,sortDates))].sort().pop()||'';
    if(!anchor)return null;
    const month=anchor.slice(0,7),start=`${month}-01`,zoneRows=filtered.filter(r=>(zone(r)?.key||'unknown')===selectedKey),monthRows=zoneRows.filter(r=>{const d=M.date(r[2]);return d>=start&&d<=anchor;});
    const days=[];for(let d=start;d<=anchor;d=addDays(d,1)){const dayRows=monthRows.filter(r=>M.date(r[2])===d),s=zoneAggregate(selectedKey,dayRows,[d]);days.push({date:d,total:s.total,average:s.average,count:s.count,rows:s.rows,people:s.people,timeSlots:selectedKey==='pickToSortBe'?beTimeSlots(d,selectedShift):null,sortLines:selectedKey==='pickToSortBe'?beSortLines(d,selectedShift):0});}
    const summary=zoneAggregate(selectedKey,monthRows,dateRange(start,anchor));
    const zoneDates=[...new Set(zoneRows.map(r=>M.date(r[2])).concat(historyDates))].filter(Boolean).sort();
    const firstZoneMonth=zoneDates[0]?.slice(0,7)||month,monthlyStart=firstZoneMonth>addMonthKey(month,-11)?firstZoneMonth:addMonthKey(month,-11),monthlyKeys=[];
    for(let key=monthlyStart;key<=month;key=addMonthKey(key,1))monthlyKeys.push(key);
    const monthly=monthlyKeys.map(key=>{const monthRowsForKey=zoneRows.filter(r=>M.date(r[2]).slice(0,7)===key),s=zoneAggregate(selectedKey,monthRowsForKey,dateRange(`${key}-01`,key===month?anchor:`${key}-31`));return {month:key,total:s.total,average:s.average,count:s.count,rows:s.rows,people:s.people};});
    const lastWeekStart=weekStart(anchor),firstWeekStart=addDays(lastWeekStart,-77),weekly=[];
    for(let startWeek=firstWeekStart;startWeek<=lastWeekStart;startWeek=addDays(startWeek,7)){const endWeek=addDays(startWeek,6),weekRows=zoneRows.filter(r=>{const d=M.date(r[2]);return d>=startWeek&&d<=endWeek;}),s=zoneAggregate(selectedKey,weekRows,dateRange(startWeek,endWeek));weekly.push({start:startWeek,end:endWeek,total:s.total,average:s.average,count:s.count,rows:s.rows,people:s.people});}
    const dailyComparisons=days.map(day=>{
      const previousWorkday=zoneDates.filter(d=>d<day.date).pop()||addDays(day.date,-1);
      const periods=[
        {key:'day',title:'ย้อนหลัง 1 วัน',currentStart:day.date,currentEnd:day.date,previousStart:previousWorkday,previousEnd:previousWorkday,context:'เทียบวันทำงานก่อนหน้า'},
        {key:'week',title:'ย้อนหลัง 1 อาทิตย์',currentStart:addDays(day.date,-6),currentEnd:day.date,previousStart:addDays(day.date,-13),previousEnd:addDays(day.date,-7),context:'เทียบ 7 วันก่อนหน้า'},
        {key:'month',title:'ย้อนหลัง 1 เดือน',currentStart:addDays(day.date,-29),currentEnd:day.date,previousStart:addDays(day.date,-59),previousEnd:addDays(day.date,-30),context:'เทียบ 30 วันก่อนหน้า'}
      ];
      return {date:day.date,comparisons:periodStatsFor(zoneRows,periods,selectedKey)};
    });
    return {month,anchor,days,summary,target:Number(target)||170,sortKey:selectedKey,daysWithData:days.filter(d=>d.rows>0||d.total>0).length,dailyComparisons,weekly,monthly};
  }
  function drawZoneMtdFallback(model){
    const canvas=$('v3ZoneMtdChart');if(!canvas||!model||!model.summary.rows)return;
    const wrap=canvas.parentElement,width=1000,height=285,left=56,right=44,top=25,bottom=34,plotWidth=width-left-right,plotHeight=height-top-bottom,n=model.days.length||1;
    const maxPick=Math.max(1,...model.days.map(d=>d.total))*1.12,maxProd=Math.max(model.target,...model.days.map(d=>d.average||0))*1.15;
    const x=i=>left+(i+.5)*plotWidth/n,yp=v=>top+plotHeight-(v/maxPick)*plotHeight,yv=v=>top+plotHeight-(v/maxProd)*plotHeight;
    const grid=[0,.25,.5,.75,1].map(r=>{const y=top+plotHeight-r*plotHeight;return `<line x1="${left}" x2="${width-right}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}"/><text x="${left-8}" y="${(y+4).toFixed(1)}" text-anchor="end">${fmt(maxPick*r)}</text>`;}).join('');
    const barWidth=Math.max(4,Math.min(24,plotWidth/n*.58));
    const bars=model.days.map((d,i)=>{const y=yp(d.total),h=Math.max(0,top+plotHeight-y);return `<rect x="${(x(i)-barWidth/2).toFixed(1)}" y="${y.toFixed(1)}" width="${barWidth.toFixed(1)}" height="${h.toFixed(1)}" rx="4"/>`;}).join('');
    const valid=model.days.map((d,i)=>d.average===null?null:{point:`${x(i).toFixed(1)},${yv(d.average).toFixed(1)}`,status:zoneMtdStatus(d.average,model.target)}).filter(Boolean);
    const path=valid.length>1?`<polyline points="${valid.map(item=>item.point).join(' ')}"/>`:'';
    const points=valid.map(item=>{const [cx,cy]=item.point.split(',');return `<circle class="${item.status}" cx="${cx}" cy="${cy}" r="3"/>`;}).join('');
    const targetY=yv(model.target),labels=model.days.map((d,i)=>i%Math.max(1,Math.ceil(n/13))===0?`<text x="${x(i).toFixed(1)}" y="${height-10}" text-anchor="middle">${Number(d.date.slice(8))}/${Number(d.date.slice(5,7))}</text>`:'').join('');
    const pickLabel=model.sortKey==='pickToSortBe'?'Total Sort UOM':'Total Pick';
    wrap.innerHTML=`<div class="v3-zone-mtd-fallback" role="img" aria-label="กราฟ Month to date ของ Zone"><svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none"><g class="v3-mtd-grid">${grid}</g><line class="v3-mtd-target" x1="${left}" x2="${width-right}" y1="${targetY.toFixed(1)}" y2="${targetY.toFixed(1)}"/><g class="v3-mtd-bars">${bars}</g><g class="v3-mtd-productivity">${path}${points}</g><g class="v3-mtd-labels">${labels}</g></svg><div class="v3-mtd-axis-note"><span><i class="pick"></i>${pickLabel}</span><span><i class="prod"></i>Productivity</span><span><i class="target"></i>Target ${fmt(model.target)}</span></div></div>`;
  }
  function drawZoneMtdChart(model){
    const canvas=$('v3ZoneMtdChart');if(!canvas||!model||!model.summary.rows)return;const pickLabel=model.sortKey==='pickToSortBe'?'Total Sort UOM':'Total Pick';
    if(typeof Chart==='undefined'){drawZoneMtdFallback(model);return;}
    destroyZoneMtdChart();
    zoneMtdChart=new Chart(canvas,{type:'bar',data:{labels:model.days.map(d=>`${Number(d.date.slice(8))}/${Number(d.date.slice(5,7))}`),datasets:[
      {type:'bar',label:pickLabel,data:model.days.map(d=>Math.round(d.total||0)),yAxisID:'y',backgroundColor:'rgba(99,102,241,.58)',borderColor:'#6366f1',borderWidth:1,borderRadius:5,maxBarThickness:30,datalabels:{display:ctx=>Number(ctx.dataset.data[ctx.dataIndex]||0)>0,anchor:'center',align:'center',clamp:true,clip:true,color:'#1e1b4b',textStrokeColor:'rgba(255,255,255,.82)',textStrokeWidth:2,font:{family:'Prompt',size:8,weight:'700'},formatter:v=>fmt(Math.round(v))}},
      {type:'line',label:'Productivity',data:model.days.map(d=>d.average===null?null:Math.round(d.average)),yAxisID:'y1',borderColor:'#f43f5e',backgroundColor:'#f43f5e',borderWidth:3,tension:.28,spanGaps:true,pointRadius:3.5,pointHoverRadius:6,pointBackgroundColor:ctx=>zoneMtdStatus(ctx.raw,model.target)==='passed'?'#10b981':zoneMtdStatus(ctx.raw,model.target)==='below'?'#f43f5e':'#cbd5e1',pointBorderColor:ctx=>zoneMtdStatus(ctx.raw,model.target)==='passed'?'#047857':zoneMtdStatus(ctx.raw,model.target)==='below'?'#be123c':'#94a3b8',pointBorderWidth:2,datalabels:{display:ctx=>Number.isFinite(Number(ctx.dataset.data[ctx.dataIndex]))?'auto':false,anchor:'center',align:ctx=>ctx.dataIndex%2===0?'top':'bottom',offset:4,clamp:true,clip:false,color:ctx=>zoneMtdStatus(ctx.dataset.data[ctx.dataIndex],model.target)==='passed'?'#047857':'#be123c',backgroundColor:'rgba(255,255,255,.94)',borderColor:ctx=>zoneMtdStatus(ctx.dataset.data[ctx.dataIndex],model.target)==='passed'?'rgba(16,185,129,.5)':'rgba(244,63,94,.38)',borderWidth:1,borderRadius:4,padding:{top:1,right:3,bottom:1,left:3},font:{family:'Prompt',size:8,weight:'800'},formatter:v=>fmt(Math.round(v))}},
      {type:'line',label:'Target',data:model.days.map(()=>Math.round(model.target)),yAxisID:'y1',borderColor:'#10b981',borderDash:[7,5],borderWidth:2,pointRadius:0,pointHoverRadius:0,datalabels:{display:false}}
    ]},options:{responsive:true,maintainAspectRatio:false,animation:{duration:180},layout:{padding:{top:12,right:10,bottom:2,left:4}},interaction:{mode:'index',intersect:false},plugins:{legend:{position:'top',align:'start',labels:{usePointStyle:true,boxWidth:8,padding:14,font:{family:"Prompt",size:11,weight:'600'}}},datalabels:{clamp:true},tooltip:{backgroundColor:'rgba(15,23,42,.94)',padding:10,cornerRadius:9,callbacks:{title:items=>items.length?`วันที่ ${dmy(model.days[items[0].dataIndex].date)}`:'',label:item=>item.parsed.y===null?'':item.dataset.label===pickLabel?`${pickLabel}: ${fmt(Math.round(item.parsed.y))} ${model.sortKey==='pickToSortBe'?'Sort UOM':'ชิ้น'}`:`${item.dataset.label}: ${fmt(Math.round(item.parsed.y))} หยิบ/ชม.`,afterBody:items=>{if(!items.length)return [];const date=model.days[items[0].dataIndex]?.date,entry=(model.dailyComparisons||[]).find(item=>item.date===date);if(!entry)return [];return entry.comparisons.map(p=>{const pick=zoneMtdDelta(p.current.total,p.previous.total),prod=zoneMtdDelta(p.current.average,p.previous.average),code=p.key==='day'?'1D':p.key==='week'?'7D':'30D';return `${code} · Pick ${pick.label} · Prod ${prod.label}`;});}}}},scales:{x:{grid:{display:false},ticks:{font:{family:"Prompt",size:9},maxRotation:0,minRotation:0,autoSkip:false}},y:{beginAtZero:true,title:{display:true,text:pickLabel,font:{family:"Prompt",size:10,weight:'600'}},ticks:{precision:0,callback:v=>fmt(Math.round(v)),font:{family:"Prompt",size:10}}},y1:{beginAtZero:true,position:'right',grid:{drawOnChartArea:false},title:{display:true,text:'Productivity',font:{family:"Prompt",size:10,weight:'600'}},ticks:{precision:0,callback:v=>fmt(Math.round(v)),font:{family:"Prompt",size:10}}}}}});
  }
  function zoneWeekShortLabel(start,end){if(!start||!end)return '—';const s=new Date(`${start}T00:00:00Z`),e=new Date(`${end}T00:00:00Z`);if(Number.isNaN(s.getTime())||Number.isNaN(e.getTime()))return '—';const opts={day:'numeric',month:'short',timeZone:'UTC'};return `${s.toLocaleDateString('th-TH',opts)}–${e.toLocaleDateString('th-TH',opts)}`;}
  function drawZoneWeeklyFallback(model){
    const canvas=$('v3ZoneWeeklyChart');if(!canvas||!model||!model.weekly?.some(item=>item.rows))return;
    const wrap=canvas.parentElement,items=model.weekly,width=1000,height=285,left=56,right=44,top=25,bottom=34,plotWidth=width-left-right,plotHeight=height-top-bottom,n=items.length||1;
    const maxPick=Math.max(1,...items.map(item=>item.total))*1.12,maxProd=Math.max(model.target,...items.map(item=>item.average||0))*1.15;
    const x=i=>left+(i+.5)*plotWidth/n,yp=v=>top+plotHeight-(v/maxPick)*plotHeight,yv=v=>top+plotHeight-(v/maxProd)*plotHeight;
    const grid=[0,.25,.5,.75,1].map(r=>{const y=top+plotHeight-r*plotHeight;return `<line x1="${left}" x2="${width-right}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}"/><text x="${left-8}" y="${(y+4).toFixed(1)}" text-anchor="end">${fmt(maxPick*r)}</text>`;}).join('');
    const barWidth=Math.max(8,Math.min(42,plotWidth/n*.58));
    const bars=items.map((item,i)=>{const y=yp(item.total),h=Math.max(0,top+plotHeight-y);return `<rect x="${(x(i)-barWidth/2).toFixed(1)}" y="${y.toFixed(1)}" width="${barWidth.toFixed(1)}" height="${h.toFixed(1)}" rx="4"/>`;}).join('');
    const valid=items.map((item,i)=>item.average===null?null:{point:`${x(i).toFixed(1)},${yv(item.average).toFixed(1)}`,status:zoneMtdStatus(item.average,model.target)}).filter(Boolean);
    const path=valid.length>1?`<polyline points="${valid.map(item=>item.point).join(' ')}"/>`:'';
    const points=valid.map(item=>{const [cx,cy]=item.point.split(',');return `<circle class="${item.status}" cx="${cx}" cy="${cy}" r="4"/>`;}).join('');
    const targetY=yv(model.target),labels=items.map((item,i)=>`<text x="${x(i).toFixed(1)}" y="${height-10}" text-anchor="middle">${zoneWeekShortLabel(item.start,item.end)}</text>`).join('');
    const pickLabel=model.sortKey==='pickToSortBe'?'Total Sort UOM':'Total Pick';
    wrap.innerHTML=`<div class="v3-zone-weekly-fallback" role="img" aria-label="กราฟรายสัปดาห์ของ Zone"><svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none"><g class="v3-mtd-grid">${grid}</g><line class="v3-mtd-target" x1="${left}" x2="${width-right}" y1="${targetY.toFixed(1)}" y2="${targetY.toFixed(1)}"/><g class="v3-mtd-bars">${bars}</g><g class="v3-mtd-productivity">${path}${points}</g><g class="v3-mtd-labels">${labels}</g></svg><div class="v3-mtd-axis-note"><span><i class="pick"></i>${pickLabel}</span><span><i class="prod"></i>Productivity</span><span><i class="target"></i>Target ${fmt(model.target)}</span></div></div>`;
  }
  function drawZoneWeeklyChart(model){
    const canvas=$('v3ZoneWeeklyChart');if(!canvas||!model||!model.weekly?.some(item=>item.rows))return;
    if(typeof Chart==='undefined'){drawZoneWeeklyFallback(model);return;}
    destroyZoneWeeklyChart();
    const items=model.weekly,pickLabel=model.sortKey==='pickToSortBe'?'Total Sort UOM':'Total Pick';
    zoneWeeklyChart=new Chart(canvas,{type:'bar',data:{labels:items.map(item=>zoneWeekShortLabel(item.start,item.end)),datasets:[
      {type:'bar',label:pickLabel,data:items.map(item=>Math.round(item.total||0)),yAxisID:'y',backgroundColor:'rgba(99,102,241,.58)',borderColor:'#6366f1',borderWidth:1,borderRadius:5,maxBarThickness:42,datalabels:{display:ctx=>Number(ctx.dataset.data[ctx.dataIndex]||0)>0,anchor:'center',align:'center',clamp:true,clip:true,color:'#1e1b4b',textStrokeColor:'rgba(255,255,255,.82)',textStrokeWidth:2,font:{family:'Prompt',size:8,weight:'700'},formatter:v=>fmt(Math.round(v))}},
      {type:'line',label:'Productivity',data:items.map(item=>item.average===null?null:Math.round(item.average)),yAxisID:'y1',borderColor:'#f43f5e',backgroundColor:'#f43f5e',borderWidth:3,tension:.28,spanGaps:true,pointRadius:4,pointHoverRadius:6,pointBackgroundColor:ctx=>zoneMtdStatus(ctx.raw,model.target)==='passed'?'#10b981':zoneMtdStatus(ctx.raw,model.target)==='below'?'#f43f5e':'#cbd5e1',pointBorderColor:ctx=>zoneMtdStatus(ctx.raw,model.target)==='passed'?'#047857':zoneMtdStatus(ctx.raw,model.target)==='below'?'#be123c':'#94a3b8',pointBorderWidth:2,datalabels:{display:ctx=>Number.isFinite(Number(ctx.dataset.data[ctx.dataIndex]))?'auto':false,anchor:'center',align:ctx=>ctx.dataIndex%2===0?'top':'bottom',offset:4,clamp:true,clip:false,color:ctx=>zoneMtdStatus(ctx.dataset.data[ctx.dataIndex],model.target)==='passed'?'#047857':'#be123c',backgroundColor:'rgba(255,255,255,.94)',borderColor:ctx=>zoneMtdStatus(ctx.dataset.data[ctx.dataIndex],model.target)==='passed'?'rgba(16,185,129,.5)':'rgba(244,63,94,.38)',borderWidth:1,borderRadius:4,padding:{top:1,right:3,bottom:1,left:3},font:{family:'Prompt',size:8,weight:'800'},formatter:v=>fmt(Math.round(v))}},
      {type:'line',label:'Target',data:items.map(()=>Math.round(model.target)),yAxisID:'y1',borderColor:'#10b981',borderDash:[7,5],borderWidth:2,pointRadius:0,pointHoverRadius:0,datalabels:{display:false}}
    ]},options:{responsive:true,maintainAspectRatio:false,animation:{duration:180},layout:{padding:{top:12,right:10,bottom:2,left:4}},interaction:{mode:'index',intersect:false},plugins:{legend:{position:'top',align:'start',labels:{usePointStyle:true,boxWidth:8,padding:14,font:{family:"Prompt",size:11,weight:'600'}}},datalabels:{clamp:true},tooltip:{backgroundColor:'rgba(15,23,42,.94)',padding:10,cornerRadius:9,callbacks:{title:itemsAt=>itemsAt.length?zoneWeekShortLabel(items[itemsAt[0].dataIndex].start,items[itemsAt[0].dataIndex].end):'',label:item=>item.parsed.y===null?'':item.dataset.label===pickLabel?`${pickLabel}: ${fmt(Math.round(item.parsed.y))} ${model.sortKey==='pickToSortBe'?'Sort UOM':'ชิ้น'}`:item.dataset.label==='Target'?`Target: ${fmt(Math.round(item.parsed.y))} หยิบ/ชม.`:`Productivity: ${fmt(Math.round(item.parsed.y))} หยิบ/ชม.`,afterBody:itemsAt=>{if(!itemsAt.length)return [];const item=items[itemsAt[0].dataIndex],status=zoneMtdStatus(item.average,model.target);return [`สถานะ: ${status==='passed'?'ผ่าน Target':'ไม่ผ่าน Target'}`];}}}},scales:{x:{grid:{display:false},ticks:{font:{family:"Prompt",size:9},maxRotation:0,minRotation:0,autoSkip:false}},y:{beginAtZero:true,title:{display:true,text:pickLabel,font:{family:"Prompt",size:10,weight:'600'}},ticks:{precision:0,callback:v=>fmt(Math.round(v)),font:{family:"Prompt",size:10}}},y1:{beginAtZero:true,position:'right',grid:{drawOnChartArea:false},title:{display:true,text:'Productivity',font:{family:"Prompt",size:10,weight:'600'}},ticks:{precision:0,callback:v=>fmt(Math.round(v)),font:{family:"Prompt",size:10}}}}}});
  }
  function zoneWeeklyHtml(model){
    if(!model?.weekly?.some(item=>item.rows))return '';
    return `<section class="v3-zone-weekly"><div class="v3-zone-weekly-head"><div><span class="v3-zone-weekly-kicker">WEEK TO WEEK</span><h3>แนวโน้มรายสัปดาห์ของ Zone</h3><p>สัปดาห์จันทร์–อาทิตย์ · ย้อนหลัง ${fmt(model.weekly.length)} สัปดาห์ · สัปดาห์ล่าสุดถึง ${esc(dmy(model.anchor))}</p></div><span class="v3-zone-weekly-date">${fmt(model.weekly.filter(item=>item.rows).length)} สัปดาห์มีข้อมูล</span></div><div class="v3-zone-weekly-chart"><canvas id="v3ZoneWeeklyChart" aria-label="กราฟรายสัปดาห์ของ Zone"></canvas></div><p class="v3-zone-weekly-note">แท่ง = ${model.sortKey==='pickToSortBe'?'Total Sort UOM':'Total Pick'} รายสัปดาห์ · เส้น = Productivity เฉลี่ยรายสัปดาห์ · จุดและตัวเลขสีเขียว = ผ่าน Target, สีแดง = ไม่ผ่าน</p></section>`;
  }
  function zoneMonthShortLabel(month){if(!month)return '—';const d=new Date(`${month}-01T00:00:00Z`);return Number.isNaN(d.getTime())?'—':d.toLocaleDateString('th-TH',{month:'short',year:'2-digit',timeZone:'UTC'});}
  function drawZoneMonthlyFallback(model){
    const canvas=$('v3ZoneMonthlyChart');if(!canvas||!model||!model.monthly?.some(item=>item.rows))return;
    const wrap=canvas.parentElement,items=model.monthly.filter(item=>item.rows||item.month===model.month),width=1000,height=285,left=56,right=44,top=25,bottom=34,plotWidth=width-left-right,plotHeight=height-top-bottom,n=items.length||1;
    const maxPick=Math.max(1,...items.map(item=>item.total))*1.12,maxProd=Math.max(model.target,...items.map(item=>item.average||0))*1.15;
    const x=i=>left+(i+.5)*plotWidth/n,yp=v=>top+plotHeight-(v/maxPick)*plotHeight,yv=v=>top+plotHeight-(v/maxProd)*plotHeight;
    const grid=[0,.25,.5,.75,1].map(r=>{const y=top+plotHeight-r*plotHeight;return `<line x1="${left}" x2="${width-right}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}"/><text x="${left-8}" y="${(y+4).toFixed(1)}" text-anchor="end">${fmt(maxPick*r)}</text>`;}).join('');
    const barWidth=Math.max(8,Math.min(42,plotWidth/n*.58));
    const bars=items.map((item,i)=>{const y=yp(item.total),h=Math.max(0,top+plotHeight-y);return `<rect x="${(x(i)-barWidth/2).toFixed(1)}" y="${y.toFixed(1)}" width="${barWidth.toFixed(1)}" height="${h.toFixed(1)}" rx="4"/>`;}).join('');
    const valid=items.map((item,i)=>item.average===null?null:{point:`${x(i).toFixed(1)},${yv(item.average).toFixed(1)}`,status:zoneMtdStatus(item.average,model.target)}).filter(Boolean);
    const path=valid.length>1?`<polyline points="${valid.map(item=>item.point).join(' ')}"/>`:'';
    const points=valid.map(item=>{const [cx,cy]=item.point.split(',');return `<circle class="${item.status}" cx="${cx}" cy="${cy}" r="4"/>`;}).join('');
    const targetY=yv(model.target),labels=items.map((item,i)=>`<text x="${x(i).toFixed(1)}" y="${height-10}" text-anchor="middle">${zoneMonthShortLabel(item.month)}</text>`).join('');
    const pickLabel=model.sortKey==='pickToSortBe'?'Total Sort UOM':'Total Pick';
    wrap.innerHTML=`<div class="v3-zone-monthly-fallback" role="img" aria-label="กราฟเดือนต่อเดือนของ Zone"><svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none"><g class="v3-mtd-grid">${grid}</g><line class="v3-mtd-target" x1="${left}" x2="${width-right}" y1="${targetY.toFixed(1)}" y2="${targetY.toFixed(1)}"/><g class="v3-mtd-bars">${bars}</g><g class="v3-mtd-productivity">${path}${points}</g><g class="v3-mtd-labels">${labels}</g></svg><div class="v3-mtd-axis-note"><span><i class="pick"></i>${pickLabel}</span><span><i class="prod"></i>Productivity</span><span><i class="target"></i>Target ${fmt(model.target)}</span></div></div>`;
  }
  function drawZoneMonthlyChart(model){
    const canvas=$('v3ZoneMonthlyChart');if(!canvas||!model||!model.monthly?.some(item=>item.rows))return;
    if(typeof Chart==='undefined'){drawZoneMonthlyFallback(model);return;}
    destroyZoneMonthlyChart();
    const items=model.monthly,pickLabel=model.sortKey==='pickToSortBe'?'Total Sort UOM':'Total Pick';
    zoneMonthlyChart=new Chart(canvas,{type:'bar',data:{labels:items.map(item=>zoneMonthShortLabel(item.month)),datasets:[
      {type:'bar',label:pickLabel,data:items.map(item=>Math.round(item.total||0)),yAxisID:'y',backgroundColor:'rgba(99,102,241,.58)',borderColor:'#6366f1',borderWidth:1,borderRadius:5,maxBarThickness:42,datalabels:{display:ctx=>Number(ctx.dataset.data[ctx.dataIndex]||0)>0,anchor:'center',align:'center',clamp:true,clip:true,color:'#1e1b4b',textStrokeColor:'rgba(255,255,255,.82)',textStrokeWidth:2,font:{family:'Prompt',size:8,weight:'700'},formatter:v=>fmt(Math.round(v))}},
      {type:'line',label:'Productivity',data:items.map(item=>item.average===null?null:Math.round(item.average)),yAxisID:'y1',borderColor:'#f43f5e',backgroundColor:'#f43f5e',borderWidth:3,tension:.28,spanGaps:true,pointRadius:4,pointHoverRadius:6,pointBackgroundColor:ctx=>zoneMtdStatus(ctx.raw,model.target)==='passed'?'#10b981':zoneMtdStatus(ctx.raw,model.target)==='below'?'#f43f5e':'#cbd5e1',pointBorderColor:ctx=>zoneMtdStatus(ctx.raw,model.target)==='passed'?'#047857':zoneMtdStatus(ctx.raw,model.target)==='below'?'#be123c':'#94a3b8',pointBorderWidth:2,datalabels:{display:ctx=>Number.isFinite(Number(ctx.dataset.data[ctx.dataIndex]))?'auto':false,anchor:'center',align:ctx=>ctx.dataIndex%2===0?'top':'bottom',offset:4,clamp:true,clip:false,color:ctx=>zoneMtdStatus(ctx.dataset.data[ctx.dataIndex],model.target)==='passed'?'#047857':'#be123c',backgroundColor:'rgba(255,255,255,.94)',borderColor:ctx=>zoneMtdStatus(ctx.dataset.data[ctx.dataIndex],model.target)==='passed'?'rgba(16,185,129,.5)':'rgba(244,63,94,.38)',borderWidth:1,borderRadius:4,padding:{top:1,right:3,bottom:1,left:3},font:{family:'Prompt',size:8,weight:'800'},formatter:v=>fmt(Math.round(v))}},
      {type:'line',label:'Target',data:items.map(()=>Math.round(model.target)),yAxisID:'y1',borderColor:'#10b981',borderDash:[7,5],borderWidth:2,pointRadius:0,pointHoverRadius:0,datalabels:{display:false}}
    ]},options:{responsive:true,maintainAspectRatio:false,animation:{duration:180},layout:{padding:{top:12,right:10,bottom:2,left:4}},interaction:{mode:'index',intersect:false},plugins:{legend:{position:'top',align:'start',labels:{usePointStyle:true,boxWidth:8,padding:14,font:{family:"Prompt",size:11,weight:'600'}}},datalabels:{clamp:true},tooltip:{backgroundColor:'rgba(15,23,42,.94)',padding:10,cornerRadius:9,callbacks:{title:itemsAt=>itemsAt.length?zoneMonthLabel(items[itemsAt[0].dataIndex].month):'',label:item=>item.parsed.y===null?'':item.dataset.label===pickLabel?`${pickLabel}: ${fmt(Math.round(item.parsed.y))} ${model.sortKey==='pickToSortBe'?'Sort UOM':'ชิ้น'}`:item.dataset.label==='Target'?`Target: ${fmt(Math.round(item.parsed.y))} หยิบ/ชม.`:`Productivity: ${fmt(Math.round(item.parsed.y))} หยิบ/ชม.`,afterBody:itemsAt=>{if(!itemsAt.length)return [];const item=items[itemsAt[0].dataIndex],status=zoneMtdStatus(item.average,model.target);return [`สถานะ: ${status==='passed'?'ผ่าน Target':'ไม่ผ่าน Target'}`];}}}},scales:{x:{grid:{display:false},ticks:{font:{family:"Prompt",size:10},maxRotation:0,minRotation:0,autoSkip:false}},y:{beginAtZero:true,title:{display:true,text:pickLabel,font:{family:"Prompt",size:10,weight:'600'}},ticks:{precision:0,callback:v=>fmt(Math.round(v)),font:{family:"Prompt",size:10}}},y1:{beginAtZero:true,position:'right',grid:{drawOnChartArea:false},title:{display:true,text:'Productivity',font:{family:"Prompt",size:10,weight:'600'}},ticks:{precision:0,callback:v=>fmt(Math.round(v)),font:{family:"Prompt",size:10}}}}}});
  }
  function zoneMonthlyHtml(model){
    if(!model?.monthly?.some(item=>item.rows))return '';
    return `<section class="v3-zone-monthly"><div class="v3-zone-monthly-head"><div><span class="v3-zone-monthly-kicker">MONTH TO MONTH</span><h3>แนวโน้มรายเดือนของ Zone</h3><p>ย้อนหลัง ${fmt(model.monthly.length)} เดือน · เดือนล่าสุดถึง ${esc(dmy(model.anchor))}</p></div><span class="v3-zone-monthly-date">${fmt(model.monthly.filter(item=>item.rows).length)} เดือนมีข้อมูล</span></div><div class="v3-zone-monthly-chart"><canvas id="v3ZoneMonthlyChart" aria-label="กราฟเดือนต่อเดือนของ Zone"></canvas></div><p class="v3-zone-monthly-note">แท่ง = ${model.sortKey==='pickToSortBe'?'Total Sort UOM':'Total Pick'} รายเดือน · เส้น = Productivity เฉลี่ยรายเดือน · จุดและตัวเลขสีเขียว = ผ่าน Target, สีแดง = ไม่ผ่าน</p></section>`;
  }
  function zoneMtdDailyHtml(model){
    const historyByDate=new Map((model.dailyComparisons||[]).map(item=>[item.date,item]));
    const cells=model.days.map(d=>{
      const hasPick=Number(d.total)>0,hasProd=d.average!==null&&d.average!==undefined&&Number.isFinite(Number(d.average)),prodStatus=hasProd?zoneMtdStatus(d.average,model.target):'empty';
      const entry=historyByDate.get(d.date),chips=(entry?.comparisons||[]).map(p=>{const code=p.key==='day'?'1D':p.key==='week'?'7D':'30D',change=zoneMtdPercentDelta(p.current.average,p.previous.average);return `<span class="${change.className}" title="${esc(p.context)}">${code} ${esc(change.label)}</span>`;}).join('');
      const unit=model.sortKey==='pickToSortBe'?'Sort UOM':'ชิ้น';
      return `<div class="v3-zone-mtd-day ${hasPick?'':'empty'} ${prodStatus}"><small>${Number(d.date.slice(8))}/${Number(d.date.slice(5,7))}</small><strong>${hasPick?fmt(Math.round(d.total)):'—'}</strong><span>${hasPick?unit:'ไม่มีข้อมูล'}</span><em>${hasProd?fmt(Math.round(d.average)):'—'}</em><span class="v3-zone-mtd-prod-unit">${hasProd?'Prod/ชม.':'ไม่เข้าเฉลี่ย'}</span><div class="v3-zone-mtd-history" aria-label="เปรียบเทียบ Productivity ย้อนหลัง">${chips}</div></div>`;
    }).join('');
    return `<div class="v3-zone-mtd-daily"><div class="v3-zone-mtd-daily-head"><b>ยอดรายวัน · ${model.sortKey==='pickToSortBe'?'Sort UOM':'Total Pick'} + Productivity</b><span>วางเมาส์บนกราฟดูเทียบ 1D · 7D · 30D</span></div><div class="v3-zone-mtd-daily-grid">${cells}</div></div>`;
  }
  function zoneSortTimeHtml(model){
    if(model?.sortKey!=='pickToSortBe')return '';
    const buckets={};(model.days||[]).forEach(day=>Object.entries(day.timeSlots||{}).forEach(([slot,value])=>{const item=buckets[slot]||(buckets[slot]={total:0,lines:0,people:0});item.total+=Number(value?.total)||0;item.lines+=Number(value?.lines)||0;item.people=Math.max(item.people,Number(value?.people)||0);}));
    const items=Object.entries(buckets).sort((a,b)=>Number(a[0].slice(0,2))-Number(b[0].slice(0,2))).filter(([,value])=>value.total||value.lines);
    if(!items.length)return '';
    const cards=items.map(([slot,value])=>`<div class="v3-zone-sort-time-card"><small>${esc(slot)}</small><strong>${fmt(Math.round(value.total))}</strong><span>Sort UOM · ${fmt(value.lines)} lines · ${fmt(value.people)} คน</span></div>`).join('');
    return `<section class="v3-zone-sort-time"><div class="v3-zone-sort-time-head"><div><span class="v3-zone-sort-time-kicker">SORT TIME PROFILE</span><h3>การกระจายยอด Sort ตามช่วงเวลา</h3><p>รวมสะสมตั้งแต่ ${esc(dmy(`${model.month}-01`))} ถึง ${esc(dmy(model.anchor))} · บันทึกจาก Sort_Data / Time_Slot</p></div><span class="v3-zone-sort-time-total">${fmt(Math.round(items.reduce((sum,[,value])=>sum+value.total,0)))} Sort UOM</span></div><div class="v3-zone-sort-time-grid">${cards}</div></section>`;
  }
  function zoneMtdDelta(current,previous){
    if(current===null||current===undefined||previous===null||previous===undefined||!Number.isFinite(Number(current))||!Number.isFinite(Number(previous)))return {className:'empty',label:'ไม่มีข้อมูลเทียบ'};
    const delta=Number(current)-Number(previous);
    if(Number(previous)===0)return {className:'empty',label:delta===0?'ทรงตัว':'ไม่มีฐานเทียบ'};
    const pct=delta/Number(previous)*100;
    if(Math.round(delta)===0)return {className:'flat',label:'ทรงตัว · 0%'};
    return {className:delta>0?'up':'down',label:`${delta>0?'↑':'↓'} ${delta>0?'+':''}${fmt(Math.round(delta))} · ${delta>0?'+':''}${fmt(Math.round(pct))}%`};
  }
  function zoneMtdPercentDelta(current,previous){
    if(current===null||current===undefined||previous===null||previous===undefined||!Number.isFinite(Number(current))||!Number.isFinite(Number(previous))||Number(previous)===0)return {className:'empty',label:'—'};
    const pct=(Number(current)-Number(previous))/Number(previous)*100;
    if(Math.round(pct)===0)return {className:'flat',label:'0%'};
    return {className:pct>0?'up':'down',label:`${pct>0?'↑':'↓'}${pct>0?'+':''}${fmt(Math.round(pct))}%`};
  }
  function zoneMtdStatus(value,target){
    if(value===null||value===undefined||!Number.isFinite(Number(value)))return 'empty';
    return Number(value)>=Number(target)?'passed':'below';
  }
  function median(values){const list=values.filter(v=>Number.isFinite(Number(v))).map(Number).sort((a,b)=>a-b);if(!list.length)return null;const middle=Math.floor(list.length/2);return list.length%2?list[middle]:(list[middle-1]+list[middle])/2;}
  function percentile(values,ratio){const list=values.filter(v=>Number.isFinite(Number(v))).map(Number).sort((a,b)=>a-b);if(!list.length)return null;const index=(list.length-1)*ratio,low=Math.floor(index),high=Math.ceil(index);return list[low]+(list[high]-list[low])*(index-low);}
  function zonePeopleWindow(list,target){
    const byId=new Map();
    list.forEach(r=>{const id=M.userId(r);if(!id||!M.isValidZoneRow(r))return;let p=byId.get(id);if(!p){p={id,rows:[]};byId.set(id,p);}p.rows.push(r);});
    const values=[...byId.values()].map(p=>aggregateForMode(p.rows).average).filter(v=>Number.isFinite(v));
    const stats=aggregateForMode(list);
    return {stats,people:values.length,pass:values.filter(v=>v>=target).length,below:values.filter(v=>v<target).length,values};
  }
  function zoneControlTower(host,shown,baseRows){
    if(!host)return;
    const dated=baseRows.filter(r=>M.date(r[2]));
    const anchor=dated.map(r=>M.date(r[2])).sort().pop()||'';
    if(!anchor||!shown.length){host.innerHTML='';return;}
    const currentStart=addDays(anchor,-6),previousStart=addDays(anchor,-13),previousEnd=addDays(anchor,-7);
    const items=shown.map(z=>{
      const rowsForZone=baseRows.filter(r=>(zone(r)?.key||'unknown')===z.key);
      const current=zonePeopleWindow(rangeRows(rowsForZone,currentStart,anchor),zoneTargetOf(z));
      const previous=zonePeopleWindow(rangeRows(rowsForZone,previousStart,previousEnd),zoneTargetOf(z));
      const delta=current.stats.average===null||previous.stats.average===null?null:current.stats.average-previous.stats.average;
      return {zone:z,target:zoneTargetOf(z),current,previous,delta};
    }).filter(x=>x.current.stats.rows||x.previous.stats.rows).sort((a,b)=>(b.current.below-a.current.below)||(b.current.stats.rows-a.current.stats.rows)||a.zone.label.localeCompare(b.zone.label));
    const trend=(delta)=>delta===null?'<span class="v3-control-trend empty">ยังเทียบไม่ได้</span>':`<span class="v3-control-trend ${delta>0?'up':delta<0?'down':'flat'}">${delta>0?'↑':delta<0?'↓':'→'} ${delta>0?'+':''}${fmt(delta,0)} Pick/ชม.</span>`;
    host.innerHTML=`<section class="v3-zone-control"><div class="v3-zone-control-head"><div><span class="v3-zone-control-kicker">ZONE CONTROL TOWER</span><h2>โซนที่ควรดูจากข้อมูลล่าสุด</h2><p>เทียบ Productivity 7 วันล่าสุดกับ 7 วันก่อนหน้า · ข้อมูลถึง ${esc(dmy(anchor))} · คลิกการ์ดเพื่อเปิดรายละเอียด Zone</p></div><span class="v3-zone-control-date">${fmt(items.length)} โซน</span></div><div class="v3-zone-control-grid">${items.map(item=>{const z=item.zone,status=z.key==='unknown'?'unknown':item.current.stats.average===null?'nodata':item.current.stats.average>=item.target?'good':'warn',passText=z.key==='unknown'?'ใช้ตรวจข้อมูล ไม่ใช้ตัดสิน':item.current.people?`${fmt(item.current.pass)} / ${fmt(item.current.people)} คนผ่าน`:'ยังไม่มีคน';return `<button type="button" class="v3-zone-control-card ${status}" data-zone-control="${esc(z.key)}"><div class="v3-zone-control-card-head"><strong>${esc(z.label)}</strong><span>${status==='good'?'ถึงเป้า':status==='warn'?'ต่ำกว่าเป้า':status==='unknown'?'ต้องตรวจข้อมูล':'ไม่มีข้อมูล'}</span></div><div class="v3-zone-control-main"><b>${fmt(item.current.stats.average,0)}</b><small>Pick/ชม. · เป้า ${fmt(item.target)}</small></div><div class="v3-zone-control-meta"><span>${passText}</span><span>Total Pick ${fmt(item.current.stats.total)}</span></div>${trend(item.delta)}</button>`;}).join('')}</div></section>`;
    host.querySelectorAll('[data-zone-control]').forEach(btn=>btn.onclick=()=>{const target=[...($('v3ZoneMap')?.querySelectorAll('[data-zone-key]')||[])].find(tile=>tile.dataset.zoneKey===btn.dataset.zoneControl);if(target)target.click();});
  }
  function zoneDistribution(host,data,shown){
    if(!host)return;
    const buckets=new Map();
    data.forEach(r=>{const id=M.userId(r),value=M.number(r[31]);if(!id||value<=0)return;const key=zone(r)?.key||'unknown';let p=buckets.get(key);if(!p){p=new Map();buckets.set(key,p);}let person=p.get(id);if(!person){person={sum:0,count:0};p.set(id,person);}person.sum+=value;person.count+=1;});
    const items=shown.filter(z=>z.key!=='unknown').map(z=>{const values=[...(buckets.get(z.key)?.values()||[])].filter(p=>p.count).map(p=>p.sum/p.count);if(!values.length)return null;const target=zoneTargetOf(z);return {zone:z,target,values,min:Math.min(...values),p25:percentile(values,.25),median:median(values),p75:percentile(values,.75),max:Math.max(...values),pass:values.filter(v=>v>=target).length};}).filter(Boolean);
    if(!items.length){host.innerHTML='';return;}
    const scale=Math.max(1,...items.flatMap(x=>[x.max,x.target]))*1.12;
    const pos=v=>Math.max(0,Math.min(100,Number(v||0)/scale*100));
    host.innerHTML=`<section class="v3-zone-distribution"><div class="v3-zone-distribution-head"><div><span class="v3-zone-distribution-kicker">PRODUCTIVITY DISTRIBUTION</span><h2>การกระจาย Productivity ของแต่ละ Zone</h2><p>กล่อง = ช่วง P25–P75 · จุดกลาง = Median · เส้นตั้ง = Target · ใช้ดูความต่างระหว่างคน ไม่ดูแค่ค่าเฉลี่ย</p></div><span class="v3-zone-distribution-legend"><i class="box"></i>P25–P75 <i class="median"></i>Median <i class="target"></i>Target</span></div><div class="v3-zone-distribution-list">${items.map(x=>`<article class="v3-zone-distribution-row"><div class="v3-zone-distribution-row-head"><strong>${esc(x.zone.label)}</strong><span>${fmt(x.pass)} / ${fmt(x.values.length)} คนผ่าน · Median ${fmt(x.median,0)}</span></div><div class="v3-distribution-track" title="${esc(x.zone.label)} · ต่ำสุด ${fmt(x.min,0)} · P25 ${fmt(x.p25,0)} · Median ${fmt(x.median,0)} · P75 ${fmt(x.p75,0)} · สูงสุด ${fmt(x.max,0)}"><i class="v3-distribution-whisker" style="left:${pos(x.min)}%;width:${Math.max(1,pos(x.max)-pos(x.min))}%"></i><i class="v3-distribution-box" style="left:${pos(x.p25)}%;width:${Math.max(1,pos(x.p75)-pos(x.p25))}%"></i><i class="v3-distribution-median" style="left:${pos(x.median)}%"></i><i class="v3-distribution-target" style="left:${pos(x.target)}%"></i></div><div class="v3-distribution-scale"><span>ต่ำสุด ${fmt(x.min,0)}</span><span>P25 ${fmt(x.p25,0)}</span><b>Median ${fmt(x.median,0)}</b><span>P75 ${fmt(x.p75,0)}</span><span>สูงสุด ${fmt(x.max,0)}</span></div></article>`).join('')}</div></section>`;
  }
  function ownerTypeKey(row){
    const mapped=zone(row),position=String(row?.[33]||'').toUpperCase().trim();
    // Punthai's BE work belongs to Full Rack; keep BE separate for other Owners.
    if(mapped?.key==='pickToSortBe')return M.ownerKey(row?.[35])==='Punthai'?'fullRack':'pickToSort';
    if(mapped?.group&&mapped.group!=='pickToSort')return mapped.group;
    if(/(?:^|[^A-Z0-9])HB(?:-HA)?(?:$|[^A-Z0-9])/.test(position))return 'mezzanine';
    return '';
  }
  function ownerTypeSummary(){
    const host=$('v3OwnerTypeSummary');if(!host)return;
    const filters={...(V3Data.filters||{}),owner:'ALL'},start=$('startDate')?.value||'',end=$('endDate')?.value||'';
    const types=[
      {key:'fullRack',label:'Full Rack',unit:'Pick/ชม.',system:'PTT'},
      {key:'halfRack',label:'Half Rack',unit:'Pick/ชม.',system:'PTT'},
      {key:'ea',label:'Micro Rack (EA)',unit:'Pick/ชม.',system:'PTT'},
      {key:'mezzanine',label:'Mezzanine',unit:'Pick/ชม.',system:'PTT'},
      {key:'pickToSort',label:'Pick to Sort (BE)',unit:'Sort UOM/ชม.',system:'BPS'}
    ];
    const owners=new Map(['Mart','Punthai','GFA'].map(key=>[key,{key,cells:new Map()}]));
    const ownerBucket=key=>{let owner=owners.get(key);if(!owner){owner={key,cells:new Map()};owners.set(key,owner);}return owner;};
    const addStats=(ownerKey,typeKey,stats,people,zoneLabel,unit,system)=>{
      const count=Number(stats.count)||0,average=Number(stats.average);
      if(!count||!Number.isFinite(average))return;
      const rawSum=Number(stats.sum),sum=stats.sum!==null&&stats.sum!==undefined&&Number.isFinite(rawSum)?rawSum:average*count,owner=ownerBucket(ownerKey),cell=owner.cells.get(typeKey)||{sum:0,count:0,people:new Set(),zones:new Map(),systems:new Set()};
      cell.sum+=sum;cell.count+=count;(people||[]).filter(Boolean).forEach(person=>cell.people.add(String(person)));
      cell.systems.add(system);
      const zoneStats=cell.zones.get(zoneLabel)||{sum:0,count:0,unit};zoneStats.sum+=sum;zoneStats.count+=count;zoneStats.unit=unit||zoneStats.unit;cell.zones.set(zoneLabel,zoneStats);owner.cells.set(typeKey,cell);
    };
    const pickBuckets=new Map();
    rows.forEach(row=>{
      const date=M.date(row[2]),typeKey=ownerTypeKey(row);
      if(!date||(start&&date<start)||(end&&date>end)||!typeKey||!M.matches(row,filters)||zone(row)?.key==='pickToSortBe'||!M.isValidZoneRow(row)||M.number(row[31])<=0)return;
      const matchedZone=zone(row),zoneLabel=matchedZone?.label||String(row[33]||'ไม่ระบุ Zone').trim(),key=`${M.ownerKey(row[35])}|${typeKey}|${zoneLabel}`,bucket=pickBuckets.get(key)||[];bucket.push(row);pickBuckets.set(key,bucket);
    });
    pickBuckets.forEach((list,key)=>{
      const [ownerKey,typeKey,zoneLabel]=key.split('|'),stats=aggregateForMode(list),system=M.system(list[0]),unit=system==='BPS'?'Sort UOM/ชม.':'Pick/ชม.';
      addStats(ownerKey,typeKey,stats,list.map(M.userId),zoneLabel,unit,system);
    });
    const selectedSystem=String(filters.system||'ALL').trim().toUpperCase(),selectedShift=M.normalizeShift(filters.shift||'ALL');
    if(selectedSystem==='ALL'||selectedSystem==='BPS'){
      const beDates=new Set([...Object.keys(sortPeopleByDate),...historyByDate.keys()]);
      if(sortDashboard?.date)beDates.add(sortDashboard.date);
      let beTotal=0,beHours=0,beDateCount=0;const bePeople=new Set();
      [...beDates].sort().forEach(date=>{
        if(!date||date<'2026-06-08'||(start&&date<start)||(end&&date>end))return;
        const group=sortPeopleByDate[date],allPeople=group?.people||[],saved=historyByDate.get(date);
        const selectedPeople=allPeople.filter(person=>selectedShift==='ALL'||M.normalizeShift(person.shift)===selectedShift);
        let total=0,hours=0;
        // Match the zone map's overall rate by combining quantity and hours across days.
        if(selectedShift==='ALL'&&Number(saved?.totalPick)>0&&Number(saved?.productivity)>0){total=Number(saved.totalPick);hours=total/Number(saved.productivity);}
        else if(selectedShift==='ALL'&&sortDashboard?.date===date&&Number(sortDashboard.total)>0&&Number(sortDashboard.productivity)>0){total=Number(sortDashboard.total);hours=total/Number(sortDashboard.productivity);}
        else{
          const validPeople=selectedPeople.filter(person=>person.valid&&Number(person.productivity)>0&&Number(person.productivity)<1000);
          total=validPeople.reduce((sum,person)=>sum+(Number(person.total)||0),0);hours=validPeople.reduce((sum,person)=>sum+(Number(person.hours)||0),0);
          validPeople.map(person=>String(person.userId||'').trim()).filter(Boolean).forEach(person=>bePeople.add(person));
        }
        if(!(total>0)||!(hours>0))return;
        beTotal+=total;beHours+=hours;beDateCount++;
        selectedPeople.filter(person=>person.valid).map(person=>String(person.userId||'').trim()).filter(Boolean).forEach(person=>bePeople.add(person));
      });
      const beProductivity=beHours>0?beTotal/beHours:null;
      if(beProductivity>0&&beDateCount){
        // BE is Punthai Full Rack by business rule, so keep the whole-zone rate together there.
        addStats('Punthai','fullRack',{sum:beProductivity*beDateCount,count:beDateCount,average:beProductivity},[...bePeople],'BE','Sort UOM/ชม.','BPS');
      }
    }
    const hasUnknown=owners.get('UNKNOWN')?.cells.size>0;
    const ownerOrder=['Mart','Punthai','GFA','UNKNOWN'];
    const shownOwners=[...owners.values()].filter(owner=>ownerOrder.includes(owner.key)&&(['Mart','Punthai','GFA'].includes(owner.key)||owner.cells.size>0)).sort((a,b)=>ownerOrder.indexOf(a.key)-ownerOrder.indexOf(b.key));
    const displayCell=(owner,type)=>{
      const cell=owner.cells.get(type.key);if(!cell||!cell.count)return '<span class="v3-owner-type-na">—</span>';
      if(selectedSystem!=='ALL'&&!cell.systems.has(selectedSystem))return '<span class="v3-owner-type-na">—</span>';
      const countLabel=type.system==='BPS'?`${fmt(cell.count)} คน-กะ/วัน · ${fmt(cell.people.size)} คน`:`${fmt(cell.count)} ค่าที่นำมาเฉลี่ย · ${fmt(cell.people.size)} คน`;
      const zones=[...cell.zones.entries()].sort((a,b)=>a[0].localeCompare(b[0],'en',{numeric:true})).map(([label,stats])=>`<span class="v3-owner-type-zone"><b>${esc(label)}</b><span>${fmt(stats.sum/stats.count,0)} ${esc(stats.unit||type.unit)}</span></span>`).join('');
      return `<strong>${fmt(cell.sum/cell.count,0)}</strong><small>${countLabel}</small>${zones?`<div class="v3-owner-type-zones" aria-label="Zone และ Productivity">${zones}</div>`:''}`;
    };
    const period=start&&end?`${dmy(start)}–${dmy(end)}`:start?`ตั้งแต่ ${dmy(start)}`:end?`ถึง ${dmy(end)}`:'ทุกวันที่มีข้อมูล';
    host.innerHTML=`<section class="v3-owner-type-card"><div class="v3-owner-type-head"><div><span class="v3-owner-type-kicker">OWNER × PICK TYPE</span><h2>Productivity แยกตาม Owner และ Type Pick</h2><p>ใช้ช่วงวัน ระบบ กะ และโหมดคำนวณที่เลือก · Type อิงกลุ่ม KPI และแสดง Productivity แยกตาม Zone</p></div><span class="v3-owner-type-period">${esc(period)}</span></div><div class="v3-owner-type-scroll"><table class="v3-owner-type-table"><thead><tr><th>Owner</th>${types.map(type=>`<th>${esc(type.label)}<small>${esc(type.unit)} · Zone / Productivity</small></th>`).join('')}</tr></thead><tbody>${shownOwners.map(owner=>`<tr><th scope="row">${esc(M.ownerLabel(owner.key))}</th>${types.map(type=>`<td>${displayCell(owner,type)}</td>`).join('')}</tr>`).join('')}</tbody></table></div><p class="v3-owner-type-note">ตัวเลขใหญ่ = ค่าเฉลี่ยรวมของ Type · รายการย่อย = ค่าเฉลี่ย Productivity ของแต่ละ Zone · Zone BE แสดงใต้ Punthai → Full Rack และใช้ค่าเดียวกับแผนผังโซนเมื่อมีสรุป · เมื่อไม่มีสรุปจะคำนวณจาก Sort_Data ด้วย Sort UOM ÷ Active Hours ของพนักงานที่ผ่านเกณฑ์ (>3 ชม. และ Productivity 0–1,000)${selectedSystem==='PTT'?' · BE อยู่นอกระบบที่เลือก':selectedSystem==='BPS'?' · Pick types อยู่นอกระบบที่เลือก':''}${hasUnknown?' · รวมรายการที่ไม่พบ Owner ในแถว “ไม่ระบุ Owner”':''}</p></section>`;
  }
  function zonePage(){
    if(!$('v3ZoneMap')||!$('v3ZoneTable'))return;
    ownerTypeSummary();
    const data=visible(),buckets=new Map(zones.map(z=>[z.key,[]])),unknown=[];
    data.forEach(r=>{const z=zone(r);(z?buckets.get(z.key):unknown).push(r);});
    const groups=zones.map(z=>({...z,stats:zoneAggregate(z.key,buckets.get(z.key))}));
    if(unknown.length)groups.push({key:'unknown',label:'ข้อมูล Zone ไม่ครบ',group:'',stats:aggregateForMode(unknown)});
    const ownerFilter=String(V3Data.filters.owner||'ALL');
    // GFA owns Zone AG even when the selected date has no AG rows yet; keep the zone visible so the map remains a stable operating view.
    const keepEmptyAg=ownerFilter==='GFA';
    const shown=groups.filter(z=>z.key==='unknown'||z.stats.rows>0||(keepEmptyAg&&z.key==='fullRackAg'));
    const realGroups=shown.filter(z=>z.key!=='unknown').sort((a,b)=>b.stats.total-a.stats.total);
    const unknownGroup=shown.find(z=>z.key==='unknown');
    const zoneTarget=z=>z.key==='unknown'?(Number(window.getEffectiveTarget?window.getEffectiveTarget("overall"):TARGETS.overall)||170):(Number(getZoneTarget(z.key,z.group))||170);
    const zoneStatus=z=>{
      if(z.key==='unknown')return {label:'ต้องตรวจข้อมูล',className:'unknown'};
      if(z.stats.average===null)return {label:'ไม่มีแถวเข้าเฉลี่ย',className:'nodata'};
      return z.stats.average>=zoneTarget(z)?{label:'ถึงเป้า',className:'good'}:{label:'ต่ำกว่าเป้า',className:'warn'};
    };
    const efficiency=z=>z.stats.average===null?null:z.stats.average/zoneTarget(z)*100;
    const gap=z=>z.stats.average===null?null:z.stats.average-zoneTarget(z);
    const zoneTile=z=>{
      const t=zoneTarget(z),status=zoneStatus(z),eff=efficiency(z),g=gap(z),isUnknown=z.key==='unknown';
      const meter=eff===null?0:Math.max(0,Math.min(100,eff));
      return `<button class="tile v3-zone v3-zone-${status.className}" data-zone-key="${esc(z.key)}" type="button">
        <div class="v3-zone-head"><strong>${esc(z.label)}</strong><span class="v3-zone-status">${esc(status.label)}</span></div>
        <small>${esc(isUnknown?'ข้อมูล Position ว่างหรือไม่ตรงกับกฎ Zone':labels[z.group]||'ไม่พบประเภทงาน')}</small>
        <div class="v3-zone-productivity"><b>${fmt(z.stats.average,0)}</b><span>Pick/ชม.</span></div>
        <div class="v3-zone-target"><span>เป้า ${fmt(t)}</span><b>${eff===null?'—':fmt(eff,1)+'%'}</b></div>
        <div class="v3-zone-meter"><i style="width:${meter}%"></i><em></em></div>
        <div class="v3-zone-foot"><span>${z.key==='pickToSortBe'?'Total Sort UOM':'Total Pick'} ${fmt(z.stats.total)}</span><span>${fmt(z.stats.people)} คน</span></div>
        <small>${isUnknown?'ยอดนี้ใช้ตรวจคุณภาพข้อมูล ไม่ใช่ Zone จริง':`Gap ${g===null?'—':(g>=0?'+':'')+fmt(g,0)} · ${fmt(z.stats.count)} แถวเข้าเฉลี่ย`}</small>
      </button>`;
    };
    $('v3ZoneMap').innerHTML=(realGroups.length?realGroups.map(zoneTile).join(''):'<div class="v3-zone-empty">ยังไม่มีข้อมูล Zone จริงในช่วงที่เลือก</div>')+(unknownGroup?zoneTile(unknownGroup):'');
    $('v3ZoneMap').querySelectorAll('button[data-zone-key]').forEach(btn=>btn.onclick=()=>{
      const selected=shown.find(z=>z.key===btn.dataset.zoneKey);if(!selected)return;
      const detail=selected.key==='pickToSortBe'?sortDataZoneDetailRows():data.filter(r=>(zone(r)?.key||'unknown')===selected.key);
      let panel=$('v3ZoneDetail');if(!panel){panel=document.createElement('div');panel.id='v3ZoneDetail';$('v3ZoneTable').after(panel);}
      destroyZoneCharts();
      const mtd=zoneMtdModel(selected.key,zoneTarget(selected));
      const mtdTotalLabel=selected.key==='pickToSortBe'?'Total Sort UOM MTD':'Total Pick MTD',mtdTotalUnit=selected.key==='pickToSortBe'?'Sort UOM':'ชิ้น';
      const mtdBlock=mtd&&!mtd.summary.rows&&!mtd.summary.total?`<section class="v3-zone-mtd"><div class="v3-zone-mtd-empty">ยังไม่มีข้อมูลสะสมของ Zone นี้ในเดือน ${esc(zoneMonthLabel(mtd.month))}</div></section>`:mtd?`<section class="v3-zone-mtd"><div class="v3-zone-mtd-head"><div><span class="v3-zone-mtd-kicker">MONTH TO DATE</span><h3>ยอดสะสม ${esc(zoneMonthLabel(mtd.month))}</h3><p>ตั้งแต่ ${esc(dmy(`${mtd.month}-01`))} ถึง ${esc(dmy(mtd.anchor))} · กรองตามระบบและกะด้านบน</p></div><span class="v3-zone-mtd-date">${fmt(mtd.daysWithData)} วันมีข้อมูล</span></div><div class="v3-zone-mtd-summary"><div><small>${mtdTotalLabel}</small><strong>${fmt(mtd.summary.total)}</strong><span>${mtdTotalUnit}</span></div><div><small>Productivity เฉลี่ย MTD</small><strong>${fmt(mtd.summary.average,0)}</strong><span>หยิบ/ชม. · เป้า ${fmt(mtd.target)}</span></div><div><small>พนักงานใน Zone</small><strong>${fmt(mtd.summary.people)}</strong><span>${fmt(mtd.summary.count)} คนเข้าเฉลี่ย</span></div></div><div class="v3-zone-mtd-chart"><canvas id="v3ZoneMtdChart" aria-label="กราฟ Month to date ของ Zone"></canvas></div>${zoneMtdDailyHtml(mtd)}${zoneSortTimeHtml(mtd)}<p class="v3-zone-mtd-note">แท่ง = ${mtdTotalUnit} รายวัน · เส้นแดง = Productivity · จุดและตัวเลขสีเขียว = ผ่าน Target, สีแดง = ไม่ผ่าน · เส้นเขียว = Target · วางเมาส์บนวันเพื่อดูค่าเทียบ 1D, 7D และ 30D</p></section>${zoneWeeklyHtml(mtd)}${zoneMonthlyHtml(mtd)}`:'<section class="v3-zone-mtd"><div class="v3-zone-mtd-empty">ยังไม่มีวันที่ในข้อมูลผลงานสำหรับคำนวณ MTD</div></section>';
      const detailTitle=selected.key==='pickToSortBe'?'รายชื่อคน Sort ใน Zone BE':'รายการของ '+(selected.key==='unknown'?'ข้อมูล Zone ไม่ครบ':'Zone '+selected.label);
      const detailColumns=selected.key==='pickToSortBe'?recordColumns.map(column=>column.title==='Total Pick'?{...column,title:'Total Sort UOM'}:column):recordColumns;
      const detailNote=selected.key==='pickToSortBe'?'<p class="note v3-notice">รายชื่อและยอดรายคนจาก Sort_Data · กรองตามช่วงวันและกะที่เลือก</p>':'';
      panel.innerHTML=`<h2>${esc(detailTitle)}</h2>`+stats(detail,selected.key)+mtdBlock+detailNote+'<div id="v3ZoneDetailRows"></div>';
      table($('v3ZoneDetailRows'),'zone-detail',detail,detailColumns,{valid:r=>M.number(r[31])>0});
      drawZoneMtdChart(mtd);
      drawZoneWeeklyChart(mtd);
      drawZoneMonthlyChart(mtd);
      panel.scrollIntoView({behavior:'smooth',block:'start'});
    });
    destroyZoneCharts();
    $('v3ZoneDetail')?.remove();
    table($('v3ZoneTable'),'zones',shown,[
      {title:'Zone',value:z=>z.label,html:z=>`<b>${esc(z.label)}</b><span class="sub">${esc(z.key==='unknown'?'ไม่ใช่ Zone จริง':labels[z.group]||'ไม่พบประเภทงาน')}</span>`},
      {title:'สถานะ',value:z=>zoneStatus(z).label,html:z=>`<span class="v3-pill ${zoneStatus(z).className==='good'?'good':'warn'}">${esc(zoneStatus(z).label)}</span>`},
      {title:'Total Pick / Sort UOM',value:z=>z.stats.total,num:true,html:z=>fmt(z.stats.total)},
      {title:'Productivity',value:z=>z.stats.average===null?'':z.stats.average,num:true,html:z=>fmt(z.stats.average,0)},
      {title:'Target',value:z=>zoneTarget(z),num:true,html:z=>fmt(zoneTarget(z),1)},
      {title:'Gap',value:z=>gap(z)===null?'':gap(z),num:true,html:z=>gap(z)===null?'—':`<span class="${gap(z)>=0?'staff-up':'staff-down'}">${gap(z)>=0?'+':''}${fmt(gap(z),0)}</span>`},
      {title:'% Efficiency',value:z=>efficiency(z)===null?'':efficiency(z),num:true,html:z=>efficiency(z)===null?'—':fmt(efficiency(z),1)+'%'},
      {title:'แถวเข้าเฉลี่ย',value:z=>z.stats.count,num:true},
      {title:'ไม่เข้าเฉลี่ย',value:z=>z.stats.excluded,num:true},
      {title:'พนักงาน',value:z=>z.stats.people,num:true}
    ]);
  }
  /* ══════════ หน้าไม่ถึงเป้า (แยกตามโซน) ══════════
     ลอกองค์ประกอบจาก V2 app.js renderBelowTargetPage()/drawBelowTargetChart()
       การ์ดสรุป 5 ใบ (.zone-summary/.zone-stat) → กราฟแท่งซ้อนต่อโซน → โน้ตเกณฑ์ → ตารางโซน → ตารางรายคน
     กฎที่ใช้เป็นของ V1 ทั้งหมด
       ค่าเฉลี่ยรายคน = ผลรวมคอลัมน์ AF เฉพาะค่า > 0 ÷ จำนวนแถวนั้น (v1-engine.js:1752)
       ไม่ถึงเป้า = ค่าเฉลี่ย < Target ของโซน  (เท่ากับเป้านับว่าผ่าน v1-engine.js:2111)
       คนหนึ่งคนนับครั้งเดียว โดยยึดโซนหลัก = โซนที่มีแถวเข้าเฉลี่ยมากที่สุด เหมือน V2 ที่เทียบรายคนกับโซนหลัก */
  function statCards(list){
    return `<div class="zone-summary">${list.map(([label,value,unit,detail,color])=>
      `<div class="zone-stat"><div class="zone-stat-label">${esc(label)}</div>`
      + `<div class="zone-stat-value" style="color:${color||'#1e293b'}">${value}${unit?`<span> ${esc(unit)}</span>`:''}</div>`
      + `<div class="zone-stat-detail">${esc(detail||'')}</div></div>`).join('')}</div>`;
  }

  function zoneTargetOf(z){
    return z.key==='unknown'
      ? (Number(window.getEffectiveTarget?window.getEffectiveTarget("overall"):window.TARGETS&&window.TARGETS.overall)||170)
      : Number(getZoneTarget(z.key,z.group))||170;
  }

  /* จับกลุ่มรายคน แล้วหาโซนหลักของแต่ละคนจากจำนวนแถวที่เข้าเฉลี่ย */
  function buildBelowTarget(data){
    const tenureContext=employeeTenureContext();
    const people=new Map();
    data.forEach(r=>{
      const id=M.userId(r); if(!id)return;
      let p=people.get(id);
      if(!p){p={id,name:M.personName(r,roster),rows:[],sum:0,count:0,total:0,hours:0,zoneRows:new Map()};people.set(id,p);}
      p.rows.push(r);
      p.total+=M.number(r[4]);
      p.hours+=M.number(r[6]);
      const af=M.number(r[31]);
      if(af>0){
        p.sum+=af;p.count+=1;
        const z=zone(r);
        const key=z?z.key:'unknown';
        p.zoneRows.set(key,(p.zoneRows.get(key)||0)+1);
      }
    });
    const zoneByKey=new Map(zones.map(z=>[z.key,z]));
    zoneByKey.set('unknown',{key:'unknown',label:'Not Found',group:''});
    const list=[];
    people.forEach(p=>{
      if(!p.count)return;                                   // ไม่มีแถวเข้าเฉลี่ย ไม่ตัดสิน
      const main=[...p.zoneRows.entries()].sort((a,b)=>b[1]-a[1]||String(a[0]).localeCompare(String(b[0])))[0];
      const z=zoneByKey.get(main[0])||zoneByKey.get('unknown');
      const average=p.sum/p.count;
      const target=zoneTargetOf(z);
      list.push({...p,startDate:employeeStartDate(p.id),tenure:employeeTenure(p.id,tenureContext),zone:z,zoneRowCount:main[1],average,target,
        gap:average-target,eff:target>0?average/target*100:0,
        below:average<target,zoneCount:p.zoneRows.size});
    });
    const groups=[];
    zoneByKey.forEach(z=>{
      const all=list.filter(x=>x.zone.key===z.key);
      if(!all.length)return;
      const below=all.filter(x=>x.below);
      const rowsOfZone=all.reduce((a,x)=>a+x.count,0);
      groups.push({zone:z,target:zoneTargetOf(z),all,below,
        average:all.reduce((a,x)=>a+x.sum,0)/Math.max(1,rowsOfZone),
        total:all.reduce((a,x)=>a+x.total,0),
        avgGap:below.length?below.reduce((a,x)=>a+Math.abs(x.gap),0)/below.length:0});
    });
    // แย่สุดขึ้นก่อน เหมือน V2 (จำนวนคนตกเป้ามาก→น้อย แล้วคนทั้งหมดมาก→น้อย แล้วชื่อโซน)
    groups.sort((a,b)=>(b.below.length-a.below.length)||(b.all.length-a.all.length)||a.zone.label.localeCompare(b.zone.label));
    return {list,groups};
  }

  // เก็บอินสแตนซ์กราฟไว้เอง เพราะ host.innerHTML สร้าง canvas ใบใหม่ก่อนจะวาด
  // ทำให้ Chart.getChart('id') หาอินสแตนซ์เดิมไม่เจอ แล้วกราฟเก่าค้างสะสมทุกครั้งที่เรนเดอร์
  let belowTargetChart=null;
  function destroyBelowTargetChart(){
    if(belowTargetChart){try{belowTargetChart.destroy();}catch(e){}belowTargetChart=null;}
  }
  function closeBelowPeoplePopup(){const el=$('v3BelowPeoplePopup');if(el)el.remove();}
  function personCauseSignals(person,group){
    const values=group.all.map(x=>x.average).filter(v=>Number.isFinite(Number(v)));
    const medianProd=median(values),medianHours=median(group.all.map(x=>x.hours).filter(v=>Number(v)>0)),signals=[];
    if(person.eff<80)signals.push('ห่าง Target มากกว่า 20%');
    else if(person.below)signals.push('Productivity ต่ำกว่า Target');
    if(person.count<=1)signals.push('มีแถวเข้าเฉลี่ยน้อย');
    if(medianHours&&person.hours<medianHours*.6)signals.push('ชั่วโมงงานต่ำกว่าค่ากลาง');
    if(medianProd&&person.average<medianProd*.8)signals.push('ต่ำกว่า Median ของ Zone');
    if(person.zoneCount>1)signals.push(`ทำงาน ${fmt(person.zoneCount)} Zone`);
    if(person.tenure?.key==='new')signals.push('อยู่ในช่วงพนักงานใหม่');
    if(person.zone?.key==='unknown')signals.push('ต้องตรวจข้อมูล Zone');
    return signals.slice(0,3);
  }
  function showBelowPeoplePopup(group){
    closeBelowPeoplePopup();
    const sortPeople=(a,b)=>a.gap-b.gap||a.name.localeCompare(b.name,'th');
    const below=group.below.slice().sort(sortPeople), pass=group.all.filter(x=>!x.below).sort((a,b)=>b.average-a.average||a.name.localeCompare(b.name,'th'));
    const personRow=(x,failed)=>{const signals=personCauseSignals(x,group);return `<div class="v3-person-row ${failed?'failed':'passed'}"><div class="v3-person-rank">${failed?'!':'✓'}</div><div class="v3-person-main"><b><button type="button" class="v3-person-open" data-person-drilldown="${esc(x.id)}" title="เปิดรายละเอียดรายบุคคล">${esc(x.name)}</button> <span class="v3-person-tenure ${x.tenure.key}">${x.tenure.label}</span></b><small>${esc(x.id)} · เริ่มงาน ${dmy(x.startDate)} · ${fmt(x.count)} แถว · ${fmt(x.hours,1)} ชม.</small><div class="v3-person-causes"><span>ตัวชี้วัด</span>${signals.map(signal=>`<em>${esc(signal)}</em>`).join('')||'<em>ติดตามแนวโน้มเพิ่มเติม</em>'}</div></div><div class="v3-person-score"><strong>${fmt(x.average,0)}</strong><small>เป้า ${fmt(x.target)} · ${failed?`ขาด ${fmt(Math.abs(x.gap),0)}`:`เกิน ${fmt(Math.max(0,x.gap),0)}`}</small></div></div>`;};
    const host=document.createElement('div');host.id='v3BelowPeoplePopup';host.className='v3-popup-backdrop';host.innerHTML=`<div class="v3-people-popup" role="dialog" aria-modal="true"><button class="v3-popup-close" type="button" aria-label="ปิด">×</button><div class="v3-popup-kicker">ZONE PERFORMANCE</div><h2>${esc(group.zone.label)}</h2><p class="v3-popup-sub">${esc(labels[group.zone.group]||'ไม่พบประเภทงาน')} · Target ${fmt(group.target)} หยิบ/ชม. · ${fmt(group.all.length)} คน</p><div class="v3-popup-summary"><span class="bad"><b>${fmt(below.length)}</b> ไม่ผ่าน</span><span class="good"><b>${fmt(pass.length)}</b> ผ่าน</span></div><section class="v3-people-section fail"><h3>ไม่ผ่าน Target <em>${fmt(below.length)} คน</em></h3>${below.length?below.map(x=>personRow(x,true)).join(''):'<div class="v3-empty">ไม่มีคนไม่ผ่านใน Zone นี้</div>'}</section><section class="v3-people-section pass"><h3>ผ่าน Target <em>${fmt(pass.length)} คน</em></h3>${pass.length?pass.map(x=>personRow(x,false)).join(''):'<div class="v3-empty">ยังไม่มีคนผ่านใน Zone นี้</div>'}</section></div>`;
    document.body.appendChild(host);
    host.addEventListener('click',(e)=>{
      const drill=e.target.closest('[data-person-drilldown]');
      if(drill){
        const id=String(drill.dataset.personDrilldown||'').trim();
        if(!id)return;
        window.__v3PendingIndividual=id;
        closeBelowPeoplePopup();
        const nav=document.querySelector('.nav-item[data-tab="individual"]');
        if(nav)nav.click();
        document.dispatchEvent(new CustomEvent('v3-open-individual',{detail:{id:id}}));
        window.scrollTo({top:0,behavior:'instant'});
        return;
      }
      if(e.target===host||e.target.closest('.v3-popup-close'))closeBelowPeoplePopup();
    });
    document.addEventListener('keydown',function escPopup(e){if(e.key==='Escape'){closeBelowPeoplePopup();document.removeEventListener('keydown',escPopup);}});
  }
  function drawBelowTargetChart(groups){
    const el=$('v3BelowTargetChart');
    if(!el||typeof Chart==='undefined')return;
    destroyBelowTargetChart();
    const old=Chart.getChart(el); if(old)old.destroy();
    const list=groups.slice(0,20);
    const maxTotal=Math.max(1,...list.map(z=>z.all.length));
    belowTargetChart=new Chart(el,{
      type:'bar',
      data:{labels:list.map(z=>z.zone.label),datasets:[
        {label:'ไม่ถึงเป้า (คน)',data:list.map(z=>z.below.length),backgroundColor:'#f43f5e',borderRadius:6,stack:'s'},
        {label:'ถึงเป้า (คน)',data:list.map(z=>z.all.length-z.below.length),backgroundColor:'#10b981',borderRadius:6,stack:'s'}
      ]},
      options:{maintainAspectRatio:false,
        onClick:(event,elements)=>{if(elements&&elements.length)showBelowPeoplePopup(list[elements[0].index]);},
        onHover:(event,elements)=>{event.native.target.style.cursor=elements&&elements.length?'pointer':'default';},
        plugins:{legend:{position:'top',labels:{usePointStyle:true,boxWidth:8,padding:14,font:{size:11}}},
          datalabels:{color:'#fff',font:{size:10,weight:'700'},formatter:v=>v>0?v:''},
          tooltip:{backgroundColor:'rgba(15,23,42,.92)',padding:10,cornerRadius:8,callbacks:{afterBody:items=>{
            const z=list[items[0].dataIndex];
            return [`Target โซน: ${fmt(z.target)} หยิบ/ชม.`,`ประเภท: ${labels[z.zone.group]||'ไม่พบโซน'}`,
              `ค่าเฉลี่ยโซน: ${fmt(z.average,0)} หยิบ/ชม.`];
          }}}},
        scales:{x:{stacked:true,grid:{display:false},ticks:{font:{size:10.5}}},
          y:{stacked:true,beginAtZero:true,suggestedMax:Math.ceil(maxTotal*1.35),
            ticks:{precision:0,font:{size:10.5}},grid:{color:'rgba(148,163,184,.25)'},
            title:{display:true,text:'จำนวนคน',font:{size:10.5}}}}}
    });
  }

  function belowTargetPage(){
    const host=$('v3BelowTarget'); if(!host)return;
    const data=visible();
    const {list,groups}=buildBelowTarget(data);
    if(!list.length){
      destroyBelowTargetChart();
      host.innerHTML='<div class="card v3-card"><div class="staff-miss-ok">ยังไม่มีพนักงานที่นับ Productivity ได้ในช่วงที่เลือก</div></div>';
      return;
    }
    const below=list.filter(x=>x.below);
    const withMiss=groups.filter(z=>z.below.length);
    const missPct=list.length?below.length/list.length*100:0;
    const avgGap=below.length?below.reduce((a,x)=>a+Math.abs(x.gap),0)/below.length:0;
    // "โซนที่ต้องดูก่อน" ต้องเป็นโซนจริง กอง Not Found ไม่ใช่โซน จึงรายงานแยกในโน้ตด้านล่าง
    const worst=withMiss.find(z=>z.zone.key!=='unknown')||withMiss[0]||null;
    const unknownGroup=groups.find(z=>z.zone.key==='unknown')||null;
    const colorPct=missPct>=50?'#e11d48':missPct>=25?'#ea580c':'#16a34a';
    const typeMeta={fullRack:{icon:'▦',title:'Full Rack',tone:'blue'},halfRack:{icon:'▥',title:'Half Rack',tone:'violet'},ea:{icon:'▤',title:'Micro Rack',tone:'teal'},pickToSort:{icon:'⇥',title:'Pick to Sort',tone:'orange'},mezzanine:{icon:'⌂',title:'Mezzanine',tone:'slate'}};
    const typeRows=Object.keys(typeMeta).map((key)=>{
      const items=groups.filter((g)=>g.zone.group===key);
      const all=items.reduce((n,g)=>n+g.all.length,0), miss=items.reduce((n,g)=>n+g.below.length,0);
      return {...typeMeta[key],key,all,miss,share:all?miss/all*100:0,zoneCount:items.length};
    }).filter((x)=>x.all>0).sort((a,b)=>b.miss-a.miss||b.all-a.all);
    const typeCards=`<div class="v3-type-zone-grid">${typeRows.map((x)=>`<div class="v3-type-zone-card ${x.tone}">
      <div class="v3-type-zone-icon">${x.icon}</div><div class="v3-type-zone-main"><div class="v3-type-zone-title">${x.title}</div>
      <div class="v3-type-zone-meta">${fmt(x.zoneCount)} โซน · ${fmt(x.all)} คน</div></div>
      <div class="v3-type-zone-score"><strong>${fmt(x.miss)}</strong><span>คนไม่ถึงเป้า</span></div>
      <div class="v3-type-zone-track"><i style="width:${Math.min(100,x.share)}%"></i></div><div class="v3-type-zone-percent">${fmt(x.share,1)}%</div>
    </div>`).join('')}</div>`;

    destroyBelowTargetChart();
    host.innerHTML=statCards([
      ['ไม่ถึงเป้า',fmt(below.length),'คน',`จากทั้งหมด ${fmt(list.length)} คนที่นับได้`,below.length?'#e11d48':'#16a34a'],
      ['สัดส่วนที่ไม่ถึงเป้า',fmt(missPct,1)+'%','',`ถึงเป้า ${fmt(list.length-below.length)} คน`,colorPct],
      ['ช่องว่างเฉลี่ย',fmt(avgGap,0),'หยิบ/ชม.','ต่ำกว่า Target ของโซนเฉลี่ย','#ea580c'],
      ['โซนที่ต้องดูก่อน',worst?esc(worst.zone.label):'—','',
        worst?`ไม่ถึงเป้า ${fmt(worst.below.length)} / ${fmt(worst.all.length)} คน`:'ทุกโซนถึงเป้า','#be123c'],
      ['โซนที่มีคนไม่ถึงเป้า',fmt(withMiss.length),`/ ${fmt(groups.length)} โซน`,'นับจากโซนหลักที่ทำงานจริง','#7c3aed']
    ])
    +`<div class="card wide"><h3>⚠️ พนักงานที่ยังไม่ถึง Target ของโซน</h3>
      <div class="sub">เทียบ Productivity รายคนกับ Target เฉลี่ยของเดือนก่อนหน้าในโซนหลักที่ทำแถวมากที่สุด · ถ้าโซนไม่มีข้อมูลเดือนก่อนจึงใช้ค่า fallback</div>
      <div class="v3-type-zone-heading"><span>ภาพรวมตามประเภทงาน</span><small>ดูว่ากลุ่มงานใดมีคนต่ำกว่าเป้ามากที่สุด</small></div>${typeCards}
      <div class="chartbox tall"><canvas id="v3BelowTargetChart"></canvas></div>
      <div class="note v3-notice">นับเฉพาะคนที่มีแถวเข้าเฉลี่ย · ค่าเฉลี่ยรายคนคือผลรวมค่าเฉลี่ยต่อชั่วโมงของแถวที่นับได้ ÷ จำนวนแถวนั้น ไม่ได้เฉลี่ยค่าเฉลี่ยซ้ำ · เท่ากับเป้านับว่าผ่าน · คนหนึ่งคนนับครั้งเดียวที่โซนหลัก
        ${unknownGroup?`<br><b>กอง Not Found ไม่ใช่โซนจริง</b> — มี ${fmt(unknownGroup.all.length)} คนที่ข้อมูลโซนไม่ตรงกฎโซนของ V1 (ไม่ถึงเป้า ${fmt(unknownGroup.below.length)} คน) กองนี้เทียบกับ Target รวม ${fmt(unknownGroup.target)} เพราะไม่รู้ประเภทงาน ต้องเติม Zone ให้ถูกก่อนจะเชื่อเลขของกองนี้ได้`:''}</div></div>
    <h2 class="staff-table-title">โซนที่มีคนไม่ถึงเป้า</h2>
    <p class="panel-desc">เรียงโซนที่มีคนตกเป้ามากที่สุดขึ้นก่อน · กดหัวคอลัมน์เพื่อเรียงใหม่ได้</p>
    <div id="v3BelowTargetZones"></div>
    <h2 class="staff-table-title">รายคนที่ไม่ถึงเป้า</h2>
    <p class="panel-desc">เรียงคนที่ห่างจากเป้ามากที่สุดขึ้นก่อน · Gap ติดลบคือยังขาดอีกกี่หยิบ/ชม.</p>
    <div id="v3BelowTargetPeople"></div>`;

    drawBelowTargetChart(groups);

    table($('v3BelowTargetZones'),'below-zones',groups,[
      {title:'โซน',value:z=>z.zone.label,html:z=>`<b>${esc(z.zone.label)}</b><span class="sub">${esc(labels[z.zone.group]||'ไม่พบโซน')}</span>`},
      {title:'ไม่ถึงเป้า (คน)',value:z=>z.below.length,num:true,
        html:z=>z.below.length?`<span class="v3-pill warn">${fmt(z.below.length)} คน</span>`:`<span class="v3-pill good">ครบทุกคน</span>`},
      {title:'คนทั้งหมดในโซน',value:z=>z.all.length,num:true},
      {title:'สัดส่วนที่ไม่ถึงเป้า',value:z=>z.all.length?z.below.length/z.all.length*100:0,num:true,
        html:z=>fmt(z.all.length?z.below.length/z.all.length*100:0,1)+'%'},
      {title:'ค่าเฉลี่ยโซน',value:z=>z.average,num:true,html:z=>fmt(z.average,0)},
      {title:'Target โซน',value:z=>z.target,num:true,html:z=>fmt(z.target,1)},
      {title:'ช่องว่างเฉลี่ยของคนที่ตกเป้า',value:z=>z.avgGap,num:true,sortValue:z=>z.below.length?z.avgGap:null,
        html:z=>z.below.length?`<span class="staff-down">-${fmt(z.avgGap,0)}</span>`:'—'},
      {title:'Total Pick',value:z=>z.total,num:true,html:z=>fmt(z.total)}
    ]);

    const ranked=[...below].sort((a,b)=>a.gap-b.gap);
    table($('v3BelowTargetPeople'),'below-people',ranked,[
      {title:'#',value:x=>ranked.indexOf(x)+1,num:true,html:x=>`<span class="rank">${ranked.indexOf(x)+1}</span>`},
      {title:'รหัสพนักงาน',value:x=>x.id},
      {title:'ชื่อ',value:x=>x.name,html:x=>esc(x.name)+(x.zoneCount>1?`<span class="sub">ทำ ${fmt(x.zoneCount)} โซน</span>`:'')},
      {title:'วันเริ่มงาน',value:x=>x.startDate||'',html:x=>dmy(x.startDate)},
      {title:'โซนหลัก',value:x=>x.zone.label,html:x=>`${esc(x.zone.label)}<span class="sub">${fmt(x.zoneRowCount)} แถวในโซนนี้</span>`},
      {title:'Productivity',value:x=>x.average,num:true,html:x=>`<b style="color:#b91c1c">${fmt(x.average,0)}</b><span class="sub">${fmt(x.count)} แถวเข้าเฉลี่ย</span>`},
      {title:'Target โซน',value:x=>x.target,num:true,html:x=>fmt(x.target,1)},
      {title:'Gap',value:x=>x.gap,num:true,html:x=>`<span class="staff-down">${fmt(x.gap,0)}</span>`},
      {title:'% Efficiency',value:x=>x.eff,num:true,html:x=>fmt(x.eff,1)+'%'},
      {title:'ชั่วโมงทำงาน',value:x=>x.hours,num:true,html:x=>fmt(x.hours,1)},
      {title:'Total Pick',value:x=>x.total,num:true,html:x=>fmt(x.total)}
    ]);
  }

  function staffPage(){if(!$('v3Staff'))return;const data=visible(),activity=new Map();data.forEach(r=>{const id=String(r[3]||'Not Found').trim();if(!activity.has(id))activity.set(id,[]);activity.get(id).push(r);});
    const keys=new Set([...roster.keys(),...activity.keys()]);let items=[...keys].map(id=>{const master=roster.get(id),work=activity.get(id)||[],s=aggregateForMode(work);return {id,master,work,s,startDate:employeeStartDate(id),name:master?.[2]||work[0]?.[1]||'Not Found',shift:master?.[12]||'Not Found',aff:master?.[4]||'Not Found',status:master?.[7]||'Not Found'};});
    if(V3Data.filters.shift!=='ALL')items=items.filter(i=>i.work.length||i.shift===V3Data.filters.shift);
    if(V3Data.filters.system!=='ALL')items=items.filter(i=>i.work.length||(i.master&&M.system({36:i.master[10]})===V3Data.filters.system));
    items.sort((a,b)=>b.s.total-a.s.total);
    $('v3Staff').innerHTML=cards([['พนักงานในมุมมอง',fmt(items.length),'ทะเบียน + คนที่พบในผลงาน'],['มีผลงานในช่วงนี้',fmt(items.filter(i=>i.work.length).length),'นับ User ID ไม่ซ้ำ'],['ไม่มีผลงานช่วงนี้',fmt(items.filter(i=>!i.work.length).length),'ไม่ใช่ข้อสรุปว่าขาดงาน'],['ไม่มีทะเบียน',fmt(items.filter(i=>!i.master).length),'คงยอดย้อนหลังไว้']])+'<div id="v3StaffTable"></div><div id="v3StaffDetail"></div>';
    table($('v3StaffTable'),'staff',items,[{title:'User ID',value:i=>i.id,html:i=>`<button data-staff="${esc(i.id)}">${esc(i.id)}</button>`},{title:'ชื่อ',value:i=>i.name},{title:'วันเริ่มงาน',value:i=>i.startDate||'',html:i=>dmy(i.startDate)},{title:'สังกัดปัจจุบัน',value:i=>i.aff},{title:'กะปัจจุบัน',value:i=>i.shift},{title:'สถานะทะเบียน',value:i=>i.status},{title:'Zone ปัจจุบัน',value:i=>i.master?.[9]||'Not Found'},{title:'Total Pick',value:i=>i.s.total,num:true},{title:'Productivity',value:i=>fmt(i.s.average,0),num:true},{title:'วันมีงาน',value:i=>new Set(i.work.map(r=>M.date(r[2]))).size,num:true},{title:'แถวเข้าเฉลี่ย',value:i=>i.s.count,num:true}]);
    $('v3StaffTable').onclick=e=>{const btn=e.target.closest('[data-staff]');if(btn){selectedStaff=btn.dataset.staff;detail();}};
    function detail(){if(!selectedStaff)return;const item=items.find(i=>i.id===selectedStaff);if(!item)return;$('v3StaffDetail').innerHTML=`<h2 style="margin-top:25px">${esc(item.id)} · ${esc(item.name)}</h2>`+stats(item.work)+'<div id="v3PersonRows"></div>';table($('v3PersonRows'),'person',item.work,recordColumns,{valid:r=>M.number(r[31])>0});}detail();
  }
  function hourShortLabel(value,index){const match=String(value||'').match(/(\d{1,2})\s*[:.]?\s*\d{0,2}/);return match?String(Number(match[1])).padStart(2,'0'):String(index).padStart(2,'0');}
  function renderHourHeatmap(data,headers){
    const host=$('v3HourHeatmap');if(!host)return;
    const dates=[...new Set(data.map(r=>M.date(r[2])).filter(Boolean))].sort().slice(-31);
    if(!dates.length){host.innerHTML='<div class="v3-heat-empty">ยังไม่มีข้อมูลรายวันสำหรับสร้าง Heatmap</div>';return;}
    const labels=M.hourLabels(headers),byDate=new Map(dates.map(d=>[d,[]]));data.forEach(r=>{const d=M.date(r[2]);if(byDate.has(d))byDate.get(d).push(r);});
    const matrix=dates.map(date=>({date,values:M.hourTotals(byDate.get(date))})),max=Math.max(1,...matrix.flatMap(row=>row.values));
    host.innerHTML=`<div class="v3-hour-heat-legend"><span><i class="low"></i>น้อย</span><span><i class="mid"></i>ปานกลาง</span><span><i class="high"></i>มาก</span><small>คลิกช่องเพื่อกรองดูวันนั้น</small></div><div class="v3-hour-heat-scroll"><div class="v3-hour-heat-grid" style="grid-template-columns:90px repeat(${labels.length},minmax(30px,1fr));"><div class="v3-hour-heat-corner">วันที่ / เวลา</div>${labels.map((label,index)=>`<div class="v3-hour-heat-head">${esc(hourShortLabel(label,index))}</div>`).join('')}${matrix.map(row=>`<div class="v3-hour-heat-date"><b>${esc(dmy(row.date))}</b><small>${fmt(row.values.reduce((a,b)=>a+b,0))} ชิ้น</small></div>${row.values.map((value,index)=>`<button type="button" class="v3-hour-heat-cell${value?'':' empty'}" data-hour-heat-date="${esc(row.date)}" title="${esc(dmy(row.date))} · ${esc(labels[index]||'ช่วงที่ '+(index+1))} · ${fmt(value)} ชิ้น" style="background:rgba(99,102,241,${(value?(.12+.78*(value/max)):0).toFixed(2)})"><span>${value?fmt(value):''}</span></button>`).join('')}`).join('')}</div></div><p class="v3-hour-heat-note">สีเข้ม = ยอดหยิบมากในวันและช่วงเวลานั้น · คำนวณจากผลรวมช่องรายชั่วโมงใน Sheet · จำกัดการแสดง 31 วันที่ล่าสุดเพื่อให้หน้าเว็บลื่น</p>`;
    host.onclick=e=>{const cell=e.target.closest('[data-hour-heat-date]');if(!cell)return;const date=cell.dataset.hourHeatDate;if(!$('startDate')||!$('endDate'))return;$('startDate').value=date;$('endDate').value=date;$('startDate').dispatchEvent(new Event('change',{bubbles:true}));$('endDate').dispatchEvent(new Event('change',{bubbles:true}));};
  }
  /* หน้าช่วงเวลา — ใช้คอลัมน์ H–AE ที่ Sheet บันทึกยอดต่อชั่วโมงไว้แล้วครบ 24 ช่อง
     ผลรวม 24 ช่องเท่ากับ Total Pick คอลัมน์ E จึงเจาะได้ทั้งรายชั่วโมงและรายคน
     ชื่อพนักงานยึดทะเบียนพนักงาน */
  function hoursPage(){
    if(!$('v3Hours'))return;
    const data=visible(),total=aggregateForMode(data);
    const headers=source.sheets['Results Master'].headers;
    const labels=M.hourLabels(headers);
    const totals=M.hourTotals(data);
    const hourlySum=totals.reduce((a,b)=>a+b,0);
    const peoplePerHour=Array.from({length:24},()=>new Set());
    const topPerHour=Array.from({length:24},()=>({name:'',value:0}));
    const perPerson=new Map();
    data.forEach(r=>{
      const id=M.userId(r)||'Not Found';
      let p=perPerson.get(id);
      if(!p){p={id,name:M.personName(r,roster),nick:M.personNickname(r,roster),inRoster:M.inRoster(r,roster),shift:M.shiftKey(r),rows:[],hours:new Array(24).fill(0)};perPerson.set(id,p);}
      p.rows.push(r);
      const values=M.hourValues(r);
      for(let i=0;i<24;i++){
        const v=values[i];
        if(v>0){
          p.hours[i]+=v;
          peoplePerHour[i].add(id);
          if(v>topPerHour[i].value)topPerHour[i]={name:p.name,value:v};
        }
      }
    });
    const peakIndex=totals.indexOf(Math.max(...totals));
    const activeHours=totals.filter(v=>v>0).length;
    const people=[...perPerson.values()].map(p=>{
      const s=aggregateForMode(p.rows);
      const active=p.hours.map((v,i)=>({v,i})).filter(x=>x.v>0);
      return {...p,stats:s,hourCount:active.length,
        firstHour:active.length?labels[active[0].i]:'',
        lastHour:active.length?labels[active[active.length-1].i]:'',
        peakHour:active.length?labels[active.reduce((a,b)=>b.v>a.v?b:a).i]:'',
        hourSum:p.hours.reduce((a,b)=>a+b,0)};
    }).sort((a,b)=>b.hourSum-a.hourSum);

    const diff=total.total-hourlySum;
    $('v3Hours').innerHTML=cards([
      ['Total Pick',fmt(total.total),'ยอดหลัก'],
      ['ผลรวม 24 ช่องเวลา',fmt(hourlySum),diff===0?'ตรงกับ Total Pick พอดี':'ต่างจาก Total Pick '+fmt(diff)],
      ['ชั่วโมงที่หยิบมากสุด',peakIndex>=0&&totals[peakIndex]>0?esc(labels[peakIndex]):'—',totals[peakIndex]>0?fmt(totals[peakIndex])+' ชิ้น · มีงาน '+fmt(activeHours)+' จาก 24 ช่วง':'ยังไม่มียอดในช่วงที่เลือก'],
      ['พนักงานที่มีงาน',fmt(total.people),fmt(total.count)+' แถวเข้าเฉลี่ย · Productivity '+fmt(total.average,0)+' หยิบ/ชม.']
    ])
    +`<div class="card wide v3-card"><div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:4px;"><h2 style="margin:0;">🕒 ยอดหยิบตามช่วงเวลา (Hourly Activity)</h2><span class="pill" style="background:#f0fdf4;color:#15803d;font-weight:700;">24 ช่วง · ข้อมูลรายชั่วโมง</span></div><div class="sub" style="margin-bottom:12px;">ยอดตามหัวตารางของ Sheet เริ่ม ${esc(labels[0]||'')} ถึง ${esc(labels[23]||'')} · ยึดวันที่ตามที่บันทึกไว้ ไม่ปรับเวลาและไม่ย้ายยอดหลังเที่ยงคืน · ช่วงที่เป็น 0 คือ Sheet ยังไม่มียอดในช่องนั้น</div><div class="chartbox tall"><canvas id="hoursChart"></canvas></div></div>`
    +`<div class="card wide v3-card v3-hour-heat-card"><div class="v3-hour-heat-head"><div><h2>🌡️ Heatmap วัน × ชั่วโมง</h2><p>ดูช่วงเวลาที่งานหนาแน่นหรือตกผิดปกติในแต่ละวัน</p></div><span class="pill">31 วันล่าสุด</span></div><div id="v3HourHeatmap"></div></div>`
    +`<div id="v3HoursTable"></div>`
    +`<h2 style="font-size:17px;font-weight:700;color:#0f172a;margin:22px 0 4px;">รายคนในแต่ละช่วงเวลา</h2><p class="panel-desc">ชื่อจากทะเบียนพนักงาน · ชั่วโมงที่มีงานนับเฉพาะช่องที่มียอดมากกว่า 0 · Productivity ยังใช้ค่าเฉลี่ยต่อชั่วโมงของแต่ละแถวที่นับได้ </p><div id="v3HoursPeople"></div>`;

    renderHourHeatmap(rows.filter(r=>M.date(r[2])&&M.matches(r,V3Data.filters)),headers);
    table($('v3HoursTable'),'hours',labels.map((label,i)=>({label,index:i,total:totals[i],people:peoplePerHour[i].size,top:topPerHour[i]})),[
      {title:'ช่วงเวลา',value:h=>h.label},
      {title:'Total Pick',value:h=>h.total,num:true,html:h=>fmt(h.total)},
      {title:'สัดส่วนใน 24 ช่อง',value:h=>hourlySum?h.total/hourlySum*100:0,num:true,html:h=>hourlySum?fmt(h.total/hourlySum*100,1)+'%':'—'},
      {title:'พนักงานที่มียอด',value:h=>h.people,num:true},
      {title:'คนที่หยิบมากสุดในช่วงนี้',value:h=>h.top.name||'—',html:h=>h.top.name?esc(h.top.name)+`<span class="sub">${fmt(h.top.value)} ชิ้น</span>`:'—'}
    ]);

    table($('v3HoursPeople'),'hours-people',people,[
      {title:'User ID',value:p=>p.id},
      {title:'ชื่อ',value:p=>p.name,html:p=>esc(p.name)+(p.nick||!p.inRoster?`<span class="sub">${[p.nick?'ชื่อเล่น '+esc(p.nick):'',p.inRoster?'':'ไม่พบในทะเบียน'].filter(Boolean).join(' · ')}</span>`:'')},
      {title:'กะ',value:p=>p.shift},
      {title:'ชั่วโมงที่มีงาน',value:p=>p.hourCount,num:true,html:p=>fmt(p.hourCount)+' / 24'},
      {title:'ช่วงแรก',value:p=>p.firstHour||'—'},
      {title:'ช่วงสุดท้าย',value:p=>p.lastHour||'—'},
      {title:'ช่วงที่หยิบมากสุด',value:p=>p.peakHour||'—'},
      {title:'Total Pick',value:p=>p.stats.total,num:true,html:p=>fmt(p.stats.total)},
      {title:'ผลรวม 24 ช่อง',value:p=>p.hourSum,num:true,html:p=>fmt(p.hourSum)},
      {title:'Productivity',value:p=>p.stats.average===null?0:p.stats.average,num:true,html:p=>fmt(p.stats.average,0)},
      {title:'ชั่วโมงทำงาน',value:p=>p.stats.hours,num:true,html:p=>fmt(p.stats.hours,1)}
    ]);

    // ให้ v2-views.js วาดกราฟ Chart.js ลงใน #hoursChart ที่เพิ่งสร้าง
    document.dispatchEvent(new CustomEvent('v3-hours-rendered',{detail:{labels,totals,peoplePerHour:peoplePerHour.map(s=>s.size)}}));
  }
  function issues(r){const list=[];const id=String(r[3]||'').trim();if(!id)list.push('ไม่มี User ID');else if(!roster.has(id))list.push('ไม่พบรหัสพนักงานในทะเบียน');if(M.isPlaceholder(r[1]))list.push('ช่องชื่อในข้อมูลผลงาน ไม่ใช่ชื่อคน');if(!String(r[32]||'').trim()||/not found|#n\/a/i.test(String(r[32])))list.push('ไม่พบกะ');if(!zone(r))list.push('ไม่พบ Zone');if(!M.type(r[36]))list.push('ไม่พบ Type Pick ที่ใช้วิเคราะห์');if(!String(r[34]||'').trim()||/not found|#n\/a/i.test(String(r[34])))list.push('ไม่พบสังกัด');return list;}
  /* รายการรายคน: เห็นแค่รหัสกับสถานะ แล้วกดเติมข้อมูลในหน้านี้เลย
     ตัวเติมอยู่ใน v2-roster-write.js ซึ่งเขียนเฉพาะชีต 2ND */
  const draftStatus=(id)=>(window.V3RosterWrite&&window.V3RosterWrite.draftStatus?window.V3RosterWrite.draftStatus(id):null);
  function renderQualityPeople(data){
    if(!$('v3QualityPeople'))return;
    const M2=M, resigned=M2.resignedMap(source.sheets['Resigned']);
    const byId=new Map();
    data.forEach(r=>{const id=M2.userId(r);if(!id)return;if(!byId.has(id))byId.set(id,[]);byId.get(id).push(r);});
    const items=[...byId.entries()]
      .filter(([id])=>!roster.has(id))
      .map(([id,rs])=>{
        const st=M2.aggregate(rs);
        const sheetRes=resigned.get(id);
        const res=sheetRes?{...sheetRes,source:'sheet'}
          :(window.V3RosterWrite&&window.V3RosterWrite.resignedDraft?window.V3RosterWrite.resignedDraft(id):null);
        const dates=[...new Set(rs.map(r=>M2.date(r[2])))].sort();
        return {id,stats:st,resigned:res,rows:rs,
          name:M2.personName(rs[0],roster),
          firstDate:dates[0]||'',lastDate:dates[dates.length-1]||'',
          missKeys:res?['name']:['roster','name','start','shift','aff','bu','type','zone']};
      })
      .sort((a,b)=>(Number(Boolean(a.resigned))-Number(Boolean(b.resigned)))||(b.stats.total-a.stats.total));

    const writer=window.V3RosterWrite;
    const active=items.filter(x=>!x.resigned).length;
    const webOut=items.filter(x=>x.resigned&&x.resigned.source==='web').length;
    if($('v3QualityWriteBar')){
      $('v3QualityWriteBar').innerHTML=(writer?`<span class="rw-status-wrap">${writer.statusHtml()}</span>`:'')
        +`<span class="staff-miss-pill">ยังไม่มีทะเบียน <b>${fmt(items.length)}</b> รหัส</span>`
        +`<span class="staff-miss-pill">ยังทำงานอยู่ <b>${fmt(active)}</b> รหัส</span>`
        +`<span class="staff-miss-pill is-out">⛔ ออกแล้ว <b>${fmt(items.length-active)}</b> รหัส</span>`
        +(webOut?`<span class="staff-miss-pill is-out">กรอกในเว็บว่าออกแล้ว <b>${fmt(webOut)}</b> รหัส</span>`:'')
        +`<span class="staff-miss-hint">สืบมาแล้วพบว่าลาออกไปแล้ว → กด <b>เติมข้อมูล</b> แล้วเลือก <b>⛔ ลาออกแล้ว</b> กรอกแค่ชื่อกับวันที่ออก</span>`;
      if(writer)writer.bind($('v3QualityWriteBar'),id=>items.find(x=>x.id===id),()=>qualityPage());
    }

    table($('v3QualityPeople'),'quality-people',items,[
      {title:'รหัสพนักงาน',value:x=>x.id,html:x=>`<b>${esc(x.id)}</b>`},
      {title:'สถานะ',value:x=>x.resigned?(x.resigned.source==='web'?'ออกแล้ว (กรอกในเว็บ)':'ออกแล้ว (ยืนยันแล้ว)'):(draftStatus(x.id)==='active'?'กรอกแล้ว รอใส่ใน Sheet':'Not Found'),
        html:x=>{
          if(x.resigned){const web=x.resigned.source==='web';const d=x.resigned.date?String(x.resigned.date).split('-').reverse().join('/'):'ไม่ทราบวันที่';
            return `<span class="staff-resigned${web?' is-web':''}" title="${web?'กรอกในเว็บ ยังไม่ได้ใส่ในรายชื่อที่ลาออก':'อยู่ในรายชื่อที่ลาออก'}">⛔ ออกแล้ว ${d}${web?' · กรอกในเว็บ':''}</span>`;}
          return draftStatus(x.id)==='active'
            ?`<span class="v3-pill good">กรอกแล้ว รอใส่ใน Sheet</span>`
            :`<span class="v3-pill warn">Not Found — ยังไม่มีทะเบียน</span>`;}},
      {title:'Total Pick',value:x=>x.stats.total,num:true,html:x=>fmt(x.stats.total)},
      {title:'ช่วงที่พบผลงาน',value:x=>x.firstDate,
        html:x=>`${x.firstDate?x.firstDate.split('-').reverse().join('/'):'—'}<span class="sub">ถึง ${x.lastDate?x.lastDate.split('-').reverse().join('/'):'—'}</span>`},
      {title:'ระบุว่าใคร',value:x=>x.resigned?'ออกแล้ว':'เติมได้',
        html:x=>(window.V3RosterWrite?window.V3RosterWrite.buttonHtml(x):'—')}
    ]);
    if(window.V3RosterWrite){
      window.V3RosterWrite.bind($('v3QualityPeople'),id=>items.find(x=>x.id===id),()=>qualityPage());
    }
  }

  function qualityPage(){if(!$('v3Quality'))return;const data=visible(),problem=data.filter(r=>issues(r).length);const noMaster=data.filter(r=>!roster.has(String(r[3]||'').trim()));const invalid=rows.filter(r=>!M.date(r[2]));
    $('v3Quality').innerHTML=cards([['แถวที่ต้องตรวจ',fmt(problem.length),'ไม่ตัดจากยอดอัตโนมัติ'],['Total Pick ของแถวที่ต้องตรวจ',fmt(M.aggregate(problem).total),'นับแต่ละแถวครั้งเดียว'],['ยอดที่ไม่มีทะเบียน',fmt(M.aggregate(noMaster).total),'อาจเป็นพนักงานเก่าหรือรหัสไม่ตรง'],['แถวไม่มีวันที่ทั้งไฟล์',fmt(invalid.length),'รวมแถวสูตรท้าย Sheet ไม่เข้าในวันรายงาน']])+`<div class="note v3-notice">Productivity อ้างอิงค่าเฉลี่ยต่อชั่วโมงที่ชีตบันทึกไว้จริง ไม่แก้ค่าเองเมื่อพบ Not Found ส่วนทะเบียนพนักงาน เป็นข้อมูลปัจจุบัน การไม่พบทะเบียนไม่ได้ยืนยันว่าพนักงานลาออก</div>`
      +`<h2 class="staff-table-title">รหัสพนักงานที่ยังไม่มีทะเบียน</h2><p class="panel-desc">เห็นรหัสแล้วกดปุ่มเติมข้อมูลเพื่อระบุว่ารหัสนี้คือใคร แก้ได้ในหน้านี้เลย · ถ้าสืบมาแล้วพบว่า<b>ลาออกไปแล้ว</b> ให้เลือกปุ่ม ⛔ ลาออกแล้ว ในฟอร์ม กรอกแค่ชื่อกับวันที่ออกพอ ปลายทางคือรายชื่อที่ลาออก ไม่ใช่ทะเบียนพนักงาน</p><div class="staff-miss-summary" id="v3QualityWriteBar"></div><div id="v3QualityPeople"></div>`
      +`<h2 class="staff-table-title">รายการแถวที่ต้องตรวจ</h2><p class="panel-desc">รายละเอียดระดับแถวสำหรับคนที่อยากไล่ดูต้นทาง</p><div id="v3QualityTable"></div>`;
    renderQualityPeople(data);
    table($('v3QualityTable'),'quality',problem,recordColumns.filter(c=>c.title!=='วันที่'),{valid:r=>M.number(r[31])>0});
  }
  /* ป้ายตัวเลขบนเมนู "ไม่ถึงเป้า" ให้เห็นทันทีว่าต้องตามกี่คน โดยไม่ต้องเปิดหน้านั้นก่อน */
  function updateBelowTargetBadge(){
    const badge=$('navBelowTargetBadge'); if(!badge)return;
    try{
      const {list}=buildBelowTarget(visible());
      const below=list.filter(x=>x.below).length;
      badge.textContent=fmt(below);
      badge.hidden=!below;
      badge.title=`ไม่ถึงเป้า ${fmt(below)} คน จากทั้งหมด ${fmt(list.length)} คนที่นับ Productivity ได้ในช่วงที่เลือก`;
    }catch(e){badge.hidden=true;}
  }

  function previousCalendarMonth(){
    const parts=new Intl.DateTimeFormat('en-US',{timeZone:'Asia/Bangkok',year:'numeric',month:'2-digit'}).formatToParts(new Date());
    const year=Number(parts.find(part=>part.type==='year')?.value),month=Number(parts.find(part=>part.type==='month')?.value);
    const currentMonthStart=new Date(Date.UTC(year,month-1,1));
    const previousMonthStart=new Date(currentMonthStart);previousMonthStart.setUTCMonth(previousMonthStart.getUTCMonth()-1);
    const sourceMonth=previousMonthStart.toISOString().slice(0,7);
    return {sourceMonth,start:sourceMonth+'-01',end:currentMonthStart.toISOString().slice(0,10),monthLabel:new Intl.DateTimeFormat('th-TH',{timeZone:'UTC',month:'long',year:'numeric'}).format(previousMonthStart)};
  }
  function rowDate(row){return M.date(row?.[2])||M.historyDate(row?.[2]);}
  function addMonthlyTargetValue(buckets,key,value){
    const number=Number(value),bucket=buckets.get(key);
    if(!bucket||!Number.isFinite(number)||number<=0)return;
    bucket.sum+=number;bucket.count+=1;
  }
  function computeMonthlyZoneTargets(){
    const period=previousCalendarMonth(),categoryKeys=['overall','fullRack','halfRack','ea','pickToSort'];
    const buckets=new Map([...zones.map(item=>item.key),...categoryKeys].map(key=>[key,{sum:0,count:0}]));
    rows.forEach(row=>{
      const date=rowDate(row);if(!date||date<period.start||date>=period.end)return;
      if(!M.isValidZoneRow(row))return;
      const productivity=M.number(row[31]);if(productivity<=0)return;
      const matched=zone(row),type=M.type(row[36]);
      // Results Master อาจมี BE ที่ถูกลบ/เขียนทับ จึงข้ามข้อมูล PTS จากชีตนี้ทั้งหมด
      if(matched?.key==='pickToSortBe'||type==='pickToSort')return;
      addMonthlyTargetValue(buckets,'overall',productivity);
      if(['fullRack','halfRack','ea'].includes(type))addMonthlyTargetValue(buckets,type,productivity);
      if(matched&&matched.group!=='pickToSort')addMonthlyTargetValue(buckets,matched.key,productivity);
    });

    // BE ห้ามใช้ Results Master: ใช้ค่าเฉลี่ยรายคนจาก Sort_Data ก่อน
    // และใช้สรุป V3 History เฉพาะวันที่ไม่มี Sort_Data ให้ดูย้อนหลัง
    const dates=new Set([...Object.keys(sortPeopleByDate),...historyByDate.keys()]);
    dates.forEach(date=>{
      if(date<period.start||date>=period.end||date<BE_HISTORY_CUTOFF)return;
      const sortGroup=sortPeopleByDate[date];
      if(sortGroup){
        (sortGroup.people||[]).forEach(person=>{
          if(person.valid&&Number(person.productivity)>0&&Number(person.productivity)<1000){
            addMonthlyTargetValue(buckets,'pickToSortBe',person.productivity);
            addMonthlyTargetValue(buckets,'pickToSort',person.productivity);
            addMonthlyTargetValue(buckets,'overall',person.productivity);
          }
        });
        return;
      }
      const saved=historyByDate.get(date);if(!saved)return;
      const shifts=Object.values(saved.shiftBreakdown||{}).filter(item=>Number(item.productivity)>0);
      const addBeAverage=value=>{
        addMonthlyTargetValue(buckets,'pickToSortBe',value);
        addMonthlyTargetValue(buckets,'pickToSort',value);
        addMonthlyTargetValue(buckets,'overall',value);
      };
      if(shifts.length)shifts.forEach(item=>addBeAverage(item.productivity));
      else addBeAverage(saved.productivity);
    });

    const targets={},categories={},counts={};
    buckets.forEach((bucket,key)=>{
      counts[key]=bucket.count;
      if(!bucket.count)return;
      if(categoryKeys.includes(key))categories[key]=bucket.sum/bucket.count;
      else targets[key]=bucket.sum/bucket.count;
    });
    return {targets:{zones:targets,categories},metadata:{sourceMonth:period.sourceMonth,monthLabel:period.monthLabel,counts}};
  }
  function refreshMonthlyZoneTargets(){
    const computed=computeMonthlyZoneTargets();
    if(typeof window.setMonthlyZoneTargets==='function')window.setMonthlyZoneTargets(computed.targets,computed.metadata);
  }

  function render(){if(!source)return;try{renderPeriodComparison();updateBelowTargetBadge();if(active==='zone-map')zonePage();if(active==='records')recordsPage();if(active==='staff')staffPage();if(active==='hours')hoursPage();if(active==='quality')qualityPage();if(active==='below-target')belowTargetPage();}catch(e){console.error('V3 insights:',e);}}
  function historyTimeData(raw){let parsed={};try{parsed=raw&&typeof raw==='object'?{...raw}:raw?JSON.parse(String(raw)):{ };}catch(e){parsed={};}const shiftBreakdown={};Object.entries(parsed._shiftBreakdown||{}).forEach(([key,item])=>{const shift=M.normalizeShift(key);if(shift==='A'||shift==='B')shiftBreakdown[shift]=item;});delete parsed._shiftBreakdown;return {timeSlots:Object.keys(parsed).length?parsed:null,shiftBreakdown};}
  V3Data.subscribe(value=>{source=value.source;sortDashboard=M.sortDashboardSummary(source.sheets);sortPeopleByDate=M.sortPeopleSummary(source.sheets);historyByDate=new Map(((source.sheets['V3 History']&&source.sheets['V3 History'].rows)||[]).map(r=>{const date=M.historyDate(r[0]),parsed=historyTimeData(r[9]);return [date,{totalPick:M.number(r[2]),productivity:M.number(r[3]),people:M.number(r[4]),rows:M.number(r[7])||M.number(r[4]),sortLines:M.number(r[8]),timeSlots:parsed.timeSlots,shiftBreakdown:parsed.shiftBreakdown,source:String(r[5]||'V3 History')}]}).filter(([date,item])=>date&&(Number(item.totalPick)>0||Number(item.productivity)>0||item.timeSlots||Object.keys(item.shiftBreakdown).length)));rows=(source.sheets['Results Master']?.rows||[]).map((row,i)=>Object.assign([...row],{_row:i+2}));roster=new Map((source.sheets['2ND']?.rows||[]).filter(r=>r[1]).map(r=>[String(r[1]).trim(),r]));startDateById=M.startDateMap(source.sheets);firstSeenById=M.firstSeenMap(rows);refreshMonthlyZoneTargets();
    const rawShiftKeys=Object.values(sortPeopleByDate).flatMap(group=>(group.people||[]).map(person=>M.normalizeShift(person.shift))),savedShiftKeys=[...historyByDate.values()].flatMap(item=>Object.keys(item.shiftBreakdown||{}).map(M.normalizeShift)),resultShiftKeys=rows.filter(r=>M.date(r[2])).map(r=>M.shiftKey(r)),shifts=[...new Set([...resultShiftKeys,...rawShiftKeys,...savedShiftKeys])].sort();$('v3Shift').innerHTML='<option value="ALL">ทุกกะ</option>'+shifts.map(s=>`<option value="${esc(s)}">${esc(s==='A'?'SHIFT A':s==='B'?'SHIFT B':s)}</option>`).join('');$('v3Shift').value=M.normalizeShift(V3Data.filters.shift);
    const ownerOptions=['ALL','Mart','Punthai','GFA'];
    $('v3Owner').innerHTML=ownerOptions.map(key=>`<option value="${esc(key)}">${esc(key==='ALL'?'ทุก Owner':M.ownerLabel(key))}</option>`).join('');$('v3Owner').value=V3Data.filters.owner;
    const warn=(source.warnings||[]);
    $('v3SourceStatus').innerHTML=esc(`${value.index.cacheStatus==='sheet-live'?'Google Sheets ล่าสุด':'ข้อมูลสำรองจาก Google Sheets'} • อ่านเมื่อ ${new Date(source.fetchedAt).toLocaleString('th-TH',{timeZone:'Asia/Bangkok'})} • ${fmt(value.index.totalRows)} แถวมีวันที่`)
      +(warn.length?` • <span class="v3-loadwarn" title="${esc(warn.join(' · '))}">⚠️ อ่านบางชีตไม่ได้ สถานะออกแล้วอาจหาย</span>`:'');
    render();
  });
  document.addEventListener('v3-render',e=>{payload=e.detail;render();});
  // หน่วงเล็กน้อยให้ v2-shell.js ใส่คลาส active ก่อน ไม่งั้นกราฟถูกวาดตอน .tab-panel ยัง display:none
  // แล้วได้ canvas สูง 0 ซึ่ง Chart.js ไม่วัดใหม่ให้เอง (insights.js ผูก listener ก่อน v2-shell.js ตามลำดับ script)
  document.querySelectorAll('.nav-item').forEach(btn=>btn.addEventListener('click',()=>{destroyZoneCharts();active=btn.dataset.tab;setTimeout(render,60);window.scrollTo({top:0,behavior:'instant'});}));
  document.addEventListener('v3-page-view',e=>{const view=e&&e.detail?String(e.detail.view||''):'';if(!view)return;destroyZoneCharts();active=view;setTimeout(render,60);});
  async function applyFilter(){const system=$('v3System').value,shift=$('v3Shift').value,owner=$('v3Owner').value,calculationMode=$('v3CalculationMode')?.value||'normal';$('v3FilterStatus').textContent='กำลังรวมยอดจากข้อมูลในเครื่อง…';try{await V3Data.setFilters({system,shift,owner,calculationMode});const ownerText=owner==='ALL'?'ทุก Owner':M.ownerLabel(owner),modeText=calculationMode==='weighted'?'โหมด Weight% · ใช้ค่าน้ำหนักตามที่ตั้งค่าไว้':'โหมดคำนวณปกติ';$('v3FilterStatus').textContent=(system==='BPS'?'BPS เริ่มนับ 08/06/2026 ':'กรองแล้ว')+` • Owner: ${ownerText} • ${modeText} • ทุกหน้าใช้ข้อมูลชุดเดียวกัน`;}catch(e){$('v3FilterStatus').textContent=e.message;}}
  // เปิด table(), cards() และตัวช่วยจัดรูปแบบให้ v2-staff.js ใช้ร่วมกัน ไม่ต้องเขียนตารางซ้ำ
  root_V3Shared();
  function root_V3Shared(){
    globalThis.V3Shared={table,cards,esc,fmt,csvExport,
      // เปิดกฎโซนและตัวกรองร่วมให้หน้าที่แยกไฟล์ใช้ ไม่ต้องคัดลอกกฎ V1 ไปเขียนซ้ำ
      zone,zones,zoneLabels:labels,visible,visibleAllDates,effectiveRows,historyAwareRows,statCards,zoneTargetOf,
      get roster(){return roster;},
      get rows(){return rows;},
      get source(){return source;}};
  }

  if($('v3System'))$('v3System').onchange=applyFilter;
  if($('v3Shift'))$('v3Shift').onchange=applyFilter;
  if($('v3Owner'))$('v3Owner').onchange=applyFilter;
  if($('v3CalculationMode'))$('v3CalculationMode').onchange=applyFilter;
  if($('v3Print'))$('v3Print').onclick=()=>window.print();
})();
