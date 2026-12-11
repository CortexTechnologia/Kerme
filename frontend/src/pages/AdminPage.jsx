import React, { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  CreditCard,
  Download,
  ExternalLink,
  FileSpreadsheet,
  Link2,
  Lock,
  Plus,
  Printer,
  QrCode,
  RefreshCw,
  Settings,
  Store,
  Users,
} from 'lucide-react';
import AppHeader from '../components/AppHeader';
import { apiRequest, downloadAuthenticatedFile } from '../lib/api';
import {
  formatBasisPoints,
  formatBRL,
  formatDateTime,
  parseBRLToCents,
} from '../lib/format';

const PRODUCT_COLORS = [
  { value: 'amber', label: 'Âmbar' },
  { value: 'emerald', label: 'Verde' },
  { value: 'sky', label: 'Azul' },
  { value: 'rose', label: 'Vermelho' },
  { value: 'purple', label: 'Roxo' },
  { value: 'orange', label: 'Laranja' },
];

export default function AdminPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [events, setEvents] = useState([]);
  const [selectedEventId, setSelectedEventId] = useState(
    searchParams.get('eventId') || ''
  );
  const [activeTab, setActiveTab] = useState('dashboard');

  const [dashboard, setDashboard] = useState(null);
  const [stalls, setStalls] = useState([]);
  const [operators, setOperators] = useState([]);
  const [cardsData, setCardsData] = useState({ cards: [], batches: [] });
  const [selectedBatchFilter, setSelectedBatchFilter] = useState('');

  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const [feedbackMsg, setFeedbackMsg] = useState('');

  // Forms: Barraca & Produto
  const [newStallName, setNewStallName] = useState('');
  const [productForm, setProductForm] = useState({
    stallId: '',
    name: '',
    priceStr: '',
    icon: '',
    color: 'amber',
    sortOrder: 0,
  });

  // Form: Operador
  const [opForm, setOpForm] = useState({
    name: '',
    email: '',
    password: '',
    role: 'STALL_OPERATOR',
    stallIds: [],
  });

  // Form: Lote de Cartões
  const [batchForm, setBatchForm] = useState({
    quantity: 50,
    prefix: 'KRM',
    batchCode: '',
  });
  const [generatingBatch, setGeneratingBatch] = useState(false);

  // Form: Configurações do Evento
  const [settingsForm, setSettingsForm] = useState({
    status: 'ACTIVE',
    allowRefunds: false,
    minRechargeStr: '5,00',
    residualDonationMessage: '',
  });

  // Form: Onboarding Zero-Fricção em 1 Etapa (CNPJ + Chave Pix | fallback CPF + CEP + Número)
  const [paymentConfig, setPaymentConfig] = useState(null);
  const [onboardingForm, setOnboardingForm] = useState({
    document: '',
    wooviPixKeyType: 'CNPJ',
    wooviPixKey: '',
    name: '',
    postalCode: '',
    address: '',
    addressNumber: '',
    province: '',
    phone: '',
  });
  const [cnpjLookup, setCnpjLookup] = useState({
    loading: false,
    data: null,
    error: '',
    lastQueried: '',
  });
  const [cepLookup, setCepLookup] = useState({
    loading: false,
    data: null,
    error: '',
    lastQueried: '',
  });
  const [savingOnboarding, setSavingOnboarding] = useState(false);

  // Modal de Encerramento em 2 Etapas
  const [showCloseModal, setShowCloseModal] = useState(false);
  const [closeStep1Checked, setCloseStep1Checked] = useState(false);
  const [closePhrase, setClosePhrase] = useState('');
  const [closingEvent, setClosingEvent] = useState(false);

  useEffect(() => {
    const mpStatus = searchParams.get('mp_oauth');
    if (mpStatus === 'success') {
      setFeedbackMsg('Conta Mercado Pago conectada com sucesso via OAuth!');
      searchParams.delete('mp_oauth');
      searchParams.delete('org');
      setSearchParams(searchParams, { replace: true });
    } else if (mpStatus === 'error') {
      setErrorMsg(
        searchParams.get('message') || 'Erro ao conectar conta Mercado Pago.'
      );
      searchParams.delete('mp_oauth');
      searchParams.delete('message');
      setSearchParams(searchParams, { replace: true });
    }
  }, [searchParams, setSearchParams]);

  const loadEventsList = useCallback(async () => {
    try {
      const res = await apiRequest('/api/admin/events');
      const list = res.events || [];
      setEvents(list);
      if (list.length > 0) {
        const paramId = searchParams.get('eventId');
        const chosen =
          list.find((e) => e.id === paramId)?.id ||
          list.find((e) => e.id === selectedEventId)?.id ||
          list[0].id;
        setSelectedEventId(chosen);
      }
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setLoading(false);
    }
  }, [searchParams, selectedEventId]);

  useEffect(() => {
    loadEventsList();
  }, [loadEventsList]);

  const loadEventDetails = useCallback(
    async (evId) => {
      if (!evId) return;
      try {
        const [dashRes, stallsRes, opsRes, cardsRes] = await Promise.all([
          apiRequest(`/api/admin/events/${evId}/dashboard`),
          apiRequest(`/api/admin/events/${evId}/stalls`),
          apiRequest(`/api/admin/events/${evId}/operators`),
          apiRequest(
            `/api/admin/events/${evId}/cards?limit=200${
              selectedBatchFilter
                ? `&batchCode=${encodeURIComponent(selectedBatchFilter)}`
                : ''
            }`
          ),
        ]);

        setDashboard(dashRes);
        setStalls(stallsRes.stalls || []);
        setOperators(opsRes.operators || []);
        setCardsData(cardsRes);

        if (stallsRes.stalls?.length && !productForm.stallId) {
          setProductForm((prev) => ({
            ...prev,
            stallId: stallsRes.stalls[0].id,
          }));
        }

        setSettingsForm({
          status:
            dashRes.event.status === 'CLOSED' ? 'ACTIVE' : dashRes.event.status,
          allowRefunds: dashRes.event.allowRefunds,
          minRechargeStr: (dashRes.event.minRechargeCents / 100)
            .toFixed(2)
            .replace('.', ','),
          residualDonationMessage: dashRes.event.residualDonationMessage || '',
        });

        // Carrega configuração financeira unificada (Woovi Pix + Asaas Cartão)
        if (dashRes.event?.organization?.id) {
          const payCfg = await apiRequest(
            `/api/admin/organizations/${dashRes.event.organization.id}/payment-config`
          );
          setPaymentConfig(payCfg);
          const o = payCfg.organization;
          setOnboardingForm({
            document: o.document || '',
            wooviPixKeyType: o.wooviPixKeyType || 'CNPJ',
            wooviPixKey: o.wooviPixKey || '',
            name: o.name || '',
            postalCode: o.postalCode || '',
            address: o.address || '',
            addressNumber: o.addressNumber || '',
            province: o.province || '',
            phone: o.phone || '',
          });
        }
      } catch (err) {
        setErrorMsg(err.message);
      }
    },
    [selectedBatchFilter, productForm.stallId]
  );

  useEffect(() => {
    if (selectedEventId) {
      loadEventDetails(selectedEventId);
    }
  }, [selectedEventId, loadEventDetails]);

  // Atualização em tempo real do dashboard a cada 10s
  useEffect(() => {
    if (!selectedEventId || activeTab !== 'dashboard') return undefined;
    const timer = setInterval(() => {
      apiRequest(`/api/admin/events/${selectedEventId}/dashboard`)
        .then((res) => setDashboard(res))
        .catch(() => {});
    }, 10000);
    return () => clearInterval(timer);
  }, [selectedEventId, activeTab]);

  const currentEvent = dashboard?.event;
  const isClosed = currentEvent?.status === 'CLOSED';

  // Lookup automático de CNPJ via BrasilAPI ao completar 14 dígitos
  const docDigits = String(onboardingForm.document || '').replace(/\D/g, '');
  const isCpfDoc = docDigits.length === 11;
  const isCnpjDoc = docDigits.length === 14;

  useEffect(() => {
    if (activeTab !== 'settings') return undefined;
    if (docDigits.length !== 14) {
      if (cnpjLookup.data || cnpjLookup.error) {
        setCnpjLookup({ loading: false, data: null, error: '', lastQueried: '' });
      }
      return undefined;
    }
    if (cnpjLookup.lastQueried === docDigits) return undefined;

    let cancelled = false;
    setCnpjLookup({ loading: true, data: null, error: '', lastQueried: docDigits });

    apiRequest(`/api/admin/lookup/cnpj/${docDigits}`)
      .then((info) => {
        if (cancelled) return;
        setCnpjLookup({ loading: false, data: info, error: '', lastQueried: docDigits });
        setOnboardingForm((prev) => ({
          ...prev,
          name: info.razaoSocial || prev.name,
          postalCode: info.postalCode || prev.postalCode,
          address: info.address || prev.address,
          addressNumber: info.addressNumber || prev.addressNumber,
          province: info.province || prev.province,
          phone: info.phone || prev.phone,
        }));
      })
      .catch((err) => {
        if (cancelled) return;
        setCnpjLookup({
          loading: false,
          data: null,
          error: err.message || 'Não foi possível consultar o CNPJ automaticamente.',
          lastQueried: docDigits,
        });
      });

    return () => {
      cancelled = true;
    };
  }, [activeTab, docDigits, cnpjLookup.lastQueried, cnpjLookup.data, cnpjLookup.error]);

  // Lookup automático de CEP via ViaCEP quando for CPF e completar 8 dígitos
  const cepDigits = String(onboardingForm.postalCode || '').replace(/\D/g, '');
  useEffect(() => {
    if (activeTab !== 'settings' || !isCpfDoc) return undefined;
    if (cepDigits.length !== 8 || cepLookup.lastQueried === cepDigits) return undefined;

    let cancelled = false;
    setCepLookup({ loading: true, data: null, error: '', lastQueried: cepDigits });

    apiRequest(`/api/admin/lookup/cep/${cepDigits}`)
      .then((info) => {
        if (cancelled) return;
        setCepLookup({ loading: false, data: info, error: '', lastQueried: cepDigits });
        setOnboardingForm((prev) => ({
          ...prev,
          address: info.address || prev.address,
          province: info.province || prev.province,
        }));
      })
      .catch((err) => {
        if (cancelled) return;
        setCepLookup({
          loading: false,
          data: null,
          error: err.message || 'CEP não encontrado.',
          lastQueried: cepDigits,
        });
      });

    return () => {
      cancelled = true;
    };
  }, [activeTab, isCpfDoc, cepDigits, cepLookup.lastQueried]);

  const handleSavePaymentOnboarding = async (e) => {
    e.preventDefault();
    if (!currentEvent) return;
    setErrorMsg('');
    setSavingOnboarding(true);
    try {
      const res = await apiRequest('/api/admin/payment-setup', {
        method: 'POST',
        body: {
          organizationId: currentEvent.organization.id,
          document: onboardingForm.document,
          wooviPixKeyType: onboardingForm.wooviPixKeyType,
          wooviPixKey: onboardingForm.wooviPixKey,
          ...(onboardingForm.name ? { name: onboardingForm.name } : {}),
          ...(onboardingForm.postalCode ? { postalCode: onboardingForm.postalCode } : {}),
          ...(onboardingForm.address ? { address: onboardingForm.address } : {}),
          ...(onboardingForm.addressNumber
            ? { addressNumber: onboardingForm.addressNumber }
            : {}),
          ...(onboardingForm.province ? { province: onboardingForm.province } : {}),
          ...(onboardingForm.phone ? { phone: onboardingForm.phone } : {}),
        },
      });
      setPaymentConfig({
        organization: res.organization,
        gatewayMockMode: res.mockMode,
      });
      setFeedbackMsg(
        'Recebimentos ativados! Subconta Woovi (Pix D+0) e Subconta Asaas (Cartão) prontas para operar.'
      );
      await loadEventDetails(selectedEventId);
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setSavingOnboarding(false);
    }
  };

  const handleCreateStall = async (e) => {
    e.preventDefault();
    if (!newStallName.trim()) return;
    setErrorMsg('');
    try {
      await apiRequest(`/api/admin/events/${selectedEventId}/stalls`, {
        method: 'POST',
        body: { name: newStallName.trim(), active: true },
      });
      setNewStallName('');
      setFeedbackMsg('Barraca criada!');
      await loadEventDetails(selectedEventId);
    } catch (err) {
      setErrorMsg(err.message);
    }
  };

  const handleToggleStall = async (stall) => {
    try {
      await apiRequest(`/api/admin/stalls/${stall.id}`, {
        method: 'PATCH',
        body: { active: !stall.active },
      });
      await loadEventDetails(selectedEventId);
    } catch (err) {
      setErrorMsg(err.message);
    }
  };

  const handleCreateProduct = async (e) => {
    e.preventDefault();
    setErrorMsg('');
    const priceCents = parseBRLToCents(productForm.priceStr);
    if (priceCents < 50) {
      setErrorMsg('Informe um preço válido (mínimo R$ 0,50).');
      return;
    }
    try {
      await apiRequest(`/api/admin/stalls/${productForm.stallId}/products`, {
        method: 'POST',
        body: {
          name: productForm.name.trim(),
          priceCents,
          icon: productForm.icon.trim() || null,
          color: productForm.color || 'amber',
          sortOrder: Number(productForm.sortOrder || 0),
          active: true,
        },
      });
      setProductForm((prev) => ({ ...prev, name: '', priceStr: '' }));
      setFeedbackMsg('Produto adicionado à barraca!');
      await loadEventDetails(selectedEventId);
    } catch (err) {
      setErrorMsg(err.message);
    }
  };

  const handleToggleProduct = async (prod) => {
    try {
      await apiRequest(`/api/admin/products/${prod.id}`, {
        method: 'PATCH',
        body: { active: !prod.active },
      });
      await loadEventDetails(selectedEventId);
    } catch (err) {
      setErrorMsg(err.message);
    }
  };

  const handleCreateOperator = async (e) => {
    e.preventDefault();
    setErrorMsg('');
    try {
      await apiRequest(`/api/admin/events/${selectedEventId}/operators`, {
        method: 'POST',
        body: {
          name: opForm.name.trim(),
          email: opForm.email.trim(),
          password: opForm.password,
          role: opForm.role,
          stallIds: opForm.role === 'STALL_OPERATOR' ? opForm.stallIds : [],
        },
      });
      setOpForm({
        name: '',
        email: '',
        password: '',
        role: 'STALL_OPERATOR',
        stallIds: [],
      });
      setFeedbackMsg('Operador cadastrado com sucesso!');
      await loadEventDetails(selectedEventId);
    } catch (err) {
      setErrorMsg(err.message);
    }
  };

  const handleToggleOperator = async (op) => {
    try {
      await apiRequest(`/api/admin/operators/${op.id}`, {
        method: 'PATCH',
        body: { active: !op.active },
      });
      await loadEventDetails(selectedEventId);
    } catch (err) {
      setErrorMsg(err.message);
    }
  };

  const handleGenerateCardsBatch = async (e) => {
    e.preventDefault();
    setErrorMsg('');
    setGeneratingBatch(true);
    try {
      const res = await apiRequest(
        `/api/admin/events/${selectedEventId}/cards/batch`,
        {
          method: 'POST',
          body: {
            quantity: Number(batchForm.quantity),
            prefix: batchForm.prefix.trim().toUpperCase() || 'KRM',
            ...(batchForm.batchCode.trim()
              ? { batchCode: batchForm.batchCode.trim() }
              : {}),
          },
        }
      );
      setSelectedBatchFilter(res.batchCode);
      setFeedbackMsg(
        `Lote ${res.batchCode} gerado com ${res.count} cartões QR Code!`
      );
      await loadEventDetails(selectedEventId);
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setGeneratingBatch(false);
    }
  };

  const handleSaveSettings = async (e) => {
    e.preventDefault();
    setErrorMsg('');
    try {
      await apiRequest(`/api/admin/events/${selectedEventId}/settings`, {
        method: 'PATCH',
        body: {
          status: settingsForm.status,
          allowRefunds: settingsForm.allowRefunds,
          minRechargeCents: Math.max(
            100,
            parseBRLToCents(settingsForm.minRechargeStr)
          ),
          residualDonationMessage: settingsForm.residualDonationMessage.trim(),
        },
      });
      setFeedbackMsg('Configurações do evento atualizadas!');
      await loadEventDetails(selectedEventId);
    } catch (err) {
      setErrorMsg(err.message);
    }
  };

  const handleCloseEvent = async (e) => {
    e.preventDefault();
    setErrorMsg('');
    setClosingEvent(true);
    try {
      const res = await apiRequest(
        `/api/admin/events/${selectedEventId}/close`,
        {
          method: 'POST',
          body: {
            confirmStep1: closeStep1Checked,
            confirmPhrase: closePhrase.trim(),
          },
        }
      );
      setShowCloseModal(false);
      setCloseStep1Checked(false);
      setClosePhrase('');
      setFeedbackMsg(
        `Evento encerrado! ${res.closure.donatedCardsCount} cartões tiveram saldo residual convertido em doação (${formatBRL(
          res.closure.totalDonatedCents
        )}).`
      );
      await loadEventDetails(selectedEventId);
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setClosingEvent(false);
    }
  };

  const handleDownloadCsv = async () => {
    try {
      await downloadAuthenticatedFile(
        `/api/admin/events/${selectedEventId}/report.csv`,
        `prestacao-contas-${currentEvent?.slug || 'evento'}.csv`
      );
    } catch (err) {
      setErrorMsg(err.message);
    }
  };

  const toggleOpStallCheckbox = (stallId) => {
    setOpForm((prev) => ({
      ...prev,
      stallIds: prev.stallIds.includes(stallId)
        ? prev.stallIds.filter((id) => id !== stallId)
        : [...prev.stallIds, stallId],
    }));
  };

  return (
    <div className="min-h-screen bg-wise-canvas">
      <AppHeader subtitle={currentEvent?.name || 'Administração do Evento'} />

      <main className="mx-auto max-w-7xl px-4 py-5 sm:px-6 space-y-5">
        {loading ? (
          <div className="p-12 text-center text-sm text-wise-muted">
            Carregando eventos da instituição...
          </div>
        ) : events.length === 0 ? (
          <div className="rounded-2xl bg-white p-10 text-center  border border-wise-border">
            <h2 className="text-base font-bold text-wise-ink">
              Nenhum evento vinculado a esta organização
            </h2>
            <p className="mt-1 text-xs text-wise-muted">
              Solicite ao Master da Cortex Technologia a criação do evento contratual.
            </p>
          </div>
        ) : (
          <>
            {/* Seletor de Evento + Status + Atalhos */}
            <div className="no-print flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-white p-4  border border-wise-border">
              <div className="flex flex-wrap items-center gap-3">
                <select
                  value={selectedEventId}
                  onChange={(e) => {
                    setSelectedEventId(e.target.value);
                    setSearchParams({ eventId: e.target.value });
                  }}
                  className="rounded-xl border border-wise-border bg-wise-canvas px-3 py-2 text-sm font-bold text-wise-ink"
                >
                  {events.map((ev) => (
                    <option key={ev.id} value={ev.id}>
                      {ev.name} ({ev.organization.name})
                    </option>
                  ))}
                </select>

                {currentEvent && (
                  <>
                    <span
                      className={`rounded-full px-3 py-1 text-xs font-extrabold ${
                        currentEvent.status === 'ACTIVE'
                          ? 'bg-wise-lime-soft text-wise-forest'
                          : currentEvent.status === 'CLOSED'
                            ? 'bg-wise-canvas text-wise-ink'
                            : 'bg-wise-warning-soft text-wise-warning'
                      }`}
                    >
                      {currentEvent.status === 'ACTIVE'
                        ? 'EVENTO ATIVO'
                        : currentEvent.status === 'CLOSED'
                          ? 'ENCERRADO'
                          : 'RASCUNHO'}
                    </span>

                    <span
                      className={`rounded-full px-3 py-1 text-xs font-semibold ${
                        currentEvent.organization.wooviActive &&
                        currentEvent.organization.asaasActive
                          ? 'bg-wise-lime-soft text-wise-forest'
                          : dashboard?.mpMockMode
                            ? 'bg-wise-warning-soft text-wise-warning'
                            : 'bg-wise-danger-soft text-wise-danger'
                      }`}
                    >
                      {currentEvent.organization.wooviActive &&
                      currentEvent.organization.asaasActive
                        ? 'Woovi Pix + Asaas Cartão Ativos'
                        : dashboard?.mpMockMode
                          ? 'Gateways em Modo Sandbox'
                          : 'Configuração Financeira Pendente'}
                    </span>
                  </>
                )}
              </div>

              <button
                type="button"
                onClick={() => loadEventDetails(selectedEventId)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-wise-border px-3 py-2 text-xs font-semibold text-wise-ink hover:bg-wise-canvas"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Atualizar Agora
              </button>
            </div>

            {errorMsg && (
              <div className="no-print rounded-xl bg-wise-danger-soft border border-wise-danger/30 px-4 py-3 text-xs font-semibold text-wise-danger">
                {errorMsg}
              </div>
            )}

            {feedbackMsg && (
              <div className="no-print flex items-center justify-between rounded-full bg-wise-lime-soft border border-wise-forest/20 px-4 py-3 text-xs font-semibold text-wise-forest">
                <span className="inline-flex items-center gap-2">
                  <CheckCircle2 className="h-4 w-4 text-wise-forest" />
                  {feedbackMsg}
                </span>
                <button
                  type="button"
                  onClick={() => setFeedbackMsg('')}
                  className="underline"
                >
                  OK
                </button>
              </div>
            )}

            {/* Navegação de Abas */}
            <nav className="no-print flex overflow-x-auto gap-1.5 pb-1">
              {[
                { id: 'dashboard', label: 'Tempo Real', icon: BarChart3 },
                { id: 'stalls', label: 'Barracas & Produtos', icon: Store },
                { id: 'operators', label: 'Operadores', icon: Users },
                { id: 'cards', label: 'Cartões QR (Lotes A4)', icon: QrCode },
                { id: 'settings', label: 'Configuração Financeira & Regras', icon: Settings },
                {
                  id: 'accountability',
                  label: 'Prestação de Contas & Fechamento',
                  icon: FileSpreadsheet,
                },
              ].map((tab) => {
                const Icon = tab.icon;
                const active = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setActiveTab(tab.id)}
                    className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3.5 py-2.5 text-xs font-bold transition ${
                      active
                        ? 'bg-wise-lime text-wise-forest shadow'
                        : 'bg-white text-wise-muted border border-wise-border hover:bg-wise-canvas'
                    }`}
                  >
                    <Icon className="h-4 w-4" />
                    {tab.label}
                  </button>
                );
              })}
            </nav>

            {/* ABA 1: DASHBOARD EM TEMPO REAL */}
            {activeTab === 'dashboard' && dashboard && (
              <div className="space-y-5">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <div className="rounded-2xl bg-white p-4  border border-wise-border">
                    <p className="text-xs font-semibold text-wise-muted">
                      Total Recarregado
                    </p>
                    <p className="mt-1 text-2xl font-extrabold tabular-money text-wise-ink">
                      {formatBRL(dashboard.recharges.totalRechargedCents)}
                    </p>
                    <div className="mt-2 space-y-0.5 text-[11px] text-wise-muted">
                      <div className="flex justify-between">
                        <span>Pix Online:</span>
                        <strong className="text-wise-forest">
                          {formatBRL(dashboard.recharges.pixOnlineCents)}
                        </strong>
                      </div>
                      <div className="flex justify-between">
                        <span>Dinheiro:</span>
                        <strong>{formatBRL(dashboard.recharges.cashCents)}</strong>
                      </div>
                      <div className="flex justify-between">
                        <span>Maquininha Déb/Créd:</span>
                        <strong>
                          {formatBRL(
                            dashboard.recharges.posDebitCents +
                              dashboard.recharges.posCreditCents
                          )}
                        </strong>
                      </div>
                    </div>
                  </div>

                  <div className="rounded-2xl bg-white p-4  border border-wise-border">
                    <p className="text-xs font-semibold text-wise-muted">
                      Consumido nas Barracas
                    </p>
                    <p className="mt-1 text-2xl font-extrabold tabular-money text-wise-forest">
                      {formatBRL(dashboard.consumption.netConsumedCents)}
                    </p>
                    <p className="mt-2 text-[11px] text-wise-muted">
                      {dashboard.consumption.grossSalesCount} vendas realizadas
                      {dashboard.consumption.reversalsCount > 0 &&
                        ` (${dashboard.consumption.reversalsCount} estornos)`}
                    </p>
                  </div>

                  <div className="rounded-2xl bg-white p-4  border border-wise-border">
                    <p className="text-xs font-semibold text-wise-muted">
                      Saldo Circulante nos Cartões
                    </p>
                    <p className="mt-1 text-2xl font-extrabold tabular-money text-wise-warning">
                      {formatBRL(dashboard.cards.circulatingBalanceCents)}
                    </p>
                    <p className="mt-2 text-[11px] font-medium text-wise-forest">
                      {dashboard.cards.isLedgerBalanced
                        ? '✓ Livro-Razão 100% Conciliado'
                        : 'Atenção: verificar conciliação'}
                    </p>
                  </div>

                  <div className="rounded-2xl bg-wise-forest text-white p-4 ">
                    <p className="text-xs font-medium text-wise-muted">
                      Receita Líquida da Instituição
                    </p>
                    <p className="mt-1 text-2xl font-extrabold tabular-money text-wise-lime">
                      {formatBRL(dashboard.fees.netInstitutionRevenueCents)}
                    </p>
                    <p className="mt-2 text-[11px] text-wise-muted">
                      Reembolsos: {formatBRL(dashboard.adjustments.refundsPaidCents)} •
                      Doações: {formatBRL(dashboard.adjustments.residualDonationsCents)}
                    </p>
                  </div>
                </div>

                {/* Rankings por Barraca e Produto */}
                <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
                  <div className="rounded-2xl bg-white p-5  border border-wise-border">
                    <h3 className="text-sm font-bold text-wise-ink mb-3">
                      Ranking de Vendas por Barraca
                    </h3>
                    {!dashboard.stallRanking.length ? (
                      <p className="text-xs text-wise-muted py-4">
                        Nenhuma barraca cadastrada.
                      </p>
                    ) : (
                      <div className="space-y-2.5">
                        {dashboard.stallRanking.map((st, idx) => (
                          <div
                            key={st.stallId}
                            className="flex items-center justify-between rounded-xl bg-wise-canvas px-3.5 py-2.5 text-xs"
                          >
                            <div className="flex items-center gap-2.5">
                              <span className="flex h-6 w-6 items-center justify-center rounded-full bg-wise-lime-soft font-bold text-wise-forest">
                                {idx + 1}
                              </span>
                              <div>
                                <p className="font-bold text-wise-ink">
                                  {st.stallName}
                                </p>
                                <p className="text-[11px] text-wise-muted">
                                  {st.salesCount} pedidos líquidos
                                </p>
                              </div>
                            </div>
                            <span className="text-sm font-extrabold text-wise-ink">
                              {formatBRL(st.netSalesCents)}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="rounded-2xl bg-white p-5  border border-wise-border">
                    <h3 className="text-sm font-bold text-wise-ink mb-3">
                      Top Produtos Mais Vendidos
                    </h3>
                    {!dashboard.productRanking.length ? (
                      <p className="text-xs text-wise-muted py-4">
                        Nenhuma venda registrada ainda.
                      </p>
                    ) : (
                      <div className="space-y-2 max-h-72 overflow-y-auto">
                        {dashboard.productRanking.slice(0, 10).map((pr, idx) => (
                          <div
                            key={`${pr.productId}-${idx}`}
                            className="flex items-center justify-between rounded-xl border border-wise-border/70 px-3 py-2 text-xs"
                          >
                            <div>
                              <span className="font-bold text-wise-ink">
                                {pr.productName}
                              </span>
                              <span className="ml-2 text-[11px] text-wise-muted">
                                ({pr.quantitySold} un.)
                              </span>
                            </div>
                            <span className="font-bold text-wise-forest">
                              {formatBRL(pr.netRevenueCents)}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                {/* Turnos de Caixa */}
                <div className="rounded-2xl bg-white p-5  border border-wise-border">
                  <h3 className="text-sm font-bold text-wise-ink mb-3">
                    Turnos de Caixa Físico (Abertos e Fechados)
                  </h3>
                  {!dashboard.cashierSessions.length ? (
                    <p className="text-xs text-wise-muted">
                      Nenhum turno de caixa aberto até o momento.
                    </p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-wise-canvas text-wise-muted uppercase text-[10px]">
                          <tr>
                            <th className="px-3 py-2">Operador</th>
                            <th className="px-3 py-2">Status</th>
                            <th className="px-3 py-2">Abertura</th>
                            <th className="px-3 py-2 text-right">Troco Inicial</th>
                            <th className="px-3 py-2 text-right">Esperado Gaveta</th>
                            <th className="px-3 py-2 text-right">Conferido</th>
                            <th className="px-3 py-2 text-right">Quebra/Sobra</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-wise-border/70">
                          {dashboard.cashierSessions.map((cs) => (
                            <tr key={cs.id}>
                              <td className="px-3 py-2 font-semibold text-wise-ink">
                                {cs.operatorName}
                              </td>
                              <td className="px-3 py-2">
                                <span
                                  className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                                    cs.status === 'OPEN'
                                      ? 'bg-wise-lime-soft text-wise-forest'
                                      : 'bg-wise-canvas text-wise-ink'
                                  }`}
                                >
                                  {cs.status === 'OPEN' ? 'ABERTO' : 'FECHADO'}
                                </span>
                              </td>
                              <td className="px-3 py-2 text-wise-muted">
                                {formatDateTime(cs.openedAt)}
                              </td>
                              <td className="px-3 py-2 text-right">
                                {formatBRL(cs.openingFloatCents)}
                              </td>
                              <td className="px-3 py-2 text-right">
                                {cs.expectedCashCents !== null
                                  ? formatBRL(cs.expectedCashCents)
                                  : '—'}
                              </td>
                              <td className="px-3 py-2 text-right font-semibold">
                                {cs.countedCashCents !== null
                                  ? formatBRL(cs.countedCashCents)
                                  : '—'}
                              </td>
                              <td className="px-3 py-2 text-right font-bold">
                                {cs.differenceCents === null ? (
                                  '—'
                                ) : cs.differenceCents === 0 ? (
                                  <span className="text-wise-forest">Exato</span>
                                ) : (
                                  <span
                                    className={
                                      cs.differenceCents > 0
                                        ? 'text-wise-forest'
                                        : 'text-wise-danger'
                                    }
                                  >
                                    {cs.differenceCents > 0 ? '+' : ''}
                                    {formatBRL(cs.differenceCents)}
                                  </span>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* ABA 2: BARRACAS & PRODUTOS */}
            {activeTab === 'stalls' && (
              <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
                <div className="space-y-4">
                  <div className="rounded-2xl bg-white p-5  border border-wise-border">
                    <h3 className="text-sm font-bold text-wise-ink mb-3">
                      Nova Barraca
                    </h3>
                    <form onSubmit={handleCreateStall} className="space-y-3">
                      <input
                        type="text"
                        required
                        disabled={isClosed}
                        value={newStallName}
                        onChange={(e) => setNewStallName(e.target.value)}
                        placeholder="Ex: Pastel, Espetinho, Bingo..."
                        className="w-full rounded-xl border border-wise-border px-3 py-2 text-sm"
                      />
                      <button
                        type="submit"
                        disabled={isClosed}
                        className="w-full inline-flex items-center justify-center gap-1.5 rounded-full bg-wise-forest py-2.5 text-xs font-bold text-white hover:bg-wise-forest-hover disabled:opacity-50"
                      >
                        <Plus className="h-4 w-4" />
                        Cadastrar Barraca
                      </button>
                    </form>
                  </div>

                  {stalls.length > 0 && (
                    <div className="rounded-2xl bg-white p-5  border border-wise-border">
                      <h3 className="text-sm font-bold text-wise-ink mb-3">
                        Novo Produto
                      </h3>
                      <form
                        onSubmit={handleCreateProduct}
                        className="space-y-3 text-xs"
                      >
                        <div>
                          <label className="block font-semibold text-wise-ink mb-1">
                            Barraca
                          </label>
                          <select
                            required
                            value={productForm.stallId}
                            onChange={(e) =>
                              setProductForm({
                                ...productForm,
                                stallId: e.target.value,
                              })
                            }
                            className="w-full rounded-xl border border-wise-border px-3 py-2 text-sm"
                          >
                            {stalls.map((s) => (
                              <option key={s.id} value={s.id}>
                                {s.name}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div>
                          <label className="block font-semibold text-wise-ink mb-1">
                            Nome do Produto
                          </label>
                          <input
                            type="text"
                            required
                            value={productForm.name}
                            onChange={(e) =>
                              setProductForm({
                                ...productForm,
                                name: e.target.value,
                              })
                            }
                            placeholder="Ex: Pastel de Carne"
                            className="w-full rounded-xl border border-wise-border px-3 py-2 text-sm"
                          />
                        </div>

                        <div className="grid grid-cols-2 gap-2">
                          <div>
                            <label className="block font-semibold text-wise-ink mb-1">
                              Preço (R$)
                            </label>
                            <input
                              type="text"
                              required
                              value={productForm.priceStr}
                              onChange={(e) =>
                                setProductForm({
                                  ...productForm,
                                  priceStr: e.target.value,
                                })
                              }
                              placeholder="12,00"
                              className="w-full rounded-xl border border-wise-border px-3 py-2 text-sm font-bold"
                            />
                          </div>
                          <div>
                            <label className="block font-semibold text-wise-ink mb-1">
                              Ícone / Emoji
                            </label>
                            <input
                              type="text"
                              maxLength={4}
                              value={productForm.icon}
                              onChange={(e) =>
                                setProductForm({
                                  ...productForm,
                                  icon: e.target.value,
                                })
                              }
                              placeholder="Opcional"
                              className="w-full rounded-xl border border-wise-border px-3 py-2 text-sm text-center"
                            />
                          </div>
                        </div>

                        <div className="grid grid-cols-2 gap-2">
                          <div>
                            <label className="block font-semibold text-wise-ink mb-1">
                              Cor do Botão
                            </label>
                            <select
                              value={productForm.color}
                              onChange={(e) =>
                                setProductForm({
                                  ...productForm,
                                  color: e.target.value,
                                })
                              }
                              className="w-full rounded-xl border border-wise-border px-3 py-2 text-xs"
                            >
                              {PRODUCT_COLORS.map((c) => (
                                <option key={c.value} value={c.value}>
                                  {c.label}
                                </option>
                              ))}
                            </select>
                          </div>
                          <div>
                            <label className="block font-semibold text-wise-ink mb-1">
                              Ordem
                            </label>
                            <input
                              type="number"
                              min={0}
                              value={productForm.sortOrder}
                              onChange={(e) =>
                                setProductForm({
                                  ...productForm,
                                  sortOrder: e.target.value,
                                })
                              }
                              className="w-full rounded-xl border border-wise-border px-3 py-2 text-xs"
                            />
                          </div>
                        </div>

                        <button
                          type="submit"
                          disabled={isClosed}
                          className="w-full rounded-full bg-wise-lime py-2.5 text-xs font-extrabold text-wise-forest hover:bg-wise-lime-hover disabled:opacity-50"
                        >
                          Adicionar Produto
                        </button>
                      </form>
                    </div>
                  )}
                </div>

                <div className="lg:col-span-2 space-y-4">
                  {stalls.length === 0 ? (
                    <div className="rounded-2xl bg-white p-8 text-center text-xs text-wise-muted border border-wise-border">
                      Cadastre as barracas da quermesse ao lado.
                    </div>
                  ) : (
                    stalls.map((stall) => (
                      <div
                        key={stall.id}
                        className="rounded-2xl bg-white p-5  border border-wise-border"
                      >
                        <div className="flex items-center justify-between border-b border-wise-border/70 pb-3 mb-3">
                          <div>
                            <h4 className="text-base font-extrabold text-wise-ink">
                              {stall.name}
                            </h4>
                            <p className="text-xs text-wise-muted">
                              {stall.products?.length || 0} produtos cadastrados
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleToggleStall(stall)}
                            className={`rounded-full px-3 py-1 text-xs font-bold ${
                              stall.active
                                ? 'bg-wise-lime-soft text-wise-forest'
                                : 'bg-wise-canvas text-wise-muted'
                            }`}
                          >
                            {stall.active ? 'Ativa' : 'Inativa'}
                          </button>
                        </div>

                        {!stall.products?.length ? (
                          <p className="text-xs text-wise-muted">
                            Nenhum produto nesta barraca.
                          </p>
                        ) : (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                            {stall.products.map((prod) => (
                              <div
                                key={prod.id}
                                className={`flex items-center justify-between rounded-xl border px-3 py-2.5 text-xs ${
                                  prod.active
                                    ? 'border-wise-border bg-wise-canvas'
                                    : 'border-wise-border bg-wise-canvas opacity-60'
                                }`}
                              >
                                <div className="flex items-center gap-2">
                                  <span className="text-lg">
                                    
                                  </span>
                                  <div>
                                    <p className="font-bold text-wise-ink">
                                      {prod.name}
                                    </p>
                                    <p className="font-extrabold text-wise-forest">
                                      {formatBRL(prod.priceCents)}
                                    </p>
                                  </div>
                                </div>
                                <button
                                  type="button"
                                  onClick={() => handleToggleProduct(prod)}
                                  className="rounded-lg border border-wise-border bg-white px-2.5 py-1 text-[11px] font-semibold text-wise-ink"
                                >
                                  {prod.active ? 'Desativar' : 'Ativar'}
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}

            {/* ABA 3: OPERADORES */}
            {activeTab === 'operators' && (
              <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
                <div className="rounded-2xl bg-white p-5  border border-wise-border">
                  <h3 className="text-sm font-bold text-wise-ink mb-3">
                    Cadastrar Operador
                  </h3>
                  <form onSubmit={handleCreateOperator} className="space-y-3 text-xs">
                    <div>
                      <label className="block font-semibold text-wise-ink mb-1">
                        Função no Evento
                      </label>
                      <select
                        value={opForm.role}
                        onChange={(e) =>
                          setOpForm({ ...opForm, role: e.target.value })
                        }
                        className="w-full rounded-xl border border-wise-border px-3 py-2 text-sm font-semibold"
                      >
                        <option value="STALL_OPERATOR">
                          Operador de Barraca (/barraca)
                        </option>
                        <option value="CASHIER">
                          Operador de Caixa Físico (/caixa)
                        </option>
                      </select>
                    </div>

                    <div>
                      <label className="block font-semibold text-wise-ink mb-1">
                        Nome do Voluntário / Operador
                      </label>
                      <input
                        type="text"
                        required
                        value={opForm.name}
                        onChange={(e) =>
                          setOpForm({ ...opForm, name: e.target.value })
                        }
                        placeholder="Ex: João — Barraca Pastel"
                        className="w-full rounded-xl border border-wise-border px-3 py-2 text-sm"
                      />
                    </div>

                    <div>
                      <label className="block font-semibold text-wise-ink mb-1">
                        E-mail de Login
                      </label>
                      <input
                        type="email"
                        required
                        value={opForm.email}
                        onChange={(e) =>
                          setOpForm({ ...opForm, email: e.target.value })
                        }
                        placeholder="pastel1@quermesse.org.br"
                        className="w-full rounded-xl border border-wise-border px-3 py-2 text-sm"
                      />
                    </div>

                    <div>
                      <label className="block font-semibold text-wise-ink mb-1">
                        Senha de Acesso
                      </label>
                      <input
                        type="password"
                        required
                        minLength={6}
                        value={opForm.password}
                        onChange={(e) =>
                          setOpForm({ ...opForm, password: e.target.value })
                        }
                        placeholder="Mínimo 6 caracteres"
                        className="w-full rounded-xl border border-wise-border px-3 py-2 text-sm"
                      />
                    </div>

                    {opForm.role === 'STALL_OPERATOR' && (
                      <div>
                        <label className="block font-semibold text-wise-ink mb-1.5">
                          Barracas Vinculadas *
                        </label>
                        {stalls.length === 0 ? (
                          <p className="text-wise-danger">
                            Cadastre pelo menos uma barraca primeiro.
                          </p>
                        ) : (
                          <div className="space-y-1.5 rounded-xl border border-wise-border p-2.5 max-h-40 overflow-y-auto">
                            {stalls.map((st) => (
                              <label
                                key={st.id}
                                className="flex items-center gap-2 cursor-pointer"
                              >
                                <input
                                  type="checkbox"
                                  checked={opForm.stallIds.includes(st.id)}
                                  onChange={() => toggleOpStallCheckbox(st.id)}
                                  className="h-4 w-4 rounded text-wise-forest"
                                />
                                <span className="font-medium text-wise-ink">
                                  {st.name}
                                </span>
                              </label>
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                    <button
                      type="submit"
                      className="w-full rounded-full bg-wise-lime py-2.5 text-xs font-extrabold text-wise-forest hover:bg-wise-lime-hover"
                    >
                      Salvar Operador
                    </button>
                  </form>
                </div>

                <div className="lg:col-span-2 rounded-2xl bg-white p-5  border border-wise-border">
                  <h3 className="text-sm font-bold text-wise-ink mb-3">
                    Equipe Cadastrada ({operators.length})
                  </h3>
                  {!operators.length ? (
                    <p className="text-xs text-wise-muted py-6 text-center">
                      Nenhum operador cadastrado para este evento.
                    </p>
                  ) : (
                    <div className="divide-y divide-wise-border/70">
                      {operators.map((op) => (
                        <div
                          key={op.id}
                          className="flex flex-wrap items-center justify-between gap-3 py-3 text-xs"
                        >
                          <div>
                            <div className="flex items-center gap-2">
                              <span className="font-bold text-wise-ink text-sm">
                                {op.name}
                              </span>
                              <span
                                className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                                  op.role === 'CASHIER'
                                    ? 'bg-wise-warning-soft text-wise-warning'
                                    : 'bg-wise-lime-soft text-indigo-800'
                                }`}
                              >
                                {op.role === 'CASHIER' ? 'CAIXA' : 'BARRACA'}
                              </span>
                            </div>
                            <p className="text-wise-muted">{op.email}</p>
                            {op.role === 'STALL_OPERATOR' && (
                              <p className="mt-0.5 text-[11px] font-medium text-wise-forest">
                                Barracas:{' '}
                                {op.stalls?.map((s) => s.name).join(', ') ||
                                  'Nenhuma'}
                              </p>
                            )}
                          </div>

                          <button
                            type="button"
                            onClick={() => handleToggleOperator(op)}
                            className={`rounded-xl px-3 py-1.5 text-xs font-bold ${
                              op.active
                                ? 'bg-wise-lime-soft text-wise-forest'
                                : 'bg-wise-danger-soft text-wise-danger'
                            }`}
                          >
                            {op.active ? 'Ativo' : 'Bloqueado'}
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* ABA 4: GERADOR DE LOTES DE CARTÕES QR CODE & IMPRESSÃO A4 */}
            {activeTab === 'cards' && (
              <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
                <div className="rounded-2xl bg-white p-5  border border-wise-border space-y-4">
                  <div>
                    <h3 className="text-sm font-bold text-wise-ink">
                      Gerar Lote de Cartões QR Code
                    </h3>
                    <p className="text-xs text-wise-muted mt-0.5">
                      Tokens criptográficos imprevisíveis prontos para impressão A4 e plastificação.
                    </p>
                  </div>

                  <form
                    onSubmit={handleGenerateCardsBatch}
                    className="space-y-3 text-xs"
                  >
                    <div>
                      <label className="block font-semibold text-wise-ink mb-1">
                        Quantidade de Cartões (1 a 500)
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={500}
                        required
                        disabled={isClosed}
                        value={batchForm.quantity}
                        onChange={(e) =>
                          setBatchForm({
                            ...batchForm,
                            quantity: e.target.value,
                          })
                        }
                        className="w-full rounded-xl border border-wise-border px-3 py-2 text-sm font-bold"
                      />
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="block font-semibold text-wise-ink mb-1">
                          Prefixo Curto
                        </label>
                        <input
                          type="text"
                          maxLength={6}
                          required
                          disabled={isClosed}
                          value={batchForm.prefix}
                          onChange={(e) =>
                            setBatchForm({
                              ...batchForm,
                              prefix: e.target.value.toUpperCase(),
                            })
                          }
                          className="w-full rounded-xl border border-wise-border px-3 py-2 text-sm font-mono uppercase"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-wise-ink mb-1">
                          Nome do Lote (Opc.)
                        </label>
                        <input
                          type="text"
                          disabled={isClosed}
                          value={batchForm.batchCode}
                          onChange={(e) =>
                            setBatchForm({
                              ...batchForm,
                              batchCode: e.target.value,
                            })
                          }
                          placeholder="LOTE-01"
                          className="w-full rounded-xl border border-wise-border px-3 py-2 text-sm"
                        />
                      </div>
                    </div>

                    <button
                      type="submit"
                      disabled={isClosed || generatingBatch}
                      className="w-full inline-flex items-center justify-center gap-2 rounded-full bg-wise-lime py-2.5 text-xs font-extrabold text-wise-forest hover:bg-wise-lime-hover disabled:opacity-50"
                    >
                      <CreditCard className="h-4 w-4" />
                      {generatingBatch
                        ? 'Gerando cartões seguros...'
                        : 'Gerar Lote Agora'}
                    </button>
                  </form>

                  <div className="border-t border-wise-border/70 pt-4">
                    <Link
                      to={`/admin/events/${selectedEventId}/print-cards${
                        selectedBatchFilter
                          ? `?batchCode=${encodeURIComponent(selectedBatchFilter)}`
                          : ''
                      }`}
                      className="w-full inline-flex items-center justify-center gap-2 rounded-full bg-wise-forest py-3 text-xs font-bold text-white hover:bg-wise-forest-hover"
                    >
                      <Printer className="h-4 w-4 text-wise-lime" />
                      Abrir Grade de Impressão A4 / PDF
                    </Link>
                  </div>
                </div>

                <div className="lg:col-span-2 rounded-2xl bg-white p-5  border border-wise-border">
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
                    <h3 className="text-sm font-bold text-wise-ink">
                      Cartões Emitidos ({dashboard?.cards?.totalCards || 0} total)
                    </h3>

                    <select
                      value={selectedBatchFilter}
                      onChange={(e) => setSelectedBatchFilter(e.target.value)}
                      className="rounded-xl border border-wise-border px-3 py-1.5 text-xs font-semibold"
                    >
                      <option value="">Todos os Lotes (últimos 200)</option>
                      {cardsData.batches?.map((b) => (
                        <option key={b} value={b}>
                          Lote: {b}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="overflow-x-auto max-h-[460px]">
                    <table className="w-full text-left text-xs">
                      <thead className="sticky top-0 bg-wise-canvas text-wise-muted uppercase text-[10px]">
                        <tr>
                          <th className="px-3 py-2">Código</th>
                          <th className="px-3 py-2">Lote</th>
                          <th className="px-3 py-2">Portador</th>
                          <th className="px-3 py-2">Status</th>
                          <th className="px-3 py-2 text-right">Saldo</th>
                          <th className="px-3 py-2 text-right">Link Público</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-wise-border/70">
                        {cardsData.cards?.map((c) => (
                          <tr key={c.id} className="hover:bg-wise-canvas">
                            <td className="px-3 py-2 font-mono font-bold text-wise-ink">
                              {c.shortCode}
                            </td>
                            <td className="px-3 py-2 text-wise-muted">
                              {c.batchCode || '—'}
                            </td>
                            <td className="px-3 py-2 text-wise-ink">
                              {c.holderName || '—'}
                            </td>
                            <td className="px-3 py-2">
                              <span
                                className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                                  c.status === 'ACTIVE'
                                    ? 'bg-wise-lime-soft text-wise-forest'
                                    : c.status === 'BLOCKED'
                                      ? 'bg-wise-danger-soft text-wise-danger'
                                      : 'bg-wise-lime-soft text-indigo-800'
                                }`}
                              >
                                {c.status}
                              </span>
                            </td>
                            <td className="px-3 py-2 text-right font-bold">
                              {formatBRL(c.balanceCents)}
                            </td>
                            <td className="px-3 py-2 text-right">
                              <a
                                href={`/c/${c.publicToken}`}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 text-wise-forest font-semibold hover:underline"
                              >
                                Abrir
                                <ExternalLink className="h-3 w-3" />
                              </a>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}

            {/* ABA 5: CONFIGURAÇÃO FINANCEIRA ZERO-FRICÇÃO (CNPJ + PIX -> WOOVI + ASAAS) */}
            {activeTab === 'settings' && currentEvent && (
              <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
                <div className="rounded-2xl bg-white p-6 border border-wise-border space-y-4">
                  <div className="flex items-center gap-2.5">
                    <Link2 className="h-5 w-5 text-wise-forest" aria-hidden="true" />
                    <div>
                      <h3 className="text-base font-extrabold text-wise-ink">
                        Ativar Recebimentos em 1 Etapa
                      </h3>
                      <p className="text-xs text-wise-muted">
                        Informe apenas o CNPJ e a Chave Pix — nós criamos Woovi (Pix) e Asaas (Cartão) automaticamente.
                      </p>
                    </div>
                  </div>

                  {paymentConfig?.gatewayMockMode && (
                    <div className="rounded-xl bg-wise-warning-soft border border-wise-warning/30 p-3 text-xs text-wise-warning">
                      <strong>Modo Sandbox Ativo:</strong> O botão Ativar Recebimentos
                      provisiona subcontas Woovi e Asaas localmente com chave criptografada AES-256-GCM.
                    </div>
                  )}

                  {/* Status de Ativação de cada Meio de Pagamento */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                    <div className="rounded-xl bg-wise-canvas border border-wise-border p-3">
                      <p className="text-[11px] font-bold text-wise-muted">
                        Pix D+0 (Woovi)
                      </p>
                      <p
                        className={`mt-0.5 truncate font-extrabold ${
                          paymentConfig?.organization?.wooviActive
                            ? 'text-wise-forest'
                            : 'text-wise-danger'
                        }`}
                      >
                        {paymentConfig?.organization?.wooviActive
                          ? `ATIVO (${paymentConfig.organization.wooviPixKey})`
                          : 'PENDENTE'}
                      </p>
                    </div>
                    <div className="rounded-xl bg-wise-canvas border border-wise-border p-3">
                      <p className="text-[11px] font-bold text-wise-muted">
                        Cartão de Crédito (Asaas)
                      </p>
                      <p
                        className={`mt-0.5 truncate font-extrabold ${
                          paymentConfig?.organization?.asaasActive
                            ? 'text-wise-forest'
                            : 'text-wise-danger'
                        }`}
                      >
                        {paymentConfig?.organization?.asaasActive
                          ? `ATIVO (${paymentConfig.organization.asaasWalletId})`
                          : 'PENDENTE'}
                      </p>
                    </div>
                  </div>

                  <form
                    onSubmit={handleSavePaymentOnboarding}
                    className="space-y-4 text-xs"
                  >
                    {/* 1. CNPJ (ou CPF fallback) */}
                    <div>
                      <label className="block font-extrabold text-wise-ink mb-1.5">
                        1. CNPJ da Instituição (ou CPF do Responsável) *
                      </label>
                      <input
                        type="text"
                        required
                        value={onboardingForm.document}
                        onChange={(e) =>
                          setOnboardingForm({
                            ...onboardingForm,
                            document: e.target.value,
                          })
                        }
                        placeholder="00.000.000/0001-00"
                        className="w-full min-h-[46px] rounded-xl border border-wise-border px-3.5 py-2.5 text-sm font-mono font-bold text-wise-ink"
                      />

                      {cnpjLookup.loading && (
                        <p className="mt-1.5 text-[11px] font-semibold text-wise-forest">
                          Consultando Razão Social e endereço via CNPJ.ws...
                        </p>
                      )}

                      {cnpjLookup.data && (
                        <div className="mt-2 rounded-xl bg-wise-lime-soft border border-wise-forest/25 p-3 space-y-0.5">
                          <div className="flex items-center justify-between gap-2">
                            <p className="text-[10px] font-extrabold uppercase tracking-wider text-wise-forest">
                              Razão Social Confirmada
                            </p>
                            {cnpjLookup.data.situacaoCadastral && (
                              <span className="rounded-full bg-wise-forest px-2 py-0.5 text-[10px] font-bold text-wise-lime">
                                {cnpjLookup.data.situacaoCadastral}
                              </span>
                            )}
                          </div>
                          <p className="text-sm font-extrabold text-wise-ink">
                            {cnpjLookup.data.razaoSocial}
                          </p>
                          <p className="text-[11px] text-wise-muted">
                            {cnpjLookup.data.address}, {cnpjLookup.data.addressNumber} —{' '}
                            {cnpjLookup.data.province} • {cnpjLookup.data.city}/{cnpjLookup.data.uf}
                          </p>
                        </div>
                      )}

                      {cnpjLookup.error && isCnpjDoc && (
                        <div className="mt-2 space-y-2 rounded-xl bg-wise-warning-soft border border-wise-warning/30 p-3">
                          <p className="font-bold text-wise-warning">
                            {cnpjLookup.error} Preencha os dados básicos abaixo para continuar:
                          </p>
                          <input
                            type="text"
                            required
                            value={onboardingForm.name}
                            onChange={(e) =>
                              setOnboardingForm({ ...onboardingForm, name: e.target.value })
                            }
                            placeholder="Razão Social da instituição"
                            className="w-full rounded-xl border border-wise-border bg-white px-3 py-2 text-xs"
                          />
                          <div className="grid grid-cols-2 gap-2">
                            <input
                              type="text"
                              required
                              value={onboardingForm.postalCode}
                              onChange={(e) =>
                                setOnboardingForm({ ...onboardingForm, postalCode: e.target.value })
                              }
                              placeholder="CEP (00000-000)"
                              className="rounded-xl border border-wise-border bg-white px-3 py-2 text-xs font-mono"
                            />
                            <input
                              type="text"
                              required
                              value={onboardingForm.addressNumber}
                              onChange={(e) =>
                                setOnboardingForm({
                                  ...onboardingForm,
                                  addressNumber: e.target.value,
                                })
                              }
                              placeholder="Número"
                              className="rounded-xl border border-wise-border bg-white px-3 py-2 text-xs"
                            />
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Fallback minimalista apenas para CPF (Nome Completo + CEP ViaCEP + Número) */}
                    {isCpfDoc && (
                      <div className="space-y-2.5 rounded-xl bg-wise-canvas border border-wise-border p-3.5">
                        <p className="font-extrabold text-wise-ink">
                          Dados complementares para CPF
                        </p>
                        <input
                          type="text"
                          required
                          value={onboardingForm.name}
                          onChange={(e) =>
                            setOnboardingForm({ ...onboardingForm, name: e.target.value })
                          }
                          placeholder="Nome Completo do titular"
                          className="w-full rounded-xl border border-wise-border bg-white px-3 py-2 text-xs"
                        />
                        <div className="grid grid-cols-2 gap-2">
                          <input
                            type="text"
                            required
                            value={onboardingForm.postalCode}
                            onChange={(e) =>
                              setOnboardingForm({
                                ...onboardingForm,
                                postalCode: e.target.value,
                              })
                            }
                            placeholder="CEP (8 dígitos)"
                            className="rounded-xl border border-wise-border bg-white px-3 py-2 text-xs font-mono"
                          />
                          <input
                            type="text"
                            required
                            value={onboardingForm.addressNumber}
                            onChange={(e) =>
                              setOnboardingForm({
                                ...onboardingForm,
                                addressNumber: e.target.value,
                              })
                            }
                            placeholder="Número"
                            className="rounded-xl border border-wise-border bg-white px-3 py-2 text-xs"
                          />
                        </div>
                        {cepLookup.loading && (
                          <p className="text-[11px] text-wise-forest">
                            Buscando endereço no ViaCEP...
                          </p>
                        )}
                        {cepLookup.data && (
                          <p className="text-[11px] font-semibold text-wise-forest">
                            Endereço localizado: {cepLookup.data.address} — {cepLookup.data.province} (
                            {cepLookup.data.city}/{cepLookup.data.uf})
                          </p>
                        )}
                      </div>
                    )}

                    {/* 2. Tipo e Valor da Chave Pix */}
                    <div className="rounded-xl bg-wise-lime-soft/50 border border-wise-forest/20 p-3.5 space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <label className="font-extrabold text-wise-forest">
                          2. Chave Pix do Mesmo Titular *
                        </label>
                        {(isCnpjDoc || isCpfDoc) && (
                          <button
                            type="button"
                            onClick={() =>
                              setOnboardingForm((prev) => ({
                                ...prev,
                                wooviPixKeyType: isCnpjDoc ? 'CNPJ' : 'CPF',
                                wooviPixKey: docDigits,
                              }))
                            }
                            className="text-[11px] font-extrabold text-wise-forest underline"
                          >
                            Usar este {isCnpjDoc ? 'CNPJ' : 'CPF'} como Chave Pix
                          </button>
                        )}
                      </div>
                      <div className="grid grid-cols-3 gap-2">
                        <select
                          aria-label="Tipo de Chave Pix"
                          value={onboardingForm.wooviPixKeyType}
                          onChange={(e) =>
                            setOnboardingForm({
                              ...onboardingForm,
                              wooviPixKeyType: e.target.value,
                            })
                          }
                          className="min-h-[44px] rounded-xl border border-wise-border bg-white px-2.5 py-2 text-xs font-bold"
                        >
                          <option value="CNPJ">CNPJ</option>
                          <option value="CPF">CPF</option>
                          <option value="EMAIL">E-mail</option>
                          <option value="PHONE">Telefone</option>
                          <option value="EVP">Aleatória</option>
                        </select>
                        <input
                          type="text"
                          required
                          value={onboardingForm.wooviPixKey}
                          onChange={(e) =>
                            setOnboardingForm({
                              ...onboardingForm,
                              wooviPixKey: e.target.value,
                            })
                          }
                          placeholder="Chave Pix oficial"
                          className="col-span-2 min-h-[44px] rounded-xl border border-wise-border bg-white px-3 py-2 text-xs font-mono"
                        />
                      </div>
                    </div>

                    <button
                      type="submit"
                      disabled={savingOnboarding || cnpjLookup.loading}
                      className="w-full min-h-[50px] rounded-full bg-wise-lime px-5 py-3 text-sm font-extrabold text-wise-forest hover:bg-wise-lime-hover disabled:opacity-50 transition"
                    >
                      {savingOnboarding
                        ? 'Ativando Woovi + Asaas...'
                        : 'Ativar Recebimentos'}
                    </button>
                  </form>
                </div>

                <div className="rounded-2xl bg-white p-6  border border-wise-border">
                  <h3 className="text-base font-bold text-wise-ink mb-4">
                    Regras Operacionais do Evento
                  </h3>
                  <form
                    onSubmit={handleSaveSettings}
                    className="space-y-3.5 text-xs"
                  >
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block font-semibold text-wise-ink mb-1">
                          Status do Evento
                        </label>
                        <select
                          disabled={isClosed}
                          value={settingsForm.status}
                          onChange={(e) =>
                            setSettingsForm({
                              ...settingsForm,
                              status: e.target.value,
                            })
                          }
                          className="w-full rounded-xl border border-wise-border px-3 py-2 text-sm"
                        >
                          <option value="ACTIVE">Ativo (Operando)</option>
                          <option value="DRAFT">Rascunho (Pausado)</option>
                        </select>
                      </div>

                      <div>
                        <label className="block font-semibold text-wise-ink mb-1">
                          Valor Mínimo Pix (R$)
                        </label>
                        <input
                          type="text"
                          disabled={isClosed}
                          value={settingsForm.minRechargeStr}
                          onChange={(e) =>
                            setSettingsForm({
                              ...settingsForm,
                              minRechargeStr: e.target.value,
                            })
                          }
                          className="w-full rounded-xl border border-wise-border px-3 py-2 text-sm font-bold"
                        />
                      </div>
                    </div>

                    <label className="flex items-center gap-2 pt-1 cursor-pointer">
                      <input
                        type="checkbox"
                        disabled={isClosed}
                        checked={settingsForm.allowRefunds}
                        onChange={(e) =>
                          setSettingsForm({
                            ...settingsForm,
                            allowRefunds: e.target.checked,
                          })
                        }
                        className="h-4 w-4 rounded text-wise-forest"
                      />
                      <span className="font-semibold text-wise-ink">
                        Permitir reembolso/saque presencial no Caixa Físico
                      </span>
                    </label>

                    <div>
                      <label className="block font-semibold text-wise-ink mb-1">
                        Texto Legal sobre Reembolso e Doação Residual (impresso no cartão e na tela pública)
                      </label>
                      <textarea
                        rows={3}
                        disabled={isClosed}
                        value={settingsForm.residualDonationMessage}
                        onChange={(e) =>
                          setSettingsForm({
                            ...settingsForm,
                            residualDonationMessage: e.target.value,
                          })
                        }
                        className="w-full rounded-xl border border-wise-border px-3 py-2 text-xs"
                      />
                    </div>

                    <button
                      type="submit"
                      disabled={isClosed}
                      className="rounded-full bg-wise-lime px-5 py-2.5 text-xs font-extrabold text-wise-forest hover:bg-wise-lime-hover disabled:opacity-50"
                    >
                      Salvar Configurações
                    </button>
                  </form>
                </div>
              </div>
            )}

            {/* ABA 6: PRESTAÇÃO DE CONTAS & FECHAMENTO DO EVENTO */}
            {activeTab === 'accountability' && dashboard && (
              <div className="space-y-5">
                <div className="no-print flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-white p-4  border border-wise-border">
                  <div>
                    <h3 className="text-base font-extrabold text-wise-ink">
                      Relatório Oficial de Prestação de Contas
                    </h3>
                    <p className="text-xs text-wise-muted">
                      Auditoria completa do livro-razão imutável para conselho paroquial e tesouraria.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={handleDownloadCsv}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-wise-border bg-white px-3.5 py-2 text-xs font-bold text-wise-ink hover:bg-wise-canvas"
                    >
                      <Download className="h-4 w-4 text-wise-forest" />
                      Exportar CSV
                    </button>

                    <button
                      type="button"
                      onClick={() => window.print()}
                      className="inline-flex items-center gap-1.5 rounded-full bg-wise-forest px-3.5 py-2 text-xs font-bold text-white hover:bg-wise-forest-hover"
                    >
                      <Printer className="h-4 w-4" />
                      Imprimir Relatório Limpo
                    </button>

                    {!isClosed && (
                      <button
                        type="button"
                        onClick={() => setShowCloseModal(true)}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-wise-danger px-4 py-2 text-xs font-extrabold text-white shadow hover:opacity-90"
                      >
                        <Lock className="h-4 w-4" />
                        Encerrar Evento e Converter Saldos Residuais em Doação
                      </button>
                    )}
                  </div>
                </div>

                {/* Documento Imprimível de Prestação de Contas */}
                <div className="rounded-2xl bg-white p-6 sm:p-8  border border-wise-border print:border-none print:shadow-none print:p-0 space-y-6">
                  <div className="flex flex-wrap justify-between gap-4 border-b-2 border-wise-forest pb-4">
                    <div>
                      <p className="text-xs font-bold uppercase tracking-wider text-wise-forest">
                        {dashboard.event.organization.name} •{' '}
                        {dashboard.event.organization.document}
                      </p>
                      <h2 className="text-xl font-black text-wise-ink">
                        Prestação de Contas — {dashboard.event.name}
                      </h2>
                    </div>
                    <div className="text-right text-xs text-wise-muted">
                      <p>
                        Status:{' '}
                        <strong>
                          {dashboard.event.status === 'CLOSED'
                            ? 'ENCERRADO OFICIALMENTE'
                            : 'PARCIAL (EM ANDAMENTO)'}
                        </strong>
                      </p>
                      {dashboard.event.closedAt && (
                        <p>
                          Fechamento: {formatDateTime(dashboard.event.closedAt)}
                        </p>
                      )}
                    </div>
                  </div>

                  {/* 1. Recargas */}
                  <div>
                    <h4 className="text-xs font-extrabold uppercase tracking-wider text-wise-muted mb-2">
                      1. Total Recarregado por Canal
                    </h4>
                    <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs">
                      <div className="rounded-xl bg-wise-canvas p-3 border border-wise-border">
                        <span className="text-wise-muted">Pix Online</span>
                        <p className="text-sm font-extrabold text-wise-ink mt-0.5">
                          {formatBRL(dashboard.recharges.pixOnlineCents)}
                        </p>
                      </div>
                      <div className="rounded-xl bg-wise-canvas p-3 border border-wise-border">
                        <span className="text-wise-muted">Caixa (Dinheiro)</span>
                        <p className="text-sm font-extrabold text-wise-ink mt-0.5">
                          {formatBRL(dashboard.recharges.cashCents)}
                        </p>
                      </div>
                      <div className="rounded-xl bg-wise-canvas p-3 border border-wise-border">
                        <span className="text-wise-muted">Caixa (Débito)</span>
                        <p className="text-sm font-extrabold text-wise-ink mt-0.5">
                          {formatBRL(dashboard.recharges.posDebitCents)}
                        </p>
                      </div>
                      <div className="rounded-xl bg-wise-canvas p-3 border border-wise-border">
                        <span className="text-wise-muted">Caixa (Crédito)</span>
                        <p className="text-sm font-extrabold text-wise-ink mt-0.5">
                          {formatBRL(dashboard.recharges.posCreditCents)}
                        </p>
                      </div>
                      <div className="rounded-full bg-wise-lime-soft p-3 border border-wise-forest/20">
                        <span className="font-bold text-wise-forest">
                          TOTAL RECARREGADO
                        </span>
                        <p className="text-sm font-black text-wise-forest mt-0.5">
                          {formatBRL(dashboard.recharges.totalRechargedCents)}
                        </p>
                      </div>
                    </div>
                  </div>

                  {/* 2. Consumo por Barraca */}
                  <div>
                    <h4 className="text-xs font-extrabold uppercase tracking-wider text-wise-muted mb-2">
                      2. Total Consumido por Barraca
                    </h4>
                    <table className="w-full text-left text-xs border border-wise-border">
                      <thead className="bg-wise-canvas text-wise-muted">
                        <tr>
                          <th className="px-3 py-2">Barraca</th>
                          <th className="px-3 py-2 text-right">Pedidos</th>
                          <th className="px-3 py-2 text-right">Vendas Brutas</th>
                          <th className="px-3 py-2 text-right">Estornos</th>
                          <th className="px-3 py-2 text-right">Total Líquido</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-wise-border">
                        {dashboard.stallRanking.map((s) => (
                          <tr key={s.stallId}>
                            <td className="px-3 py-2 font-semibold">
                              {s.stallName}
                            </td>
                            <td className="px-3 py-2 text-right">
                              {s.salesCount}
                            </td>
                            <td className="px-3 py-2 text-right">
                              {formatBRL(s.grossSalesCents)}
                            </td>
                            <td className="px-3 py-2 text-right text-wise-danger">
                              {formatBRL(s.reversalsCents)}
                            </td>
                            <td className="px-3 py-2 text-right font-bold">
                              {formatBRL(s.netSalesCents)}
                            </td>
                          </tr>
                        ))}
                        <tr className="bg-wise-canvas font-extrabold">
                          <td className="px-3 py-2">TOTAL CONSUMIDO</td>
                          <td className="px-3 py-2 text-right">
                            {dashboard.consumption.grossSalesCount -
                              dashboard.consumption.reversalsCount}
                          </td>
                          <td className="px-3 py-2 text-right">
                            {formatBRL(dashboard.consumption.grossSalesCents)}
                          </td>
                          <td className="px-3 py-2 text-right text-wise-danger">
                            {formatBRL(dashboard.consumption.reversalsCents)}
                          </td>
                          <td className="px-3 py-2 text-right">
                            {formatBRL(dashboard.consumption.netConsumedCents)}
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>

                  {/* 3. Reembolsos, Doações Residuais e Taxas CortexKerme */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
                    <div className="rounded-xl border border-wise-border p-4 text-xs space-y-2">
                      <h4 className="font-extrabold uppercase text-wise-muted">
                        3. Reembolsos & Doações de Saldo Residual
                      </h4>
                      <div className="flex justify-between">
                        <span>
                          Reembolsos Pagos ({dashboard.adjustments.refundsPaidCount}):
                        </span>
                        <strong className="text-wise-danger">
                          {formatBRL(dashboard.adjustments.refundsPaidCents)}
                        </strong>
                      </div>
                      <div className="flex justify-between">
                        <span>
                          Saldos Convertidos em Doação (
                          {dashboard.adjustments.residualDonationsCount} cartões):
                        </span>
                        <strong className="text-wise-forest">
                          {formatBRL(
                            dashboard.adjustments.residualDonationsCents
                          )}
                        </strong>
                      </div>
                      <div className="flex justify-between border-t border-wise-border/70 pt-2">
                        <span>Saldo Circulante Restante:</span>
                        <strong>
                          {formatBRL(dashboard.cards.circulatingBalanceCents)}
                        </strong>
                      </div>
                    </div>

                    <div className="rounded-xl border border-wise-forest/25 bg-wise-lime-soft/50 p-4 text-xs space-y-2">
                      <h4 className="font-extrabold uppercase text-wise-forest">
                        4. Resumo das Taxas CortexKerme
                      </h4>
                      <div className="flex justify-between">
                        <span>
                          Split Online ({formatBasisPoints(dashboard.fees.onlineFeePercent)} — já liquidado MP):
                        </span>
                        <strong>
                          {formatBRL(dashboard.fees.onlineSplitFeeCents)}
                        </strong>
                      </div>
                      <div className="flex justify-between">
                        <span>
                          Comissão Caixa Físico (
                          {formatBasisPoints(dashboard.fees.physicalFeePercent)} — a faturar):
                        </span>
                        <strong className="text-wise-warning">
                          {formatBRL(dashboard.fees.physicalFeeToInvoiceCents)}
                        </strong>
                      </div>
                      <div className="flex justify-between border-t border-wise-forest/25 pt-2 text-sm font-black text-wise-forest">
                        <span>Resultado Líquido da Instituição:</span>
                        <span>
                          {formatBRL(dashboard.fees.netInstitutionRevenueCents)}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </>
        )}
      </main>

      {/* Modal de Confirmação em Duas Etapas: Encerramento do Evento */}
      {showCloseModal && dashboard && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-wise-ink/70 p-4">
          <div className="w-full max-w-lg rounded-2xl bg-white p-6 border border-wise-border">
            <div className="flex items-center gap-3 text-wise-danger mb-3">
              <AlertTriangle className="h-7 w-7 shrink-0" />
              <h3 className="text-base font-extrabold text-wise-ink">
                Encerrar Evento e Converter Saldos Residuais em Doação
              </h3>
            </div>

            <p className="text-xs leading-relaxed text-wise-muted mb-4">
              Esta ação é <strong>irreversível</strong>: bloqueará imediatamente
              novas recargas e vendas, e zerará todos os cartões ativos com saldo
              positivo gerando lançamentos auditáveis{' '}
              <code>RESIDUAL_DONATION</code>.
            </p>

            <div className="rounded-xl bg-wise-warning-soft border border-wise-warning/30 p-3.5 text-xs space-y-1 mb-4">
              <div className="flex justify-between">
                <span>Saldo circulante atual a ser convertido em doação:</span>
                <strong className="text-wise-warning text-sm">
                  {formatBRL(dashboard.cards.circulatingBalanceCents)}
                </strong>
              </div>
              <div className="flex justify-between text-wise-warning">
                <span>Cartões ativos no evento:</span>
                <strong>{dashboard.cards.activeCardsCount}</strong>
              </div>
            </div>

            <form onSubmit={handleCloseEvent} className="space-y-4 text-xs">
              <label className="flex items-start gap-2.5 rounded-xl border border-wise-border p-3 cursor-pointer">
                <input
                  type="checkbox"
                  checked={closeStep1Checked}
                  onChange={(e) => setCloseStep1Checked(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded text-wise-danger"
                />
                <span className="font-semibold text-wise-ink">
                  <strong>Etapa 1:</strong> Confirmo que o atendimento no Caixa e
                  nas Barracas foi concluído e autorizo a conversão integral dos
                  saldos residuais em doação.
                </span>
              </label>

              <div>
                <label className="block font-bold text-wise-ink mb-1">
                  Etapa 2: Digite <code className="text-wise-danger">ENCERRAR</code>{' '}
                  para confirmar:
                </label>
                <input
                  type="text"
                  required
                  disabled={!closeStep1Checked}
                  value={closePhrase}
                  onChange={(e) => setClosePhrase(e.target.value.toUpperCase())}
                  placeholder="ENCERRAR"
                  className="w-full rounded-xl border border-wise-border px-3 py-2.5 text-sm font-mono font-bold uppercase disabled:bg-wise-canvas"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setShowCloseModal(false);
                    setCloseStep1Checked(false);
                    setClosePhrase('');
                  }}
                  className="rounded-xl border border-wise-border px-4 py-2.5 font-semibold text-wise-ink"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={
                    !closeStep1Checked ||
                    closePhrase !== 'ENCERRAR' ||
                    closingEvent
                  }
                  className="rounded-xl bg-wise-danger px-5 py-2.5 font-extrabold text-white shadow hover:opacity-90 disabled:opacity-40"
                >
                  {closingEvent
                    ? 'Processando Doação Residual...'
                    : 'Confirmar Encerramento Definitivo'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
