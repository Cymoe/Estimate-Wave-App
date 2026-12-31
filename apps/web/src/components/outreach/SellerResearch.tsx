import { useContext, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { LIKELY_SELLER_MIN } from '../../../convex/lib/outreach';
import { LISTS, type ListKey } from '../../../convex/lib/signals';
import { outreachAPI } from '../../lib/api';
import { OrganizationContext } from '../layouts/DashboardLayout';
import { useTools } from '../market/tools';
import { SellersCard } from '../ops/SellersCard';
import { AskListSheet } from './AskListSheet';
import { rememberList } from './listsStore';
import { CashSales } from './CashSales';
import { WholesaleLists } from './WholesaleLists';
import { GROUPS, type Preset } from './presets';
import { isRealEstate, RE_FILTER, RE_SELLERS } from '../../lib/realEstate';

const ALL_LAND = GROUPS.find((g) => g.heading === 'Land')!.presets[0];
const other = 'inline-flex items-center min-h-[44px] px-4 rounded border border-[#333] text-sm font-medium text-gray-200 [@media(hover:hover)]:hover:bg-[#222]';

/** Staff research is per property. An Outreach list is a separate, company-owned list of eligible owners. */
export function SellerResearch() {
  const { selectedOrg } = useContext(OrganizationContext);
  const organizationId = selectedOrg?.id || undefined;
  const { unlocked } = useTools(organizationId);
  const { state } = useLocation();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  // "preforeclosure" was a page of its own once: its list is one of these now.
  const wholesale = params.get('view') === 'wholesale' || params.get('view') === 'preforeclosure';
  const cash = params.get('view') === 'cash';
  const [start, setStart] = useState<{ organizationId: string; preset: Preset; sellerFilters: boolean } | null>(null);
  const home = isRealEstate(selectedOrg);
  const back = state?.listId ? `/outreach/${encodeURIComponent(state.listId)}` : '/outreach';
  const preview = (county: string, picked: ListKey[], minLists: number) => {
    if (!unlocked || !organizationId || picked.includes('pre_foreclosure')) return;
    const selected = picked.map((key) => LISTS[key].label).join(', ');
    setStart({
      organizationId,
      sellerFilters: true,
      preset: {
        label: 'Likely to sell',
        blurb: 'Owners matching your seller filters',
        definition: { county, who: 'likely_seller', ...(picked.length ? { sellerLists: picked } : {}), minSellerLists: minLists },
        explanation: [
          `Only individuals and estates qualify. Their highest-scoring home must score at least ${LIKELY_SELLER_MIN} and match all your filters.`,
          selected && `It must appear on every selected list (${selected}).`,
          minLists > 1 && `It must appear on at least ${minLists} lists in total.`,
          'Homes posted for foreclosure are excluded.',
        ]
          .filter(Boolean)
          .join(' '),
      },
    });
  };
  return (
    <div className="p-4 md:p-6 space-y-5" data-testid="outreach-page">
      {home ? !wholesale && (
        <header className="space-y-1">
          {!cash && <Link className="inline-flex items-center gap-2 min-h-10 text-sm text-[#7fb0e0] hover:text-white" to={RE_SELLERS}><ArrowLeft className="w-4 h-4" aria-hidden /> Find sellers</Link>}
          <h1 className="text-2xl font-semibold text-white">{cash ? 'Buyers' : 'Build my own filter'}</h1>
          <p className="text-sm text-gray-400">{cash ? 'People who look like they paid cash for a home. Look up the agent, then contact the agent or the buyer.' : 'Pick what matters. Tap a home to see its records.'}</p>
        </header>
      ) : (
      <header className="space-y-2">
        <nav className="flex items-center flex-wrap gap-x-4 text-sm text-[#7fb0e0]" aria-label="Seller research">
          <Link className="inline-flex items-center gap-2 min-h-10 hover:text-white" to={unlocked ? back : '/ops'}>
            <ArrowLeft className="w-4 h-4" aria-hidden /> {unlocked ? 'Back to owners' : 'Back to Ops'}
          </Link>
          <Link className="min-h-10 inline-flex items-center hover:text-white" to="/ops?tab=sources">
            Record sources
          </Link>
          <Link className="min-h-10 inline-flex items-center hover:text-white" to="/ops?tab=sources&source=auction">
            Auction records
          </Link>
        </nav>
        <nav className="inline-flex rounded border border-[#333] overflow-hidden" aria-label="Seller lists">
          {([['Wholesale lists', '/outreach?sellers=1&view=wholesale', wholesale], ['Cash sales', '/outreach?sellers=1&view=cash', cash], ['Seller filters', '/outreach?sellers=1', !wholesale && !cash]] as const).map(([label, to, selected]) => (
            <Link
              key={to}
              to={to}
              state={state}
              aria-current={selected ? 'page' : undefined}
              className={`px-4 min-h-[44px] inline-flex items-center text-sm ${selected ? 'bg-[#336699] text-white' : 'text-gray-300 [@media(hover:hover)]:hover:bg-[#222]'}`}
            >
              {label}
            </Link>
          ))}
        </nav>
        <h1 className="text-2xl font-semibold text-white">{wholesale ? 'Wholesale lists' : cash ? 'Cash sales' : 'Seller filters'}</h1>
        {cash ? (
          <p className="text-sm text-gray-400">Homes whose last purchase looks like cash. Look up who represented each buyer, then contact the agents or the buyers. Only Webb Leads staff can see these.</p>
        ) : wholesale ? (
          <p className="text-sm text-gray-400">Tap a list to see its owners, then save it to find phones, email or export. Only Webb Leads staff can see these.</p>
        ) : <p className="text-sm text-gray-400">
          Review one home at a time. Select any home to see the records behind its score. Homes posted for
          foreclosure have their own list under Wholesale lists.
        </p>}
      </header>
      )}
      {cash ? (
        <CashSales organizationId={unlocked ? organizationId : undefined} />
      ) : wholesale ? (
        <WholesaleLists
          heading={home && <header className="space-y-1">
            <h1 className="text-2xl font-semibold text-white">Find sellers</h1>
            <p className="text-sm text-gray-400">Owners who may be ready to sell. Tap a list to see them.</p>
          </header>}
          onPick={
            unlocked && organizationId
              ? (county, list) =>
                  setStart({
                    organizationId,
                    sellerFilters: true,
                    preset: {
                      label: list.label,
                      blurb: list.blurb,
                      definition: { county, who: 'wholesale', wholesale: list.key },
                      explanation: `${list.blurb}.`,
                    },
                  })
              : undefined
          }
        >
          {home && (
            <div className="flex flex-wrap gap-3 pt-1">
              <Link to={RE_FILTER} className={other}>Build my own filter</Link>
              {unlocked && organizationId && <button type="button" className={other} onClick={() => setStart({ organizationId, sellerFilters: false, preset: ALL_LAND })}>Land owners</button>}
            </div>
          )}
        </WholesaleLists>
      ) : (
        <SellersCard onPreview={unlocked && organizationId ? preview : undefined} />
      )}
      {unlocked && organizationId && start?.organizationId === organizationId && (
        <AskListSheet
          open
          organizationId={organizationId}
          start={start}
          onClose={() => setStart(null)}
          onOpenList={(id) => navigate(`/outreach/${id}`)}
          onSave={async (definition, title) => {
            const made = await outreachAPI.create(organizationId, definition, title);
            rememberList(made.listId);
            navigate(`/outreach/${made.listId}`);
          }}
        />
      )}
    </div>
  );
}
