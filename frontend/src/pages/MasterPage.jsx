import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Building2,
  CalendarPlus,
  CheckCircle2,
  Coins,
  ExternalLink,
  Pencil,
  Plus,
  RefreshCw,
  UserPlus,
} from 'lucide-react';
import AppHeader from '../components/AppHeader';
import { apiRequest } from '../lib/api';
import {
  formatBasisPoints,
  formatBRL,
  parseBRLToCents,
  parsePercentToBasisPoints,
} from '../lib/format';

export default function MasterPage() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const [feedbackMsg, setFeedbackMsg] = useState('');

  // Modal Nova Organização
  const [showOrgModal, setShowOrgModal] = useState(false);
  const [orgForm, setOrgForm] = useState({
    name: '',
    document: '',
    adminName: '',
    adminEmail: '',
    adminPassword: '',
  });

  // Modal Novo Admin para Organização existente
  const [adminOrgTarget, setAdminOrgTarget] = useState(null);
  const [adminForm, setAdminForm] = useState({
    name: '',
    email: '',
    password: '',
  });

  // Modal Novo / Editar Evento
  const [showEventModal, setShowEventModal] = useState(false);
  const [editingEvent, setEditingEvent] = useState(null);
  const [eventForm, setEventForm] = useState({
    organizationId: '',
    name: '',
    slug: '',
    status: 'ACTIVE',
    onlineFeeStr: '4,00',
    physicalFeeStr: '3,00',
    allowRefunds: false,
    minRechargeStr: '5,00',
    residualDonationMessage:
      'Ao encerramento do evento, eventuais saldos residuais não reembolsados serão integralmente convertidos em doação para a instituição organizadora.',
  });

  const loadOverview = useCallback(async () => {
    setErrorMsg('');
    try {
      const res = await apiRequest('/api/master/overview');
      setData(res);
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  const slugify = (text) =>
    text
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');

  const handleCreateOrg = async (e) => {
    e.preventDefault();
    setErrorMsg('');
    try {
      const body = {
        name: orgForm.name.trim(),
        document: orgForm.document.trim(),
        ...(orgForm.adminEmail.trim()
          ? {
              adminName: orgForm.adminName.trim() || `Admin ${orgForm.name.trim()}`,
              adminEmail: orgForm.adminEmail.trim(),
              adminPassword: orgForm.adminPassword,
            }
          : {}),
      };
      await apiRequest('/api/master/organizations', { method: 'POST', body });
      setShowOrgModal(false);
      setOrgForm({
        name: '',
        document: '',
        adminName: '',
        adminEmail: '',
        adminPassword: '',
      });
      setFeedbackMsg('Organização criada com sucesso!');
      await loadOverview();
    } catch (err) {
      setErrorMsg(err.message);
    }
  };

  const handleCreateAdmin = async (e) => {
    e.preventDefault();
    if (!adminOrgTarget) return;
    setErrorMsg('');
    try {
      await apiRequest(`/api/master/organizations/${adminOrgTarget.id}/admins`, {
        method: 'POST',
        body: adminForm,
      });
      setAdminOrgTarget(null);
      setAdminForm({ name: '', email: '', password: '' });
      setFeedbackMsg('Administrador da organização cadastrado!');
      await loadOverview();
    } catch (err) {
      setErrorMsg(err.message);
    }
  };

  const openNewEventModal = () => {
    setEditingEvent(null);
    setEventForm({
      organizationId: data?.organizations?.[0]?.id || '',
      name: '',
      slug: '',
      status: 'ACTIVE',
      onlineFeeStr: '4,00',
      physicalFeeStr: '3,00',
      allowRefunds: false,
      minRechargeStr: '5,00',
      residualDonationMessage:
        'Ao encerramento do evento, eventuais saldos residuais não reembolsados serão integralmente convertidos em doação para a instituição organizadora.',
    });
    setShowEventModal(true);
  };

  const openEditEventModal = (ev) => {
    setEditingEvent(ev);
    setEventForm({
      organizationId: ev.organizationId,
      name: ev.name,
      slug: ev.slug,
      status: ev.status === 'CLOSED' ? 'ACTIVE' : ev.status,
      onlineFeeStr: (ev.onlineFeePercent / 100).toFixed(2).replace('.', ','),
      physicalFeeStr: (ev.physicalFeePercent / 100).toFixed(2).replace('.', ','),
      allowRefunds: ev.allowRefunds,
      minRechargeStr: (ev.minRechargeCents / 100).toFixed(2).replace('.', ','),
      residualDonationMessage: ev.residualDonationMessage || '',
    });
    setShowEventModal(true);
  };

  const handleSaveEvent = async (e) => {
    e.preventDefault();
    setErrorMsg('');
    const onlineFeePercent = parsePercentToBasisPoints(eventForm.onlineFeeStr);
    const physicalFeePercent = parsePercentToBasisPoints(eventForm.physicalFeeStr);
    const minRechargeCents = Math.max(100, parseBRLToCents(eventForm.minRechargeStr));

    try {
      if (editingEvent) {
        await apiRequest(`/api/master/events/${editingEvent.id}`, {
          method: 'PATCH',
          body: {
            name: eventForm.name.trim(),
            ...(editingEvent.status !== 'CLOSED' ? { status: eventForm.status } : {}),
            onlineFeePercent,
            physicalFeePercent,
            allowRefunds: eventForm.allowRefunds,
            minRechargeCents,
            residualDonationMessage: eventForm.residualDonationMessage.trim(),
          },
        });
        setFeedbackMsg('Contrato e parâmetros do evento atualizados!');
      } else {
        await apiRequest('/api/master/events', {
          method: 'POST',
          body: {
            organizationId: eventForm.organizationId,
            name: eventForm.name.trim(),
            slug: eventForm.slug.trim() || slugify(eventForm.name),
            status: eventForm.status,
            onlineFeePercent,
            physicalFeePercent,
            allowRefunds: eventForm.allowRefunds,
            minRechargeCents,
            residualDonationMessage: eventForm.residualDonationMessage.trim(),
          },
        });
        setFeedbackMsg('Novo evento criado com sucesso!');
      }
      setShowEventModal(false);
      await loadOverview();
    } catch (err) {
      setErrorMsg(err.message);
    }
  };

  const totals = data?.totals || {};

  return (
    <div className="min-h-screen bg-wise-canvas">
      <AppHeader subtitle="Painel Financeiro Global — Cortex Technologia" />

      <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl sm:text-2xl font-extrabold tabular-money text-wise-ink">
              Backoffice SaaS Multi-Tenant
            </h1>
            <p className="text-xs sm:text-sm text-wise-muted">
              Gestão de paróquias/empresas, taxas contratuais de Split e faturamento pós-evento.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={loadOverview}
              className="inline-flex items-center gap-1.5 rounded-xl border border-wise-border bg-white px-3 py-2 text-xs font-semibold text-wise-ink hover:bg-wise-canvas"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Atualizar
            </button>
            <button
              type="button"
              onClick={() => setShowOrgModal(true)}
              className="inline-flex items-center gap-1.5 rounded-full bg-wise-forest px-3.5 py-2 text-xs font-bold text-white hover:bg-wise-forest-hover"
            >
              <Plus className="h-4 w-4" />
              Nova Organização
            </button>
            <button
              type="button"
              onClick={openNewEventModal}
              disabled={!data?.organizations?.length}
              className="inline-flex items-center gap-1.5 rounded-full bg-wise-lime px-4 py-2 text-xs font-extrabold text-wise-forest hover:bg-wise-lime-hover disabled:opacity-50"
            >
              <CalendarPlus className="h-4 w-4" />
              Novo Evento
            </button>
          </div>
        </div>

        {errorMsg && (
          <div className="rounded-xl bg-wise-danger-soft border border-wise-danger/30 px-4 py-3 text-xs font-medium text-wise-danger">
            {errorMsg}
          </div>
        )}

        {feedbackMsg && (
          <div className="flex items-center justify-between rounded-full bg-wise-lime-soft border border-wise-forest/20 px-4 py-3 text-xs font-semibold text-wise-forest">
            <span className="inline-flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 text-wise-forest" />
              {feedbackMsg}
            </span>
            <button
              type="button"
              onClick={() => setFeedbackMsg('')}
              className="text-wise-forest underline"
            >
              Fechar
            </button>
          </div>
        )}

        {/* KPIs Financeiros Globais */}
        <section className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <div className="rounded-2xl bg-white p-4  border border-wise-border">
            <p className="text-xs font-medium text-wise-muted">Volume Online (Pix)</p>
            <p className="mt-1 text-xl font-extrabold tabular-money text-wise-ink">
              {loading ? '...' : formatBRL(totals.globalOnlineVolumeCents)}
            </p>
            <p className="mt-1 text-[11px] text-wise-forest font-medium">
              Com Split automático MP
            </p>
          </div>

          <div className="rounded-2xl bg-white p-4  border border-wise-border">
            <p className="text-xs font-medium text-wise-muted">Volume Caixa Físico</p>
            <p className="mt-1 text-xl font-extrabold tabular-money text-wise-ink">
              {loading ? '...' : formatBRL(totals.globalPhysicalVolumeCents)}
            </p>
            <p className="mt-1 text-[11px] text-wise-muted">
              Dinheiro + Maquininha própria
            </p>
          </div>

          <div className="rounded-2xl bg-wise-forest text-white p-4 ">
            <p className="text-xs font-medium text-wise-lime">
              Já Recebido (Split Pix)
            </p>
            <p className="mt-1 text-xl font-extrabold tabular-money text-white">
              {loading ? '...' : formatBRL(totals.globalSplitReceivedCents)}
            </p>
            <p className="mt-1 text-[11px] text-white/75">
              Liquidado direto na conta Cortex
            </p>
          </div>

          <div className="rounded-2xl bg-wise-warning-soft p-4 border border-wise-warning/30">
            <p className="text-xs font-semibold text-wise-warning">
              A Faturar (Comissão Física)
            </p>
            <p className="mt-1 text-xl font-extrabold tabular-money text-wise-warning">
              {loading ? '...' : formatBRL(totals.globalPhysicalToInvoiceCents)}
            </p>
            <p className="mt-1 text-[11px] text-wise-warning">
              Cobrança contratual pós-evento
            </p>
          </div>

          <div className="rounded-2xl bg-wise-lime text-wise-forest p-4 ">
            <p className="text-xs font-medium text-wise-forest/80">
              Receita Total CortexKerme
            </p>
            <p className="mt-1 text-xl font-extrabold tabular-money">
              {loading ? '...' : formatBRL(totals.globalTotalCortexRevenueCents)}
            </p>
            <p className="mt-1 text-[11px] text-wise-forest/80">
              {totals.organizationsCount || 0} orgs • {totals.eventsCount || 0} eventos
            </p>
          </div>
        </section>

        {/* Faturamento por Evento */}
        <section className="rounded-2xl bg-white  border border-wise-border overflow-hidden">
          <div className="flex items-center justify-between px-5 py-4 border-b border-wise-border/70">
            <div className="flex items-center gap-2">
              <Coins className="h-5 w-5 text-wise-forest" />
              <h2 className="text-base font-bold text-wise-ink">
                Eventos & Faturamento Contratual
              </h2>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-wise-canvas text-wise-muted uppercase text-[11px]">
                <tr>
                  <th className="px-4 py-3">Evento / Organização</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Taxas (Online / Físico)</th>
                  <th className="px-4 py-3 text-right">Mov. Online</th>
                  <th className="px-4 py-3 text-right">Mov. Físico</th>
                  <th className="px-4 py-3 text-right">Split Recebido</th>
                  <th className="px-4 py-3 text-right">Faturar Físico</th>
                  <th className="px-4 py-3 text-right">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-wise-border/70">
                {!data?.events?.length ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-8 text-center text-wise-muted">
                      Nenhum evento cadastrado ainda.
                    </td>
                  </tr>
                ) : (
                  data.events.map((ev) => (
                    <tr key={ev.id} className="hover:bg-wise-canvas/80">
                      <td className="px-4 py-3">
                        <div className="font-bold text-wise-ink">{ev.name}</div>
                        <div className="text-wise-muted">
                          {ev.organizationName} • <code className="text-[11px]">{ev.slug}</code>
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-flex rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                            ev.status === 'ACTIVE'
                              ? 'bg-wise-lime-soft text-wise-forest'
                              : ev.status === 'CLOSED'
                                ? 'bg-wise-canvas text-wise-ink'
                                : 'bg-wise-warning-soft text-wise-warning'
                          }`}
                        >
                          {ev.status}
                        </span>
                      </td>
                      <td className="px-4 py-3 font-medium text-wise-ink">
                        {formatBasisPoints(ev.onlineFeePercent)} /{' '}
                        {formatBasisPoints(ev.physicalFeePercent)}
                      </td>
                      <td className="px-4 py-3 text-right font-medium">
                        {formatBRL(ev.onlineVolumeCents)}
                      </td>
                      <td className="px-4 py-3 text-right font-medium">
                        {formatBRL(ev.physicalVolumeCents)}
                      </td>
                      <td className="px-4 py-3 text-right font-bold text-wise-forest">
                        {formatBRL(ev.onlineSplitReceivedCents)}
                      </td>
                      <td className="px-4 py-3 text-right font-bold text-wise-warning">
                        {formatBRL(ev.physicalFeeToInvoiceCents)}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openEditEventModal(ev)}
                            className="inline-flex items-center gap-1 rounded-lg border border-wise-border px-2.5 py-1 text-xs font-semibold text-wise-ink hover:bg-wise-canvas"
                          >
                            <Pencil className="h-3 w-3" />
                            Taxas
                          </button>
                          <Link
                            to={`/admin?eventId=${ev.id}`}
                            className="inline-flex items-center gap-1 rounded-lg bg-wise-lime-soft px-2.5 py-1 text-xs font-semibold text-wise-forest hover:bg-wise-lime"
                          >
                            Painel
                            <ExternalLink className="h-3 w-3" />
                          </Link>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>

        {/* Organizações */}
        <section className="rounded-2xl bg-white  border border-wise-border overflow-hidden">
          <div className="flex items-center justify-between px-5 py-4 border-b border-wise-border/70">
            <div className="flex items-center gap-2">
              <Building2 className="h-5 w-5 text-wise-forest" />
              <h2 className="text-base font-bold text-wise-ink">
                Organizações (Paróquias & Instituições)
              </h2>
            </div>
          </div>

          <div className="divide-y divide-wise-border/70">
            {!data?.organizations?.length ? (
              <p className="p-6 text-center text-xs text-wise-muted">
                Nenhuma organização cadastrada.
              </p>
            ) : (
              data.organizations.map((org) => (
                <div
                  key={org.id}
                  className="flex flex-wrap items-center justify-between gap-4 px-5 py-4"
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="text-sm font-bold text-wise-ink">{org.name}</h3>
                      <span className="text-xs text-wise-muted">({org.document})</span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                          org.mpConnected
                            ? 'bg-wise-lime-soft text-wise-forest'
                            : 'bg-wise-canvas text-wise-muted'
                        }`}
                      >
                        {org.mpConnected ? `MP OAuth (${org.mpUserId})` : 'MP Pendente'}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-wise-muted">
                      Admins:{' '}
                      {org.admins?.length
                        ? org.admins.map((a) => `${a.name} <${a.email}>`).join(', ')
                        : 'Nenhum admin vinculado'}
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={() => setAdminOrgTarget(org)}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-wise-border px-3 py-1.5 text-xs font-semibold text-wise-ink hover:bg-wise-canvas"
                  >
                    <UserPlus className="h-3.5 w-3.5" />
                    Adicionar Admin
                  </button>
                </div>
              ))
            )}
          </div>
        </section>
      </main>

      {/* Modal: Nova Organização */}
      {showOrgModal && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-wise-ink/60 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 border border-wise-border">
            <h3 className="text-base font-bold text-wise-ink mb-4">
              Cadastrar Organização / Paróquia
            </h3>
            <form onSubmit={handleCreateOrg} className="space-y-3 text-xs">
              <div>
                <label className="block font-semibold text-wise-ink mb-1">
                  Nome da Instituição *
                </label>
                <input
                  type="text"
                  required
                  value={orgForm.name}
                  onChange={(e) => setOrgForm({ ...orgForm, name: e.target.value })}
                  placeholder="Ex: Paróquia Santo Antônio"
                  className="w-full rounded-xl border border-wise-border px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block font-semibold text-wise-ink mb-1">
                  CNPJ ou CPF *
                </label>
                <input
                  type="text"
                  required
                  value={orgForm.document}
                  onChange={(e) => setOrgForm({ ...orgForm, document: e.target.value })}
                  placeholder="00.000.000/0001-00"
                  className="w-full rounded-xl border border-wise-border px-3 py-2 text-sm"
                />
              </div>

              <div className="border-t border-wise-border/70 pt-3">
                <p className="font-bold text-wise-ink mb-2">
                  Primeiro EVENT_ADMIN (Padre / Tesoureiro) — Opcional
                </p>
                <div className="space-y-2">
                  <input
                    type="text"
                    value={orgForm.adminName}
                    onChange={(e) => setOrgForm({ ...orgForm, adminName: e.target.value })}
                    placeholder="Nome do responsável"
                    className="w-full rounded-xl border border-wise-border px-3 py-2 text-sm"
                  />
                  <input
                    type="email"
                    value={orgForm.adminEmail}
                    onChange={(e) => setOrgForm({ ...orgForm, adminEmail: e.target.value })}
                    placeholder="tesouraria@paroquia.org.br"
                    className="w-full rounded-xl border border-wise-border px-3 py-2 text-sm"
                  />
                  <input
                    type="password"
                    minLength={6}
                    value={orgForm.adminPassword}
                    onChange={(e) =>
                      setOrgForm({ ...orgForm, adminPassword: e.target.value })
                    }
                    placeholder="Senha inicial (mín. 6 caracteres)"
                    className="w-full rounded-xl border border-wise-border px-3 py-2 text-sm"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-3">
                <button
                  type="button"
                  onClick={() => setShowOrgModal(false)}
                  className="rounded-xl border border-wise-border px-4 py-2 font-semibold text-wise-muted"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="rounded-full bg-wise-lime px-5 py-2 font-extrabold text-wise-forest hover:bg-wise-lime-hover"
                >
                  Salvar Organização
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Novo Admin em Organização */}
      {adminOrgTarget && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-wise-ink/60 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 border border-wise-border">
            <h3 className="text-base font-bold text-wise-ink mb-1">
              Novo EVENT_ADMIN
            </h3>
            <p className="text-xs text-wise-muted mb-4">{adminOrgTarget.name}</p>
            <form onSubmit={handleCreateAdmin} className="space-y-3 text-xs">
              <div>
                <label className="block font-semibold text-wise-ink mb-1">Nome *</label>
                <input
                  type="text"
                  required
                  value={adminForm.name}
                  onChange={(e) => setAdminForm({ ...adminForm, name: e.target.value })}
                  className="w-full rounded-xl border border-wise-border px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block font-semibold text-wise-ink mb-1">E-mail *</label>
                <input
                  type="email"
                  required
                  value={adminForm.email}
                  onChange={(e) => setAdminForm({ ...adminForm, email: e.target.value })}
                  className="w-full rounded-xl border border-wise-border px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block font-semibold text-wise-ink mb-1">Senha *</label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={adminForm.password}
                  onChange={(e) => setAdminForm({ ...adminForm, password: e.target.value })}
                  className="w-full rounded-xl border border-wise-border px-3 py-2 text-sm"
                />
              </div>
              <div className="flex justify-end gap-2 pt-3">
                <button
                  type="button"
                  onClick={() => setAdminOrgTarget(null)}
                  className="rounded-xl border border-wise-border px-4 py-2 font-semibold text-wise-muted"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="rounded-full bg-wise-lime px-5 py-2 font-extrabold text-wise-forest hover:bg-wise-lime-hover"
                >
                  Criar Administrador
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Criar / Editar Evento e Taxas Contratuais */}
      {showEventModal && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-wise-ink/60 p-4 overflow-y-auto">
          <div className="w-full max-w-lg rounded-2xl bg-white p-6 border border-wise-border my-8">
            <h3 className="text-base font-bold text-wise-ink mb-4">
              {editingEvent ? 'Editar Evento & Taxas Contratuais' : 'Criar Novo Evento'}
            </h3>
            <form onSubmit={handleSaveEvent} className="space-y-3 text-xs">
              {!editingEvent && (
                <div>
                  <label className="block font-semibold text-wise-ink mb-1">
                    Organização *
                  </label>
                  <select
                    required
                    value={eventForm.organizationId}
                    onChange={(e) =>
                      setEventForm({ ...eventForm, organizationId: e.target.value })
                    }
                    className="w-full rounded-xl border border-wise-border px-3 py-2 text-sm"
                  >
                    {data?.organizations?.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.name} ({o.document})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-wise-ink mb-1">
                    Nome do Evento *
                  </label>
                  <input
                    type="text"
                    required
                    value={eventForm.name}
                    onChange={(e) => {
                      const name = e.target.value;
                      setEventForm((prev) => ({
                        ...prev,
                        name,
                        ...(!editingEvent ? { slug: slugify(name) } : {}),
                      }));
                    }}
                    placeholder="Quermesse Padroeiro 2026"
                    className="w-full rounded-xl border border-wise-border px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-wise-ink mb-1">
                    Slug Único *
                  </label>
                  <input
                    type="text"
                    required
                    disabled={Boolean(editingEvent)}
                    value={eventForm.slug}
                    onChange={(e) =>
                      setEventForm({ ...eventForm, slug: slugify(e.target.value) })
                    }
                    className="w-full rounded-xl border border-wise-border px-3 py-2 text-sm disabled:bg-wise-canvas"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-full bg-wise-lime-soft/70 p-3 border border-wise-forest/20">
                <div>
                  <label className="block font-bold text-wise-forest mb-1">
                    Taxa Online Split MP (%)
                  </label>
                  <input
                    type="text"
                    required
                    value={eventForm.onlineFeeStr}
                    onChange={(e) =>
                      setEventForm({ ...eventForm, onlineFeeStr: e.target.value })
                    }
                    placeholder="4,00"
                    className="w-full rounded-xl border border-wise-forest/25 bg-white px-3 py-2 text-sm font-bold"
                  />
                  <span className="text-[10px] text-wise-forest">
                    Padrão 4,00% retido via application_fee
                  </span>
                </div>
                <div>
                  <label className="block font-bold text-wise-forest mb-1">
                    Taxa Caixa Físico (%)
                  </label>
                  <input
                    type="text"
                    required
                    value={eventForm.physicalFeeStr}
                    onChange={(e) =>
                      setEventForm({ ...eventForm, physicalFeeStr: e.target.value })
                    }
                    placeholder="3,00"
                    className="w-full rounded-xl border border-wise-forest/25 bg-white px-3 py-2 text-sm font-bold"
                  />
                  <span className="text-[10px] text-wise-forest">
                    Faturado pós-evento sobre recargas presenciais
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-wise-ink mb-1">
                    Recarga Pix Mínima (R$)
                  </label>
                  <input
                    type="text"
                    required
                    value={eventForm.minRechargeStr}
                    onChange={(e) =>
                      setEventForm({ ...eventForm, minRechargeStr: e.target.value })
                    }
                    className="w-full rounded-xl border border-wise-border px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-wise-ink mb-1">
                    Status Operacional
                  </label>
                  <select
                    disabled={editingEvent?.status === 'CLOSED'}
                    value={eventForm.status}
                    onChange={(e) =>
                      setEventForm({ ...eventForm, status: e.target.value })
                    }
                    className="w-full rounded-xl border border-wise-border px-3 py-2 text-sm"
                  >
                    <option value="ACTIVE">ACTIVE (Aberto para operação)</option>
                    <option value="DRAFT">DRAFT (Rascunho / Preparação)</option>
                  </select>
                </div>
              </div>

              <label className="flex items-center gap-2 pt-1 cursor-pointer">
                <input
                  type="checkbox"
                  checked={eventForm.allowRefunds}
                  onChange={(e) =>
                    setEventForm({ ...eventForm, allowRefunds: e.target.checked })
                  }
                  className="h-4 w-4 rounded border-wise-border text-wise-forest"
                />
                <span className="font-semibold text-wise-ink">
                  Permitir reembolso/saque de saldo residual no Caixa Físico
                </span>
              </label>

              <div>
                <label className="block font-semibold text-wise-ink mb-1">
                  Aviso Legal sobre Reembolso e Doação de Saldo Residual
                </label>
                <textarea
                  rows={3}
                  required
                  value={eventForm.residualDonationMessage}
                  onChange={(e) =>
                    setEventForm({
                      ...eventForm,
                      residualDonationMessage: e.target.value,
                    })
                  }
                  className="w-full rounded-xl border border-wise-border px-3 py-2 text-xs"
                />
              </div>

              <div className="flex justify-end gap-2 pt-3">
                <button
                  type="button"
                  onClick={() => setShowEventModal(false)}
                  className="rounded-xl border border-wise-border px-4 py-2 font-semibold text-wise-muted"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="rounded-full bg-wise-lime px-5 py-2 font-extrabold text-wise-forest hover:bg-wise-lime-hover"
                >
                  {editingEvent ? 'Salvar Alterações' : 'Criar Evento'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
