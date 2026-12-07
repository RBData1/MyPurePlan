import { useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from './supabase';
import CustomerServiceEditor, { normalizeServiceLine, serviceCycleLabel, type CustomerServiceLine } from './CustomerServiceEditor';
import { nextServiceColor, resolveServiceColor, withServiceColors } from './serviceColors';
import { ServiceMark, serviceColor } from './serviceIcon';
import UkDateInput from './UkDateInput';
import { mergeDuplicateCustomers } from './customerMerge';
import { applySetmoreFileImport, buildSetmoreLastImport, formatSetmoreImportSummary, isSetmoreNoShow, type SetmoreLastImport } from './setmoreImport';
import FinancePage, { type FinanceTab } from './FinancePage';
import { combineInvoiceSources, invoiceDueAt, invoicesNeedingQuickFileIdentity, loadInvoices, loadQuickFileIntegration, readInvoiceCache, saveInvoices, saveQuickFileIntegration, settleInvoicedVisits, writeInvoiceCache, type InvoiceRecord } from './invoices';
import {
  createQuickFileInvoiceRequest,
  isQuickFileConnected,
  readQuickFileConnection,
  checkQuickFileInvoices,
  findQuickFileInvoice,
  testQuickFileConnection,
  vatModeLabel,
  writeQuickFileConnection,
  type QuickFileConnection,
  type QuickFileVatMode,
} from './quickfile';
import {
  cancelSquareVisit,
  fetchSquareBookings,
  isSquareConnected,
  pushSquareVisit,
  readSquareConnection,
  testSquareConnection,
  writeSquareConnection,
  type SquareConnection,
  type SquareEnvironment,
  type SquareLocation,
} from './square';
import { applySquareBookings, changedSquareVisits, isSquareAppointment, squareVisitKey } from './squareSync';
import { Archive, ArchiveRestore, Calculator, CalendarDays, Check, ChevronDown, ChevronLeft, ChevronRight, CircleDollarSign, Download, FileText, Filter, MapPin, Menu, MessageCircle, MoreHorizontal, Pencil, Pin, Plus, Search, Send, Settings, Smartphone, Sparkles, Upload, Users, Wallet, Wrench, X, ArrowUpRight, CheckCircle2, AlertCircle, CalendarCheck, Trash2 } from 'lucide-react';
import ScheduleBoard from './ScheduleBoard';
import SetmorePlan, { type PlanCycle, type SetmorePlanCustomer } from './SetmorePlan';
import WindowQuoteEstimator from './WindowQuoteEstimator';
import { extractUkPostcode, type PriceRevision, type QuoteSave, type StoredQuote } from './windowQuote';
import { deleteWindowQuote as deleteStoredQuote, loadPriceRevisions, loadWindowQuotes, readQuoteCache, readRevisionCache, savePriceRevision, saveWindowQuote as persistWindowQuote } from './quoteStore';

type Customer = { id: string; name: string; email: string; phone: string; phone2: string; address: string; town: string; postcode: string; price: number; duration: number; frequency: number; notes: string; service: string; serviceLines: CustomerServiceLine[]; archived: boolean; quickfileClientId?: number | null };
export type CalendarSource = 'setmore' | 'square';
export type Appointment = { id: string; customerId: string; date: string; time: string; duration: number; service: string; price: number; status: 'Confirmed'|'Pending'|'Completed'|'Cancelled'; address: string; notes?: string; oneOff?: boolean; frequency?: number; setmoreBookingId?: string; squareBookingId?: string; calendarSource?: CalendarSource; quickfileInvoiceId?: number | null; quickfileInvoiceNumber?: string | null; quickfileInvoicedAt?: string | null; missingFromSetmore?: boolean; noShow?: boolean };
const CYCLE_WEEKS = [4,6,8,10,12] as const;
function packApptNotes(
  notes:string|undefined,
  oneOff:boolean,
  frequency:number,
  qf?:{quickfileInvoiceId?:number|null;quickfileInvoiceNumber?:string|null;quickfileInvoicedAt?:string|null},
  setmoreBookingId?:string,
  missingFromSetmore?:boolean,
  squareBookingId?:string,
  calendarSource?:CalendarSource,
  noShow?:boolean,
){
  let body=String(notes||'').replace(/^\[cycle:[^\]]+\]\s*/,'').replace(/\[qf:[^\]]+\]\s*/g,'').replace(/\[sm:[^\]]+\]\s*/g,'').replace(/\[sq:[^\]]+\]\s*/g,'').replace(/\[src:[^\]]+\]\s*/g,'').replace(/\[gone\]\s*/g,'').replace(/\[noshow\]\s*/g,'').trim();
  const tag=oneOff?'oneoff':String(CYCLE_WEEKS.includes(frequency as typeof CYCLE_WEEKS[number])?frequency:6);
  const parts=[`[cycle:${tag}]`];
  if(qf?.quickfileInvoiceId){
    parts.push(`[qf:${qf.quickfileInvoiceId}:${qf.quickfileInvoiceNumber||''}:${qf.quickfileInvoicedAt||''}]`);
  }
  const booking=String(setmoreBookingId||'').replace(/[\]\s]/g,'');
  if(booking) parts.push(`[sm:${booking}]`);
  const square=String(squareBookingId||'').replace(/[\]\s]/g,'');
  if(square) parts.push(`[sq:${square}]`);
  else if(calendarSource==='square') parts.push('[src:square]');
  if(missingFromSetmore) parts.push('[gone]');
  if(noShow) parts.push('[noshow]');
  if(body) parts.push(body);
  return parts.join(' ');
}
function unpackApptNotes(raw:string|null|undefined){
  let text=String(raw||'');
  let oneOff=false;
  let frequency=6;
  let quickfileInvoiceId:number|null=null;
  let quickfileInvoiceNumber:string|null=null;
  let quickfileInvoicedAt:string|null=null;
  let setmoreBookingId='';
  let squareBookingId='';
  let calendarSource:CalendarSource|undefined;
  let missingFromSetmore=false;
  let noShow=false;
  const cycleM=text.match(/^\[cycle:(oneoff|\d+)\]\s*/);
  if(cycleM){
    oneOff=cycleM[1]==='oneoff';
    frequency=oneOff?6:Number(cycleM[1])||6;
    text=text.slice(cycleM[0].length);
  }
  const qfM=text.match(/^\[qf:(-?\d+):([^:]*):([^\]]*)\]\s*/);
  if(qfM){
    quickfileInvoiceId=Number(qfM[1])||null;
    quickfileInvoiceNumber=qfM[2]||null;
    quickfileInvoicedAt=qfM[3]||null;
    text=text.slice(qfM[0].length);
  }
  const smM=text.match(/^\[sm:([^\]]+)\]\s*/);
  if(smM){
    setmoreBookingId=smM[1];
    text=text.slice(smM[0].length);
  }
  const sqM=text.match(/^\[sq:([^\]]+)\]\s*/);
  if(sqM){
    squareBookingId=sqM[1];
    calendarSource='square';
    text=text.slice(sqM[0].length);
  }
  const srcM=text.match(/^\[src:(square|setmore)\]\s*/);
  if(srcM){
    if(srcM[1]==='square') calendarSource='square';
    text=text.slice(srcM[0].length);
  }
  if(text.startsWith('[gone]')){
    missingFromSetmore=true;
    text=text.slice('[gone]'.length).trim();
  }
  if(text.startsWith('[noshow]')){
    noShow=true;
    text=text.slice('[noshow]'.length).trim();
  }
  text=text.replace(/\[(?:cycle:[^\]]+|qf:[^\]]+|sm:[^\]]+|sq:[^\]]+|src:[^\]]+|gone|noshow)\]/g,' ').replace(/\s+/g,' ').trim();
  return {oneOff,frequency,notes:text,quickfileInvoiceId,quickfileInvoiceNumber,quickfileInvoicedAt,setmoreBookingId,squareBookingId,calendarSource,missingFromSetmore,noShow};
}
function cycleLabel(a:Pick<Appointment,'oneOff'|'frequency'>){return a.oneOff?'One-off':`Every ${a.frequency||6} weeks`}
function cycleShort(a:Pick<Appointment,'oneOff'|'frequency'>){return a.oneOff?'1×':`${a.frequency||6}w`}
type Service = { name: string; duration: number; price: number; color: string };
export type Payment = { id: string; appointmentId: string; amount: number; paidAt: string | null; method: string };
export type FinancePeriod = 'week' | 'month' | 'quarter' | 'year';
type BusinessSettings = { name: string; email: string; phone: string; postcode: string; workingDays: string; timezone: string; requireConfirmation: boolean; preventOverlap: boolean; useRecurring: boolean; mainService: string; calendarSource: CalendarSource; appointmentMessage: string };
const defaultSettings: BusinessSettings = { name: 'ClearView Windows', email: 'hello@clearviewwindows.co.uk', phone: '020 8123 4567', postcode: 'DA15', workingDays: 'Monday to Saturday', timezone: 'Europe/London', requireConfirmation: true, preventOverlap: true, useRecurring: true, mainService: 'Window cleaning', calendarSource: 'setmore', appointmentMessage: 'Hi {name}, this is a reminder about your appointment. Reply to this message if you need to change it. Thank you.' };
const starterCustomers: Customer[] = [
 {id:'c1',name:'Oliver Bennett',email:'oliver.bennett@example.com',phone:'07700 900123',phone2:'',address:'18 Cedar Avenue',town:'Sidcup',postcode:'DA15 8AB',price:24,duration:30,frequency:6,notes:'Side gate is unlocked. Please close it afterwards.',service:'Window cleaning',serviceLines:[{service:'Window cleaning',price:24,duration:30,frequency:6}],archived:false},
 {id:'c2',name:'Amelia Clarke',email:'amelia.clarke@example.com',phone:'07700 900124',phone2:'',address:'42 The Drive',town:'Sidcup',postcode:'DA14 6NX',price:32,duration:45,frequency:8,notes:'Please text when you are on the way.',service:'Windows + conservatory',serviceLines:[{service:'Windows + conservatory',price:32,duration:45,frequency:8}],archived:false},
 {id:'c3',name:'George Wilson',email:'george.wilson@example.com',phone:'07700 900125',phone2:'',address:'7 Station Road',town:'Orpington',postcode:'BR5 3QW',price:18,duration:25,frequency:4,notes:'',service:'Window cleaning',serviceLines:[{service:'Window cleaning',price:18,duration:25,frequency:4}],archived:false},
 {id:'c4',name:'Isla Thompson',email:'isla.thompson@example.com',phone:'07700 900126',phone2:'',address:'91 Park Lane',town:'Bexley',postcode:'DA5 1AA',price:28,duration:35,frequency:6,notes:'Rear conservatory included.',service:'Window cleaning',serviceLines:[{service:'Window cleaning',price:28,duration:35,frequency:6}],archived:false},
 {id:'c5',name:'Noah Williams',email:'noah.williams@example.com',phone:'07700 900127',phone2:'',address:'5 Orchard Close',town:'Welling',postcode:'DA16 2RL',price:22,duration:30,frequency:8,notes:'',service:'Window cleaning',serviceLines:[{service:'Window cleaning',price:22,duration:30,frequency:8}],archived:false},
 {id:'c6',name:'Ava Davies',email:'ava.davies@example.com',phone:'07700 900128',phone2:'',address:'23 High Street',town:'Eltham',postcode:'SE9 1AA',price:35,duration:60,frequency:12,notes:'Large property; allow extra time.',service:'Windows + conservatory',serviceLines:[{service:'Windows + conservatory',price:35,duration:60,frequency:12}],archived:false},
];
function customerProperty(c: Pick<Customer,'address'|'town'|'postcode'>){return [c.address,c.town,c.postcode].filter(Boolean).join(', ')}
const today = new Date();
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
const addDays = (n:number) => { const d = new Date(); d.setDate(d.getDate()+n); return iso(d); };
const shiftIsoDate = (date:string, n:number) => { const d = new Date(date+'T12:00:00'); d.setDate(d.getDate()+n); return iso(d); };
const DAY_START_TIME = '08:00';
function timeToMinutes(time:string){const [h,m]=time.split(':').map(Number);return (h||0)*60+(m||0)}
function minutesToTime(total:number){const mins=Math.max(0,Math.min(23*60+55,total));const h=Math.floor(mins/60);const m=mins%60;return `${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}`}
function endTimeOf(a:Pick<Appointment,'time'|'duration'>){return minutesToTime(timeToMinutes(a.time)+Math.max(5,Number(a.duration)||30))}
function timeRange(a:Pick<Appointment,'time'|'duration'>){return `${a.time} - ${endTimeOf(a)}`}
function serviceShort(name:string){
  const n=name.trim();
  if(/^window cleaning$/i.test(n)) return 'Windows';
  if(/conservatory/i.test(n)) return 'Windows+';
  if(/gutter/i.test(n)) return 'Gutters';
  if(/solar/i.test(n)) return 'Solar';
  return n.split(/\s+/)[0]||n;
}
function nextAvailableTime(list:Appointment[], date:string, dayStart=DAY_START_TIME){
  const ends=list.filter(a=>a.date===date&&a.status!=='Cancelled').map(a=>timeToMinutes(a.time)+Math.max(5,Number(a.duration)||30));
  if(!ends.length) return dayStart;
  return minutesToTime(Math.max(...ends));
}
const appointmentDuration=(a:Pick<Appointment,'duration'>)=>Math.max(5,Number(a.duration)||30);
/** After an appointment's time/duration changes, re-pack every later same-day job to follow the previous end. */
function cascadeFollowingAppointments(list:Appointment[], changed:Appointment):Appointment[]{
  const withChanged=list.map(a=>a.id===changed.id?changed:a);
  const day=withChanged
    .filter(a=>a.date===changed.date&&a.status!=='Cancelled'&&isSquareAppointment(a)===isSquareAppointment(changed))
    .sort((a,b)=>timeToMinutes(a.time)-timeToMinutes(b.time)||a.id.localeCompare(b.id));
  const startIdx=day.findIndex(a=>a.id===changed.id);
  if(startIdx<0) return withChanged;
  const shiftedTimes=new Map<string,string>();
  let cursorEnd=timeToMinutes(day[startIdx].time)+appointmentDuration(day[startIdx]);
  for(let i=startIdx+1;i<day.length;i++){
    const job=day[i];
    const nextStart=cursorEnd;
    if(timeToMinutes(job.time)!==nextStart) shiftedTimes.set(job.id, minutesToTime(nextStart));
    cursorEnd=nextStart+appointmentDuration(job);
  }
  return withChanged.map(a=>{
    const time=shiftedTimes.get(a.id);
    return time?{...a,time}:a;
  });
}
/** Push later jobs forward wherever same-day times overlap. */
function packOneCalendar(list:Appointment[], square:boolean):Appointment[]{
  let result=list;
  for(let guard=0;guard<30;guard++){
    let fixed=false;
    const dates=[...new Set(result.filter(a=>a.status!=='Cancelled'&&isSquareAppointment(a)===square).map(a=>a.date))];
    for(const date of dates){
      const day=result.filter(a=>a.date===date&&a.status!=='Cancelled'&&isSquareAppointment(a)===square).sort((a,b)=>timeToMinutes(a.time)-timeToMinutes(b.time)||a.id.localeCompare(b.id));
      for(let i=0;i<day.length-1;i++){
        const end=timeToMinutes(day[i].time)+appointmentDuration(day[i]);
        if(timeToMinutes(day[i+1].time)<end){
          result=cascadeFollowingAppointments(result, day[i]);
          fixed=true;
          break;
        }
      }
      if(fixed) break;
    }
    if(!fixed) break;
  }
  return result;
}
/** Push later jobs forward wherever same-day times overlap. Setmore and Square are packed separately. */
function resolveOverlappingAppointments(list:Appointment[]):Appointment[]{
  return packOneCalendar(packOneCalendar(list, false), true);
}
const starterAppointments: Appointment[] = [
 {id:'a0',customerId:'c3',date:addDays(-4),time:'10:00',duration:25,service:'Window cleaning',price:18,status:'Confirmed',address:'7 Station Road, BR5 3QW',notes:'Missed — rain day',oneOff:false,frequency:4},
 {id:'a0b',customerId:'c1',date:addDays(-2),time:'09:00',duration:30,service:'Window cleaning',price:24,status:'Completed',address:'18 Cedar Avenue, DA15 8AB',oneOff:false,frequency:6},
 {id:'a1',customerId:'c1',date:addDays(0),time:'08:30',duration:30,service:'Window cleaning',price:24,status:'Confirmed',address:'18 Cedar Avenue, DA15 8AB',oneOff:false,frequency:6},
 {id:'a2',customerId:'c2',date:addDays(0),time:'09:30',duration:45,service:'Windows + conservatory',price:32,status:'Confirmed',address:'42 The Drive, DA14 6NX',oneOff:false,frequency:8},
 {id:'a3',customerId:'c3',date:addDays(0),time:'11:00',duration:25,service:'Window cleaning',price:18,status:'Pending',address:'7 Station Road, BR5 3QW',oneOff:false,frequency:4},
 {id:'a4',customerId:'c4',date:addDays(1),time:'08:30',duration:35,service:'Window cleaning',price:28,status:'Confirmed',address:'91 Park Lane, DA5 1AA',oneOff:false,frequency:6},
 {id:'a5',customerId:'c5',date:addDays(1),time:'10:00',duration:30,service:'Window cleaning',price:22,status:'Confirmed',address:'5 Orchard Close, DA16 2RL',oneOff:false,frequency:8},
 {id:'a6',customerId:'c6',date:addDays(2),time:'09:00',duration:60,service:'Windows + conservatory',price:35,status:'Completed',address:'23 High Street, SE9 1AA',oneOff:false,frequency:12},
];
const defaultServices: Service[] = withServiceColors([{name:'Window cleaning',duration:30,price:24},{name:'Windows + conservatory',duration:45,price:38},{name:'Gutter clearing',duration:60,price:65},{name:'Solar panel cleaning',duration:45,price:50}]);
function parseServiceLines(raw: unknown, fallbackService = '', fallbackPrice = 0, fallbackDuration = 30, fallbackFrequency = 6): CustomerServiceLine[] {
  if (Array.isArray(raw)) {
    return raw.map((row: any) => normalizeServiceLine({
      service: String(row?.service || '').trim(),
      price: row?.price,
      duration: row?.duration,
      frequency: row?.frequency,
      oneOff: row?.oneOff,
    }, { price: fallbackPrice, duration: fallbackDuration, frequency: fallbackFrequency })).filter(line => line.service);
  }
  if (typeof raw === 'string' && raw.trim()) {
    try { return parseServiceLines(JSON.parse(raw), fallbackService, fallbackPrice, fallbackDuration, fallbackFrequency); } catch { /* ignore */ }
  }
  if (fallbackService) return [normalizeServiceLine({ service: fallbackService, price: fallbackPrice, duration: fallbackDuration, frequency: fallbackFrequency })];
  return [];
}
function withServiceLines(customer: Customer, lines: CustomerServiceLine[]): Customer {
  const seen = new Set<string>();
  const serviceLines = lines
    .filter(line => line.service)
    .map(line => normalizeServiceLine(line, { frequency: customer.frequency || 6 }))
    .filter(line => {
      const key = line.service.trim().toLowerCase();
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  const primary = serviceLines[0];
  return {
    ...customer,
    serviceLines,
    service: primary?.service ?? '',
    price: primary?.price ?? 0,
    duration: primary?.duration ?? 30,
    frequency: primary && !primary.oneOff ? (primary.frequency || 6) : (customer.frequency || 6),
  };
}
function customerServiceNames(c: Pick<Customer,'service'|'serviceLines'>) {
  // Prefer serviceLines even when empty — [] means Unassigned (history kept).
  const names = (Array.isArray(c.serviceLines)
    ? c.serviceLines.map(l => l.service)
    : [c.service]).map(n => n.trim()).filter(Boolean);
  return [...new Set(names)];
}
function customerHasService(c: Pick<Customer,'service'|'serviceLines'>, serviceName: string) {
  return customerServiceNames(c).includes(serviceName);
}
function customerLineFor(c: Customer, serviceName: string) {
  return c.serviceLines?.find(l => l.service === serviceName)
    ?? (c.service === serviceName ? normalizeServiceLine({ service: c.service, price: c.price, duration: c.duration, frequency: c.frequency || 6 }) : null);
}
const PAST_CUSTOMER_MARKER = '[mpp:past]';
const PHONE2_MARKER_RE = /\[mpp:phone2:([^\]]*)\]/i;
function stripMetaMarkers(notes: string) {
  return String(notes || '')
    .replace(/^\s*\[mpp:past\]\s*/i, '')
    .replace(PHONE2_MARKER_RE, '')
    .replace(/\s+/g, ' ')
    .trim();
}
function extractPhone2FromNotes(notes: string) {
  const m = String(notes || '').match(PHONE2_MARKER_RE);
  return m ? String(m[1] || '').trim() : '';
}
function packCustomerNotes(notes: string, archived: boolean, phone2: string) {
  const body = stripMetaMarkers(notes);
  const parts: string[] = [];
  if (archived) parts.push(PAST_CUSTOMER_MARKER);
  const secondary = String(phone2 || '').trim();
  if (secondary) parts.push(`[mpp:phone2:${secondary}]`);
  if (body) parts.push(body);
  return parts.join(' ') || null;
}
function notesMarkPastCustomer(notes: string) {
  return /^\s*\[mpp:past\]/i.test(String(notes || '')) || /\[mpp:past\]/i.test(String(notes || ''));
}
function addCountryCodeToPhone(value: string): string {
  const raw = String(value || '').trim();
  if (!raw) return '';
  if (raw.startsWith('+')) {
    const digits = raw.replace(/\D+/g, '');
    return digits ? `+${digits}` : '';
  }
  const digits = raw.replace(/\D+/g, '');
  if (!digits) return '';
  if (digits.startsWith('44') && digits.length > 10) return `+${digits}`;
  if (digits.startsWith('0044')) return `+44${digits.slice(4)}`;
  if (digits.startsWith('0')) return `+44${digits.slice(1)}`;
  return `+${digits}`;
}
function normalizeCustomer(c: Partial<Customer> & Pick<Customer,'id'|'name'>, serviceList: Service[] = defaultServices): Customer {
  const legacyService = c.service ?? '';
  const legacyPrice = Number.isFinite(Number(c.price)) ? Number(c.price) : 0;
  const legacyFrequency = Number(c.frequency) || 6;
  const legacyDuration = Number.isFinite(Number(c.duration)) && Number(c.duration) > 0
    ? Number(c.duration)
    : (serviceList.find(s => s.name === legacyService)?.duration ?? 30);
  const serviceLines = parseServiceLines((c as any).serviceLines ?? (c as any).assigned_services, legacyService, legacyPrice, legacyDuration, legacyFrequency);
  const primary = serviceLines[0];
  const rawNotes = c.notes ?? '';
  const archived = Boolean(c.archived) || notesMarkPastCustomer(rawNotes);
  const phone2 = String((c as Customer).phone2 ?? '').trim() || extractPhone2FromNotes(rawNotes);
  return {
    id: c.id,
    name: c.name,
    email: c.email ?? '',
    phone: addCountryCodeToPhone(c.phone ?? ''),
    phone2: addCountryCodeToPhone(phone2),
    address: c.address ?? '',
    town: c.town ?? '',
    postcode: c.postcode ?? '',
    price: primary?.price ?? legacyPrice,
    duration: primary?.duration ?? legacyDuration,
    frequency: primary && !primary.oneOff ? (primary.frequency || legacyFrequency) : legacyFrequency,
    notes: stripMetaMarkers(rawNotes),
    service: primary?.service ?? legacyService,
    serviceLines,
    archived,
    quickfileClientId: c.quickfileClientId==null?null:Number(c.quickfileClientId)||null,
  };
}
/** Cloud is the shared copy. A customer who exists only on this device is kept while that save is still pending. */
function mergeCustomerLists(cloud: Customer[], local: Customer[], keepLocalIds: Set<string>): Customer[] {
  const localById = new Map(local.map(c => [c.id, c]));
  const merged = cloud.map(c => {
    const extra = localById.get(c.id);
    if (!extra || !keepLocalIds.has(c.id)) return c;
    return {
      ...c,
      archived: Boolean(extra.archived) || Boolean(c.archived),
      phone2: extra.phone2 || c.phone2 || '',
      notes: c.notes || extra.notes || '',
      quickfileClientId: extra.quickfileClientId ?? c.quickfileClientId,
    };
  });
  const cloudIds = new Set(cloud.map(c => c.id));
  for (const customer of local) {
    if (!cloudIds.has(customer.id) && keepLocalIds.has(customer.id)) merged.push(customer);
  }
  return merged;
}
const starterPayments: Payment[] = [
 {id:'p1',appointmentId:'a6',amount:35,paidAt:addDays(-1),method:'cash'},
];
function readStore<T>(key:string, fallback:T):T { try { const value=localStorage.getItem(key); return value?JSON.parse(value) as T:fallback; } catch { return fallback; } }
function workspaceKey(base:string, businessId:string|null){return businessId?`${base}_${businessId}`:base;}
function writeWorkspaceStore<T>(base:string, businessId:string|null, value:T){
  const key=workspaceKey(base,businessId);
  const save=(payload:T)=>localStorage.setItem(key, JSON.stringify(payload));
  try { save(value); }
  catch {
    // A full Setmore history can exceed the browser storage quota. Keep the working schedule.
    if(base==='cs_appointments' && Array.isArray(value)){
      const cutoff=shiftIsoDate(addDays(0), -420);
      try { save((value as Appointment[]).filter(a=>a.date>=cutoff) as T); } catch { /* keep the previous cache */ }
    }
  }
}
const SYNC_CHUNK=80;
const PAGE_SIZE=1000;
/** PostgREST returns at most 1000 rows per request. Page until the full table is loaded. */
async function fetchAllRows(
  client: NonNullable<typeof supabase>,
  table: string,
  businessId: string,
  orderBy: string[],
  onPage?: (loaded: number, total: number | null) => void,
): Promise<{data: any[] | null; error: {message: string} | null}> {
  const query=(from: number, to: number, withCount: boolean)=>{
    let request: any=client.from(table).select('*', withCount?{count:'exact'}:undefined).eq('business_id', businessId);
    for(const column of orderBy) request=request.order(column,{ascending:true});
    return request.range(from, to);
  };
  const first=await query(0, PAGE_SIZE-1, true);
  if(first.error) return {data:null, error:first.error};
  const rows: any[]=[...(first.data??[])];
  const total=typeof first.count==='number'?first.count:null;
  onPage?.(rows.length, total);
  if(rows.length<PAGE_SIZE) return {data:rows, error:null};
  const last=total??PAGE_SIZE*80;
  const starts: number[]=[];
  for(let from=PAGE_SIZE; from<last; from+=PAGE_SIZE) starts.push(from);
  const pages: any[][]=new Array(starts.length);
  let cursor=0;
  let loaded=rows.length;
  const worker=async()=>{
    while(cursor<starts.length){
      const index=cursor++;
      const from=starts[index];
      const to=Math.min(from+PAGE_SIZE-1, (total??from+PAGE_SIZE)-1);
      const page=await query(from, to, false);
      if(page.error) throw page.error;
      pages[index]=page.data??[];
      loaded+=pages[index].length;
      onPage?.(total!=null?Math.min(loaded, total):loaded, total);
    }
  };
  try {
    await Promise.all(Array.from({length:Math.min(4, starts.length)}, ()=>worker()));
  } catch(error) {
    const message=error && typeof error==='object' && 'message' in error ? String((error as {message:unknown}).message) : 'Could not load every row';
    return {data:null, error:{message}};
  }
  const seen=new Set(rows.map(row=>row.id).filter(Boolean));
  for(const batch of pages){
    if(!batch?.length) break;
    let added=0;
    for(const row of batch){
      if(row?.id && seen.has(row.id)) continue;
      if(row?.id) seen.add(row.id);
      rows.push(row);
      added+=1;
    }
    onPage?.(rows.length, total);
    if(added===0 || batch.length<PAGE_SIZE) break;
  }
  return {data:rows, error:null};
}
function appointmentSig(a:Pick<Appointment,'customerId'|'date'|'time'|'duration'|'service'|'price'|'status'|'address'|'notes'|'oneOff'|'frequency'|'setmoreBookingId'|'squareBookingId'|'calendarSource'|'quickfileInvoiceId'|'quickfileInvoiceNumber'|'quickfileInvoicedAt'|'missingFromSetmore'|'noShow'>){
  return JSON.stringify([a.customerId,a.date,a.time,a.duration,a.service,a.price,a.status,a.address||'',a.notes||'',Boolean(a.oneOff),a.frequency??null,a.setmoreBookingId||'',a.squareBookingId||'',a.calendarSource||'',a.quickfileInvoiceId??null,a.quickfileInvoiceNumber??null,a.quickfileInvoicedAt??null,Boolean(a.missingFromSetmore),Boolean(a.noShow)]);
}
function paymentSig(p:Payment){return JSON.stringify([p.appointmentId,p.amount,p.paidAt,p.method]);}
function invoicesFromAppointments(list:Appointment[], people:Customer[], pays:Payment[]):InvoiceRecord[]{
  const names=new Map(people.map(c=>[c.id,c.name]));
  const paid=new Map(pays.filter(p=>p.paidAt).map(p=>[p.appointmentId,p]));
  const groups=new Map<number, Appointment[]>();
  for(const appointment of list){
    if(!appointment.quickfileInvoiceId) continue;
    const bucket=groups.get(appointment.quickfileInvoiceId)||[];
    bucket.push(appointment);
    groups.set(appointment.quickfileInvoiceId, bucket);
  }
  const rows:InvoiceRecord[]=[];
  for(const [invoiceId, jobs] of groups){
    jobs.sort((a,b)=>a.time.localeCompare(b.time)||a.id.localeCompare(b.id));
    const first=jobs[0];
    const payment=jobs.map(job=>paid.get(job.id)).find(Boolean);
    const issued=first.quickfileInvoicedAt||`${first.date}T12:00:00.000Z`;
    const amount=jobs.reduce((sum,job)=>sum+(Number(job.price)||0),0);
    rows.push({
      id:crypto.randomUUID(),
      appointmentId:first.id,
      customerName:names.get(first.customerId)||'Customer',
      service:jobs.map(job=>job.service).filter(Boolean).join(', '),
      address:first.address||'',
      jobDate:first.date,
      amount,
      quickfileInvoiceId:invoiceId,
      quickfileInvoiceNumber:first.quickfileInvoiceNumber||null,
      source:invoiceId<0?'local':'quickfile',
      issuedAt:issued,
      dueAt:invoiceDueAt(issued),
      status:payment?'paid':'unpaid',
      paidAt:payment?.paidAt||null,
      paidAmount:payment?amount:null,
      paymentMethod:payment?.method||null,
    });
  }
  return rows;
}
function customerSyncSig(c:Customer){return JSON.stringify([c.name,c.email,c.phone,c.phone2,c.address,c.town,c.postcode,c.price,c.duration,c.frequency,c.notes,c.service,Boolean(c.archived),c.quickfileClientId??null,c.serviceLines]);}
function serviceSyncSig(s:Service){return JSON.stringify([s.name,s.duration,s.price,s.color||'']);}
function sameById<T extends {id:string}>(current:T[], next:T[], sig:(item:T)=>string){
  if(current.length!==next.length) return false;
  const map=new Map(current.map(item=>[item.id, sig(item)]));
  return next.every(item=>map.get(item.id)===sig(item));
}
/** Columns PostgREST rejected (missing migrations) — omitted for the rest of the session. */
const omittedUpsertColumns = new Map<string, Set<string>>();
function stripKnownMissingColumns(table: string, rows: Record<string, unknown>[]) {
  const omit = omittedUpsertColumns.get(table);
  if (!omit?.size) return rows;
  return rows.map(row => {
    const next = { ...row };
    omit.forEach(col => { delete next[col]; });
    return next;
  });
}
function dedupeById(rows: Record<string, unknown>[]): Record<string, unknown>[] {
  const byId = new Map<string, Record<string, unknown>>();
  for (const row of rows) {
    const id = String(row.id ?? '');
    if (!id) continue;
    byId.set(id, row);
  }
  return [...byId.values()];
}
async function upsertInChunks(
  client: NonNullable<typeof supabase>,
  table: string,
  rows: Record<string, unknown>[],
  onConflict: string,
  chunkSize = SYNC_CHUNK,
): Promise<string | null> {
  if (!rows.length) return null;
  const uniqueRows = rows[0] && 'id' in rows[0] ? dedupeById(rows) : rows;
  for (let offset = 0; offset < uniqueRows.length; offset += chunkSize) {
    let attempt = stripKnownMissingColumns(table, uniqueRows.slice(offset, offset + chunkSize));
    let lastError: string | null = null;
    for (let peel = 0; peel < 8; peel++) {
      const { error } = await client.from(table).upsert(attempt, { onConflict });
      if (!error) { lastError = null; break; }
      const code = String(error.code || '');
      lastError = error.message || code || `${table} upsert failed`;
      // 409 = FK / unique conflict. Drop optional address_id, then bisect, then skip bad row.
      if (code === '23503' || code === '23505' || /conflict|foreign key|duplicate key|409/i.test(lastError)) {
        if (attempt.some(row => row.address_id != null)) {
          attempt = attempt.map(row => ({ ...row, address_id: null }));
          continue;
        }
        if (attempt.length > 1) {
          const half = Math.max(1, Math.floor(attempt.length / 2));
          const left = await upsertInChunks(client, table, attempt.slice(0, half), onConflict, half);
          const right = await upsertInChunks(client, table, attempt.slice(half), onConflict, half);
          if (left && right) return `${left} · ${right}`;
          if (left || right) return left || right;
          lastError = null;
          break;
        }
        // Single conflicting row — skip so the rest of the sync can finish.
        lastError = null;
        break;
      }
      if (/timeout|57014/i.test(lastError) && attempt.length > 10) {
        const half = Math.max(10, Math.floor(attempt.length / 2));
        const left = await upsertInChunks(client, table, attempt.slice(0, half), onConflict, half);
        if (left) return left;
        const right = await upsertInChunks(client, table, attempt.slice(half), onConflict, half);
        if (right) return right;
        lastError = null;
        break;
      }
      const col = String(lastError).match(/'([^']+)' column/i)?.[1];
      if (!col || attempt.every(row => !(col in row))) break;
      if (!omittedUpsertColumns.has(table)) omittedUpsertColumns.set(table, new Set());
      omittedUpsertColumns.get(table)!.add(col);
      attempt = attempt.map(row => {
        const next = { ...row };
        delete next[col];
        return next;
      });
    }
    if (lastError) return lastError;
  }
  return null;
}
function readWorkspaceStore<T>(base:string, businessId:string|null, fallback:T):T {
  const scoped=readStore(workspaceKey(base,businessId), null as T|null);
  if(scoped!=null) return scoped;
  // Migrate older unscoped keys into the business-scoped cache once.
  if(businessId){
    const legacy=readStore(base, null as T|null);
    if(legacy!=null){
      writeWorkspaceStore(base, businessId, legacy);
      return legacy;
    }
  }
  return fallback;
}
function mergeById<T extends {id:string}>(primary:T[], secondary:T[]):T[]{
  const map=new Map<string,T>();
  secondary.forEach(item=>map.set(item.id,item));
  primary.forEach(item=>map.set(item.id,item));
  return Array.from(map.values());
}
/** After a successful cloud read, another device's delete stays deleted. This device keeps only visits still waiting to upload. */
function resolveAppointmentsLoad(cloud:Appointment[], local:Appointment[], keepLocalIds:Set<string>):Appointment[]{
  const localById=new Map(local.map(a=>[a.id, a]));
  const kept=cloud.map(a=>keepLocalIds.has(a.id)&&localById.has(a.id)?localById.get(a.id)!:a);
  const cloudIds=new Set(cloud.map(a=>a.id));
  for(const appointment of local){
    if(!cloudIds.has(appointment.id)&&keepLocalIds.has(appointment.id)) kept.push(appointment);
  }
  return kept;
}
function appointmentIdentity(a:Pick<Appointment,'customerId'|'date'|'time'|'service'|'squareBookingId'|'calendarSource'>){
  const source=isSquareAppointment(a)?'square':'setmore';
  return `${source}|${a.customerId}|${a.date}|${a.time}|${a.service.trim().toLowerCase()}`;
}
/** Repeated Setmore imports inserted the same job under new ids. Keep one copy. */
function dedupeAppointments(list:Appointment[], payments:Payment[], preferredIds:Set<string>){
  const paidIds=new Set(payments.filter(p=>p.paidAt).map(p=>p.appointmentId));
  const score=(a:Appointment)=>(paidIds.has(a.id)?16:0)+(preferredIds.has(a.id)?8:0)+(a.quickfileInvoiceId?4:0)+(a.status!=='Cancelled'?2:0);
  const byKey=new Map<string, Appointment>();
  const replaced=new Map<string, string>();
  for(const appointment of list){
    const key=appointmentIdentity(appointment);
    const prev=byKey.get(key);
    if(!prev){ byKey.set(key, appointment); continue; }
    const winner=score(appointment)>score(prev)?appointment:prev;
    const loser=winner===appointment?prev:appointment;
    byKey.set(key, {
      ...winner,
      setmoreBookingId:winner.setmoreBookingId||loser.setmoreBookingId,
      squareBookingId:winner.squareBookingId||loser.squareBookingId,
      calendarSource:winner.calendarSource||loser.calendarSource,
      quickfileInvoiceId:winner.quickfileInvoiceId||loser.quickfileInvoiceId,
      quickfileInvoiceNumber:winner.quickfileInvoiceNumber||loser.quickfileInvoiceNumber,
      quickfileInvoicedAt:winner.quickfileInvoicedAt||loser.quickfileInvoicedAt,
      missingFromSetmore:Boolean(winner.missingFromSetmore||loser.missingFromSetmore),
      noShow:Boolean(winner.noShow||loser.noShow),
      status:(winner.quickfileInvoiceId||loser.quickfileInvoiceId)?'Completed':winner.status,
    });
    replaced.set(loser.id, winner.id);
  }
  const kept=new Set([...byKey.values()].map(a=>a.id));
  const resolveId=(id:string)=>{
    const seen=new Set<string>();
    let current=id;
    while(replaced.has(current)&&!seen.has(current)){ seen.add(current); current=replaced.get(current)!; }
    return kept.has(current)?current:id;
  };
  const paymentByAppointment=new Map<string, Payment>();
  for(const payment of payments){
    const appointmentId=resolveId(payment.appointmentId);
    const next=appointmentId===payment.appointmentId?payment:{...payment,appointmentId};
    const prev=paymentByAppointment.get(appointmentId);
    if(!prev||(!prev.paidAt&&next.paidAt)||next.amount>prev.amount) paymentByAppointment.set(appointmentId, next);
  }
  return {appointments:[...byKey.values()], payments:[...paymentByAppointment.values()], removedIds:[...replaced.keys()]};
}
function periodRange(period: 'week' | 'month' | 'year', anchor = new Date()){
  const end = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate());
  const start = new Date(end);
  if(period==='week'){ start.setDate(end.getDate()-((end.getDay()+6)%7)); }
  else if(period==='month'){ start.setDate(1); }
  else { start.setMonth(0,1); }
  return { start: iso(start), end: iso(end) };
}
function financePeriodRange(period: FinancePeriod, anchorIso: string){
  const anchor = new Date(`${anchorIso}T12:00:00`);
  const start = new Date(anchor);
  const end = new Date(anchor);
  if(period==='week'){
    start.setDate(anchor.getDate()-((anchor.getDay()+6)%7));
    end.setTime(start.getTime());
    end.setDate(start.getDate()+6);
  }else if(period==='month'){
    start.setDate(1);
    end.setMonth(anchor.getMonth()+1, 0);
  }else if(period==='quarter'){
    const quarterStart = Math.floor(anchor.getMonth()/3)*3;
    start.setMonth(quarterStart, 1);
    end.setMonth(quarterStart+3, 0);
  }else{
    start.setMonth(0, 1);
    end.setMonth(11, 31);
  }
  return { start: iso(start), end: iso(end) };
}
function shiftFinanceAnchor(anchorIso: string, period: FinancePeriod, delta: number){
  const date = new Date(`${anchorIso}T12:00:00`);
  if(period==='week') date.setDate(date.getDate()+7*delta);
  else if(period==='month') date.setMonth(date.getMonth()+delta);
  else if(period==='quarter') date.setMonth(date.getMonth()+3*delta);
  else date.setFullYear(date.getFullYear()+delta);
  return iso(date);
}
function currentTaxYearStart(todayIso: string){
  const date = new Date(`${todayIso}T12:00:00`);
  const year = date.getMonth() > 3 || (date.getMonth() === 3 && date.getDate() >= 6) ? date.getFullYear() : date.getFullYear() - 1;
  return `${year}-04-06`;
}
function financePeriodTitle(period: FinancePeriod, start: string){
  const date = new Date(`${start}T12:00:00`);
  if(period==='year') return String(date.getFullYear());
  if(period==='quarter') return `Q${Math.floor(date.getMonth()/3)+1} ${date.getFullYear()}`;
  if(period==='month') return date.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
  return `${dateLabel(start)} – ${dateLabel(shiftIsoDate(start, 6))}`;
}
function financeTabKey(businessId:string|null){return businessId?`cs_finance_tab_${businessId}`:'cs_finance_tab';}
function serviceMapKey(businessId: string | null){return businessId?`cs_customer_services_${businessId}`:'cs_customer_services';}
function readServiceMap(businessId: string | null): Record<string, CustomerServiceLine[] | string> { return readStore(serviceMapKey(businessId), {} as Record<string, CustomerServiceLine[] | string>); }
function writeServiceMap(businessId: string | null, map: Record<string, CustomerServiceLine[] | string>){ localStorage.setItem(serviceMapKey(businessId), JSON.stringify(map)); }
function applyServiceMap(list: Customer[], businessId: string | null): Customer[] {
  const map = readServiceMap(businessId);
  return list.map(c => {
    const stored = map[c.id];
    if (!stored) return c;
    if (typeof stored === 'string') {
      return withServiceLines(c, stored ? [normalizeServiceLine({ service: stored, price: c.price || 0, duration: c.duration || 30, frequency: c.frequency || 6 })] : c.serviceLines);
    }
    return withServiceLines(c, stored);
  });
}
function persistCustomerServices(list: Customer[], businessId: string | null){
  const map: Record<string, CustomerServiceLine[]> = {};
  list.forEach(c => { if (c.serviceLines?.length) map[c.id] = c.serviceLines; else if (c.service) map[c.id] = [normalizeServiceLine({ service: c.service, price: c.price, duration: c.duration, frequency: c.frequency || 6 })]; });
  writeServiceMap(businessId, map);
}
function money(n:number){return new Intl.NumberFormat('en-GB',{style:'currency',currency:'GBP',maximumFractionDigits:2}).format(n)}
function dateLabel(date:string){const d=new Date(date+'T12:00:00');if(Number.isNaN(d.getTime()))return date;return `${String(d.getDate()).padStart(2,'0')}/${String(d.getMonth()+1).padStart(2,'0')}/${d.getFullYear()}`;}
function formatDateTime(value:string){
  const d=new Date(value);
  if(Number.isNaN(d.getTime())) return value;
  const date=`${String(d.getDate()).padStart(2,'0')}/${String(d.getMonth()+1).padStart(2,'0')}/${d.getFullYear()}`;
  const time=`${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`;
  return `${date} ${time}`;
}
const SETMORE_IMPORT_HISTORY_LIMIT=30;
function setmoreImportKey(businessId:string|null){return businessId?`cs_setmore_last_import_${businessId}`:'cs_setmore_last_import';}
function setmoreImportHistoryKey(businessId:string|null){return businessId?`cs_setmore_import_history_${businessId}`:'cs_setmore_import_history';}
function normalizeSetmoreImportEntry(value:Partial<SetmoreLastImport>|null|undefined):SetmoreLastImport|null{
  if(!value?.importedAt) return null;
  return {
    id:value.id||`legacy-${value.importedAt}`,
    importedAt:value.importedAt,
    fileName:value.fileName||'Setmore file',
    fileModifiedAt:value.fileModifiedAt??null,
    coverageFrom:value.coverageFrom??null,
    coverageTo:value.coverageTo??null,
    summaryLine:value.summaryLine||'',
    detectedHeaders:Array.isArray(value.detectedHeaders)?value.detectedHeaders:undefined,
    rowsWithSchedule:typeof value.rowsWithSchedule==='number'?value.rowsWithSchedule:undefined,
    rowsCustomerOnly:typeof value.rowsCustomerOnly==='number'?value.rowsCustomerOnly:undefined,
    fileKind:value.fileKind||undefined,
    sheetName:value.sheetName??undefined,
    sample:Array.isArray(value.sample)?value.sample:undefined,
  };
}
function readSetmoreImportHistory(businessId:string|null):SetmoreLastImport[]{
  try{
    const historyRaw=localStorage.getItem(setmoreImportHistoryKey(businessId));
    if(historyRaw){
      const parsed=JSON.parse(historyRaw) as SetmoreLastImport[];
      if(Array.isArray(parsed)){
        return parsed.map(normalizeSetmoreImportEntry).filter((entry):entry is SetmoreLastImport=>Boolean(entry));
      }
    }
    // Migrate older single "last import" records into history.
    const legacyRaw=localStorage.getItem(setmoreImportKey(businessId));
    if(!legacyRaw) return [];
    const legacy=normalizeSetmoreImportEntry(JSON.parse(legacyRaw) as SetmoreLastImport);
    return legacy?[legacy]:[];
  }catch{ return []; }
}
function writeSetmoreImportHistory(businessId:string|null, history:SetmoreLastImport[]){
  const trimmed=history.slice(0,SETMORE_IMPORT_HISTORY_LIMIT);
  localStorage.setItem(setmoreImportHistoryKey(businessId), JSON.stringify(trimmed));
  if(trimmed[0]) localStorage.setItem(setmoreImportKey(businessId), JSON.stringify(trimmed[0]));
  else localStorage.removeItem(setmoreImportKey(businessId));
}
function plannedSetmoreKey(businessId:string|null){return businessId?`cs_setmore_planned_${businessId}`:'cs_setmore_planned';}
function readPlannedSetmore(businessId:string|null):string[]{
  try{
    const raw=localStorage.getItem(plannedSetmoreKey(businessId));
    const parsed=raw?JSON.parse(raw):[];
    return Array.isArray(parsed)?parsed.filter((id):id is string=>typeof id==='string'):[];
  }catch{return [];}
}
function writePlannedSetmore(businessId:string|null, ids:string[]){localStorage.setItem(plannedSetmoreKey(businessId), JSON.stringify(ids));}
function heldSetmoreKey(businessId:string|null){return businessId?`cs_setmore_hold_${businessId}`:'cs_setmore_hold';}
function readHeldSetmore(businessId:string|null):string[]{
  try{
    const raw=localStorage.getItem(heldSetmoreKey(businessId));
    const parsed=raw?JSON.parse(raw):[];
    return Array.isArray(parsed)?parsed.filter((id):id is string=>typeof id==='string'):[];
  }catch{return [];}
}
function writeHeldSetmore(businessId:string|null, ids:string[]){localStorage.setItem(heldSetmoreKey(businessId), JSON.stringify(ids));}
function sameServiceName(a:string,b:string){
  return a.trim().toLowerCase()===b.trim().toLowerCase();
}
function mainServiceLine(customer:Pick<Customer,'service'|'serviceLines'>, mainService:string){
  if(!mainService) return null;
  return (customer.serviceLines||[]).find(line=>line.service&&sameServiceName(line.service,mainService))??null;
}
/** Countdown cycles follow the main service only. Extra services stay off this list even when they repeat. */
function customerPlanCycles(customer:Pick<Customer,'frequency'|'service'|'serviceLines'>, mainService:string):number[]{
  const line=mainServiceLine(customer,mainService);
  if(line){
    if(line.oneOff) return [];
    const week=Number(line.frequency)||6;
    return (CYCLE_WEEKS as readonly number[]).includes(week)?[week]:[];
  }
  const lines=customer.serviceLines||[];
  if(lines.length) return [];
  if(customer.service&&mainService&&!sameServiceName(customer.service,mainService)) return [];
  const week=Number(customer.frequency)||6;
  return (CYCLE_WEEKS as readonly number[]).includes(week)?[week]:[];
}
function customerOnMainPlan(customer:Pick<Customer,'service'|'serviceLines'>, mainService:string){
  const line=mainServiceLine(customer,mainService);
  if(line) return !line.oneOff;
  const lines=customer.serviceLines||[];
  if(lines.length) return false;
  return !customer.service||!mainService||sameServiceName(customer.service,mainService);
}
function planCycleLabel(weeks:number[]){
  if(!weeks.length) return 'One-off';
  if(weeks.length===1) return `Every ${weeks[0]} weeks`;
  return weeks.map(week=>`${week}w`).join(' · ');
}
function prependSetmoreImportHistory(businessId:string|null, entry:SetmoreLastImport):SetmoreLastImport[]{
  const next=[entry,...readSetmoreImportHistory(businessId).filter(item=>item.id!==entry.id)].slice(0,SETMORE_IMPORT_HISTORY_LIMIT);
  writeSetmoreImportHistory(businessId, next);
  return next;
}
function initials(name:string){return name.split(' ').map(s=>s[0]).slice(0,2).join('').toUpperCase()}
const nav = [{id:'Schedule',icon:CalendarDays},{id:'Quote',icon:Calculator},{id:'Customers',icon:Users},{id:'Services & pricing',icon:Wrench}];
type DashboardProps = { businessId: string | null; businessName?: string; userEmail?: string; onSignOut?: () => void };

export default function DashboardApp({ businessId, businessName, userEmail, onSignOut }: DashboardProps){
 const [customers,setCustomers]=useState<Customer[]>(()=>{
  const fallback=businessId?[] as Customer[]:starterCustomers;
  const raw=readWorkspaceStore('cs_customers', businessId, fallback) as Customer[];
  return applyServiceMap(raw.map(c=>normalizeCustomer({...c,service:c.service??''})), businessId);
 });
 const [appointments,setAppointments]=useState<Appointment[]>(()=>resolveOverlappingAppointments(readWorkspaceStore('cs_appointments', businessId, businessId?[]:starterAppointments)));
 const [payments,setPayments]=useState<Payment[]>(()=>readWorkspaceStore('cs_payments', businessId, businessId?[]:starterPayments));
 const [services,setServices]=useState<Service[]>(()=>withServiceColors(readWorkspaceStore('cs_services', businessId, defaultServices)));
 const [settings,setSettings]=useState<BusinessSettings>(()=>{const saved=readStore('cs_settings',defaultSettings);return {...defaultSettings,...saved,name:businessName||saved.name||defaultSettings.name,mainService:saved.mainService||defaultSettings.mainService,calendarSource:saved.calendarSource==='square'?'square':'setmore'};});
 const [remoteReady,setRemoteReady]=useState(!businessId); const [remoteError,setRemoteError]=useState(''); const [loadProgress,setLoadProgress]=useState(''); const [cloudStatus,setCloudStatus]=useState(businessId?'Connecting to Supabase…':'Demo mode'); const syncQueue=useRef<Promise<void>>(Promise.resolve()); const appointmentsRef=useRef(appointments); appointmentsRef.current=appointments; const customersRef=useRef(customers); customersRef.current=customers; const paymentsRef=useRef(payments); paymentsRef.current=payments; const servicesRef=useRef(services); servicesRef.current=services; const remoteReadyRef=useRef(remoteReady); remoteReadyRef.current=remoteReady; const syncedAppointmentSig=useRef(new Map<string,string>()); const syncedPaymentSig=useRef(new Map<string,string>()); const syncedCustomerIds=useRef(new Set<string>());
 const setmoreFileRef=useRef<HTMLInputElement>(null);
 const quickFileReady=useRef(false);
 const [page,setPage]=useState('Schedule'); const [search,setSearch]=useState(''); const [showAdd,setShowAdd]=useState(false); const [editingAppointment,setEditingAppointment]=useState<Appointment|null>(null); const [scheduleCustomerId,setScheduleCustomerId]=useState<string|null>(null); const [scheduleDate,setScheduleDate]=useState(addDays(0)); const [scheduleFormKey,setScheduleFormKey]=useState(0); const [showCustomer,setShowCustomer]=useState(false); const [editingCustomer,setEditingCustomer]=useState<Customer|null>(null); const [customerHistoryPeriod,setCustomerHistoryPeriod]=useState<'week'|'month'|'year'|'all'>('year'); const [showServiceForm,setShowServiceForm]=useState(false); const [editingService,setEditingService]=useState<Service|null>(null); const [selectedService,setSelectedService]=useState<string|null>(null); const [menuOpen,setMenuOpen]=useState(false); const [navExpanded,setNavExpanded]=useState(false); const [notice,setNotice]=useState(''); const [importingSetmore,setImportingSetmore]=useState(false); const [setmoreImportHistory,setSetmoreImportHistory]=useState<SetmoreLastImport[]>(()=>readSetmoreImportHistory(businessId)); const [selectedSetmoreImportId,setSelectedSetmoreImportId]=useState<string|null>(()=>readSetmoreImportHistory(businessId)[0]?.id??null); const selectedSetmoreImport=setmoreImportHistory.find(entry=>entry.id===selectedSetmoreImportId)??setmoreImportHistory[0]??null; const lastSetmoreImport=setmoreImportHistory[0]??null; const [planOpen,setPlanOpen]=useState(false); const [calendarMode,setCalendarMode]=useState<'Day'|'Week'|'Month'>(()=>typeof window!=='undefined'&&window.matchMedia('(max-width:720px)').matches?'Day':'Week'); const [selectedDate,setSelectedDate]=useState(addDays(0)); const [dayPanelOpen,setDayPanelOpen]=useState(false); const [customerFilter,setCustomerFilter]=useState('All customers'); const [customerListMode,setCustomerListMode]=useState<'Active'|'Past'>('Active'); const [selectedCustomerIds,setSelectedCustomerIds]=useState<string[]>([]); const [deletingCustomers,setDeletingCustomers]=useState(false); const [serviceFilter,setServiceFilter]=useState('All services'); const [financePeriod,setFinancePeriod]=useState<FinancePeriod>('week'); const [financeAnchor,setFinanceAnchor]=useState(()=>addDays(0)); const [payFrom,setPayFrom]=useState(()=>currentTaxYearStart(addDays(0))); const [payTo,setPayTo]=useState(()=>addDays(0));
 const [clientMessageAppointment,setClientMessageAppointment]=useState<Appointment|null>(null);
 const [clientMessageText,setClientMessageText]=useState('');
 const [showMessageSettings,setShowMessageSettings]=useState(false);
 const [quickFile,setQuickFile]=useState<QuickFileConnection>(()=>readQuickFileConnection(businessId));
 const [savedWebhook,setSavedWebhook]=useState(()=>{const conn=readQuickFileConnection(businessId);return {accNumber:conn.accNumber.trim(),webhookSecret:conn.webhookSecret.trim()};});
 const [square,setSquare]=useState<SquareConnection>(()=>readSquareConnection(businessId));
 const [squareLocations,setSquareLocations]=useState<SquareLocation[]>([]);
 const [squareBusy,setSquareBusy]=useState(false);
 const [syncingSquare,setSyncingSquare]=useState(false);
 const [copyingSetmoreToSquare,setCopyingSetmoreToSquare]=useState(false);
 const [copySetmoreFrom,setCopySetmoreFrom]=useState(()=>addDays(0));
 const [copySetmoreTo,setCopySetmoreTo]=useState(()=>addDays(30));
  const [financeSource,setFinanceSource]=useState<CalendarSource>(()=>settings.calendarSource==='square'?'square':'setmore');
  const [financeTab,setFinanceTab]=useState<FinanceTab>(()=>{try{const saved=localStorage.getItem(financeTabKey(businessId));if(saved==='overview'||saved==='collect'||saved==='paid'||saved==='gaps'||saved==='tax')return saved;}catch{}return 'overview';});
  useEffect(()=>{try{localStorage.setItem(financeTabKey(businessId), financeTab);}catch{}},[businessId, financeTab]);
 const [attachInvoiceTwin,setAttachInvoiceTwin]=useState(true);
 const [quickFileBusy,setQuickFileBusy]=useState(false); const [checkingQuickFile,setCheckingQuickFile]=useState(false);
 const [invoicingAppointmentId,setInvoicingAppointmentId]=useState<string|null>(null);
 const [invoiceChoiceId,setInvoiceChoiceId]=useState<string|null>(null);
 const [invoiceChoiceKeys,setInvoiceChoiceKeys]=useState<string[]>([]);
 const [existingInvoiceNumber,setExistingInvoiceNumber]=useState('');
 const [showExistingInvoice,setShowExistingInvoice]=useState(false);
 const [dayInvoiceOpen,setDayInvoiceOpen]=useState(false);
 const [dayInvoiceDate,setDayInvoiceDate]=useState('');
 const [dayInvoiceKeys,setDayInvoiceKeys]=useState<string[]>([]);
 const [dayInvoiceBusy,setDayInvoiceBusy]=useState(false);
 const [dayInvoiceCombine,setDayInvoiceCombine]=useState(true);
 const [plannedSetmoreIds,setPlannedSetmoreIds]=useState<string[]>(()=>readPlannedSetmore(businessId));
 const [heldSetmoreIds,setHeldSetmoreIds]=useState<string[]>(()=>readHeldSetmore(businessId));
 const heldSetmoreIdsRef=useRef(heldSetmoreIds); heldSetmoreIdsRef.current=heldSetmoreIds;
 const heldWatchReady=useRef(false);
 const [planCycle,setPlanCycle]=useState<PlanCycle>('all');
 const [planSearch,setPlanSearch]=useState('');
 const [showPlannedSetmore,setShowPlannedSetmore]=useState(false);
 const [invoices,setInvoices]=useState<InvoiceRecord[]>(()=>readInvoiceCache(businessId));
 const [invoiceNotice,setInvoiceNotice]=useState('');
 const [windowQuotes,setWindowQuotes]=useState<StoredQuote[]>(()=>readQuoteCache(businessId));
 const [priceRevisions,setPriceRevisions]=useState<PriceRevision[]>(()=>readRevisionCache(businessId));
 useEffect(()=>{
  if(!businessId) return;
  let cancelled=false;
  void (async()=>{
    const [loadedQuotes, loadedRevisions]=await Promise.all([loadWindowQuotes(businessId), loadPriceRevisions(businessId)]);
    if(cancelled) return;
    setWindowQuotes(loadedQuotes.quotes);
    setPriceRevisions(loadedRevisions.revisions);
    if(loadedQuotes.unavailable||loadedRevisions.unavailable) setNotice('Run supabase/migrations/012_window_quotes.sql in the Supabase SQL editor so window quotes and price dates are kept for every device.');
  })();
  return ()=>{cancelled=true;};
 },[businessId]);
 const pendingCloudDeletes=useRef<string[]>([]);
 const pendingCustomerDeletes=useRef<string[]>([]);
 const squareRef=useRef(square); squareRef.current=square;
 const showAddRef=useRef(showAdd); showAddRef.current=showAdd;
 const invoicesRef=useRef(invoices); invoicesRef.current=invoices;
 const squarePushQueue=useRef<Promise<void>>(Promise.resolve());
 const squareSyncingRef=useRef(false);
 const squareEditBaseline=useRef<Appointment[]|null>(null);
 const squareBookingIds=useRef(new Map<string,string>());
 const squareRecentBookingIds=useRef(new Map<string,number>());
 const squareQuietError=useRef('');
 function rememberSquareBooking(appointmentId:string, bookingId:string){
  squareBookingIds.current.set(appointmentId, bookingId);
  squareRecentBookingIds.current.set(bookingId, Date.now());
 }
 function retainedSquareBookingIds(){
  const cutoff=Date.now()-5*60*1000;
  const ids:string[]=[];
  for(const [bookingId, at] of squareRecentBookingIds.current){
    if(at>=cutoff) ids.push(bookingId);
    else squareRecentBookingIds.current.delete(bookingId);
  }
  return ids;
 }
 // When signed in, wait until Supabase hydration finishes before writing cache —
 // otherwise an empty first paint can wipe a good local backup.
 useEffect(()=>{
  if(businessId&&!remoteReady) return;
  writeWorkspaceStore('cs_customers',businessId,customers);
  persistCustomerServices(customers,businessId);
 },[customers,businessId,remoteReady]);
 useEffect(()=>{
  if(businessId&&!remoteReady) return;
  // Never persist an empty appointment list over a non-empty backup.
  if(appointments.length===0){
    const existing=readWorkspaceStore('cs_appointments', businessId, [] as Appointment[]);
    if(existing.length>0) return;
  }
  writeWorkspaceStore('cs_appointments',businessId,appointments);
 },[appointments,businessId,remoteReady]);
 useEffect(()=>{
  if(businessId&&!remoteReady) return;
  writeWorkspaceStore('cs_payments',businessId,payments);
 },[payments,businessId,remoteReady]);
 useEffect(()=>{
  if(businessId&&!remoteReady) return;
  writeWorkspaceStore('cs_services',businessId,services);
 },[services,businessId,remoteReady]);
 useEffect(()=>{localStorage.setItem('cs_settings',JSON.stringify(settings));},[settings]);
 useEffect(()=>{ if(businessName) setSettings(s=>({...s,name:businessName})); },[businessName]);
 useEffect(()=>{ const history=readSetmoreImportHistory(businessId); setSetmoreImportHistory(history); setSelectedSetmoreImportId(history[0]?.id??null); const conn=readQuickFileConnection(businessId); setQuickFile(conn); setSavedWebhook({accNumber:conn.accNumber.trim(),webhookSecret:conn.webhookSecret.trim()}); setSquare(readSquareConnection(businessId)); },[businessId]);
 useEffect(()=>{ writeQuickFileConnection(businessId, {...quickFile,accNumber:savedWebhook.accNumber,webhookSecret:savedWebhook.webhookSecret}); },[quickFile,businessId,savedWebhook]);
 useEffect(()=>{ writeSquareConnection(businessId, square); },[square,businessId]);
 useEffect(()=>{
  if(!businessId||!supabase){ quickFileReady.current=true; return; }
  const client=supabase;
  let cancelled=false;
  quickFileReady.current=false;
  void (async()=>{
    const loaded=await loadQuickFileIntegration(client, businessId);
    if(cancelled) return;
    const local=readQuickFileConnection(businessId);
    if(loaded.error){ quickFileReady.current=true; return; }
    if(loaded.status==='connected'&&loaded.connection){
      const cloudAt=Date.parse(loaded.connection.connectedAt||'')||0;
      const localAt=Date.parse(local.connectedAt||'')||0;
      if(!isQuickFileConnected(local)||cloudAt>=localAt){ setQuickFile(loaded.connection); setSavedWebhook({accNumber:loaded.connection.accNumber.trim(),webhookSecret:loaded.connection.webhookSecret.trim()}); }
      else void saveQuickFileIntegration(client, businessId, local);
    }else if(loaded.status==='disconnected'){
      const localAt=Date.parse(local.connectedAt||'')||0;
      const clearedAt=Date.parse(loaded.updatedAt||'')||0;
      if(isQuickFileConnected(local)&&localAt>clearedAt) void saveQuickFileIntegration(client, businessId, local);
      else if(isQuickFileConnected(local)) setQuickFile(current=>({...current,apiKey:'',connectedAt:null}));
    }else if(isQuickFileConnected(local)){
      void saveQuickFileIntegration(client, businessId, local);
    }
    quickFileReady.current=true;
  })();
  return ()=>{ cancelled=true; };
 },[businessId]);
 useEffect(()=>{
  if(!businessId||!supabase||!quickFileReady.current||!isQuickFileConnected(quickFile)) return;
  const client=supabase;
  const persisted={...quickFile,accNumber:savedWebhook.accNumber,webhookSecret:savedWebhook.webhookSecret};
  const handle=window.setTimeout(()=>{ void saveQuickFileIntegration(client, businessId, persisted); },500);
  return ()=>{ window.clearTimeout(handle); };
 },[quickFile,businessId,savedWebhook]);
 useEffect(()=>{ if(businessId&&!remoteReady) return; writeInvoiceCache(businessId, invoices); },[invoices,businessId,remoteReady]);
 useEffect(()=>{
  if(!remoteReady||!invoices.length||!appointments.length) return;
  const settled=settleInvoicedVisits(appointments, invoices, id=>customers.find(customer=>customer.id===id)?.name||'');
  if(settled.removedIds.length) pendingCloudDeletes.current.push(...settled.removedIds.filter(id=>!pendingCloudDeletes.current.includes(id)));
  if(settled.appointments!==appointments) setAppointments(settled.appointments);
  if(settled.invoices!==invoices){
    setInvoices(settled.invoices);
    if(businessId&&supabase) void saveInvoices(supabase, businessId, settled.invoices.filter(row=>{
      const previous=invoices.find(invoice=>invoice.quickfileInvoiceId===row.quickfileInvoiceId);
      return !previous||previous.appointmentId!==row.appointmentId||previous.customerName!==row.customerName;
    }));
  }
  if(settled.removedLocalInvoiceIds.length&&businessId&&supabase){
    void supabase.from('invoices').delete().eq('business_id', businessId).in('quickfile_invoice_id', settled.removedLocalInvoiceIds);
  }
 },[appointments,invoices,customers,remoteReady,businessId]);
 const orphanInvoiceSync=useRef(false);
 useEffect(()=>{
  if(!remoteReady||!businessId||!supabase||!isQuickFileConnected(quickFile)||orphanInvoiceSync.current) return;
  const orphans=invoicesNeedingQuickFileIdentity(appointments, invoices, id=>customers.find(customer=>customer.id===id)?.name||'');
  orphanInvoiceSync.current=true;
  if(!orphans.length) return;
  const client=supabase;
  void (async()=>{
    try{
      const found=await checkQuickFileInvoices(quickFile, orphans.map(row=>row.quickfileInvoiceId));
      const byId=new Map(found.invoices.map(item=>[item.invoiceId, item]));
      let changed:InvoiceRecord[]=[];
      setInvoices(current=>{
        const next=current.map(row=>{
          const item=byId.get(row.quickfileInvoiceId);
          if(!item) return row;
          const paid=item.state==='paid';
          return {
            ...row,
            customerName:item.clientName||row.customerName,
            address:item.address||row.address,
            amount:item.total??row.amount,
            status:item.state==='void'?'void' as const:paid?'paid' as const:row.status,
            paidAmount:paid?(item.paidAmount??item.total??row.amount):row.paidAmount,
            paidAt:paid?(item.paidAt||row.paidAt):row.paidAt,
            paymentMethod:paid?(row.paymentMethod||'quickfile'):row.paymentMethod,
          };
        });
        changed=next.filter(row=>{
          const previous=current.find(invoice=>invoice.quickfileInvoiceId===row.quickfileInvoiceId);
          return Boolean(previous&&(previous.customerName!==row.customerName||previous.address!==row.address||previous.amount!==row.amount||previous.status!==row.status||previous.paidAmount!==row.paidAmount));
        });
        return changed.length?next:current;
      });
      if(!changed.length) return;
      const saveError=await saveInvoices(client, businessId, changed);
      if(saveError) flash('QuickFile invoice details could not be saved: '+saveError);
    }catch{
      orphanInvoiceSync.current=false;
    }
  })();
 },[remoteReady,businessId,quickFile,invoices,appointments,customers]);
 useEffect(()=>{document.body.style.overflow=menuOpen?'hidden':'';return()=>{document.body.style.overflow='';};},[menuOpen]);
 useEffect(()=>{
  if(!businessId || !supabase){setRemoteReady(true);return;}
  const client=supabase;
  let cancelled=false;
  let ticket=0;
  const load=async(background:boolean)=>{
   const mine=++ticket;
   if(!background){setRemoteReady(false); setRemoteError(''); setLoadProgress(''); setCloudStatus('Loading your workspace…');}
   else setCloudStatus('Checking for updates…');
   try {
    const [customerResult,addressResult,appointmentResult,serviceResult,paymentResult]=await Promise.all([
     fetchAllRows(client,'customers',businessId,['full_name','id']),
     fetchAllRows(client,'customer_addresses',businessId,['id']),
     fetchAllRows(client,'appointments',businessId,['starts_at','id'],(loaded,total)=>{
      if(cancelled||mine!==ticket) return;
      setLoadProgress(total!=null?`Loading appointments ${loaded.toLocaleString('en-GB')} / ${total.toLocaleString('en-GB')}`:`Loading appointments ${loaded.toLocaleString('en-GB')}`);
     }),
     fetchAllRows(client,'services',businessId,['name','id']),
     fetchAllRows(client,'payments',businessId,['id'])
    ]);
    const failure=customerResult.error||addressResult.error||appointmentResult.error||serviceResult.error||paymentResult.error;
    if(failure) throw new Error(failure.message);
    if(cancelled||mine!==ticket)return;
    const addresses=(addressResult.data??[]) as Array<{id:string;customer_id:string;address_line_1:string;town:string|null;postcode:string;access_notes:string|null}>;
    const loadedCustomers:Customer[]=applyServiceMap((customerResult.data??[]).map((r:any)=>{const a=addresses.find(x=>x.customer_id===r.id);return normalizeCustomer({id:r.id,name:r.full_name,email:r.email??'',phone:r.phone??'',phone2:r.phone_secondary??'',address:a?.address_line_1??'',town:a?.town??'',postcode:a?.postcode??'',price:Number(r.standard_price??0),duration:Number(r.service_duration_minutes||0),frequency:Number(r.frequency_weeks??6),notes:r.notes??a?.access_notes??'',service:r.preferred_service??'',serviceLines:r.assigned_services,archived:Boolean(r.archived),quickfileClientId:r.quickfile_client_id==null?null:Number(r.quickfile_client_id)||null});}), businessId);
    const loadedAppointments:Appointment[]=(appointmentResult.data??[]).map((r:any)=>{const start=new Date(r.starts_at);const meta=unpackApptNotes(r.internal_notes??'');return {id:r.id,customerId:r.customer_id,date:iso(start),time:`${String(start.getHours()).padStart(2,'0')}:${String(start.getMinutes()).padStart(2,'0')}`,duration:Math.max(5,Math.round((new Date(r.ends_at).getTime()-start.getTime())/60000)),service:r.service_name_snapshot,price:Number(r.price_snapshot),status:(String(r.status).charAt(0).toUpperCase()+String(r.status).slice(1)) as Appointment['status'],address:r.address_snapshot,notes:meta.notes,oneOff:meta.oneOff,frequency:meta.frequency,setmoreBookingId:meta.setmoreBookingId||undefined,squareBookingId:meta.squareBookingId||undefined,calendarSource:meta.calendarSource,quickfileInvoiceId:r.quickfile_invoice_id!=null?Number(r.quickfile_invoice_id):(meta.quickfileInvoiceId??null),quickfileInvoiceNumber:r.quickfile_invoice_number??meta.quickfileInvoiceNumber??null,quickfileInvoicedAt:r.quickfile_invoiced_at?String(r.quickfile_invoiced_at):meta.quickfileInvoicedAt??null,missingFromSetmore:meta.missingFromSetmore||undefined,noShow:meta.noShow||undefined};});
    const loadedServices:Service[]=withServiceColors((serviceResult.data??[]).map((r:any)=>({name:r.name,duration:Number(r.default_duration_minutes),price:Number(r.default_price),color:r.color||undefined})));
    const loadedPayments:Payment[]=(paymentResult.data??[]).map((r:any)=>({id:r.id,appointmentId:r.appointment_id,amount:Number(r.amount),paidAt:r.paid_at?String(r.paid_at).slice(0,10):null,method:r.method??'cash'}));
    const cachedCustomers=readWorkspaceStore('cs_customers', businessId, [] as Customer[]);
    const cachedAppointments=readWorkspaceStore('cs_appointments', businessId, [] as Appointment[]);
    const cachedPayments=readWorkspaceStore('cs_payments', businessId, [] as Payment[]);
    const cachedServices=readWorkspaceStore('cs_services', businessId, [] as Service[]);
    const pendingAppointmentIds=new Set(readWorkspaceStore('cs_pending_appointments', businessId, [] as string[]));
    const pendingCustomerIds=new Set(readWorkspaceStore('cs_pending_customers', businessId, [] as string[]));
    if(background){
      for(const appointment of appointmentsRef.current){
        if(syncedAppointmentSig.current.get(appointment.id)!==appointmentSig(appointment)) pendingAppointmentIds.add(appointment.id);
      }
      for(const customer of customersRef.current){
        if(!syncedCustomerIds.current.has(customer.id)) pendingCustomerIds.add(customer.id);
        else {
          const cloud=loadedCustomers.find(row=>row.id===customer.id);
          if(cloud&&customerSyncSig(customer)!==customerSyncSig(cloud)) pendingCustomerIds.add(customer.id);
        }
      }
    }
    const localAppointments=background?appointmentsRef.current:cachedAppointments;
    const mergedAppointments=resolveAppointmentsLoad(loadedAppointments, localAppointments, pendingAppointmentIds);
    const mergedPayments=mergeById(loadedPayments, cachedPayments.filter(payment=>pendingAppointmentIds.has(payment.appointmentId)||loadedPayments.some(row=>row.id===payment.id)));
    const deduped=dedupeAppointments(mergedAppointments, mergedPayments, new Set(appointmentsRef.current.map(a=>a.id)));
    const cloudAppointmentIds=new Set(loadedAppointments.map(a=>a.id));
    for(const id of deduped.removedIds){
      if(cloudAppointmentIds.has(id)&&!pendingCloudDeletes.current.includes(id)) pendingCloudDeletes.current.push(id);
    }
    const finalAppointments=resolveOverlappingAppointments(deduped.appointments);
    const cachedNormalized=cachedCustomers.map(c=>normalizeCustomer(c));
    const finalCustomers=mergeCustomerLists(loadedCustomers, background?customersRef.current:cachedNormalized, pendingCustomerIds);
    const ownedCustomerIds=new Set(finalCustomers.map(c=>c.id));
    const ownedAppointments=finalAppointments.filter(a=>ownedCustomerIds.has(a.customerId));
    const ownedAppointmentIds=new Set(ownedAppointments.map(a=>a.id));
    const finalPayments=deduped.payments.filter(p=>ownedAppointmentIds.has(p.appointmentId));
    const finalServices=loadedServices.length?loadedServices:withServiceColors(cachedServices.length?cachedServices:defaultServices);
    const restoredFromCache=ownedAppointments.some(a=>!cloudAppointmentIds.has(a.id))||finalCustomers.some(c=>!loadedCustomers.some(row=>row.id===c.id));
    const withInferred=finalCustomers.map(c=>{ if(customerServiceNames(c).length) return c; const last=ownedAppointments.filter(a=>a.customerId===c.id&&a.status!=='Cancelled').sort((a,b)=>(b.date+b.time).localeCompare(a.date+a.time))[0]; return last?withServiceLines(c,[{service:last.service,price:last.price,duration:last.duration,frequency:last.frequency||c.frequency||6,oneOff:last.oneOff}]):c; });
    const collapsed=mergeDuplicateCustomers(withInferred, ownedAppointments, finalPayments);
    const readyCustomers=collapsed.customers;
    const readyAppointments=collapsed.appointments;
    const readyPayments=collapsed.payments;
    for(const id of collapsed.removedAppointmentIds){ if(!pendingCloudDeletes.current.includes(id)) pendingCloudDeletes.current.push(id); }
    for(const id of collapsed.removedCustomerIds){ if(!pendingCustomerDeletes.current.includes(id)) pendingCustomerDeletes.current.push(id); }
    const cloudAppointmentSig=new Map(loadedAppointments.map(a=>[a.id, appointmentSig(a)]));
    for(const customer of readyCustomers){ if(loadedCustomers.some(row=>row.id===customer.id)) syncedCustomerIds.current.add(customer.id); }
    for(const appointment of readyAppointments){
      const original=cloudAppointmentSig.get(appointment.id);
      if(original&&original===appointmentSig(appointment)) syncedAppointmentSig.current.set(appointment.id, original);
    }
    const cloudPaymentIds=new Set(loadedPayments.map(p=>p.id));
    for(const payment of readyPayments){ if(cloudPaymentIds.has(payment.id)) syncedPaymentSig.current.set(payment.id, paymentSig(payment)); }
    const unchanged=background
      && sameById(appointmentsRef.current, readyAppointments, appointmentSig)
      && sameById(paymentsRef.current, readyPayments, paymentSig)
      && sameById(customersRef.current, readyCustomers, customerSyncSig)
      && sameById(servicesRef.current.map(service=>({...service,id:service.name})), finalServices.map(service=>({...service,id:service.name})), serviceSyncSig);
    if(unchanged&&pendingCloudDeletes.current.length===0&&pendingCustomerDeletes.current.length===0){ setLoadProgress(''); setCloudStatus('Connected to Supabase'); return; }
    setCustomers(readyCustomers); setAppointments(readyAppointments); setPayments(readyPayments); setServices(finalServices); persistCustomerServices(readyCustomers,businessId);
    writeWorkspaceStore('cs_customers',businessId,readyCustomers);
    writeWorkspaceStore('cs_appointments',businessId,readyAppointments);
    writeWorkspaceStore('cs_payments',businessId,readyPayments);
    writeWorkspaceStore('cs_services',businessId,finalServices);
    if(collapsed.removedCustomers) flash(`Joined ${collapsed.removedCustomers} duplicate customer${collapsed.removedCustomers===1?'':'s'} back onto the original card, with their older visits.`, 8000);
    const derivedInvoices=invoicesFromAppointments(readyAppointments, readyCustomers, readyPayments);
    const retargetInvoices=(rows:InvoiceRecord[])=>collapsed.appointmentRedirect.size?rows.map(row=>{const next=row.appointmentId?collapsed.appointmentRedirect.get(row.appointmentId):undefined;return next?{...row,appointmentId:next}:row;}):rows;
    const invoiceLoad=await loadInvoices(client, businessId);
    if(invoiceLoad.error){
      const localInvoices=retargetInvoices(combineInvoiceSources([], readInvoiceCache(businessId), derivedInvoices));
      setInvoices(localInvoices);
      writeInvoiceCache(businessId, localInvoices);
      if(/invoices|schema cache|relation/i.test(invoiceLoad.error)) setInvoiceNotice('Invoices already created are listed here. Run supabase/migrations/010_invoices_and_webhook.sql in the Supabase SQL editor so other devices and QuickFile payment updates can use the same register.');
    }else{
      const combined=retargetInvoices(combineInvoiceSources(invoiceLoad.rows, readInvoiceCache(businessId), derivedInvoices));
      setInvoices(combined);
      writeInvoiceCache(businessId, combined);
      setInvoiceNotice('');
      const known=new Set(invoiceLoad.rows.map(row=>row.quickfileInvoiceId));
      const missing=combined.filter(row=>!known.has(row.quickfileInvoiceId));
      const moved=combined.filter(row=>invoiceLoad.rows.some(previous=>previous.quickfileInvoiceId===row.quickfileInvoiceId&&previous.appointmentId!==row.appointmentId));
      const toSave=[...new Map([...missing,...moved].map(row=>[row.quickfileInvoiceId,row])).values()];
      if(toSave.length) void saveInvoices(client, businessId, toSave);
    }
    setLoadProgress('');
    setCloudStatus(restoredFromCache&&!background?'Restored local schedule · syncing to Supabase…':'Connected to Supabase');
    if(!background) setRemoteReady(true);
   } catch(error) {
    if(cancelled||mine!==ticket)return;
    const message=error instanceof Error?error.message:'Could not load the Supabase workspace.';
    if(!background){ setRemoteError(message); setCloudStatus('Connection error'); }
    else { setCloudStatus('Could not refresh'); setNotice('Could not refresh appointments from Supabase: '+message); setTimeout(()=>setNotice(''),7000); }
   }
  };
  void load(false);
  const onVisible=()=>{ if(document.visibilityState==='visible' && remoteReadyRef.current) void load(true); };
  document.addEventListener('visibilitychange', onVisible);
  return ()=>{cancelled=true; document.removeEventListener('visibilitychange', onVisible);};
 },[businessId]);
 useEffect(()=>{
  if(!businessId||!supabase||!remoteReady)return;
  const client=supabase;
  const timer=window.setTimeout(()=>{
   const save=async()=>{
    setCloudStatus('Saving changes…');
    // Always keep a local backup first so HMR / reload cannot wipe the workspace.
    const ownedCustomerIds=new Set(customers.map(c=>c.id));
    const ownedAppointments=appointments.filter(a=>ownedCustomerIds.has(a.customerId));
    const ownedAppointmentIds=new Set(ownedAppointments.map(a=>a.id));
    const pendingCustomers=customers.filter(c=>!syncedCustomerIds.current.has(c.id)).map(c=>c.id);
    const pendingAppointments=ownedAppointments.filter(a=>syncedAppointmentSig.current.get(a.id)!==appointmentSig(a)).map(a=>a.id);
    writeWorkspaceStore('cs_pending_customers',businessId,pendingCustomers);
    writeWorkspaceStore('cs_pending_appointments',businessId,pendingAppointments);
    writeWorkspaceStore('cs_customers',businessId,customers);
    writeWorkspaceStore('cs_appointments',businessId,ownedAppointments);
    writeWorkspaceStore('cs_payments',businessId,payments.filter(p=>ownedAppointmentIds.has(p.appointmentId)));
    writeWorkspaceStore('cs_services',businessId,services);
    const errors:string[]=[];
    const allowedFrequency=[4,6,8,10,12] as const;
    // Persist past-customer status in notes too, so it survives even if the `archived` column is missing.
    // Do not send phone_secondary — many projects lack migration 008; phone2 is packed into notes instead.
    const customerRows=customers.map(c=>({id:c.id,business_id:businessId,full_name:c.name,email:c.email||null,phone:c.phone||null,notes:packCustomerNotes(c.notes,Boolean(c.archived),c.phone2),standard_price:Number.isFinite(c.price)?c.price:0,frequency_weeks:(allowedFrequency as readonly number[]).includes(Number(c.frequency))?Number(c.frequency):6,preferred_service:c.service||null,service_duration_minutes:c.duration||null,assigned_services:c.serviceLines?.length?c.serviceLines:null,archived:Boolean(c.archived),quickfile_client_id:c.quickfileClientId??null}));
    const customerErr=await upsertInChunks(client,'customers',customerRows,'id');
    if(customerErr) errors.push('customers: '+customerErr);
    else { customers.forEach(c=>syncedCustomerIds.current.add(c.id)); writeWorkspaceStore('cs_pending_customers',businessId,[]); }
    const addressRows=customers.map(c=>({id:c.id,business_id:businessId,customer_id:c.id,label:'Home',address_line_1:c.address||'Address not provided',town:c.town||null,postcode:c.postcode||'UNKNOWN',access_notes:stripMetaMarkers(c.notes)||null}));
    const addressErr=await upsertInChunks(client,'customer_addresses',addressRows,'id');
    if(addressErr) errors.push('addresses: '+addressErr);
    const serviceRows=services.map(s=>({business_id:businessId,name:s.name,default_duration_minutes:s.duration,default_price:s.price,color:s.color||null,is_bookable_online:true,is_active:true}));
    const serviceErr=await upsertInChunks(client,'services',serviceRows,'business_id,name');
    if(serviceErr) errors.push('services: '+serviceErr);
    // Only sync appointments for customers we just upserted — avoids FK 409 on customer_id.
    // Leave address_id null; address_snapshot carries the property text (avoids address FK 409).
    const customerIds=new Set(customers.map(c=>c.id));
    const dirtyAppointments=appointments.filter(a=>syncedAppointmentSig.current.get(a.id)!==appointmentSig(a));
    const appointmentRows=dirtyAppointments.filter(a=>customerIds.has(a.customerId)).map(a=>{
      const durationMins=Math.max(5, Number(a.duration)||30);
      const start=new Date(`${a.date}T${a.time}:00`);
      if(Number.isNaN(start.getTime())) return null;
      const end=new Date(start.getTime()+durationMins*60000);
      if(!(end.getTime()>start.getTime())) return null;
      const statusRaw=String(a.status||'confirmed').toLowerCase();
      const status=['pending','confirmed','completed','cancelled'].includes(statusRaw)?statusRaw:'confirmed';
      return {id:a.id,business_id:businessId,customer_id:a.customerId,address_id:null,starts_at:start.toISOString(),ends_at:end.toISOString(),status,service_name_snapshot:a.service||'Service',price_snapshot:Number.isFinite(a.price)?Math.max(0,a.price):0,address_snapshot:a.address||'Address not provided',customer_notes:null,internal_notes:packApptNotes(a.notes,Boolean(a.oneOff),Number(a.frequency)||6,{quickfileInvoiceId:a.quickfileInvoiceId,quickfileInvoiceNumber:a.quickfileInvoiceNumber,quickfileInvoicedAt:a.quickfileInvoicedAt},a.setmoreBookingId,a.missingFromSetmore,a.squareBookingId,a.calendarSource,a.noShow),quickfile_invoice_id:a.quickfileInvoiceId??null,quickfile_invoice_number:a.quickfileInvoiceNumber??null,quickfile_invoiced_at:a.quickfileInvoicedAt??null,booking_source:'import'};
    }).filter((row):row is NonNullable<typeof row>=>Boolean(row?.customer_id&&row.starts_at&&row.ends_at));
    const appointmentErr=await upsertInChunks(client,'appointments',appointmentRows,'id');
    if(appointmentErr) errors.push('appointments: '+appointmentErr);
    else {
      const savedAppointmentIds=new Set(appointmentRows.map(r=>String(r.id)));
      for(const appointment of dirtyAppointments){ if(savedAppointmentIds.has(appointment.id)) syncedAppointmentSig.current.set(appointment.id, appointmentSig(appointment)); }
      writeWorkspaceStore('cs_pending_appointments',businessId,ownedAppointments.filter(a=>syncedAppointmentSig.current.get(a.id)!==appointmentSig(a)).map(a=>a.id));
    }
    const paymentParentIds=new Set(syncedAppointmentSig.current.keys());
    const dirtyPayments=payments.filter(p=>paymentParentIds.has(p.appointmentId)&&syncedPaymentSig.current.get(p.id)!==paymentSig(p));
    const paymentRows=dirtyPayments.map(p=>({id:p.id,business_id:businessId,appointment_id:p.appointmentId,amount:p.amount,paid_at:p.paidAt?`${p.paidAt}T12:00:00.000Z`:null,method:p.method||'cash'}));
    const deleteIds=[...pendingCloudDeletes.current];
    if(!appointmentErr && deleteIds.length){
      const deleted=new Set<string>();
      for(let i=0;i<deleteIds.length;i+=80){
        const chunk=deleteIds.slice(i,i+80);
        const {error:deleteErr}=await client.from('appointments').delete().eq('business_id',businessId).in('id',chunk);
        if(deleteErr) errors.push('appointments delete: '+deleteErr.message);
        else chunk.forEach(id=>{deleted.add(id); syncedAppointmentSig.current.delete(id);});
      }
      pendingCloudDeletes.current=pendingCloudDeletes.current.filter(id=>!deleted.has(id));
    }
    const customerDeleteIds=[...pendingCustomerDeletes.current];
    if(!appointmentErr && customerDeleteIds.length){
      const deletedCustomers=new Set<string>();
      for(let i=0;i<customerDeleteIds.length;i+=40){
        const chunk=customerDeleteIds.slice(i,i+40);
        await client.from('customer_addresses').delete().eq('business_id',businessId).in('customer_id',chunk);
        await client.from('recurrence_rules').delete().eq('business_id',businessId).in('customer_id',chunk);
        const {error:customerDeleteErr}=await client.from('customers').delete().eq('business_id',businessId).in('id',chunk);
        if(customerDeleteErr) errors.push('duplicate customer: '+customerDeleteErr.message);
        else chunk.forEach(id=>{ deletedCustomers.add(id); syncedCustomerIds.current.delete(id); });
      }
      pendingCustomerDeletes.current=pendingCustomerDeletes.current.filter(id=>!deletedCustomers.has(id));
    }
    const paymentErr=await upsertInChunks(client,'payments',paymentRows,'id');
    if(paymentErr) errors.push('payments: '+paymentErr);
    else { for(const payment of dirtyPayments) syncedPaymentSig.current.set(payment.id, paymentSig(payment)); }
    if(errors.length){
      const message=errors.join(' · ');
      setCloudStatus('Save partially failed');
      setRemoteError(message);
      setNotice('Supabase save issue (data kept locally): '+message);
      setTimeout(()=>setNotice(''),9000);
    } else {
      setRemoteError('');
      setCloudStatus('All changes saved');
    }
   };
   syncQueue.current=syncQueue.current.then(save).catch(error=>{const message=error instanceof Error?error.message:'Could not save changes to Supabase.';setCloudStatus('Save failed');setRemoteError(message);setNotice('Supabase save failed (data kept locally): '+message);setTimeout(()=>setNotice(''),7000);});
  },450);
  return ()=>window.clearTimeout(timer);
 },[customers,appointments,payments,services,businessId,remoteReady]);
 useEffect(()=>{
  const ids=new Set(customers.map(customer=>customer.id));
  if(!appointments.some(appointment=>!ids.has(appointment.customerId))) return;
  const keptIds=new Set(appointments.filter(appointment=>ids.has(appointment.customerId)).map(appointment=>appointment.id));
  setAppointments(prev=>prev.filter(appointment=>ids.has(appointment.customerId)));
  setPayments(prev=>prev.filter(payment=>keptIds.has(payment.appointmentId)));
 },[customers,appointments]);
 const todayAppointments=useMemo(()=>appointments.filter(a=>a.date===selectedDate&&a.status!=='Cancelled').sort((a,b)=>a.time.localeCompare(b.time)),[appointments,selectedDate]);
 const todaysTotal=todayAppointments.reduce((s,a)=>s+a.price,0);
 const activeCustomers=customers.filter(c=>!c.archived);
 const plannedSetmoreSet=useMemo(()=>new Set(plannedSetmoreIds),[plannedSetmoreIds]);
 const heldSetmoreSet=useMemo(()=>new Set(heldSetmoreIds),[heldSetmoreIds]);
 const sourceAppointments=useMemo(()=>appointments.filter(a=>isSquareAppointment(a)===(settings.calendarSource==='square')),[appointments,settings.calendarSource]);
 const setmoreAppointments=useMemo(()=>appointments.filter(a=>!isSquareAppointment(a)),[appointments]);
 const financeAppointments=useMemo(()=>appointments.filter(a=>isSquareAppointment(a)===(financeSource==='square')),[appointments,financeSource]);
 const financeInvoices=useMemo(()=>{
  const ids=new Set(financeAppointments.map(job=>job.quickfileInvoiceId).filter((id):id is number=>id!=null&&Number.isFinite(id)));
  const jobIds=new Set(financeAppointments.map(job=>job.id));
  return invoices.filter(invoice=>ids.has(invoice.quickfileInvoiceId)||(invoice.appointmentId!=null&&jobIds.has(invoice.appointmentId)));
 },[financeAppointments,invoices]);
 const mainServiceName=services.some(s=>s.name===settings.mainService)?settings.mainService:(services[0]?.name||'');
 const waitingFrom=(list:Appointment[], mainService:string)=>{
  const today=addDays(0);
  const booked=new Set<string>();
  const lastVisit=new Map<string,string>();
  for(const appointment of list){
    if(appointment.status==='Cancelled'||isSetmoreNoShow(appointment)) continue;
    if(mainService&&!sameServiceName(appointment.service||'',mainService)) continue;
    if(appointment.date>=today) booked.add(appointment.customerId);
    else{
      const prev=lastVisit.get(appointment.customerId);
      if(!prev||appointment.date>prev) lastVisit.set(appointment.customerId, appointment.date);
    }
  }
  return {booked,lastVisit,customers:customers.filter(c=>!c.archived&&!booked.has(c.id)&&customerOnMainPlan(c,mainService))};
 };
 const unplannedCustomers=useMemo(()=>waitingFrom(setmoreAppointments,mainServiceName),[customers,setmoreAppointments,mainServiceName]);
 const setmorePlanRows=useMemo<SetmorePlanCustomer[]>(()=>unplannedCustomers.customers.map(customer=>{
  const cycles=customerPlanCycles(customer,mainServiceName);
  const held=heldSetmoreSet.has(customer.id);
  return {id:customer.id,name:customer.name,place:[customer.town,customer.postcode].filter(Boolean).join(' · '),cycles,cycleLabel:planCycleLabel(cycles),lastVisit:unplannedCustomers.lastVisit.get(customer.id)||null,planned:!held&&plannedSetmoreSet.has(customer.id),held};
 }),[unplannedCustomers,plannedSetmoreSet,heldSetmoreSet,mainServiceName]);
 const planWaitingCount=setmorePlanRows.filter(customer=>!customer.held&&!customer.planned).length;
 const customerMatchesSearchAndCycle=(c:Customer)=>{
  const serviceNames=customerServiceNames(c);
  const hay=(c.name+' '+c.address+' '+c.town+' '+c.postcode+' '+c.email+' '+c.phone+' '+c.phone2+' '+c.notes+' '+serviceNames.join(' ')).toLowerCase();
  const matchSearch=!search.trim()||hay.includes(search.toLowerCase());
  const matchCycle=customerFilter==='All customers'||(c.serviceLines?.length
    ? c.serviceLines.some(line=>!line.oneOff&&`${line.frequency||c.frequency||6} weeks`===customerFilter)
    : `${c.frequency} weeks`===customerFilter);
  return matchSearch&&matchCycle;
 };
 const filteredCustomers=customers.filter(c=>{
  if(Boolean(c.archived)!==(customerListMode==='Past')) return false;
  if(!customerMatchesSearchAndCycle(c)) return false;
  const serviceNames=customerServiceNames(c);
  if(serviceFilter==='All services') return true;
  if(serviceFilter==='Unassigned') return serviceNames.length===0;
  return serviceNames.includes(serviceFilter);
 });
 const listedCustomers=useMemo(()=>[...filteredCustomers].sort((a,b)=>a.name.localeCompare(b.name)),[filteredCustomers]);
 const selectedListedIds=listedCustomers.map(c=>c.id).filter(id=>selectedCustomerIds.includes(id));
 const customerServicesLabel=(c:Customer)=>{
  const names=customerServiceNames(c);
  if(!names.length) return 'Unassigned';
  if(names.length===1){
   const line=customerLineFor(c,names[0]);
   return line?`${names[0]} · ${serviceCycleLabel(line)}`:names[0];
  }
  return `${names.length} services`;
 };
 const customerName=(id:string)=>customers.find(c=>c.id===id)?.name??'Unknown customer';
 const customerPhone=(id:string)=>{const c=customers.find(x=>x.id===id);return (c?.phone||c?.phone2||'').trim();};
 const normalisePhone=(raw:string)=>{const digits=raw.replace(/[^\d+]/g,'').replace(/^\+/,'');if(!digits)return '';if(digits.startsWith('00'))return digits.slice(2);if(digits.startsWith('0'))return `44${digits.slice(1)}`;return digits;};
 const defaultClientMessage=(a:Appointment)=>{const template=settings.appointmentMessage;if(!template.trim())return '';const c=customers.find(x=>x.id===a.customerId);const first=(c?.name||'there').split(' ')[0];return template.split('{name}').join(first);};
 const openClientMessage=(a:Appointment)=>{setClientMessageAppointment(a);setClientMessageText('');};
 const sendClientMessage=(channel:'sms'|'whatsapp')=>{const a=clientMessageAppointment;if(!a)return;const phone=normalisePhone(customerPhone(a.customerId));if(!phone){flash('This customer has no phone number saved.');return;}const body=encodeURIComponent(clientMessageText);if(channel==='sms'){const isIOS=/iP(hone|ad|od)/.test(navigator.userAgent);const href=isIOS?`sms:+${phone}&body=${body}`:`sms:+${phone}?body=${body}`;const link=document.createElement('a');link.href=href;link.style.display='none';document.body.appendChild(link);link.click();link.remove();}else{window.open(`https://wa.me/${phone}?text=${body}`,'_blank','noopener');}};
 const customersForService=(serviceName:string)=>{
  const assigned=customers.filter(c=>!c.archived&&customerHasService(c,serviceName)).map(c=>{const line=customerLineFor(c,serviceName)!;return {...c,service:serviceName,price:line.price,duration:line.duration,frequency:line.frequency||6};});
  const fromJobs=new Set(appointments.filter(a=>a.service===serviceName&&a.status!=='Cancelled').map(a=>a.customerId));
  const merged=new Map(assigned.map(c=>[c.id,c]));
  customers.forEach(c=>{ if(fromJobs.has(c.id)&&!merged.has(c.id)){const line=customerLineFor(c,serviceName);merged.set(c.id,{...c,service:serviceName,price:line?.price??c.price,duration:line?.duration??c.duration,frequency:line?.frequency??c.frequency});} });
  return Array.from(merged.values()).sort((a,b)=>a.name.localeCompare(b.name));
 };
 const unassignedForService=(serviceName:string)=>{
  const list=customers.filter(c=>!c.archived&&!customerHasService(c,serviceName)&&!appointments.some(a=>a.customerId===c.id&&a.service===serviceName&&a.status!=='Cancelled'));
  // Prefer customers already on the main service so they are easy to add elsewhere
  return list.sort((a,b)=>{
   const aMain=mainServiceName&&customerHasService(a,mainServiceName)?0:1;
   const bMain=mainServiceName&&customerHasService(b,mainServiceName)?0:1;
   return aMain-bMain||a.name.localeCompare(b.name);
  });
 };
 const serviceJobValue=(serviceName:string)=>appointments.filter(a=>a.service===serviceName&&a.status!=='Cancelled').reduce((sum,a)=>sum+a.price,0);
 const defaultServiceName=mainServiceName||selectedService||services[0]?.name||'';
 const defaultService=services.find(s=>s.name===defaultServiceName)||services[0];
 const scheduleCustomer=scheduleCustomerId?customers.find(c=>c.id===scheduleCustomerId)??null:null;
 const lastVisitFor=(customerId:string)=>sourceAppointments.filter(a=>a.customerId===customerId&&a.status!=='Cancelled'&&!isSetmoreNoShow(a)&&a.date<=addDays(0)).sort((a,b)=>(b.date+b.time).localeCompare(a.date+a.time))[0]??null;
 const lastVisit=scheduleCustomerId?lastVisitFor(scheduleCustomerId):null;
 const paymentFor=(appointmentId:string)=>payments.find(p=>p.appointmentId===appointmentId&&p.paidAt);
 const isPaid=(appointmentId:string)=>Boolean(paymentFor(appointmentId));
 const financeRange=useMemo(()=>financePeriodRange(financePeriod, financeAnchor),[financePeriod, financeAnchor]);
 const financeJobs=useMemo(()=>financeAppointments.filter(a=>a.status!=='Cancelled'&&a.status!=='Pending'&&!isSetmoreNoShow(a)&&a.date>=financeRange.start&&a.date<=financeRange.end).sort((a,b)=>(b.date+b.time).localeCompare(a.date+a.time)),[financeAppointments,financeRange]);
 const financePaid=financeJobs.filter(a=>isPaid(a.id)||zeroCharge(a));
 const financeUnpaid=financeJobs.filter(a=>!isPaid(a.id)&&!zeroCharge(a));
 const financeBilled=financeJobs.reduce((s,a)=>s+a.price,0);
 const financeCollected=financePaid.reduce((s,a)=>s+a.price,0);
 const financeOutstanding=financeUnpaid.reduce((s,a)=>s+a.price,0);
 const periodPayJobs=payFrom&&payTo&&payFrom<=payTo?financeAppointments.filter(job=>job.status!=='Cancelled'&&job.status!=='Pending'&&!isSetmoreNoShow(job)&&!zeroCharge(job)&&job.date>=payFrom&&job.date<=payTo&&!isPaid(job.id)):[];
 const periodPayCount=periodPayJobs.length;
 const periodPayTotal=periodPayJobs.reduce((sum,job)=>sum+(Number(job.price)||0),0);
 function openSchedule(customerId?:string){
  const date=selectedDate||addDays(0);
  squareEditBaseline.current=null;
  setEditingAppointment(null);
  setScheduleCustomerId(customerId??null);
  setScheduleDate(date);
  setScheduleFormKey(k=>k+1);
  setShowAdd(true);
 }
function openEditAppointment(appointment:Appointment){
  squareEditBaseline.current=appointmentsRef.current.map(item=>({...item}));
  setEditingAppointment(appointment);
  setScheduleCustomerId(appointment.customerId);
  setSelectedDate(appointment.date);
  setScheduleDate(appointment.date);
  setDayPanelOpen(true);
  setScheduleFormKey(k=>k+1);
  setShowAdd(true);
 }
 function openDay(date:string){setSelectedDate(date);setCalendarMode('Day');setDayPanelOpen(false);}
 function commitAppointments(recipe:(current:Appointment[])=>Appointment[], compareAgainst?:Appointment[], options?:{silent?:boolean}){
  const current=appointmentsRef.current;
  const after=recipe(current);
  const before=compareAgainst??current;
  const targets=changedSquareVisits(before, after);
  if(after!==current){
    appointmentsRef.current=after;
    setAppointments(after);
  }
  if(!targets.length) return Promise.resolve({pushed:0, failed:false as boolean, message:''});
  const job=squarePushQueue.current.catch(()=>undefined).then(async()=>{
    const succeeded=new Set<string>();
    const stamped=new Map<string,string>();
    let message='';
    try{
      if(!isSquareConnected(squareRef.current)) throw new Error('Connect Square in Settings before changing a Square visit.');
      for(const appointment of targets){
        const latest=appointmentsRef.current.find(item=>item.id===appointment.id)||appointment;
        if(!isSquareAppointment(latest)||latest.status==='Cancelled') continue;
        const customer=customersRef.current.find(item=>item.id===latest.customerId);
        if(!customer) throw new Error('Choose a customer before sending this visit to Square.');
        const result=await pushSquareVisit(squareRef.current,{
          bookingId:squareBookingIds.current.get(latest.id)||latest.squareBookingId||null,
          date:latest.date,
          time:String(latest.time||'').slice(0,5),
          duration:latest.duration,
          service:latest.service,
          notes:latest.notes||'',
          customer:{name:customer.name,email:customer.email,phone:customer.phone,address:customer.address,town:customer.town,postcode:customer.postcode},
        });
        succeeded.add(latest.id);
        stamped.set(latest.id, result.bookingId);
        rememberSquareBooking(latest.id, result.bookingId);
      }
    }catch(error){
      message=error instanceof Error?error.message:'Could not update Square.';
      const failed=new Set(targets.filter(item=>!succeeded.has(item.id)).map(item=>item.id));
      const previous=new Map(before.map(item=>[item.id, item]));
      const staged=new Map(after.map(item=>[item.id, item]));
      const next=appointmentsRef.current.filter(item=>!(failed.has(item.id)&&!previous.has(item.id))).map(item=>{
        if(!failed.has(item.id)||!previous.has(item.id)) return item;
        const was=staged.get(item.id);
        if(was&&squareVisitKey(item)!==squareVisitKey(was)) return item;
        return previous.get(item.id)!;
      });
      appointmentsRef.current=next;
      setAppointments(next);
      if(!options?.silent) flash(message, 10000);
      return {pushed:succeeded.size, failed:true as boolean, message};
    }
    if(stamped.size){
      let changed=false;
      const next=appointmentsRef.current.map(item=>{
        const bookingId=stamped.get(item.id);
        if(!bookingId||item.squareBookingId===bookingId) return item;
        changed=true;
        return {...item, squareBookingId:bookingId, calendarSource:'square' as const};
      });
      if(changed){
        appointmentsRef.current=next;
        setAppointments(next);
      }
    }
    return {pushed:succeeded.size, failed:false as boolean, message:''};
  });
  squarePushQueue.current=job.then(()=>undefined);
  return job;
 }
 /** Local Square visits that never got a booking id (failed/missed push) are sent again before pull. */
 function pushOrphanSquareAppointments(){
  const orphans=appointmentsRef.current.filter(item=>isSquareAppointment(item)&&!item.squareBookingId&&!squareBookingIds.current.has(item.id)&&item.status!=='Cancelled');
  if(!orphans.length) return Promise.resolve({pushed:0, failed:false, message:''});
  const job=squarePushQueue.current.catch(()=>undefined).then(async()=>{
    if(!isSquareConnected(squareRef.current)) throw new Error('Connect Square in Settings before syncing appointments.');
    const stamped=new Map<string,string>();
    for(const appointment of orphans){
      const latest=appointmentsRef.current.find(item=>item.id===appointment.id);
      if(!latest||latest.squareBookingId||!isSquareAppointment(latest)||latest.status==='Cancelled') continue;
      const customer=customersRef.current.find(item=>item.id===latest.customerId);
      if(!customer) throw new Error(`Choose a customer for ${latest.service} on ${latest.date} before sending it to Square.`);
      const result=await pushSquareVisit(squareRef.current,{
        bookingId:null,
        date:latest.date,
        time:String(latest.time||'').slice(0,5),
        duration:latest.duration,
        service:latest.service,
        notes:latest.notes||'',
        customer:{name:customer.name,email:customer.email,phone:customer.phone,address:customer.address,town:customer.town,postcode:customer.postcode},
      });
      stamped.set(latest.id, result.bookingId);
      rememberSquareBooking(latest.id, result.bookingId);
    }
    if(stamped.size){
      const next=appointmentsRef.current.map(item=>{
        const bookingId=stamped.get(item.id);
        return bookingId&&item.squareBookingId!==bookingId?{...item,squareBookingId:bookingId,calendarSource:'square' as const}:item;
      });
      appointmentsRef.current=next;
      setAppointments(next);
    }
    return {pushed:stamped.size, failed:false, message:''};
  }).catch(error=>{
    const message=error instanceof Error?error.message:'Could not send a local Square visit.';
    flash(message, 10000);
    return {pushed:0, failed:true, message};
  });
  squarePushQueue.current=job.then(()=>undefined);
  return job;
 }
 function moveAppointmentToDate(id:string, date:string){
  let moved=false;
  commitAppointments(p=>{
   const current=p.find(a=>a.id===id); if(!current||current.date===date) return p;
   moved=true;
   const square=isSquareAppointment(current);
   const others=p.filter(a=>a.id!==id&&isSquareAppointment(a)===square);
   const updated={...current,date,time:nextAvailableTime(others,date)};
   return resolveOverlappingAppointments(cascadeFollowingAppointments([...p.filter(a=>a.id!==id),updated],updated));
  });
  if(!moved) return;
  setSelectedDate(date); setDayPanelOpen(true); flash('Appointment moved.');
 }
 function swapAppointments(dragId:string, targetId:string){
  if(!dragId||!targetId||dragId===targetId) return;
  let swapped=false;
  commitAppointments(p=>{
   const a=p.find(x=>x.id===dragId); const b=p.find(x=>x.id===targetId);
   if(!a||!b) return p;
   swapped=true;
   return p.map(x=>{
    if(x.id===a.id) return {...x,date:b.date,time:b.time};
    if(x.id===b.id) return {...x,date:a.date,time:a.time};
    return x;
   });
  });
  if(swapped) flash('Appointments swapped.');
 }
 function quickBookOnDate(customerId:string, date:string){
  const customer=customersRef.current.find(c=>c.id===customerId); if(!customer) return;
  const square=settings.calendarSource==='square';
  if(square&&!isSquareConnected(squareRef.current)){flash('Connect Square in Settings before adding a Square visit.');return;}
  const service=customer.service||defaultServiceName;
  const line=customerLineFor(customer,service);
  const duration=line?.duration||customer.duration||defaultService?.duration||30;
  const price=line&&line.price>0?line.price:(customer.price>0?customer.price:(defaultService?.price??0));
  const time=nextAvailableTime(appointmentsRef.current.filter(a=>isSquareAppointment(a)===square),date);
  const oneOff=Boolean(line?.oneOff);
  const frequency=oneOff?6:(CYCLE_WEEKS.includes(Number(line?.frequency) as typeof CYCLE_WEEKS[number])?Number(line?.frequency):(customer.frequency||6));
  const created:Appointment={id:crypto.randomUUID(),customerId,date,time,duration,service,price,status:'Confirmed',address:customerProperty(customer),oneOff,frequency,calendarSource:square?'square':undefined};
  void commitAppointments(p=>resolveOverlappingAppointments(cascadeFollowingAppointments([...p,created],created))).then(result=>{
    if(result.failed) return;
    setSelectedDate(date); setDayPanelOpen(true);
    flash(square?`${customer.name} booked in Square on ${dateLabel(date)}.`:`${customer.name} booked on ${dateLabel(date)}.`);
  });
 }
 function onCalDragStart(e:{dataTransfer:DataTransfer}, payload:string){e.dataTransfer.setData('text/plain',payload);e.dataTransfer.effectAllowed='move';}
 function onDayDragOver(e:{preventDefault:()=>void;stopPropagation?:()=>void;dataTransfer:DataTransfer}){e.preventDefault();e.stopPropagation?.();e.dataTransfer.dropEffect='move';}
 function onDayDrop(e:{preventDefault:()=>void;stopPropagation:()=>void;dataTransfer:DataTransfer}, date:string){
  e.preventDefault(); e.stopPropagation();
  const raw=e.dataTransfer.getData('text/plain');
  if(raw.startsWith('appt:')) moveAppointmentToDate(raw.slice(5),date);
  else if(raw.startsWith('cust:')) quickBookOnDate(raw.slice(5),date);
 }
 function onApptDrop(e:{preventDefault:()=>void;stopPropagation:()=>void;dataTransfer:DataTransfer}, targetId:string){
  e.preventDefault(); e.stopPropagation();
  const raw=e.dataTransfer.getData('text/plain');
  if(raw.startsWith('appt:')){ swapAppointments(raw.slice(5),targetId); return; }
  if(raw.startsWith('cust:')){
   const target=appointments.find(a=>a.id===targetId);
   if(target) quickBookOnDate(raw.slice(5), target.date);
  }
 }
 function closeSchedule(){
  const baseline=squareEditBaseline.current;
  squareEditBaseline.current=null;
  if(baseline) commitAppointments(current=>current, baseline);
  setShowAdd(false);setScheduleCustomerId(null);setEditingAppointment(null);
 }
 /** Prefill duration, price and cleaning cycle from the customer's saved service settings. */
 function applyAppointmentCustomerDefaults(customerId:string, opts?:{serviceName?:string; syncServiceSelect?:boolean}){
  const cust=customers.find(x=>x.id===customerId); if(!cust) return;
  const serviceSelect=document.querySelector('select[name=service]') as HTMLSelectElement|null;
  const priceInput=document.getElementById('appointment-price') as HTMLInputElement|null;
  const durationInput=document.getElementById('appointment-duration') as HTMLInputElement|null;
  const cycleInput=document.getElementById('appointment-cycle') as HTMLSelectElement|null;
  let service=opts?.serviceName||serviceSelect?.value||'';
  const syncService=opts?.syncServiceSelect!==false;
  if(syncService){
   if(!service||!customerHasService(cust,service)){
    service=cust.service||customerServiceNames(cust)[0]||service||defaultServiceName;
   }
   if(serviceSelect&&service) serviceSelect.value=service;
  }
  const line=customerLineFor(cust,service);
  const catalogItem=services.find(x=>x.name===service);
  if(durationInput) durationInput.value=String(line?.duration??catalogItem?.duration??(cust.duration||30));
  if(priceInput){
   const price=line&&line.price>0?line.price:(customerHasService(cust,service)&&cust.price>0?cust.price:(catalogItem?.price??0));
   priceInput.value=price>0?String(price):'';
  }
  if(cycleInput){
   if(line||customerHasService(cust,service)){
    if(line?.oneOff) cycleInput.value='oneoff';
    else{
     const freq=CYCLE_WEEKS.includes(Number(line?.frequency) as typeof CYCLE_WEEKS[number])?Number(line?.frequency):(CYCLE_WEEKS.includes(cust.frequency as typeof CYCLE_WEEKS[number])?cust.frequency:6);
     cycleInput.value=String(freq);
    }
   }else{
    cycleInput.value='oneoff';
   }
  }
 }
 const suggestedStartTime=editingAppointment?.time||nextAvailableTime(sourceAppointments,scheduleDate||selectedDate||addDays(0));
 function flash(s:string, ms=4500){setNotice(s);window.setTimeout(()=>setNotice(''),ms)}
 function zeroCharge(appointment:{price:number}){return Number(appointment.price)===0;}
 function jobOutcome(appointment:Appointment):'todo'|'done'|'paid'{
  if(zeroCharge(appointment)||isPaid(appointment.id)) return 'paid';
  if(appointment.status==='Completed'||appointment.quickfileInvoiceId) return 'done';
  return 'todo';
 }
 function hasRealQuickFileInvoice(appointment:Pick<Appointment,'quickfileInvoiceId'>){
  return appointment.quickfileInvoiceId!=null&&appointment.quickfileInvoiceId>0;
 }
 /** No QuickFile id yet, or only a local placeholder — can still link a real QuickFile number. */
 function needsInvoiceLink(appointment:Appointment){
  return !zeroCharge(appointment)&&!isSetmoreNoShow(appointment)&&appointment.status!=='Cancelled'&&!hasRealQuickFileInvoice(appointment);
 }
 function sameDayOpenJobs(appointment:Appointment, list:Appointment[]=appointments){
  return list
    .filter(job=>job.customerId===appointment.customerId&&job.date===appointment.date&&needsInvoiceLink(job)&&isSquareAppointment(job)===isSquareAppointment(appointment))
    .sort((a,b)=>a.time.localeCompare(b.time)||a.id.localeCompare(b.id));
 }
 /** Matching visit on the other calendar (same customer + date) that still needs a QuickFile number. */
 function otherCalendarTwins(appointment:Appointment, list:Appointment[]=appointments){
  const square=isSquareAppointment(appointment);
  return list
    .filter(job=>job.id!==appointment.id&&job.customerId===appointment.customerId&&job.date===appointment.date&&needsInvoiceLink(job)&&isSquareAppointment(job)!==square)
    .sort((a,b)=>a.time.localeCompare(b.time)||a.id.localeCompare(b.id));
 }
 function squareSlotTaken(list:Appointment[], customerId:string, date:string, time:string){
  const slot=String(time||'').slice(0,5);
  return list.some(job=>isSquareAppointment(job)&&job.status!=='Cancelled'&&job.customerId===customerId&&job.date===date&&String(job.time||'').slice(0,5)===slot);
 }
 function invoiceChoiceItems(appointment:Appointment, list:Appointment[]=appointments){
  return sameDayOpenJobs(appointment, list).map(job=>({
    key:`job:${job.id}`,
    appointmentId:job.id as string|null,
    service:job.service,
    detail:job.time,
    price:Number(job.price)||0,
    description:job.address||'',
    date:job.date,
  }));
 }
 function openInvoiceChoice(appointment:Appointment, list:Appointment[]=appointments, opts?:{preferExisting?:boolean}){
  const items=invoiceChoiceItems(appointment, list);
  if(!items.length) return false;
  setInvoiceChoiceKeys(items.filter(item=>item.appointmentId).map(item=>item.key));
  setAttachInvoiceTwin(otherCalendarTwins(appointment, list).length>0);
  const preferExisting=Boolean(opts?.preferExisting)||appointment.quickfileInvoiceId!=null&&appointment.quickfileInvoiceId<0||jobOutcome(appointment)!=='todo';
  setShowExistingInvoice(preferExisting);
  setExistingInvoiceNumber(preferExisting&&appointment.quickfileInvoiceNumber&&appointment.quickfileInvoiceId!=null&&appointment.quickfileInvoiceId>0?String(appointment.quickfileInvoiceNumber):'');
  setInvoiceChoiceId(appointment.id);
  closeSchedule();
  return true;
 }
 function closeInvoiceChoice(){
  if(invoicingAppointmentId) return;
  setInvoiceChoiceId(null);
  setInvoiceChoiceKeys([]);
  setExistingInvoiceNumber('');
  setShowExistingInvoice(false);
 }
 async function createInvoiceForAppointments(jobs:Appointment[], extraLines:{service:string;description:string;price:number;date:string}[]=[], where:'quickfile'|'local'='quickfile', alsoStamp:Appointment[]=[]){
  const pending=jobs.filter(job=>needsInvoiceLink(job));
  const extras=extraLines.filter(line=>line.service.trim());
  if(!pending.length) return false;
  if(where==='quickfile'&&!isQuickFileConnected(quickFile)){
    flash('Connect QuickFile in Settings, or keep this invoice local.');
    return false;
  }
  const customer=customers.find(c=>c.id===pending[0].customerId);
  if(!customer){
    flash('Customer not found for this appointment.');
    return false;
  }
  setInvoicingAppointmentId(pending[0].id);
  try{
    const lines=[
      ...pending.map(job=>({
        service:job.service,
        description:job.address||'',
        price:job.price,
        date:job.date,
      })),
      ...extras.map(line=>({
        service:line.service,
        description:line.description,
        price:line.price,
        date:line.date,
      })),
    ];
    let invoiceId:number;
    let invoiceNumber:string;
    if(where==='local'){
      invoiceId=-((Date.now()%1_000_000_000)*1000+Math.floor(Math.random()*1000)+1);
      invoiceNumber='Local';
    }else{
      const result=await createQuickFileInvoiceRequest(quickFile,{
        client:{
          name:customer.name,
          email:customer.email,
          phone:customer.phone,
          phone2:customer.phone2,
          address:customer.address,
          town:customer.town,
          postcode:customer.postcode,
          quickfileClientId:customer.quickfileClientId,
        },
        lines,
      });
      invoiceId=result.invoiceId;
      invoiceNumber=result.invoiceNumber;
      setCustomers(p=>p.map(c=>c.id===customer.id?{...c,quickfileClientId:result.clientId}:c));
    }
    const invoicedAt=new Date().toISOString();
    const twinJobs=alsoStamp.filter(job=>needsInvoiceLink(job)&&!pending.some(item=>item.id===job.id));
    const twinIds=new Set(twinJobs.map(job=>job.id));
    const ids=new Set([...pending.map(job=>job.id),...twinIds]);
    const replacedLocalIds=[...new Set([...pending,...twinJobs].map(job=>job.quickfileInvoiceId).filter((id):id is number=>id!=null&&id<0))];
    const stamped=(job:Appointment):Appointment=>({
      ...job,
      status:'Completed',
      quickfileInvoiceId:invoiceId,
      quickfileInvoiceNumber:invoiceNumber,
      quickfileInvoicedAt:invoicedAt,
    });
    setAppointments(p=>p.map(a=>ids.has(a.id)?stamped(a):a));
    setEditingAppointment(a=>a&&ids.has(a.id)?stamped(a):a);
    const lineCount=pending.length+extras.length;
    const amount=pending.reduce((sum,job)=>sum+(Number(job.price)||0),0)+extras.reduce((sum,line)=>sum+(Number(line.price)||0),0);
    const record:InvoiceRecord={
      id:crypto.randomUUID(),
      appointmentId:pending[0].id,
      customerName:customer.name,
      service:[...pending.map(job=>job.service),...extras.map(line=>line.service)].filter(Boolean).join(', '),
      address:pending[0].address||'',
      jobDate:pending[0].date,
      amount,
      quickfileInvoiceId:invoiceId,
      quickfileInvoiceNumber:invoiceNumber,
      source:where,
      issuedAt:invoicedAt,
      dueAt:invoiceDueAt(invoicedAt),
      status:'unpaid',
      paidAt:null,
      paidAmount:null,
      paymentMethod:null,
    };
    setInvoices(prev=>{
      const withoutLocal=replacedLocalIds.length?prev.filter(row=>!replacedLocalIds.includes(row.quickfileInvoiceId)):prev;
      return combineInvoiceSources([record], withoutLocal, []);
    });
    if(businessId&&supabase){
      const saveError=await saveInvoices(supabase, businessId, [record]);
      if(saveError) setInvoiceNotice(where==='local'?'The local invoice could not be saved: '+saveError:'Invoice was created in QuickFile. The register could not be saved: '+saveError);
      if(replacedLocalIds.length) void supabase.from('invoices').delete().eq('business_id', businessId).in('quickfile_invoice_id', replacedLocalIds);
    }
    const twinNote=twinIds.size?` Also linked on the other calendar (${twinIds.size}).`:'';
    flash(where==='local'
      ?(lineCount>1?`Local invoice kept for ${lineCount} services.${twinNote}`:`Local invoice kept in MyPurePlan.${twinNote}`)
      :(lineCount>1?`Invoice ${invoiceNumber} created for ${lineCount} services.${twinNote}`:`Invoice ${invoiceNumber} created in QuickFile.${twinNote}`));
    return true;
  }catch(error){
    flash(error instanceof Error?error.message:'Could not create the invoice.', 10000);
    return false;
  }finally{
    setInvoicingAppointmentId(null);
  }
 }
 async function confirmInvoiceChoice(where:'quickfile'|'local'){
  const anchor=appointments.find(job=>job.id===invoiceChoiceId);
  if(!anchor){closeInvoiceChoice();return;}
  const items=invoiceChoiceItems(anchor);
  const anchorKey=`job:${anchor.id}`;
  const selected=items.filter(item=>item.key===anchorKey||invoiceChoiceKeys.includes(item.key));
  const jobs=selected.flatMap(item=>{
    if(!item.appointmentId) return [];
    const job=appointments.find(row=>row.id===item.appointmentId);
    return job?[job]:[];
  });
  const extras=selected.filter(item=>!item.appointmentId).map(item=>({
    service:item.service,
    description:item.description,
    price:item.price,
    date:item.date,
  }));
  const twins=attachInvoiceTwin?otherCalendarTwins(anchor):[];
  const created=await createInvoiceForAppointments(jobs.length?jobs:[anchor], extras, where, twins);
  if(created){
    setInvoiceChoiceId(null);
    setInvoiceChoiceKeys([]);
    setExistingInvoiceNumber('');
    setShowExistingInvoice(false);
  }
 }
 async function assignExistingQuickFileInvoice(){
  const anchor=appointments.find(job=>job.id===invoiceChoiceId);
  const number=existingInvoiceNumber.trim();
  if(!anchor||!number||invoicingAppointmentId) return;
  if(!isQuickFileConnected(quickFile)){flash('Connect QuickFile in Settings before using an existing invoice.');return;}
  const items=invoiceChoiceItems(anchor);
  const anchorKey=`job:${anchor.id}`;
  const selected=items.filter(item=>item.key===anchorKey||invoiceChoiceKeys.includes(item.key));
  const jobs=selected.flatMap(item=>{
    if(!item.appointmentId) return [];
    const job=appointments.find(row=>row.id===item.appointmentId);
    return job&&needsInvoiceLink(job)?[job]:[];
  });
  const twins=attachInvoiceTwin?otherCalendarTwins(anchor):[];
  const targets=[...(jobs.length?jobs:[anchor]),...twins].filter((job,index,all)=>needsInvoiceLink(job)&&all.findIndex(row=>row.id===job.id)===index);
  if(!targets.length){flash('These visits already have a QuickFile invoice number.');return;}
  if(targets.some(job=>hasRealQuickFileInvoice(job))){flash('One of these visits already has a QuickFile invoice.');return;}
  const customer=customers.find(row=>row.id===targets[0].customerId);
  if(!customer){flash('Customer not found for this appointment.');return;}
  setInvoicingAppointmentId(targets[0].id);
  try{
    const found=(await findQuickFileInvoice(quickFile, number)).invoice;
    if(found.state==='void'){
      flash(`Invoice ${found.invoiceNumber} was deleted in QuickFile.`);
      return;
    }
    const paidInQuickFile=found.state==='paid'||found.state==='part';
    const previous=invoices.find(row=>row.quickfileInvoiceId===found.invoiceId);
    const primaryTargets=targets.filter(job=>isSquareAppointment(job)===isSquareAppointment(anchor));
    const visitTotal=primaryTargets.reduce((sum,job)=>sum+(Number(job.price)||0),0);
    const amount=found.total??previous?.amount??visitTotal;
    const issued=previous?.issuedAt||(found.issueDate?`${found.issueDate}T12:00:00.000Z`:new Date().toISOString());
    const paidAt=paidInQuickFile?(found.paidAt||previous?.paidAt||issued):previous?.paidAt||null;
    const targetIds=new Set(targets.map(job=>job.id));
    const replacedLocalIds=[...new Set(targets.map(job=>job.quickfileInvoiceId).filter((id):id is number=>id!=null&&id<0))];
    const stamped=(job:Appointment):Appointment=>({...job,status:'Completed',quickfileInvoiceId:found.invoiceId,quickfileInvoiceNumber:found.invoiceNumber,quickfileInvoicedAt:issued});
    // Keep the same QuickFile number on any other calendar visits that already use it.
    setAppointments(prev=>prev.map(job=>targetIds.has(job.id)?stamped(job):job));
    setEditingAppointment(current=>current&&targetIds.has(current.id)?stamped(current):current);
    if(paidInQuickFile){
      setPayments(prev=>{
        const next=[...prev];
        for(const job of targets){
          if(next.some(pay=>pay.appointmentId===job.id)) continue;
          next.push({id:crypto.randomUUID(),appointmentId:job.id,amount:Number(job.price)||0,method:'quickfile',paidAt:(paidAt||issued).slice(0,10)});
        }
        return next;
      });
    }
    const record:InvoiceRecord={
      id:previous?.id||crypto.randomUUID(),
      appointmentId:previous?.appointmentId||targets[0].id,
      customerName:customer.name,
      service:targets.map(job=>job.service).filter(Boolean).join(', '),
      address:targets[0].address||'',
      jobDate:targets[0].date,
      amount,
      quickfileInvoiceId:found.invoiceId,
      quickfileInvoiceNumber:found.invoiceNumber,
      source:'quickfile',
      issuedAt:issued,
      dueAt:previous?.dueAt||invoiceDueAt(issued),
      status:paidInQuickFile?'paid':(previous?.status||'unpaid'),
      paidAt:paidInQuickFile?paidAt:previous?.paidAt||null,
      paidAmount:paidInQuickFile?(found.paidAmount??found.total??amount):previous?.paidAmount||null,
      paymentMethod:paidInQuickFile?(previous?.paymentMethod||'quickfile'):previous?.paymentMethod||null,
    };
    setInvoices(prev=>{
      const withoutLocal=replacedLocalIds.length?prev.filter(row=>!replacedLocalIds.includes(row.quickfileInvoiceId)):prev;
      return combineInvoiceSources([record], withoutLocal, []);
    });
    if(businessId&&supabase){
      const saveError=await saveInvoices(supabase, businessId, [record]);
      if(saveError) setInvoiceNotice(`Invoice ${found.invoiceNumber} is on this visit. The register could not be saved: ${saveError}`);
      if(replacedLocalIds.length) void supabase.from('invoices').delete().eq('business_id', businessId).in('quickfile_invoice_id', replacedLocalIds);
    }
    const sameClient=!found.clientName||found.clientName.toLowerCase()===customer.name.toLowerCase();
    const amountNote=Math.abs(amount-visitTotal)<0.005?'':` Linked visit total ${money(visitTotal)}; invoice shows ${money(amount)}.`;
    const twinNote=twins.length?` Also linked on the other calendar.`:'';
    const paidNote=paidInQuickFile?' Marked paid from QuickFile.':'';
    const localNote=replacedLocalIds.length?' Replaced the local invoice placeholder.':'';
    flash(`Invoice ${found.invoiceNumber} is now on ${customer.name}.${sameClient?'':` QuickFile still shows ${found.clientName} on the document.`}${twinNote}${localNote}${paidNote}${amountNote}`);
    setInvoiceChoiceId(null);
    setInvoiceChoiceKeys([]);
    setExistingInvoiceNumber('');
    setShowExistingInvoice(false);
  }catch(error){
    flash(error instanceof Error?error.message:'Could not use that QuickFile invoice.', 10000);
  }finally{
    setInvoicingAppointmentId(null);
  }
 }
 function dayInvoiceJobs(){
  return sourceAppointments.filter(a=>a.date===dayInvoiceDate&&a.status!=='Cancelled').sort((a,b)=>a.time.localeCompare(b.time)||a.id.localeCompare(b.id));
 }
 function openDayInvoices(){
  const date=selectedDate||addDays(0);
  const dayJobs=sourceAppointments.filter(a=>a.date===date&&a.status!=='Cancelled');
  setDayInvoiceDate(date);
  setDayInvoiceKeys(dayJobs.filter(job=>needsInvoiceLink(job)).map(job=>job.id));
  setPlanOpen(false);
  setDayInvoiceOpen(true);
 }
 function closeDayInvoices(){
  if(dayInvoiceBusy) return;
  setDayInvoiceOpen(false);
  setDayInvoiceKeys([]);
 }
 function toggleDayInvoice(id:string){
  setDayInvoiceKeys(prev=>prev.includes(id)?prev.filter(key=>key!==id):[...prev,id]);
 }
 /** One button: send every selected visit of the day to QuickFile, either grouped per customer or one invoice per visit. */
 async function invoiceDaySelected(){
  const jobs=dayInvoiceJobs().filter(job=>dayInvoiceKeys.includes(job.id)&&needsInvoiceLink(job));
  if(!jobs.length){flash('Tick at least one visit that still needs an invoice.');return;}
  if(!isQuickFileConnected(quickFile)){flash('Connect QuickFile in Settings before sending invoices.');return;}
  const groups=new Map<string,Appointment[]>();
  for(const job of jobs){
    const key=dayInvoiceCombine?`customer:${job.customerId}`:`job:${job.id}`;
    const bucket=groups.get(key);if(bucket)bucket.push(job);else groups.set(key,[job]);
  }
  setDayInvoiceBusy(true);
  let made=0;
  let failed=0;
  for(const bucket of groups.values()){
    const ok=await createInvoiceForAppointments(bucket,[],'quickfile');
    if(ok) made++; else failed++;
  }
  setDayInvoiceBusy(false);
  const serviceNote=`${jobs.length} service${jobs.length===1?'':'s'}`;
  if(made&&!failed){
    setDayInvoiceOpen(false);
    setDayInvoiceKeys([]);
    flash(`${made} QuickFile invoice${made===1?'':'s'} created for ${serviceNote} on ${dateLabel(dayInvoiceDate)}.`);
  }else if(made){
    flash(`${made} invoice${made===1?'':'s'} created for ${serviceNote} · ${failed} could not be sent.`,10000);
  }else if(failed){
    flash('No invoices were created.',10000);
  }
 }
 async function markJobCompleted(id:string){
  const appointment=appointments.find(a=>a.id===id);
  if(!appointment) return;
  if(needsInvoiceLink(appointment)&&openInvoiceChoice(appointment, appointments, {preferExisting:jobOutcome(appointment)!=='todo'||(appointment.quickfileInvoiceId!=null&&appointment.quickfileInvoiceId<0)})){
   return;
  }
  setAppointments(p=>p.map(a=>a.id===id?{...a,status:'Completed'}:a));
  setEditingAppointment(a=>a&&a.id===id?{...a,status:'Completed'}:a);
  flash('Marked as done.');
 }
 async function testAndSaveQuickFile(next:QuickFileConnection){
  setQuickFileBusy(true);
  try{
    await testQuickFileConnection(next);
    const saved={...next,accNumber:next.accNumber.trim(),apiKey:next.apiKey.trim(),applicationId:next.applicationId.trim(),restToken:next.restToken.trim(),webhookSecret:next.webhookSecret.trim(),connectedAt:new Date().toISOString()};
    setSavedWebhook({accNumber:saved.accNumber,webhookSecret:saved.webhookSecret});
    setQuickFile(saved);
    if(businessId&&supabase){
      const saveError=await saveQuickFileIntegration(supabase, businessId, saved);
      if(saveError) flash('QuickFile connected on this device, but it was not saved to your account: '+saveError, 10000);
      else flash(saved.webhookSecret?'QuickFile connected and saved to your account. Payment notifications are ready.':'QuickFile connected and saved to your account.');
    }else flash('QuickFile connected on this device.');
  }catch(error){
    setQuickFile(s=>({...s,...next,connectedAt:null}));
    flash(error instanceof Error?error.message:'Could not connect to QuickFile.');
  }finally{
    setQuickFileBusy(false);
  }
 }
 async function saveWebhookSecret(){
  const secret=quickFile.webhookSecret.trim();
  const accNumber=quickFile.accNumber.trim();
  const next={...quickFile,accNumber,webhookSecret:secret};
  setSavedWebhook({accNumber,webhookSecret:secret});
  setQuickFile(next);
  if(!businessId||!supabase){flash('Sign in so MyPurePlan can match QuickFile payments to this business.');return;}
  if(!accNumber||!secret){flash('Enter the QuickFile account number and webhook secret first.');return;}
  const saveError=await saveQuickFileIntegration(supabase, businessId, next);
  flash(saveError?saveError:'Webhook secret saved. QuickFile can now mark invoices paid.', 7000);
 }
 async function disconnectQuickFile(){
  const next={...quickFile,apiKey:'',restToken:'',connectedAt:null};
  setQuickFile(next);
  if(businessId&&supabase){
    const saveError=await saveQuickFileIntegration(supabase, businessId, next);
    flash(saveError?'Disconnected on this device, but the saved connection could not be cleared: '+saveError:'QuickFile disconnected.');
    return;
  }
  flash('QuickFile disconnected on this device.');
 }
 async function markJobNotDone(id:string){
  const existing=payments.find(p=>p.appointmentId===id);
  if(existing){
    if(businessId&&supabase){const {error}=await supabase.from('payments').delete().eq('business_id',businessId).eq('id',existing.id);if(error){flash('Could not remove payment from the database.');return;}}
    setPayments(p=>p.filter(x=>x.id!==existing.id));
  }
  setAppointments(p=>p.map(a=>a.id===id?{...a,status:a.status==='Pending'?'Pending':'Confirmed'}:a));
  setEditingAppointment(a=>a&&a.id===id?{...a,status:a.status==='Pending'?'Pending':'Confirmed'}:a);
  flash('Marked as not done.');
 }
 function jobsSharingInvoice(appointment:Appointment){
  if(!appointment.quickfileInvoiceId) return [appointment];
  const group=appointments.filter(job=>job.quickfileInvoiceId===appointment.quickfileInvoiceId&&job.status!=='Cancelled');
  return group.length?group.sort((a,b)=>a.time.localeCompare(b.time)||a.id.localeCompare(b.id)):[appointment];
 }
 async function checkQuickFilePayments(){
  if(!isQuickFileConnected(quickFile)){flash('Connect QuickFile in Settings before checking payments.');return;}
  const open=invoices.filter(row=>row.status==='unpaid'&&row.quickfileInvoiceId>0&&row.source!=='local');
  if(!open.length){flash('No open QuickFile invoices to check.');return;}
  setCheckingQuickFile(true);
  try{
    const found=await checkQuickFileInvoices(quickFile, open.map(row=>row.quickfileInvoiceId));
    const byId=new Map(found.invoices.map(item=>[item.invoiceId, item]));
    const paidAtFallback=addDays(0);
    const changed:InvoiceRecord[]=[];
    const nextInvoices=invoices.map(row=>{
      const item=byId.get(row.quickfileInvoiceId);
      if(!item||row.status!=='unpaid') return row;
      if(item.state==='paid'){
        const next:InvoiceRecord={...row,status:'paid',paidAt:item.paidAt||paidAtFallback,paidAmount:item.paidAmount??item.total??row.amount,paymentMethod:'quickfile'};
        changed.push(next);
        return next;
      }
      if(item.state==='void'){
        const next:InvoiceRecord={...row,status:'void',paidAt:null,paidAmount:null,paymentMethod:null};
        changed.push(next);
        return next;
      }
      return row;
    });
    const paidIds=new Set(changed.filter(row=>row.status==='paid').map(row=>row.quickfileInvoiceId));
    if(paidIds.size){
      setPayments(prev=>{
        const next=prev.map(payment=>({...payment}));
        for(const job of appointments){
          if(!job.quickfileInvoiceId||!paidIds.has(job.quickfileInvoiceId)||job.status==='Cancelled') continue;
          const paidAt=changed.find(row=>row.quickfileInvoiceId===job.quickfileInvoiceId)?.paidAt||paidAtFallback;
          const existing=next.find(payment=>payment.appointmentId===job.id);
          if(existing){existing.paidAt=paidAt;existing.method='quickfile';existing.amount=job.price;}
          else next.push({id:crypto.randomUUID(),appointmentId:job.id,amount:job.price,paidAt,method:'quickfile'});
        }
        return next;
      });
      setAppointments(prev=>prev.map(job=>job.quickfileInvoiceId&&paidIds.has(job.quickfileInvoiceId)&&job.status!=='Cancelled'&&job.status!=='Completed'?{...job,status:'Completed'}:job));
    }
    if(changed.length){
      setInvoices(nextInvoices);
      if(businessId&&supabase){
        const saveError=await saveInvoices(supabase, businessId, changed);
        if(saveError){flash('QuickFile was checked, but the register was not saved: '+saveError);return;}
      }
    }
    const paidCount=changed.filter(row=>row.status==='paid').length;
    const voidCount=changed.filter(row=>row.status==='void').length;
    const partCount=found.invoices.filter(item=>item.state==='part').length;
    if(!paidCount&&!voidCount&&!partCount) flash('QuickFile still shows these invoices as unpaid.');
    else flash(['Checked QuickFile.', paidCount?`${paidCount} marked paid`:'', partCount?`${partCount} part-paid`:'', voidCount?`${voidCount} void in QuickFile`:''].filter(Boolean).join(' '));
  }catch(error){
    flash(error instanceof Error?error.message:'Could not check QuickFile.');
  }finally{
    setCheckingQuickFile(false);
  }
 }
 function issuedPayDate(job:Appointment){
  const invoice=job.quickfileInvoiceId?invoices.find(row=>row.quickfileInvoiceId===job.quickfileInvoiceId):invoices.find(row=>row.appointmentId===job.id);
  const raw=String(invoice?.issuedAt||job.quickfileInvoicedAt||job.date||'').slice(0,10);
  return /^\d{4}-\d{2}-\d{2}$/.test(raw)?raw:job.date;
 }
 function payChosenPeriod(){
  if(!payFrom||!payTo||payFrom>payTo){flash('Choose a start date on or before the end date.');return;}
  const targets=financeAppointments.filter(job=>job.status!=='Cancelled'&&job.status!=='Pending'&&!zeroCharge(job)&&job.date>=payFrom&&job.date<=payTo&&!isPaid(job.id));
  if(!targets.length){flash('No unpaid jobs in that period.');return;}
  const total=targets.reduce((sum,job)=>sum+(Number(job.price)||0),0);
  if(!window.confirm(`Mark ${targets.length} jobs as paid (${money(total)}) from ${dateLabel(payFrom)} to ${dateLabel(payTo)}? Each payment uses the invoice date, or the job date when there is no invoice.`)) return;
  const ids=new Set(targets.map(job=>job.id));
  setPayments(prev=>{
    const next=prev.map(payment=>({...payment}));
    for(const job of targets){
      const paidAt=issuedPayDate(job);
      const method=job.quickfileInvoiceId&&job.quickfileInvoiceId>0?'quickfile':'cash';
      const existing=next.find(payment=>payment.appointmentId===job.id);
      if(existing){existing.paidAt=paidAt;existing.amount=job.price;existing.method=method;}
      else next.push({id:crypto.randomUUID(),appointmentId:job.id,amount:job.price,paidAt,method});
    }
    return next;
  });
  setAppointments(prev=>prev.map(job=>ids.has(job.id)&&job.status!=='Completed'?{...job,status:'Completed'}:job));
  const invoiceIds=new Set(targets.map(job=>job.quickfileInvoiceId).filter((id):id is number=>Boolean(id)));
  if(invoiceIds.size){
    const changed:InvoiceRecord[]=[];
    setInvoices(prev=>prev.map(row=>{
      if(!invoiceIds.has(row.quickfileInvoiceId)||row.status==='paid') return row;
      const paidAt=String(row.issuedAt||'').slice(0,10)||issuedPayDate(targets.find(job=>job.quickfileInvoiceId===row.quickfileInvoiceId)!);
      const next:InvoiceRecord={...row,status:'paid',paidAt,paidAmount:row.amount,paymentMethod:row.quickfileInvoiceId>0?'quickfile':'cash'};
      changed.push(next);
      return next;
    }));
    if(changed.length&&businessId&&supabase) void saveInvoices(supabase, businessId, changed);
  }
  flash(`Marked ${targets.length} jobs paid, ${money(total)}.`);
 }
 async function markJobPaid(appointment:Appointment, method='cash'){
  if(jobOutcome(appointment)==='todo'){flash('Mark the job as done before taking payment.');return;}
  const targets=jobsSharingInvoice(appointment);
  const paidAt=issuedPayDate(appointment);
  const ids=new Set(targets.map(job=>job.id));
  setPayments(prev=>{
    const next=prev.map(payment=>ids.has(payment.appointmentId)?{...payment,amount:targets.find(job=>job.id===payment.appointmentId)?.price??payment.amount,paidAt,method}:payment);
    for(const job of targets){
      if(!next.some(payment=>payment.appointmentId===job.id)) next.push({id:crypto.randomUUID(),appointmentId:job.id,amount:job.price,paidAt,method});
    }
    return next;
  });
  if(appointment.quickfileInvoiceId){
    const customer=customers.find(c=>c.id===appointment.customerId);
    const issued=appointment.quickfileInvoicedAt||new Date().toISOString();
    const amount=targets.reduce((sum,job)=>sum+(Number(job.price)||0),0);
    const record:InvoiceRecord={id:crypto.randomUUID(),appointmentId:targets[0].id,customerName:customer?.name||'Customer',service:targets.map(job=>job.service).filter(Boolean).join(', '),address:targets[0].address||'',jobDate:targets[0].date,amount,quickfileInvoiceId:appointment.quickfileInvoiceId,quickfileInvoiceNumber:appointment.quickfileInvoiceNumber||null,source:appointment.quickfileInvoiceId<0?'local':'quickfile',issuedAt:issued,dueAt:invoiceDueAt(issued),status:'paid',paidAt,paidAmount:amount,paymentMethod:method};
    setInvoices(prev=>prev.some(row=>row.quickfileInvoiceId===record.quickfileInvoiceId)?prev.map(row=>row.quickfileInvoiceId===record.quickfileInvoiceId?{...row,...record,id:row.id}:row):[record,...prev]);
    if(businessId&&supabase) void saveInvoices(supabase, businessId, [record]);
  }
  setAppointments(p=>p.map(a=>ids.has(a.id)&&a.status!=='Completed'?{...a,status:'Completed'}:a));
  setEditingAppointment(a=>a&&ids.has(a.id)&&a.status!=='Completed'?{...a,status:'Completed'}:a);
  flash(targets.length>1?'Invoice marked as paid.':'Marked as paid.');
 }
 async function markJobUnpaid(appointmentId:string){
  const appointment=appointments.find(a=>a.id===appointmentId);
  const targets=appointment?jobsSharingInvoice(appointment):[];
  const ids=new Set((targets.length?targets:[{id:appointmentId}]).map(job=>job.id));
  const existing=payments.filter(payment=>ids.has(payment.appointmentId));
  if(!existing.length) return;
  if(businessId&&supabase){
    for(const payment of existing){
      const {error}=await supabase.from('payments').delete().eq('business_id',businessId).eq('id',payment.id);
      if(error){flash('Could not remove payment from the database.');return;}
    }
  }
  setPayments(p=>p.filter(x=>!ids.has(x.appointmentId)));
  if(appointment?.quickfileInvoiceId){
    const id=appointment.quickfileInvoiceId;
    setInvoices(prev=>prev.map(row=>row.quickfileInvoiceId===id?{...row,status:'unpaid',paidAt:null,paidAmount:null,paymentMethod:null}:row));
    const current=invoices.find(row=>row.quickfileInvoiceId===id);
    if(current&&businessId&&supabase) void saveInvoices(supabase, businessId, [{...current,status:'unpaid',paidAt:null,paidAmount:null,paymentMethod:null}]);
  }
  flash('Payment removed. Job is still done.');
 }
 function JobFlags({appointment}:{appointment:Appointment}){
  const outcome=jobOutcome(appointment);
  if(outcome==='todo'&&!appointment.quickfileInvoiceId&&!appointment.missingFromSetmore) return null;
  return <span className="job-flags">
    {appointment.quickfileInvoiceId&&<span className="job-flag flag-invoiced" title={appointment.quickfileInvoicedAt||''}>{appointment.quickfileInvoiceId<0?'Invoiced locally':`Invoiced${appointment.quickfileInvoiceNumber?` ${appointment.quickfileInvoiceNumber}`:''}`}</span>}
    {appointment.missingFromSetmore&&<span className="job-flag flag-missing">Not in Setmore</span>}
  </span>;
 }
function JobQuickActions({appointment,hideDone=false}:{appointment:Appointment;hideDone?:boolean}){
   const outcome=jobOutcome(appointment);
   const invoicing=invoicingAppointmentId===appointment.id;
   if(isSetmoreNoShow(appointment)) return <div className="job-quick-actions" onClick={e=>e.stopPropagation()}><span className="button tiny status-paid">No-show</span></div>;
   return <div className="job-quick-actions" onClick={e=>e.stopPropagation()}>
    {needsInvoiceLink(appointment)&&!hideDone&&<button type="button" className="button tiny status-done" disabled={invoicing} onClick={()=>void markJobCompleted(appointment.id)}>{invoicing?'Invoicing…':'Done'}</button>}
   {outcome==='done'&&!needsInvoiceLink(appointment)&&<button type="button" className="button tiny status-pay" onClick={()=>void markJobPaid(appointment)}>Pay</button>}
   {outcome==='paid'&&<span className="button tiny status-paid">Paid</span>}
  </div>;
 }
 function setMainService(name:string){setSettings(s=>({...s,mainService:name}));flash(`“${name}” is now your main service.`);}
 function openCustomersPage(){setServiceFilter('All services');setCustomerListMode('Active');setPage('Customers');setMenuOpen(false);}
 function assignCustomerToService(customerId:string, serviceName:string){setCustomers(p=>p.map(c=>{if(c.id!==customerId||customerHasService(c,serviceName))return c;const catalog=services.find(s=>s.name===serviceName);const isMain=serviceName===mainServiceName;return withServiceLines(c,[...customerServiceNames(c).map(name=>customerLineFor(c,name)!).filter(Boolean),normalizeServiceLine({service:serviceName,price:0,duration:catalog?.duration??30,frequency:6,oneOff:!isMain})]);}));flash('Customer assigned to service.');}
 function unassignCustomerFromService(customerId:string, serviceName?:string|null){const target=serviceName||selectedService;if(!target)return;setCustomers(p=>p.map(c=>{if(c.id!==customerId)return c;const remaining=(c.serviceLines||[]).filter(line=>line.service!==target);return withServiceLines(c,remaining);}));flash(target?`Removed from “${target}”. Visit history kept.`:'Customer removed from this service.');}
 function archiveCustomer(customerId:string){
  setCustomers(p=>p.map(c=>c.id===customerId?{...c,archived:true}:c));
  if(editingCustomer?.id===customerId) setEditingCustomer(c=>c?{...c,archived:true}:c);
  flash('Moved to past customers. History kept.');
 }
 function reactivateCustomer(customerId:string){
  setCustomers(p=>p.map(c=>c.id===customerId?{...c,archived:false}:c));
  if(editingCustomer?.id===customerId) setEditingCustomer(c=>c?{...c,archived:false}:c);
  setCustomerListMode('Active');
  flash('Customer reactivated.');
 }
 async function removeAppointment(id:string){
  const appointment=appointmentsRef.current.find(a=>a.id===id);
  if(appointment&&isSquareAppointment(appointment)){
    const knownId=squareBookingIds.current.get(id)||appointment.squareBookingId;
    if(knownId&&!isSquareConnected(squareRef.current)){flash('Connect Square in Settings before deleting a Square visit.');return;}
    if(knownId||isSquareConnected(squareRef.current)){
      try{
        await (squarePushQueue.current=squarePushQueue.current.catch(()=>undefined).then(async()=>{
          const latestId=squareBookingIds.current.get(id)||appointmentsRef.current.find(a=>a.id===id)?.squareBookingId||knownId;
          if(latestId) await cancelSquareVisit(squareRef.current, latestId);
          squareBookingIds.current.delete(id);
        }));
      }catch(error){
        flash(error instanceof Error?error.message:'Could not cancel this visit in Square.', 10000);
        return;
      }
    }
  }
  const relatedPayments=payments.filter(p=>p.appointmentId===id);
  if(businessId&&supabase){for(const pay of relatedPayments){const {error}=await supabase.from('payments').delete().eq('business_id',businessId).eq('id',pay.id);if(error){flash('Could not delete related payments.');return;}}const {error}=await supabase.from('appointments').delete().eq('business_id',businessId).eq('id',id);if(error){flash('Could not delete the appointment from the database.');return;}}
  setPayments(p=>p.filter(x=>x.appointmentId!==id));
  setAppointments(p=>{const next=p.filter(x=>x.id!==id);appointmentsRef.current=next;return next;});
  flash('Appointment deleted.');
 }
 async function removeService(name:string){if(!window.confirm(`Remove “${name}”? Customers keep their history, but this service will no longer be offered.`))return;if(businessId&&supabase){const {error}=await supabase.from('services').delete().eq('business_id',businessId).eq('name',name);if(error){flash('Could not remove the service from the database.');return;}}setServices(p=>p.filter(x=>x.name!==name));setCustomers(p=>p.map(c=>withServiceLines(c,(c.serviceLines||[]).filter(line=>line.service!==name))));if(selectedService===name)setSelectedService(null);setSettings(s=>s.mainService===name?{...s,mainService:''}:s);flash('Service removed.');}
 function saveServiceForm(form:HTMLFormElement){const fd=new FormData(form);const name=String(fd.get('name')).trim();if(!name){flash('Please enter a service name.');return;}const duration=editingService?.duration??30;const price=editingService?.price??24;const color=resolveServiceColor(String(fd.get('color')||editingService?.color||''),services.length);if(editingService){const oldName=editingService.name;if(name!==oldName&&services.some(s=>s.name===name)){flash('A service with that name already exists.');return;}setServices(p=>p.map(s=>s.name===oldName?{name,duration,price,color}:s));if(name!==oldName){setCustomers(p=>p.map(c=>withServiceLines(c,(c.serviceLines||[]).map(line=>line.service===oldName?{...line,service:name}:line))));setAppointments(p=>p.map(a=>a.service===oldName?{...a,service:name}:a));if(selectedService===oldName)setSelectedService(name);setSettings(s=>s.mainService===oldName?{...s,mainService:name}:s);}flash('Service updated.');}else{if(services.some(s=>s.name===name)){flash('A service with that name already exists.');return;}setServices(p=>[...p,{name,duration,price,color:color||nextServiceColor(p)}]);if(!settings.mainService)setSettings(s=>({...s,mainService:name}));flash('Service added.');}setShowServiceForm(false);setEditingService(null);} async function saveAppointment(form:HTMLFormElement){
  const fd=new FormData(form); const customerId=String(fd.get('customerId')); const customer=customers.find(c=>c.id===customerId); if(!customer)return;
  const date=String(fd.get('date')||editingAppointment?.date||'').trim(); const time=String(fd.get('time')||editingAppointment?.time||'').slice(0,5); const duration=Math.max(5,Number(fd.get('duration'))||editingAppointment?.duration||30);
  if(!/^\d{4}-\d{2}-\d{2}$/.test(date)){flash('Please enter the date as DD/MM/YYYY.');return;}
  if(!/^\d{2}:\d{2}$/.test(time)){flash('Please choose a start time.');return;}
  const service=String(fd.get('service')); const price=Number(fd.get('price')); const notes=String(fd.get('notes')||''); const address=customerProperty(customer);
  const cycleRaw=String(fd.get('cycle')||'');
  const oneOff=cycleRaw==='oneoff';
  const lineFreq=customerLineFor(customer,service);
  const frequency=oneOff?6:(CYCLE_WEEKS.includes(Number(cycleRaw) as typeof CYCLE_WEEKS[number])?Number(cycleRaw):(lineFreq?.frequency||customer.frequency||6));
  // Visit price/duration stay on the appointment only.
  // Never overwrite the customer's regular rate when one job is discounted (e.g. fewer windows).
  const applyCustomerCycle=()=>{
   setCustomers(p=>p.map(c=>{
    if(c.id!==customerId) return c;
    const catalog=services.find(x=>x.name===service);
    const lines=c.serviceLines?.length?c.serviceLines.map(line=>normalizeServiceLine(line,{frequency:c.frequency||6})):[];
    const idx=lines.findIndex(line=>line.service===service);
    if(idx>=0){
     const line=lines[idx];
     lines[idx]=normalizeServiceLine({
      ...line,
      frequency:oneOff?(line.frequency||6):frequency,
      oneOff,
      // keep line.price and line.duration — this visit's amount is appointment-only
     });
     return withServiceLines(c, lines);
    }
    // First time this service is booked for the customer — seed the regular rate from this visit
    return withServiceLines(c,[...lines,normalizeServiceLine({service,price:price||catalog?.price||0,duration,frequency:oneOff?6:frequency,oneOff})]);
   }));
  };
  if(editingAppointment){
    const updated:Appointment={...editingAppointment,customerId,date,time,duration,service,price,address,notes,oneOff,frequency};
    const baseline=squareEditBaseline.current;
    squareEditBaseline.current=null;
    const before=appointmentsRef.current;
    const scheduleChanged=editingAppointment.date!==date||editingAppointment.time!==time||Number(editingAppointment.duration)!==duration;
    const next=resolveOverlappingAppointments(scheduleChanged?cascadeFollowingAppointments(before, updated):before.map(a=>a.id===updated.id?updated:a));
    const moved=next.filter(a=>a.id!==updated.id&&before.some(prev=>prev.id===a.id&&prev.time!==a.time)).length;
    applyCustomerCycle();
    setSelectedDate(date);
    const saved=next.find(a=>a.id===updated.id)??updated;
    const squareSave=isSquareAppointment(saved)||isSquareAppointment(editingAppointment);
    if(needsInvoiceLink(saved)){
      const result=await commitAppointments(()=>next, baseline??undefined);
      if(result.failed) return;
      const live=next.find(a=>a.id===saved.id)??saved;
      if(openInvoiceChoice(live, next, {preferExisting:jobOutcome(saved)!=='todo'||(saved.quickfileInvoiceId!=null&&saved.quickfileInvoiceId<0)})){
        flash(moved?`Saved. ${moved} later job${moved===1?'':'s'} shifted. Choose how to invoice this visit to finish it.`:'Choose how to invoice this visit to finish it.');
        return;
      }
      closeSchedule();
      flash(moved?`Appointment updated. ${moved} later job${moved===1?'':'s'} shifted.`:'Appointment updated.');
      return;
    }
    const result=await commitAppointments(()=>next, baseline??undefined);
    if(result.failed) return;
    closeSchedule();
    flash(squareSave&&result.pushed
      ?(moved?`Appointment updated in Square. ${moved} later job${moved===1?'':'s'} shifted.`:'Appointment updated in Square.')
      :(moved?`Appointment updated. ${moved} later job${moved===1?'':'s'} shifted.`:'Appointment updated.'));
    return;
  }
  const created:Appointment={id:crypto.randomUUID(),customerId,date,time,duration,service,price,status:'Confirmed',address,notes,oneOff,frequency,calendarSource:settings.calendarSource==='square'?'square':undefined};
  const conflict=settings.preventOverlap&&sourceAppointments.some(a=>a.date===date&&a.status!=='Cancelled'&&a.time===time);
  if(conflict){flash('That start time is already taken. Choose another time.');return;}
  squareEditBaseline.current=null;
  if(settings.calendarSource==='square'&&!isSquareConnected(squareRef.current)){
    flash('Connect Square in Settings before adding a Square visit.');
    return;
  }
  const result=await commitAppointments(p=>resolveOverlappingAppointments(cascadeFollowingAppointments([...p, created], created)));
  if(result.failed) return;
  applyCustomerCycle();
  setSelectedDate(date); closeSchedule();
  flash(created.calendarSource==='square'?'Appointment added and sent to Square.':'Appointment added successfully.');
 }
 function openCustomerForm(customer?:Customer|null){const original=customer?customers.find(c=>c.id===customer.id)??customer:null;setEditingCustomer(original);setCustomerHistoryPeriod('year');setShowCustomer(true);}
 function rememberWindowQuote(quote:StoredQuote){
  setWindowQuotes(prev=>[quote, ...prev.filter(item=>item.id!==quote.id)].sort((a,b)=>b.createdAt.localeCompare(a.createdAt)));
  void persistWindowQuote(businessId, quote).then(error=>{
    if(error==='missing-table') setNotice('Run supabase/migrations/012_window_quotes.sql in the Supabase SQL editor so window quotes are kept for every device.');
    else if(error) setNotice(error);
  });
 }
 function forgetWindowQuote(id:string){
  setWindowQuotes(prev=>prev.filter(item=>item.id!==id));
  void deleteStoredQuote(businessId, id);
 }
 function confirmWindowPrices(revision:PriceRevision){
  setPriceRevisions(prev=>[revision, ...prev.filter(item=>item.id!==revision.id)]);
  void savePriceRevision(businessId, revision).then(error=>{
    if(error==='missing-table') setNotice('Run supabase/migrations/012_window_quotes.sql in the Supabase SQL editor so confirmed prices are dated for every device.');
    else if(error) setNotice(error);
  });
 }
 async function saveWindowQuote(quote:QuoteSave){
  const service=services.find(item=>/window/i.test(item.name))?.name||settings.mainService||services[0]?.name||'Window cleaning';
  const catalog=services.find(item=>item.name===service);
  const duration=Math.min(180, Math.max(30, quote.duration||catalog?.duration||45));
  const postcode=extractUkPostcode(quote.address);
  const oneOff=quote.plan==='oneoff';
  const frequency=quote.plan==='8weeks'?8:4;
  const notes=[
    `Quote · ${quote.method==='wfp'?'WFP':'Traditional'} · ${quote.windowCount} window units`,
    quote.propertyType,
    quote.addons.length?`Add-ons: ${quote.addons.join(', ')}`:'',
    quote.comment,
  ].filter(Boolean).join('\n');
  const nameKey=quote.clientName.trim().toLowerCase();
  const postcodeKey=postcode.replace(/\s/g,'').toLowerCase();
  const existing=nameKey?customers.find(customer=>customer.name.trim().toLowerCase()===nameKey && (!postcodeKey || customer.postcode.replace(/\s/g,'').toLowerCase()===postcodeKey)):undefined;
  const customer=existing??normalizeCustomer({
    id:crypto.randomUUID(),
    name:quote.clientName.trim()||quote.address.trim()||'Window quote',
    email:'',phone:'',phone2:'',
    address:quote.address.trim(),town:'',postcode,notes:'',service,
    price:0,duration,frequency,archived:false,
    serviceLines:[normalizeServiceLine({service,price:0,duration,frequency,oneOff:false})],
  }, services);
  if(!existing) setCustomers(prev=>[customer,...prev]);
  const date=addDays(0);
  const time=nextAvailableTime(appointmentsRef.current.filter(item=>!isSquareAppointment(item)), date);
  const created:Appointment={id:crypto.randomUUID(),customerId:customer.id,date,time,duration,service,price:quote.price,status:'Confirmed',address:customerProperty(customer)||quote.address.trim()||'Address not provided',notes,oneOff,frequency};
  const result=await commitAppointments(list=>resolveOverlappingAppointments(cascadeFollowingAppointments([...list, created], created)));
  rememberWindowQuote({...quote.record, customerId:customer.id, outcome:'customer', clientName:customer.name, postcode:customer.postcode||postcode});
  openCustomerForm(customer);
  flash(result.failed?'Quote saved on the customer card. The visit could not be added.':'Quote saved on the customer card. Their regular price was left as you set it, and a visit was added for today.');
 }
 function openAppointmentCustomer(){
  const selected=(document.querySelector('select[name=customerId]') as HTMLSelectElement|null)?.value||'';
  const id=selected||editingAppointment?.customerId||scheduleCustomerId||'';
  const customer=customers.find(c=>c.id===id);
  if(!customer){flash('Choose a customer first.');return;}
  openCustomerForm(customer);
 }
 function closeCustomerForm(){setShowCustomer(false);setEditingCustomer(null);}
 const customerHistoryRange=useMemo(()=>customerHistoryPeriod==='all'?null:periodRange(customerHistoryPeriod),[customerHistoryPeriod]);
 const customerHistoryJobs=useMemo(()=>{
  if(!editingCustomer) return [] as Appointment[];
  return appointments
   .filter(a=>a.customerId===editingCustomer.id&&a.status!=='Cancelled')
   .filter(a=>!customerHistoryRange||(a.date>=customerHistoryRange.start&&a.date<=customerHistoryRange.end))
   .sort((a,b)=>(b.date+b.time).localeCompare(a.date+a.time));
 },[editingCustomer,appointments,customerHistoryRange]);
 const customerHistoryTotal=customerHistoryJobs.reduce((s,a)=>s+(isSetmoreNoShow(a)?0:a.price),0);
 function saveCustomerForm(form:HTMLFormElement){const fd=new FormData(form); const name=String(fd.get('name')).trim(); if(!name)return; let serviceLines:CustomerServiceLine[]=[]; try{serviceLines=parseServiceLines(JSON.parse(String(fd.get('serviceLines')||'[]')));}catch{serviceLines=[];} if(!serviceLines.length&&!editingCustomer){flash('Please add at least one service.');return;} if(serviceLines.some(line=>!Number.isFinite(line.price)||line.price<0||String(line.price)==='')){flash('Please enter a job price for each service.');return;} if(serviceLines.some(line=>!Number.isFinite(line.duration)||line.duration<5)){flash('Please enter a valid duration for each service.');return;} const primary=serviceLines[0]; const base={name,email:String(fd.get('email')),phone:String(fd.get('phone')),phone2:String(fd.get('phone2')||''),address:String(fd.get('address')),town:String(fd.get('town')||'').trim(),postcode:String(fd.get('postcode')).toUpperCase(),frequency:primary&&!primary.oneOff?(primary.frequency||6):6,notes:String(fd.get('notes')||''),service:primary?.service||'',price:primary?.price||0,duration:primary?.duration||30,serviceLines}; if(editingCustomer){setCustomers(p=>p.map(c=>c.id===editingCustomer.id?normalizeCustomer({...c,...base}):c));closeCustomerForm();flash(serviceLines.length?'Customer updated.':'Customer moved to Unassigned. Visit history kept.');return;} const c=normalizeCustomer({id:crypto.randomUUID(),...base});setCustomers(p=>[c,...p]);closeCustomerForm();flash('Customer added successfully.');}
 async function deleteCustomerCloud(id:string){
  if(!businessId||!supabase) return;
  const client=supabase;
  const {error:rpcError}=await client.rpc('delete_customer_cascade',{p_business_id:businessId,p_customer_id:id});
  if(!rpcError) return;
  for(;;){
    const {data:batch,error:listErr}=await client.from('appointments').select('id').eq('business_id',businessId).eq('customer_id',id).limit(25);
    if(listErr) throw new Error(listErr.message);
    if(!batch?.length) break;
    const apptIds=batch.map((r:any)=>String(r.id));
    await client.from('payments').delete().eq('business_id',businessId).in('appointment_id',apptIds);
    await client.from('notifications').delete().eq('business_id',businessId).in('appointment_id',apptIds);
    const {error:apptErr}=await client.from('appointments').delete().eq('business_id',businessId).in('id',apptIds);
    if(apptErr) throw new Error(apptErr.message);
  }
  await client.from('recurrence_rules').delete().eq('business_id',businessId).eq('customer_id',id);
  await client.from('customer_addresses').delete().eq('business_id',businessId).eq('customer_id',id);
  const {error}=await client.from('customers').delete().eq('business_id',businessId).eq('id',id);
  if(error) throw new Error(error.message);
 }
 async function removeCustomers(ids:string[]){
  const chosen=customers.filter(c=>ids.includes(c.id));
  if(!chosen.length||deletingCustomers) return;
  const label=chosen.length===1?chosen[0].name:`${chosen.length} customers`;
  if(!window.confirm(`Permanently delete ${label}? This removes them and ALL their appointments. To keep history without scheduling them, move them to Past customers instead.`)) return;
  const idSet=new Set(chosen.map(c=>c.id));
  const relatedAppts=appointments.filter(a=>idSet.has(a.customerId));
  const relatedIds=new Set(relatedAppts.map(a=>a.id));
  setPayments(p=>p.filter(x=>!relatedIds.has(x.appointmentId)));
  setAppointments(p=>p.filter(a=>!idSet.has(a.customerId)));
  setCustomers(p=>p.filter(c=>!idSet.has(c.id)));
  setSelectedCustomerIds(prev=>prev.filter(id=>!idSet.has(id)));
  if(editingCustomer&&idSet.has(editingCustomer.id)) closeCustomerForm();
  setDeletingCustomers(true);
  let failed=0;
  try{
    for(const customer of chosen){
      try{await deleteCustomerCloud(customer.id);}catch{failed+=1;}
    }
  }finally{setDeletingCustomers(false);}
  if(failed) flash(`${chosen.length-failed} deleted. ${failed} could not be removed from the cloud.`,10000);
  else flash(chosen.length===1?'Customer deleted.':`${chosen.length} customers deleted.`);
 }
 function removeCustomer(id:string){return removeCustomers([id]);}
 function toggleCustomerSelected(id:string){setSelectedCustomerIds(prev=>prev.includes(id)?prev.filter(item=>item!==id):[...prev,id]);}
 function toggleListedCustomerSelection(){
  const ids=listedCustomers.map(c=>c.id);
  setSelectedCustomerIds(prev=>{
    const all=ids.length>0&&ids.every(id=>prev.includes(id));
    return all?prev.filter(id=>!ids.includes(id)):[...new Set([...prev,...ids])];
  });
 }
 async function saveSettings(form:HTMLFormElement){const fd=new FormData(form);const next:BusinessSettings={...settings,name:String(fd.get('name')).trim()||settings.name,email:String(fd.get('email')).trim(),phone:String(fd.get('phone')).trim(),postcode:String(fd.get('postcode')).trim().toUpperCase(),workingDays:String(fd.get('workingDays')),timezone:String(fd.get('timezone')),calendarSource:settings.calendarSource};setSettings(next);if(businessId&&supabase){const {error}=await supabase.from('businesses').update({name:next.name,email:next.email||null,phone:next.phone||null}).eq('id',businessId);if(error){flash('Could not save settings to Supabase: '+error.message);return;}}flash('Settings saved.');}
 function openSetmoreImport(){setmoreFileRef.current?.click();}
 function holdSetmoreCustomer(id:string){
  setHeldSetmoreIds(prev=>{
    const next=prev.includes(id)?prev:[...prev,id];
    writeHeldSetmore(businessId,next);
    return next;
  });
  setPlannedSetmoreIds(prev=>{
    if(!prev.includes(id)) return prev;
    const next=prev.filter(item=>item!==id);
    writePlannedSetmore(businessId,next);
    return next;
  });
 }
 function releaseSetmoreCustomer(id:string){
  setHeldSetmoreIds(prev=>{
    const next=prev.filter(item=>item!==id);
    writeHeldSetmore(businessId,next);
    return next;
  });
 }
 useEffect(()=>{
  if(!customers.length) return;
  const today=addDays(0);
  const booked=new Set(setmoreAppointments.filter(a=>a.status!=='Cancelled'&&a.date>=today).map(a=>a.customerId));
  const alive=new Set(customers.filter(c=>!c.archived).map(c=>c.id));
  const prev=heldSetmoreIdsRef.current;
  const next=prev.filter(id=>alive.has(id)&&!booked.has(id));
  const watching=heldWatchReady.current;
  heldWatchReady.current=true;
  if(next.length===prev.length&&next.every((id,index)=>id===prev[index])) return;
  writeHeldSetmore(businessId,next);
  setHeldSetmoreIds(next);
  if(!watching) return;
  const released=prev.filter(id=>alive.has(id)&&booked.has(id));
  if(!released.length) return;
  const label=released.length===1?(customers.find(c=>c.id===released[0])?.name||'A customer'):`${released.length} customers`;
  flash(released.length===1?`${label} left On hold — the visit is booked, so they are back on the schedule.`:`${label} left On hold — their visits are booked, so they are back on the schedule.`);
 },[customers,setmoreAppointments,businessId]);
 function togglePlannedSetmore(id:string){
  setPlannedSetmoreIds(prev=>{
    const next=prev.includes(id)?prev.filter(item=>item!==id):[...prev,id];
    writePlannedSetmore(businessId,next);
    return next;
  });
 }
 async function handleSetmoreFile(file:File|null){
  if(!file)return;
  setImportingSetmore(true);
  try{
   const result=await applySetmoreFileImport(file,{customers,appointments,services,payments});
   for(const id of result.duplicateAppointmentsRemoved){ if(!pendingCloudDeletes.current.includes(id)) pendingCloudDeletes.current.push(id); }
   for(const id of result.removedCustomerIds){ if(!pendingCustomerDeletes.current.includes(id)) pendingCustomerDeletes.current.push(id); }
   const invoiceBase=result.appointmentRedirect.size?invoices.map(row=>{const next=row.appointmentId?result.appointmentRedirect.get(row.appointmentId):undefined;return next?{...row,appointmentId:next}:row;}):invoices;
   const importedServices=withServiceColors(result.services);
   const nextCustomers=result.customers.map(c=>normalizeCustomer(c,importedServices));
   const settled=settleInvoicedVisits(resolveOverlappingAppointments(result.appointments as Appointment[]), invoiceBase, id=>nextCustomers.find(customer=>customer.id===id)?.name||'');
   const nextAppointments=settled.appointments;
   if(settled.removedIds.length) pendingCloudDeletes.current.push(...settled.removedIds);
   if(settled.invoices!==invoices){
     setInvoices(settled.invoices);
     if(businessId&&supabase){
       const changed=settled.invoices.filter(row=>{
         const previous=invoices.find(invoice=>invoice.quickfileInvoiceId===row.quickfileInvoiceId);
         return !previous||previous.appointmentId!==row.appointmentId;
       });
       if(changed.length) void saveInvoices(supabase, businessId, changed);
      if(settled.removedLocalInvoiceIds.length) void supabase.from('invoices').delete().eq('business_id', businessId).in('quickfile_invoice_id', settled.removedLocalInvoiceIds);
     }
   }
   const removed=(result.removedAppointments||[]) as Appointment[];
   if(removed.length){
    const removedInvoices=invoicesFromAppointments(removed, nextCustomers, payments);
    if(removedInvoices.length){
      setInvoices(prev=>combineInvoiceSources(removedInvoices, prev, []));
      if(businessId&&supabase){
        const saveError=await saveInvoices(supabase, businessId, removedInvoices);
        if(saveError) setInvoiceNotice('Jobs were removed from the schedule. Their invoices stayed on this device: '+saveError);
      }
    }
    pendingCloudDeletes.current.push(...removed.map(item=>item.id));
   }
   setCustomers(nextCustomers);
   setAppointments(nextAppointments);
   setServices(importedServices);
   setPayments(result.payments);
   persistCustomerServices(nextCustomers,businessId);
   // Persist immediately so a refresh / HMR cannot lose the import before cloud sync finishes.
   writeWorkspaceStore('cs_customers',businessId,nextCustomers);
   writeWorkspaceStore('cs_appointments',businessId,nextAppointments);
   writeWorkspaceStore('cs_payments',businessId,result.payments);
   writeWorkspaceStore('cs_services',businessId,importedServices);
   const last=buildSetmoreLastImport(file,result.summary);
   setSetmoreImportHistory(prependSetmoreImportHistory(businessId,last));
   setSelectedSetmoreImportId(last.id);
   // Show everyone after import — new Setmore services often differ from the main-service filter.
   setServiceFilter('All services');
   setPlannedSetmoreIds([]);
   writePlannedSetmore(businessId,[]);
   setShowPlannedSetmore(false);
   const bookedNow=new Set(nextAppointments.filter(a=>!isSquareAppointment(a)&&a.status!=='Cancelled'&&a.date>=addDays(0)).map(a=>a.customerId));
   const releasedHold=heldSetmoreIds.filter(id=>bookedNow.has(id));
   if(releasedHold.length){
    const kept=heldSetmoreIds.filter(id=>!bookedNow.has(id));
    writeHeldSetmore(businessId, kept);
    setHeldSetmoreIds(kept);
   }
   // Stay on the current calendar day — jumping to the file's date range made the schedule look empty.
   const holdNote=releasedHold.length===1
    ? `${nextCustomers.find(c=>c.id===releasedHold[0])?.name||'1 customer'} left On hold and is back on the schedule.`
    : releasedHold.length>1?`${releasedHold.length} customers left On hold and are back on the schedule.`:'';
   const toast=[
    formatSetmoreImportSummary(result.summary),
    result.summary.fileKind?`file=${result.summary.fileKind}`:'',
    result.summary.detectedHeaders?.length?`columns=${result.summary.detectedHeaders.slice(0,8).join('/')}`:'',
    holdNote,
   ].filter(Boolean).join(' · ');
   flash(toast);
  }catch(error){
   flash(error instanceof Error?error.message:'Could not import the Setmore file.');
  }finally{
   setImportingSetmore(false);
   if(setmoreFileRef.current)setmoreFileRef.current.value='';
  }
 }
 async function testAndSaveSquare(next:SquareConnection){
  setSquareBusy(true);
  try{
    const result=await testSquareConnection(next);
    const onlyLocation=result.locations.length===1?result.locations[0].id:'';
    const saved:SquareConnection={...next,accessToken:next.accessToken.trim(),locationId:next.locationId||onlyLocation,connectedAt:new Date().toISOString(),merchantName:result.merchantName||next.merchantName};
    setSquareLocations(result.locations);
    setSquare(saved);
    if(!saved.locationId&&result.locations.length>1) flash('Choose a Square location below so new appointments can be sent to Square.', 8000);
    flash(saved.merchantName?`Square connected · ${saved.merchantName}.`:'Square connected.');
  }catch(error){
    setSquare(current=>({...current,...next,connectedAt:null}));
    flash(error instanceof Error?error.message:'Could not connect to Square.');
  }finally{
    setSquareBusy(false);
  }
 }
 function disconnectSquare(){
  setSquare(current=>({...current,accessToken:'',connectedAt:null,syncedAt:null}));
  setSquareLocations([]);
  flash('Square disconnected on this device. Setmore and QuickFile are unchanged.');
 }
 async function syncSquareAppointments(options?:{quiet?:boolean}){
  const quiet=Boolean(options?.quiet);
  const conn=squareRef.current;
  if(!isSquareConnected(conn)){
    if(quiet) return;
    flash('Connect Square in Settings before syncing appointments.');
    setPage('Settings');
    return;
  }
  if(squareSyncingRef.current) return;
  if(quiet&&showAddRef.current) return;
  squareSyncingRef.current=true;
  if(!quiet) setSyncingSquare(true);
  try{
    await squarePushQueue.current.catch(()=>undefined);
    if(quiet&&showAddRef.current) return;
    const loaded=await fetchSquareBookings(squareRef.current);
    if(quiet&&showAddRef.current) return;
    const currentAppointments=appointmentsRef.current;
    const currentCustomers=customersRef.current;
    const currentServices=servicesRef.current;
    const currentInvoices=invoicesRef.current;
    const merged=applySquareBookings({
      customers:currentCustomers,
      appointments:currentAppointments,
      services:currentServices,
      events:loaded.events,
      coverageFrom:loaded.coverageFrom,
      coverageTo:loaded.coverageTo,
      retainBookingIds:retainedSquareBookingIds(),
    });
    const importedServices=withServiceColors(merged.services);
    const nextCustomers=merged.customers.map(customer=>normalizeCustomer(customer, importedServices));
    const settled=settleInvoicedVisits(resolveOverlappingAppointments(merged.appointments as Appointment[]), currentInvoices, id=>nextCustomers.find(customer=>customer.id===id)?.name||'');
    const sameRows=(left:{id:string}[], right:{id:string}[], sig:(item:any)=>string)=>left.length===right.length&&right.every(item=>{
      const previous=left.find(row=>row.id===item.id);
      return Boolean(previous)&&sig(previous)===sig(item);
    });
    const unchanged=sameRows(currentAppointments, settled.appointments, appointmentSig)
      &&sameRows(currentCustomers, nextCustomers, customer=>JSON.stringify([customer.name,customer.email,customer.phone,customer.phone2,customer.address,customer.town,customer.postcode,customer.archived,customer.service,customer.price,customer.duration,customer.notes,customer.quickfileClientId??null,(customer.serviceLines||[]).map((line:CustomerServiceLine)=>[line.service,line.price,line.duration,line.frequency,Boolean(line.oneOff)])]))
      &&currentServices.length===importedServices.length
      &&importedServices.every(service=>{
        const previous=currentServices.find(item=>item.name===service.name);
        return Boolean(previous)&&previous!.duration===service.duration&&previous!.price===service.price&&(previous!.color||'')===(service.color||'');
      });
    if(!unchanged){
      if(settled.removedIds.length) pendingCloudDeletes.current.push(...settled.removedIds);
      if(merged.removedAppointments.length) pendingCloudDeletes.current.push(...merged.removedAppointments.map(item=>item.id));
      if(settled.invoices!==currentInvoices){
        invoicesRef.current=settled.invoices;
        setInvoices(settled.invoices);
        if(businessId&&supabase){
          const changed=settled.invoices.filter(row=>{
            const previous=currentInvoices.find(invoice=>invoice.quickfileInvoiceId===row.quickfileInvoiceId);
            return !previous||previous.appointmentId!==row.appointmentId;
          });
          if(changed.length) void saveInvoices(supabase, businessId, changed);
          if(settled.removedLocalInvoiceIds.length) void supabase.from('invoices').delete().eq('business_id', businessId).in('quickfile_invoice_id', settled.removedLocalInvoiceIds);
        }
      }
      customersRef.current=nextCustomers;
      appointmentsRef.current=settled.appointments;
      servicesRef.current=importedServices;
      setCustomers(nextCustomers);
      setAppointments(settled.appointments);
      setServices(importedServices);
      persistCustomerServices(nextCustomers, businessId);
      writeWorkspaceStore('cs_customers', businessId, nextCustomers);
      writeWorkspaceStore('cs_appointments', businessId, settled.appointments);
      writeWorkspaceStore('cs_services', businessId, importedServices);
      setSquare(current=>({...current,syncedAt:new Date().toISOString()}));
      if(!quiet){
        setSettings(current=>current.calendarSource==='square'?current:{...current,calendarSource:'square'});
        flash(`${merged.summary} Changes sync both ways. Invoices use the QuickFile connection already saved in Settings.`);
      }
    }else if(!quiet){
      setSquare(current=>({...current,syncedAt:new Date().toISOString()}));
      flash(`${merged.summary} Changes sync both ways. Invoices use the QuickFile connection already saved in Settings.`);
    }
    const orphanPush=await pushOrphanSquareAppointments();
    if(orphanPush.failed&&!quiet) return;
    if(orphanPush.pushed&&!quiet) flash(`Sent ${orphanPush.pushed} local Square visit${orphanPush.pushed===1?'':'s'} that were missing from Square.`);
    squareQuietError.current='';
  }catch(error){
    const message=error instanceof Error?error.message:'Could not sync Square appointments.';
    if(!quiet||squareQuietError.current!==message){
      squareQuietError.current=message;
      flash(message, 10000);
    }
  }finally{
    squareSyncingRef.current=false;
    if(!quiet) setSyncingSquare(false);
  }
 }
 async function copySetmoreRangeToSquare(){
  if(!isSquareConnected(squareRef.current)){
    flash('Connect Square in Settings before copying Setmore visits.');
    setPage('Settings');
    return;
  }
  const from=copySetmoreFrom;
  const to=copySetmoreTo;
  if(!/^\d{4}-\d{2}-\d{2}$/.test(from)||!/^\d{4}-\d{2}-\d{2}$/.test(to)||from>to){
    flash('Choose a valid date range to copy.');
    return;
  }
  const candidates=appointmentsRef.current
    .filter(job=>!isSquareAppointment(job)&&job.status!=='Cancelled'&&job.date>=from&&job.date<=to)
    .sort((a,b)=>(a.date+a.time).localeCompare(b.date+b.time)||a.id.localeCompare(b.id));
  if(!candidates.length){
    flash('No Setmore visits in that date range.');
    return;
  }
  setCopyingSetmoreToSquare(true);
  let copied=0;
  let skipped=0;
  const errors:string[]=[];
  try{
    await squarePushQueue.current.catch(()=>undefined);
    for(let index=0;index<candidates.length;index+=1){
      const job=candidates[index];
      if(squareSlotTaken(appointmentsRef.current, job.customerId, job.date, job.time)){
        skipped+=1;
        continue;
      }
      const customer=customersRef.current.find(item=>item.id===job.customerId);
      if(!customer){
        errors.push(`${job.date} ${job.time}: customer missing`);
        continue;
      }
      try{
        const result=await pushSquareVisit(squareRef.current,{
          bookingId:null,
          date:job.date,
          time:String(job.time||'').slice(0,5),
          duration:job.duration,
          service:job.service,
          notes:job.notes||'',
          customer:{name:customer.name,email:customer.email,phone:customer.phone,address:customer.address,town:customer.town,postcode:customer.postcode},
        });
        const created:Appointment={
          id:crypto.randomUUID(),
          customerId:job.customerId,
          date:job.date,
          time:String(job.time||'').slice(0,5),
          duration:job.duration,
          service:job.service,
          price:job.price,
          status:job.status==='Completed'?'Completed':'Confirmed',
          address:job.address,
          notes:job.notes,
          oneOff:job.oneOff,
          frequency:job.frequency,
          calendarSource:'square',
          squareBookingId:result.bookingId,
          quickfileInvoiceId:null,
          quickfileInvoiceNumber:null,
          quickfileInvoicedAt:null,
        };
        rememberSquareBooking(created.id, result.bookingId);
        const next=resolveOverlappingAppointments([...appointmentsRef.current, created]);
        appointmentsRef.current=next;
        setAppointments(next);
        copied+=1;
      }catch(error){
        const message=error instanceof Error?error.message:'Square rejected the visit';
        errors.push(`${job.date} ${String(job.time||'').slice(0,5)} ${customer.name}: ${message}`);
        if(errors.length>=8) break;
      }
      if((index+1)%5===0||index===candidates.length-1){
        flash(`Copying Setmore to Square… ${index+1} / ${candidates.length}`, 2500);
      }
    }
    writeWorkspaceStore('cs_appointments', businessId, appointmentsRef.current);
    const summary=[
      `Copied ${copied} Setmore visit${copied===1?'':'s'} into Square.`,
      skipped?`${skipped} already had a Square slot.`:'',
      errors.length?`${errors.length} could not be sent.`:'',
      'Setmore originals were left unchanged.',
    ].filter(Boolean).join(' ');
    flash(errors.length?`${summary} First error: ${errors[0]}`:summary, errors.length?12000:8000);
  }finally{
    setCopyingSetmoreToSquare(false);
  }
 }
 useEffect(()=>{
  if(!remoteReady||settings.calendarSource!=='square'||!isSquareConnected(square)) return;
  let stopped=false;
  const run=()=>{ if(!stopped) void syncSquareAppointments({quiet:true}); };
  const start=window.setTimeout(run, 1500);
  const timer=window.setInterval(run, 60000);
  return ()=>{ stopped=true; window.clearTimeout(start); window.clearInterval(timer); };
 },[remoteReady, settings.calendarSource, square.accessToken, square.connectedAt, square.locationId, square.environment]);
 if(businessId&&!remoteReady){return <div className="auth-shell"><div className="auth-card"><img className="brand-mark auth-brand-mark" src="/logo.png" alt="" /><h1>{remoteError?'Could not load your workspace':'Connecting MyPurePlan'}</h1><p>{remoteError?'MyPurePlan could not read the database. Check that the SQL migration was run and the connection settings are correct.':(loadProgress||'Loading your customers, services and appointments from Supabase…')}</p>{remoteError&&<><pre className="auth-error-detail">{remoteError}</pre><button className="button primary auth-submit" onClick={()=>window.location.reload()}>Try again</button></>}<button className="auth-text-button" onClick={()=>onSignOut?.()}>Sign out</button></div></div>}
 return <div className={`app-shell ${navExpanded?'nav-expanded':'nav-collapsed'}`}>
  {menuOpen&&<button type="button" className="sidebar-scrim" aria-label="Close menu" onClick={()=>setMenuOpen(false)}/>}
  <aside className={`sidebar ${navExpanded?'':'sidebar-collapsed'} ${menuOpen?'sidebar-open':''}`}>
   <div className="sidebar-tools"><button type="button" className="icon-button nav-toggle" aria-label={navExpanded?'Collapse navigation':'Expand navigation'} title={navExpanded?'Collapse menu':'Expand menu'} onClick={()=>{if(typeof window!=='undefined'&&window.matchMedia('(max-width:960px)').matches){setMenuOpen(false);return;}setNavExpanded(v=>!v);}}><Menu size={20}/></button><button type="button" className="icon-button mobile-close" aria-label="Close menu" onClick={()=>setMenuOpen(false)}><X size={18}/></button></div>
   <div className="brand"><img className="brand-mark" src="/logo.png" alt="" title="MyPurePlan" /><div className="brand-copy"><strong>MyPurePlan</strong><span>WINDOW CARE PRO</span></div></div>
   <div className="workspace" title={settings.name||businessName||'Business'}><div className="workspace-avatar">{initials(settings.name||businessName||'Business')}</div><div className="workspace-copy"><strong>{settings.name||businessName||'Business workspace'}</strong><span>Business workspace</span></div><ChevronDown size={15}/></div>
   <div className="nav-label">WORKSPACE</div><nav>{nav.map(item=><button key={item.id} title={item.id} className={`nav-item ${page===item.id?'active':''}`} onClick={()=>{if(item.id==='Customers')openCustomersPage();else{setPage(item.id);setMenuOpen(false);}}}><item.icon size={18}/><span>{item.id}</span></button>)}</nav>
   <div className="nav-label tools-label">MANAGE</div><button title="Finance" className={`nav-item ${page==='Finance'?'active':''}`} onClick={()=>setPage('Finance')}><Wallet size={18}/><span>Finance</span></button><button title="Settings" className={`nav-item ${page==='Settings'?'active':''}`} onClick={()=>setPage('Settings')}><Settings size={18}/><span>Settings</span></button>
   <div className="sidebar-bottom"><div className="upgrade-card"><div className="upgrade-icon"><Sparkles size={17}/></div><strong>Make every day count</strong><p>Keep your rounds organised and your customers happy.</p><button onClick={()=>setPage('Finance')}>View finance <ArrowUpRight size={14}/></button></div><div className="profile-row" title="Business owner"><div className="profile-avatar">RB</div><div className="profile-copy"><strong>Business owner</strong><span>Free workspace</span></div><MoreHorizontal size={18}/></div></div>
  </aside>
  <main className="main-area"><header className="topbar"><div className="topbar-left"><button type="button" className="icon-button nav-toggle mobile-menu" aria-label="Open navigation" title="Open menu" onClick={()=>setMenuOpen(true)}><Menu size={20}/></button><div className="breadcrumb">Workspace <ChevronRight size={14}/> <strong>{page}</strong></div></div><div className="topbar-actions"><button className="avatar-small" title="Sign out" onClick={()=>onSignOut?.()}>{(userEmail||'BO').slice(0,1).toUpperCase()}</button></div></header>
  <div className="content">
      {(page==='Schedule'||page==='Dashboard'||page==='Calendar')&&<ScheduleBoard
    mode={calendarMode}
    setMode={setCalendarMode}
    selectedDate={selectedDate}
    setSelectedDate={setSelectedDate}
    today={addDays(0)}
    planOpen={planOpen}
    setPlanOpen={setPlanOpen}
    jobs={sourceAppointments.filter(a=>a.status!=='Cancelled').map(a=>({...a,customerNotes:customers.find(c=>c.id===a.customerId)?.notes||''}))}
    mainService={mainServiceName}
    serviceAccent={name=>{const index=services.findIndex(s=>sameServiceName(s.name,name));return resolveServiceColor(index>=0?services[index].color:undefined,Math.max(0,index));}}
    waitingTotal={planWaitingCount}
    customerName={job=>customerName(appointments.find(a=>a.id===job.id)?.customerId||'')}
    outcome={job=>{const appointment=appointments.find(a=>a.id===job.id);return appointment?jobOutcome(appointment):'todo';}}
    money={money}
    dateLabel={dateLabel}
    onAdd={openSchedule}
    onImport={()=>{ if(settings.calendarSource==='square') void syncSquareAppointments(); else openSetmoreImport(); }}
    importing={settings.calendarSource==='square'?syncingSquare:importingSetmore}
    importLabel={settings.calendarSource==='square'?(syncingSquare?'Syncing Square…':'Sync Square'):(importingSetmore?'Importing…':'Import Setmore')}
    source={settings.calendarSource}
    onSource={source=>setSettings(current=>({...current,calendarSource:source}))}
    copyFrom={copySetmoreFrom}
    copyTo={copySetmoreTo}
    onCopyFrom={setCopySetmoreFrom}
    onCopyTo={setCopySetmoreTo}
    onCopySetmore={()=>void copySetmoreRangeToSquare()}
    copyingSetmore={copyingSetmoreToSquare}
    onCheckQuickFile={()=>void checkQuickFilePayments()}
    checkingQuickFile={checkingQuickFile}
    onInvoiceDay={openDayInvoices}
    onOpenDay={openDay}
    onOpenJob={job=>{const appointment=appointments.find(a=>a.id===job.id);if(appointment)openEditAppointment(appointment);}}
    onDragStart={onCalDragStart}
    onDragOver={onDayDragOver}
    onDropDay={onDayDrop}
    onDropJob={onApptDrop}
    renderFlags={job=>{const appointment=appointments.find(a=>a.id===job.id);if(!appointment)return null;return <JobFlags appointment={appointment}/>;}}
    renderTools={job=>{const appointment=appointments.find(a=>a.id===job.id);if(!appointment)return null;const hideDone=calendarMode==='Day';return <JobQuickActions appointment={appointment} hideDone={hideDone}/>;}}
  />}
{page==='Quote'&&<div className="page-scroll"><WindowQuoteEstimator businessName={settings.name} businessPhone={settings.phone} quotes={windowQuotes} revisions={priceRevisions} onSave={quote=>void saveWindowQuote(quote)} onRemember={rememberWindowQuote} onForget={forgetWindowQuote} onRevise={confirmWindowPrices} /></div>}
{page==='Customers'&&<div className="list-screen"><div className="page-heading"><div><div className="eyebrow"><Users size={14}/> CUSTOMER RELATIONSHIPS</div><h1>Customers</h1><p>Active customers are scheduled as usual. Move former clients to Past customers — they stay in your database with history.</p></div><div className="heading-actions"><button className="button secondary" onClick={openSetmoreImport} disabled={importingSetmore}><Upload size={16}/> {importingSetmore?'Importing…':'Import Setmore'}</button><button className="button secondary" onClick={()=>exportCSV(customers)}><Download size={16}/> Export CSV</button><button className="button primary" onClick={()=>openCustomerForm()}><Plus size={17}/> Add customer</button></div></div>
    <div className="panel table-panel"><div className="table-controls"><div className="search-field"><Search size={16}/><input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search customers, postcodes..."/></div><div className="filter-control"><Wrench size={15}/><select value={serviceFilter} onChange={e=>setServiceFilter(e.target.value)}><option>All services</option>{services.map(s=><option key={s.name} value={s.name}>{s.name}</option>)}<option>Unassigned</option></select></div><div className="filter-control"><Filter size={15}/><select value={customerFilter} onChange={e=>setCustomerFilter(e.target.value)}><option>All customers</option><option>4 weeks</option><option>6 weeks</option><option>8 weeks</option><option>10 weeks</option><option>12 weeks</option></select></div><div className="filter-control customer-list-mode"><select value={customerListMode} onChange={e=>setCustomerListMode(e.target.value==='Past'?'Past':'Active')} aria-label="Customer list"><option value="Active">Active customers</option><option value="Past">Past customers</option></select></div>{selectedListedIds.length>0&&<button type="button" className="button tiny danger" disabled={deletingCustomers} onClick={()=>void removeCustomers(selectedListedIds)}>{deletingCustomers?'Deleting…':`Delete selected · ${selectedListedIds.length}`}</button>}<span className="result-count">{listedCustomers.length} {customerListMode==="Past"?"past":"active"}</span></div>
    {listedCustomers.length===0?<EmptyState title={customerListMode==='Past'?'No past customers':'No customers found'} text={customerListMode==='Past'?'Archived customers appear here. Reactivate them anytime.':'Try a different search or add a customer.'} action={customerListMode==='Past'?'Back to active':'Add customer'} onClick={()=>{if(customerListMode==='Past')setCustomerListMode('Active');else openCustomerForm();}}/>:<div className="table-wrap"><table><thead><tr><th className="select-cell"><input ref={input=>{if(input)input.indeterminate=selectedListedIds.length>0&&selectedListedIds.length<listedCustomers.length;}} type="checkbox" checked={listedCustomers.length>0&&selectedListedIds.length===listedCustomers.length} onChange={toggleListedCustomerSelection} aria-label="Select customers in this list"/></th><th>Customer</th><th>Property</th><th>Services</th><th>Contact</th><th></th></tr></thead><tbody>{listedCustomers.map(c=>{const names=customerServiceNames(c);const primary=names[0]?customerLineFor(c,names[0]):null;const selected=selectedCustomerIds.includes(c.id);return <tr key={c.id} className={`clickable-row${selected?' is-selected':''}`} role="button" tabIndex={0} onClick={()=>openCustomerForm(c)} onKeyDown={e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();openCustomerForm(c);}}}><td className="select-cell" onClick={e=>e.stopPropagation()} onKeyDown={e=>e.stopPropagation()}><input type="checkbox" checked={selected} onChange={()=>toggleCustomerSelected(c.id)} aria-label={`Select ${c.name}`}/></td><td><div className="table-customer"><div className="customer-avatar">{initials(c.name)}</div><div><strong>{c.name}</strong><small>{c.email||'No email added'}</small></div></div></td><td><span>{c.address}</span><small className="table-sub">{[c.town,c.postcode].filter(Boolean).join(' · ')}</small></td><td><span className="cycle-pill" style={names[0]?{color:resolveServiceColor(services.find(s=>s.name===names[0])?.color,services.findIndex(s=>s.name===names[0]))}:undefined}>{customerServicesLabel(c)}</span>{primary&&names.length===1?<small className="table-sub">{money(primary.price)} · {primary.duration} min</small>:names.length>1?<small className="table-sub">{names.join(' · ')}</small>:null}</td><td><span>{c.phone||'—'}</span>{c.phone2?<small className="table-sub">{c.phone2}</small>:null}{c.notes?<small className="table-sub notes-preview">{c.notes.length>48?c.notes.slice(0,48)+'…':c.notes}</small>:null}</td><td><div className="row-actions" onClick={e=>e.stopPropagation()}><button className="icon-button" title="Schedule appointment" onClick={()=>openSchedule(c.id)}><Plus size={16}/></button><button className="icon-button" title="Edit customer" onClick={()=>openCustomerForm(c)}><Pencil size={15}/></button><button className="icon-button" title={c.archived?'Reactivate customer':'Move to past customers'} onClick={()=>c.archived?reactivateCustomer(c.id):archiveCustomer(c.id)}>{c.archived?<ArchiveRestore size={15}/>:<Archive size={15}/>}</button><button className="icon-button" title="Delete customer permanently" onClick={()=>void removeCustomer(c.id)}><Trash2 size={15}/></button></div></td></tr>;})}</tbody></table></div>}
    </div></div>}
    {page==='Services & pricing'&&<><div className="page-heading"><div><div className="eyebrow"><Wrench size={14}/> WHAT YOU OFFER</div><h1>Services</h1><p>{selectedService?'Customers assigned to this service.':mainServiceName?`Main service: ${mainServiceName}. Pin another service to change the default when booking.`:'Choose a service to see customers and job value. Pin one as your main service for new bookings.'}</p></div><div className="heading-actions">{selectedService&&<button className="button secondary" onClick={()=>setSelectedService(null)}><ChevronLeft size={16}/> All services</button>}<button className="button primary" onClick={()=>{setEditingService(null);setShowServiceForm(true);}}><Plus size={17}/> Add service</button></div></div>
    {!selectedService&&<div className="panel table-panel"><div className="panel-heading padded-heading"><div><h2>Your services</h2><p>{services.length} service{services.length===1?'':'s'} · customer count and total job value</p></div></div><div className="table-wrap"><table><thead><tr><th>Service</th><th>Customers</th><th>Total job value</th><th></th></tr></thead><tbody>{services.map((s,i)=>{const count=customersForService(s.name).length;const value=serviceJobValue(s.name);const isMain=s.name===mainServiceName;return <tr key={s.name} className={`service-row ${isMain?'service-row-main':''}`} onClick={()=>setSelectedService(s.name)}><td><div className="table-customer"><div className="customer-avatar service-avatar service-mark" style={{background:serviceColor(s.name),color:'#fff'}}><ServiceMark name={s.name} size={16} onColor /></div><div><strong>{s.name}</strong><small>{isMain?'Main service · used by default when adding jobs':'Tap to view assigned customers'}</small></div>{isMain&&<span className="main-badge"><Pin size={12}/> Main</span>}</div></td><td><span className="cycle-pill">{count} customer{count===1?'':'s'}</span></td><td><strong>{money(value)}</strong></td><td><div className="row-actions" onClick={e=>e.stopPropagation()}><button className={`button tiny ${isMain?'primary':'secondary'}`} title={isMain?'This is your main service':'Set as main service'} onClick={()=>setMainService(s.name)}><Pin size={14}/> {isMain?'Main':'Set main'}</button><button className="button tiny secondary" onClick={()=>{setEditingService(s);setShowServiceForm(true);}}>Rename</button><button className="icon-button" title="Remove service" onClick={()=>void removeService(s.name)}><Trash2 size={15}/></button></div></td></tr>})}</tbody></table>{services.length===0&&<EmptyState title="No services yet" text="Add your first service to start assigning customers." action="Add service" onClick={()=>{setEditingService(null);setShowServiceForm(true);}}/>}</div></div>}
    {selectedService&&(()=>{const service=services.find(s=>s.name===selectedService);const assigned=customersForService(selectedService);const available=unassignedForService(selectedService);const value=serviceJobValue(selectedService);const jobCount=appointments.filter(a=>a.service===selectedService&&a.status!=='Cancelled').length;const isMain=selectedService===mainServiceName;if(!service)return null;return <><div className="stats-grid compact-stats"><Stat icon={<Users size={19}/>} label="Assigned customers" value={String(assigned.length)} sub="On this service" tone="blue"/><Stat icon={<CircleDollarSign size={20}/>} label="Total job value" value={money(value)} sub={`${jobCount} active job${jobCount===1?'':'s'}`} tone="green"/><Stat icon={<CalendarCheck size={19}/>} label="Active jobs" value={String(jobCount)} sub="In calendar" tone="purple"/><Stat icon={<Pin size={19}/>} label="Main service" value={isMain?'Yes':'No'} sub={isMain?'Default when booking':'Pin to use by default'} tone="amber"/></div>
    <div className="panel table-panel"><div className="panel-heading padded-heading"><div><h2 className="service-detail-title"><span className="customer-avatar service-avatar service-mark" style={{background:serviceColor(selectedService),color:'#fff'}}><ServiceMark name={selectedService} size={16} onColor /></span><span>{selectedService}{isMain?' · Main':''}</span></h2><p>Customers assigned to this service</p></div><div className="heading-actions"><button className={`button ${isMain?'primary':'secondary'}`} onClick={()=>setMainService(selectedService)}><Pin size={15}/> {isMain?'Main service':'Set as main'}</button><button className="button secondary" onClick={()=>{setEditingService(service);setShowServiceForm(true);}}>Edit</button></div></div><div className="table-wrap"><table><thead><tr><th>Customer</th><th>Property</th><th>Cycle</th><th>Price</th><th>Contact</th><th></th></tr></thead><tbody>{assigned.map(c=><tr key={c.id} className="clickable-row" role="button" tabIndex={0} onClick={()=>openCustomerForm(c)} onKeyDown={e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();openCustomerForm(c);}}}><td><div className="table-customer"><div className="customer-avatar">{initials(c.name)}</div><div><strong>{c.name}</strong><small>{c.email||'No email'}</small></div></div></td><td><span>{c.address}</span><small className="table-sub">{[c.town,c.postcode].filter(Boolean).join(' · ')}</small></td><td><span className="cycle-pill">{serviceCycleLabel(customerLineFor(c,selectedService)||{frequency:c.frequency,oneOff:false})} · {c.duration} min</span></td><td><strong>{money(c.price)}</strong></td><td><span>{c.phone||'—'}</span></td><td><div className="row-actions" onClick={e=>e.stopPropagation()}><button className="button tiny secondary" onClick={()=>openSchedule(c.id)}>Book</button><button className="icon-button" title="Edit customer" onClick={()=>openCustomerForm(c)}><Pencil size={15}/></button><button className="icon-button" title="Remove from this service (keeps customer & history)" onClick={()=>unassignCustomerFromService(c.id,selectedService)}><X size={15}/></button></div></td></tr>)}</tbody></table>{assigned.length===0&&<EmptyState title="No customers on this service yet" text="Assign an existing customer below, or add a new customer with this service." action="Add customer" onClick={()=>openCustomerForm()}/>}</div></div>
    {!isMain&&<div className="panel table-panel" style={{marginTop:18}}><div className="panel-heading padded-heading"><div><h2>Assign a customer</h2><p>{mainServiceName?`Customers on ${mainServiceName} (main) appear here so you can add them to this service.`:'Customers not yet on this service'}</p></div></div>{available.length===0?<div className="success-empty"><CheckCircle2 size={20}/> Everyone available is already assigned.</div>:<div className="table-wrap"><table><thead><tr><th>Customer</th><th>Current service</th><th>Property</th><th></th></tr></thead><tbody>{available.map(c=><tr key={c.id} className="clickable-row" role="button" tabIndex={0} onClick={()=>openCustomerForm(c)} onKeyDown={e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();openCustomerForm(c);}}}><td><strong>{c.name}</strong></td><td><span className="cycle-pill">{customerServiceNames(c).join(', ')||'Unassigned'}</span></td><td><span>{[c.town,c.postcode].filter(Boolean).join(' · ')||'—'}</span></td><td><div className="row-actions" onClick={e=>e.stopPropagation()}><button className="button tiny primary" onClick={()=>assignCustomerToService(c.id,selectedService)}>Assign</button></div></td></tr>)}</tbody></table></div>}</div>}</>;})()}
    <div className="info-note"><AlertCircle size={17}/><p><strong>Tip:</strong> Customers on your main service also show under other services as “not assigned”, so you can add them without re-entering their details. Pin a main service to control the default when booking.</p></div></>}
   {page==='Finance'&&<FinancePage
    financeSource={financeSource}
    financePeriod={financePeriod}
    periodLabel={`${financePeriodTitle(financePeriod, financeRange.start)}${financePeriod==='week'?'':` · ${dateLabel(financeRange.start)} – ${dateLabel(financeRange.end)}`}`}
    financeRange={financeRange}
    financeJobs={financeJobs}
    financePaid={financePaid}
    financeUnpaid={financeUnpaid}
    financeInvoices={financeInvoices}
    financeAppointments={financeAppointments}
    financeBilled={financeBilled}
    financeCollected={financeCollected}
    financeOutstanding={financeOutstanding}
    payFrom={payFrom}
    payTo={payTo}
    periodPayCount={periodPayCount}
    periodPayTotal={periodPayTotal}
    payments={payments}
    businessId={businessId}
    invoiceNotice={invoiceNotice}
    checkingQuickFile={checkingQuickFile}
    financeTab={financeTab}
    onTabChange={setFinanceTab}
    onSourceChange={setFinanceSource}
    onPeriodChange={setFinancePeriod}
    onPrevPeriod={()=>setFinanceAnchor(anchor=>shiftFinanceAnchor(anchor, financePeriod, -1))}
    onNextPeriod={()=>setFinanceAnchor(anchor=>shiftFinanceAnchor(anchor, financePeriod, 1))}
    onToday={()=>setFinanceAnchor(addDays(0))}
    onPayFromChange={setPayFrom}
    onPayToChange={setPayTo}
    payChosenPeriod={payChosenPeriod}
    markJobPaid={markJobPaid}
    markJobUnpaid={markJobUnpaid}
    markJobCompleted={markJobCompleted}
    checkQuickFilePayments={checkQuickFilePayments}
    onExportCsv={()=>exportCSV(financeJobs.map(a=>({date:a.date,time:a.time,customer:customerName(a.customerId),service:a.service,status:a.status,amount:a.price,payment:isPaid(a.id)?'Paid':'Unpaid',paidAt:paymentFor(a.id)?.paidAt||''})))}
    customerName={customerName}
    isPaid={isPaid}
    paymentFor={paymentFor}
   />}
   {page==='Settings'&&<div className="page-scroll"><div className="page-heading"><div><div className="eyebrow"><Settings size={14}/> YOUR WORKSPACE</div><h1>Settings</h1><p>Configure your business details and booking preferences.</p></div></div><div className="settings-layout"><div className="panel settings-card"><h2>Calendar source</h2><p>Choose which appointments the schedule shows. The other calendar stays saved and is not mixed in. While Square is selected, changes go both ways.</p><div className="calendar-source-switch"><div className="segmented" role="group" aria-label="Calendar source"><button type="button" className={settings.calendarSource!=='square'?'chosen':''} onClick={()=>setSettings(current=>({...current,calendarSource:'setmore'}))}>Setmore</button><button type="button" className={settings.calendarSource==='square'?'chosen':''} onClick={()=>setSettings(current=>({...current,calendarSource:'square'}))}>Square</button></div><span>{settings.calendarSource==='square'?'Showing Square Appointments':'Showing Setmore'}</span></div><p className="setmore-import-hint">Setmore jobs and Square bookings stay separate. Finance has its own Setmore / Square switch. The same QuickFile invoice number can be linked on both calendars.</p></div><div className="panel settings-card"><h2>Square Appointments</h2><p>Square and this schedule stay in sync both ways. A visit you add, move or delete here is sent to Square, and changes made in Square show up here. Invoices are still created in QuickFile. You can also copy Setmore visits into Square for a date range — Setmore originals stay on the Setmore calendar.</p><ol className="setmore-import-list"><li>Sign in at <a href="https://developer.squareup.com/apps" target="_blank" rel="noreferrer">developer.squareup.com/apps</a> with the same Square account that has your appointments. OAuth is not needed.</li><li>Open your app, or choose <b>Add application</b> and name it MyPurePlan.</li><li>Open <b>Credentials</b>, switch to <b>Production</b>, choose <b>Show</b> and copy the access token. For a test account, copy the Sandbox token and set Environment below to Sandbox.</li><li>Paste the token here and press <b>Connect Square</b>, then <b>Sync appointments</b>. Set Calendar source to <b>Square</b>. After that, edits go both ways. The service name has to match a Square Appointments service. Done on a Square visit still creates the QuickFile invoice and does not cancel the Square booking.</li></ol><div className="form-grid"><label>Access token<input value={square.accessToken} onChange={e=>setSquare(current=>({...current,accessToken:e.target.value,connectedAt:null}))} placeholder="Personal access token" autoComplete="off" type="password"/></label><label>Environment<select value={square.environment} onChange={e=>setSquare(current=>({...current,environment:e.target.value as SquareEnvironment,connectedAt:null}))}><option value="production">Production</option><option value="sandbox">Sandbox</option></select></label><label>Location<select value={square.locationId} onChange={e=>setSquare(current=>({...current,locationId:e.target.value}))}><option value="">All locations</option>{square.locationId&&!squareLocations.some(location=>location.id===square.locationId)&&<option value={square.locationId}>{square.locationId}</option>}{squareLocations.map(location=><option key={location.id} value={location.id}>{location.name}</option>)}</select></label></div><div className="settings-inline-actions"><button type="button" className="button primary" disabled={squareBusy||!square.accessToken.trim()} onClick={()=>void testAndSaveSquare(square)}>{squareBusy?'Connecting…':(isSquareConnected(square)?'Re-test connection':'Connect Square')}</button>{isSquareConnected(square)&&<button type="button" className="button secondary" onClick={disconnectSquare}>Disconnect</button>}<button type="button" className="button secondary" disabled={syncingSquare||!isSquareConnected(square)} onClick={()=>void syncSquareAppointments()}>{syncingSquare?'Syncing…':'Sync appointments'}</button></div><div className="form-grid" style={{marginTop:14}}><label>Copy Setmore from<UkDateInput name="copySetmoreFrom" value={copySetmoreFrom} aria-label="Copy Setmore from" onIsoChange={setCopySetmoreFrom}/></label><label>Copy Setmore to<UkDateInput name="copySetmoreTo" value={copySetmoreTo} aria-label="Copy Setmore to" onIsoChange={setCopySetmoreTo}/></label></div><div className="settings-inline-actions"><button type="button" className="button secondary" disabled={copyingSetmoreToSquare||!isSquareConnected(square)} onClick={()=>void copySetmoreRangeToSquare()}>{copyingSetmoreToSquare?'Copying…':'Copy Setmore to Square'}</button><span className="setmore-import-hint">Creates matching Square bookings. Skips slots that already exist on Square. Does not delete Setmore.</span></div><div className="info-note"><AlertCircle size={17}/><p>{isSquareConnected(square)?<>Connected{square.merchantName?<> · <b>{square.merchantName}</b></>:null}{square.connectedAt?<> · {formatDateTime(square.connectedAt)}</>:null}{square.syncedAt?<> · last sync {formatDateTime(square.syncedAt)}</>:null}. The token stays on this device. While Square is the calendar, MyPurePlan checks Square about once a minute and sends your edits back. Sync covers 30 days back and 120 days ahead. Setmore jobs are not changed. Marking a visit done does not cancel it in Square. The QuickFile invoice still uses the credentials already saved here.</>:<>Not connected yet. Follow the steps above, then paste the access token and press Connect Square.</>}</p></div></div><div className="panel settings-card"><h2>Business profile</h2><p>These details appear in your workspace.</p><form onSubmit={e=>{e.preventDefault();void saveSettings(e.currentTarget);}} className="form-grid"><label>Business name<input name="name" defaultValue={settings.name} key={`name-${settings.name}`}/></label><label>Contact email<input name="email" type="email" defaultValue={settings.email} key={`email-${settings.email}`}/></label><label>Phone number<input name="phone" defaultValue={settings.phone} key={`phone-${settings.phone}`}/></label><label>Business postcode<input name="postcode" defaultValue={settings.postcode} key={`postcode-${settings.postcode}`}/></label><label>Default working days<select name="workingDays" defaultValue={settings.workingDays} key={`days-${settings.workingDays}`}><option>Monday to Friday</option><option>Monday to Saturday</option><option>Every day</option></select></label><label>Time zone<select name="timezone" defaultValue={settings.timezone} key={`tz-${settings.timezone}`}><option value="Europe/London">United Kingdom (GMT/BST)</option></select></label><div className="form-actions"><button className="button primary" type="submit">Save changes</button></div></form></div><div className="panel settings-card"><h2>Import from Setmore</h2><p>Upload a Setmore Excel (.xls / .xlsx) or CSV report to refresh customers, services, appointments, calendar and dashboard — without retyping.</p><div className="setmore-import-box"><button type="button" className="button primary" onClick={openSetmoreImport} disabled={importingSetmore}><Upload size={16}/> {importingSetmore?'Importing…':'Upload Setmore report'}</button><p className="setmore-import-hint">In Setmore go to <strong>Settings → Reports</strong> (or Basic Reporting), pick your date range, then download the report as <strong>.xls / .xlsx</strong> (CSV also works). You can also import customer contacts from Customers → Export.</p><ul className="setmore-import-list"><li>New customers are added; existing ones match by email, phone or name</li><li>Services and prices are created or updated from the report</li><li>Inside the report dates, Setmore replaces the schedule: matching jobs update, moves follow the booking, jobs without an invoice are removed, and an invoiced job that Setmore no longer lists stays on the calendar as Not in Setmore</li></ul>{selectedSetmoreImport&&<div className="setmore-last-import"><strong>{selectedSetmoreImport.id===lastSetmoreImport?.id?'Last import':'Import details'}</strong><p>Loaded <b>{formatDateTime(selectedSetmoreImport.importedAt)}</b>{selectedSetmoreImport.fileName?<>{' · file '}<b>{selectedSetmoreImport.fileName}</b></>:null}{selectedSetmoreImport.fileKind?<>{' · type '}<b>{selectedSetmoreImport.fileKind}</b></>:null}{selectedSetmoreImport.fileModifiedAt?<>{' · file saved '}<b>{formatDateTime(selectedSetmoreImport.fileModifiedAt)}</b></>:null}</p>{selectedSetmoreImport.summaryLine?<p>{selectedSetmoreImport.summaryLine}</p>:null}{selectedSetmoreImport.coverageFrom&&selectedSetmoreImport.coverageTo?<p>Jobs in that file: <b>{dateLabel(selectedSetmoreImport.coverageFrom)}</b>{selectedSetmoreImport.coverageFrom!==selectedSetmoreImport.coverageTo?<>{' – '}<b>{dateLabel(selectedSetmoreImport.coverageTo)}</b></>:null}</p>:null}{typeof selectedSetmoreImport.rowsWithSchedule==='number'?<p>Schedule rows read: <b>{selectedSetmoreImport.rowsWithSchedule}</b>{typeof selectedSetmoreImport.rowsCustomerOnly==='number'?<>{' · customer-only '}<b>{selectedSetmoreImport.rowsCustomerOnly}</b></>:null}</p>:null}<p className="setmore-next-hint">Export every date you changed in Setmore. MyPurePlan replaces the schedule only between the first and last date in that file.</p></div>}{setmoreImportHistory.length>0&&<div className="setmore-import-history"><strong>Upload history</strong><p className="setmore-import-hint">Tap an upload to see the same details as above.</p><div className="setmore-import-history-list">{setmoreImportHistory.map(entry=>{const selected=entry.id===(selectedSetmoreImport?.id);return <button type="button" className={`setmore-import-history-row${selected?' is-selected':''}`} key={entry.id||entry.importedAt} onClick={()=>setSelectedSetmoreImportId(entry.id)} aria-pressed={selected}><div className="setmore-import-history-main"><b>{formatDateTime(entry.importedAt)}</b><span>{entry.fileName||'Setmore file'}</span></div><div className="setmore-import-history-meta">{entry.coverageFrom&&entry.coverageTo?<span>{dateLabel(entry.coverageFrom)}{entry.coverageFrom!==entry.coverageTo?<>{' – '}{dateLabel(entry.coverageTo)}</>:null}</span>:<span>No job dates</span>}{entry.fileModifiedAt?<span>File saved {formatDateTime(entry.fileModifiedAt)}</span>:null}</div></button>;})}</div></div>}</div><div className="info-note"><AlertCircle size={17}/><p>Inside the dates in the file, Setmore is the schedule{businessId?' and the change syncs to Supabase':''}. Jobs outside that range stay. A job with no invoice that only exists in MyPurePlan, and falls inside those dates, is removed. An invoiced job that Setmore no longer lists stays on the calendar, marked Not in Setmore, and stays done.</p></div></div><div className="panel settings-card"><h2>QuickFile</h2><p>Invoices use one connection: the REST API token. Account number, API key and Application ID are not a second login.</p>
    <div className="form-grid">
      <label>REST API token<input value={quickFile.restToken} onChange={e=>setQuickFile(s=>({...s,restToken:e.target.value,connectedAt:null}))} placeholder="Personal bearer token from Account Settings → API" autoComplete="off" type="password"/></label>
      <label>VAT on invoices<select value={quickFile.vatMode} onChange={e=>setQuickFile(s=>({...s,vatMode:e.target.value as QuickFileVatMode}))}><option value="exempt">No VAT / exempt</option><option value="standard20_gross">VAT 20% (price is gross)</option><option value="standard20_net">VAT 20% (price is net)</option></select></label>
    </div>
    <div className="settings-inline-actions">
      <button type="button" className={`button primary${isQuickFileConnected(quickFile)?' is-saved':''}`} disabled={quickFileBusy||isQuickFileConnected(quickFile)||!quickFile.restToken.trim()} onClick={()=>void testAndSaveQuickFile(quickFile)}>{quickFileBusy?'Connecting…':(isQuickFileConnected(quickFile)?'Connected':'Connect')}</button>
      {isQuickFileConnected(quickFile)&&<button type="button" className="button secondary" onClick={disconnectQuickFile}>Disconnect</button>}
    </div>
    <div className="info-note"><AlertCircle size={17}/><p>{isQuickFileConnected(quickFile)&&quickFile.restToken.trim()?<>Connected with the REST API token{quickFile.connectedAt?<> · {formatDateTime(quickFile.connectedAt)}</>:null}. VAT: <b>{vatModeLabel(quickFile.vatMode)}</b>. Done creates the invoice in QuickFile. Check QuickFile reads whether that invoice is paid.</>:<>Not connected. In QuickFile open Account Settings → Third Party Integration → API, create a personal bearer token with Clients and Invoices, paste it above and press Connect QuickFile.</>}</p></div>
    <div className="settings-subsection">
      <h3>Payment notifications</h3>
      <p>Optional, and separate from the token. When a customer pays in QuickFile, this tells MyPurePlan straight away. It does not create invoices.</p>
      <div className="form-grid">
        <label>Account number<input value={quickFile.accNumber} onChange={e=>setQuickFile(s=>({...s,accNumber:e.target.value}))} placeholder="Numeric account number, not your email" autoComplete="off"/></label>
        <label>Webhook secret<input value={quickFile.webhookSecret} onChange={e=>setQuickFile(s=>({...s,webhookSecret:e.target.value}))} placeholder="Secret from QuickFile webhooks" autoComplete="off" type="password"/></label>
      </div>
      <div className="settings-inline-actions">
        <button type="button" className={`button secondary${quickFile.accNumber.trim()===savedWebhook.accNumber&&quickFile.webhookSecret.trim()===savedWebhook.webhookSecret&&quickFile.webhookSecret.trim()?' is-saved':''}`} disabled={quickFileBusy||!quickFile.accNumber.trim()||!quickFile.webhookSecret.trim()||(quickFile.accNumber.trim()===savedWebhook.accNumber&&quickFile.webhookSecret.trim()===savedWebhook.webhookSecret)} onClick={()=>void saveWebhookSecret()}>{quickFile.accNumber.trim()===savedWebhook.accNumber&&quickFile.webhookSecret.trim()===savedWebhook.webhookSecret&&quickFile.webhookSecret.trim()?'Webhook saved':'Save'}</button>
      </div>
      <div className="info-note"><AlertCircle size={17}/><p>{quickFile.accNumber.trim()&&quickFile.webhookSecret.trim()?'Webhook secret is saved. ':''}In QuickFile open Account settings → 3rd party integrations → Webhooks, paste <b>https://mypureplan.vercel.app/api/quickfile/webhook</b>, and enable invoice paid and payment events. This needs the Power User plan. You can also press Check QuickFile in Finance without a webhook.</p></div>
    </div>
    <details className="settings-legacy">
      <summary>Older API, not used</summary>
      <p>QuickFile’s previous API no longer answers. These values stay saved and are ignored while the REST token is set.</p>
      <div className="form-grid">
        <label>API key<input value={quickFile.apiKey} onChange={e=>setQuickFile(s=>({...s,apiKey:e.target.value}))} placeholder="Old API key" autoComplete="off" type="password"/></label>
        <label>Application ID<input value={quickFile.applicationId} onChange={e=>setQuickFile(s=>({...s,applicationId:e.target.value}))} placeholder="Old application id" autoComplete="off"/></label>
      </div>
    </details>
  </div>
  <div className="panel settings-card"><h2>Message template</h2><p>Text a customer about a visit. Leave it empty to start from a blank message.</p><label>Message<textarea rows={4} value={settings.appointmentMessage} onChange={e=>setSettings(s=>({...s,appointmentMessage:e.target.value}))} placeholder="Hi {name}, ..."/></label><p className="field-hint">Use {"{name}"} for the customer's first name. Saves automatically.</p></div>
  <div className="panel settings-card"><h2>Booking preferences</h2><p>Choose how appointments are handled.</p><button type="button" className="preference-row preference-toggle" onClick={()=>setSettings(s=>{const next={...s,preventOverlap:!s.preventOverlap};flash(next.preventOverlap?'Overlap protection enabled.':'Overlap protection disabled.');return next;})}><div><strong>Prevent overlapping appointments</strong><span>Do not allow two jobs to start at the same time.</span></div><span className={settings.preventOverlap?'toggle-on':'toggle-off'}><i/></span></button><button type="button" className="preference-row preference-toggle" onClick={()=>setSettings(s=>{const next={...s,useRecurring:!s.useRecurring};flash(next.useRecurring?'Recurring cycles enabled.':'Recurring cycles disabled.');return next;})}><div><strong>Use recurring customer cycles</strong><span>Track regular visits every 4, 6, 8, 10 or 12 weeks.</span></div><span className={settings.useRecurring?'toggle-on':'toggle-off'}><i/></span></button><div className="info-note"><AlertCircle size={17}/><p>Preferences save automatically. Business profile is stored locally{businessId?' and synced to Supabase':''}.</p></div></div></div></div>}
  </div><footer className="footer"><span>© 2026 MyPurePlan</span><span>Built for independent window cleaning businesses</span><span className="footer-status"><i/> {businessId?cloudStatus:'Demo workspace'}</span></footer></main>
  <input ref={setmoreFileRef} type="file" accept=".xls,.xlsx,.xlsm,.csv,text/csv,.txt,text/plain,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" hidden onChange={e=>void handleSetmoreFile(e.target.files?.[0]??null)}/>
  {notice&&<div className="toast"><CheckCircle2 size={17}/>{notice}<button onClick={()=>setNotice('')}><X size={15}/></button></div>}
  {showAdd&&<Modal title={editingAppointment?`Edit appointment · ${customerName(editingAppointment.customerId)}`:scheduleCustomer?`Schedule ${scheduleCustomer.name}`:'New appointment'} subtitle={editingAppointment?(needsInvoiceLink(editingAppointment)?'Change the visit, then press Done to invoice and finish.':'Update the visit details, then press Save.'):scheduleCustomer?'Review the last visit, then set date and service.':'Add a job to your working calendar.'} onClose={closeSchedule}><form className="modal-form" onSubmit={e=>{e.preventDefault();void saveAppointment(e.currentTarget)}} key={`schedule-${scheduleFormKey}-${editingAppointment?.id||scheduleCustomerId||'new'}`}>
    {editingAppointment&&(()=>{const live=appointments.find(a=>a.id===editingAppointment.id)||editingAppointment;const outcome=jobOutcome(live);return <div className="job-outcome-card"><div className="last-visit-label">Status</div><p className="outcome-help">{zeroCharge(live)?'This visit is £0, so it is treated as paid.':isSetmoreNoShow(live)?'No-show in Setmore. The visit stays on the calendar, but no work was done so it cannot be paid.':needsInvoiceLink(live)?'Done saves the visit and opens invoicing - the visit only counts as finished once you create the invoice (QuickFile, local, or an existing QuickFile number, including paid). Twin visits on the other calendar can share the same number.':outcome==='done'?(`Done · QuickFile invoice ${live.quickfileInvoiceNumber||live.quickfileInvoiceId}.`):'Done and paid.'}</p>{live.quickfileInvoiceId&&<p className="outcome-help"><FileText size={14}/> {live.quickfileInvoiceId<0?'Invoiced locally':<>Invoiced in QuickFile{live.quickfileInvoiceNumber?` as ${live.quickfileInvoiceNumber}`:''}</>}{live.quickfileInvoicedAt?` · ${formatDateTime(live.quickfileInvoicedAt)}`:''}</p>}{live.missingFromSetmore&&<p className="outcome-help">This visit is no longer in the latest Setmore report. The invoice stays, and the job stays on the calendar.</p>}</div>;})()}
    {!editingAppointment&&scheduleCustomer&&lastVisit&&<div className="last-visit-card"><div className="last-visit-label">Last visit</div><div className="last-visit-grid"><span><strong>Date</strong>{dateLabel(lastVisit.date)}</span><span><strong>Time</strong>{lastVisit.time}</span><span><strong>Price</strong>{money(lastVisit.price)}</span><span><strong>Service</strong>{lastVisit.service}</span></div>{lastVisit.notes?<p className="last-visit-note"><AlertCircle size={14}/><span>{lastVisit.notes}</span></p>:<p className="last-visit-note muted-note">No job notes from the last visit.</p>}{scheduleCustomer.notes?<p className="last-visit-note customer-note-hint"><AlertCircle size={14}/><span><strong>Customer notes:</strong> {scheduleCustomer.notes}</span></p>:null}</div>}
    {!editingAppointment&&scheduleCustomer&&!lastVisit&&<div className="last-visit-card"><div className="last-visit-label">Last visit</div><p className="last-visit-note muted-note">No previous appointment found for this customer.</p>{scheduleCustomer.notes?<p className="last-visit-note customer-note-hint"><AlertCircle size={14}/><span><strong>Customer notes:</strong> {scheduleCustomer.notes}</span></p>:null}</div>}
    <label>Customer<select name="customerId" required defaultValue={editingAppointment?.customerId||scheduleCustomer?.id||''} onChange={e=>applyAppointmentCustomerDefaults(e.target.value)}><option value="" disabled>Select a customer</option>{(editingAppointment?customers.filter(c=>!c.archived||c.id===editingAppointment.customerId):activeCustomers).map(c=><option value={c.id} key={c.id}>{c.name} — {c.postcode}{c.archived?' (past)':''}</option>)}</select></label><div className="form-row"><label>Date<UkDateInput name="date" defaultValue={editingAppointment?.date||scheduleDate} onIsoChange={isoDate=>{setScheduleDate(isoDate);if(!editingAppointment)return;const updated={...editingAppointment,date:isoDate};setEditingAppointment(updated);setAppointments(p=>resolveOverlappingAppointments(cascadeFollowingAppointments(p, updated)));}} required/></label><label>Start time<input name="time" type="time" key={`time-${editingAppointment?.id||'new'}-${scheduleDate}-${suggestedStartTime}`} defaultValue={suggestedStartTime} required onChange={e=>{if(!editingAppointment)return;const nextTime=e.target.value.slice(0,5);if(!/^\d{2}:\d{2}$/.test(nextTime))return;const updated={...editingAppointment,time:nextTime,date:scheduleDate||editingAppointment.date};setEditingAppointment(updated);setAppointments(p=>resolveOverlappingAppointments(cascadeFollowingAppointments(p, updated)));}}/></label></div><div className="form-row"><label>Service<select name="service" defaultValue={editingAppointment?.service||scheduleCustomer?.service||defaultServiceName} onChange={e=>{const selectedName=e.target.value;const customerId=(document.querySelector('select[name=customerId]') as HTMLSelectElement|null)?.value;if(customerId){applyAppointmentCustomerDefaults(customerId,{serviceName:selectedName,syncServiceSelect:false});return;}const catalogItem=services.find(x=>x.name===selectedName);const priceInput=document.getElementById('appointment-price') as HTMLInputElement|null;const durationInput=document.getElementById('appointment-duration') as HTMLInputElement|null;const cycleInput=document.getElementById('appointment-cycle') as HTMLSelectElement|null;if(durationInput)durationInput.value=String(catalogItem?.duration??30);if(priceInput)priceInput.value=catalogItem&&catalogItem.price>0?String(catalogItem.price):'';if(cycleInput)cycleInput.value='oneoff';}}>{services.map(s=><option key={s.name} value={s.name}>{s.name}{s.name===mainServiceName?' (main)':''}</option>)}</select></label><label>Cycle<select id="appointment-cycle" name="cycle" defaultValue={editingAppointment?.oneOff?'oneoff':(()=>{const line=scheduleCustomer?customerLineFor(scheduleCustomer,editingAppointment?.service||scheduleCustomer.service||defaultServiceName):null;if(line?.oneOff)return 'oneoff';return String(editingAppointment?.frequency||line?.frequency||scheduleCustomer?.frequency||6);})()}><option value="oneoff">One-off</option>{CYCLE_WEEKS.map(w=><option key={w} value={w}>Every {w} weeks</option>)}</select></label></div><div className="form-row"><label>Duration (minutes)<input id="appointment-duration" name="duration" type="number" min="10" step="5" defaultValue={editingAppointment?.duration??scheduleCustomer?.duration??defaultService?.duration??30} required onChange={e=>{if(!editingAppointment)return;const nextDuration=Math.max(5,Number(e.target.value)||30);const updated={...editingAppointment,duration:nextDuration,date:scheduleDate||editingAppointment.date};setEditingAppointment(updated);setAppointments(p=>resolveOverlappingAppointments(cascadeFollowingAppointments(p, updated)));}}/></label><label className="visit-price">Price for this visit (£)<input id="appointment-price" className="price-input" name="price" type="number" min="0" step="0.01" inputMode="decimal" defaultValue={editingAppointment?.price??(scheduleCustomer&&scheduleCustomer.price>0?scheduleCustomer.price:undefined)} placeholder="0.00" required/><small className="field-hint">This visit only — does not change the customer’s regular rate.</small></label></div><label>Job notes (this visit only)<textarea name="notes" rows={2} defaultValue={editingAppointment?.notes||''} placeholder="Notes for this appointment only — not the customer profile notes..."/></label><div className="modal-actions appointment-actions"><div className="appointment-actions-group"><button type="button" className="button secondary" onClick={openAppointmentCustomer}><Users size={16}/> Customer card</button>{editingAppointment&&<button type="button" className="button secondary" onClick={()=>openClientMessage(editingAppointment)}><MessageCircle size={16}/> Message</button>}</div><div className="appointment-actions-group"><button type="button" className="button secondary" onClick={closeSchedule}>Cancel</button>{editingAppointment&&<button type="button" className="button secondary danger" onClick={()=>{const id=editingAppointment.id;closeSchedule();void removeAppointment(id);}}>Delete</button>}<button className="button primary" type="submit">{editingAppointment?(needsInvoiceLink(appointments.find(a=>a.id===editingAppointment.id)||editingAppointment)?<><Check size={16}/> Done</>:<><Check size={16}/> Save</>):<><Plus size={16}/> Create appointment</>}</button></div></div></form></Modal>}
  {clientMessageAppointment&&<Modal stacked title={`Message · ${customerName(clientMessageAppointment.customerId)}`} subtitle={`${dateLabel(clientMessageAppointment.date)} · ${clientMessageAppointment.time} · ${clientMessageAppointment.service}`} onClose={()=>setClientMessageAppointment(null)} action={<button type="button" className="icon-button" title="Message settings" onClick={()=>setShowMessageSettings(true)}><Settings size={17}/></button>}><div className="modal-form"><div className="form-row"><button type="button" className="button secondary tiny" onClick={()=>setClientMessageText('')}>Blank</button><button type="button" className="button secondary tiny" onClick={()=>setClientMessageText(defaultClientMessage(clientMessageAppointment))}>Use template</button></div><label>Message<textarea rows={6} value={clientMessageText} onChange={e=>setClientMessageText(e.target.value)} placeholder="Type the message text..."/></label>{customerPhone(clientMessageAppointment.customerId)?<p className="field-hint">Choose SMS or WhatsApp. The app opens with this message ready — you still press send there.</p>:<p className="field-hint">No phone number saved for this customer. Add one on their customer card first.</p>}<div className="modal-actions"><button type="button" className="button secondary" onClick={()=>setClientMessageAppointment(null)}>Cancel</button><button type="button" className="button secondary" disabled={!customerPhone(clientMessageAppointment.customerId)} onClick={()=>sendClientMessage('sms')}><Smartphone size={16}/> SMS</button><button type="button" className="button primary" disabled={!customerPhone(clientMessageAppointment.customerId)} onClick={()=>sendClientMessage('whatsapp')}><Send size={16}/> WhatsApp</button></div></div></Modal>}
  {showMessageSettings&&<Modal stacked title="Message settings" subtitle="Write the template used by the Message button. Use {name} for the customer's first name." onClose={()=>setShowMessageSettings(false)}><div className="modal-form"><label>Template<textarea rows={6} value={settings.appointmentMessage} onChange={e=>setSettings(s=>({...s,appointmentMessage:e.target.value}))} placeholder="Hi {name}, ..." autoFocus/></label><p className="field-hint">Leave empty to send a blank message. Saves automatically.</p><div className="modal-actions"><button type="button" className="button secondary" onClick={()=>setSettings(s=>({...s,appointmentMessage:defaultSettings.appointmentMessage}))}>Reset to default</button><button type="button" className="button primary" onClick={()=>setShowMessageSettings(false)}>Done</button></div></div></Modal>}
  {showCustomer&&<Modal wide={Boolean(editingCustomer)} stacked={showAdd} title={editingCustomer?(editingCustomer.archived?'Past customer':'Customer'):'Add customer'} subtitle={editingCustomer?(editingCustomer.archived?'This customer is archived. Reactivate them to schedule again.':'Services, visit history, and contact details in one place.'):'Save a customer, property details, and one or more services.'} onClose={closeCustomerForm}><form className="modal-form" key={editingCustomer?.id||'new-customer'} onSubmit={e=>{e.preventDefault();saveCustomerForm(e.currentTarget)}}><label>Customer name<input name="name" defaultValue={editingCustomer?.name||''} placeholder="e.g. Jamie Smith" required/></label><div className="form-row"><label>Email address<input name="email" type="email" defaultValue={editingCustomer?.email||''} placeholder="jamie@example.com"/></label><label>Phone number<input name="phone" type="tel" defaultValue={editingCustomer?.phone||''} placeholder="+44 7..." /></label></div><label>Additional phone<input name="phone2" type="tel" defaultValue={editingCustomer?.phone2||''} placeholder="+44 7..."/></label><label>Property address<input name="address" defaultValue={editingCustomer?.address||''} placeholder="House number and street" required/></label><div className="form-row"><label>Town / locality<input name="town" defaultValue={editingCustomer?.town||''} placeholder="e.g. Sidcup" required/></label><label>Postcode<input name="postcode" defaultValue={editingCustomer?.postcode||''} placeholder="DA15 8AB" required/></label></div><CustomerServiceEditor catalog={services} initialLines={editingCustomer?.serviceLines||[]} defaultServiceName={editingCustomer?.service||selectedService||defaultServiceName} allowEmpty={Boolean(editingCustomer)}/><label>Customer notes<textarea name="notes" rows={3} defaultValue={editingCustomer?.notes||''} placeholder="Setmore customer notes — stay on the customer profile, separate from job notes..."/></label><p className="field-hint">Customer notes come from the Setmore customer profile. Job notes on each appointment are separate.</p>
    {editingCustomer&&<div className="customer-history">
      <div className="customer-history-head">
        <div>
          <strong>Window quotes</strong>
          <p>These stay on the customer card and do not change the price you set by hand.</p>
        </div>
      </div>
      {windowQuotes.filter(quote=>quote.customerId===editingCustomer.id).length===0?<div className="customer-history-empty">No window quotes for this customer yet.</div>:<div className="customer-history-list">{windowQuotes.filter(quote=>quote.customerId===editingCustomer.id).map(quote=><div className="customer-history-row" key={quote.id}><div className="customer-history-main"><strong>{new Date(quote.createdAt).toLocaleString('en-GB')}</strong><span>{quote.mode==='manual'?'Manual':'AI'} · {quote.plan==='oneoff'?'First clean':quote.plan==='8weeks'?'Every 8 weeks':'Every 4 weeks'}{quote.notes?` · ${quote.notes}`:''}</span></div><div className="customer-history-meta"><strong>{money(quote.price)}</strong></div></div>)}</div>}
    </div>}
    {editingCustomer&&<div className="customer-history">
      <div className="customer-history-head">
        <div>
          <strong>Visit history</strong>
          <p>{customerHistoryPeriod==='all'?'All recorded jobs for this customer.':`${dateLabel(customerHistoryRange!.start)} – ${dateLabel(customerHistoryRange!.end)}`}</p>
        </div>
        <div className="segmented" role="group" aria-label="History period">
          <button type="button" className={customerHistoryPeriod==='week'?'chosen':''} onClick={()=>setCustomerHistoryPeriod('week')}>Week</button>
          <button type="button" className={customerHistoryPeriod==='month'?'chosen':''} onClick={()=>setCustomerHistoryPeriod('month')}>Month</button>
          <button type="button" className={customerHistoryPeriod==='year'?'chosen':''} onClick={()=>setCustomerHistoryPeriod('year')}>Year</button>
          <button type="button" className={customerHistoryPeriod==='all'?'chosen':''} onClick={()=>setCustomerHistoryPeriod('all')}>All</button>
        </div>
      </div>
      <div className="customer-history-summary">
        <span><b>{customerHistoryJobs.length}</b> job{customerHistoryJobs.length===1?'':'s'}</span>
        <span><b>{money(customerHistoryTotal)}</b> total</span>
        <span><b>{new Set(customerHistoryJobs.map(a=>a.service)).size}</b> service{new Set(customerHistoryJobs.map(a=>a.service)).size===1?'':'s'}</span>
        <button type="button" className="button tiny secondary" onClick={()=>{closeCustomerForm();openSchedule(editingCustomer.id);}}>Book next visit</button>
      </div>
      {editingCustomer.serviceLines?.length>0&&<div className="customer-service-chips">{editingCustomer.serviceLines.map(line=>{const svc=services.find(s=>s.name===line.service);const accent=resolveServiceColor(svc?.color,services.findIndex(s=>s.name===line.service));return <span className="customer-service-chip" key={line.service} style={{borderColor:`${accent}66`}}><strong style={{color:accent}}>{line.service}</strong><em>{serviceCycleLabel(line)}</em><i>{money(line.price)} · {line.duration} min</i></span>;})}</div>}
      {customerHistoryJobs.length===0?<div className="customer-history-empty">No jobs in this period.</div>:<div className="customer-history-list">{customerHistoryJobs.map(a=><button type="button" className={`customer-history-row ${isSetmoreNoShow(a)?'is-noshow':`outcome-${jobOutcome(a)}`}`} key={a.id} onClick={()=>{closeCustomerForm();openEditAppointment(a);}}><div className="customer-history-main"><strong>{dateLabel(a.date)} · {a.time}</strong><span>{a.service} · {cycleLabel(a)}</span></div><div className="customer-history-meta">{isSetmoreNoShow(a)?<span className="status status-cancelled"><i/>No-show</span>:<Status status={a.status}/>}<strong>{money(a.price)}</strong></div></button>)}</div>}
    </div>}
    <div className="modal-actions"><button type="button" className="button secondary" onClick={closeCustomerForm}>Cancel</button>{editingCustomer&&!editingCustomer.archived&&<button type="button" className="button secondary" onClick={()=>archiveCustomer(editingCustomer.id)}><Archive size={15}/> Move to past</button>}{editingCustomer&&editingCustomer.archived&&<button type="button" className="button secondary" onClick={()=>reactivateCustomer(editingCustomer.id)}><ArchiveRestore size={15}/> Reactivate</button>}{editingCustomer&&<button type="button" className="button secondary" onClick={()=>{const id=editingCustomer.id;closeCustomerForm();void removeCustomer(id);}}>Delete permanently</button>}<button className="button primary" type="submit">{editingCustomer?'Save changes':'Save customer'}</button></div></form></Modal>}
  {showServiceForm&&<Modal title={editingService?'Edit service':'Add service'} subtitle={editingService?'Update the name.':'Create a service customers can be assigned to.'} onClose={()=>{setShowServiceForm(false);setEditingService(null);}}><form className="modal-form" onSubmit={e=>{e.preventDefault();saveServiceForm(e.currentTarget);}}><label>Service name<input name="name" defaultValue={editingService?.name??''} placeholder="e.g. Window cleaning" required/></label><div className="modal-actions"><button type="button" className="button secondary" onClick={()=>{setShowServiceForm(false);setEditingService(null);}}>Cancel</button><button className="button primary" type="submit">{editingService?'Save changes':'Add service'}</button></div></form></Modal>}

  {invoiceChoiceId&&(()=>{const anchor=appointments.find(job=>job.id===invoiceChoiceId);if(!anchor)return null;const items=invoiceChoiceItems(anchor);if(!items.length)return null;const anchorKey=`job:${anchor.id}`;const selected=items.filter(item=>item.key===anchorKey||invoiceChoiceKeys.includes(item.key));const total=selected.reduce((sum,item)=>sum+(Number(item.price)||0),0);const busy=Boolean(invoicingAppointmentId);const several=items.length>1;return <div className="modal-backdrop invoice-prompt" onMouseDown={e=>{if(e.target===e.currentTarget&&!busy)closeInvoiceChoice();}}><div className="invoice-prompt-card" role="dialog" aria-modal="true" aria-labelledby="invoice-prompt-title"><h2 id="invoice-prompt-title">QuickFile or local?</h2><p>{customerName(anchor.customerId)} · {dateLabel(anchor.date)} · {money(total)}</p>{several&&<p className="day-invoice-hint">This customer has {items.length} services on this day. Tick the ones to put on this one invoice — the visit you opened stays on it.</p>}{(()=>{const twins=otherCalendarTwins(anchor);if(!twins.length)return null;return <label className="invoice-twin-toggle"><input type="checkbox" checked={attachInvoiceTwin} disabled={busy} onChange={e=>setAttachInvoiceTwin(e.target.checked)}/><span>Also link on the other calendar ({twins.map(job=>`${job.time} · ${job.service}`).join(', ')})</span></label>;})()}{several&&<ul className="invoice-choice-lines">{items.map(item=>{const locked=item.key===anchorKey;const checked=locked||invoiceChoiceKeys.includes(item.key);return <li key={item.key} className={locked?'is-current':''}><label><input type="checkbox" checked={checked} disabled={busy||locked} onChange={()=>{if(locked)return;setInvoiceChoiceKeys(prev=>prev.includes(item.key)?prev.filter(key=>key!==item.key):[...prev,item.key]);}}/><span>{item.detail} · {item.service}</span></label><strong>{money(item.price)}</strong></li>;})}</ul>}<div className="modal-actions"><button type="button" className="button secondary" disabled={busy} onClick={closeInvoiceChoice}>Cancel</button><button type="button" className="button secondary" disabled={busy||!selected.length} onClick={()=>void confirmInvoiceChoice('local')}>{busy?'Saving…':'Local'}</button><button type="button" className="button primary" disabled={busy||!selected.length||!isQuickFileConnected(quickFile)} onClick={()=>void confirmInvoiceChoice('quickfile')}>{busy?'Invoicing…':'QuickFile'}</button></div>{showExistingInvoice?<div className="existing-invoice"><label>Existing QuickFile number<input value={existingInvoiceNumber} onChange={e=>setExistingInvoiceNumber(e.target.value)} placeholder="Invoice number" inputMode="numeric" autoComplete="off" disabled={busy||!isQuickFileConnected(quickFile)}/></label><button type="button" className="button secondary" disabled={busy||!selected.length||!existingInvoiceNumber.trim()||!isQuickFileConnected(quickFile)} onClick={()=>void assignExistingQuickFileInvoice()}>{busy?'Assigning…':'Use this number'}</button><p>Links this QuickFile number even if the visit is local-only or the invoice is already paid. Other visits that already use this number keep it.</p></div>:<button type="button" className="existing-invoice-toggle" disabled={busy||!isQuickFileConnected(quickFile)} onClick={()=>setShowExistingInvoice(true)}>Use an existing QuickFile number</button>}</div></div>;})()}
   {dayInvoiceOpen&&(()=>{const jobs=dayInvoiceJobs();const outstanding=jobs.filter(job=>needsInvoiceLink(job));const selected=outstanding.filter(job=>dayInvoiceKeys.includes(job.id));const total=selected.reduce((sum,job)=>sum+(Number(job.price)||0),0);const invoiceCount=dayInvoiceCombine?new Set(selected.map(job=>job.customerId)).size:selected.length;return <Modal wide behind={showAdd} title="Send day to QuickFile" subtitle={`${dateLabel(dayInvoiceDate)} · ${jobs.length} visit${jobs.length===1?'':'s'} · ${selected.length} to invoice · ${invoiceCount} invoice${invoiceCount===1?'':'s'} · ${money(total)}`} onClose={closeDayInvoices}><div className="modal-form"><p className="day-invoice-hint">Tick the visits to invoice now, then send them to QuickFile in one go. Press a visit to edit it — the calendar still invoices single visits when you press one there.</p><label className="invoice-twin-toggle"><input type="checkbox" checked={dayInvoiceCombine} disabled={dayInvoiceBusy} onChange={e=>setDayInvoiceCombine(e.target.checked)}/><span>One invoice per customer · when the same customer has more than one service on this day, they go on one invoice. Turn off to send each visit alone.</span></label>{jobs.length===0?<div className="day-invoice-empty">No visits on this day.</div>:<ul className="day-invoice-lines">{jobs.map(job=>{const canSend=needsInvoiceLink(job);const checked=dayInvoiceKeys.includes(job.id);const state=canSend?(job.quickfileInvoiceId!=null&&job.quickfileInvoiceId<0?'Local invoice':'Needs invoice'):(job.quickfileInvoiceId&&job.quickfileInvoiceId>0?`Invoiced ${job.quickfileInvoiceNumber||''}`.trim():'No invoice needed');return <li key={job.id} className={`${checked?'is-checked':''}${canSend?'':' is-linked'}`}><input type="checkbox" checked={checked} disabled={!canSend||dayInvoiceBusy} onChange={()=>toggleDayInvoice(job.id)} aria-label={`Invoice ${customerName(job.customerId)}`}/><button type="button" className="day-invoice-open" disabled={dayInvoiceBusy} onClick={()=>{const appointment=appointments.find(a=>a.id===job.id);if(appointment)openEditAppointment(appointment);}}><span className="day-invoice-when"><b>{job.time}</b><small>{timeRange(job)}</small></span><span className="day-invoice-who"><strong>{customerName(job.customerId)}</strong><small>{job.service}{job.address?` · ${job.address}`:''}</small></span><span className="day-invoice-state">{state}</span><strong className="day-invoice-price">{money(job.price)}</strong></button></li>;})}</ul>}<div className="modal-actions"><button type="button" className="button secondary" disabled={dayInvoiceBusy} onClick={closeDayInvoices}>Cancel</button><button type="button" className="button primary" disabled={dayInvoiceBusy||!selected.length} onClick={()=>void invoiceDaySelected()}>{dayInvoiceBusy?'Sending…':selected.length?`Send ${selected.length} as ${invoiceCount} invoice${invoiceCount===1?'':'s'}`:'Send to QuickFile'}</button></div></div></Modal>;})()}
  {planOpen&&<div className="plan-window-backdrop" onMouseDown={e=>{if(e.target===e.currentTarget)setPlanOpen(false);}}><div className="plan-window" role="dialog" aria-modal="true" aria-label="To Plan" onKeyDown={e=>{if(e.key==='Escape'){e.stopPropagation();setPlanOpen(false);}}}><SetmorePlan customers={setmorePlanRows} cycle={planCycle} setCycle={setPlanCycle} search={planSearch} setSearch={setPlanSearch} showPlanned={showPlannedSetmore} setShowPlanned={setShowPlannedSetmore} onToggle={togglePlannedSetmore} onHold={holdSetmoreCustomer} onRelease={releaseSetmoreCustomer} onOpen={id=>{const customer=customers.find(c=>c.id===id);if(customer)openCustomerForm(customer);}} onClose={()=>setPlanOpen(false)} dateLabel={dateLabel}/></div></div>}
 </div>;
}
function Stat({icon,label,value,sub,tone}:{icon:React.ReactNode;label:string;value:string;sub:string;tone:string}){return <div className="stat-card"><div className={`stat-icon tone-${tone}`}>{icon}</div><div className="stat-copy"><span>{label}</span><strong>{value}</strong><small>{sub}</small></div><ArrowUpRight className="stat-arrow" size={15}/></div>}
function Status({status}:{status:Appointment['status']}){return <span className={`status status-${status.toLowerCase()}`}><i/>{status}</span>}
function EmptyState({title,text,action,onClick}:{title:string;text:string;action:string;onClick:()=>void}){return <div className="empty-state"><div className="empty-icon"><CalendarDays size={21}/></div><strong>{title}</strong><p>{text}</p><button className="button secondary tiny" onClick={onClick}>{action}</button></div>}
function Modal({title,subtitle,onClose,children,wide=false,stacked=false,behind=false,action}:{title:string;subtitle:string;onClose:()=>void;children:React.ReactNode;wide?:boolean;stacked?:boolean;behind?:boolean;action?:React.ReactNode}){return <div className={`modal-backdrop${stacked?' is-stacked':''}${behind?' is-behind':''}`} onMouseDown={e=>{if(e.target===e.currentTarget)onClose()}}><div className={`modal ${wide?'modal-wide':''}`} role="dialog" aria-modal="true"><div className="modal-header"><div><h2>{title}</h2><p>{subtitle}</p></div><div className="modal-header-tools">{action}<button className="icon-button" onClick={onClose}><X size={19}/></button></div></div>{children}</div></div>}
function exportCSV(rows:unknown[]){if(!rows.length)return;const keys=Object.keys(rows[0] as object);const csv=[keys.join(','),...rows.map(row=>keys.map(k=>{let value=String((row as Record<string,unknown>)[k]??'');if(/^\d{4}-\d{2}-\d{2}/.test(value))value=dateLabel(value.slice(0,10));return `"${value.replace(/"/g,'""')}"`;}).join(','))].join('\r\n');const url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8;'}));const a=document.createElement('a');a.href=url;a.download='mypureplan-export.csv';a.click();URL.revokeObjectURL(url)}
