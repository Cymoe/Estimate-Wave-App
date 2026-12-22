import React, { useContext } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Building2, Hammer, Users, Bell, Shield, Bot, FileText, LayoutTemplate, Mail } from 'lucide-react';
import { OrganizationContext } from '../components/layouts/DashboardLayout';
import { BusinessDetailsForm } from '../components/settings/BusinessDetailsForm';
import { TradesEditor } from '../components/settings/TradesEditor';
import { NotificationsSettings } from '../components/settings/NotificationsSettings';
import { ConnectedAssistants } from '../components/settings/ConnectedAssistants';
import { ContractsSettings } from '../components/settings/ContractsSettings';
import { TemplatesSettings } from '../components/settings/TemplatesSettings';
import { ClientRemindersSettings } from '../components/settings/ClientRemindersSettings';
import { SalesModeSetting } from '../components/settings/SalesModeSetting';
import { ClientPerksSetting } from '../components/settings/ClientPerksSetting';
import { OfficeLineSetting } from '../components/settings/OfficeLineSetting';
import { EmailSetting } from '../components/settings/EmailSetting';

export default function OrganizationSettings() {
  const navigate = useNavigate();
  const location = useLocation();
  const { selectedOrg, setSelectedOrg } = useContext(OrganizationContext);
  const [params, setParams] = useSearchParams();
  // The tab lives in the address (?tab=trades), so links like "Pick your trades first" and
  // "Team & Permissions" land on the right tab even when you're already here.
  const activeTab = params.get('tab') ?? 'general';
  const setActiveTab = (id: string) => setParams(id === 'general' ? {} : { tab: id }, { replace: true });

  const tabs = [
    { id: 'general', label: 'General', icon: Building2 },
    { id: 'trades', label: 'Trades', icon: Hammer },
    { id: 'templates', label: 'Templates', icon: LayoutTemplate },
    { id: 'contracts', label: 'Contracts', icon: FileText },
    { id: 'team', label: 'Team & Permissions', icon: Users },
    { id: 'notifications', label: 'Notifications', icon: Bell },
    { id: 'email', label: 'Email', icon: Mail },
    { id: 'assistants', label: 'Assistants', icon: Bot },
    { id: 'security', label: 'Security', icon: Shield },
  ];

  if (!selectedOrg) {
    return (
      <div className="min-h-screen bg-[#0A0A0A] flex items-center justify-center">
        <p className="text-gray-400">No organization selected</p>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#0A0A0A]">
      {/* Header */}
      <div className="bg-[#0A0A0A] border-b border-[#333333]">
        <div className="px-6 py-4">
          <div className="flex items-center gap-4">
            <button onClick={() => (location.key !== 'default' ? navigate(-1) : navigate('/work'))} aria-label="Back" className="w-11 h-11 flex items-center justify-center hover:bg-[#252525] rounded-lg transition-colors">
              <ArrowLeft className="w-5 h-5 text-gray-400" />
            </button>
            <div>
              <h1 className="text-xl font-semibold text-white">Company settings</h1>
              <p className="text-sm text-gray-500">{selectedOrg.name}</p>
            </div>
          </div>
        </div>
      </div>

      {/* Phone and small iPad: the same tabs as a strip that scrolls sideways. */}
      <nav aria-label="Settings sections" className="md:hidden flex gap-1 overflow-x-auto border-b border-[#333333] px-3 py-2">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              aria-current={activeTab === tab.id ? 'page' : undefined}
              className={`flex items-center gap-2 px-3 min-h-[44px] rounded-lg whitespace-nowrap text-sm ${
                activeTab === tab.id ? 'bg-[#252525] text-white' : 'text-gray-400'
              }`}
            >
              <Icon className="w-4 h-4" />
              {tab.label}
            </button>
          );
        })}
      </nav>

      <div className="flex">
        {/* Sidebar */}
        <div className="hidden md:block w-64 border-r border-[#333333] min-h-screen bg-[#0A0A0A]">
          <nav className="p-4 space-y-1">
            {tabs.map((tab) => {
              const Icon = tab.icon;
              return (
                <button
                  key={tab.id}
                  onClick={() => setActiveTab(tab.id)}
                  className={`w-full flex items-center gap-3 px-4 py-3 rounded-lg transition-all ${
                    activeTab === tab.id ? 'bg-[#252525] text-white' : 'text-gray-400 hover:bg-[#1A1A1A] hover:text-white'
                  }`}
                >
                  <Icon className="w-5 h-5" />
                  <span className="text-sm font-medium">{tab.label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        {/* Content */}
        <div className="flex-1 min-w-0 p-4 md:p-6">
          <div className="max-w-4xl space-y-6">
            {activeTab === 'general' && (
              <div className="bg-[#1A1A1A] rounded-lg p-6">
                <h2 className="text-lg font-semibold text-white mb-4">Business Details</h2>
                <BusinessDetailsForm
                  organizationId={selectedOrg.id}
                  onSaved={(org) => org.name && setSelectedOrg({ ...selectedOrg, name: org.name })}
                />
              </div>
            )}

            {activeTab === 'general' && (
              <SalesModeSetting
                organizationId={selectedOrg.id}
                on={selectedOrg.sales_mode === true}
                onChange={(on) => setSelectedOrg({ ...selectedOrg, sales_mode: on })}
              />
            )}

            {activeTab === 'general' && <OfficeLineSetting organizationId={selectedOrg.id} />}

            {activeTab === 'general' && <ClientPerksSetting organizationId={selectedOrg.id} />}

            {activeTab === 'email' && <EmailSetting key={selectedOrg.id} companyName={selectedOrg.name} organizationId={selectedOrg.id} result={params.get('gmail')} />}

            {activeTab === 'trades' && (
              <div className="bg-[#1A1A1A] rounded-lg p-6">
                <h2 className="text-lg font-semibold text-white mb-1">What work do you do?</h2>
                <TradesEditor organizationId={selectedOrg.id} />
              </div>
            )}

            {activeTab === 'templates' && (
              <div className="bg-[#1A1A1A] rounded-lg p-6">
                <h2 className="text-lg font-semibold text-white mb-3">Project templates</h2>
                <TemplatesSettings organizationId={selectedOrg.id} />
              </div>
            )}

            {activeTab === 'contracts' && (
              <div className="bg-[#1A1A1A] rounded-lg p-6">
                <h2 className="text-lg font-semibold text-white mb-1">Your contracts</h2>
                <ContractsSettings organizationId={selectedOrg.id} />
              </div>
            )}

            {activeTab === 'team' && (
              <div className="bg-[#1A1A1A] rounded-lg p-6">
                <h2 className="text-lg font-semibold text-white mb-4">Team & Permissions</h2>
                <p className="text-gray-400">Team member management coming soon...</p>
              </div>
            )}

            {activeTab === 'notifications' && (
              <div className="bg-[#1A1A1A] rounded-lg p-6">
                <h2 className="text-lg font-semibold text-white mb-4">Lead alerts</h2>
                <NotificationsSettings organizationId={selectedOrg.id} />
                <h2 className="text-lg font-semibold text-white mt-8 mb-3">Client reminders</h2>
                <ClientRemindersSettings organizationId={selectedOrg.id} />
              </div>
            )}

            {activeTab === 'assistants' && (
              <div className="bg-[#1A1A1A] rounded-lg p-6">
                <h2 className="text-lg font-semibold text-white mb-4">Claude and ChatGPT</h2>
                <ConnectedAssistants organizationId={selectedOrg.id} />
              </div>
            )}

            {activeTab === 'security' && (
              <div className="bg-[#1A1A1A] rounded-lg p-6">
                <h2 className="text-lg font-semibold text-white mb-4">Security Settings</h2>
                <p className="text-gray-400">Security configuration coming soon...</p>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
