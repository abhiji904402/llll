import React, { useMemo, useState } from 'react';
import {
  UserPlus,
  Upload,
  Search,
  MessageSquare,
  Trash2,
  X,
  Plus,
  Users,
} from 'lucide-react';
import type { Contact, LeadStage } from '../types';

interface ContactsManagerProps {
  contacts: Contact[];
  onCreateContact: (params: {
    phone: string;
    name: string;
    company?: string;
    leadStage?: LeadStage;
    tags?: string[];
  }) => Promise<void>;
  onBulkImportContacts: (
    rows: Array<{ phone: string; name: string; company?: string; tags?: string[] }>
  ) => Promise<void>;
  onUpdateContact: (contactId: string, patch: Partial<Contact>) => Promise<void>;
  onDeleteContact: (contact: Contact) => Promise<void>;
  onOpenChatForContact: (contact: Contact) => Promise<void>;
}

const LEAD_STAGES: LeadStage[] = ['New', 'Qualified', 'Proposal', 'Won', 'Lost'];

export const ContactsManager: React.FC<ContactsManagerProps> = ({
  contacts,
  onCreateContact,
  onBulkImportContacts,
  onUpdateContact,
  onDeleteContact,
  onOpenChatForContact,
}) => {
  const [searchTerm, setSearchTerm] = useState('');
  const [stageFilter, setStageFilter] = useState<'ALL' | LeadStage>('ALL');
  const [tagFilter, setTagFilter] = useState<string>('ALL');

  // Add Contact Form
  const [showAddForm, setShowAddForm] = useState(false);
  const [newName, setNewName] = useState('');
  const [newPhone, setNewPhone] = useState('');
  const [newCompany, setNewCompany] = useState('');
  const [newStage, setNewStage] = useState<LeadStage>('New');
  const [newTags, setNewTags] = useState('');
  const [savingNew, setSavingNew] = useState(false);
  const [importingCsv, setImportingCsv] = useState(false);

  // Row inline controls
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [tagDraftById, setTagDraftById] = useState<Record<string, string>>({});

  const allTags = useMemo(() => {
    const set = new Set<string>();
    contacts.forEach((c) => (c.tags || []).forEach((t) => set.add(t)));
    return Array.from(set).sort();
  }, [contacts]);

  const filteredContacts = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return [...contacts]
      .sort((a, b) => a.name.localeCompare(b.name))
      .filter((c) => {
        const cTags = c.tags || [];
        if (stageFilter !== 'ALL' && c.leadStage !== stageFilter) return false;
        if (tagFilter !== 'ALL' && !cTags.includes(tagFilter)) return false;
        if (!q) return true;
        return (
          c.name.toLowerCase().includes(q) ||
          c.phone.toLowerCase().includes(q) ||
          (c.company || '').toLowerCase().includes(q) ||
          cTags.some((t) => t.toLowerCase().includes(q))
        );
      });
  }, [contacts, searchTerm, stageFilter, tagFilter]);

  const counts = useMemo(() => {
    return {
      total: contacts.length,
      newLeads: contacts.filter((c) => c.leadStage === 'New').length,
      active: contacts.filter((c) => c.leadStage === 'Qualified' || c.leadStage === 'Proposal').length,
      won: contacts.filter((c) => c.leadStage === 'Won').length,
    };
  }, [contacts]);

  const handleAddSubmit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (!newName.trim() || !newPhone.trim() || savingNew) return;
    setSavingNew(true);
    try {
      const parsedTags = newTags
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean)
        .slice(0, 10);
      await onCreateContact({
        name: newName.trim(),
        phone: newPhone.trim(),
        company: newCompany.trim() || undefined,
        leadStage: newStage,
        tags: parsedTags.length > 0 ? parsedTags : ['WhatsApp Contact'],
      });
      setNewName('');
      setNewPhone('');
      setNewCompany('');
      setNewTags('');
      setNewStage('New');
      setShowAddForm(false);
    } finally {
      setSavingNew(false);
    }
  };

  const handleCsvUpload = (e: React.ChangeEvent<HTMLInputElement>): void => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      const text = String(reader.result || '');
      const lines = text
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      const parsed: Array<{ phone: string; name: string; company?: string; tags?: string[] }> = [];
      for (let i = 0; i < lines.length; i += 1) {
        const cols = lines[i].split(',').map((c) => c.trim().replace(/^"|"$/g, ''));
        if (i === 0 && cols[0].toLowerCase().includes('phone')) continue;
        if (cols[0] && /\d{8,}/.test(cols[0])) {
          parsed.push({
            phone: cols[0],
            name: cols[1] || cols[0],
            company: cols[2] || undefined,
            tags: cols[3] ? cols[3].split(';').map((t) => t.trim()).filter(Boolean) : ['CSV Import'],
          });
        }
      }
      if (parsed.length > 0) {
        setImportingCsv(true);
        try {
          await onBulkImportContacts(parsed);
        } finally {
          setImportingCsv(false);
        }
      }
      e.target.value = '';
    };
    reader.readAsText(file);
  };

  return (
    <div className="space-y-6">
      {/* KPI Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="card-3d-lift rounded-2xl p-4">
          <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Total CRM Contacts</p>
          <p className="text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-1">
            {counts.total}
          </p>
          <p className="text-[11px] text-slate-400 dark:text-slate-500 mt-1">Ready for broadcasts &amp; chats</p>
        </div>
        <div className="card-3d-lift rounded-2xl p-4">
          <p className="text-[11px] font-medium text-sky-700 dark:text-sky-300">New Leads</p>
          <p className="text-2xl font-bold font-mono tabular-nums text-sky-700 dark:text-sky-300 mt-1">
            {counts.newLeads}
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">Fresh WhatsApp leads</p>
        </div>
        <div className="card-3d-lift rounded-2xl p-4">
          <p className="text-[11px] font-medium text-amber-700 dark:text-amber-400">Qualified / Proposal</p>
          <p className="text-2xl font-bold font-mono tabular-nums text-amber-700 dark:text-amber-400 mt-1">
            {counts.active}
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">Active pipeline</p>
        </div>
        <div className="card-3d-lift rounded-2xl p-4">
          <p className="text-[11px] font-medium text-emerald-700 dark:text-emerald-300">Won Customers</p>
          <p className="text-2xl font-bold font-mono tabular-nums text-emerald-700 dark:text-emerald-300 mt-1">
            {counts.won}
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">Converted deals</p>
        </div>
      </div>

      {/* Action Bar */}
      <div className="card-3d rounded-2xl px-5 py-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <span className="nav-icon-pod text-sky-600 dark:text-sky-400">
            <Users className="w-4 h-4" />
          </span>
          <div>
            <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">WhatsApp Contacts &amp; Lead CRM</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Add contacts manually, bulk import CSV lists, tag audiences, and launch instant chats.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2.5 flex-wrap">
          <label className="btn-4d-white inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-sky-700 dark:text-sky-300 rounded-xl cursor-pointer whitespace-nowrap">
            <Upload className="w-3.5 h-3.5" />
            {importingCsv ? 'Importing...' : 'Import CSV'}
            <input
              type="file"
              accept=".csv,text/csv"
              onChange={handleCsvUpload}
              className="hidden"
            />
          </label>
          <button
            type="button"
            onClick={() => setShowAddForm((v) => !v)}
            className="btn-4d-primary inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-xl cursor-pointer whitespace-nowrap"
          >
            <UserPlus className="w-3.5 h-3.5" />
            {showAddForm ? 'Close Form' : 'Add Contact'}
          </button>
        </div>
      </div>

      {/* Inline Add Contact Form */}
      {showAddForm && (
        <form
          onSubmit={(e) => void handleAddSubmit(e)}
          className="card-3d rounded-2xl p-5 space-y-4 animate-tab-enter"
        >
          <div className="flex items-center justify-between border-b border-[#E6EDF6] dark:border-slate-800/80 pb-3">
            <h3 className="text-xs font-bold text-slate-900 dark:text-slate-100">Add New WhatsApp Contact</h3>
            <button
              type="button"
              onClick={() => setShowAddForm(false)}
              className="btn-4d-icon p-1 text-slate-500 dark:text-slate-400 rounded-lg cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-5 gap-3">
            <input
              type="text"
              required
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Full Name *"
              className="input-3d px-3 py-2 text-xs rounded-xl"
            />
            <input
              type="text"
              required
              value={newPhone}
              onChange={(e) => setNewPhone(e.target.value)}
              placeholder="Phone (e.g. 9266424088) *"
              className="input-3d px-3 py-2 text-xs font-mono rounded-xl"
            />
            <input
              type="text"
              value={newCompany}
              onChange={(e) => setNewCompany(e.target.value)}
              placeholder="Company (optional)"
              className="input-3d px-3 py-2 text-xs rounded-xl"
            />
            <select
              value={newStage}
              onChange={(e) => setNewStage(e.target.value as LeadStage)}
              className="input-3d px-3 py-2 text-xs rounded-xl"
            >
              {LEAD_STAGES.map((st) => (
                <option key={st} value={st}>
                  Stage: {st}
                </option>
              ))}
            </select>
            <input
              type="text"
              value={newTags}
              onChange={(e) => setNewTags(e.target.value)}
              placeholder="Tags (VIP, Delhi)"
              className="input-3d px-3 py-2 text-xs rounded-xl"
            />
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowAddForm(false)}
              className="btn-4d-white px-4 py-2 text-xs font-semibold text-slate-600 dark:text-slate-400 rounded-xl cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={savingNew || !newName.trim() || !newPhone.trim()}
              className="btn-4d-primary inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-xl cursor-pointer disabled:opacity-50"
            >
              <Plus className="w-3.5 h-3.5" />
              {savingNew ? 'Saving...' : 'Save Contact'}
            </button>
          </div>
        </form>
      )}

      {/* Contacts Table */}
      <div className="card-3d rounded-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[#E6EDF6] dark:border-slate-800/80 bg-white dark:bg-[#11192A] flex flex-wrap items-center justify-between gap-3">
          <div className="segmented-3d-track inline-flex p-1 rounded-xl gap-1 flex-wrap">
            {(['ALL', ...LEAD_STAGES] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStageFilter(st)}
                className={`px-3 py-1.5 text-xs rounded-lg cursor-pointer whitespace-nowrap ${
                  stageFilter === st
                    ? 'segmented-3d-tab-active'
                    : 'segmented-3d-tab font-medium'
                }`}
              >
                {st === 'ALL' ? 'All Stages' : st}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2.5 flex-wrap">
            <select
              value={tagFilter}
              onChange={(e) => setTagFilter(e.target.value)}
              className="input-3d px-3 py-1.5 text-xs rounded-xl"
            >
              <option value="ALL">All Tags</option>
              {allTags.map((t) => (
                <option key={t} value={t}>
                  Tag: {t}
                </option>
              ))}
            </select>

            <div className="relative min-w-[200px]">
              <Search className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Search contacts..."
                className="input-3d w-full pl-8 pr-3 py-1.5 text-xs rounded-xl"
              />
            </div>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#E6EDF6] dark:border-slate-800/80 bg-[#FAFBFD] dark:bg-[#0B1222] text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                <th className="py-3 px-5">Contact</th>
                <th className="py-3 px-4">WhatsApp Number</th>
                <th className="py-3 px-4">Lead Stage</th>
                <th className="py-3 px-4">Tags</th>
                <th className="py-3 px-5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EEF3F9] dark:divide-slate-800/80 text-xs bg-white dark:bg-[#11192A]">
              {filteredContacts.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-10 text-center text-slate-500 dark:text-slate-400">
                    No contacts yet. Click &ldquo;Add Contact&rdquo; or &ldquo;Import CSV&rdquo; to
                    build your WhatsApp audience.
                  </td>
                </tr>
              ) : (
                filteredContacts.map((contact) => (
                  <tr key={contact.id} className="hover:bg-[#FAFDFE] dark:hover:bg-slate-800/60 transition-colors">
                    <td className="py-3 px-5">
                      <p className="font-semibold text-slate-900 dark:text-slate-100">{contact.name}</p>
                      {contact.company && (
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">{contact.company}</p>
                      )}
                    </td>
                    <td className="py-3 px-4 font-mono tabular-nums text-slate-700 dark:text-slate-300">
                      {contact.phone}
                    </td>
                    <td className="py-3 px-4">
                      <select
                        value={contact.leadStage}
                        onChange={(e) =>
                          void onUpdateContact(contact.id, {
                            leadStage: e.target.value as LeadStage,
                          })
                        }
                        className="input-3d px-2.5 py-1 text-xs rounded-lg"
                      >
                        {LEAD_STAGES.map((st) => (
                          <option key={st} value={st}>
                            {st}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="py-3 px-4">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {(contact.tags || []).map((tag) => (
                          <span
                            key={tag}
                            className="inline-flex items-center gap-1 text-[11px] text-slate-600 dark:text-slate-400"
                          >
                            <span>{tag}</span>
                            <button
                              type="button"
                              onClick={() =>
                                void onUpdateContact(contact.id, {
                                  tags: (contact.tags || []).filter((t) => t !== tag),
                                })
                              }
                              className="text-slate-400 dark:text-slate-500 hover:text-red-600 dark:hover:text-rose-400 cursor-pointer"
                              title={`Remove tag ${tag}`}
                            >
                              ×
                            </button>
                            <span className="text-slate-300">/</span>
                          </span>
                        ))}
                        <input
                          type="text"
                          value={tagDraftById[contact.id] || ''}
                          onChange={(e) =>
                            setTagDraftById((prev) => ({
                              ...prev,
                              [contact.id]: e.target.value,
                            }))
                          }
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              const val = (tagDraftById[contact.id] || '').trim().slice(0, 30);
                              const currentTags = contact.tags || [];
                              if (val && !currentTags.includes(val)) {
                                void onUpdateContact(contact.id, {
                                  tags: [...currentTags, val].slice(0, 15),
                                });
                              }
                              setTagDraftById((prev) => ({ ...prev, [contact.id]: '' }));
                            }
                          }}
                          placeholder="+ tag"
                          className="input-3d w-20 px-2 py-0.5 text-[11px] rounded-md"
                        />
                      </div>
                    </td>
                    <td className="py-3 px-5 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void onOpenChatForContact(contact)}
                          className="btn-4d-white inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-sky-700 dark:text-sky-300 rounded-xl cursor-pointer"
                        >
                          <MessageSquare className="w-3.5 h-3.5" />
                          Chat
                        </button>

                        {confirmDeleteId === contact.id ? (
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              disabled={deletingId === contact.id}
                              onClick={async () => {
                                setDeletingId(contact.id);
                                try {
                                  await onDeleteContact(contact);
                                  setConfirmDeleteId(null);
                                } finally {
                                  setDeletingId(null);
                                }
                              }}
                              className="btn-4d-danger px-2.5 py-1.5 text-xs font-semibold rounded-xl cursor-pointer disabled:opacity-50"
                            >
                              {deletingId === contact.id ? '...' : 'Delete'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="btn-4d-icon p-1.5 text-slate-500 dark:text-slate-400 rounded-xl cursor-pointer"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(contact.id)}
                            className="btn-4d-icon p-1.5 text-slate-400 dark:text-slate-500 hover:text-red-600 dark:hover:text-rose-400 rounded-xl cursor-pointer"
                            title="Delete contact"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
