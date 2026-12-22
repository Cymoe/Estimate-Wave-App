import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { providers } from '../../../../convex/lib/individualProviders';
import type { FreePassStatus, OutreachContact, OutreachListSummary } from '../../../lib/api';
import { FreePass } from '../FreePass';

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

async function openInvestors(leadOcean: NonNullable<FreePassStatus['leadOcean']>, filtered=false) {
  report = {
    ...completed, title:'Investors', state:leadOcean.reason ? 'done' : 'waiting', wake:Date.now()+60_000, leadOcean,
    stats: { oceanTotal:89, oceanNames:84, oceanRows:19, oceanHeld:3, oceanVerified:2, oceanPending:4, oceanReserved:36 },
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
