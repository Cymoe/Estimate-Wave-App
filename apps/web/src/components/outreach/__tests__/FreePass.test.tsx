import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { providers } from '../../../../convex/lib/individualProviders';
import type { FreePassStatus, OutreachContact, OutreachListSummary } from '../../../lib/api';
import { FreePass } from '../FreePass';
import { LeadOceanDiagnostics } from '../LeadOceanDiagnostics';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const row = (id: string) => ({ id, name: 'Owner Example', status: 'new', kinds:['land'], enrichment: {} } as OutreachContact);
const lists = ['Large parcels', 'Small parcels'].map((title, i) =>
  ({ id: 'list' + i, who: 'land', title, rowCount: 2 } as OutreachListSummary));
let report: Partial<FreePassStatus> | null;
const mockContacts = jest.fn(async () => ({ rows: [row('2'), row('3'), { ...row('4'), known: true }] }));
const mockAges=jest.fn();
const mockBalances = jest.fn();
const mockOceanCheck = jest.fn();
const mockOceanRun = jest.fn();
const mockSavedReview = jest.fn();
const mockReview = jest.fn();
const mockStart = jest.fn();
const mockApprove = jest.fn(async () => ({ chargedAtMost: 200, more: false, generation: 11 }));
const mockPrepare=jest.fn();
jest.mock('../../../lib/api', () => ({ individualAPI: {
  watch: (_:unknown, update:(status:unknown)=>void) => {
    update({batch:null,stages:providers.map(p=>({id:p.id,reserved:0,attempted:0,emails:0,phones:0}))});
    return ()=>{};
  },
  prepare:(...args:unknown[])=>mockPrepare(...args),
}, outreachAPI: {
  watchAgeChecks: (_:string, cb:(v:unknown)=>void)=>{cb({lead:false,usa:'off',report:null});return ()=>{}},
  checkAges:(...args:unknown[])=>mockAges(...args),
  checkFreeBalances:(id:string)=>mockBalances(id),
  checkLeadOcean:(...args: unknown[])=>mockOceanCheck(...args),
  runLeadOcean:(...args: unknown[])=>mockOceanRun(...args),
  reviewSavedOcean:(...args: unknown[])=>mockSavedReview(...args),
  fieldReview:(...args: unknown[])=>mockReview(...args),
  watchFreePass: (_: string, onChange: (v: unknown) => void, _error:unknown, automatic=false) => { onChange(automatic ? null : report); return () => {}; },
  contacts: (...args: []) => mockContacts(...args),
  startFreePass: (...args: unknown[]) => mockStart(...args),
  approveFreePage: (...args: []) => mockApprove(...args),
} }));

let root: Root;
let el: HTMLDivElement;
beforeEach(() => {
  jest.clearAllMocks();
  report = null;
  el = document.createElement('div');
  document.body.append(el);
  root = createRoot(el);
});
afterEach(() => { act(() => root.unmount()); el.remove(); });
const button = (text: string) => [...document.querySelectorAll('button')].find(b => b.textContent?.includes(text))!;
const click = async (text: string) => act(async () => button(text).click());
async function open() {
  await act(async () => root.render(<FreePass organizationId="org" rows={[row('1'), row('2')]} list={lists[0]} lists={lists}
    filtered={false} disabled={false} onRunning={jest.fn()} onRefresh={jest.fn()} />));
  await click('Free first pass');
}
test('combining lists only starts after confirming the unique, eligible owner count', async () => {
  await open();
  await act(async () => el.querySelector<HTMLInputElement>('details input')!.click());
  expect(mockContacts).not.toHaveBeenCalled();
  await click('Review free pass');
  expect(document.body.textContent).toContain('3 unique owners');
  expect(mockStart).not.toHaveBeenCalled();
  await click('Start free pass');
  expect(mockStart).toHaveBeenCalledWith('org', ['1', '2', '3'], 'Large parcels + Small parcels');
  expect(mockApprove).not.toHaveBeenCalled();
});
const completed = { passId: 'pass' as FreePassStatus['passId'], generation: 10, title: 'Large parcels', state: 'done' as const,
  total: 2, completed: 2, screen: 1, missing: 1, emails: 0, people: 1, noEmail: 2, neither: 1,
  screenCents: 200, missingCents: 100, totalCents: 300, emailOnly: 0, submitted: 0, screened: 0 };
test('screening needs a separate confirmation with a price ceiling', async () => {
  report = { ...completed, dncReady: true };
  await open();
  await click('Screen 1 saved');
  await click('Cancel');
  expect(mockApprove).not.toHaveBeenCalled();
  await click('Screen 1 saved');
  await click('Approve screening');
  expect(mockApprove).toHaveBeenCalledWith('org', 'pass', 10, 'screen', 200);
});
test('a credit hold blocks both phone actions', async () => {
  report = { ...completed, dncReady: false };
  await open();
  expect(button('Screen 1 saved').disabled).toBe(true);
  expect(button('Look up 1 missing').disabled).toBe(true);
  expect(mockApprove).not.toHaveBeenCalled();
});
test('individual batch is opt-in with a balance and confirmation before preparation',async()=>{
  report={...completed,dncReady:false};
  await open();
  await click('Individual landowners');
  for(const p of providers) expect(button(p.name)).toBeTruthy();
  expect(button('Prepare up to').disabled).toBe(true);
  await click('2. Spur');
  const field=el.querySelector<HTMLInputElement>('input[type=number]')!;
  await act(async()=>{
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(field,'100');
    field.dispatchEvent(new Event('input',{bubbles:true}));
  });
  expect(button('Prepare up to 33').disabled).toBe(true);
  await act(async()=>el.querySelectorAll<HTMLInputElement>('input[type=checkbox]')[1].click());
  await click('Prepare up to 33');
  expect(mockPrepare).toHaveBeenCalledWith({organizationId:'org',passId:'pass'},'spur',100,33);
  expect(mockApprove).not.toHaveBeenCalled();
  expect(mockStart).not.toHaveBeenCalled();
});

test('individual waterfall combines both land lists with no handoff or paid mutation and needs explicit confirmation',async()=>{
  report={...completed,state:'waiting'};
  await open();
  await act(async()=>el.querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
  await act(async()=>el.querySelector<HTMLInputElement>('details input')!.click());
  await click('Run free waterfall');
  expect(document.body.textContent).toContain('3 unique owners');
  expect(mockStart).not.toHaveBeenCalled();
  await click('Confirm waterfall');
  expect(mockStart).toHaveBeenCalledWith('org',['1','2','3'],'Large parcels + Small parcels · Individuals only',true,true,false);
  expect(mockApprove).not.toHaveBeenCalled();
  expect(mockPrepare).not.toHaveBeenCalled();
});

test('age checks require separate confirmation and do not run the contact pass',async()=>{
  await open();
  await act(async()=>el.querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
  await act(async()=>el.querySelector<HTMLInputElement>('details input')!.click());
  await click('Check ages only');
  expect(mockAges).not.toHaveBeenCalled();
  await click('Confirm age check');
  expect(mockAges).toHaveBeenCalledWith('org',['1','2','3'],false);
  expect(mockStart).not.toHaveBeenCalled();
  expect(mockApprove).not.toHaveBeenCalled();
});

test('an individual check can combine different list types and excludes companies, skipped and duplicate contacts',async()=>{
  const commercial: OutreachListSummary = {...lists[0],who:'commercial',title:'Commercial buildings'};
  const person: OutreachContact = {...row('1'),kinds:['commercial']};
  const rows: OutreachContact[] = [person,row('2'),{...person,id:'5',company:'Firm LLC'},{...person,id:'6',status:'skip'}];
  await act(async()=>root.render(<FreePass organizationId="org" rows={rows} list={commercial} lists={[commercial,lists[1]]}
    filtered={false} disabled={false} onRunning={jest.fn()} onRefresh={jest.fn()} />));
  await click('Free first pass');
  expect(el.querySelector('details')).toBeNull();
  await act(async()=>el.querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
  await act(async()=>el.querySelector<HTMLInputElement>('details input')!.click());
  await click('Check ages only');
  expect(document.body.textContent).toContain('3 unique owners');
  await click('Confirm age check');
  expect(mockAges).toHaveBeenCalledWith('org',['1','2','3'],false);
  expect(mockStart).not.toHaveBeenCalled();
  expect(mockApprove).not.toHaveBeenCalled();
});

test('balance checks never start or approve a pass', async () => {
  mockBalances.mockResolvedValueOnce([{name:'BounceLayer',status:'300 credits left'}]);
  await open();
  await click('Check free balances');
  expect(mockBalances).toHaveBeenCalledWith('org');
  expect(el.textContent).toContain('BounceLayer · 300 credits left');
  expect(mockStart).not.toHaveBeenCalled();
  expect(mockApprove).not.toHaveBeenCalled();
});

test('a company report distinguishes free limits, private candidates and delayed rechecks',async()=>{
  report={...completed,stats:{officerTotal:89,officerNames:84,officerRows:21,officerHeld:3,'limited-akta':2,phoneCandidate:1,permits:10},rechecks:{total:2,remaining:1,valid:1,skipped:0,invalid:0,unsure:0},
    savedChecks:{byVerifier:undefined,reason:undefined,total:1,valid:0,unsure:1,invalid:0,remaining:0,skipped:0,attempts:1}};
  const list={...lists[0],definition:{companyOwned:true}} as OutreachListSummary;
  await act(async()=>root.render(<FreePass organizationId="org" rows={[row('1')]} list={list} lists={[list]}
    filtered={false} disabled={false} onRunning={jest.fn()} onRefresh={jest.fn()}/>));
  await click("Free first pass");
  expect(el.textContent).toContain("Waterfall report");
  expect(el.textContent).toContain("84 distinct names");
  expect(el.textContent).toContain("21 of 89 investor records reviewed");
  expect(el.textContent).toContain("3 new phone holds");
  expect(el.textContent).toContain("1 recovered");
  expect(el.textContent).toContain("Phone candidates");
  expect(el.textContent).toContain("Limited or on cooldown");
  expect(button('Check LeadOcean')).toBeUndefined();
  expect(mockStart).not.toHaveBeenCalled();
});

async function openInvestors(leadOcean: Partial<NonNullable<FreePassStatus['leadOcean']>>, filtered=false, stats?: Record<string,number>) {
  report = {
    ...completed, title:'Investors', state:leadOcean.reason ? 'done' : 'waiting', wake:Date.now()+60_000,
    leadOcean:{configured:true,available:true,running:false,reason:undefined,improvedRetry:false,...leadOcean},
    stats: stats ?? { oceanTotal:89, oceanNames:84, oceanRows:19, oceanHeld:3, oceanVerified:2, oceanPending:4, oceanReserved:36 },
    savedChecks: { byVerifier:undefined, reason:undefined, total:1, valid:1, unsure:0, invalid:0, remaining:0, skipped:0, attempts:1 },
  };
  const list = { ...lists[0], definition: { companyOwned:true } } as OutreachListSummary;
  await act(async()=>root.render(<FreePass organizationId="org" rows={[row('1')]} list={list} lists={[list]}
    filtered={filtered} disabled={false} onRunning={jest.fn()} onRefresh={jest.fn()}/>));
  await click('Free first pass');
}

test('LeadOcean checks the account without sending people and requires a separate confirmation for the current pass',async()=>{
  mockOceanCheck.mockResolvedValueOnce({ok:true,message:'Free plan confirmed',remaining:1000});
  await openInvestors({configured:true,available:true,running:false,reason:undefined});
  expect(mockOceanCheck).not.toHaveBeenCalled();
  expect(button('Run LeadOcean')).toBeUndefined();
  await click('Check LeadOcean');
  expect(mockOceanCheck).toHaveBeenCalledWith('org','list0');
  expect(el.textContent).toContain('1,000 free records left');
  await click('Run LeadOcean');
  await click('Cancel');
  expect(mockOceanRun).not.toHaveBeenCalled();
  await click('Run LeadOcean');
  await click('Confirm LeadOcean');
  expect(mockOceanRun).toHaveBeenCalledWith('org','list0','pass',10);
  expect(button('Run LeadOcean')).toBeUndefined();
  expect(mockStart).not.toHaveBeenCalled();
  expect(mockApprove).not.toHaveBeenCalled();
});

test('an unconfirmed free plan blocks the LeadOcean run',async()=>{
  mockOceanCheck.mockResolvedValueOnce({ok:false,message:'Free plan unavailable'});
  await openInvestors({configured:true,available:true,running:false,reason:undefined});
  await click('Check LeadOcean');
  expect(el.textContent).toContain('Free plan unavailable');
  expect(button('Run LeadOcean')).toBeUndefined();
  expect(mockOceanRun).not.toHaveBeenCalled();
});

test('an interrupted LeadOcean run can continue on a completed company pass without starting another pass',async()=>{
  mockOceanCheck.mockResolvedValueOnce({ok:true,message:'Free plan confirmed',remaining:50});
  await openInvestors({configured:true,available:true,running:false,reason:'Free limit reached'});
  expect(el.textContent).toContain('19 of 89 investor records reviewed');
  expect(el.textContent).toContain('2 verified emails added · 4 queued for verification · 3 new phone holds');
  expect(el.textContent).toContain('Maximum free records reserved');
  expect(el.textContent).toContain('Free limit reached');
  await click('Check LeadOcean');
  await click('Continue LeadOcean');
  await click('Confirm LeadOcean');
  expect(mockOceanRun).toHaveBeenCalledWith('org','list0','pass',10);
  expect(mockStart).not.toHaveBeenCalled();
  expect(mockApprove).not.toHaveBeenCalled();
});

test('filtering the investor list prevents a full-list LeadOcean launch',async()=>{
  mockOceanCheck.mockResolvedValueOnce({ok:true,message:'Free plan confirmed',remaining:1000});
  await openInvestors({configured:true,available:true,running:false,reason:undefined},true);
  await click('Check LeadOcean');
  expect(button('Run LeadOcean').disabled).toBe(true);
  expect(mockOceanRun).not.toHaveBeenCalled();
});

test('legacy searches lack confidence data and require a separately confirmed one-time retry',async()=>{
  mockOceanCheck.mockResolvedValueOnce({ok:true,message:'Free plan confirmed',remaining:600});
  await openInvestors({improvedRetry:true},false,{oceanTotal:89,oceanRows:89,oceanSearches:74,oceanNoMatch:74});
  expect(el.textContent).toContain('This earlier run did not record match reasons.');
  expect(el.textContent).not.toContain('0 probable');
  expect(button('Run improved search')).toBeUndefined();
  await click('Check LeadOcean');
  await click('Run improved search');
  expect(document.body.textContent).toContain('one-time retry will use additional free LeadOcean records');
  await click('Cancel');
  expect(mockOceanRun).not.toHaveBeenCalled();
  await click('Run improved search');
  await click('Confirm LeadOcean');
  expect(mockOceanRun).toHaveBeenCalledWith('org','list0','pass',10,true);
  expect(mockOceanRun).toHaveBeenCalledTimes(1);
  expect(mockStart).not.toHaveBeenCalled();
});

test('LeadOcean shows aggregate decisions separately from the selected investor’s anonymous profiles',async()=>{
  await openInvestors({available:false},false,{
    oceanV2:1,oceanPriorSearches:30,oceanCounts:15,oceanSearches:5,oceanMissingState:7,oceanEmpty:4,oceanRefined:2,oceanCapped:1,
    oceanReturned:10,oceanConfirmed:2,oceanProbable:3,oceanRejected:5,oceanMasked:1,oceanReasonEmployer:2,
    oceanReasonWeakAffiliation:3,oceanReasonNameMismatch:5,oceanEnriched:2,oceanNoContacts:1,oceanRevealRejected:1,
    oceanProfile1_rejected_nameMismatch:1,
  });
  expect(el.textContent).toContain('2 confirmed · 3 probable · 5 rejected');
  expect(el.textContent).toContain('Searches in the previous run');
  expect(el.textContent).toContain('Missing fields on search profiles');
  expect(el.textContent).toContain('Masked profiles without a full check');
  expect(el.textContent).toContain('Searches with no results');
  expect(el.textContent).toContain('Searches broadened or narrowed');
  expect(el.textContent).toContain('Searches flagged for completeness');
  expect(el.textContent).toContain('This run didn’t record the individual completeness triggers.');
  expect(el.textContent).not.toContain('next-page token');
  expect(el.textContent).toContain('No clear link to the investor');
  expect(el.textContent).toContain('Identity failed the full profile check');
  expect(el.textContent).not.toContain('Profile 1');
  expect(mockReview).not.toHaveBeenCalled();
  mockReview.mockResolvedValueOnce({result:'No additional confirmed match',at:Date.now(),stats:{
    oceanV2:1,oceanRejected:1,oceanProbable:1,oceanProfile1_rejected_nameMismatch:1,
    oceanProfile2_probable_weakLocation:1,oceanProfile3_rejected_unrecognized:1,
  }});
  await act(async()=>{
    const select=el.querySelector('select')!;
    select.value='1';
    select.dispatchEvent(new Event('change',{bubbles:true}));
  });
  expect(mockReview).toHaveBeenCalledWith('org','list0','1');
  expect(el.textContent).toContain('Profile 1 · rejected · Name conflicts with the filing');
  expect(el.textContent).toContain('Profile 2 · probable · Location needs more evidence');
  expect(el.textContent).not.toMatch(/oceanProfile|oceanV2|oceanReason|unrecognized/);
  expect(mockOceanRun).not.toHaveBeenCalled();
  expect(mockOceanCheck).not.toHaveBeenCalled();
});

test('distinguish each search warning, count flagged searches once, and explain overlap', async () => {
  await openInvestors({available:false}, false, {
    oceanV2:1,oceanCounts:4,oceanSearches:3,oceanCapped:3,oceanOverLimit:1,oceanCursor:2,oceanDepth:1,
    oceanMoreTotal:1,oceanSizeChanged:1,oceanInvalidPage:1,oceanExpected:4,oceanReturned:3,
    oceanSaved:2,oceanCached:1,oceanUnstored:1,oceanReasonIncomplete:2,oceanProbable:2,
    oceanProfile1_probable_incomplete:1,oceanProfile1_score:95,oceanCursorSecret:123456789,
  });
  const details = [...el.querySelectorAll('details')].find(d => d.querySelector('summary')?.textContent?.includes('LeadOcean match details'))!;
  const values = Object.fromEntries([...details.querySelectorAll('dt')].map(dt => [dt.textContent,dt.nextElementSibling?.textContent]));
  expect(values).toMatchObject({
    'Searches flagged for completeness':'3',
    'Over the search limit before fetching profiles':'1',
    'Provider returned a next-page token':'2',
    'Provider reached its search depth limit':'1',
    'Reported total exceeds profiles returned':'1',
    'Results differed from the initial count':'1',
    'Invalid or inconsistent page information':'1',
    'Profiles expected from sizing':'4',
    'Profiles returned before reuse':'3',
    'Profiles saved for review':'2',
    'Saved pages reused':'1',
    'Pages ineligible for storage':'1',
    'Search may be incomplete':'2',
  });
  expect(details.textContent).toContain('One search can trigger several flags.');
  expect(el.textContent).not.toMatch(/Profile 1|95\/100|123456789|oceanCursorSecret|didn’t record/);
  expect(mockOceanRun).not.toHaveBeenCalled();
  expect(mockOceanCheck).not.toHaveBeenCalled();
});

test('show scored evidence on an anonymous saved profile review without printing arbitrary fields', async () => {
  const stats = {
    oceanCached:1,oceanProbable:2,oceanScopeChanged:1,
    oceanProfile1_probable_incomplete:1,oceanProfile1_score:95,
    oceanProfile1_signal_fullName:1,oceanProfile1_signal_linkedEmployer:1,oceanProfile1_signal_officerPlace:1,
    oceanProfile1_signal_sensitive:1,oceanProfile2_probable_weakLocation:1,oceanProfile2_score:123456789,
    oceanProfile6_probable_weakAffiliation:1,oceanProfile1_probable_constructor:1,
  };
  await act(async()=>root.render(<LeadOceanDiagnostics investor defaultOpen stats={stats}/>));
  expect(el.querySelector('details')?.open).toBe(true);
  expect(el.textContent).toContain('Search area changed since this page was saved');
  expect(el.textContent).toContain('Profile 1 · probable · Search may be incomplete · Evidence 95/100 · full name, related company, officer location');
  expect(el.textContent).toContain('Profile 2 · probable · Location needs more evidence');
  expect(el.textContent).toContain('A high score can’t override a conflict or an incomplete search.');
  expect(el.textContent).not.toMatch(/sensitive|constructor|123456789|Profile 6|oceanProfile|next-page token/);
  expect(mockOceanRun).not.toHaveBeenCalled();
  expect(mockOceanCheck).not.toHaveBeenCalled();
});

test('recheck all saved matches separately from the original report, without starting or checking an account', async()=>{
  await openInvestors({available:false},false,{oceanSaved:2,oceanProbable:2});
  expect(mockSavedReview).not.toHaveBeenCalled();
  mockSavedReview.mockResolvedValueOnce({rows:[{contactId:'1',at:Date.now(),stats:{
    oceanConfirmed:1,oceanCached:1,oceanProfile2_confirmed_employer:1,oceanProfile2_score:90,
  }}],unavailable:0,next:'cursor'}).mockResolvedValueOnce({rows:[],unavailable:1,next:null});
  await click('Recheck saved matches');
  expect(mockSavedReview.mock.calls).toEqual([['org','list0',undefined],['org','list0','cursor']]);
  expect(el.textContent).toContain('1 with a confirmed identity');
  expect(el.textContent).toContain('1 unavailable or changed');
  mockReview.mockResolvedValueOnce({result:'No additional confirmed match',at:Date.now(),stats:{oceanProbable:1}});
  await act(async()=>{
    const select=el.querySelector('select')!;
    select.value='1';
    select.dispatchEvent(new Event('change',{bubbles:true}));
  });
  expect(el.textContent).toContain('No additional confirmed match');
  expect(el.textContent).toContain('Evidence 90/100');
  expect(el.textContent).toContain('No credits');
  expect(mockOceanRun).not.toHaveBeenCalled();
  expect(mockOceanCheck).not.toHaveBeenCalled();
  expect(mockStart).not.toHaveBeenCalled();
  expect(mockApprove).not.toHaveBeenCalled();
});

test('no offer to recheck old probable results without retained evidence',async()=>{
  await openInvestors({available:false},false,{oceanProbable:55,oceanCapped:45});
  expect(button('Recheck saved matches')).toBeUndefined();
  expect(el.textContent).toContain('no saved profiles to recheck');
  expect(mockSavedReview).not.toHaveBeenCalled();
});
