import { useState } from 'react';
import { SlideOutDrawer } from '../common/SlideOutDrawer';
import { emailAPI } from '../../lib/api';
import { EmailSheet } from './EmailSheet';

type Preview = Awaited<ReturnType<typeof emailAPI.previewImport>>;
type Saved = Awaited<ReturnType<typeof emailAPI.savedImports>>;

export function CampaignImport({
  organizationId,
  companyName,
  researchCampaignId,
  onScheduled,
}: {
  organizationId: string;
  companyName?: string;
  researchCampaignId?: string;
  onScheduled: (text: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState<Saved>([]);
  const [review, setReview] = useState('');
  const [file, setFile] = useState<{ csv: string; preview: Preview }>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await work();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not import. Please try again.');
    } finally {
      setBusy(false);
    }
  }
  function start() {
    setOpen(true);
    setFile(undefined);
    setSaved([]);
    void run(async () => setSaved(await emailAPI.savedImports(organizationId)));
  }
  function select(input: File) {
    setFile(undefined);
    void run(async () => {
      if (input.size > 1000000) throw new Error('Choose a CSV smaller than 1 MB.');
      const csv = await input.text();
      setFile({ csv, preview: await emailAPI.previewImport(organizationId, csv) });
    });
  }
  const show = (id: string) => {
    setOpen(false);
    setReview(id);
    setFile(undefined);
  };
  const button = 'min-h-[44px] px-4 text-sm text-white bg-[#336699] disabled:opacity-40';
  return (
    <>
      <button type="button" className="min-h-[44px] text-sm text-[#8dc2f7] hover:underline" onClick={start}>
        Import campaign
      </button>
      {researchCampaignId && (
        <div className="flex flex-wrap items-center gap-3 text-sm text-gray-300">
          <button type="button" className={button} onClick={() => show(researchCampaignId)}>Review research emails</button>
          <span>Fixed list · Check addresses and sources before approval.</span>
        </div>
      )}
      <SlideOutDrawer
        isOpen={open}
        onClose={() => {
          if (!busy) setOpen(false);
        }}
        title="Import campaign"
        width="lg"
      >
        <div className="p-5 space-y-4 text-sm text-gray-300 break-words">
          <p>
            Gmail drafts for <strong>{companyName}</strong>. Importing saves contacts and drafts only. You approve sending separately.
          </p>
          {saved.length > 0 && (
            <section>
              <h3 className="text-white">Resume saved drafts</h3>
              {saved.map((s) => (
                <button type="button" className="block text-left min-h-[44px] text-[#8dc2f7]" key={s.id} disabled={busy} onClick={() => show(s.id)}>
                  {s.first} · {new Date(s.createdAt).toLocaleDateString()}
                </button>
              ))}
            </section>
          )}
          <label className="block">
            Choose a CSV with Prospect, Email, Subject and Body. Up to 100 rows.
            <input
              type="file"
              accept=".csv,text/csv"
              className="block py-3 max-w-full"
              disabled={busy}
              onChange={(e) => {
                const input = e.target.files?.[0];
                e.target.value = '';
                if (input) select(input);
              }}
            />
          </label>
          {busy && <p role="status">Checking campaign…</p>}
          {error && (
            <p role="alert" className="text-red-300">
              {error}
            </p>
          )}
          {file && (
            <>
              <h3 className="text-white">
                {file.preview.ready.length} ready for review · {file.preview.skipped.length} skipped
              </h3>
              {file.preview.skipped.map((line, i) => (
                <p key={i} className="text-amber-300">
                  {line}
                </p>
              ))}
              <p>
                Check inbox validity and past contact before approval. File order is preserved. Gmail warm-up controls timing. No follow-ups. Outreach
                adds its own footer.
              </p>
              {file.preview.ready.map((r) => (
                <details key={r.to} className="border-t border-gray-700 py-2">
                  <summary className="cursor-pointer text-white py-2">
                    {r.name} · {r.to}
                  </summary>
                  <p>{r.why}</p>
                  <p className="my-3 font-semibold">{r.subject}</p>
                  <p className="whitespace-pre-wrap">{r.body}</p>
                </details>
              ))}
              <div className="sticky bottom-0 py-3 bg-[#121212]">
                <button
                  type="button"
                  className={button}
                  disabled={busy || !file.preview.ready.length}
                  onClick={() =>
                    void run(async () => {
                      const result = await emailAPI.saveImport(organizationId, file.csv);
                      show(result.campaignId);
                    })
                  }
                >
                  Save drafts for review
                </button>
              </div>
            </>
          )}
        </div>
      </SlideOutDrawer>
      {review && (
        <EmailSheet
          open
          importedId={review}
          organizationId={organizationId}
          companyName={companyName}
          contactIds={[]}
          returnTo="/outreach"
          onClose={() => setReview('')}
          onScheduled={onScheduled}
        />
      )}
    </>
  );
}
