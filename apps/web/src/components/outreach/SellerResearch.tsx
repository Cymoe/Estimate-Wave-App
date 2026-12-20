import { useContext, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { LIKELY_SELLER_MIN } from '../../../convex/lib/outreach';
import { LISTS, type ListKey } from '../../../convex/lib/signals';
import { outreachAPI } from '../../lib/api';
import { OrganizationContext } from '../layouts/DashboardLayout';
import { useTools } from '../market/tools';
import { SellersCard } from '../ops/SellersCard';
import { AskListSheet } from './AskListSheet';
import { rememberList } from './listsStore';
import type { Preset } from './presets';

/** Staff research is per property. An Outreach list is a separate, company-owned list of eligible owners. */
export function SellerResearch() {
  const { selectedOrg } = useContext(OrganizationContext);
  const organizationId = selectedOrg?.id || undefined;
  const { unlocked } = useTools(organizationId);
  const { state } = useLocation();
  const navigate = useNavigate();
  const [start, setStart] = useState<{ organizationId: string; preset: Preset; sellerFilters: true } | null>(null);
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
        <h1 className="text-2xl font-semibold text-white">Seller filters</h1>
        <p className="text-sm text-gray-400">
          Review one home at a time. Select any home to see the records behind its score. Homes posted for foreclosure are for research only. Do not contact
          those owners.
        </p>
      </header>
      <SellersCard onPreview={unlocked && organizationId ? preview : undefined} />
      {unlocked && organizationId && start?.organizationId === organizationId && (
        <AskListSheet
          open
          organizationId={organizationId}
          start={start}
          onClose={() => setStart(null)}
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
