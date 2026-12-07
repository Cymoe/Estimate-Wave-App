import React from 'react';
import { useLocation, useParams } from 'react-router-dom';
import { useSiteByHost, useSiteBySlug } from '../lib/live';
import { CompanySite, type SiteData } from './CompanySite';

/** The hosts the app itself is served on; any other host is a company's own domain, showing its website. */
export function isSiteHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return !(h === 'localhost' || h === '127.0.0.1' || h.endsWith('.vercel.app') || h.endsWith('.local'));
}

const Loading = () => <div className="min-h-screen bg-[#ffffff]" aria-busy="true" />;
const Missing = ({ text }: { text: string }) => (
  <div className="min-h-screen flex items-center justify-center bg-[#ffffff] p-6 text-center text-[#374151]">{text}</div>
);

/** A company's own domain: its published website, page by path. */
export const SiteByHost: React.FC = () => {
  const { pathname } = useLocation();
  const site = useSiteByHost<SiteData | null>(window.location.hostname);
  if (site === undefined) return <Loading />;
  if (site === null) return <Missing text="This website isn’t published yet." />;
  return <CompanySite site={site} base="" path={pathname} />;
};

/** /site/<slug>/…: a preview (unpublished ones for staff only). */
export const SitePreview: React.FC = () => {
  const { slug } = useParams();
  const { pathname } = useLocation();
  const site = useSiteBySlug<SiteData | null>(slug);
  if (site === undefined) return <Loading />;
  if (site === null) return <Missing text="No website here, or it isn’t published yet." />;
  const base = `/site/${slug}`;
  return <CompanySite site={site} base={base} path={pathname.slice(base.length) || '/'} />;
};
